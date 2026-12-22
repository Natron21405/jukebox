import { CONFIG } from '../config';
import { ALL_DECADES } from '../decades';
import type { GameMode } from '../lobby';
import { nameKey } from '../names';
import { randomIndex, type Rng } from '../rng';
import { chooseNextSong } from '../selection';
import { ALL_GENRES, type Genre, type Popularity } from '../songMix';
import type { Song } from '../types';
import { turnRules } from './games';
import type {
  AnswerOutcome, MatchEnd, MatchKind, MatchPlayer, MatchSettings, MatchSong, MatchState, MatchView, PlayedSong, PlayerView,
  SeriesState, StartedSong,
} from './types';

/**
 * The turn-based engine: pure functions over a MatchState. The server loads a match, calls `tick` (deadlines), then one
 * action, and saves it back. Times are server-clock epoch milliseconds, always passed in.
 *
 * The one rule for Duel and Group: set k+1 opens once every player still in has finished set k (a Duel needs both
 * seats taken, a Group at least 2 players), so nobody is ever more than one set ahead. Each set has
 * no time limit in a Duel (it waits as long as the players like). In a Group each set has CONFIG.turns.turnHours from
 * when it opens. When that runs out:
 *   Group  whoever did not finish the set is removed. With 2 or more left the next set opens; with fewer the match ends.
 */

const T = CONFIG.turns;
const HOUR = 3_600_000;
export const turnMs = () => T.turnHours * HOUR;
/** When set i (from 0) runs out, or null: Duels have no time limit. */
export function setDeadline(m: MatchState, i: number): number | null {
  if (m.kind === 'duel' || m.openedAt[i] === undefined) return null;
  // A Group friend who joined late starts from set 1 and catches up: whoever still has this set to finish gets at
  // least a full turnHours from when they joined (Nathan, 2026-12-11: late friends must be able to get in).
  let at = m.openedAt[i] + turnMs();
  for (const p of m.players) if (p.outAt === null && !finishedSet(m, p, i + 1)) at = Math.max(at, p.joinedAt + turnMs());
  return at;
}
/** How long a match is kept after its last change: an open Duel much longer, since it has no time limit. */
export const keepMs = (m?: MatchState) => (m?.kind === 'duel' && m.status === 'open' ? T.duelKeepDays : T.keepDays) * 24 * HOUR;

// ------------------------------------------------------------------ settings, codes, names

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const pickInt = (raw: unknown, r: { min: number; max: number }, fallback: number) =>
  clamp(typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : fallback, r.min, r.max);

/** Loose settings from a phone, cleaned: defaults filled in, numbers clamped, lists checked. */
export function normalizeMatchSettings(raw: unknown): MatchSettings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const L = CONFIG.lobby;
  const decades = Array.isArray(r.decades) ? ALL_DECADES.filter((d) => (r.decades as unknown[]).includes(d)) : [...ALL_DECADES];
  const genres = Array.isArray(r.genres) ? ALL_GENRES.filter((g) => (r.genres as unknown[]).includes(g)) : [...ALL_GENRES];
  const popularity: Popularity = r.popularity === 'hits' || r.popularity === 'deep' ? r.popularity : 'everything';
  return {
    sets: pickInt(r.sets, T.sets, T.sets.default),
    perSet: pickInt(r.perSet, T.songsPerSet, T.songsPerSet.default),
    roundSeconds: pickInt(r.roundSeconds, L.roundSeconds, CONFIG.roundSeconds),
    blitzSeconds: pickInt(r.blitzSeconds, L.blitzSeconds, CONFIG.blitz.seconds),
    nameTarget: r.nameTarget === 'artist' ? 'artist' : 'title',
    decades: decades.length ? decades : [...ALL_DECADES],
    genres: (genres.length ? genres : [...ALL_GENRES]) as Genre[],
    popularity,
  };
}

export function newMatchCode(rng: Rng): string {
  let s = '';
  for (let i = 0; i < T.codeLength; i++) s += T.codeAlphabet[randomIndex(rng, T.codeAlphabet.length)];
  return s;
}

/** A typed or linked code, cleaned (upper case, only the code's own characters). */
export function cleanMatchCode(input: string): string {
  return [...input.toUpperCase()].filter((c) => T.codeAlphabet.includes(c)).join('').slice(0, T.codeLength);
}

/** "K7QF29XB" → "K7QF-29XB". */
export const formatMatchCode = (code: string) => (code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

/** A name as stored: trimmed, single spaces. */
export const cleanName = (name: string) => (typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '');

export type NameProblem = 'empty' | 'too-long' | 'taken';
export function checkName(players: readonly { name: string }[], name: string): NameProblem | null {
  const key = nameKey(name);
  if (!key) return 'empty';
  if (key.length > CONFIG.maxNameLength) return 'too-long';
  return players.some((p) => nameKey(p.name) === key) ? 'taken' : null;
}

// ------------------------------------------------------------------ songs

/** A song the server can use: it needs a preview to play. */
export const usableSong = (s: Song): s is Song & { previewUrl: string } => typeof s.previewUrl === 'string' && s.previewUrl !== '';

function toMatchSong(s: Song & { previewUrl: string }): MatchSong {
  const m: MatchSong = { id: s.id, title: s.title, artists: s.artists, featuredArtists: s.featuredArtists ?? [], year: s.year, previewUrl: s.previewUrl };
  if (s.artistAliases?.length) m.artistAliases = s.artistAliases;
  if (s.titleAliases?.length) m.titleAliases = s.titleAliases;
  if (s.titleDecoys?.length) m.titleDecoys = s.titleDecoys;
  if (s.artworkUrl) m.artworkUrl = s.artworkUrl;
  return m;
}

/**
 * Pick every song of a match at once with the party game's song-mix rules (decades, genres, Hits / Deep cuts), never
 * one used earlier in the series while others fit. Null when the choices leave too few songs.
 */
export function pickMatchSongs(pool: readonly Song[], s: MatchSettings, count: number, used: readonly string[], rng: Rng): MatchSong[] | null {
  const usable = pool.filter(usableSong);
  const picked: MatchSong[] = [];
  const filters = { decades: s.decades, genres: s.genres, popularity: s.popularity };
  for (let i = 0; i < count; i++) {
    const taken = picked.map((p) => p.id);
    let r = chooseNextSong(usable, { ...filters, playedThisGame: taken, playedEarlier: used }, rng);
    if (r.status !== 'ok') r = chooseNextSong(usable, { ...filters, playedThisGame: taken }, rng);
    if (r.status !== 'ok') return null;
    picked.push(toMatchSong(r.song));
  }
  return picked;
}

// ------------------------------------------------------------------ making a match

function newPlayer(m: Pick<MatchState, 'game' | 'shared' | 'players'>, name: string, token: string, now: number): MatchPlayer {
  const n = m.players.reduce((hi, p) => Math.max(hi, Number(p.id.slice(1)) || 0), 0) + 1;
  return {
    id: `p${n}`, name: cleanName(name), token, joinedAt: now, score: 0, results: [], next: 0, outAt: null,
    data: turnRules(m.game).initPlayer(m.shared), lastPlayedAt: null,
  };
}

export interface CreateArgs {
  code: string;
  game: GameMode;
  kind: MatchKind;
  settings: MatchSettings;
  songs: MatchSong[];
  now: number;
  rng: Rng;
  /** The players, in seat order (the starter first; a rematch brings everyone back). */
  seats: Array<{ name: string; token: string }>;
  series?: SeriesState;
}

export function createMatch(a: CreateArgs): MatchState {
  // Every new match (a rematch of an old one too) scores Closest Year on today's scale.
  const settings: MatchSettings = a.game === 'closest_year' ? { ...a.settings, cyScale: 2 } : a.settings;
  const m: MatchState = {
    v: 1, code: a.code, game: a.game, kind: a.kind, settings, createdAt: a.now, updatedAt: a.now,
    songs: a.songs, shared: turnRules(a.game).initShared(a.rng), players: [], openedAt: [a.now], status: 'open',
    end: null, endedAt: null, winners: [], series: a.series ?? { played: 0, wins: {}, usedSongs: [] }, rematch: null,
  };
  for (const s of a.seats) m.players.push(newPlayer(m, s.name, s.token, a.now));
  return m;
}

/** The next match of a series: the same players (the same seats, so their phones know them), new songs. */
export function rematchArgs(m: MatchState, code: string, songs: MatchSong[], now: number, rng: Rng, askedBy?: string): CreateArgs {
  // Everyone comes back, the ones who gave up or ran out of time too (giving up ends a game, not the series; anyone
  // who doesn't play the rematch drops out as usual). Whoever asked takes the first seat, so the invite names them.
  const seats = [...m.players].sort((a, b) => Number(b.token === askedBy) - Number(a.token === askedBy));
  return {
    code, game: m.game, kind: m.kind, settings: m.settings, songs, now, rng,
    seats: seats.map((p) => ({ name: p.name, token: p.token })),
    series: seriesAfter(m),
  };
}


function seriesAfter(m: MatchState): SeriesState {
  const wins = { ...m.series.wins };
  const w = seriesWinner(m);
  if (w) wins[w.token] = (wins[w.token] ?? 0) + 1;
  return { played: m.series.played + 1, wins, usedSongs: [...m.series.usedSongs, ...m.songs.map((s) => s.id)] };
}

/** A clear winner counts in the series; a shared first place counts for nobody. */
function seriesWinner(m: MatchState): MatchPlayer | null {
  if (m.status !== 'over' || m.winners.length !== 1) return null;
  return m.players.find((p) => p.id === m.winners[0]) ?? null;
}

// ------------------------------------------------------------------ the clock

const total = (m: MatchState) => m.songs.length;
const active = (m: MatchState) => m.players.filter((p) => p.outAt === null);
const setOf = (m: MatchState, index: number) => Math.floor(index / m.settings.perSet) + 1;
const finishedSet = (m: MatchState, p: MatchPlayer, k: number) => p.next >= Math.min(total(m), k * m.settings.perSet);

/** Best first: score, then the game's tie-break. */
export function rankPlayers(m: MatchState, players: readonly MatchPlayer[] = active(m)): MatchPlayer[] {
  const rules = turnRules(m.game);
  return [...players].sort((a, b) => b.score - a.score || rules.tiebreak(a.data) - rules.tiebreak(b.data));
}

function topOf(m: MatchState, players: readonly MatchPlayer[]): string[] {
  if (players.length === 0) return [];
  const rules = turnRules(m.game);
  const [best] = rankPlayers(m, players);
  return players.filter((p) => p.score === best.score && rules.tiebreak(p.data) === rules.tiebreak(best.data)).map((p) => p.id);
}

function finish(m: MatchState, end: MatchEnd, at: number, winners: string[]) {
  m.status = 'over';
  m.end = end;
  m.endedAt = at;
  m.winners = winners;
}

/**
 * Bring a match up to `now`: open the next set once everyone is through, and apply any deadline that has passed
 * (possibly several, if nobody looked at the match for days). Returns true if anything changed.
 */
export function tick(m: MatchState, now: number): boolean {
  let changed = false;
  while (m.status === 'open') {
    const k = m.openedAt.length;
    const inPlay = active(m);
    const enough = m.kind === 'duel' ? m.players.length >= 2 : inPlay.length >= 2;
    if (enough && inPlay.every((p) => finishedSet(m, p, k))) {
      const at = Math.max(m.openedAt[k - 1], ...inPlay.map((p) => p.lastPlayedAt ?? 0));
      if (k >= m.settings.sets) finish(m, 'done', at, topOf(m, inPlay));
      else m.openedAt.push(at);
      changed = true;
      continue;
    }
    const deadline = setDeadline(m, k - 1);
    if (deadline === null || now < deadline) break;
    changed = true;
    const through = inPlay.filter((p) => finishedSet(m, p, k));
    if (m.players.length < 2) { finish(m, 'nobody', deadline, []); break; }
    if (through.length === 0) { finish(m, 'expired', deadline, topOf(m, inPlay)); break; }
    for (const p of inPlay) if (!finishedSet(m, p, k)) p.outAt = k;
    if (through.length < 2) { finish(m, 'expired', deadline, through.map((p) => p.id)); break; }
    if (k >= m.settings.sets) finish(m, 'done', deadline, topOf(m, through));
    else m.openedAt.push(deadline);
  }
  if (changed) m.updatedAt = now;
  return changed;
}

// ------------------------------------------------------------------ seats

export const seatOf = (m: MatchState, token: string | null | undefined) => (token ? m.players.find((p) => p.token === token) ?? null : null);

/** Can someone new take a seat? Duel: while the second seat is free. Group: while the game is on and has room. */
export function canJoin(m: MatchState): boolean {
  if (m.status !== 'open') return false;
  // A Group stays open to new friends for the whole game: someone who joins late starts from set 1 and catches up.
  return m.kind === 'duel' ? m.players.length < 2 : m.players.length < CONFIG.maxPlayers;
}

export type JoinResult =
  | { ok: true; player: MatchPlayer; kind: 'new' | 'resumed' }
  | { ok: false; reason: NameProblem | 'full' | 'closed' | 'over' };

/**
 * Take a seat (or, with `reclaim`, take back an existing seat by its name). If the phone already holds one of this match's seats (any token it remembers, which covers a rematch
 * too), that seat comes back whatever name was typed.
 */
export function joinMatch(m: MatchState, a: { name: string; tokens: readonly string[]; newToken: string; now: number; reclaim?: boolean }): JoinResult {
  const mine = m.players.find((p) => a.tokens.includes(p.token));
  if (mine) return { ok: true, player: mine, kind: 'resumed' };
  if (m.status !== 'open') return { ok: false, reason: 'over' };
  // "That's me": a player who lost their seat (new phone, other browser, cleared data) takes it back by name.
  // Light on purpose: only people with the link can do it, and Nathan chose not to police cheating hard.
  if (a.reclaim) {
    const key = nameKey(a.name);
    const seat = key ? m.players.find((p) => nameKey(p.name) === key) : undefined;
    return seat ? { ok: true, player: seat, kind: 'resumed' } : { ok: false, reason: 'closed' };
  }
  if (!canJoin(m)) return { ok: false, reason: m.kind === 'duel' ? 'full' : 'closed' };
  const problem = checkName(m.players, a.name);
  if (problem) return { ok: false, reason: problem };
  const p = newPlayer(m, a.name, a.newToken, a.now);
  m.players.push(p);
  m.updatedAt = a.now;
  return { ok: true, player: p, kind: 'new' };
}

// ------------------------------------------------------------------ playing

export type StartFail = 'over' | 'out' | 'done' | 'wait';
export type StartResult = { ok: true; song: StartedSong } | { ok: false; reason: StartFail };

/** Hand out the player's next song (or the one they already started: it keeps its clock). */
export function startSong(m: MatchState, p: MatchPlayer, now: number): StartResult {
  if (m.status !== 'open') return { ok: false, reason: 'over' };
  if (p.outAt !== null) return { ok: false, reason: 'out' };
  if (p.next >= total(m)) return { ok: false, reason: 'done' };
  const set = setOf(m, p.next);
  if (set > m.openedAt.length) return { ok: false, reason: 'wait' };
  let res = p.results[p.next];
  if (!res || res.final) {
    res = { startedAt: now, answeredAt: null, final: false, points: 0, r: null };
    p.results[p.next] = res;
    m.updatedAt = now;
  }
  return {
    ok: true,
    song: {
      index: p.next, set, clipUrl: m.songs[p.next].previewUrl, elapsedMs: Math.max(0, now - res.startedAt),
      limitMs: turnRules(m.game).limitMs(m.settings), partial: res.r,
    },
  };
}

export type AnswerFail = 'over' | 'out' | 'not-started' | 'wrong-song';
export type AnswerResultOf = { ok: true; outcome: Omit<AnswerOutcome, 'view'> } | { ok: false; reason: AnswerFail };

/**
 * One answer for the song the player has started. `reportedMs` is the phone's own answer time (from when the clip
 * started); it is trusted up to the server's own measure. Past the song's time plus the grace, the song closes as no
 * answer.
 */
export function answerSong(m: MatchState, p: MatchPlayer, index: number, input: unknown, reportedMs: unknown, now: number): AnswerResultOf {
  if (m.status !== 'open') return { ok: false, reason: 'over' };
  if (p.outAt !== null) return { ok: false, reason: 'out' };
  if (index !== p.next) return { ok: false, reason: 'wrong-song' };
  const res = p.results[index];
  if (!res || res.final) return { ok: false, reason: 'not-started' };
  const rules = turnRules(m.game);
  const song = m.songs[index];
  const serverMs = Math.max(0, now - res.startedAt);
  const limit = rules.limitMs(m.settings);
  const late = serverMs > limit + T.lateGraceMs;
  const reported = typeof reportedMs === 'number' && Number.isFinite(reportedMs) ? reportedMs : serverMs;
  const out = late
    ? rules.timeout({ prev: res.r, song, settings: m.settings, data: p.data })
    : rules.answer({ input, prev: res.r, song, settings: m.settings, data: p.data, elapsedMs: clamp(reported, 0, Math.min(serverMs, limit)) });
  res.r = out.r;
  res.points = out.points;
  if (out.data !== undefined) p.data = out.data;
  m.updatedAt = now;
  if (out.final) {
    res.final = true;
    res.answeredAt = now;
    p.score += out.points;
    p.next = index + 1;
    p.lastPlayedAt = now;
    tick(m, now);
  }
  return { ok: true, outcome: { final: out.final, points: out.points, r: out.r, played: out.final ? playedSong(m, index) : null } };
}

export type SkipFail = 'over' | 'out' | 'not-started' | 'wrong-song';
export type SkipResult =
  | { ok: true; kind: 'swapped'; song: StartedSong }
  | { ok: true; kind: 'missed'; outcome: Omit<AnswerOutcome, 'view'> }
  | { ok: false; reason: SkipFail };

/** Can the song at `index` still be swapped for a spare (nobody has finished it, and swaps are left)? */
export function canSwap(m: MatchState, index: number): boolean {
  return (m.swaps ?? 0) < T.maxSwaps && !m.players.some((q) => q.results[index]?.final);
}

/**
 * The player's clip will not play. If nobody has finished the song yet, it is swapped for `spare` for everyone (the
 * clip is most likely gone for good) and the player starts the new song with a fresh clock. If someone has already
 * played it (it worked for them) or there is no spare, it closes as no answer for this player.
 */
export function skipSong(m: MatchState, p: MatchPlayer, index: number, spare: MatchSong | null, now: number): SkipResult {
  if (m.status !== 'open') return { ok: false, reason: 'over' };
  if (p.outAt !== null) return { ok: false, reason: 'out' };
  if (index !== p.next) return { ok: false, reason: 'wrong-song' };
  const res = p.results[index];
  if (!res || res.final) return { ok: false, reason: 'not-started' };
  if (spare && canSwap(m, index) && !m.songs.some((s) => s.id === spare.id)) {
    m.songs[index] = spare;
    m.swaps = (m.swaps ?? 0) + 1;
    // Anyone part-way through the old song starts the new one afresh.
    for (const q of m.players) if (q.results[index] && !q.results[index].final) q.results.length = Math.min(q.results.length, index);
    m.updatedAt = now;
    const started = startSong(m, p, now);
    if (started.ok) return { ok: true, kind: 'swapped', song: started.song };
    return { ok: false, reason: started.reason === 'out' ? 'out' : 'over' };
  }
  const out = turnRules(m.game).timeout({ prev: res.r, song: m.songs[index], settings: m.settings, data: p.data });
  res.r = out.r;
  res.points = out.points;
  if (out.data !== undefined) p.data = out.data;
  res.final = true;
  res.answeredAt = now;
  p.score += out.points;
  p.next = index + 1;
  p.lastPlayedAt = now;
  m.updatedAt = now;
  tick(m, now);
  return { ok: true, kind: 'missed', outcome: { final: true, points: out.points, r: out.r, played: playedSong(m, index) } };
}

/**
 * Give up. Duel: the other player wins (no winner if nobody had joined). Group: the player is out from this set on;
 * if fewer than 2 are left playing, the game ends with whoever is left as the winner.
 */
export function giveUp(m: MatchState, p: MatchPlayer, now: number): { ok: true } | { ok: false; reason: 'over' | 'out' } {
  if (m.status !== 'open') return { ok: false, reason: 'over' };
  if (p.outAt !== null) return { ok: false, reason: 'out' };
  p.outAt = Math.max(1, m.openedAt.length);
  p.gaveUp = true;
  m.updatedAt = now;
  const left = active(m);
  if (m.kind === 'duel' || left.length < 2) finish(m, 'gave-up', now, left.map((q) => q.id));
  else tick(m, now);
  return { ok: true };
}

// ------------------------------------------------------------------ what a seat sees

function playedSong(m: MatchState, index: number): PlayedSong {
  const s = m.songs[index];
  const results: PlayedSong['results'] = {};
  for (const q of m.players) {
    const r = q.results[index];
    if (r?.final) results[q.id] = { points: r.points, r: r.r };
  }
  return {
    index, set: setOf(m, index),
    song: { id: s.id, title: s.title, artists: s.artists, featuredArtists: s.featuredArtists, year: s.year, ...(s.artworkUrl ? { artworkUrl: s.artworkUrl } : {}) },
    results,
  };
}

/**
 * The match as one seat may see it (`token` null: someone with only the link). Songs and other players' answers
 * show only for songs this seat has finished. `brief` leaves the songs out (the Your games list).
 */
export function viewOf(m: MatchState, token: string | null, now: number, brief = false): MatchView {
  const rules = turnRules(m.game);
  const me = seatOf(m, token);
  const over = m.status === 'over';
  const players: PlayerView[] = m.players.map((p) => ({
    id: p.id, name: p.name, score: p.score, done: p.next, outAt: p.outAt, ...(p.gaveUp ? { gaveUp: true } : {}), info: rules.publicInfo(p.data),
    lastPlayedAt: p.lastPlayedAt, me: p === me, ...(over ? { data: p.data } : {}),
  }));
  const cur = me ? me.results[me.next] : undefined;
  const songs: PlayedSong[] = [];
  if (me && !brief) for (let i = 0; i < me.next; i++) songs.push(playedSong(m, i));
  return {
    code: m.code, game: m.game, kind: m.kind, settings: m.settings, status: m.status, end: m.end, createdAt: m.createdAt, now,
    total: total(m),
    sets: Array.from({ length: m.settings.sets }, (_, i) => ({
      no: i + 1, openedAt: m.openedAt[i] ?? null, deadline: setDeadline(m, i),
    })),
    openSet: m.openedAt.length,
    players,
    me: me && {
      id: me.id, name: me.name, next: me.next, outAt: me.outAt, data: me.data,
      canPlay: m.status === 'open' && me.outAt === null && me.next < total(m) && setOf(m, me.next) <= m.openedAt.length,
      current: cur && !cur.final ? { index: me.next, startedAt: cur.startedAt, elapsedMs: Math.max(0, now - cur.startedAt) } : null,
    },
    songs,
    winners: m.winners,
    series: seriesView(m),
    rematch: m.rematch,
    canJoin: canJoin(m),
    shared: m.shared,
  };
}

/** The running series score, shown from the first rematch on (this match included once it is over). */
function seriesView(m: MatchState) {
  if (m.series.played < 1) return null;
  const s = m.status === 'over' ? seriesAfter(m) : m.series;
  return { played: s.played, rows: m.players.map((p) => ({ playerId: p.id, name: p.name, wins: s.wins[p.token] ?? 0 })) };
}
