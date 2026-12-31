#!/usr/bin/env node
// Is every song's clip the recording people know? Run it after every song batch; a song cannot ship without it.
//   node tools/check-recordings.mjs            check songs whose clip has no entry in tools/clip-checks.json yet
//   node tools/check-recordings.mjs --all      check every song again
//   node tools/check-recordings.mjs --fix      also put the best matching clip in songs.json for those that fail
//   node tools/check-recordings.mjs --accept F  F = JSON { "song id": "reason" }: clips looked at one by one and kept,
//                                              or { "song id": { "track": <Apple track id>, "why": "reason" } } to put that track in
// How: Apple says which track a clip is (looked up by id: Apple's search never shows explicit tracks); Deezer says how
// long the best-known releases are; tools/recordings.mjs compares artist, version and length. Clips that pass are written
// to tools/clip-checks.json, and app/src/songsFile.test.ts fails while any song's clip is missing from it.
// Resumable: answers are kept in data/work/recordings/. Prints counts and song ids only; names go to report.txt there.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson } from './lib.mjs';
import { LIMITS, coreTitle, isOriginal, knownLengths, looseTitle, problems, sameArtist, sameTitle } from './recordings.mjs';

const DIR = path.join(ROOT, 'data/work/recordings');
const SONGS = path.join(ROOT, 'app/public/songs.json');
const CHECKS = path.join(ROOT, 'tools/clip-checks.json');
const has = (f) => process.argv.includes(f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The clip's own file name: the same recording on Apple's servers. */
export const clipKey = (u) => String(u ?? '').split('?')[0].split('/').pop();
export const readChecks = () => readJson(CHECKS, {});

function pacer(gapMs) {
  let next = 0;
  return async (url) => {
    for (let tries = 0; tries < 8; tries++) {
      const now = Date.now();
      const wait = next - now;
      next = Math.max(next, now) + gapMs;
      if (wait > 0) await sleep(wait);
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
        if (res.ok) { const j = await res.json(); if (!j.error) return j; }
      } catch { /* try again */ }
      await sleep(5000 * (tries + 1));
    }
    throw new Error('no answer after 8 tries; run again to resume');
  };
}
const appleGet = pacer(2500);
const deezerGet = pacer(125);
const apple = (kind, p) => appleGet(`https://itunes.apple.com/${kind}?${new URLSearchParams({ country: 'US', explicit: 'Yes', ...p })}`).then((j) => j.results ?? []);
const slim = (r) => ({ trackId: r.trackId, artistId: r.artistId, albumId: r.collectionId, name: r.trackName, artist: r.artistName, album: r.collectionName ?? '', seconds: (r.trackTimeMillis ?? 0) / 1000, date: (r.releaseDate ?? '').slice(0, 10), explicit: r.trackExplicitness === 'explicit', preview: r.previewUrl });
const isSong = (r) => r.trackId && r.trackName && r.previewUrl;
const bare = (t) => String(t).replace(/[([].*?[)\]]/g, ' ').replace(/\s+/g, ' ').trim() || t;

async function pool(list, n, fn) { const q = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); }

async function main() {
  fs.mkdirSync(DIR, { recursive: true });
  const songs = JSON.parse(fs.readFileSync(SONGS, 'utf8'));
  const checks = readChecks();
  const store = (name) => { const f = path.join(DIR, `${name}.json`); const data = readJson(f, {}); return { data, save: () => fs.writeFileSync(f, JSON.stringify(data)) }; };
  const tracks = store('tracks'); // clip key -> Apple track
  const refs = store('refs');     // song id -> Deezer releases
  const asked = store('asked');   // Apple questions already answered
  const accepted = has('--accept') ? JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--accept') + 1], 'utf8')) : {};
  // A clip looked at before stays accepted for as long as it is the song's clip.
  for (const s of songs) if (checks[s.id]?.kept && checks[s.id].clip === clipKey(s.previewUrl)) accepted[s.id] ??= checks[s.id].kept;
  const todo = songs.filter((s) => accepted[s.id]?.track || has('--all') || checks[s.id]?.clip !== clipKey(s.previewUrl));
  let changed = 0;
  const learn = (list) => { for (const r of list.filter(isSong)) tracks.data[clipKey(r.previewUrl)] = slim(r); };
  const trackOf = (s) => tracks.data[clipKey(s.previewUrl)];
  async function ask(q, kind, p) {
    if (asked.data[q]) return;
    const r = await apple(kind, p);
    learn(r); asked.data[q] = r.filter((x) => x.wrapperType === 'collection').map((x) => [x.collectionId, x.collectionName]);
    if (Object.keys(asked.data).length % 20 === 0) { asked.save(); tracks.save(); }
  }
  const search = (s) => ask(`s:${s.id}`, 'search', { entity: 'song', limit: '100', term: `${s.artists[0]} ${bare(s.title)}` });

  // 1. Which Apple track is each clip?
  const ids = todo.filter((s) => !trackOf(s) && checks[s.id]?.track).map((s) => checks[s.id].track);
  for (let i = 0; i < ids.length; i += 150) learn(await apple('lookup', { id: ids.slice(i, i + 150).join(',') }));
  for (const s of todo) if (!trackOf(s)) await search(s);
  // 2. The best-known releases.
  let n = 0;
  await pool(todo.filter((s) => !refs.data[s.id]), 6, async (s) => {
    const j = await deezerGet(`https://api.deezer.com/search?limit=40&q=${encodeURIComponent(`${s.artists[0]} ${bare(s.title)}`)}`);
    refs.data[s.id] = (j.data ?? []).map((r) => ({ title: r.title, version: r.title_version ?? '', artist: r.artist?.name, album: r.album?.title, seconds: r.duration, rank: r.rank }));
    if (++n % 500 === 0) { refs.save(); console.log(`releases: ${n}`); }
  });
  refs.save(); tracks.save(); asked.save();

  const chosen = Object.entries(accepted).filter(([, a]) => a.track);
  if (chosen.length) {
    const got = await apple('lookup', { id: chosen.map(([, a]) => a.track).join(',') });
    learn(got);
    for (const [id, a] of chosen) {
      const t = got.find((r) => r.trackId === a.track && r.previewUrl);
      if (!t) throw new Error(`${id}: Apple has no track ${a.track}`);
      songs.find((s) => s.id === id).previewUrl = t.previewUrl; accepted[id] = a.why; changed++;
    }
    tracks.save();
  }

  // 3. Judge, and look for a better clip for those that fail.
  const judge = (s, t) => (t ? problems(s, t, refs.data[s.id]) : ['clip not found on Apple']);
  const failing = todo.filter((s) => !accepted[s.id] && !isOriginal(judge(s, trackOf(s))));
  let index = null; // tracks by title: comparing every song with every track is slow
  const byTitle = (s) => {
    if (index?.size !== Object.keys(tracks.data).length) { index = { size: Object.keys(tracks.data).length, map: new Map() }; for (const t of Object.values(tracks.data)) for (const k of new Set([looseTitle(t.name), t.name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')])) index.map.set(k, [...(index.map.get(k) ?? []), t]); }
    return new Set([looseTitle(s.title), s.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')].flatMap((k) => index.map.get(k) ?? []));
  };
  const options = (s) => [...byTitle(s)].filter((t) => sameTitle(s.title, t.name) && sameArtist(s, t.artist) && isOriginal(judge(s, t)) && !judge(s, t).length)
    .map((t) => ({ t, own: (refs.data[s.id] ?? []).some((r) => sameArtist(s, r.artist) && coreTitle(r.album) === coreTitle(String(t.album).replace(/ - (Single|EP)$/, ''))), far: Math.abs(t.seconds - knownLengths(s, refs.data[s.id])[0]) > LIMITS.lengthGapS }))
    // The length of the best-known release first, then the clean version (Nathan, 2026-12-30), then an album
    // the second service also has for this artist (not a budget collection), then the earliest.
    .sort((a, b) => (a.far - b.far) || (a.t.explicit - b.t.explicit) || (b.own - a.own) || a.t.date.localeCompare(b.t.date)).map((x) => x.t);
  console.log(`${todo.length} checked, ${failing.length} not the known recording`);
  if (has('--fix') && failing.length) {
    const artistId = (s) => { const c = new Map(); for (const t of Object.values(tracks.data)) if (t.artistId && sameArtist({ artists: [s.artists[0]] }, t.artist)) c.set(t.artistId, (c.get(t.artistId) ?? 0) + (t.artist === s.artists[0] ? 5 : 1)); return [...c].sort((a, b) => b[1] - a[1])[0]?.[0]; };
    const left = () => failing.filter((s) => !options(s).length);
    const step = async (name, fn) => { const l = left(); console.log(`${name}: ${l.length} to look for`); await fn(l); tracks.save(); asked.save(); };
    await step('search', async (l) => { for (const s of l) await search(s); });
    const own = new Map();
    await step('artist', async (l) => {
      for (const s of l) { const id = artistId(s); if (id) own.set(s.id, id); }
      const list = [...new Set(own.values())].filter((id) => !asked.data[`a:${id}`]);
      for (let i = 0; i < list.length; i += 4) { const part = list.slice(i, i + 4); learn(await apple('lookup', { id: part.join(','), entity: 'song', limit: '200' })); for (const id of part) asked.data[`a:${id}`] = []; }
    });
    await step('albums', async (l) => {
      const want = new Set();
      for (const s of l) {
        const id = own.get(s.id) ?? artistId(s);
        if (!id) continue;
        await ask(`c:${id}`, 'lookup', { id, entity: 'album', limit: '200' });
        const names = new Set([coreTitle(s.title), ...(refs.data[s.id] ?? []).filter((r) => sameArtist(s, r.artist)).map((r) => coreTitle(r.album))]);
        const picks = (asked.data[`c:${id}`] ?? []).filter(([, name]) => names.has(coreTitle(String(name).replace(/ - (Single|EP)$/, ''))));
        for (const [c] of picks.slice(0, 8)) if (!asked.data[`l:${c}`]) want.add(c);
      }
      const list = [...want];
      for (let i = 0; i < list.length; i += 8) { const part = list.slice(i, i + 8); learn(await apple('lookup', { id: part.join(','), entity: 'song', limit: '200' })); for (const c of part) asked.data[`l:${c}`] = []; }
    });
  }

  // 4. Report, and keep what passes.
  const report = [];
  const open = [];
  let fixed = 0;
  for (const s of todo) {
    let t = trackOf(s);
    let why = judge(s, t);
    if (!isOriginal(why) && !accepted[s.id] && has('--fix')) {
      const best = options(s)[0];
      report.push([s.id, s.title, s.artists.join('/'), s.year, why.join('; '), t ? `${t.artist} | ${t.name} | ${t.album} | ${Math.round(t.seconds)}` : '-', best ? `=> ${best.artist} | ${best.name} | ${best.album} | ${Math.round(best.seconds)} | ${best.date}` : '=> NONE'].join(' | '));
      if (best) { s.previewUrl = best.preview; t = best; why = []; fixed++; }
    }
    if (isOriginal(why) || accepted[s.id]) checks[s.id] = { clip: clipKey(s.previewUrl), track: t?.trackId ?? null, ...(accepted[s.id] ? { kept: accepted[s.id] } : why.length ? { note: why[0] } : {}) };
    else { delete checks[s.id]; open.push(s.id); }
  }
  for (const id of Object.keys(checks)) if (!songs.some((s) => s.id === id)) delete checks[id];
  if (has('--fix')) { fs.writeFileSync(path.join(DIR, 'report.txt'), report.join('\n')); }
  if (fixed || changed) fs.writeFileSync(SONGS, JSON.stringify(songs));
  fs.writeFileSync(CHECKS, `{\n${Object.keys(checks).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(checks[k])}`).join(',\n')}\n}\n`);
  console.log(`${Object.keys(checks).length} of ${songs.length} songs pass, ${fixed + changed} clips replaced, ${open.length} still open${open.length ? ` (${open.slice(0, 20).join(' ')}${open.length > 20 ? ' ...' : ''})` : ''}`);
  process.exitCode = open.length ? 1 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) await main();
