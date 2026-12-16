import test from 'node:test';
import assert from 'node:assert/strict';
import { flagsFor, clipKey } from './audit-versions.mjs';

const song = { title: 'Made Up Song', artists: ['Fake Band'], artistAliases: [] };

test('flags remix-style edits and mixes', () => {
  assert.deepEqual(flagsFor(song, { trackName: 'Made Up Song (Someone Radio Edit)', collectionName: 'Made Up Song EP', artistName: 'Fake Band' }), ['track:edit', 'track:radio']);
  assert.ok(flagsFor(song, { trackName: 'Made Up Song (DJ Extended Mix)', collectionName: 'X', artistName: 'Fake Band' }).includes('track:mix'));
});
test('original on a compilation is not flagged', () => {
  assert.deepEqual(flagsFor(song, { trackName: 'Made Up Song', collectionName: 'Greatest Hits', artistName: 'Fake Band & Friend' }), []);
});
test('karaoke by another act flags album and artist', () => {
  assert.deepEqual(flagsFor(song, { trackName: 'Made Up Song', collectionName: 'Karaoke Hits', artistName: 'Sing Along Stars' }), ['album:karaoke', 'artist']);
});
test('a word already in the song title is not a flag', () => {
  assert.deepEqual(flagsFor({ title: 'Made Up Song (Live)', artists: ['Fake Band'] }, { trackName: 'Made Up Song (Live)', collectionName: 'Live at X', artistName: 'Fake Band' }), []);
});
test('clipKey ignores host and query', () => {
  assert.equal(clipKey('https://a.example/x/y/aa/bb/cc.m4a?z=1'), 'aa/bb/cc.m4a');
});
