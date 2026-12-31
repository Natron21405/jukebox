#!/usr/bin/env node
// Nathan's playlist: look every row of playlist.json up on Apple (iTunes Search API, run on Nathan's Mac) and write the
// best candidates per row to apple.json. Resumable: every answer is kept in data/work/nathan-playlist/out.jsonl.
// Prints counts only.   node tools/nathan/lookup.mjs [--write]
// Only rows with no matching recording yet are asked for: by title and artist, then by title alone, then album by album.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { byCoreTitle, candidates, core, firstArtist, nm, settled } from './match.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const RAW = path.resolve(DIR, '../../data/work/nathan-playlist/out.jsonl');
const rows = JSON.parse(fs.readFileSync(path.join(DIR, 'playlist.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = ['trackId', 'trackName', 'artistName', 'collectionName', 'collectionId', 'artistId', 'trackTimeMillis', 'releaseDate', 'previewUrl', 'trackExplicitness', 'collectionExplicitness'];
fs.mkdirSync(path.dirname(RAW), { recursive: true });
const seen = new Map();
const tracks = new Map();
let index = null;
const add = (d) => { seen.set(d.q, d.r); for (const r of d.r) if (r.trackId && r.trackName) tracks.set(r.trackId, r); index = null; };
if (fs.existsSync(RAW)) for (const l of fs.readFileSync(RAW, 'utf8').split('\n')) if (l) { try { add(JSON.parse(l)); } catch { /* a cut-off line */ } }
const find = (row) => candidates(row, index ??= byCoreTitle(tracks.values()));
const open = () => rows.filter((r) => !settled(find(r)));

async function ask(q) {
  if (seen.has(q)) return seen.get(q);
  for (let bad = 0; ;) {
    const t = Date.now();
    try {
      const res = await fetch(q, { signal: AbortSignal.timeout(25000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = { q, r: (await res.json()).results.map((r) => Object.fromEntries(KEYS.map((k) => [k, r[k] ?? null]))) };
      fs.appendFileSync(RAW, `${JSON.stringify(d)}\n`);
      add(d);
      await sleep(Math.max(0, 3000 - (Date.now() - t)));
      return d.r;
    } catch (e) {
      if (++bad > 12) { console.log('stopped:', e.message, '- run again to resume'); process.exit(1); }
      await sleep(20000);
    }
  }
}
const url = (kind, p) => `https://itunes.apple.com/${kind}?${new URLSearchParams({ country: 'US', ...p })}`;
const bare = (t) => t.replace(/[([](feat|with|from|ft)[^)\]]*[)\]]/gi, '').replace(/\s+/g, ' ').trim();

async function pass(name, list, fn) {
  console.log(`${name}: ${list.length} rows to ask for`);
  let n = 0;
  for (const row of list) {
    if (settled(find(row))) continue;
    await fn(row);
    if (++n % 50 === 0) console.log(`${name}: ${n} asked, ${open().length} rows still open`);
  }
}
const only = process.argv.includes('--explicit') || process.argv.includes('--write'); // write apple.json from the answers so far, asking nothing
if (!only) await pass('title and artist', open(), (r) => ask(url('search', { entity: 'song', term: `${bare(r.name)} ${firstArtist(r.artist)}`, limit: 25 })));
if (!only) await pass('album', open().filter((r) => !r.file), async (r) => {
  const title = r.album.replace(/ - (Single|EP)$/, '');
  const albums = (await ask(url('search', { entity: 'album', term: `${title} ${firstArtist(r.artist)}`, limit: 10 })))
    .filter((a) => a.collectionId && nm(a.collectionName).includes(core(title)));
  if (albums.length) await ask(url('lookup', { entity: 'song', id: albums.slice(0, 4).map((a) => a.collectionId).join(','), limit: 200 }));
});
if (!only) await pass('title words', open(), (r) => ask(url('search', { entity: 'song', term: `${core(r.name)} ${r.artist}`, limit: 50 })));

// Apple's search only ever answers clean versions; looking an artist or album up by its id also gives the explicit ones.
//   --explicit: only this pass (for rows with no match: songs Apple only has as explicit never show up in a search)
const wanted = () => rows.filter((r) => !r.file && !settled(find(r)));
if (!process.argv.includes('--write')) {
  const ids = new Map(); // artist -> Apple artist ids
  for (const r of tracks.values()) {
    const k = nm(r.artistName);
    if (r.artistId) (ids.get(k) ?? ids.set(k, new Map()).get(k)).set(r.artistId, (ids.get(k).get(r.artistId) ?? 0) + 1);
  }
  const groups = new Map();
  for (const r of wanted()) { const a = firstArtist(r.artist); (groups.get(a) ?? groups.set(a, []).get(a)).push(r); }
  console.log(`explicit: ${wanted().length} rows, ${groups.size} artists`);
  let n = 0;
  for (const [artist, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    const left = () => list.filter((r) => !settled(find(r)));
    let own = [...(ids.get(nm(artist)) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([id]) => id);
    if (!own.length) own = (await ask(url('search', { entity: 'musicArtist', term: artist, limit: 5 }))).filter((a) => nm(a.artistName) === nm(artist)).slice(0, 2).map((a) => a.artistId);
    for (const id of own) {
      if (!left().length) break;
      await ask(url('lookup', { id, entity: 'song', limit: 200, explicit: 'Yes' }));
      if (!left().length) break;
      const albums = (await ask(url('lookup', { id, entity: 'album', limit: 200, explicit: 'Yes' }))).filter((a) => a.collectionId && !a.trackId);
      const names = left().map((r) => [nm(r.album), core(r.album.replace(/ - (Single|EP)$/, '')), core(r.name)]);
      const pick = albums.filter((a) => names.some(([full, short, song]) => nm(a.collectionName) === full || core(a.collectionName.replace(/ - (Single|EP)$/, '')) === short || core(a.collectionName.replace(/ - (Single|EP)$/, '')) === song));
      for (let i = 0; i < pick.length && left().length; i += 8) await ask(url('lookup', { id: pick.slice(i, i + 8).map((a) => a.collectionId).join(','), entity: 'song', limit: 200, explicit: 'Yes' }));
    }
    if (++n % 25 === 0) console.log(`explicit: ${n} artists done, ${wanted().length} rows left`);
  }
}

const out = {};
for (const row of rows) out[row.row] = find(row).slice(0, 5).map(({ r, ...c }) => ({ ...c, trackId: r.trackId, trackName: r.trackName, artistName: r.artistName, collectionName: r.collectionName, seconds: Math.round((r.trackTimeMillis ?? 0) / 100) / 10, releaseDate: r.releaseDate?.slice(0, 10) ?? null, explicit: r.trackExplicitness, previewUrl: r.previewUrl }));
fs.writeFileSync(path.join(DIR, 'apple.json'), `${JSON.stringify(out, null, 0).replace(/\],"/g, '],\n"')}\n`);
console.log(`finished: ${rows.length} rows, ${rows.length - open().length} with the same recording, ${open().length} open`);
