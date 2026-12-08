// Offline test with made-up songs.  Run: node --test tools/apply-song-meta.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMeta, genresFor, genresOfTag, popularityFor, summarize } from './apply-song-meta.mjs';

test('tags map to major genres, a tag can feed two', () => {
  assert.deepEqual(genresOfTag('Hip-Hop'), ['hiphop']);
  assert.deepEqual(genresOfTag('dance-pop').sort(), ['dance', 'pop']);
  assert.deepEqual(genresOfTag('indie rock').sort(), ['alternative', 'rock']);
  assert.deepEqual(genresOfTag('Rap/Hip Hop'), ['hiphop']);
  assert.deepEqual(genresOfTag('seen live'), []);
  assert.deepEqual(genresOfTag('80s'), []);
  assert.deepEqual(genresOfTag('female vocalists'), []);
});

test('a song between two genres gets both; weak tags are dropped', () => {
  const g = genresFor({ tags: [{ name: 'country', count: 100 }, { name: 'pop', count: 60 }, { name: 'rock', count: 10 }, { name: 'seen live', count: 90 }] });
  assert.deepEqual(g, ['country', 'pop']);
});

test('Deezer genres count too, and no data means no genres', () => {
  assert.deepEqual(genresFor({ tags: [], deezerGenres: ['R&B'] }), ['rnb']);
  assert.deepEqual(genresFor({ tags: [{ name: 'favorites', count: 100 }] }), []);
  assert.deepEqual(genresFor(undefined), []);
});

test('popularity is a percentile within the decade, averaged over sources', () => {
  const songs = [
    { id: 'a', year: 1981 }, { id: 'b', year: 1985 }, { id: 'c', year: 1989 },
    { id: 'd', year: 2001 }, { id: 'e', year: 2002 }, { id: 'f', year: 2003 },
  ];
  const meta = new Map([
    ['a', { lastfmListeners: 10, deezerRank: 300 }],
    ['b', { lastfmListeners: 500, deezerRank: 100 }],
    ['c', { lastfmListeners: 9000, deezerRank: 900 }],
    ['d', { lastfmListeners: 1 }],
    ['e', { lastfmListeners: 2 }],
  ]);
  const pop = popularityFor(songs, meta);
  assert.equal(pop.get('c'), 1);
  assert.equal(pop.get('a'), 0.25); // listeners 0, rank 0.5
  assert.equal(pop.get('b'), 0.25); // listeners 0.5, rank 0
  assert.equal(pop.get('d'), 0);
  assert.equal(pop.get('e'), 1);
  assert.equal(pop.has('f'), false);
});

test('applyMeta adds fields, replaces old ones, and keeps everything else', () => {
  const songs = [
    { id: 'x', title: 'Made Up', artists: ['Nobody'], year: 1999, genres: ['rock'], pop: 0.1 },
    { id: 'y', title: 'Also Made Up', artists: ['Someone'], year: 1995 },
  ];
  const out = applyMeta(songs, [
    { id: 'x', lastfmListeners: 5, tags: [{ name: 'soul', count: 100 }] },
    { id: 'y', lastfmListeners: 50, tags: [] },
  ]);
  assert.deepEqual(out[0], { id: 'x', title: 'Made Up', artists: ['Nobody'], year: 1999, genres: ['rnb'], pop: 0 });
  assert.deepEqual(out[1], { id: 'y', title: 'Also Made Up', artists: ['Someone'], year: 1995, pop: 1 });
  assert.deepEqual(summarize(out), { total: 2, tagged: 1, multi: 0, scored: 2, perGenre: { pop: 0, rock: 0, hiphop: 0, rnb: 1, country: 0, dance: 0, alternative: 0, other: 0 } });
});
