import { CONFIG } from './config';
import type { Outcome } from './endgame';
import { rankBoard } from './leaderboard';
import type { NameTarget } from './lobby';
import { blitzPoints, liveNow, livePausedAt, liveSeg, type LivePause } from './speed';
import type { SpeedSuddenRow } from './speedSudden';

/**
 * Blitz rules, pure (no network, no DOM): the round's live timing, when a song is over, the reveal and its scores, the
 * host's Count it / Reject, the end of the game (ties go to the lower total answer time; a full tie for 1st plays sudden
 * death, see speedSudden.ts) and what a phone may do next.
 * Points per right answer come from blitzPoints (speed.ts).
 */

// ------------------------------------------------------------------ live timing (RoundRow.live)

/**
 * What the host writes to the public round row (server-clock epoch ms). `startAt` is when the song's audio starts
 * (re-stamped with the real start if the host's audio began late); answers are timed from it and the points slide from
 * maxPoints to minPoints until `endsAt`. `stage` is always 0 in Blitz (the server's submit_guess reads it).
 */
export interface BlitzLive extends LivePause { startAt: number; endsAt: number; stage: 0 }

/** `seg` carries the resume count across a re-stamp (see LivePause). */
export function makeBlitzLive(startAt: number, seconds: number, seg = 0): BlitzLive {
  const live: BlitzLive = { startAt: Math.round(startAt), endsAt: Math.round(startAt + seconds * 1000), stage: 0 };
  if (seg) live.seg = seg;
  return live;
}

/** Read a round's live JSON; null when it is missing or not Blitz timing. */
export function blitzLive(raw: unknown): BlitzLive | null {
  const r = raw as { startAt?: unknown; endsAt?: unknown } | null | undefined;
  if (!r || typeof r.startAt !== 'number' || typeof r.endsAt !== 'number' || !Number.isFinite(r.startAt) || !Number.isFinite(r.endsAt)) return null;
  const live: BlitzLive = { startAt: r.startAt, endsAt: r.endsAt, stage: 0 };
  const paused = livePausedAt(raw);
  if (paused !== null) live.pausedAt = paused;
  if (liveSeg(raw)) live.seg = liveSeg(raw);
  return live;
}

/** Where a song is, at server time `now`: the "Get ready" countdown, playing, or out of time. Paused: frozen where it stopped. */
export type BlitzClock = { phase: 'ready'; msToStart: number } | { phase: 'playing'; elapsedMs: number; msLeft: number } | { phase: 'over' };
export function blitzClock(live: BlitzLive | null, at: number): BlitzClock {
  if (!live) return { phase: 'ready', msToStart: CONFIG.blitz.countdownMs };
  const now = liveNow(live, at);
  if (now < live.startAt) return { phase: 'ready', msToStart: live.startAt - now };
  if (now < live.endsAt) return { phase: 'playing', elapsedMs: now - live.startAt, msLeft: live.endsAt - now };
  return { phase: 'over' };
}

/** "2.4s": an answer time, one decimal. */
export function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

// ------------------------------------------------------------------ the round

/** One guess as the host has it (text included), with the verdict it holds now (null = not checked yet). */
export interface BlitzGuess {
  id: string;
  playerId: string;
  tryNo: number;
  elapsedMs: number | null;
  text: string;
  verdict: 'right' | 'wrong' | 'pass' | null;
}

/**
 * Is the song over before its time? Everyone expected has it, or has used every try with each one checked.
 * `expected` = players still in (connected, or connected when the song started). Nobody expected: not over.
 */
export function blitzRoundDone(expected: readonly string[], guesses: readonly Pick<BlitzGuess, 'playerId' | 'verdict'>[], maxTries = CONFIG.blitz.maxTries): boolean {
  if (expected.length === 0) return false;
  return expected.every((id) => {
    const mine = guesses.filter((g) => g.playerId === id && g.verdict !== 'pass');
    if (mine.some((g) => g.verdict === 'right')) return true;
    return mine.length >= maxTries && mine.every((g) => g.verdict !== null);
  });
}

/** A guess on the reveal: what the checker said, and the host's override (null = the checker stands). */
export interface BlitzRevealGuess {
  id: string;
  tryNo: number;
  text: string;
  elapsedMs: number;
  checker: boolean;
  override: boolean | null;
}
export const guessCounts = (g: Pick<BlitzRevealGuess, 'checker' | 'override'>): boolean => g.override ?? g.checker;

export interface BlitzRevealRow {
  playerId: string;
  guesses: BlitzRevealGuess[];
  /** The answer that scored: the earliest guess that counts. Null: none did. */
  rightMs: number | null;
  points: number;
  /** 1 = first to get it this song. Null when they did not. */
  order: number | null;
}

export interface BlitzSongInfo { id: string; title: string; artists: string[]; featuredArtists: string[]; year: number }

/** The public reveal of one Blitz song (rounds.reveal). */
export interface BlitzReveal {
  mode: 'blitz';
  kind: 'normal';
  song: BlitzSongInfo;
  target: NameTarget;
  /** Seconds the song ran for (points slide over this). */
  seconds: number;
  rows: BlitzRevealRow[];
  /** Songs played so far, this one included, and the game's length. */
  roundsPlayed: number;
  roundsTotal: number;
  outcome: Outcome;
}

/** Score one player's guesses: the earliest (by try) that counts scores blitzPoints for its time. */
function scoreRow(playerId: string, guesses: BlitzRevealGuess[], seconds: number): Omit<BlitzRevealRow, 'order'> {
  const hit = [...guesses].sort((a, b) => a.tryNo - b.tryNo).find(guessCounts);
  return { playerId, guesses, rightMs: hit ? hit.elapsedMs : null, points: hit ? blitzPoints(hit.elapsedMs, seconds) : 0 };
}

/** Number the players who got it by their time (fastest = 1; equal times share). */
function withOrder(rows: Omit<BlitzRevealRow, 'order'>[]): BlitzRevealRow[] {
  const times = rows.filter((r) => r.rightMs !== null).map((r) => r.rightMs!).sort((a, b) => a - b);
  return rows.map((r) => ({ ...r, order: r.rightMs === null ? null : times.indexOf(r.rightMs) + 1 }));
}

/**
 * The song's rows. `checker` says whether a guess names the song (isGuessRight); `overrides` holds the host's calls by
 * guess id. Passes are left out (Blitz has none). Every player in `playerIds` gets a row, guesses or not.
 */
export function buildBlitzRows(
  playerIds: readonly string[], guesses: readonly BlitzGuess[], checker: (text: string) => boolean, seconds: number,
  overrides: ReadonlyMap<string, boolean | null> = new Map(),
): BlitzRevealRow[] {
  const ids = [...new Set([...playerIds, ...guesses.map((g) => g.playerId)])];
  return withOrder(ids.map((id) => scoreRow(id, guesses
    .filter((g) => g.playerId === id && g.verdict !== 'pass')
    .sort((a, b) => a.tryNo - b.tryNo)
    .map((g) => ({ id: g.id, tryNo: g.tryNo, text: g.text, elapsedMs: g.elapsedMs ?? 0, checker: checker(g.text), override: overrides.get(g.id) ?? null })), seconds)));
}

/**
 * Count it (true) / Reject (false) / back to the checker (null) on one guess of a revealed song. Returns the new rows
 * and, for the player it belongs to, how their points and answer time changed (to apply to their totals).
 */
export function applyBlitzOverride(rows: readonly BlitzRevealRow[], seconds: number, guessId: string, value: boolean | null):
  { rows: BlitzRevealRow[]; playerId: string; pointsDelta: number; msDelta: number } | null {
  const owner = rows.find((r) => r.guesses.some((g) => g.id === guessId));
  if (!owner) return null;
  const next = withOrder(rows.map((r) => (r !== owner ? r : scoreRow(r.playerId, r.guesses.map((g) => (g.id === guessId ? { ...g, override: value } : g)), seconds))));
  const after = next.find((r) => r.playerId === owner.playerId)!;
  return { rows: next, playerId: owner.playerId, pointsDelta: after.points - owner.points, msDelta: (after.rightMs ?? 0) - (owner.rightMs ?? 0) };
}

// ------------------------------------------------------------------ the game

/**
 * A Blitz player's standing. `timeMs` is the total answer time over their right answers (shown in stats, no longer a
 * tiebreak: a tie for 1st goes straight to sudden death); it is kept in the players.artist_hits column, which Blitz has no other use for (see README "Decisions").
 */
export interface BlitzStanding { id: string; name: string; score: number; timeMs: number }

/** The leaderboard for Blitz: points only; equal points share a place (a tie for 1st at the end plays sudden death). */
export const blitzBoard = (players: readonly BlitzStanding[]) =>
  rankBoard('blitz', players.map((p) => ({ id: p.id, name: p.name, total: p.score })));

/**
 * After a song: carry on, or (after the last one) the winner. A tie on points for 1st goes straight to sudden death
 * (logic/speedSudden.ts), as in every live game. Lower ties share a place.
 */
export function blitzOutcome(roundsPlayed: number, roundsTotal: number, players: readonly BlitzStanding[]): Outcome {
  if (roundsPlayed < roundsTotal || players.length === 0) return { status: 'continue' };
  const board = blitzBoard(players);
  const tied = board.filter((r) => r.rank === 1);
  if (tied.length > 1) return { status: 'suddenDeath', contenders: tied.map((r) => r.id) };
  return { status: 'winner', winnerId: board[0].id, decidedBy: 'score' };
}

/** The public reveal of a Blitz sudden-death song. Points are shown but never added to the totals. */
export interface BlitzSuddenReveal {
  mode: 'blitz';
  kind: 'sudden_death';
  song: BlitzSongInfo;
  target: NameTarget;
  seconds: number;
  rows: SpeedSuddenRow[];
  roundsPlayed: number;
  roundsTotal: number;
  outcome: Outcome;
  /** Which sudden-death song in a row this was (1, 2, 3…), for the CONFIG.suddenDeathMaxSongs cap. Older reveals: none. */
  suddenNo?: number;
}

// ------------------------------------------------------------------ a phone's answer box

/** One of this player's guesses as the phone sees it (public row, no text). */
export interface MyGuess { tryNo: number; verdict: 'right' | 'wrong' | 'pass' | null; points: number; elapsed_ms: number | null; created_at: string }

export type GuessBoxStatus =
  | { kind: 'ready'; triesLeft: number }
  | { kind: 'checking' }
  | { kind: 'right'; points: number; elapsedMs: number | null }
  | { kind: 'locked'; until: number; triesLeft: number }
  | { kind: 'out' };

/**
 * What the phone's answer box shows, from its own guesses and the server time. After a wrong answer the box waits
 * lockoutMs from when the phone saw the verdict (`wrongSeenAt`, server ms), or from when the guess was sent if that is
 * unknown (after a reload). The server's own wait counts from the guess, which comes first, so it is over by then.
 */
export function guessBoxStatus(mine: readonly MyGuess[], now: number, wrongSeenAt: number | null = null,
  o: { maxTries: number; lockoutMs: number } = CONFIG.blitz): GuessBoxStatus {
  const tries = [...mine].filter((g) => g.verdict !== 'pass').sort((a, b) => a.tryNo - b.tryNo);
  const right = tries.find((g) => g.verdict === 'right');
  if (right) return { kind: 'right', points: right.points, elapsedMs: right.elapsed_ms };
  if (tries.some((g) => g.verdict === null)) return { kind: 'checking' };
  const left = Math.max(0, o.maxTries - tries.length);
  if (left === 0) return { kind: 'out' };
  const last = tries[tries.length - 1];
  if (last) {
    // From when it was seen, so the countdown always starts at the full wait (the sent time is on the server's clock,
    // which can be a hair ahead of this phone's estimate of it).
    const until = (wrongSeenAt ?? Date.parse(last.created_at)) + o.lockoutMs;
    if (now < until) return { kind: 'locked', until, triesLeft: left };
  }
  return { kind: 'ready', triesLeft: left };
}

/**
 * When a phone saw a wrong verdict, for the wait after it: now if it is fresh, else (found after a refresh) shortly
 * after the guess was sent, so a refresh does not restart the wait. Server-clock ms.
 */
export function wrongSeenAt(createdAt: string, now: number): number {
  const sent = Date.parse(createdAt);
  return Number.isFinite(sent) ? Math.min(now, sent + CONFIG.blitz.verdictSeenWithinMs) : now;
}

/**
 * End-of-game numbers from the stored reveals: songs played, and per player the songs named, the fastest answer and the
 * average answer time. The average counts right answers only (a miss has no answer time), so it is the mean of the same
 * times the fastest is picked from. Sudden-death songs are left out, like the points.
 */
export function blitzGameStats(reveals: readonly unknown[]): { songs: number; players: Map<string, { named: number; fastestMs: number | null; avgMs: number | null }> } {
  const rv = reveals.filter((r): r is BlitzReveal => (r as BlitzReveal | null)?.mode === 'blitz' && (r as { kind?: string }).kind !== 'sudden_death');
  const players = new Map<string, { named: number; fastestMs: number | null; avgMs: number | null }>();
  const sums = new Map<string, number>();
  for (const r of rv) {
    for (const row of r.rows) {
      const cur = players.get(row.playerId) ?? { named: 0, fastestMs: null, avgMs: null };
      if (row.rightMs !== null) {
        cur.named += 1;
        cur.fastestMs = cur.fastestMs === null ? row.rightMs : Math.min(cur.fastestMs, row.rightMs);
        const sum = (sums.get(row.playerId) ?? 0) + row.rightMs;
        sums.set(row.playerId, sum);
        cur.avgMs = Math.round(sum / cur.named);
      }
      players.set(row.playerId, cur);
    }
  }
  return { songs: rv.length, players };
}
