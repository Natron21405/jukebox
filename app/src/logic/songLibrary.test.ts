import { describe, expect, it } from 'vitest';
import { exhaustedMessage, summarizePool } from './songLibrary';
import type { Song } from './types';

const pool: Song[] = ['a', 'b', 'c', 'd'].map((k, i) => ({
  id: `t-${k}`, title: `Made Up ${k.toUpperCase()}`, artists: [`Nobody ${k}`], featuredArtists: [], year: 1970 + i,
}));

describe('summarizePool', () => {
  it('counts played and available songs', () => {
    expect(summarizePool(pool, { played: ['t-a', 't-b'] })).toEqual({ total: 4, played: 2, available: 2 });
  });
  it('ignores ids that are not in the pool', () => {
    expect(summarizePool(pool, { played: ['gone-too'] })).toEqual({ total: 4, played: 0, available: 4 });
  });
});

describe('exhaustedMessage', () => {
  it('offers the reset only when it would help', () => {
    expect(exhaustedMessage(true)).toMatch(/available again/);
    expect(exhaustedMessage(false)).not.toMatch(/available again/);
  });
});
