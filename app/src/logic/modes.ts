import { CONFIG } from './config';
import type { GameMode, LobbySettings } from './lobby';

/**
 * The mode registry: one object per game, so every screen (Choose a game, Setup, More options summary, lobby facts,
 * tutorials, phones) reads the same list instead of "is it Timeline?" branches. Pure data, no DOM.
 * The order here is the order on Choose a game and on Play by message (both 2 x 2 grids, read left to right).
 */
export interface ModeInfo {
  id: GameMode;
  /** Display name ("Closest Year"). */
  name: string;
  /** One or two plain sentences on how it plays (Choose a game card, Setup header). */
  blurb: string;
  /** Short tags under the card: what you guess, how long it runs. */
  facts: readonly string[];
  /** Icon name in ui/kit.ts (the Choose a game card and the Setup header). */
  icon: 'gauge' | 'timeline' | 'bolt' | 'stopwatch';
  /** What sets the game's length, the stepper on Setup. `fact` is how the lobby says it ("15 rounds", "12 cards to win"). */
  length: { key: LengthKey; label: string; unit: string; fact: string };
  /** Players type a song title or an artist, chosen by the host (settings.nameTarget). */
  namesTarget: boolean;
  /**
   * The More options timer tile, or null when the game has none (Snippet: clips grow on their own).
   * `fact` follows the number in summaries ("40 s to answer"); `note` sits under the tile.
   */
  timer: { key: TimerKey; label: string; fact: string; note: string } | null;
  /** Games scored by speed, played with typed guesses and suggestions (Blitz, Snippet). */
  speed: boolean;
  /** The game's fixed rules, said once in a quiet line under the Setup page (never a control). Empty: none. */
  rulesLine: string;
}

export type LengthKey = 'rounds' | 'targetCards' | 'blitzSongs' | 'snippetSongs';
export type TimerKey = 'roundSeconds' | 'blitzSeconds';

const cyPoints = CONFIG.closestYear.pointsTable.map((r) => r.points);
const listOr = (xs: readonly (string | number)[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);

export const MODES: readonly ModeInfo[] = [
  {
    id: 'blitz',
    name: 'Blitz',
    blurb: 'Type the song title or the artist before anyone else. Faster answers score more.',
    facts: ['Speed', 'Title or artist'],
    icon: 'bolt',
    length: { key: 'blitzSongs', label: 'Songs', unit: 'songs', fact: 'songs' },
    namesTarget: true,
    timer: { key: 'blitzSeconds', label: 'Time per song', fact: 's per song', note: `Points slide ${CONFIG.blitz.maxPoints} → ${CONFIG.blitz.minPoints} as it runs.` },
    speed: true,
    rulesLine: `Suggestions appear as players type · ${CONFIG.blitz.maxTries} guesses, ${CONFIG.blitz.lockoutMs / 1000} s wait after a miss`,
  },
  {
    id: 'snippet',
    name: 'Snippet',
    blurb: 'The clip starts tiny and grows. Name it on the shortest clip you can.',
    facts: ['Speed', 'Growing clip'],
    icon: 'stopwatch',
    length: { key: 'snippetSongs', label: 'Songs', unit: 'songs', fact: 'songs' },
    namesTarget: true,
    timer: null,
    speed: true,
    rulesLine: `Clip grows ${CONFIG.snippet.clipSeconds.join(' → ')} s · ${CONFIG.snippet.windowSeconds + (CONFIG.snippet.extraWindowSeconds[0] ?? 0)} s to answer the first clip, ${CONFIG.snippet.windowSeconds} s the rest · players can pass`,
  },
  {
    id: 'closest_year',
    name: 'Closest Year',
    blurb: 'Hear a song, set its year and name the artist. Closer guesses score more.',
    facts: ['Year + artist', 'Rounds'],
    icon: 'gauge',
    length: { key: 'rounds', label: 'Rounds', unit: 'rounds', fact: 'rounds' },
    namesTarget: false,
    timer: { key: 'roundSeconds', label: 'Time to answer', fact: 's to answer', note: 'For each song.' },
    speed: false,
    rulesLine: `${listOr(cyPoints)} points by how close the year is. The artist counts too.`,
  },
  {
    id: 'timeline',
    name: 'Timeline',
    blurb: 'Place each song in your own timeline, older to newer. First to fill it wins.',
    facts: ['Song order', 'Cards to win'],
    icon: 'timeline',
    length: { key: 'targetCards', label: 'Cards to win', unit: 'cards', fact: 'cards to win' },
    namesTarget: false,
    timer: { key: 'roundSeconds', label: 'Time to answer', fact: 's to answer', note: 'For each song.' },
    speed: false,
    rulesLine: `Everyone starts with ${CONFIG.timeline.startingCards} cards. Place a song right to keep it.`,
  },
];

/** What an unknown or missing mode falls back to (an old room, bad storage). Not tied to the order above. */
export const DEFAULT_MODE: GameMode = 'closest_year';

/** Display names, from the registry. */
export const MODE_LABELS = Object.fromEntries(MODES.map((m) => [m.id, m.name])) as Record<GameMode, string>;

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

/** Snippet's clip steps, for the read-only "Clip grows" tile: seconds and the points for getting it on that step. */
export function clipSteps(): Array<{ seconds: number; points: number }> {
  return CONFIG.snippet.clipSeconds.map((seconds, i) => ({ seconds, points: CONFIG.snippet.points[i] ?? 0 }));
}
