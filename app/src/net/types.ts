import type { Card } from '../logic';

export type Mode = 'timeline' | 'closest_year' | 'blitz' | 'snippet';
export type RoomStatus = 'lobby' | 'playing' | 'over';
export type RoundStatus = 'open' | 'closed' | 'revealed' | 'skipped';
export type RoundKind = 'normal' | 'sudden_death';

/** Rows as stored (snake_case, exactly what the database returns). */
export interface RoomRow {
  id: string;
  code: string;
  mode: Mode;
  status: RoomStatus;
  game_no: number;
  round_no: number;
  settings: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface PlayerRow {
  id: string;
  room_id: string;
  name: string;
  connected: boolean;
  score: number;
  artist_hits: number;
  timeline: Card[];
  joined_at: string;
}

/** Public round row. `reveal` stays null until the host reveals the round; it never holds anything before that. */
export interface RoundRow {
  id: string;
  room_id: string;
  game_no: number;
  round_no: number;
  kind: RoundKind;
  status: RoundStatus;
  started_at: string;
  ends_at: string | null;
  reveal: unknown | null;
  /** Set while the host has paused the round: the time it had left (ends_at is null then). Missing on old rows. */
  paused_remaining_ms?: number | null;
  /**
   * Sound on the phones only: the clip's streaming address (Apple's URL, never a copy), so each phone can play it.
   * Null when the host screen plays the sound. Missing on old rows.
   */
  clip_url?: string | null;
  /**
   * Blitz and Snippet: the round's live timing, written by the host (public, never song details). Each game defines its
   * own shape (game/blitz.ts, game/snippet.ts); times are server-clock milliseconds. Null until set; missing on old rows.
   */
  live?: Record<string, unknown> | null;
}

/** Blitz/Snippet verdict on a guess: null while the host has not checked it yet. 'pass' = Snippet "play more". */
export type GuessVerdict = 'right' | 'wrong' | 'pass';

/**
 * One typed guess (public row, without the text: the text stays private until the host reads it). Phones see their own
 * verdict arrive here; the host screen shows who has it.
 */
export interface GuessRow {
  id: string;
  round_id: string;
  room_id: string;
  player_id: string;
  /** 1, 2, ... per player per round. */
  try_no: number;
  /** Snippet: the clip (0 = first). Blitz: 0. */
  stage: number;
  /** Answer time in ms from when the song (or this clip) started, as accepted by the server. Null for a pass. */
  elapsed_ms: number | null;
  verdict: GuessVerdict | null;
  points: number;
  created_at: string;
}

/** What the host reads: the public row plus the typed text. */
export interface HostGuessRow extends GuessRow { text: string }

export interface GuessInput {
  text: string;
  /** The phone's own answer time (ms since the song or clip started for it). The server checks it against arrival. */
  elapsedMs: number | null;
  /** Snippet: the clip being answered (must be the round's current one). Blitz: 0. */
  stage: number;
  /** Snippet "Pass, play more": no text, verdict 'pass' at once. */
  pass?: boolean;
  /** Rules, from CONFIG (the server enforces them): tries per round, wait after a guess, one guess per clip. */
  maxTries: number;
  lockoutMs: number;
  perStage: boolean;
}

export type GuessFailReason =
  | 'no-seat' | 'no-round' | 'round-closed' | 'already-right' | 'pending' | 'no-tries' | 'locked-out' | 'wrong-stage' | 'stage-done' | 'paused' | 'not-started';
export type GuessRaw = { ok: true; guess: GuessRow } | { ok: false; reason: GuessFailReason };

export interface LockRow {
  round_id: string;
  player_id: string;
  room_id: string;
}

export interface AnswerRow {
  round_id: string;
  player_id: string;
  slot: number | null;
  year: number | null;
  artist_guess: string;
  locked: boolean;
  artist_override: boolean | null;
}

export interface AnswerInput {
  slot?: number | null;
  year?: number | null;
  artist?: string;
  lock?: boolean;
}

export interface PlayerResult {
  id: string;
  score?: number;
  artist_hits?: number;
  timeline?: Card[];
}

/** `closed`: the game has started and the host is not letting new players in (existing seats can still come back). */
export type JoinFailReason = 'no-room' | 'empty' | 'too-long' | 'taken' | 'full' | 'closed';
export type JoinKind = 'new' | 'resumed' | 'reclaimed';

/** What the backend returns for a join attempt. */
export type JoinRaw =
  | { ok: true; kind: JoinKind; room_id: string; player_id: string; seat_token: string; name: string }
  | { ok: false; reason: JoinFailReason };

export type SubmitRaw = { ok: true; locked: boolean } | { ok: false; reason: 'no-seat' | 'no-round' | 'round-closed' | 'already-locked' };

/** Change answer: take back a lock while the round is open. */
export type UnlockRaw = { ok: true } | { ok: false; reason: 'no-seat' | 'no-round' | 'round-closed' };

export type RenameFailReason = 'no-seat' | 'not-lobby' | 'empty' | 'too-long' | 'taken';
/** Change name in the lobby. `name` is the cleaned name as stored. */
export type RenameRaw = { ok: true; name: string } | { ok: false; reason: RenameFailReason };

export interface CreatedRoom {
  room_id: string;
  code: string;
  host_token: string;
}

/** What a phone gets to rebuild itself: never the song, never other players' answers. */
export interface MyState {
  player: PlayerRow;
  room: RoomRow;
  round: RoundRow | null;
  answer: AnswerRow | null;
}

/** What the host screen gets to rebuild itself (includes the secret current song id and all answers). */
export interface HostState {
  room: RoomRow;
  players: PlayerRow[];
  round: (RoundRow & { song_id: string }) | null;
  answers: AnswerRow[];
  locked_player_ids: string[];
  played_this_game: string[];
  /** Songs from earlier games: this room's (database) plus this device's (added by HostSession). */
  played_earlier: string[];
}

export type Change =
  | { table: 'rooms'; event: 'INSERT' | 'UPDATE' | 'DELETE'; row: RoomRow }
  | { table: 'players'; event: 'INSERT' | 'UPDATE' | 'DELETE'; row: PlayerRow }
  | { table: 'rounds'; event: 'INSERT' | 'UPDATE' | 'DELETE'; row: RoundRow }
  | { table: 'round_locks'; event: 'INSERT' | 'UPDATE' | 'DELETE'; row: LockRow }
  | { table: 'guesses'; event: 'INSERT' | 'UPDATE' | 'DELETE'; row: GuessRow };

export type Unsubscribe = () => void | Promise<void>;
