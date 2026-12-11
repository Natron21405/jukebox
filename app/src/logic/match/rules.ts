import type { GameMode } from '../lobby';
import type { Rng } from '../rng';
import type { MatchSettings, MatchSong } from './types';

/**
 * One game's rules in turn-based play. The engine (engine.ts) does seats, sets, clocks and deadlines; a game only says
 * how long a song takes, how an answer scores, and how a tie is broken. Each game keeps its own result shape (`r`)
 * and running player data; the phone screens for that game read the same shapes.
 */
export interface TurnRules {
  game: GameMode;
  /** How long one song takes once its clip starts (ms). The server adds CONFIG.turns.lateGraceMs on top. */
  limitMs(s: MatchSettings): number;
  /** Data drawn once for the whole match (Timeline: the starting pair everyone shares). */
  initShared(rng: Rng): unknown;
  /** A new player's running data (Timeline: the shared starting cards). */
  initPlayer(shared: unknown): unknown;
  /**
   * One answer for the song. `prev` is this player's result so far (the speed games take several tries), else null.
   * `elapsedMs` is the answer time from the start of the song (the phone's own measure, never more than the server's).
   * Returns the result to store, its points (counted once `final`), whether the song is done for this player, and the
   * player's running data after it (omit to keep it).
   * Junk input from a bad client must not throw: treat it as no answer.
   */
  answer(a: AnswerArgs): AnswerResult;
  /** The time ran out with no final answer: close the song (no points unless the game says otherwise). */
  timeout(a: { prev: unknown; song: MatchSong; settings: MatchSettings; data: unknown }): AnswerResult;
  /** Tie-break, smaller is better (Closest Year: total years off). Players level on score and this share the place. */
  tiebreak(data: unknown): number;
  /** What everyone may see about a player's running data (Timeline: the card count). */
  publicInfo(data: unknown): unknown;
}

export interface AnswerArgs {
  input: unknown;
  prev: unknown;
  song: MatchSong;
  settings: MatchSettings;
  data: unknown;
  elapsedMs: number;
}

export interface AnswerResult {
  r: unknown;
  points: number;
  final: boolean;
  data?: unknown;
}

/** Loose JSON helpers for reading client input safely. */
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown, max = 100): string => (typeof v === 'string' ? v.slice(0, max) : '');
export const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);
export const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
