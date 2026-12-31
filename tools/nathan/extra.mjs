#!/usr/bin/env node
// One-off lookups for the last open rows (run on the Mac): writes tools/nathan/extra.json. Prints counts only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const url = (kind, p) => `https://itunes.apple.com/${kind}?${new URLSearchParams({ country: 'US', ...p })}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(u) {
  for (let i = 0; i < 10; i++) {
    try { const r = await fetch(u, { signal: AbortSignal.timeout(25000) }); if (r.ok) { await sleep(3000); return (await r.json()).results; } } catch { /* again */ }
    await sleep(20000);
  }
  return [];
}
const JOBS = JSON.parse(fs.readFileSync(path.join(DIR, 'extra-jobs.json'), 'utf8'));
const out = {};
for (const j of JOBS) {
  let rs = [];
  if (j.ids) rs = await ask(url('lookup', { id: j.ids, explicit: 'Yes' }));
  else {
    const artists = (await ask(url('search', { entity: 'musicArtist', term: j.artist, limit: 5 }))).filter((a) => a.artistId).slice(0, 2);
    for (const a of artists) {
      rs.push(...await ask(url('lookup', { id: a.artistId, entity: 'song', limit: 200, explicit: 'Yes' })));
      const albums = (await ask(url('lookup', { id: a.artistId, entity: 'album', limit: 200, explicit: 'Yes' }))).filter((x) => x.collectionId && !x.trackId && (!j.album || new RegExp(j.album, 'i').test(x.collectionName)));
      for (let i = 0; i < Math.min(albums.length, 40); i += 8) rs.push(...await ask(url('lookup', { id: albums.slice(i, i + 8).map((x) => x.collectionId).join(','), entity: 'song', limit: 200, explicit: 'Yes' })));
    }
    rs.push(...await ask(url('search', { entity: 'song', term: `${j.title} ${j.artist}`, limit: 50 })));
  }
  out[j.row] = [...new Map(rs.filter((r) => r.trackId && (j.ids || new RegExp(j.title, 'i').test(r.trackName))).map((r) => [r.trackId, r])).values()]
    .map((r) => ({ trackId: r.trackId, trackName: r.trackName, artistName: r.artistName, collectionName: r.collectionName, seconds: r.trackTimeMillis / 1000, explicit: r.trackExplicitness, releaseDate: r.releaseDate?.slice(0, 10), previewUrl: r.previewUrl }));
}
fs.writeFileSync(path.join(DIR, 'extra.json'), JSON.stringify(out));
console.log(`jobs: ${JOBS.length}, with a result: ${Object.values(out).filter((x) => x.length).length}`);
