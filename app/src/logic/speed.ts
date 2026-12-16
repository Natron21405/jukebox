import { CONFIG } from './config';
import { isArtistMatch, type ArtistInfo } from './matcher';
import type { NameTarget } from './lobby';
import { isTitleMatch, type TitleInfo } from './titleMatcher';

/**
 * Shared rules for the speed games (Blitz, Snippet). Pure functions; the host screen calls them as guesses arrive.
 */

/** Snippet: seconds to answer after this stage's clip (windowSeconds plus that stage's extraWindowSeconds). */
export function snippetWindowSeconds(stage: number): number {
  const c = CONFIG.snippet;
  return c.windowSeconds + (c.extraWindowSeconds[stage] ?? 0);
}

/** Snippet: the same in ms. */
export const snippetWindowMs = (stage: number) => snippetWindowSeconds(stage) * 1000;

/** Snippet: every stage's answer window added up, in seconds. */
export function snippetWindowsTotalSeconds(): number {
  return CONFIG.snippet.clipSeconds.reduce((sum, _len, i) => sum + snippetWindowSeconds(i), 0);
}

/** Blitz: points slide smoothly from maxPoints at 0 s to minPoints when the song's time runs out. Wrong or none: 0. */
export function blitzPoints(elapsedMs: number, windowSeconds: number): number {
  const { maxPoints, minPoints } = CONFIG.blitz;
  const t = Math.min(Math.max(elapsedMs, 0), windowSeconds * 1000) / (windowSeconds * 1000);
  return Math.round(maxPoints - (maxPoints - minPoints) * t);
}

/** Snippet: points for getting it on clip `stage` (0 = the 1-second clip). Out of range: 0. */
export function snippetPoints(stage: number): number {
  return CONFIG.snippet.points[stage] ?? 0;
}

/** Does a typed guess name the song, for what this game asks for (title or artist)? */
export function isGuessRight(guess: string, song: TitleInfo & ArtistInfo, target: NameTarget): boolean {
  return target === 'artist' ? isArtistMatch(guess, song) : isTitleMatch(guess, song);
}

// ------------------------------------------------------------------ host Pause (Blitz, Snippet)

/**
 * Pause in the speed games. The round's public `live` timing gets `pausedAt` (server ms): every clock reading stops
 * there (blitzClock / snippetClock), the server refuses guesses while it is set, and the round row is paused as in the
 * other games (paused_remaining_ms). Resume moves every time in `live` on by the length of the pause (resumeLive), so
 * points, time left and answer times carry on from where they were; `seg` counts the resumes so screens know to start
 * the clip again from the right spot.
 */
export interface LivePause { pausedAt?: number; seg?: number }

const LIVE_TIMES = ['startAt', 'clipEndsAt', 'endsAt'] as const;

/** When the round was paused (server ms), or null when it is running. */
export function livePausedAt(raw: unknown): number | null {
  const p = (raw as LivePause | null | undefined)?.pausedAt;
  return typeof p === 'number' && Number.isFinite(p) ? p : null;
}

/** The resume count (0 before any). */
export function liveSeg(raw: unknown): number {
  const s = (raw as LivePause | null | undefined)?.seg;
  return typeof s === 'number' && Number.isFinite(s) ? s : 0;
}

/** The clock reading to use: frozen at pausedAt while paused. */
export function liveNow(raw: unknown, now: number): number {
  const p = livePausedAt(raw);
  return p === null ? now : Math.min(now, p);
}

/** `live` paused at `at` (server ms). Already paused: unchanged. */
export function pauseLive<T extends object>(live: T, at: number): T & LivePause {
  if (livePausedAt(live) !== null) return { ...live };
  return { ...live, pausedAt: Math.round(at) };
}

/** `live` with every time moved on by `ms` (and no pause). */
export function shiftLive<T extends object>(live: T, ms: number): T & LivePause {
  const out = { ...live } as Record<string, unknown>;
  for (const k of LIVE_TIMES) if (typeof out[k] === 'number') out[k] = Math.round((out[k] as number) + ms);
  delete out.pausedAt;
  out.seg = liveSeg(live) + 1;
  return out as T & LivePause;
}

/** Resume at `at` (server ms): every time moves on by the length of the pause. Not paused: unchanged. */
export function resumeLive<T extends object>(live: T, at: number): T & LivePause {
  const p = livePausedAt(live);
  if (p === null) return { ...live };
  return shiftLive(live, Math.max(0, at - p));
}

/** A speed round is paused: the round row says so (host Pause) or its live timing does. */
export function speedPaused(r: { paused_remaining_ms?: number | null; live?: unknown } | null | undefined): boolean {
  return !!r && (r.paused_remaining_ms != null || livePausedAt(r.live) !== null);
}
