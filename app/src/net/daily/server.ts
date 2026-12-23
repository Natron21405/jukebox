import { CONFIG } from '../../logic/config';
import {
  addDays, answerHalf, dailyDate, dailySong, emptyPlay, halfView, isDate, isHalf, leagueBoards, newHalf, pauseSong, pickBackupDay, retrySong, startHalf,
  averagesOf, compareDays, currentStreak, newBestOf, funStats, statsOf, summarize, tickHalf, weekStart,
  type DayPlay, type DayRow, type DaySongs, type DaySummary, type FunFacts, type Half, type PlayerStats,
} from '../../logic/daily';
import { cleanName } from '../../logic/match/engine';
import type { MatchSong } from '../../logic/match/types';
import { nameKey, suggestName } from '../../logic/names';
import { randomIndex, type Rng } from '../../logic/rng';
import type { Song } from '../../logic/types';
import type { ScoreToBeat, LeaguePlace, PastDayView, BestDayView, BestHalfView, DailyRequest, DailyResponse, LeagueSummary, RenameTaken, TodayView } from './protocol';

/**
 * The Daily server: one entry point, `handleDaily`, that the Supabase Edge Function (supabase/functions/daily) and the
 * in-memory fake both call. Nothing here reads the database directly: the caller passes a DailyStore.
 *
 * Players are guests: `hello` makes one and hands back a secret token the browser keeps; the store holds only the
 * token's SHA-256 hash. A player can hold several tokens (one per phone: "Add another phone", "Let Sam back in").
 * Day songs are never sent before they are played: `start` gives only the clip, an answer reveals that one song.
 */

/** counts: false marks a test day (Daily #0): shown today, never counted (stats, weeks, bests, streaks). Default true. */
export interface DayRecord { date: string; number: number; blitz: string[]; closestYear: string[]; counts?: boolean }
/** name: the main name (null until the first league); seenAt: last use, saved at most every CONFIG.daily.seenEveryMs. */
export interface PlayerRow { id: string; stats: PlayerStats; name: string | null; seenAt: number }
export interface ResultRow { playerId: string; day: string; play: DayPlay; summary: DaySummary; version: number }
export interface LeagueRow { code: string; name: string; starterId: string; createdAt: number; lastActiveAt: number }
export interface MemberRow { leagueCode: string; playerId: string; name: string; joinedAt: number }
export interface LinkRow { code: string; playerId: string; madeBy: string; expiresAt: number }

export interface DailyStore {
  /** The day file for a date, or null. */
  day(date: string): Promise<DayRecord | null>;
  /** Up to `limit` random songs (with a clip) never used in any Daily. */
  unusedSongs(limit: number): Promise<Song[]>;
  /** Save a backup day as the next Daily number; does nothing if the date already has a day. */
  insertBackupDay(date: string, blitz: string[], closestYear: string[]): Promise<void>;
  /** Dates of test days (counts = false). */
  uncountedDays(): Promise<Set<string>>;
  /** Songs from the server's private copy of songs.json. */
  songs(ids: readonly string[]): Promise<Song[]>;

  playerByToken(tokenHash: string): Promise<PlayerRow | null>;
  insertPlayer(id: string, tokenHash: string, now: number): Promise<void>;
  addToken(tokenHash: string, playerId: string, now: number): Promise<void>;
  setStats(playerId: string, stats: PlayerStats): Promise<void>;
  setPlayerName(playerId: string, name: string): Promise<void>;
  player(playerId: string): Promise<PlayerRow | null>;
  touchPlayer(playerId: string, now: number): Promise<void>;
  /** Last-seen times (ms) of these players. */
  seen(playerIds: readonly string[]): Promise<Map<string, number>>;
  stats(playerIds: readonly string[]): Promise<Map<string, PlayerStats>>;

  result(playerId: string, day: string): Promise<ResultRow | null>;
  /** Insert (version null) or update a result if it is still at `version`. False on a clash. */
  saveResult(row: Omit<ResultRow, 'version'>, version: number | null, now: number): Promise<boolean>;
  /** Summed-up days of these players, from `since` on (null: all). */
  days(playerIds: readonly string[], since: string | null): Promise<DayRow[]>;
  /** The profile's fun stats, added up over every finished half of a day that counts (logic/daily/fun.ts funFacts). */
  funFacts(playerId: string): Promise<FunFacts>;

  league(code: string): Promise<LeagueRow | null>;
  /** False if the code is taken. */
  insertLeague(row: LeagueRow): Promise<boolean>;
  setStarter(code: string, playerId: string): Promise<void>;
  deleteLeague(code: string): Promise<void>;
  members(code: string): Promise<MemberRow[]>;
  /** The leagues a player is in, with their own name there and each league's member count. */
  leaguesOf(playerId: string): Promise<Array<{ league: LeagueRow; myName: string; members: number }>>;
  /** 'taken' when the name (by nameKey) is already used in that league. */
  insertMember(row: MemberRow, nameKey: string): Promise<'ok' | 'taken'>;
  deleteMember(code: string, playerId: string): Promise<void>;
  renameLeague(code: string, name: string): Promise<void>;
  /** 'taken' when another member of that league already has the name (by nameKey). */
  renameMember(code: string, playerId: string, name: string, nameKey: string): Promise<'ok' | 'taken'>;
  /** Mark every league this player is in as active (plays and joins keep a league from being deleted). */
  touchLeagues(playerId: string, now: number): Promise<void>;

  /** False if the code is taken. */
  insertLink(row: LinkRow): Promise<boolean>;
  /** A link's row if it is unused and not expired, without using it. */
  peekLink(code: string, now: number): Promise<LinkRow | null>;
  /** Use a link once: its row if it was unused and not expired (it is then used up), else null. */
  takeLink(code: string, now: number): Promise<LinkRow | null>;

  /** Delete leagues last active before `leaguesIdleBefore`, and links that expired before `linksBefore` (ms). */
  purge(leaguesIdleBefore: number, linksBefore: number): Promise<void>;
}

export interface DailyDeps {
  store: DailyStore;
  now: () => number;
  rng: Rng;
  /** A new secret token (a long random string). */
  token: () => string;
  /** A new player id (a UUID). */
  id: () => string;
}

const MAX_RETRIES = 4;
const D = CONFIG.daily;
const fail = (reason: string): DailyResponse => ({ ok: false, reason });
const tokenOf = (v: unknown): string | null => (typeof v === 'string' && v.length >= 16 && v.length <= 64 ? v : null);
const textOf = (v: unknown) => (typeof v === 'string' ? v : '');

export async function hashToken(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** League and phone-link codes: the match code letters (no 0/O, 1/I/L, 5/S, 2/Z). */
export function newCode(rng: Rng): string {
  const A = CONFIG.turns.codeAlphabet;
  let s = '';
  for (let i = 0; i < D.codeLength; i++) s += A[randomIndex(rng, A.length)];
  return s;
}

/**
 * A typed or linked code, cleaned. A readable link can put the league's name in front (miller-family-K7QF29XB), so
 * the code is the LAST codeLength code letters.
 */
export function cleanCode(input: unknown): string {
  if (typeof input !== 'string') return '';
  const A = CONFIG.turns.codeAlphabet;
  const kept = [...input.toUpperCase()].filter((c) => A.includes(c)).join('');
  return kept.length >= D.codeLength ? kept.slice(-D.codeLength) : '';
}

export type NameProblem = 'empty' | 'too-long';
export function checkPlayerName(name: string): NameProblem | null {
  const key = nameKey(name);
  if (!key) return 'empty';
  return key.length > CONFIG.maxNameLength ? 'too-long' : null;
}

async function playerOf(d: DailyDeps, token: unknown) {
  const t = tokenOf(token);
  const p = t ? await d.store.playerByToken(await hashToken(t)) : null;
  const now = d.now();
  if (p && now - p.seenAt >= D.seenEveryMs) { await d.store.touchPlayer(p.id, now); p.seenAt = now; }
  return p;
}

/**
 * A starter unseen for starterAwayDays hands the league to the longest-standing member seen in that time (a lost
 * device, say). Checked whenever the league is opened. Returns the league as it now stands.
 */
async function checkStarter(d: DailyDeps, league: LeagueRow, members?: MemberRow[]): Promise<LeagueRow> {
  const since = d.now() - D.starterAwayDays * 86_400_000;
  const starterSeen = (await d.store.seen([league.starterId])).get(league.starterId) ?? 0;
  if (starterSeen >= since) return league;
  const list = (members ?? await d.store.members(league.code)).filter((m) => m.playerId !== league.starterId).sort((a, b) => a.joinedAt - b.joinedAt);
  const seen = await d.store.seen(list.map((m) => m.playerId));
  const next = list.find((m) => (seen.get(m.playerId) ?? 0) >= since);
  if (!next) return league;
  await d.store.setStarter(league.code, next.playerId);
  return { ...league, starterId: next.playerId };
}

/**
 * No Daily uploaded for today: pick one from songs never used in a Daily and save it, so everyone gets the same 10
 * (Nathan 2026-12-22). Two phones racing both try; the first save wins and both read it back.
 */
async function backupDay(d: DailyDeps, date: string): Promise<DayRecord | null> {
  const pool = await d.store.unusedSongs(D.backup.poolSize);
  const sunday = new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
  const pick = pickBackupDay(pool, sunday, d.rng);
  if (!pick) return null;
  await d.store.insertBackupDay(date, pick.blitz, pick.closestYear);
  return d.store.day(date);
}

/** A day's songs in play order, or null if the day is missing or one of its songs is gone. */
async function daySongs(d: DailyDeps, date: string, backupIfMissing = false): Promise<DaySongs | null> {
  let day = await d.store.day(date);
  if (!day && backupIfMissing && date === dailyDate(d.now())) day = await backupDay(d, date);
  if (!day) return null;
  const songs = new Map((await d.store.songs([...day.blitz, ...day.closestYear])).map((s) => [s.id, s]));
  const list = (ids: string[]) => ids.map((id) => { const s = songs.get(id); return s ? dailySong(s) : null; });
  const blitz = list(day.blitz), closest_year = list(day.closestYear);
  if ([...blitz, ...closest_year].some((s) => !s) || blitz.length !== D.songsPerHalf || closest_year.length !== D.songsPerHalf) return null;
  return { date: day.date, number: day.number, counts: day.counts !== false, blitz: blitz as MatchSong[], closest_year: closest_year as MatchSong[] };
}

/** Bring a play up to date (songs whose time ran out close as misses). */
function tickPlay(p: DayPlay, songs: DaySongs, now: number): boolean {
  let changed = false;
  for (const h of ['blitz', 'closest_year'] as const) if (p[h]) changed = tickHalf(p[h]!, h, songs[h], now) || changed;
  return changed;
}

/**
 * Load a player's day, tick it, run `act`, save if it changed (retrying on a clash). Once a half is newly finished,
 * the player's stats are recomputed and their leagues marked active.
 */
async function withPlay(
  d: DailyDeps, playerId: string, songs: DaySongs, act: (p: DayPlay, now: number) => DailyResponse,
): Promise<DailyResponse> {
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const row = await d.store.result(playerId, songs.date);
    const p = row?.play ?? emptyPlay();
    const before = JSON.stringify(p);
    const doneBefore = summarize(p);
    const now = d.now();
    tickPlay(p, songs, now);
    const out = act(p, now);
    if (JSON.stringify(p) === before) return out;
    const summary = summarize(p);
    if (!(await d.store.saveResult({ playerId, day: songs.date, play: p, summary }, row ? row.version : null, now))) continue;
    if (summary.blitz !== doneBefore.blitz || summary.closestYear !== doneBefore.closestYear) {
      const uncounted = await d.store.uncountedDays();
      await d.store.setStats(playerId, statsOf((await d.store.days([playerId], null)).filter((r) => !uncounted.has(r.day))));
      await d.store.touchLeagues(playerId, now);
    }
    return out;
  }
  return fail('busy');
}

const NO_BEAT: TodayView['toBeat'] = { blitz: null, closestYear: null };

const NO_NEW_BEST = { day: false, blitz: false, closestYear: false };

function todayView(songs: DaySongs | null, date: string, p: DayPlay | null, toBeat = NO_BEAT, newBest = NO_NEW_BEST): TodayView {
  if (!songs) return { date, name: null, number: null, counts: true, me: null, toBeat };
  if (!p) return { date, name: null, number: songs.number, counts: songs.counts, me: null, toBeat };
  return {
    date, name: null, number: songs.number, counts: songs.counts, toBeat,
    me: { blitz: halfView('blitz', p.blitz, songs.blitz), closest_year: halfView('closest_year', p.closest_year, songs.closest_year), summary: summarize(p), newBest },
  };
}

/** The play date an answer may name: today, or yesterday for a song started just before midnight. */
const answerable = (date: unknown, now: number): date is string => {
  const today = dailyDate(now);
  return isDate(date) && (date === today || date === addDays(today, -1));
};

/** A player's place on one day in each of the given leagues (only leagues where they played that day). */
async function placesOn(d: DailyDeps, playerId: string, date: string, leagues: ReadonlyArray<{ code: string; name: string }>, tops?: Map<string, number>): Promise<LeaguePlace[]> {
  const out: LeaguePlace[] = [];
  for (const l of leagues) {
    const members = await d.store.members(l.code);
    const rows = (await d.store.days(members.map((m) => m.playerId), date)).filter((r) => r.day === date && (r.blitz !== null || r.closestYear !== null));
    if (tops && rows.length) tops.set(l.code, Math.max(...rows.map((r) => r.total)));
    const mine = rows.find((r) => r.playerId === playerId);
    if (!mine) continue;
    const rank = 1 + rows.filter((r) => compareDays(r, mine) < 0).length;
    const top = rank > 1 ? [...rows].sort(compareDays)[0] : null;
    const leader = top ? { name: members.find((m) => m.playerId === top.playerId)?.name ?? '', total: top.total } : null;
    out.push({ code: l.code, name: l.name, rank, of: rows.length, leader });
  }
  return out;
}

/** Today's best Blitz and Closest Year scores among everyone in a player's leagues, the player left out. */
async function scoresToBeat(d: DailyDeps, playerId: string, date: string): Promise<TodayView['toBeat']> {
  const names = new Map<string, string>();
  for (const l of await d.store.leaguesOf(playerId)) {
    for (const m of await d.store.members(l.league.code)) if (m.playerId !== playerId && !names.has(m.playerId)) names.set(m.playerId, m.name);
  }
  if (!names.size) return NO_BEAT;
  const rows = (await d.store.days([...names.keys()], date)).filter((r) => r.day === date);
  const top = (pick: (r: DayRow) => number | null): ScoreToBeat | null => {
    let best: ScoreToBeat | null = null;
    for (const r of rows) {
      const v = pick(r);
      if (v !== null && (!best || v > best.score)) best = { name: names.get(r.playerId) ?? '', score: v };
    }
    return best;
  };
  return { blitz: top((r) => r.blitz), closestYear: top((r) => r.closestYear) };
}

async function newToken(d: DailyDeps, playerId: string): Promise<string> {
  const token = d.token();
  await d.store.addToken(await hashToken(token), playerId, d.now());
  return token;
}

async function makeLink(d: DailyDeps, playerId: string, madeBy: string): Promise<DailyResponse> {
  const expiresAt = d.now() + D.linkHours * 3_600_000;
  for (let i = 0; i < 5; i++) {
    const code = newCode(d.rng);
    if (await d.store.insertLink({ code, playerId, madeBy, expiresAt })) return { ok: true, code, expiresAt };
  }
  return fail('busy');
}

/** A free name close to `name` ("Sam" taken: "Sam2", then "Sam3"...), given the used name keys. */
function freeIn(used: Set<string>, name: string): string {
  let n = suggestName(name);
  for (let i = 0; i < 200 && used.has(nameKey(n)); i++) n = suggestName(n);
  return n;
}

async function freeName(d: DailyDeps, code: string, name: string): Promise<string> {
  return freeIn(new Set((await d.store.members(code)).map((m) => nameKey(m.name))), name);
}

/** The name to join a league with: the one given (first name, or a league-only one), else the main name. */
function nameFor(player: PlayerRow, raw: unknown): string {
  const given = cleanName(textOf(raw));
  return given || player.name || '';
}

/** Joins as `name`. The first league a player joins sets their main name. */
async function joinLeague(d: DailyDeps, code: string, player: PlayerRow, name: string): Promise<'joined' | 'already' | string> {
  const playerId = player.id;
  if (!name) return 'no-name';
  const problem = checkPlayerName(name);
  if (problem) return problem;
  const mine = await d.store.leaguesOf(playerId);
  if (mine.some((l) => l.league.code === code)) return 'already';
  if (mine.length >= D.maxLeaguesPerPlayer) return 'too-many-leagues';
  const members = await d.store.members(code);
  if (members.length >= D.maxLeagueMembers) return 'full';
  const r = await d.store.insertMember({ leagueCode: code, playerId, name, joinedAt: d.now() }, nameKey(name));
  if (r === 'taken') return 'taken';
  if (!player.name) { await d.store.setPlayerName(playerId, name); player.name = name; }
  await d.store.touchLeagues(playerId, d.now());
  return 'joined';
}

export async function handleDaily(d: DailyDeps, req: DailyRequest): Promise<DailyResponse> {
  switch (req?.action) {
    case 'time':
      return { ok: true, now: d.now() };

    case 'hello': {
      const id = d.id();
      const token = d.token();
      const now = d.now();
      await d.store.insertPlayer(id, await hashToken(token), now);
      await d.store.purge(now - D.leagueIdleDays * 86_400_000, now - 86_400_000).catch(() => undefined);
      return { ok: true, token, playerId: id };
    }

    case 'today': {
      const now = d.now();
      const date = dailyDate(now);
      const songs = await daySongs(d, date, true);
      const player = await playerOf(d, req.token);
      if (!songs || !player) return { ok: true, today: { ...todayView(songs, date, null), name: player?.name ?? null } };
      const [row, toBeat] = await Promise.all([d.store.result(player.id, date), scoresToBeat(d, player.id, date)]);
      const p = row?.play ?? emptyPlay();
      tickPlay(p, songs, now); // shown up to date; the next play call saves it
      const view = todayView(songs, date, p, toBeat, newBestOf(player.stats, date));
      return { ok: true, today: { ...view, name: player.name, me: view.me && { ...view.me, streak: currentStreak(player.stats, date) } } };
    }

    case 'start': {
      if (!isHalf(req.half)) return fail('bad-request');
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const half: Half = req.half;
      const today = dailyDate(d.now());
      // Midnight mid-game: a Daily started yesterday can be finished (same songs), never started fresh.
      let date = today;
      if (req.date !== undefined && req.date !== today) {
        if (!isDate(req.date) || req.date !== addDays(today, -1)) return fail('day-over');
        const h = (await d.store.result(player.id, req.date))?.play[half];
        if (!h || h.doneAt !== null) return fail('day-over');
        date = req.date;
      }
      const songs = await daySongs(d, date, date === today);
      if (!songs) return fail('no-daily');
      return withPlay(d, player.id, songs, (p, now) => {
        const h = p[half] ?? (p[half] = newHalf(half));
        const r = startHalf(h, half, songs[half], now);
        return r.ok ? { ok: true, date, song: r.song } : fail(r.reason);
      });
    }

    case 'answer': {
      if (!isHalf(req.half)) return fail('bad-request');
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      if (!answerable(req.date, d.now())) return fail('day-over');
      const songs = await daySongs(d, req.date);
      if (!songs) return fail('no-daily');
      const half: Half = req.half;
      const out = await withPlay(d, player.id, songs, (p, now) => {
        const h = p[half];
        if (!h) return fail('not-started');
        const r = answerHalf(h, half, songs[half], typeof req.index === 'number' ? req.index : -1, req.input, req.elapsedMs, now);
        return r.ok ? { ok: true, outcome: r.outcome, half: halfView(half, h, songs[half]), summary: summarize(p), newBest: NO_NEW_BEST } : fail(r.reason);
      });
      if (out.ok && 'outcome' in out && out.outcome.halfDone) {
        const fresh = await playerOf(d, req.token); // stats were just recomputed
        if (fresh) out.newBest = newBestOf(fresh.stats, req.date);
      }
      return out;
    }

    case 'retry': {
      if (!isHalf(req.half)) return fail('bad-request');
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      if (!answerable(req.date, d.now())) return fail('day-over');
      const songs = await daySongs(d, req.date);
      if (!songs) return fail('no-daily');
      const half: Half = req.half;
      return withPlay(d, player.id, songs, (p, now) => {
        const h = p[half];
        if (!h) return fail('not-started');
        const r = retrySong(h, typeof req.index === 'number' ? req.index : -1, now);
        if (!r.ok) return fail(r.reason);
        const s = startHalf(h, half, songs[half], now);
        return s.ok ? { ok: true, date: req.date, song: s.song } : fail(s.reason);
      });
    }

    case 'profile': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const st = player.stats;
      const B = st.best;
      // Each best's day, loaded once; a song shows only once you have answered it (halfView).
      const loaded = new Map<string, Promise<{ songs: DaySongs; play: DayPlay } | null>>();
      const load = (date: string) => {
        if (!loaded.has(date)) {
          loaded.set(date, (async () => {
            const [songs, row] = await Promise.all([daySongs(d, date), d.store.result(player.id, date)]);
            return songs && row ? { songs, play: row.play } : null;
          })());
        }
        return loaded.get(date)!;
      };
      const half = async (h: Half, b: { score: number; date: string } | null): Promise<BestHalfView | null> => {
        const x = b ? await load(b.date) : null;
        return b && x ? { date: b.date, number: x.songs.number, score: b.score, half: halfView(h, x.play[h], x.songs[h]) } : null;
      };
      const dayBest = async (): Promise<BestDayView | null> => {
        const x = B.day ? await load(B.day.date) : null;
        return B.day && x
          ? { date: B.day.date, number: x.songs.number, score: B.day.score, blitz: halfView('blitz', x.play.blitz, x.songs.blitz), closestYear: halfView('closest_year', x.play.closest_year, x.songs.closest_year) }
          : null;
      };
      const today = dailyDate(d.now());
      const since = addDays(today, -6);
      const [day, blitz, closestYear, mine, facts] = await Promise.all([dayBest(), half('blitz', B.blitz), half('closest_year', B.closestYear), d.store.days([player.id], since), d.store.funFacts(player.id)]);
      const uncounted = await d.store.uncountedDays();
      const recent = Array.from({ length: 7 }, (_, i) => {
        const date = addDays(since, i);
        const r = uncounted.has(date) ? undefined : mine.find((x) => x.day === date && (x.blitz !== null || x.closestYear !== null));
        return { date, blitz: r ? r.blitz : null, closestYear: r ? r.closestYear : null, total: r ? r.total : null };
      });
      return {
        ok: true,
        profile: {
          playerId: player.id, name: player.name, days: st.days, average: averagesOf(st).day, averages: averagesOf(st),
          played: { blitz: st.halves.blitz.days, closestYear: st.halves.closestYear.days },
          streak: currentStreak(st, today), bestStreak: st.bestStreak, best: { day, blitz, closestYear }, recent, fun: funStats(facts, st.halves.closestYear.days),
        },
      };
    }

    case 'past-day': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const today = dailyDate(d.now());
      const date = req.date === undefined ? addDays(today, -1) : req.date;
      if (!isDate(date) || date > today) return fail('bad-date'); // a phone only ever sees songs it has answered
      const [songs, row] = await Promise.all([daySongs(d, date), d.store.result(player.id, date)]);
      // New-best badges only for today: an older day's flags would shift as later days are played.
      const base = todayView(songs, date, row ? row.play : null, NO_BEAT, date === today ? newBestOf(player.stats, date) : NO_NEW_BEST);
      const played = !!row && (row.summary.blitz !== null || row.summary.closestYear !== null);
      const leagues = played ? (await d.store.leaguesOf(player.id)).map((l) => l.league) : [];
      const view: PastDayView = { ...base, leagues: await placesOn(d, player.id, date, leagues) };
      return { ok: true, day: view };
    }

    case 'my-leagues': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const mine = await d.store.leaguesOf(player.id);
      const since = d.now() - D.starterAwayDays * 86_400_000;
      const starterSeen = await d.store.seen(mine.map((l) => l.league.starterId));
      for (const l of mine) if ((starterSeen.get(l.league.starterId) ?? 0) < since) l.league = await checkStarter(d, l.league);
      const tops = new Map<string, number>();
      const places = await placesOn(d, player.id, dailyDate(d.now()), mine.map((l) => l.league), tops);
      const leagues: LeagueSummary[] = mine.map((l) => {
        const p = places.find((x) => x.code === l.league.code);
        return { code: l.league.code, name: l.league.name, members: l.members, starter: l.league.starterId === player.id, myName: l.myName, today: p ? { rank: p.rank, of: p.of } : null, top: tops.get(l.league.code) ?? null };
      });
      return { ok: true, leagues };
    }

    case 'league-rename': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const league = await d.store.league(cleanCode(req.code));
      if (!league) return fail('no-league');
      if (league.starterId !== player.id) return fail('not-starter');
      const name = cleanName(textOf(req.name));
      if (!name) return fail('empty-league-name');
      if (name.length > D.leagueNameMax) return fail('league-name-too-long');
      await d.store.renameLeague(league.code, name);
      return { ok: true };
    }

    case 'rename-me': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const name = cleanName(textOf(req.name));
      const problem = checkPlayerName(name);
      if (problem) return fail(problem);
      // The main name changes; so does the name in every league where it is free. Elsewhere the current name stays.
      await d.store.setPlayerName(player.id, name);
      const renamed: string[] = [], taken: RenameTaken[] = [];
      for (const l of await d.store.leaguesOf(player.id)) {
        const r = await d.store.renameMember(l.league.code, player.id, name, nameKey(name));
        if (r === 'ok') renamed.push(l.league.code); else taken.push({ code: l.league.code, name: l.league.name, myName: l.myName });
      }
      return { ok: true, name, renamed, taken };
    }

    case 'league-create': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const name = cleanName(textOf(req.name));
      if (!name) return fail('empty-league-name');
      if (name.length > D.leagueNameMax) return fail('league-name-too-long');
      const playerName = nameFor(player, req.playerName);
      if (!playerName) return fail('no-name');
      const problem = checkPlayerName(playerName);
      if (problem) return fail(problem);
      if ((await d.store.leaguesOf(player.id)).length >= D.maxLeaguesPerPlayer) return fail('too-many-leagues');
      const now = d.now();
      await d.store.purge(now - D.leagueIdleDays * 86_400_000, now - 86_400_000).catch(() => undefined);
      for (let i = 0; i < 5; i++) {
        const code = newCode(d.rng);
        if (!(await d.store.insertLeague({ code, name, starterId: player.id, createdAt: now, lastActiveAt: now }))) continue;
        const j = await joinLeague(d, code, player, playerName);
        if (j !== 'joined') { await d.store.deleteLeague(code); return fail(j); }
        return { ok: true, code };
      }
      return fail('busy');
    }

    case 'league-peek': {
      const league = await d.store.league(cleanCode(req.code));
      if (!league) return fail('no-league');
      const members = await d.store.members(league.code);
      const today = dailyDate(d.now());
      const ids = members.map((m) => m.playerId);
      const [stats, rows] = await Promise.all([d.store.stats(ids), d.store.days(ids, today)]);
      const b = leagueBoards({ members: members.map((m) => ({ playerId: m.playerId, name: m.name })), stats, rows, today });
      const starterName = members.find((m) => m.playerId === league.starterId)?.name ?? null;
      return { ok: true, name: league.name, starterName, members: members.length, today: b.today, todayBlitz: b.todayBlitz, todayClosestYear: b.todayClosestYear, notYet: b.notYet.length };
    }

    case 'league-join': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const league = await d.store.league(cleanCode(req.code));
      if (!league) return fail('no-league');
      const name = nameFor(player, req.playerName);
      const r = await joinLeague(d, league.code, player, name);
      // Taken: the player picks a name for this league only (the main name stays).
      if (r === 'taken') return { ok: false, reason: 'taken', suggestion: await freeName(d, league.code, name) };
      return r === 'joined' || r === 'already' ? { ok: true, kind: r } : fail(r);
    }

    case 'league-board': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const found = await d.store.league(cleanCode(req.code));
      if (!found) return fail('no-league');
      const members = await d.store.members(found.code);
      if (!members.some((m) => m.playerId === player.id)) return fail('not-member');
      const league = await checkStarter(d, found, members);
      const today = dailyDate(d.now());
      const ids = members.map((m) => m.playerId);
      const [stats, rows] = await Promise.all([d.store.stats(ids), d.store.days(ids, weekStart(today))]);
      return {
        ok: true,
        board: {
          code: league.code, name: league.name, me: player.id, starter: league.starterId === player.id,
          members: members.map((m) => ({ playerId: m.playerId, name: m.name, starter: m.playerId === league.starterId })),
          boards: leagueBoards({ members: members.map((m) => ({ playerId: m.playerId, name: m.name })), stats, rows, today, uncounted: await d.store.uncountedDays() }),
        },
      };
    }

    case 'league-leave': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const league = await d.store.league(cleanCode(req.code));
      if (!league) return fail('no-league');
      // The starter cannot leave (Nathan 2026-12-22): they close the league instead. Alone, leaving is closing.
      if (league.starterId === player.id) {
        if ((await d.store.members(league.code)).some((m) => m.playerId !== player.id)) return fail('starter-closes');
        await d.store.deleteLeague(league.code);
        return { ok: true };
      }
      await d.store.deleteMember(league.code, player.id);
      return { ok: true };
    }

    case 'league-close': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const league = await d.store.league(cleanCode(req.code));
      if (!league) return fail('no-league');
      if (league.starterId !== player.id) return fail('not-starter');
      await d.store.deleteLeague(league.code); // members and links go with it
      return { ok: true };
    }

    case 'league-remove': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const league = await d.store.league(cleanCode(req.code));
      if (!league) return fail('no-league');
      if (league.starterId !== player.id) return fail('not-starter');
      if (req.playerId === player.id) return fail('is-you');
      await d.store.deleteMember(league.code, textOf(req.playerId));
      return { ok: true };
    }

    case 'phone-link': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      return makeLink(d, player.id, player.id);
    }

    case 'league-let-back': {
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      const league = await d.store.league(cleanCode(req.code));
      if (!league) return fail('no-league');
      if (league.starterId !== player.id) return fail('not-starter');
      if (!(await d.store.members(league.code)).some((m) => m.playerId === req.playerId)) return fail('not-member');
      return makeLink(d, textOf(req.playerId), player.id);
    }

    case 'clip-failed': {
      if (!isHalf(req.half)) return fail('bad-request');
      const player = await playerOf(d, req.token);
      if (!player) return fail('no-player');
      if (!answerable(req.date, d.now())) return fail('day-over');
      const songs = await daySongs(d, req.date);
      if (!songs) return fail('no-daily');
      const half: Half = req.half;
      return withPlay(d, player.id, songs, (p, now) => {
        const h = p[half];
        if (!h) return fail('not-started');
        const r = pauseSong(h, typeof req.index === 'number' ? req.index : -1, now, req.elapsedMs);
        return r.ok ? { ok: true, retriesLeft: Math.max(0, D.retriesPerHalf - h.retries) } : fail(r.reason);
      });
    }

    case 'link-peek': {
      // Shows whose link it is before the device uses it; does not use it up.
      const link = await d.store.peekLink(cleanCode(req.code), d.now());
      if (!link) return fail('no-link');
      const who = await d.store.player(link.playerId);
      if (!who) return fail('no-link');
      const mine = await d.store.leaguesOf(link.playerId);
      let letBackBy: { name: string; league: string } | null = null;
      if (link.madeBy !== link.playerId) {
        const l = mine.find((x) => x.league.starterId === link.madeBy);
        const starter = l ? (await d.store.members(l.league.code)).find((m) => m.playerId === link.madeBy) : undefined;
        letBackBy = l && starter ? { name: starter.name, league: l.league.name } : null;
      }
      return {
        ok: true, name: who.name, streak: currentStreak(who.stats, dailyDate(d.now())),
        leagues: mine.map((l) => l.league.name).sort((a, b) => a.localeCompare(b)), letBackBy,
      };
    }

    case 'phone-claim': {
      const link = await d.store.takeLink(cleanCode(req.code), d.now());
      if (!link) return fail('no-link');
      return { ok: true, token: await newToken(d, link.playerId), playerId: link.playerId };
    }

    default:
      return fail('bad-request');
  }
}
