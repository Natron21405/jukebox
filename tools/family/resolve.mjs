#!/usr/bin/env node
// Family songs: find each song's Apple 30-second preview clip (iTunes Search API; run on a machine that can reach
// itunes.apple.com, e.g. Nathan's Mac). Prints counts only, never titles.
//   node tools/family/resolve.mjs            resolve every song in tools/family/candidates.json not yet in previews.json
//   node tools/family/resolve.mjs --retry    also try again the ones that failed before
// Writes tools/family/previews.json ({ id: { previewUrl, trackId, trackName, collectionName, releaseYear } | { failed } }).
// Resumable: saved after every song. Then run node tools/family/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, pickCandidates, searchUrl, CONFIG } from '../resolve-previews.mjs';
import { norm, readJson } from '../lib.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CANDIDATES = path.join(DIR, 'candidates.json');
const OUT = path.join(DIR, 'previews.json');

// Albums of later re-recordings (acoustic redo albums), never the original.
const REDONE = /burst\s*&\s*decay/i;

/** Accepted results; a result whose name is exactly the song's (brackets included) goes first, then earliest release. */
export function ranked(song, results) {
  const exact = (r) => norm(r.trackName) === norm(song.title);
  const own = pickCandidates(song, results);
  // Titles made only of symbols normalise to nothing, so they can only match by their exact characters.
  const raw = (results || []).filter((r) => r && r.previewUrl && r.trackName === song.title && norm(r.artistName).includes(norm(song.artists[0])));
  const all = [...new Map([...own, ...raw].map((r) => [r.trackId ?? r.previewUrl, r])).values()]
    .filter((r) => !REDONE.test(r.collectionName || ''));
  return all.sort((a, b) => Number(exact(b)) - Number(exact(a)) || String(a.releaseDate || '9999').localeCompare(String(b.releaseDate || '9999')));
}

const artistUrl = (song) => {
  const p = new URLSearchParams({ term: song.artists[0], entity: 'song', attribute: 'artistTerm', limit: '200', country: CONFIG.country });
  return `https://itunes.apple.com/search?${p}`;
};

// Last resort: the iTunes search index misses some songs that are in the store, so read the artist's albums directly.
const catalogues = new Map();
async function catalogue(client, name) {
  if (catalogues.has(name)) return catalogues.get(name);
  const q = new URLSearchParams({ term: name, entity: 'musicArtist', limit: '5', country: CONFIG.country });
  const artists = ((await client.apiGet(`https://itunes.apple.com/search?${q}`)).results || []).filter((a) => norm(a.artistName) === norm(name));
  const tracks = [];
  for (const a of artists.slice(0, 2)) {
    const albums = ((await client.apiGet(`https://itunes.apple.com/lookup?id=${a.artistId}&entity=album&limit=200&country=${CONFIG.country}`)).results || [])
      .filter((x) => x.wrapperType === 'collection');
    for (const b of albums) {
      const songs = (await client.apiGet(`https://itunes.apple.com/lookup?id=${b.collectionId}&entity=song&country=${CONFIG.country}`)).results || [];
      tracks.push(...songs.filter((t) => t.wrapperType === 'track'));
    }
  }
  catalogues.set(name, tracks);
  return tracks;
}

async function resolve(client, song) {
  const exact = (r) => norm(String(r.trackName).replace(/\s*[([](?:feat\.?|featuring|with)\s[^)\]]*[)\]]/i, '')) === norm(song.title);
  const seen = [];
  // First the song under its own name only (so a "Japanese Version" or "7-inch Version" is never taken while the
  // album version is in the store), from every source; then any accepted version.
  for (const pass of ['exact', 'any']) {
    for (const [i, source] of [searchUrl(song), artistUrl(song), 'catalogue'].entries()) {
      seen[i] ??= source === 'catalogue' ? await catalogue(client, song.artists[0]) : (await client.apiGet(source)).results;
      for (const r of ranked(song, seen[i])) {
        if (pass === 'exact' && !exact(r)) continue;
        if (await client.verifyAudio(r.previewUrl)) {
          return {
            previewUrl: r.previewUrl, trackId: r.trackId, trackName: r.trackName, collectionName: r.collectionName ?? '',
            releaseYear: r.releaseDate ? Number(String(r.releaseDate).slice(0, 4)) : null,
          };
        }
      }
    }
  }
  return { failed: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const songs = readJson(CANDIDATES, []);
  const progress = readJson(OUT, {});
  const retry = process.argv.includes('--retry');
  const client = createClient();
  let done = 0;
  for (const s of songs) {
    if (progress[s.id] && !(retry && progress[s.id].failed)) continue;
    try { progress[s.id] = await resolve(client, s); } catch (e) { console.log(`stopped: ${e.message}. Re-run to resume.`); break; }
    fs.writeFileSync(OUT, JSON.stringify(progress, null, 1) + '\n');
    if (++done % 20 === 0) console.log(`progress: ${done} looked up`);
  }
  const vals = songs.map((s) => progress[s.id]);
  console.log(`songs: ${songs.length}, with clip: ${vals.filter((v) => v && !v.failed).length}, no clip found: ${vals.filter((v) => v?.failed).length}, not tried yet: ${vals.filter((v) => !v).length}`);
}
