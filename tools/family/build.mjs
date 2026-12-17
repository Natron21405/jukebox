#!/usr/bin/env node
// Builds app/public/family-songs.json (the Family song bank, used by rooms made from #/host/family) from
// tools/family/candidates.json and the clips in tools/family/previews.json (tools/family/resolve.mjs), then writes
// the title checker's fields into it (tools/title-checks.mjs with tools/family/title-aliases.json).
// Prints counts only, never titles.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson } from '../lib.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const OUT = path.join(ROOT, 'app', 'public', 'family-songs.json');
const candidates = readJson(path.join(DIR, 'candidates.json'), []);
const previews = readJson(path.join(DIR, 'previews.json'), {});

const songs = [];
let missing = 0, yearGap = 0;
for (const c of candidates) {
  const p = previews[c.id];
  if (!p || p.failed) { missing++; continue; }
  if (p.releaseYear && Math.abs(p.releaseYear - c.year) > 1) yearGap++;
  songs.push({ ...c, previewUrl: p.previewUrl });
}
fs.writeFileSync(OUT, JSON.stringify(songs));
console.log(`Family songs: ${songs.length} with a clip, ${missing} without (left out). Year differs from Apple's release by 2+ years: ${yearGap}.`);
execFileSync('node', [path.join(ROOT, 'tools', 'title-checks.mjs'), '--songs', OUT, '--aliases', path.join(DIR, 'title-aliases.json')], { stdio: 'inherit' });
