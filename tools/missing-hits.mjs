#!/usr/bin/env node
// List the most-streamed songs of big artists that are not in the game yet.
//   node tools/missing-hits.mjs [--per-artist 8] [--chunk-bytes 55000]
// Reads data/work/artist-top.json (from fetch-song-meta.mjs) and app/public/songs.json.
// Writes data/work/missing-hits-1.tsv, -2.tsv, ... (artist, fans, title, deezerRank; tab-separated),
// each under --chunk-bytes so a chunk fits in one message. Prints counts only.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, norm, readJson } from './lib.mjs';
import { cleanTitle } from './resolve-previews.mjs';
import { isRemoved, loadRemovedTitles } from './removed-songs.mjs';

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : def; };
const perArtist = Number(arg('--per-artist', 8));
const chunkBytes = Number(arg('--chunk-bytes', 55000));
const removed = loadRemovedTitles();
const BANNED = /\b(live|karaoke|remix|instrumental|acoustic|demo|sped up|slowed|edit)\b/i;

const st = readJson(path.join(ROOT, 'data/work/artist-top.json'), null);
if (!st) { console.log('missing-hits: data/work/artist-top.json not found; run fetch-song-meta first'); process.exit(1); }
const raw = readJson(path.join(ROOT, 'app/public/songs.json'), []);
const songs = Array.isArray(raw) ? raw : raw.songs;

const have = new Set();
const titlesByArtistWord = new Map();
for (const s of songs) {
  for (const a of [...(s.artists || []), ...(s.featuredArtists || [])]) have.add(`${norm(a)}#${cleanTitle(s.title)}`);
  const t = cleanTitle(s.title);
  if (!titlesByArtistWord.has(t)) titlesByArtistWord.set(t, []);
  titlesByArtistWord.get(t).push((s.artists || []).map(norm).join(' '));
}
const inPool = (artist, title) => {
  const a = norm(artist);
  const t = cleanTitle(title);
  if (have.has(`${a}#${t}`)) return true;
  // same title by a credit that contains this artist (duets, "A & B")
  return (titlesByArtistWord.get(t) || []).some((credit) => ` ${credit} `.includes(` ${a} `));
};

const rows = [];
let artists = 0;
let skippedHave = 0;
const order = Object.entries(st.top)
  .map(([key, tracks]) => ({ info: st.info[key], tracks }))
  .filter((x) => x.info)
  .sort((a, b) => (b.info.listeners || 0) - (a.info.listeners || 0));
for (const { info, tracks } of order) {
  const seen = new Set();
  let n = 0;
  for (const t of tracks) {
    const ct = cleanTitle(t.name);
    if (!ct || seen.has(ct) || BANNED.test(t.name) || isRemoved({ title: t.name }, removed)) continue;
    seen.add(ct);
    if (inPool(info.name, t.name)) { skippedHave++; continue; }
    rows.push([info.name, info.listeners ?? '', t.name, t.deezerRank ?? t.listeners ?? ''].map((v) => String(v).replace(/[\t\n]/g, ' ')).join('\t'));
    if (++n >= perArtist) break;
  }
  if (n) artists++;
}

for (const f of fs.readdirSync(path.join(ROOT, 'data/work'))) if (/^missing-hits-\d+\.tsv$/.test(f)) fs.unlinkSync(path.join(ROOT, 'data/work', f));
const chunks = [];
let cur = '';
for (const r of rows) {
  if (cur && Buffer.byteLength(cur + r + '\n') > chunkBytes) { chunks.push(cur); cur = ''; }
  cur += `${r}\n`;
}
if (cur) chunks.push(cur);
chunks.forEach((c, i) => fs.writeFileSync(path.join(ROOT, `data/work/missing-hits-${i + 1}.tsv`), c));
console.log(`missing-hits: ${rows.length} songs from ${artists} artists not in the game (${skippedHave} top tracks already in); ${chunks.length} file(s) data/work/missing-hits-N.tsv`);
