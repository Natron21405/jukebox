import { CONFIG } from './config';

export function yearDistance(guess: number, truth: number): number {
  return Math.abs(guess - truth);
}

/** A Closest Year points scale: what the year is worth by distance, and the artist. */
export interface ClosestYearScale { pointsTable: ReadonlyArray<{ maxDistance: number; points: number }>; artistBonus: number }

/** Today's scale: a perfect song (exact year and artist) is 1,000. */
export const CY_SCALE: ClosestYearScale = { pointsTable: CONFIG.closestYear.pointsTable, artistBonus: CONFIG.artistBonus };

/** Closest Year points for a year guess (no guess = 0). */
export function closestYearPoints(guess: number | null | undefined, truth: number, scale: ClosestYearScale = CY_SCALE): number {
  if (guess == null) return 0;
  const d = yearDistance(guess, truth);
  for (const row of scale.pointsTable) {
    if (d <= row.maxDistance) return row.points;
  }
  return 0;
}

export function artistPoints(artistHit: boolean, scale: ClosestYearScale = CY_SCALE): number {
  return artistHit ? scale.artistBonus : 0;
}

export interface ClosestYearRoundScore {
  distance: number | null;
  yearPoints: number;
  artistPoints: number;
  total: number;
}

export function scoreClosestYearRound(
  guess: number | null | undefined,
  truth: number,
  artistHit: boolean,
  scale: ClosestYearScale = CY_SCALE,
): ClosestYearRoundScore {
  const yearPts = closestYearPoints(guess, truth, scale);
  const artistPts = artistPoints(artistHit, scale);
  return {
    distance: guess == null ? null : yearDistance(guess, truth),
    yearPoints: yearPts,
    artistPoints: artistPts,
    total: yearPts + artistPts,
  };
}
