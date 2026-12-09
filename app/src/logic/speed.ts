import { CONFIG } from './config';
import { isArtistMatch, type ArtistInfo } from './matcher';
import type { NameTarget } from './lobby';
import { isTitleMatch, type TitleInfo } from './titleMatcher';

/**
 * Shared rules for the speed games (Blitz, Snippet). Pure functions; the host screen calls them as guesses arrive.
 */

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
