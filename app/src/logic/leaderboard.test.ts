import { describe, expect, it } from 'vitest';
import { ordinal, rankBoard, rankOf, suddenDeathBoard } from './leaderboard';

const p = (id: string, total: number, hits?: number) => ({ id, name: id.toUpperCase(), total, hits });

describe('leaderboard ordering', () => {
  it('Closest Year: most points first', () => {
    expect(rankBoard('closestYear', [p('a', 3), p('b', 9), p('c', 5)]).map((r) => [r.id, r.rank])).toEqual([['b', 1], ['c', 2], ['a', 3]]);
  });
  it('Closest Year ignores any hits count', () => {
    const r = rankBoard('closestYear', [p('a', 5, 9), p('b', 5, 0)]);
    expect(r.map((x) => x.rank)).toEqual([1, 1]);
  });
  it('Timeline: more cards first, then more artists guessed right', () => {
    const r = rankBoard('timeline', [p('a', 6, 1), p('b', 6, 4), p('c', 7, 0), p('d', 6, 2)]);
    expect(r.map((x) => x.id)).toEqual(['c', 'b', 'd', 'a']);
    expect(r.map((x) => x.rank)).toEqual([1, 2, 3, 4]);
  });
  it('Timeline: equal cards and equal artists share a rank, and the next rank skips', () => {
    const r = rankBoard('timeline', [p('a', 6, 2), p('b', 6, 2), p('c', 6, 2), p('d', 5, 9)]);
    expect(r.map((x) => x.rank)).toEqual([1, 1, 1, 4]);
  });
  it('Timeline: same cards but different artists do not tie', () => {
    expect(rankBoard('timeline', [p('a', 4, 1), p('b', 4, 2)]).map((x) => x.rank)).toEqual([1, 2]);
  });
  it('ties are listed by name so the order is steady', () => {
    expect(rankBoard('closestYear', [p('z', 2), p('m', 2), p('a', 2)]).map((x) => x.id)).toEqual(['a', 'm', 'z']);
  });
  it('does not change the input', () => {
    const input = [p('a', 1), p('b', 2)];
    rankBoard('closestYear', input);
    expect(input.map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('ranks', () => {
  it('everyone is listed, however many players there are', () => {
    const many = Array.from({ length: 20 }, (_, i) => p(`p${String(i).padStart(2, '0')}`, 20 - i));
    expect(rankBoard('closestYear', many).length).toBe(20);
  });
  it('a player far down the list still has a rank', () => {
    const many = Array.from({ length: 8 }, (_, i) => p(`p${i}`, 8 - i));
    expect(rankOf('closestYear', many, 'p7')).toBe(8);
    expect(rankOf('closestYear', many, 'nobody')).toBeNull();
  });
  it('tied players share the rank rankOf reports', () => {
    expect(rankOf('timeline', [p('a', 5, 1), p('b', 5, 1), p('c', 2, 0)], 'b')).toBe(1);
  });
});

describe('ordinal', () => {
  it('handles suffixes, including the teens', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 20, 21, 22, 101].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '20th', '21st', '22nd', '101st']);
  });
});

describe('final standings and place changes', () => {
  it('a settled tie for first puts the winner alone in 1st', async () => {
    const { finalStandings } = await import('./leaderboard');
    const rows = finalStandings('closestYear', [p('a', 9), p('b', 9), p('c', 4)], 'b');
    expect(rows.map((r) => [r.id, r.rank])).toEqual([['b', 1], ['a', 2], ['c', 3]]);
    expect(finalStandings('closestYear', [p('a', 9), p('c', 4)], 'a').map((r) => r.rank)).toEqual([1, 2]);
    expect(finalStandings('closestYear', [p('a', 9), p('c', 4)], null).map((r) => r.rank)).toEqual([1, 2]);
  });
  it('places the others in a sudden-death tie by how close they were in the tiebreaker', async () => {
    const { finalStandings, tiebreakRows } = await import('./leaderboard');
    const players = [p('a', 9), p('b', 9), p('c', 9), p('d', 9), p('e', 4)];
    const round = { kind: 'sudden_death', status: 'revealed', reveal: { rows: [
      { playerId: 'a', distance: 4 }, { playerId: 'b', distance: 1 }, { playerId: 'c', distance: 2 }, { playerId: 'd', distance: null },
    ] } };
    expect(finalStandings('closestYear', players, 'b', tiebreakRows(round)).map((r) => [r.id, r.rank]))
      .toEqual([['b', 1], ['c', 2], ['a', 3], ['d', 4], ['e', 5]]);
    // Equal distances share a place; a normal round is not a tiebreaker (the others share 2nd as before).
    const even = { ...round, reveal: { rows: [{ playerId: 'a', distance: 3 }, { playerId: 'b', distance: 0 }, { playerId: 'c', distance: 3 }, { playerId: 'd', distance: 5 }] } };
    expect(finalStandings('closestYear', players, 'b', tiebreakRows(even)).map((r) => r.rank)).toEqual([1, 2, 2, 4, 5]);
    expect(tiebreakRows({ ...round, kind: 'normal' })).toEqual([]);
  });
  it('place change compares the standings before and after the round', async () => {
    const { placeChange } = await import('./leaderboard');
    const players = [p('a', 10), p('b', 12), p('c', 8)];
    // Before the round: a 10, c 8, b 7 (b 3rd). Now b 12 is 1st: up 2. a and c each drop one place.
    const gained = new Map([['b', { total: 5 }], ['a', { total: 0 }]]);
    expect(placeChange('closestYear', players, gained, 'b')).toBe(2);
    expect(placeChange('closestYear', players, gained, 'a')).toBe(-1);
    expect(placeChange('closestYear', players, gained, 'c')).toBe(-1);
    expect(placeChange('closestYear', players, gained, 'nobody')).toBeNull();
  });
});

describe('sudden-death table', () => {
  const tied = [
    { id: 'a', name: 'Ann', total: 30 },
    { id: 'b', name: 'Bo', total: 30 },
    { id: 'c', name: 'Cy', total: 30 },
    { id: 'd', name: 'Di', total: 30 },
  ];
  it('ranks the tied players by this song, so only the closest is #1', () => {
    const rows = suddenDeathBoard('closestYear', tied, [
      { playerId: 'a', distance: 4 }, { playerId: 'b', distance: 1 }, { playerId: 'c', distance: null }, { playerId: 'd', distance: 4 },
    ]);
    expect(rows.map((r) => [r.id, r.rank])).toEqual([['b', 1], ['a', 2], ['d', 2], ['c', 4]]);
  });
  it('a tie on this song too: both stay #1 (another song follows), the rest below', () => {
    const rows = suddenDeathBoard('timeline', tied.slice(0, 3), [
      { playerId: 'a', distance: 0 }, { playerId: 'b', distance: 0 }, { playerId: 'c', distance: 2 },
    ]);
    expect(rows.map((r) => r.rank)).toEqual([1, 1, 3]);
  });
});
