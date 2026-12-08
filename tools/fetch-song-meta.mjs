#!/usr/bin/env node
// Collect popularity and genre data for every song, plus the most-streamed songs of big artists.
//   node tools/fetch-song-meta.mjs [--input FILE] [--output FILE] [--limit N] [--retry-unmatched] [--skip-songs] [--skip-artists] [--selftest]
// --retry-unmatched redoes songs that have no Deezer match yet (after the matcher improved).
// LASTFM_API_KEY in .env (free: https://www.last.fm/api/account/create) adds Last.fm data; without it only Deezer
// data is collected. Deezer needs no key. Adding the key later and re-running fills in only songs not yet done,
// so delete data/work/song-meta.json and
// data/work/artist-top.json first to redo them with Last.fm.
//
// Stage 1 (songs): for each song in app/public/songs.json, Last.fm listeners/playcount and top tags
//   (artist tags when the track has few), Deezer rank and album genres. Writes data/work/song-meta.json:
//   [{ id, lastfmListeners, lastfmPlaycount, deezerRank, tags: [{name,count}], tagSource, deezerGenres }]
// Stage 2 (artists): Last.fm listeners (or Deezer fans when there is no key) for every main artist in the pool
//   plus the current top-chart artists, then the top tracks of the biggest ones. Writes data/work/artist-top.json, used to find hits
//   that are missing from the game.
// Resumable: progress is saved as it goes; Ctrl-C and re-run are safe. Prints counts only, never titles or artists.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, norm, readJson } from './lib.mjs';
import { loadEnv } from './env.mjs';
import { titleMatches, artistMatches, cleanTitle } from './resolve-previews.mjs';

export const CONFIG = {
  lastfmGapMs: 220,       // Last.fm asks for at most 5 requests a second
  deezerGapMs: 130,       // Deezer allows 50 requests per 5 seconds
  backoffMs: 30000,       // wait after a rate-limit answer
  maxRetries: 5,
  networkRetries: 3,
  networkRetryMs: 10000,
  timeoutMs: 20000,
  minTrackTags: 3,        // fewer track tags than this: use the artist's tags
  keepTags: 10,
  saveEvery: 25,
  progressEvery: 250,
  chartPages: 5,          // Last.fm chart top artists, 100 per page
  topArtists: 600,        // how many of the biggest artists get their top tracks fetched
  topTracksPerArtist: 25,
};

const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
const DEEZER = 'https://api.deezer.com';
const num = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);

/** Throttled JSON getter with rate-limit back-off. isLimited(json, status) tells it when to back off. */
function throttled({ gapMs, name, isLimited, fetchImpl, sleep, now, config }) {
  let last = -Infinity;
  return async function get(url) {
    let blocked = 0;
    let net = 0;
    for (;;) {
      const wait = last + gapMs - now();
      if (wait > 0) await sleep(wait);
      last = now();
      let res;
      let json = null;
      try {
        res = await fetchImpl(url, { signal: AbortSignal.timeout?.(config.timeoutMs) });
        try { json = await res.json(); } catch { json = null; }
      } catch {
        if (++net > config.networkRetries) throw new Error(`${name} unreachable (network errors)`);
        await sleep(config.networkRetryMs);
        continue;
      }
      if (isLimited(json, res.status)) {
        if (++blocked > config.maxRetries) throw new Error(`${name} rate limit persists after ${config.maxRetries} retries`);
        await sleep(config.backoffMs);
        last = now();
        continue;
      }
      if (res.status >= 500) {
        if (++net > config.networkRetries) throw new Error(`${name} server error (HTTP ${res.status})`);
        await sleep(config.networkRetryMs);
        continue;
      }
      if (res.status === 401 || res.status === 403 || json?.error === 10 || json?.error === 26) {
        throw new Error(`${name} refused the request (check the API key)`);
      }
      return json;
    }
  };
}

export function createClient({ apiKey, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), config = CONFIG } = {}) {
  const lfGet = throttled({ gapMs: config.lastfmGapMs, name: 'Last.fm', fetchImpl, sleep, now, config,
    isLimited: (j, s) => s === 429 || j?.error === 29 });
  const dzGet = throttled({ gapMs: config.deezerGapMs, name: 'Deezer', fetchImpl, sleep, now, config,
    isLimited: (j, s) => s === 429 || j?.error?.code === 4 });
  const lf = (params) => lfGet(`${LASTFM}?${new URLSearchParams({ ...params, api_key: apiKey, format: 'json', autocorrect: '1' })}`);
  const tagList = (j) => arr(j?.toptags?.tag)
    .map((t) => ({ name: String(t.name || '').toLowerCase().trim(), count: num(t.count) ?? 0 }))
    .filter((t) => t.name && t.count > 0)
    .slice(0, config.keepTags);

  const artistTagCache = new Map();
  async function artistTags(artist) {
    const key = norm(artist);
    if (!artistTagCache.has(key)) artistTagCache.set(key, tagList(await lf({ method: 'artist.getTopTags', artist })));
    return artistTagCache.get(key);
  }

  async function lastfmSong(song) {
    if (!apiKey) return { lastfmListeners: null, lastfmPlaycount: null, tags: [], tagSource: null };
    const artist = song.artists?.[0] || '';
    const info = await lf({ method: 'track.getInfo', artist, track: song.title });
    const t = info?.track;
    const out = { lastfmListeners: num(t?.listeners), lastfmPlaycount: num(t?.playcount), tags: [], tagSource: null };
    if (t) out.tags = tagList(await lf({ method: 'track.getTopTags', artist, track: song.title }));
    if (out.tags.length >= config.minTrackTags) out.tagSource = 'track';
    else {
      const at = await artistTags(artist);
      if (at.length) { out.tags = at; out.tagSource = 'artist'; }
    }
    return out;
  }

  const albumGenreCache = new Map();
  const bare = (t) => String(t || '').replace(/\s*[(\[][^)\]]*[)\]]/g, '').replace(/\s+-\s+.*$/, '').trim();
  const looseTitle = (a, b) => {
    const x = cleanTitle(bare(a));
    const y = cleanTitle(bare(b));
    return x !== '' && (x === y || y.startsWith(`${x} `) || x.startsWith(`${y} `));
  };
  const looseArtist = (song, name) => {
    const n = ` ${norm(name)} `;
    return [...(song.artists || []), ...(song.artistAliases || []), ...(song.featuredArtists || [])]
      .map(norm).filter(Boolean).some((a) => n.includes(` ${a} `) || ` ${a} `.includes(n));
  };
  async function deezerSong(song) {
    const q = `artist:"${song.artists?.[0] || ''}" track:"${bare(song.title)}"`;
    const j = await dzGet(`${DEEZER}/search?${new URLSearchParams({ q, limit: '10' })}`);
    let hits = arr(j?.data).filter((r) => r?.title && r?.artist?.name
      && titleMatches(song.title, r.title) && artistMatches(song, r.artist.name));
    if (!hits.length) {
      // Second try: plain search, looser title (bracketed/dash suffixes ignored) and any credited artist.
      const j2 = await dzGet(`${DEEZER}/search?${new URLSearchParams({ q: `${song.artists?.[0] || ''} ${bare(song.title)}`, limit: '15' })}`);
      hits = arr(j2?.data).filter((r) => r?.title && r?.artist?.name
        && looseTitle(song.title, r.title) && looseArtist(song, r.artist.name)
        && !/karaoke|tribute|cover|instrumental/i.test(`${r.title} ${r.artist.name} ${r.album?.title || ''}`));
    }
    if (!hits.length) return { deezerRank: null, deezerGenres: [] };
    const best = hits.reduce((a, b) => ((num(b.rank) ?? 0) > (num(a.rank) ?? 0) ? b : a));
    const albumId = best.album?.id;
    let genres = [];
    if (albumId) {
      if (!albumGenreCache.has(albumId)) {
        const al = await dzGet(`${DEEZER}/album/${albumId}`);
        albumGenreCache.set(albumId, arr(al?.genres?.data).map((g) => String(g.name || '')).filter(Boolean));
      }
      genres = albumGenreCache.get(albumId);
    }
    return { deezerRank: num(best.rank), deezerGenres: genres };
  }

  async function songMeta(song) {
    const [a, b] = await Promise.all([lastfmSong(song), deezerSong(song)]);
    return { id: song.id, ...a, ...b };
  }

  // Artist stage. With a Last.fm key: Last.fm listeners and top tracks. Without: Deezer fans and top tracks.
  async function chartArtists(pages) {
    const names = [];
    if (!apiKey) {
      const j = await dzGet(`${DEEZER}/chart/0/artists?limit=100`);
      return arr(j?.data).map((a) => a?.name).filter(Boolean);
    }
    for (let page = 1; page <= pages; page++) {
      const j = await lf({ method: 'chart.getTopArtists', limit: '100', page: String(page) });
      names.push(...arr(j?.artists?.artist).map((a) => a?.name).filter(Boolean));
    }
    return names;
  }

  async function artistInfo(artist) {
    if (!apiKey) {
      const j = await dzGet(`${DEEZER}/search/artist?${new URLSearchParams({ q: artist, limit: '5' })}`);
      const a = arr(j?.data).find((r) => r?.name && norm(r.name) === norm(artist));
      return a ? { name: a.name, listeners: num(a.nb_fan), playcount: null, deezerId: a.id, source: 'deezer' } : null;
    }
    const j = await lf({ method: 'artist.getInfo', artist });
    const a = j?.artist;
    return a ? { name: a.name || artist, listeners: num(a.stats?.listeners), playcount: num(a.stats?.playcount), source: 'lastfm' } : null;
  }

  async function topTracks(artist, limit, info) {
    if (info?.source === 'deezer') {
      const j = await dzGet(`${DEEZER}/artist/${info.deezerId}/top?limit=${limit}`);
      return arr(j?.data).map((t) => ({ name: t?.title, listeners: null, playcount: null, deezerRank: num(t?.rank) }))
        .filter((t) => t.name);
    }
    const j = await lf({ method: 'artist.getTopTracks', artist, limit: String(limit) });
    return arr(j?.toptracks?.track).map((t) => ({ name: t?.name, listeners: num(t?.listeners), playcount: num(t?.playcount) }))
      .filter((t) => t.name);
  }

  return { songMeta, chartArtists, artistInfo, topTracks };
}

function save(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

function loadSongs(input) {
  const raw = readJson(input, null);
  const songs = Array.isArray(raw) ? raw : raw?.songs;
  if (!Array.isArray(songs)) throw new Error('input file missing or not a song list');
  return songs;
}

function withSigint(fn) {
  const state = { stopped: false };
  const on = () => { state.stopped = true; };
  process.on('SIGINT', on);
  return fn(state).finally(() => process.off('SIGINT', on));
}

export async function runSongs({ input, output, limit = Infinity, retryUnmatched = false, client, log = console.log, config = CONFIG }) {
  const songs = loadSongs(input);
  const byId = new Map(arr(readJson(output, [])).map((m) => [m.id, m]));
  if (retryUnmatched) for (const [id, m] of byId) if (m.deezerRank === null) byId.delete(id);
  let done = 0;
  let error = null;
  let stopped = false;
  const write = () => save(output, songs.filter((s) => byId.has(s.id)).map((s) => byId.get(s.id)));
  await withSigint(async (st) => {
    for (const song of songs) {
      if (st.stopped || done >= limit) { stopped = st.stopped; break; }
      if (byId.has(song.id)) continue;
      try { byId.set(song.id, await client.songMeta(song)); } catch (e) { error = e; break; }
      done++;
      if (done % config.saveEvery === 0) write();
      if (done % config.progressEvery === 0) log(`songs: ${byId.size}/${songs.length}`);
    }
  });
  write();
  const metas = [...byId.values()];
  const counts = {
    done: metas.length,
    remaining: songs.length - metas.length,
    lastfm: metas.filter((m) => m.lastfmListeners !== null).length,
    deezer: metas.filter((m) => m.deezerRank !== null).length,
    tagged: metas.filter((m) => m.tags?.length).length,
  };
  if (error) log(`songs stopped: ${error.message}. Re-run to resume.`);
  else if (stopped) log('songs stopped by user. Re-run to resume.');
  log(`songs: ${counts.done} done, ${counts.remaining} remaining; Last.fm found ${counts.lastfm}, Deezer found ${counts.deezer}, with tags ${counts.tagged}`);
  return { ...counts, error };
}

export async function runArtists({ input, output, client, log = console.log, config = CONFIG }) {
  const songs = loadSongs(input);
  const st0 = readJson(output, null) || { chart: null, info: {}, top: {} };
  const state = { chart: st0.chart, info: st0.info || {}, top: st0.top || {} };
  let error = null;
  let stopped = false;
  const write = () => save(output, state);
  await withSigint(async (st) => {
    try {
      if (!state.chart) { state.chart = await client.chartArtists(config.chartPages); write(); }
      const names = new Map();
      for (const n of [...songs.flatMap((s) => s.artists || []), ...state.chart]) if (!names.has(norm(n))) names.set(norm(n), n);
      let i = 0;
      for (const [key, name] of names) {
        if (st.stopped) { stopped = true; return; }
        if (key in state.info) continue;
        state.info[key] = await client.artistInfo(name);
        if (++i % config.saveEvery === 0) write();
        if (i % config.progressEvery === 0) log(`artists: ${Object.keys(state.info).length}/${names.size}`);
      }
      write();
      const biggest = Object.entries(state.info).filter(([, v]) => v?.listeners)
        .sort((a, b) => b[1].listeners - a[1].listeners).slice(0, config.topArtists);
      let j = 0;
      for (const [key, v] of biggest) {
        if (st.stopped) { stopped = true; return; }
        if (key in state.top) continue;
        state.top[key] = await client.topTracks(v.name, config.topTracksPerArtist, v);
        if (++j % config.saveEvery === 0) write();
      }
    } catch (e) { error = e; }
  });
  write();
  const infoCount = Object.values(state.info).filter(Boolean).length;
  if (error) log(`artists stopped: ${error.message}. Re-run to resume.`);
  else if (stopped) log('artists stopped by user. Re-run to resume.');
  log(`artists: ${infoCount} found, top tracks for ${Object.keys(state.top).length}`);
  return { found: infoCount, withTop: Object.keys(state.top).length, error };
}

/** One real call to each service with a well-known song; prints only ok/fail per service. */
export async function selfTest(client) {
  try {
    const m = await client.songMeta({ id: 'selftest', title: 'Billie Jean', artists: ['Michael Jackson'], artistAliases: [] });
    return { lastfm: m.lastfmListeners > 0 && m.tags.length > 0, deezer: m.deezerRank > 0 };
  } catch (e) { return { lastfm: false, deezer: false, error: e.message }; }
}

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : def; };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const apiKey = loadEnv().LASTFM_API_KEY;
  if (!apiKey) console.log('No LASTFM_API_KEY in .env: collecting Deezer data only (no Last.fm listeners or tags; artist stage uses Deezer fans).');
  const client = createClient({ apiKey });
  if (process.argv.includes('--selftest')) {
    const r = await selfTest(client);
    console.log(`Last.fm: ${apiKey ? (r.lastfm ? 'ok' : 'fail') : 'skipped'}, Deezer: ${r.deezer ? 'ok' : 'fail'}${r.error ? ` (${r.error})` : ''}`);
  } else {
    const input = path.resolve(arg('--input', path.join(ROOT, 'app/public/songs.json')));
    let failed = false;
    if (!process.argv.includes('--skip-songs')) {
      const r = await runSongs({ input, output: path.resolve(arg('--output', path.join(ROOT, 'data/work/song-meta.json'))), limit: Number(arg('--limit', Infinity)), retryUnmatched: process.argv.includes('--retry-unmatched'), client });
      failed ||= !!r.error || r.remaining > 0;
    }
    if (!failed && !process.argv.includes('--skip-artists')) {
      const r = await runArtists({ input, output: path.join(ROOT, 'data/work/artist-top.json'), client });
      failed ||= !!r.error;
    }
    if (failed) process.exitCode = 1;
  }
}
