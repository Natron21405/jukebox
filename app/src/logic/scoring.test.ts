import { describe, expect, it } from 'vitest';
import { artistPoints, closestYearPoints, scoreClosestYearRound } from './scoring';

describe('Closest Year points table', () => {
  const rows: Array<[number, number]> = [
    [0, 750], [1, 600], [2, 450], [3, 350], [4, 250], [5, 150], [6, 100], [7, 50], [8, 0], [30, 0],
  ];
  it.each(rows)('distance %i -> %i points (both directions)', (d, pts) => {
    expect(closestYearPoints(1990 + d, 1990)).toBe(pts);
    expect(closestYearPoints(1990 - d, 1990)).toBe(pts);
  });
  it('no guess scores nothing', () => {
    expect(closestYearPoints(null, 1990)).toBe(0);
    expect(closestYearPoints(undefined, 1990)).toBe(0);
  });
});

describe('artist bonus', () => {
  it('is 250 for a hit and 0 otherwise', () => {
    expect(artistPoints(true)).toBe(250);
    expect(artistPoints(false)).toBe(0);
  });
  it('adds to the year points, and counts even with no year guess', () => {
    expect(scoreClosestYearRound(1990, 1990, true)).toEqual({ distance: 0, yearPoints: 750, artistPoints: 250, total: 1000 });
    expect(scoreClosestYearRound(1995, 1990, false).total).toBe(150);
    expect(scoreClosestYearRound(1999, 1990, true).total).toBe(250);
    expect(scoreClosestYearRound(null, 1990, true)).toEqual({ distance: null, yearPoints: 0, artistPoints: 250, total: 250 });
  });
});
