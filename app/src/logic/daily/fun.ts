import { CONFIG } from '../config';
import { bzResultOf } from '../match/blitz';
import type { CyResult } from '../match/closestYear';
import { decadeOf } from '../decades';
import type { DayPlay, DaySongs } from './play';

/**
 * The profile's fun stats (Nathan, 2026-12-23): fastest correct guess, exact years, best decade. Fair whatever the
 * number of songs. They come from the finished halves of days that count, and are read fresh each time (nothing stored).
 */

/** What the store adds up from a player's plays. The database does the same sums in SQL (`daily_fun`). */
export interface FunFacts {
  /** Quickest right Blitz title, the first one if equalled later. */
  fastest: FastestGuess | null;
  /** Closest Year answers with the exact year. */
  exact: number;
  /** Closest Year songs answered with a year, by the song's decade: how many, and their years off added up. */
  decades: DecadeFacts[];
}
export interface FastestGuess { ms: number; date: string; number: number; title: string }
export interface DecadeFacts { decade: number; songs: number; off: number }

/** What the profile shows. */
export interface FunStats {
  fastest: FastestGuess | null;
  exact: number;
  /** The decade with the fewest years off on average; null until there is enough to go on. */
  bestDecade: { decade: number; off: number } | null;
  /** Closest Year Dailies still to play before a best decade shows (0 once enough). */
  decadeIn: number;
}

/** The store's sums, over a player's days (used by the in-memory store; test days are left out here). */
export function funFacts(days: ReadonlyArray<{ songs: DaySongs; play: DayPlay }>): FunFacts {
  let fastest: FastestGuess | null = null;
  let exact = 0;
  const decades = new Map<number, DecadeFacts>();
  for (const { songs, play } of [...days].sort((a, b) => a.songs.date.localeCompare(b.songs.date))) {
    if (!songs.counts) continue;
    if (play.blitz?.doneAt != null) {
      play.blitz.songs.forEach((s, i) => {
        const ms = bzResultOf(s?.r).rightMs;
        if (ms !== null && (!fastest || ms < fastest.ms)) fastest = { ms, date: songs.date, number: songs.number, title: songs.blitz[i].title };
      });
    }
    if (play.closest_year?.doneAt != null) {
      play.closest_year.songs.forEach((s, i) => {
        const distance = (s?.r as Partial<CyResult> | null | undefined)?.distance;
        if (typeof distance !== 'number') return;
        if (distance === 0) exact++;
        const decade = decadeOf(songs.closest_year[i].year);
        const d = decades.get(decade) ?? { decade, songs: 0, off: 0 };
        decades.set(decade, { decade, songs: d.songs + 1, off: d.off + distance });
      });
    }
  }
  return { fastest, exact, decades: [...decades.values()].sort((a, b) => a.decade - b.decade) };
}

/** `cyDays`: Closest Year Dailies finished. A tie goes to the decade with more songs, then the later one. */
export function funStats(f: FunFacts, cyDays: number): FunStats {
  const D = CONFIG.daily;
  const decadeIn = Math.max(0, D.bestDecadeDays - cyDays);
  const best = decadeIn > 0 ? undefined : f.decades.filter((d) => d.songs >= D.bestDecadeSongs)
    .sort((a, b) => a.off / a.songs - b.off / b.songs || b.songs - a.songs || b.decade - a.decade)[0];
  return { fastest: f.fastest, exact: f.exact, bestDecade: best ? { decade: best.decade, off: best.off / best.songs } : null, decadeIn };
}
