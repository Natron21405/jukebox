#!/usr/bin/env node
// Builds app/public/nathan-songs.json (the bank of the /nathan version) from songs.json (one entry per playlist song,
// with the clip of the same recording) and meta.json (Deezer popularity), then writes the title checker's fields into
// it (tools/title-checks.mjs with title-aliases.json). Prints counts only.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson } from '../lib.mjs';
import { popularityFor } from '../apply-song-meta.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const OUT = path.join(ROOT, 'app', 'public', 'nathan-songs.json');
const songs = readJson(path.join(DIR, 'songs.json'), []);
const meta = new Map(readJson(path.join(DIR, 'meta.json'), []).map((m) => [m.id, m]));
// Popularity is ranked within this playlist, decade by decade, like the main bank does within its own.
const pop = popularityFor(songs, meta);
const out = songs.map((s) => (pop.has(s.id) ? { ...s, pop: pop.get(s.id) } : s));
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`Nathan's playlist: ${out.length} songs, ${out.filter((s) => s.pop !== undefined).length} with popularity.`);
execFileSync('node', [path.join(ROOT, 'tools', 'title-checks.mjs'), '--songs', OUT, '--aliases', path.join(DIR, 'title-aliases.json')], { stdio: 'inherit' });
