import { decadeOf } from './decades';
import { songBankOf } from './family';
import { chosenDecades } from './decades';
import type { Rng } from './rng';
import { chosenGenres, chosenPopularity, fitsGenres, fitsPopularity, pickSong, type Genre, type Popularity } from './songMix';

export interface PoolSong {
  id: string;
  year: number;
  genres?: readonly string[];
  pop?: number;
}

export interface SelectionFilters {
  /** Songs already played in this game. */
  playedThisGame: Iterable<string>;
  /** Songs played in earlier games (the persistent history). */
  playedEarlier?: Iterable<string>;
  /** Host year-range setting, inclusive. */
  yearRange?: { min: number; max: number };
  /** Decade start years to draw from (1980 means 1980-1989). Missing means every decade. */
  decades?: readonly number[];
  /** Genres to draw from (a song needs one of them). Missing means every genre. */
  genres?: readonly Genre[];
  /** Hits / Everything / Deep cuts. Missing means Everything. */
  popularity?: Popularity;
  /**
   * When every song has been played in earlier games, start again from them (only this game's songs are skipped)
   * instead of running out. On for the Family bank and Nathan's playlist, which are far smaller than the usual bank.
   */
  reuseEarlier?: boolean;
}

/**
 * The host's song choices (decades, genres, popularity) from a room's settings, ready for the filters.
 * A Family room (#/host/family) plays its whole small bank whatever was chosen, and starts the bank again once used up.
 * A Nathan's playlist room (/nathan) follows the choices, and also starts again once used up.
 */
export function songChoices(settings: Record<string, unknown> | null | undefined): Pick<SelectionFilters, 'decades' | 'genres' | 'popularity' | 'reuseEarlier'> {
  const bank = songBankOf(settings);
  if (bank === 'family') return { decades: undefined, genres: undefined, popularity: undefined, reuseEarlier: true };
  return { decades: chosenDecades(settings), genres: chosenGenres(settings), popularity: chosenPopularity(settings), ...(bank === 'nathan' ? { reuseEarlier: true } : {}) };
}

export type SelectionResult<T> =
  | { status: 'ok'; song: T; remaining: number }
  | {
      status: 'exhausted';
      /** True if clearing earlier-games history would make songs available (so the host can be offered a reset). */
      resetWouldHelp: boolean;
    };

function eligible<T extends PoolSong>(pool: readonly T[], f: SelectionFilters, includeEarlier: boolean): T[] {
  const skip = new Set<string>([...f.playedThisGame]);
  if (includeEarlier) for (const id of f.playedEarlier ?? []) skip.add(id);
  const decades = f.decades ? new Set(f.decades) : null;
  return pool.filter(
    (s) => !skip.has(s.id)
      && (!f.yearRange || (s.year >= f.yearRange.min && s.year <= f.yearRange.max))
      && (!decades || decades.has(decadeOf(s.year)))
      && fitsGenres(s, f.genres)
      && fitsPopularity(s, f.popularity),
  );
}

/** Songs that may still be chosen: never played (this or earlier games), inside the year range. */
export function availableSongs<T extends PoolSong>(pool: readonly T[], f: SelectionFilters): T[] {
  return eligible(pool, f, true);
}

export function chooseNextSong<T extends PoolSong>(pool: readonly T[], f: SelectionFilters, rng: Rng): SelectionResult<T> {
  let avail = eligible(pool, f, true);
  if (avail.length === 0 && f.reuseEarlier) avail = eligible(pool, f, false);
  if (avail.length === 0) {
    return { status: 'exhausted', resetWouldHelp: eligible(pool, f, false).length > 0 };
  }
  return { status: 'ok', song: pickSong(avail, rng), remaining: avail.length - 1 };
}
