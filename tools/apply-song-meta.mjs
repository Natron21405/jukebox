#!/usr/bin/env node
// Add genres and popularity to app/public/songs.json from data/work/song-meta.json
// (written by tools/fetch-song-meta.mjs on Nathan's machine). Prints counts only, never titles or artists.
// Usage: node tools/apply-song-meta.mjs [--meta F] [--songs F] [--dry-run]
//
// genres: major categories (the keys of GENRES in app/src/logic/songMix.ts). A song between genres gets each one,
//   so it shows up in both lists. Built from Last.fm tags and Deezer album genres.
// pop: 0 to 1, how popular the song is compared with the other songs of its decade (1 = the biggest hit).
//   Built from Last.fm listeners and Deezer rank, each turned into a percentile within the decade, then averaged.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, readJson } from './lib.mjs';

export const GENRE_KEYS = ['pop', 'rock', 'hiphop', 'rnb', 'country', 'dance', 'alternative', 'other'];

/** Tag word patterns for each major genre. A tag can feed more than one genre ("dance-pop", "pop rock"). */
export const GENRE_RULES = [
  ['hiphop', /\b(hip[ -]?hop|rap|trap|gangsta|g-funk|grime|drill|crunk|dirty south)\b/],
  ['rnb', /\b(rnb|r&b|r and b|rhythm and blues|soul|neo-soul|motown|funk|new jack swing|quiet storm|doo-?wop)\b/],
  ['country', /\b(country|bluegrass|honky[ -]tonk|americana|outlaw country)\b/],
  ['dance', /\b(dance|edm|electronic|electronica|electro|house|techno|trance|disco|eurodance|dubstep|drum and bass|big room|club)\b/],
  ['alternative', /\b(alternative|alt|indie|grunge|emo|post-punk|punk|new wave|shoegaze|britpop|garage rock|post-grunge)\b/],
  ['rock', /\b(rock|metal|rockabilly|rock and roll|rock n roll|heavy metal|hard rock|glam)\b/],
  ['pop', /\b(pop|teen pop|boy band|girl group|adult contemporary|ballad|bubblegum|k-pop|synthpop)\b/],
  ['other', /\b(jazz|blues|reggae|latin|reggaeton|salsa|folk|gospel|christian|classical|soundtrack|ska|swing|big band|easy listening|musical|show tunes|world|bossa nova|afrobeats?|calypso)\b/],
];

/** Settings for turning tag weights into genres. */
export const CONFIG = {
  /** A genre counts if its score is at least this share of the best genre's score. */
  relativeMin: 0.35,
  /** ...and at least this score (Last.fm tag counts run 0 to 100). */
  absoluteMin: 8,
  /** Weight of each Deezer album genre, on the Last.fm 0-100 scale. */
  deezerWeight: 40,
  /** At most this many genres per song. */
  maxGenres: 3,
};

/** Map one tag name to the major genres it names (possibly none: "seen live", "80s", "female vocalists"). */
export function genresOfTag(name) {
  const t = String(name || '').toLowerCase().replace(/[_/]+/g, ' ').trim();
  return GENRE_RULES.filter(([, re]) => re.test(t)).map(([g]) => g);
}

/** Pure: a song's genres from its meta entry. Empty when nothing useful was found. */
export function genresFor(meta) {
  const score = Object.fromEntries(GENRE_KEYS.map((g) => [g, 0]));
  for (const tag of meta?.tags ?? []) {
    const w = Number(tag?.count) || 0;
    for (const g of genresOfTag(tag?.name)) score[g] += w;
  }
  for (const name of meta?.deezerGenres ?? []) {
    for (const g of genresOfTag(name)) score[g] += CONFIG.deezerWeight;
  }
  const best = Math.max(...Object.values(score));
  if (best < CONFIG.absoluteMin) return [];
  return GENRE_KEYS
    .filter((g) => score[g] >= CONFIG.absoluteMin && score[g] >= best * CONFIG.relativeMin)
    .sort((a, b) => score[b] - score[a])
    .slice(0, CONFIG.maxGenres);
}

/** Percentile (0 to 1) of each value among the values of its group; ties share the average rank. */
function percentiles(items) {
  const out = new Map();
  const sorted = [...items].sort((a, b) => a.value - b.value);
  if (sorted.length === 1) { out.set(sorted[0].id, 0.5); return out; }
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].value === sorted[i].value) j++;
    const p = ((i + j) / 2) / (sorted.length - 1);
    for (let k = i; k <= j; k++) out.set(sorted[k].id, p);
    i = j + 1;
  }
  return out;
}

/**
 * Pure: popularity per song id (0 to 1 within its decade). Last.fm listeners and Deezer rank are each ranked within
 * the decade and the percentiles averaged. A song with neither gets no score.
 */
export function popularityFor(songs, metaById) {
  const decade = (y) => Math.floor(y / 10) * 10;
  const sources = [
    (m) => m?.lastfmListeners,
    (m) => m?.deezerRank,
  ];
  const pcts = sources.map((get) => {
    const groups = new Map();
    for (const s of songs) {
      const v = Number(get(metaById.get(s.id)));
      if (!Number.isFinite(v) || v <= 0) continue;
      const d = decade(s.year);
      if (!groups.has(d)) groups.set(d, []);
      groups.get(d).push({ id: s.id, value: v });
    }
    const all = new Map();
    for (const items of groups.values()) for (const [id, p] of percentiles(items)) all.set(id, p);
    return all;
  });
  const out = new Map();
  for (const s of songs) {
    const got = pcts.map((m) => m.get(s.id)).filter((p) => p != null);
    if (got.length > 0) out.set(s.id, Math.round((got.reduce((a, b) => a + b, 0) / got.length) * 1000) / 1000);
  }
  return out;
}

/** Pure: songs with genres and pop added (old values replaced; songs without data lose the field). */
export function applyMeta(songs, meta) {
  const metaById = new Map((meta ?? []).map((m) => [m.id, m]));
  const pop = popularityFor(songs, metaById);
  return songs.map((s) => {
    const { genres: _g, pop: _p, ...rest } = s;
    const genres = genresFor(metaById.get(s.id));
    return {
      ...rest,
      ...(genres.length > 0 ? { genres } : {}),
      ...(pop.has(s.id) ? { pop: pop.get(s.id) } : {}),
    };
  });
}

/** Counts for the console (no titles or artists). */
export function summarize(songs) {
  const perGenre = Object.fromEntries(GENRE_KEYS.map((g) => [g, 0]));
  let tagged = 0, multi = 0, scored = 0;
  for (const s of songs) {
    if (s.genres?.length) { tagged++; if (s.genres.length > 1) multi++; for (const g of s.genres) perGenre[g]++; }
    if (typeof s.pop === 'number') scored++;
  }
  return { total: songs.length, tagged, multi, scored, perGenre };
}

function main(argv) {
  const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
  const metaPath = arg('--meta', path.join(ROOT, 'data', 'work', 'song-meta.json'));
  const songsPath = arg('--songs', path.join(ROOT, 'app', 'public', 'songs.json'));
  const meta = readJson(metaPath, null);
  if (!Array.isArray(meta)) { console.error(`No song meta at ${metaPath}. Run tools/fetch-song-meta.mjs first.`); process.exit(1); }
  const songs = JSON.parse(fs.readFileSync(songsPath, 'utf8'));
  const out = applyMeta(songs, meta);
  const sum = summarize(out);
  console.log(`Songs: ${sum.total}. With genres: ${sum.tagged} (${sum.multi} in more than one). With popularity: ${sum.scored}.`);
  console.log(`Per genre: ${Object.entries(sum.perGenre).map(([g, n]) => `${g} ${n}`).join(', ')}`);
  if (argv.includes('--dry-run')) { console.log('Dry run: songs.json not changed.'); return; }
  fs.writeFileSync(songsPath, JSON.stringify(out));
  console.log('Wrote songs.json.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
