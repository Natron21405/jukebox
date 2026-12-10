import type { GameMode } from '../logic';
import { createHostGame, type HostGame, type HostGameDeps } from './hostGame';
import { createHostTimeline } from './hostTimeline';
import { createHostBlitz } from './hostBlitz';
import { createHostSnippet } from './hostSnippet';
import { createPhoneGame, type PhoneGame, type PhoneGameDeps } from './phoneGame';
import { createPhoneTimeline } from './phoneTimeline';
import { createPhoneBlitz } from './phoneBlitz';
import { createPhoneSnippet } from './phoneSnippet';

/**
 * The screen half of the mode registry (logic/modes.ts holds the data half): which host screens and which phone screens
 * run each game. host.ts and phone.ts create one of each per room and feed them every public update; each draws only
 * while the room is in its own mode and not in the lobby. A game that has no screens yet is simply left out.
 */
export const HOST_SCREENS: Partial<Record<GameMode, (root: HTMLElement, deps: HostGameDeps) => HostGame>> = {
  closest_year: createHostGame,
  timeline: createHostTimeline,
  blitz: createHostBlitz,
  snippet: createHostSnippet,
};

export const PHONE_SCREENS: Partial<Record<GameMode, (root: HTMLElement, deps: PhoneGameDeps) => PhoneGame>> = {
  closest_year: createPhoneGame,
  timeline: createPhoneTimeline,
  blitz: createPhoneBlitz,
  snippet: createPhoneSnippet,
};

/** One of each, for a room. */
export function makeAll<D, G>(screens: Partial<Record<GameMode, (root: HTMLElement, deps: D) => G>>, root: HTMLElement, deps: D): Partial<Record<GameMode, G>> {
  const out: Partial<Record<GameMode, G>> = {};
  for (const [mode, make] of Object.entries(screens) as Array<[GameMode, (root: HTMLElement, deps: D) => G]>) out[mode] = make(root, deps);
  return out;
}
