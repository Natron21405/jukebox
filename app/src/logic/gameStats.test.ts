import { describe, expect, it } from 'vitest';
import { gameStats, statsFor } from './gameStats';

const cy = (kind: string, rows: Array<[string, number | null, boolean]>) =>
  ({ kind, rows: rows.map(([playerId, distance, artistHit]) => ({ playerId, distance, artistHit })) });
const tl = (kind: string, rows: Array<[string, boolean, boolean]>) =>
  ({ kind, rows: rows.map(([playerId, correct, artistHit]) => ({ playerId, correct, artistHit })) });

describe('end-of-game stats', () => {
  it('Closest Year: counts exact years and artists over normal rounds only', () => {
    const s = gameStats([
      cy('normal', [['a', 0, true], ['b', 2, true]]),
      cy('normal', [['a', 1, false], ['b', 0, true]]),
      cy('normal', [['a', 0, true], ['b', null, false]]),
      cy('sudden_death', [['a', 0, false], ['b', 3, false]]),
    ]);
    expect(s.rounds).toBe(3);
    expect(statsFor(s, 'a')).toEqual({ exact: 2, placed: 0, artists: 2 });
    expect(statsFor(s, 'b')).toEqual({ exact: 1, placed: 0, artists: 2 });
  });
  it('Timeline: counts correct placements and artists', () => {
    const s = gameStats([tl('normal', [['a', true, false], ['b', false, true]]), tl('normal', [['a', true, true], ['b', true, false]])]);
    expect(s.rounds).toBe(2);
    expect(statsFor(s, 'a')).toEqual({ exact: 0, placed: 2, artists: 1 });
    expect(statsFor(s, 'b')).toEqual({ exact: 0, placed: 1, artists: 1 });
  });
  it('a player who joined late or never answered reads as zeros; junk is ignored', () => {
    const s = gameStats([null, 'x', { kind: 'normal' }, cy('normal', [['a', 0, false]])]);
    expect(s.rounds).toBe(1);
    expect(statsFor(s, 'nobody')).toEqual({ exact: 0, placed: 0, artists: 0 });
  });
});

describe('best round', () => {
  const song = (n: number) => ({ id: `s${n}`, title: `Made Up ${n}`, artists: [`Band ${n}`], featuredArtists: [], year: 1980 + n });
  const rv = (n: number, kind: string, rows: Array<[string, number | null, boolean, number]>) =>
    ({ kind, roundsPlayed: n, song: song(n), rows: rows.map(([playerId, distance, artistHit, total]) => ({ playerId, distance, artistHit, total, yearPoints: total - (artistHit ? 2 : 0) })) });
  it('takes the highest-scoring normal round, the earliest on a tie, with a short reason', async () => {
    const { bestRound } = await import('./gameStats');
    const reveals = [
      rv(1, 'normal', [['a', 1, true, 5], ['b', 9, false, 0]]),
      rv(2, 'normal', [['a', 0, true, 7], ['b', 0, false, 5]]),
      rv(3, 'normal', [['a', 0, true, 7], ['b', null, true, 2]]),
      rv(3, 'sudden_death', [['a', 0, true, 99]]),
    ];
    expect(bestRound(reveals, 'a')).toEqual({ round: 2, points: 7, reason: 'exact year + artist', song: { title: 'Made Up 2', artists: ['Band 2'], year: 1982 } });
    expect(bestRound(reveals, 'b')!.reason).toBe('exact year');
    expect(bestRound([rv(1, 'normal', [['c', null, true, 2]])], 'c')!.reason).toBe('artist');
    expect(bestRound([rv(1, 'normal', [['c', 2, false, 2]])], 'c')!.reason).toBe('year off by 2');
    expect(bestRound([rv(1, 'normal', [['c', 8, true, 2]])], 'c')!.reason).toBe('artist'); // a year that scored nothing is left out
  });
  it('is null when the player never scored', async () => {
    const { bestRound } = await import('./gameStats');
    expect(bestRound([rv(1, 'normal', [['a', 9, false, 0]])], 'a')).toBeNull();
    expect(bestRound([null, 'junk'], 'a')).toBeNull();
  });
});

describe('gameSongList', () => {
  it('lists every revealed song in play order, marks tiebreak songs, skips anything else', async () => {
    const { gameSongList } = await import('./gameStats');
    const song = (t: string, y: number) => ({ id: t, title: t, artists: [`Band ${t}`], featuredArtists: [], year: y });
    const list = gameSongList([
      { kind: 'normal', song: song('Made Up One', 1971), rows: [] },
      null,
      { kind: 'normal', rows: [] },
      { kind: 'normal', song: song('Made Up Two', 1999), rows: [] },
      { kind: 'sudden_death', song: song('Made Up Three', 2004), rows: [] },
    ]);
    expect(list).toEqual([
      { n: 1, title: 'Made Up One', artists: ['Band Made Up One'], year: 1971, sudden: false },
      { n: 2, title: 'Made Up Two', artists: ['Band Made Up Two'], year: 1999, sudden: false },
      { n: 3, title: 'Made Up Three', artists: ['Band Made Up Three'], year: 2004, sudden: true },
    ]);
  });
});
