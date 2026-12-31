import { describe, expect, it } from 'vitest';
import type { HalfView } from './play';
import { byName, halfNote, leaguePlace, marksOf, newBestLabel, points, ranOut, shareLines, songLines, streakWeek, weekLabel, yearScale } from './view';

const song = { title: 'Paper Lantern', artists: ['The Fake Band'], year: 1984 };
const half = (...s: Array<{ points: number; r: unknown }>): HalfView => ({ started: true, done: true, played: s.length, score: s.reduce((t, x) => t + x.points, 0), songs: s.map((x, index) => ({ index, song, ...x })) } as unknown as HalfView);
const cy = (year: number | null, distance: number | null, points: number, artistHit = false) => ({ points, r: { year, distance, artistHit, artist: '' } });

describe('what the Daily pages say', () => {
  it('marks songs right, close or missed, and leaves unplayed ones empty', () => {
    const v = half(cy(1984, 0, 1000, true), cy(1986, 2, 450), cy(1950, 34, 0));
    expect(marksOf('closest_year', v)).toEqual(['right', 'close', 'miss', null, null]);
    expect(halfNote('closest_year', v)).toBe('1 exact');
    expect(songLines('closest_year', v.songs[0], true)).toEqual({ title: 'Paper Lantern · 1984', sub: 'You: 1984 · artist right' });
    expect(songLines('closest_year', half(cy(null, null, 0)).songs[0], true).sub).toBe('You: no year · no artist');
  });
  it('never colours a far-off year as close, not even with the artist right', () => {
    expect(marksOf('closest_year', half(cy(1972, 12, 250, true), cy(1976, 8, 250, true), cy(1977, 7, 50), cy(1984, 0, 750), cy(null, null, 250, true))))
      .toEqual(['miss', 'miss', 'close', 'right', 'miss']);
  });
  it('explains a song that ran out on its own, not one that was answered', () => {
    expect(ranOut('closest_year', half(cy(1984, 0, 750), cy(null, null, 0)))).toBe(2);
    expect(ranOut('closest_year', half(cy(1950, 34, 0)))).toBeNull();
  });
  it('puts a guess and the real year on whole decades, never less than 20 years', () => {
    expect(yearScale(1984, 1986, 2026)).toEqual({ from: 1980, to: 2000, ticks: [1980, 1990, 2000] });
    expect(yearScale(1983, 1981, 2026)).toEqual({ from: 1970, to: 1990, ticks: [1970, 1980, 1990] });
    expect(yearScale(2024, 2025, 2026)).toEqual({ from: 2010, to: 2026, ticks: [2010, 2020, 2026] }); // not on into the future
    expect(yearScale(1964, 1995, 2026)).toEqual({ from: 1960, to: 2000, ticks: [1960, 1970, 1980, 1990, 2000] });
    expect(yearScale(1950, 2026, 2026).ticks).toEqual([1950, 1970, 1990, 2010, 2026]);
    expect(yearScale(1960, 2021, 2021).ticks).toEqual([1960, 1980, 2000, 2021]); // 2020 would sit on top of 2021
  });
  it('never runs past this year, whatever the two years are', () => {
    for (const last of [2026, 2027, 2030, 2031]) for (let a = 1950; a <= last; a++) for (let b = 1950; b <= last; b++) {
      const { from, to, ticks } = yearScale(a, b, last);
      expect(to <= last && to >= Math.max(a, b) && from <= Math.min(a, b) && ticks.length <= 5 && ticks[ticks.length - 1] === to).toBe(true);
    }
  });
  it('writes the share text with the game address only', () => {
    const v = half(cy(1984, 0, 750));
    const lines = shareLines({ number: 3, streak: 0, site: 'game.test', blitz: half(), closestYear: v, summary: { blitz: null, closestYear: 750, total: 750 } as never });
    expect(lines).toEqual(['One Track Mind Daily #3', 'Closest Year 🟩🟥🟥🟥🟥 750', 'game.test']);
  });
  it('names weeks, places and bests', () => {
    expect(weekLabel('2026-12-14')).toBe('Dec 14 to 20');
    expect(weekLabel('2026-12-28')).toBe('Dec 28 to Jan 3');
    expect(points(7522)).toBe('7,522');
    expect(leaguePlace({ today: { rank: 2, of: 5 }, top: 9 }, true)).toBe('#2 of 5');
    expect(leaguePlace({ today: { rank: 2, of: 5 }, top: 9 }, false)).toBe('#2 so far');
    expect(leaguePlace({ today: null, top: 7880 }, false)).toBe('Top today 7,880');
    expect(leaguePlace({ today: null, top: null }, false)).toBe('No scores yet');
    expect(newBestLabel({ day: false, blitz: true, closestYear: true })).toBe('New best Blitz!');
    expect(byName([{ name: 'b' }, { name: 'A' }]).map((x) => x.name)).toEqual(['A', 'b']);
  });
  it('fills the streak week only for days with both games', () => {
    const day = (date: string, blitz: number | null, closestYear: number | null) => ({ date, blitz, closestYear });
    expect(streakWeek([day('2026-12-14', 1, 1), day('2026-12-15', 1, null), day('2026-12-16', null, null)], '2026-12-14', '2026-12-16'))
      .toEqual(['both', 'missed', 'today', 'later', 'later', 'later', 'later']);
  });
});
