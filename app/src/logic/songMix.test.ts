import { describe, expect, it } from 'vitest';
import { seededRng } from './rng';
import { availableSongs, chooseNextSong, songChoices, type PoolSong } from './selection';
import {
  ALL_GENRES, chosenGenres, chosenPopularity, fitsGenres, fitsPopularity, genresSummary, mixDataReady, pickWeighted, songWeight, toggleGenre,
} from './songMix';

// Made-up songs: ids and years only, with genres and popularity.
const pool: PoolSong[] = [
  { id: 'm-1', year: 1985, genres: ['rock'], pop: 0.9 },
  { id: 'm-2', year: 1986, genres: ['country', 'pop'], pop: 0.2 },
  { id: 'm-3', year: 1995, genres: ['hiphop'], pop: 0.7 },
  { id: 'm-4', year: 1996, pop: 0.4 },
  { id: 'm-5', year: 2005, genres: ['pop'] },
];
const ids = (songs: readonly PoolSong[]) => songs.map((s) => s.id);

describe('genre and popularity settings', () => {
  it('reads every genre and Everything when nothing is set or the value is junk', () => {
    expect(chosenGenres({})).toEqual([...ALL_GENRES]);
    expect(chosenGenres({ genres: ['nope'] })).toEqual([...ALL_GENRES]);
    expect(chosenGenres({ genres: ['rock', 'pop', 'nope'] })).toEqual(['pop', 'rock']);
    expect(chosenPopularity(null)).toBe('everything');
    expect(chosenPopularity({ popularity: 'loud' })).toBe('everything');
    expect(chosenPopularity({ popularity: 'hits' })).toBe('hits');
  });

  it('toggles genres but never turns off the last one', () => {
    expect(toggleGenre(['rock'], 'rock')).toEqual(['rock']);
    expect(toggleGenre(['rock'], 'pop')).toEqual(['pop', 'rock']);
    expect(toggleGenre(['pop', 'rock'], 'pop')).toEqual(['rock']);
  });

  it('summarizes genres for the lobby', () => {
    expect(genresSummary([...ALL_GENRES])).toBe('All');
    expect(genresSummary(['rock'])).toBe('Rock');
    expect(genresSummary(['pop', 'hiphop'])).toBe('Pop · Hip-hop');
    expect(genresSummary(['pop', 'rock', 'country'])).toBe('3 genres');
  });

  it('a song in two genres fits either; untagged songs count as Other', () => {
    expect(fitsGenres(pool[1], ['country'])).toBe(true);
    expect(fitsGenres(pool[1], ['pop'])).toBe(true);
    expect(fitsGenres(pool[1], ['rock'])).toBe(false);
    expect(fitsGenres(pool[3], ['other'])).toBe(true);
    expect(fitsGenres(pool[3], ['rock'])).toBe(false);
    expect(fitsGenres(pool[3], [...ALL_GENRES])).toBe(true);
  });

  it('Hits and Deep cuts split by popularity; unscored songs only fit Mix and Everything', () => {
    expect(pool.filter((s) => fitsPopularity(s, 'hits')).map((s) => s.id)).toEqual(['m-1', 'm-3']);
    expect(pool.filter((s) => fitsPopularity(s, 'deep')).map((s) => s.id)).toEqual(['m-2', 'm-4']);
    expect(pool.filter((s) => fitsPopularity(s, 'mix'))).toHaveLength(5);
    expect(pool.filter((s) => fitsPopularity(s, 'everything'))).toHaveLength(5);
  });

  it('Mix leans toward hits; every other choice is even', () => {
    expect(songWeight(pool[0], 'everything')).toBe(1);
    expect(songWeight(pool[0], 'mix')).toBeGreaterThan(songWeight(pool[1], 'mix') * 3);
    const rng = seededRng(7);
    const two = [{ year: 2000, pop: 1 }, { year: 2000, pop: 0 }];
    let top = 0;
    for (let i = 0; i < 2000; i++) if (pickWeighted(two, 'mix', rng) === two[0]) top++;
    expect(top / 2000).toBeGreaterThan(0.8);
  });

  it('offers the choices only once most songs have the data', () => {
    expect(mixDataReady([])).toEqual({ genres: false, popularity: false });
    expect(mixDataReady(pool)).toEqual({ genres: true, popularity: true });
    expect(mixDataReady([{ year: 1990 }, { year: 1991, genres: ['pop'] }])).toEqual({ genres: false, popularity: false });
  });
});

describe('selection with genres and popularity', () => {
  it('reads the choices from room settings and filters the pool', () => {
    const f = { playedThisGame: [], ...songChoices({ genres: ['pop'], popularity: 'deep' }) };
    expect(ids(availableSongs(pool, f))).toEqual(['m-2']);
    const r = chooseNextSong(pool, f, seededRng(1));
    expect(r.status === 'ok' && r.song.id).toBe('m-2');
  });

  it('default settings change nothing: same picks as before for the same seed', () => {
    const plain = pool.map(({ id, year }) => ({ id, year }));
    const a = chooseNextSong(pool, { playedThisGame: [], ...songChoices({}) }, seededRng(99));
    const b = chooseNextSong(plain, { playedThisGame: [] }, seededRng(99));
    expect(a.status === 'ok' && a.song.id).toBe(b.status === 'ok' && b.song.id);
  });
});
