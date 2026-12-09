import { CONFIG } from './config';

export type GameMode = 'timeline' | 'closest_year' | 'blitz' | 'snippet';

export interface LobbySettings {
  /** Timeline: first to this many cards wins. */
  targetCards: number;
  /** Closest Year: number of rounds. */
  rounds: number;
  roundSeconds: number;
  /** Blitz: number of songs. */
  blitzSongs: number;
  /** Snippet: number of songs. */
  snippetSongs: number;
  /** Blitz: seconds each song plays. */
  blitzSeconds: number;
  /** Auto-advance: seconds the answer stays up before the game moves on by itself. 0 = off (the host presses Next). */
  autoAdvance: number;
}

/** Where the song plays: the host's screen (one speaker in the room) or every player's phone (play from anywhere). */
export type AudioOutput = 'host' | 'phones';
export const AUDIO_LABELS: Record<AudioOutput, string> = { host: 'Host screen', phones: 'Phones' };

/** Can new players join once the game has started? On unless the host turned it off (settings.lateJoin === false). */
export function lateJoinAllowed(raw: Record<string, unknown> | null | undefined): boolean {
  return raw?.lateJoin === undefined ? CONFIG.lobby.lateJoinDefault : raw.lateJoin !== false;
}

/** "Off" or "10 s": how the auto-advance setting reads on the setup screen and in the lobby. */
export const autoAdvanceLabel = (seconds: number): string => (seconds <= 0 ? 'Off' : `${seconds} s`);

/** The room's sound setting. Anything missing or unknown means the host screen (the default). */
export function audioOutput(raw: Record<string, unknown> | null | undefined): AudioOutput {
  return raw?.audio === 'phones' ? 'phones' : CONFIG.lobby.audioDefault;
}

/** Display names. The mode registry (modes.ts) holds everything else about each game. */
export const MODE_LABELS: Record<GameMode, string> = { timeline: 'Timeline', closest_year: 'Closest Year', blitz: 'Blitz', snippet: 'Snippet' };

/** Blitz and Snippet: what players name for the whole game. */
export type NameTarget = 'title' | 'artist';
export const NAME_TARGET_LABELS: Record<NameTarget, string> = { title: 'Song title', artist: 'Artist' };
/** The room's "Players name the" setting (settings.nameTarget). Anything missing or unknown means the song title. */
export function nameTarget(raw: Record<string, unknown> | null | undefined): NameTarget {
  return raw?.nameTarget === 'artist' ? 'artist' : 'title';
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function pick(raw: unknown, range: { min: number; max: number }, fallback: number): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : fallback;
  return clamp(n, range.min, range.max);
}

/** Room settings as stored are loose JSON: fill in defaults and clamp to what the lobby allows. */
export function normalizeSettings(raw: Record<string, unknown> | null | undefined): LobbySettings {
  const r = raw ?? {};
  const L = CONFIG.lobby;
  return {
    targetCards: pick(r.targetCards, L.targetCards, CONFIG.timeline.targetCards),
    rounds: pick(r.rounds, L.rounds, CONFIG.closestYear.rounds),
    roundSeconds: pick(r.roundSeconds, L.roundSeconds, CONFIG.roundSeconds),
    blitzSongs: pick(r.blitzSongs, L.blitzSongs, CONFIG.blitz.songs),
    snippetSongs: pick(r.snippetSongs, L.snippetSongs, CONFIG.snippet.songs),
    blitzSeconds: pick(r.blitzSeconds, L.blitzSeconds, CONFIG.blitz.seconds),
    autoAdvance: pick(r.autoAdvance, L.autoAdvance, L.autoAdvance.default),
  };
}

/** One step up or down for a setting, staying inside its allowed range. */
export function stepSetting(key: keyof LobbySettings, current: number, direction: 1 | -1): number {
  const range = CONFIG.lobby[key];
  return clamp(current + direction * range.step, range.min, range.max);
}

export type StartCheck = { ok: true } | { ok: false; reason: string };

/** The Start button is on once enough players are connected. Disconnected seats are kept but do not count. */
export function checkCanStart(players: ReadonlyArray<{ connected: boolean }>): StartCheck {
  const here = players.filter((p) => p.connected).length;
  const need = CONFIG.lobby.minPlayersToStart;
  if (here >= need) return { ok: true };
  return { ok: false, reason: need - here === 1 ? `Waiting for 1 more player` : `Waiting for ${need - here} more players` };
}

/** Typed room codes: letters only, upper case, at most the code length (spaces and digits are dropped). */
export function cleanRoomCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z]/g, '').slice(0, CONFIG.lobby.roomCodeLength);
}
