import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withTitleChecks } from './logic/titleChecks';
import { isTitleMatch } from './logic/titleMatcher';
import type { Song } from './logic/types';
// @ts-expect-error plain .mjs tool without types
import { findDuplicateGroups } from '../../tools/duplicates.mjs';

// The Family bank (#/host/family). Counts and ids only: never print song details.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const raw = read('../public/family-songs.json');
const songs: Song[] = JSON.parse(raw);

describe('app/public/family-songs.json', () => {
  it('has unique family ids, a clip, a title, an artist and a sensible year on every song', () => {
    expect(songs.length).toBeGreaterThan(100);
    expect(new Set(songs.map((s) => s.id)).size).toBe(songs.length);
    const now = new Date().getFullYear();
    const bad = songs.filter((s) => !/^family-\d{3}$/.test(s.id) || !/^https:\/\//.test(s.previewUrl ?? "") || !s.title || s.artists.length === 0
      || !Number.isInteger(s.year) || s.year < 1950 || s.year > now);
    expect(bad.map((s) => s.id)).toEqual([]);
  });

  it('has no duplicate songs', () => {
    const groups: { id: string }[][] = findDuplicateGroups(songs);
    expect(groups.map((g) => g.map((s) => s.id).join('+'))).toEqual([]);
  });

  it('titleAliases and titleDecoys are up to date (else run: node tools/family/build.mjs)', () => {
    const aliases = JSON.parse(read('../../tools/family/title-aliases.json'));
    expect(JSON.stringify(withTitleChecks(songs, aliases).songs) === raw).toBe(true);
  });

  it('every song can be named by typing its own title (symbol-only titles too)', () => {
    expect(songs.filter((s) => !isTitleMatch(s.title, s)).map((s) => s.id)).toEqual([]);
  });
});
