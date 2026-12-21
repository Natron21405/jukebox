import { describe, expect, it } from 'vitest';
import { closestYearTurns, createMatch, normalizeMatchSettings, rematchArgs, type MatchSettings, type MatchSong } from './index';

const song: MatchSong = { id: 'x-1', title: 'Made Up Song', artists: ['Zorblat Quartet'], featuredArtists: [], year: 1990, previewUrl: 'https://example.test/a.m4a' };
const play = (settings: MatchSettings, year: number, artist = '') =>
  closestYearTurns.answer({ input: { year, artist }, prev: null, song, settings, data: closestYearTurns.initPlayer(null), elapsedMs: 1000 }).points;
const make = (settings: MatchSettings) => createMatch({
  code: 'AAAABBBB', game: 'closest_year', kind: 'duel', settings, songs: [song], now: 0, rng: () => 0.5, seats: [{ name: 'Ana', token: 't' }],
});

describe('Closest Year in turns: points scale', () => {
  const plain = normalizeMatchSettings({});

  it('a new match scores up to 1,000 a song', () => {
    const { settings } = make(plain);
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((d) => play(settings, 1990 + d))).toEqual([750, 600, 450, 350, 250, 150, 100, 50, 0]);
    expect(play(settings, 1990, 'Zorblat Quartet')).toBe(1000);
  });

  it('a match started before the change finishes on the old points', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((d) => play(plain, 1990 + d))).toEqual([5, 3, 2, 2, 1, 1, 0]);
    expect(play(plain, 1990, 'Zorblat Quartet')).toBe(7);
  });

  it('the rematch of an old match uses the new points', () => {
    const old = { ...make(plain), settings: plain };
    const next = createMatch(rematchArgs(old, 'CCCCDDDD', [song], 1, () => 0.5));
    expect(play(next.settings, 1990)).toBe(750);
  });
});
