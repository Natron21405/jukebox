import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withTitleChecks } from './logic/titleChecks';
import { isTitleMatch } from './logic/titleMatcher';
import type { Song } from './logic/types';
// @ts-expect-error plain .mjs tool without types
import { findDuplicateGroups } from '../../tools/duplicates.mjs';

// The Family bank (#/host/family) and Nathan's playlist (/nathan). Counts and ids only: never print song details.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const now = new Date().getFullYear();

describe.each([
  { bank: 'family', atLeast: 100, id: /^family-\d{3}$/ },
  { bank: 'nathan', atLeast: 1500, id: /^nathan-\d{4}$/ },
])('app/public/$bank-songs.json', ({ bank, atLeast, id }) => {
  const raw = read(`../public/${bank}-songs.json`);
  const songs: Song[] = JSON.parse(raw);

  it('has unique ids, a clip, a title, an artist and a sensible year on every song', () => {
    expect(songs.length).toBeGreaterThan(atLeast);
    expect(new Set(songs.map((s) => s.id)).size).toBe(songs.length);
    const bad = songs.filter((s) => !id.test(s.id) || !/^https:\/\//.test(s.previewUrl ?? "") || !s.title || s.artists.length === 0
      || !Number.isInteger(s.year) || s.year < 1950 || s.year > now);
    expect(bad.map((s) => s.id)).toEqual([]);
  });

  it('has no duplicate songs', () => {
    const groups: { id: string }[][] = findDuplicateGroups(songs);
    expect(groups.map((g) => g.map((s) => s.id).join('+'))).toEqual([]);
  });

  it('titleAliases and titleDecoys are up to date (else run: node tools/<bank>/build.mjs)', () => {
    const aliases = JSON.parse(read(`../../tools/${bank}/title-aliases.json`));
    expect(JSON.stringify(withTitleChecks(songs, aliases).songs) === raw).toBe(true);
  });

  it('every song can be named by typing its own title (symbol-only titles too)', () => {
    expect(songs.filter((s) => !isTitleMatch(s.title, s)).map((s) => s.id)).toEqual([]);
  });
});
