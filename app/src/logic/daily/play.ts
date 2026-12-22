import { CONFIG } from '../config';
import { blitzTurns, bzResultOf, type BzData } from '../match/blitz';
import { closestYearTurns, type CyData } from '../match/closestYear';
import { isObj, num, type TurnRules } from '../match/rules';
import type { MatchSettings, MatchSong, RevealedSong } from '../match/types';
import type { Song } from '../types';

/**
 * One player's go at one day's Daily, as the server keeps it. Each day has two halves, played separately and in either
 * order: a Blitz Daily (name the title) and a Closest Year Daily. Each half reuses the turn-based rules
 * (match/blitz.ts, match/closestYear.ts) for scoring one answer; this file adds what the Daily needs on top:
 *
 *  - Server timing. Each song is timed from when the server handed out its clip (`startedAt`). A Blitz answer is
 *    credited at the phone's own time, but never less than the server's time minus CONFIG.daily.loadGraceMs, so a
 *    phone cannot claim a fast answer after looking the song up. Past the song's time plus that grace the song closes
 *    as a miss. (Duels trust the phone's time with a 120 s grace; that does not carry over here.)
 *  - One counted play. A started song keeps its clock: leaving and coming back resumes it, and once its time is up it
 *    counts as a miss, so quitting a bad song does not help.
 *  - A clip that will not load can be started again (clock restarted) CONFIG.daily.retriesPerHalf times per half,
 *    only before any try and only soon after it was handed out.
 *
 * Pure data, no network: the same code runs in tests and in the `daily` Edge Function.
 */

export type Half = 'blitz' | 'closest_year';
export const HALVES: readonly Half[] = ['blitz', 'closest_year'];
export const isHalf = (v: unknown): v is Half => v === 'blitz' || v === 'closest_year';

/** One song's go. `r` is the game's own result shape (BzResult / CyResult). */
export interface HalfSong {
  startedAt: number;
  answeredAt: number | null;
  final: boolean;
  /** Points: Blitz 0 to 1,000, Closest Year 0 to 1,000 (CONFIG.daily.cyYearPoints + cyArtistPoints). */
  points: number;
  r: unknown;
  /** Set while the clock is paused after a clip failed to start (pauseSong): the time already used, in ms. */
  pausedMs?: number;
}

export interface HalfState {
  songs: Array<HalfSong | null>;
  /** Index of the next song to play (songs.length = done). */
  next: number;
  retries: number;
  /** The game's running data (BzData / CyData): the tie-breaks. */
  data: unknown;
  doneAt: number | null;
}

/** Everything one player did on one day. */
export interface DayPlay { blitz: HalfState | null; closest_year: HalfState | null }

/** The songs of one day, as the server loads them (never sent to a phone before it is answered). */
/** counts: false for a test day (e.g. Daily #0): it shows on today's boards but never in weeks, All time, bests or streaks. */
export interface DaySongs { date: string; number: number; counts: boolean; blitz: MatchSong[]; closest_year: MatchSong[] }

/** The fixed settings every Daily uses (CONFIG.daily), in the shape the turn rules read. */
export const DAILY_SETTINGS: MatchSettings = {
  sets: 1, perSet: CONFIG.daily.songsPerHalf, roundSeconds: CONFIG.daily.roundSeconds, blitzSeconds: CONFIG.daily.blitzSeconds,
  nameTarget: 'title', decades: [], genres: [], popularity: 'everything',
};

const RULES: Record<Half, TurnRules> = { blitz: blitzTurns, closest_year: closestYearTurns };
export const limitMs = (half: Half) => RULES[half].limitMs(DAILY_SETTINGS);

export function newHalf(half: Half): HalfState {
  return { songs: Array.from({ length: CONFIG.daily.songsPerHalf }, () => null), next: 0, retries: 0, data: RULES[half].initPlayer(null), doneAt: null };
}

export const emptyPlay = (): DayPlay => ({ blitz: null, closest_year: null });

/** A song from the bank as a Daily song (null if it has no clip). */
export function dailySong(s: Song): MatchSong | null {
  if (typeof s.previewUrl !== 'string' || !s.previewUrl) return null;
  const m: MatchSong = { id: s.id, title: s.title, artists: s.artists, featuredArtists: s.featuredArtists ?? [], year: s.year, previewUrl: s.previewUrl };
  if (s.artistAliases?.length) m.artistAliases = s.artistAliases;
  if (s.titleAliases?.length) m.titleAliases = s.titleAliases;
  if (s.titleDecoys?.length) m.titleDecoys = s.titleDecoys;
  return m;
}

export const revealSong = (s: MatchSong): RevealedSong => ({ id: s.id, title: s.title, artists: s.artists, featuredArtists: s.featuredArtists, year: s.year });

/** Closest Year Daily points for one answer, from the game's result (years off and artist). */
export function cyDailyPoints(r: unknown): number {
  if (!isObj(r)) return 0;
  const d = r.distance;
  const year = typeof d === 'number' && Number.isInteger(d) && d >= 0 ? CONFIG.daily.cyYearPoints[d] ?? 0 : 0;
  return year + (r.artistHit === true ? CONFIG.daily.cyArtistPoints : 0);
}

const done = (h: HalfState) => h.next >= h.songs.length;

function close(h: HalfState, index: number, out: { r: unknown; points: number; data?: unknown }, now: number) {
  const s = h.songs[index]!;
  s.r = out.r;
  s.points = out.points;
  s.final = true;
  s.answeredAt = now;
  if (out.data !== undefined) h.data = out.data;
  h.next = index + 1;
  if (done(h)) h.doneAt = now;
}

/** Close the current song as a miss if its time (plus the grace) has run out. True if anything changed. */
export function tickHalf(h: HalfState, half: Half, songs: readonly MatchSong[], now: number): boolean {
  if (done(h)) return false;
  const cur = h.songs[h.next];
  if (!cur || cur.final || cur.pausedMs !== undefined) return false;
  if (now - cur.startedAt <= limitMs(half) + CONFIG.daily.loadGraceMs) return false;
  close(h, h.next, RULES[half].timeout({ prev: cur.r, song: songs[h.next], settings: DAILY_SETTINGS, data: h.data }), cur.startedAt + limitMs(half));
  return true;
}

/** What Play hands the phone for one song: the clip and its clock, never the title, artist or year. */
export interface DailyStartedSong {
  index: number;
  clipUrl: string;
  /** Time already gone on the server clock (0 on a first start, more when a reload resumes it). */
  elapsedMs: number;
  limitMs: number;
  /** This player's result so far for the song (Blitz: earlier tries), or null. */
  partial: unknown;
  /** Clip retries left in this half. */
  retriesLeft: number;
}

export type StartOutcome = { ok: true; song: DailyStartedSong } | { ok: false; reason: 'done' };

/** Hand out the next song (or the one already started: it keeps its clock). */
export function startHalf(h: HalfState, half: Half, songs: readonly MatchSong[], now: number): StartOutcome {
  tickHalf(h, half, songs, now);
  if (done(h)) return { ok: false, reason: 'done' };
  let cur = h.songs[h.next];
  if (!cur) {
    cur = { startedAt: now, answeredAt: null, final: false, points: 0, r: null };
    h.songs[h.next] = cur;
  }
  if (cur.pausedMs !== undefined) { cur.startedAt = now - cur.pausedMs; delete cur.pausedMs; } // the clock runs again
  return {
    ok: true,
    song: {
      index: h.next, clipUrl: songs[h.next].previewUrl, elapsedMs: Math.max(0, now - cur.startedAt), limitMs: limitMs(half),
      partial: cur.r, retriesLeft: Math.max(0, CONFIG.daily.retriesPerHalf - h.retries),
    },
  };
}

export type AnswerFail = 'done' | 'wrong-song' | 'not-started';
export interface AnswerOutcome {
  /** The song is settled for this player (right, out of tries, or too late). */
  final: boolean;
  /** Raw points for the song (counted once final). */
  points: number;
  r: unknown;
  /** True when the answer came after the song's time plus the grace: it scored 0. */
  late: boolean;
  /** The song, once final. */
  song: RevealedSong | null;
  /** This half is now finished. */
  halfDone: boolean;
}

/** Credited answer time: the phone's own, but no less than the server's minus the grace, and within the song. */
export function creditedMs(reportedMs: unknown, serverMs: number, limit: number): number {
  const reported = typeof reportedMs === 'number' && Number.isFinite(reportedMs) ? reportedMs : serverMs;
  const lo = Math.max(0, serverMs - CONFIG.daily.loadGraceMs);
  return Math.round(Math.min(Math.max(reported, lo), serverMs, limit));
}

/** One answer (one Blitz try, or the Closest Year answer) for the song the player has started. */
export function answerHalf(
  h: HalfState, half: Half, songs: readonly MatchSong[], index: number, input: unknown, reportedMs: unknown, now: number,
): { ok: true; outcome: AnswerOutcome } | { ok: false; reason: AnswerFail } {
  const prev = h.songs[index];
  if (index === h.next - 1 && prev?.final) {
    // Already settled (a resent answer, or the time ran out just before it arrived): the stored result again.
    const late = prev.points === 0 && (prev.answeredAt ?? 0) - prev.startedAt >= limitMs(half);
    return { ok: true, outcome: { final: true, points: prev.points, r: prev.r, late, song: revealSong(songs[index]), halfDone: done(h) } };
  }
  if (index !== h.next) return { ok: false, reason: done(h) ? 'done' : 'wrong-song' };
  const cur = h.songs[index];
  if (!cur || cur.final || cur.pausedMs !== undefined) return { ok: false, reason: 'not-started' };
  const rules = RULES[half];
  const song = songs[index];
  const limit = limitMs(half);
  const serverMs = Math.max(0, now - cur.startedAt);
  const late = serverMs > limit + CONFIG.daily.loadGraceMs;
  const raw = late
    ? rules.timeout({ prev: cur.r, song, settings: DAILY_SETTINGS, data: h.data })
    : rules.answer({ input, prev: cur.r, song, settings: DAILY_SETTINGS, data: h.data, elapsedMs: creditedMs(reportedMs, serverMs, limit) });
  // Closest Year keeps the game's result (year, years off, artist) but scores on the Daily's own scale.
  const out = half === 'closest_year' ? { ...raw, points: cyDailyPoints(raw.r) } : raw;
  if (out.final) close(h, index, out, now);
  else { cur.r = out.r; cur.points = out.points; if (out.data !== undefined) h.data = out.data; }
  return { ok: true, outcome: { final: out.final, points: out.points, r: out.r, late, song: out.final ? revealSong(song) : null, halfDone: done(h) } };
}

export type RetryFail = 'done' | 'wrong-song' | 'not-started' | 'no-retries' | 'tried' | 'too-late';

/** The clip would not load: restart the song's clock (limited, see CONFIG.daily.retriesPerHalf). */
export function retrySong(h: HalfState, index: number, now: number): { ok: true } | { ok: false; reason: RetryFail } {
  if (done(h)) return { ok: false, reason: 'done' };
  if (index !== h.next) return { ok: false, reason: 'wrong-song' };
  const cur = h.songs[index];
  if (!cur || cur.final) return { ok: false, reason: 'not-started' };
  if (h.retries >= CONFIG.daily.retriesPerHalf) return { ok: false, reason: 'no-retries' };
  if (bzResultOf(cur.r).tries.length > 0) return { ok: false, reason: 'tried' };
  if (now - cur.startedAt > CONFIG.daily.retryWithinMs) return { ok: false, reason: 'too-late' };
  h.retries += 1;
  cur.startedAt = now;
  return { ok: true };
}

/**
 * The clip did not start: the clock stops until the player starts the song again (startHalf), keeping the time the
 * phone says it had used (never more than the server's). Same allowance and limits as retrySong (it uses it up).
 */
export function pauseSong(h: HalfState, index: number, now: number, usedMs: unknown): { ok: true } | { ok: false; reason: RetryFail } {
  const cur = h.songs[index];
  if (cur && cur.pausedMs !== undefined && index === h.next) return { ok: true }; // already paused (a resent call)
  const startedAt = cur?.startedAt ?? now;
  const r = retrySong(h, index, now);
  if (!r.ok) return r;
  const used = typeof usedMs === 'number' && Number.isFinite(usedMs) ? usedMs : 0;
  cur!.pausedMs = Math.round(Math.min(Math.max(0, used), now - startedAt));
  return { ok: true };
}

// ------------------------------------------------------------------ scores

/** Points of a half (each up to 5,000). */
export const rawPoints = (h: HalfState) => h.songs.reduce((t, s) => t + (s?.final ? s.points : 0), 0);

/** A finished half's score: the sum of its songs, up to CONFIG.daily.halfMax (5 songs x 1,000). */
export function halfScore(_half: Half, h: HalfState): number {
  return rawPoints(h);
}

/** What one day's play adds up to (stored on the result row, read by the boards). */
export interface DaySummary {
  blitz: number | null;
  closestYear: number | null;
  total: number;
  /** Closest Year total years off (tie-break 1, fewer is better); null until that half is done. */
  yearsOff: number | null;
  /** Blitz total time on right answers (tie-break 2, less is better); null until that half is done. */
  blitzMs: number | null;
  /** Blitz titles named (0 to 5) and Closest Year exact years (0 to 5); null until that half is done. */
  named: number | null;
  exact: number | null;
  /** Spot check: many near-instant Blitz answers. Shown to Nathan, never removed automatically. */
  flagged: boolean;
}

export function summarize(p: DayPlay): DaySummary {
  const b = p.blitz?.doneAt != null ? p.blitz : null;
  const c = p.closest_year?.doneAt != null ? p.closest_year : null;
  const blitz = b ? halfScore('blitz', b) : null;
  const closestYear = c ? halfScore('closest_year', c) : null;
  const fast = p.blitz
    ? p.blitz.songs.filter((s) => s?.final && (bzResultOf(s.r).rightMs ?? Infinity) < CONFIG.daily.flagFastMs).length
    : 0;
  return {
    blitz, closestYear, total: (blitz ?? 0) + (closestYear ?? 0),
    yearsOff: c ? num(isObj(c.data) ? (c.data as unknown as CyData).off : 0) : null,
    blitzMs: b ? num(isObj(b.data) ? (b.data as unknown as BzData).timeMs : 0) : null,
    named: b ? b.songs.filter((s) => s?.final && bzResultOf(s.r).rightMs !== null).length : null,
    exact: c ? c.songs.filter((s) => s?.final && isObj(s.r) && (s.r as { distance?: unknown }).distance === 0).length : null,
    flagged: fast >= CONFIG.daily.flagFastCount,
  };
}

/** A half as the player sees it: each song they have finished, with their answer, and the score once done. */
export interface HalfView {
  started: boolean;
  done: boolean;
  /** Songs finished. */
  played: number;
  score: number | null;
  songs: Array<{ index: number; points: number; r: unknown; song: RevealedSong }>;
}

export function halfView(half: Half, h: HalfState | null, songs: readonly MatchSong[]): HalfView {
  if (!h) return { started: false, done: false, played: 0, score: null, songs: [] };
  const list = h.songs.flatMap((s, i) => (s?.final && songs[i] ? [{ index: i, points: s.points, r: s.r, song: revealSong(songs[i]) }] : []));
  return { started: true, done: h.doneAt !== null, played: list.length, score: h.doneAt !== null ? halfScore(half, h) : null, songs: list };
}

// ------------------------------------------------------------------ backup day

/**
 * A backup Daily for a date nobody uploaded (Nathan 2026-12-22): 5 Blitz + 5 Closest Year songs picked at random from
 * songs never used in a Daily. Like the hand-picked days it leans popular, and Sunday is deep cuts; 10 different
 * artists, Blitz titles without brackets and not shared with another song in the pool. Falls back to any unused song
 * when a pool runs short. Null when there are not 10 usable songs at all.
 */
export function pickBackupDay(pool: readonly Song[], sunday: boolean, rng: () => number): { blitz: string[]; closestYear: string[] } | null {
  const F = CONFIG.daily.backup;
  const usable = pool.filter((s) => typeof s.previewUrl === 'string' && /^https:\/\//.test(s.previewUrl) && s.artists?.length);
  const shuffled = [...usable];
  for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
  const titleCount = new Map<string, number>();
  for (const s of usable) titleCount.set(normTitle(s.title), (titleCount.get(normTitle(s.title)) ?? 0) + 1);
  const pop = (s: Song) => s.pop ?? 0.5;
  const fitsBlitz = (s: Song) => !/[([\]]/.test(s.title) && titleCount.get(normTitle(s.title)) === 1;
  const fits = (s: Song, half: 'blitz' | 'cy') =>
    sunday ? pop(s) < F.sundayPopBelow : pop(s) >= (half === 'blitz' ? F.blitzPopMin : F.closestYearPopMin);
  const artists = new Set<string>();
  const taken = new Set<string>();
  // Each tier is tried in turn until the half is full: the rules first, then looser ones.
  const take = (tiers: Array<(s: Song) => boolean>) => {
    const out: string[] = [];
    for (const want of tiers) {
      for (const s of shuffled) {
        if (out.length >= CONFIG.daily.songsPerHalf) break;
        const a = s.artists[0].toLowerCase();
        if (taken.has(s.id) || artists.has(a) || !want(s)) continue;
        out.push(s.id); taken.add(s.id); artists.add(a);
      }
    }
    return out;
  };
  const blitz = take([(s) => fitsBlitz(s) && fits(s, 'blitz'), fitsBlitz, () => true]);
  const closestYear = take([(s) => fits(s, 'cy'), () => true]);
  const n = CONFIG.daily.songsPerHalf;
  return blitz.length === n && closestYear.length === n ? { blitz, closestYear } : null;
}

const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
