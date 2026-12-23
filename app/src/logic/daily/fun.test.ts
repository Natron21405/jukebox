import { describe, expect, it } from 'vitest';
import { funFacts, funStats } from './fun';
import type { DayPlay, DaySongs } from './play';

// Made-up songs only.
const song = (n: number, year: number) => ({ id: `t${n}`, title: `Song ${n}`, artists: ['A'], featuredArtists: [], year, previewUrl: 'x' });
const day = (date: string, number: number, years: number[], counts = true): DaySongs =>
  ({ date, number, counts, blitz: [0, 1, 2, 3, 4].map((i) => song(number * 10 + i, 1990)), closest_year: years.map((y, i) => song(number * 10 + 5 + i, y)) });
const half = (rs: unknown[], done = true) => ({ songs: rs.map((r) => ({ startedAt: 0, answeredAt: 1, final: true, points: 0, r })), next: 5, retries: 0, data: null, doneAt: done ? 1 : null });
const bz = (ms: Array<number | null>, done = true) => half(ms.map((m) => ({ tries: [], rightMs: m })), done);
const cy = (off: Array<number | null>, done = true) => half(off.map((d) => ({ year: d === null ? null : 1, distance: d })), done);
const play = (b: DayPlay['blitz'], c: DayPlay['closest_year']): DayPlay => ({ blitz: b, closest_year: c });
const Y = [1980, 1989, 1990, 2001, 2002];

describe('fun stats', () => {
  it('keeps the first of equal fastest guesses, counts exact years and adds up decades', () => {
    const f = funFacts([
      { songs: day('2027-01-05', 2, Y), play: play(bz([1800, null, 9000, 5000, 5000]), null) },
      { songs: day('2027-01-04', 1, Y), play: play(bz([4000, 1800, null, null, null]), cy([0, 3, 0, null, 6])) },
    ]);
    expect(f.fastest).toEqual({ ms: 1800, date: '2027-01-04', number: 1, title: 'Song 11' });
    expect(f.exact).toBe(2);
    expect(f.decades).toEqual([{ decade: 1980, songs: 2, off: 3 }, { decade: 1990, songs: 1, off: 0 }, { decade: 2000, songs: 1, off: 6 }]); // no year typed: left out
  });

  it('leaves out test days and games not finished', () => {
    const f = funFacts([
      { songs: day('2027-01-03', 0, Y, false), play: play(bz([500, 500, 500, 500, 500]), cy([0, 0, 0, 0, 0])) },
      { songs: day('2027-01-04', 1, Y), play: play(bz([700, null, null, null, null], false), cy([0, 0, 0, 0, 0], false)) },
    ]);
    expect(f).toEqual({ fastest: null, exact: 0, decades: [] });
  });

  it('shows a best decade after a week, from decades with enough songs', () => {
    const f = { fastest: null, exact: 0, decades: [{ decade: 1970, songs: 3, off: 0 }, { decade: 1980, songs: 8, off: 16 }, { decade: 1990, songs: 4, off: 8 }, { decade: 2000, songs: 9, off: 40 }] };
    expect(funStats(f, 6)).toMatchObject({ bestDecade: null, decadeIn: 1 });
    expect(funStats(f, 7)).toMatchObject({ bestDecade: { decade: 1980, off: 2 }, decadeIn: 0 }); // the 1970s: too few; level with the 1990s: more songs
    expect(funStats({ ...f, decades: f.decades.slice(0, 1) }, 9)).toMatchObject({ bestDecade: null, decadeIn: 0 });
  });
});
