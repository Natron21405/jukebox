import { CONFIG } from './config';
import type { Outcome } from './endgame';
import { closestYearOutcome } from './endgame';
import type { BlitzRevealRow, BlitzSongInfo } from './blitz';
import { guessCounts } from './blitz';
import type { NameTarget } from './lobby';
import { rankBoard } from './leaderboard';
import { liveNow, livePausedAt, liveSeg, snippetPoints, type LivePause } from './speed';

/**
 * Snippet rules, pure (no network, no DOM). A song is one round played in stages: clip 0 (1 s), then its answer window,
 * clip 1 (3 s, replayed from the same start point), its window, and so on (CONFIG.snippet.clipSeconds). One guess or
 * pass per clip; the first right one scores snippetPoints(stage) and that player sits out the rest of the song.
 * A tie for 1st at the end plays sudden death: one song with the Blitz rules among the tied players only, and the
 * order they name it in settles their places (see resolveSnippetSudden).
 */

// ------------------------------------------------------------------ live timing (RoundRow.live)

/**
 * The host writes this to the public round row each time a stage starts (server-clock ms). `startAt` is when this
 * clip starts (the server times answers from it), `clipEndsAt` when it stops, `endsAt` when its answer window closes.
 */
export interface SnippetLive extends LivePause { stage: number; startAt: number; clipEndsAt: number; endsAt: number }

export const lastStage = () => CONFIG.snippet.clipSeconds.length - 1;
export const clipMs = (stage: number) => (CONFIG.snippet.clipSeconds[stage] ?? 0) * 1000;

/** `seg` carries the resume count across a re-stamp (see LivePause). */
export function makeSnippetLive(stage: number, startAt: number, seg = 0): SnippetLive {
  const s = Math.round(startAt);
  const clipEndsAt = s + clipMs(stage);
  const live: SnippetLive = { stage, startAt: s, clipEndsAt, endsAt: clipEndsAt + CONFIG.snippet.windowSeconds * 1000 };
  if (seg) live.seg = seg;
  return live;
}

/**
 * Resume a paused Snippet song at `at` (server ms). Paused during a clip: that clip plays again from its start after
 * the short "Next clip" beat (a 1- or 3-second clip cut in the middle is no use, and Snippet points do not depend on
 * time). Paused before a clip or in its answer window: everything carries on from where it stopped.
 */
export function resumeSnippetLive(live: SnippetLive, at: number): SnippetLive {
  const p = livePausedAt(live);
  if (p === null) return { ...live };
  if (p >= live.startAt && p < live.clipEndsAt) {
    const fresh = makeSnippetLive(live.stage, at + CONFIG.snippet.nextClipMs);
    fresh.seg = liveSeg(live) + 1;
    return fresh;
  }
  const by = Math.max(0, at - p);
  const out: SnippetLive = { stage: live.stage, startAt: live.startAt + by, clipEndsAt: live.clipEndsAt + by, endsAt: live.endsAt + by, seg: liveSeg(live) + 1 };
  return out;
}

/** Read a round's live JSON; null when it is missing or not Snippet timing. */
export function snippetLive(raw: unknown): SnippetLive | null {
  const r = raw as Partial<Record<keyof SnippetLive, unknown>> | null | undefined;
  if (!r) return null;
  const nums = [r.stage, r.startAt, r.clipEndsAt, r.endsAt];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const live: SnippetLive = { stage: r.stage as number, startAt: r.startAt as number, clipEndsAt: r.clipEndsAt as number, endsAt: r.endsAt as number };
  const paused = livePausedAt(raw);
  if (paused !== null) live.pausedAt = paused;
  if (liveSeg(raw)) live.seg = liveSeg(raw);
  return live;
}

/** The whole song at most: countdown, every clip, every window and the gaps between them (for the round's ends_at). */
export function snippetMaxSeconds(): number {
  const c = CONFIG.snippet;
  const clips = c.clipSeconds.reduce((a, b) => a + b, 0);
  return Math.ceil(c.countdownMs / 1000 + clips + c.clipSeconds.length * c.windowSeconds + (c.clipSeconds.length - 1) * (c.nextClipMs / 1000)
    + c.clipSeconds.length * (c.stageGraceMs / 1000) + 2);
}

/** Where a song is at server time `now`: before a clip ("Get ready" / "Next clip"), the clip, its answer window, or past it. */
export type SnippetClock =
  | { phase: 'ready'; stage: number; msToStart: number }
  | { phase: 'clip'; stage: number; elapsedMs: number; msLeft: number }
  | { phase: 'window'; stage: number; msLeft: number }
  | { phase: 'over'; stage: number };

export function snippetClock(live: SnippetLive | null, at: number): SnippetClock {
  if (!live) return { phase: 'ready', stage: 0, msToStart: CONFIG.snippet.countdownMs };
  const now = liveNow(live, at);
  if (now < live.startAt) return { phase: 'ready', stage: live.stage, msToStart: live.startAt - now };
  if (now < live.clipEndsAt) return { phase: 'clip', stage: live.stage, elapsedMs: now - live.startAt, msLeft: live.clipEndsAt - now };
  if (now < live.endsAt) return { phase: 'window', stage: live.stage, msLeft: live.endsAt - now };
  return { phase: 'over', stage: live.stage };
}

/** "1-second clip", "3-second clip". */
export const clipName = (stage: number) => `${CONFIG.snippet.clipSeconds[stage] ?? '?'}-second clip`;

// ------------------------------------------------------------------ the round

/** One guess as the host has it (text included), with the verdict it holds now (null = not checked yet). */
export interface SnippetGuess {
  id: string;
  playerId: string;
  stage: number;
  elapsedMs: number | null;
  text: string;
  verdict: 'right' | 'wrong' | 'pass' | null;
}

type Slim = Pick<SnippetGuess, 'playerId' | 'stage' | 'verdict'>;

/** Has this player got it (a right verdict on any clip)? */
const gotIt = (id: string, guesses: readonly Slim[]) => guesses.some((g) => g.playerId === id && g.verdict === 'right');

/** Everyone expected has it (the song can go straight to the reveal). Nobody expected: false. */
export function snippetAllGot(expected: readonly string[], guesses: readonly Slim[]): boolean {
  return expected.length > 0 && expected.every((id) => gotIt(id, guesses));
}

/** Every expected player still in has a checked guess or a pass on this clip (its window can close early). */
export function snippetStageDone(expected: readonly string[], guesses: readonly Slim[], stage: number): boolean {
  if (expected.length === 0) return false;
  return expected.every((id) => gotIt(id, guesses) || guesses.some((g) => g.playerId === id && g.stage === stage && g.verdict !== null));
}

/**
 * What the host does now: wait, start the next clip, or end the song. The window closes when its time is up (plus a
 * short grace for answers already on their way) or once everyone still in has answered or passed; the song ends once
 * everyone has it, or after the last clip's window.
 */
export function snippetStep(live: SnippetLive, now: number, expected: readonly string[], guesses: readonly Slim[]): 'wait' | 'next-clip' | 'reveal' {
  if (livePausedAt(live) !== null) return 'wait'; // nothing moves on while the host has paused
  if (snippetAllGot(expected, guesses)) return 'reveal';
  const closed = snippetStageDone(expected, guesses, live.stage) || now >= live.endsAt + CONFIG.snippet.stageGraceMs;
  if (!closed) return 'wait';
  return live.stage >= lastStage() ? 'reveal' : 'next-clip';
}

/** A guess on the reveal: what the checker said, and the host's override (null = the checker stands). */
export interface SnippetRevealGuess {
  id: string;
  stage: number;
  text: string;
  elapsedMs: number;
  checker: boolean;
  override: boolean | null;
}

export interface SnippetRevealRow {
  playerId: string;
  /** Typed guesses, by clip (passes are left out). */
  guesses: SnippetRevealGuess[];
  /** Clips this player passed on. */
  passes: number[];
  /** The clip they got it on (the earliest guess that counts). Null: they did not. */
  stage: number | null;
  points: number;
}

/** The public reveal of one Snippet song (rounds.reveal). */
export interface SnippetReveal {
  mode: 'snippet';
  kind: 'normal';
  song: BlitzSongInfo;
  target: NameTarget;
  rows: SnippetRevealRow[];
  /** Songs played so far, this one included, and the game's length. */
  roundsPlayed: number;
  roundsTotal: number;
  outcome: Outcome;
}

function scoreRow(r: Omit<SnippetRevealRow, 'stage' | 'points'>): SnippetRevealRow {
  const hit = [...r.guesses].sort((a, b) => a.stage - b.stage).find(guessCounts);
  return { ...r, stage: hit ? hit.stage : null, points: hit ? snippetPoints(hit.stage) : 0 };
}

/** The song's rows: every player in `playerIds` gets one, guesses or not. `checker` says whether a guess names the song. */
export function buildSnippetRows(
  playerIds: readonly string[], guesses: readonly SnippetGuess[], checker: (text: string) => boolean,
  overrides: ReadonlyMap<string, boolean | null> = new Map(),
): SnippetRevealRow[] {
  const ids = [...new Set([...playerIds, ...guesses.map((g) => g.playerId)])];
  return ids.map((id) => {
    const mine = guesses.filter((g) => g.playerId === id).sort((a, b) => a.stage - b.stage);
    return scoreRow({
      playerId: id,
      passes: mine.filter((g) => g.verdict === 'pass').map((g) => g.stage),
      guesses: mine.filter((g) => g.verdict !== 'pass').map((g) => ({
        id: g.id, stage: g.stage, text: g.text, elapsedMs: g.elapsedMs ?? 0, checker: checker(g.text), override: overrides.get(g.id) ?? null,
      })),
    });
  });
}

/** Count it (true) / Reject (false) / back to the checker (null) on one guess. Returns the new rows and the owner's points change. */
export function applySnippetOverride(rows: readonly SnippetRevealRow[], guessId: string, value: boolean | null):
  { rows: SnippetRevealRow[]; playerId: string; pointsDelta: number } | null {
  const owner = rows.find((r) => r.guesses.some((g) => g.id === guessId));
  if (!owner) return null;
  const after = scoreRow({ ...owner, guesses: owner.guesses.map((g) => (g.id === guessId ? { ...g, override: value } : g)) });
  return { rows: rows.map((r) => (r === owner ? after : r)), playerId: owner.playerId, pointsDelta: after.points - owner.points };
}

// ------------------------------------------------------------------ the game

/** The leaderboard for Snippet: points only; equal points share a place (a tie for 1st at the end plays sudden death). */
export const snippetBoard = (players: readonly { id: string; name: string; score: number }[]) =>
  rankBoard('snippet', players.map((p) => ({ id: p.id, name: p.name, total: p.score })));

/** After a song: carry on, or after the last one the winner, or sudden death among those tied for 1st. */
export function snippetOutcome(roundsPlayed: number, roundsTotal: number, players: readonly { id: string; score: number }[]): Outcome {
  if (roundsPlayed < roundsTotal || players.length === 0) return { status: 'continue' };
  return closestYearOutcome(players);
}

// ------------------------------------------------------------------ sudden death (one song with the Blitz rules)

/** A sudden-death row: the Blitz row, plus `distance` = the answer time (null: did not get it), the shared tiebreak key. */
export type SnippetSuddenRow = BlitzRevealRow & { distance: number | null };

/** The public reveal of a sudden-death song. Points are shown but never added to the totals. */
export interface SnippetSuddenReveal {
  mode: 'snippet';
  kind: 'sudden_death';
  song: BlitzSongInfo;
  target: NameTarget;
  seconds: number;
  rows: SnippetSuddenRow[];
  roundsPlayed: number;
  roundsTotal: number;
  outcome: Outcome;
}

export const withDistance = (rows: readonly BlitzRevealRow[]): SnippetSuddenRow[] => rows.map((r) => ({ ...r, distance: r.rightMs }));

/**
 * Who wins the sudden-death song: the fastest right answer among the contenders. Nobody got it, or the fastest time is
 * shared exactly: another song among those still level.
 */
export function resolveSnippetSudden(contenders: readonly string[], rows: readonly Pick<BlitzRevealRow, 'playerId' | 'rightMs'>[]): Outcome {
  if (contenders.length === 0) throw new Error('sudden death needs at least one contender');
  if (contenders.length === 1) return { status: 'winner', winnerId: contenders[0], decidedBy: 'suddenDeath' };
  const times = contenders.map((id) => ({ id, ms: rows.find((r) => r.playerId === id)?.rightMs ?? null }));
  const got = times.filter((t) => t.ms !== null) as Array<{ id: string; ms: number }>;
  if (got.length === 0) return { status: 'suddenDeath', contenders: [...contenders] };
  const best = Math.min(...got.map((t) => t.ms));
  const top = got.filter((t) => t.ms === best);
  if (top.length === 1) return { status: 'winner', winnerId: top[0].id, decidedBy: 'suddenDeath' };
  return { status: 'suddenDeath', contenders: top.map((t) => t.id) };
}

/**
 * Is the sudden-death song settled before its time? Yes once nobody can change the order any more: every tied player
 * still in (`expected`) has it or is out of tries; or someone has it and at most one player is still trying (that one
 * can only come after them). A player whose guess is not checked yet is still trying. Nobody has it yet: wait for
 * everyone (or the time), because the song may still find a winner.
 */
export function suddenSettled(expected: readonly string[], guesses: readonly Pick<SnippetGuess, 'playerId' | 'verdict'>[], maxTries = CONFIG.blitz.maxTries): boolean {
  if (expected.length === 0) return false;
  let right = 0;
  let trying = 0;
  for (const id of expected) {
    const mine = guesses.filter((g) => g.playerId === id && g.verdict !== 'pass');
    if (mine.some((g) => g.verdict === 'right')) right += 1;
    else if (mine.length < maxTries || mine.some((g) => g.verdict === null)) trying += 1;
  }
  return trying === 0 || (right > 0 && trying <= 1);
}

// ------------------------------------------------------------------ a phone's answer box

/** One of this player's guesses as the phone sees it (public row, no text). */
export interface MySnippetGuess { stage: number; verdict: 'right' | 'wrong' | 'pass' | null; points: number }

export type SnippetBoxStatus =
  | { kind: 'got'; stage: number; points: number }
  | { kind: 'checking' }
  /** Answered or passed on this clip: wait for the next one. */
  | { kind: 'done'; verdict: 'wrong' | 'pass' }
  /** May answer this clip. `last` is what happened on the clip before (null: nothing, or the first clip). */
  | { kind: 'ready'; last: 'wrong' | 'pass' | null };

export function snippetBoxStatus(mine: readonly MySnippetGuess[], stage: number): SnippetBoxStatus {
  const right = mine.find((g) => g.verdict === 'right');
  if (right) return { kind: 'got', stage: right.stage, points: right.points };
  if (mine.some((g) => g.verdict === null)) return { kind: 'checking' };
  const here = mine.find((g) => g.stage === stage);
  if (here) return { kind: 'done', verdict: here.verdict as 'wrong' | 'pass' };
  const before = mine.find((g) => g.stage === stage - 1);
  return { kind: 'ready', last: before ? (before.verdict as 'wrong' | 'pass') : null };
}

/** End-of-game numbers from the stored reveals: songs played, and per player the songs named and their shortest clip. */
export function snippetGameStats(reveals: readonly unknown[]): { songs: number; players: Map<string, { named: number; bestStage: number | null }> } {
  const rv = reveals.filter((r): r is SnippetReveal => (r as SnippetReveal | null)?.mode === 'snippet' && (r as SnippetReveal).kind === 'normal');
  const players = new Map<string, { named: number; bestStage: number | null }>();
  for (const r of rv) {
    for (const row of r.rows) {
      const cur = players.get(row.playerId) ?? { named: 0, bestStage: null };
      if (row.stage !== null) {
        cur.named += 1;
        cur.bestStage = cur.bestStage === null ? row.stage : Math.min(cur.bestStage, row.stage);
      }
      players.set(row.playerId, cur);
    }
  }
  return { songs: rv.length, players };
}
