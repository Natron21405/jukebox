import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withTitleChecks } from './logic/titleChecks';
import type { Song } from './logic/types';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('songs.json title fields (tools/title-checks.mjs)', () => {
  it('titleAliases and titleDecoys are up to date (else run: node tools/title-checks.mjs)', () => {
    const raw = read('../public/songs.json');
    const songs: Song[] = JSON.parse(raw);
    const aliases = JSON.parse(read('../../tools/title-aliases.json'));
    const ids = new Set(songs.map((s) => s.id));
    expect(Object.keys(aliases).filter((id) => !ids.has(id))).toEqual([]);
    const fresh = JSON.stringify(withTitleChecks(songs, aliases).songs);
    expect(fresh === raw).toBe(true); // compared as text: never print song details
  }, 120_000);
});
