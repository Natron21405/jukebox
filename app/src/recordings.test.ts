import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs tool without types
import { badVersion, isOriginal, problems, sameArtist } from '../../tools/recordings.mjs';

// Made-up songs only.
const song = { title: 'Paper Lantern?', artists: ['Vela'], artistAliases: [], featuredArtists: ['Marlow'] };
const refs = [
  { title: 'Paper Lantern? (feat. Marlow)', version: '', artist: 'Vela', album: 'Bright', seconds: 263, rank: 900 },
  { title: 'Paper Lantern? (Night Bus Remix)', version: '', artist: 'Vela', album: 'Remixes', seconds: 330, rank: 800 },
  { title: 'Paper Lantern', version: '', artist: 'Someone Vela', album: 'Other', seconds: 120, rank: 990 },
];
const track = (over = {}) => ({ name: 'Paper Lantern? (feat. Marlow)', artist: 'Vela', album: 'Bright', seconds: 264, ...over });

describe('is a clip the known recording? (tools/recordings.mjs)', () => {
  it('passes the original, also remastered, clean or as the radio edit', () => {
    expect(problems(song, track(), refs)).toEqual([]);
    expect(problems(song, track({ name: 'Paper Lantern? (2011 Remaster)' }), refs)).toEqual([]);
    expect(problems(song, track({ name: 'Paper Lantern? (Radio Edit)', seconds: 220 }), refs)).toEqual([]);
  });
  it('refuses a named remix even when the name only says "Radio"', () => {
    for (const name of ['Paper Lantern? (Low Tide "Up" Radio)', 'Paper Lantern? (Dana Poe Club)', 'Paper Lantern? - Dana Poe Mix', 'Paper Lantern? (Live)', 'Paper Lantern? (Re-Recorded Version)']) {
      expect(isOriginal(problems(song, track({ name }), refs)), name).toBe(false);
    }
  });
  it('refuses another artist whose name contains the right one', () => {
    expect(problems(song, track({ artist: 'Vela Stone' }), refs)).toEqual(['artist']);
    expect(sameArtist(song, 'Vela & Marlow')).toBe(true);
  });
  it('refuses a clip of another length, even with a clean name', () => {
    expect(problems(song, track({ name: 'Paper Lantern?', seconds: 330 }), refs)).toEqual(['length: 330 not 263']);
  });
  it('does not fail a song only because the second service lacks it', () => {
    expect(isOriginal(problems(song, track(), []))).toBe(true);
  });
  it('leaves words alone that belong to the song\'s own name', () => {
    expect(badVersion('Harbor (Slow Mix)', 'Harbor (Slow Mix)')).toBe(null);
  });
});
