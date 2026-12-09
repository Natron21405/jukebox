import { CONFIG } from './config';
import type { GameMode, LobbySettings } from './lobby';
import { MODE_LABELS } from './lobby';

/**
 * The mode registry: one object per game, so every screen (Choose a game, Setup, More options summary, lobby facts,
 * tutorials, phones) reads the same list instead of "is it Timeline?" branches. Pure data, no DOM.
 * The order here is the order on the Choose a game screen; the first entry is preselected.
 */
export interface ModeInfo {
  id: GameMode;
  /** Display name ("Closest Year"). */
  name: string;
  /** One or two plain sentences on how it plays (Choose a game card). */
  blurb: string;
  /** Short tags under the card: what you guess, how long it runs. */
  facts: readonly string[];
  /** Icon name in ui/icons (the Choose a game card and the Setup header). */
  icon: string;
  /** What sets the game's length, the stepper on Setup. */
  length: { key: LengthKey; label: string; unit: string };
  /** Players type a song title or an artist, chosen by the host (settings.nameTarget). */
  namesTarget: boolean;
  /** The More options timer tile, or null when the game has none (Snippet: clips grow on their own). */
  timer: { key: TimerKey; label: string } | null;
  /** Games scored by speed, played with typed guesses and suggestions (Blitz, Snippet). */
  speed: boolean;
}

export type LengthKey = 'rounds' | 'targetCards' | 'blitzSongs' | 'snippetSongs';
export type TimerKey = 'roundSeconds' | 'blitzSeconds';

export const MODES: readonly ModeInfo[] = [
  {
    id: 'closest_year',
    name: MODE_LABELS.closest_year,
    blurb: 'Hear a song, set its year and name the artist. Closer guesses score more.',
    facts: ['Year + artist', 'Rounds'],
    icon: 'gauge',
    length: { key: 'rounds', label: 'Rounds', unit: 'rounds' },
    namesTarget: false,
    timer: { key: 'roundSeconds', label: 'Time to answer' },
    speed: false,
  },
  {
    id: 'timeline',
    name: MODE_LABELS.timeline,
    blurb: 'Place each song in your own timeline, older to newer. First to fill it wins.',
    facts: ['Song order', 'Cards to win'],
    icon: 'timeline',
    length: { key: 'targetCards', label: 'Cards to win', unit: 'cards' },
    namesTarget: false,
    timer: { key: 'roundSeconds', label: 'Time to answer' },
    speed: false,
  },
  {
    id: 'blitz',
    name: MODE_LABELS.blitz,
    blurb: 'Type the song title or the artist before anyone else. Faster answers score more.',
    facts: ['Speed', 'Title or artist'],
    icon: 'bolt',
    length: { key: 'blitzSongs', label: 'Songs', unit: 'songs' },
    namesTarget: true,
    timer: { key: 'blitzSeconds', label: 'Time per song' },
    speed: true,
  },
  {
    id: 'snippet',
    name: MODE_LABELS.snippet,
    blurb: 'The clip starts tiny and grows. Name it on the shortest clip you can.',
    facts: ['Speed', 'Growing clip'],
    icon: 'stopwatch',
    length: { key: 'snippetSongs', label: 'Songs', unit: 'songs' },
    namesTarget: true,
    timer: null,
    speed: true,
  },
];

export const DEFAULT_MODE: GameMode = MODES[0].id;

const BY_ID = new Map(MODES.map((m) => [m.id, m]));

export function isGameMode(v: unknown): v is GameMode {
  return typeof v === 'string' && BY_ID.has(v as GameMode);
}

/** The registry entry for a mode. Unknown values (an old room, a typo) fall back to the default game. */
export function modeInfo(mode: unknown): ModeInfo {
  return BY_ID.get(mode as GameMode) ?? BY_ID.get(DEFAULT_MODE)!;
}

/** The game's length setting as stored ("15"), read from normalized settings. */
export function lengthOf(mode: GameMode, s: LobbySettings): number {
  return s[modeInfo(mode).length.key];
}

/** "15 rounds", "12 cards", "15 songs". */
export function lengthLabel(mode: GameMode, s: LobbySettings): string {
  const m = modeInfo(mode);
  return `${s[m.length.key]} ${m.length.unit}`;
}

/** Stepper range for a length or timer key. */
export function settingRange(key: LengthKey | TimerKey): { min: number; max: number; step: number } {
  return CONFIG.lobby[key];
}
