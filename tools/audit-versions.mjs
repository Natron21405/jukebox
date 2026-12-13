#!/usr/bin/env node
// Checks which Apple track every song's preview clip really is, and flags clips that are not the original
// studio recording (remix, edit, extended/club mix, live, acoustic, re-recording, karaoke, cover/tribute act...).
//   node tools/audit-versions.mjs            (resumable; progress in data/work/version-audit.json)
//   node tools/audit-versions.mjs --summary  (counts only, from the saved file)
// How: trackIds already known from data/work/*.json are looked up in batches (fast); every other song is found
// with one iTunes search (artist + title) whose results include a track with the same clip.
// Prints counts only, never titles or artists. Details stay in data/work/version-audit.json (git-ignored).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, norm, readJson } from './lib.mjs';
import { createClient } from './resolve-previews.mjs';

const OUT = path.join(ROOT, 'data/work/version-audit.json');
const SONGS = path.join(ROOT, 'app/public/songs.json');

/** Same recording = same last three path parts of the clip URL. */
export const clipKey = (u) => String(u || '').split('?')[0].split('/').slice(-3).join('/');

// Words in an Apple track/album name that mean "not the original studio recording". A flag is only raised when
// the song's own title does not contain the word too.
const FLAG_WORDS = [
  'remix', 'rmx', 'mix', 'edit', 'extended', 'club', 'dub', 'radio', 'version', 'live', 'acoustic', 'unplugged',
  'rerecorded', 're recorded', 're record', 'karaoke', 'tribute', 'cover', 'instrumental', 'sped', 'slowed',
  'reverb', 'nightcore', 'demo', 'orchestral', 'symphonic', 'piano', 'lullaby', 'rendition', 'reimagined',
  'session', 'medley', 'mashup', 'bootleg', 'vip', 'stripped', 'taylors version', 'originally performed',
  'made famous', 'in the style of',
];
const has = (hay, w) => ` ${hay} `.includes(` ${w} `);

/** Flags for one Apple result against one song. Pure. */
export function flagsFor(song, r) {
  const own = norm(song.title);
  const track = norm(r.trackName);
  const album = norm(r.collectionName);
  const flags = [];
  for (const w of FLAG_WORDS) {
    if (has(own, w)) continue;
    if (has(track, w)) flags.push(`track:${w}`);
    else if (has(album, w) && !['radio', 'version', 'edit', 'club', 'session'].includes(w)) flags.push(`album:${w}`);
  }
  // Another performer: none of the song's credited artists appears in Apple's artist name.
  const names = [...(song.artists || []), ...(song.artistAliases || [])].map(norm).filter(Boolean);
  const theirs = norm(r.artistName);
  if (names.length && !names.some((n) => has(theirs, n) || has(n, theirs))) flags.push('artist');
  return flags;
}

function save(obj) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(`${OUT}.tmp`, JSON.stringify(obj));
  fs.renameSync(`${OUT}.tmp`, OUT);
}

/** clipKey -> trackId from any JSON under data/work that pairs a previewUrl with a trackId. */
function knownTrackIds() {
  const map = new Map();
  const walk = (v) => {
    if (!v || typeof v !== 'object') return;
    if (typeof v.previewUrl === 'string' && Number.isInteger(v.trackId)) map.set(clipKey(v.previewUrl), v.trackId);
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x);
  };
  const dir = path.join(ROOT, 'data/work');
  const files = [];
  const list = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) list(p); else if (e.name.endsWith('.json') && p !== OUT) files.push(p);
  } };
  list(dir);
  for (const f of files) { try { walk(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { /* skip */ } }
  return map;
}

const entry = (song, r) => ({
  trackId: r.trackId, trackName: r.trackName, collectionName: r.collectionName, artistName: r.artistName,
  releaseDate: r.releaseDate, flags: flagsFor(song, r),
});

async function main() {
  const songs = JSON.parse(fs.readFileSync(SONGS, 'utf8'));
  const audit = readJson(OUT, {}) || {};
  const live = new Set(songs.map((s) => s.id));
  for (const id of Object.keys(audit)) if (!live.has(id)) delete audit[id];
  // Redo entries whose clip changed since they were checked.
  for (const s of songs) if (audit[s.id] && audit[s.id].clip !== clipKey(s.previewUrl)) delete audit[s.id];
  const client = createClient();
  let stopped = false;
  process.on('SIGINT', () => { stopped = true; });

  // 1. Batch lookups for clips whose trackId is already known.
  const ids = knownTrackIds();
  const todo = songs.filter((s) => !audit[s.id] && ids.has(clipKey(s.previewUrl)));
  for (let i = 0; i < todo.length && !stopped; i += 150) {
    const part = todo.slice(i, i + 150);
    const data = await client.apiGet(`https://itunes.apple.com/lookup?country=US&id=${part.map((s) => ids.get(clipKey(s.previewUrl))).join(',')}`);
    const byClip = new Map((data.results || []).filter((r) => r.previewUrl).map((r) => [clipKey(r.previewUrl), r]));
    const byId = new Map((data.results || []).map((r) => [r.trackId, r]));
    for (const s of part) {
      const r = byClip.get(clipKey(s.previewUrl)) || byId.get(ids.get(clipKey(s.previewUrl)));
      if (r) audit[s.id] = { clip: clipKey(s.previewUrl), via: 'lookup', ...entry(s, r) };
    }
    save(audit);
    console.log(`lookup: ${Math.min(i + 150, todo.length)}/${todo.length}`);
  }

  // 2. One search per remaining song.
  const rest = songs.filter((s) => !audit[s.id]);
  let n = 0;
  for (const s of rest) {
    if (stopped) break;
    const term = `${s.artists?.[0] || ''} ${String(s.title).replace(/\s*[(\[][^)\]]*[)\]]/g, '')}`.trim();
    let r;
    try {
      const data = await client.apiGet(`https://itunes.apple.com/search?${new URLSearchParams({ term, entity: 'song', limit: '50', country: 'US' })}`);
      r = (data.results || []).find((x) => clipKey(x.previewUrl) === clipKey(s.previewUrl));
    } catch (e) { console.log(`stopped: ${e.message}. Re-run to resume.`); break; }
    audit[s.id] = r ? { clip: clipKey(s.previewUrl), via: 'search', ...entry(s, r) }
      : { clip: clipKey(s.previewUrl), via: 'search', notFound: true };
    save(audit);
    if (++n % 50 === 0) console.log(`search: ${n}/${rest.length}`);
  }
  summary(songs, audit);
}

function summary(songs, audit = readJson(OUT, {}) || {}) {
  const done = songs.filter((s) => audit[s.id]);
  const nf = done.filter((s) => audit[s.id].notFound).length;
  const flagged = done.filter((s) => audit[s.id].flags?.length);
  const byFlag = {};
  for (const s of flagged) for (const f of audit[s.id].flags) byFlag[f] = (byFlag[f] || 0) + 1;
  console.log(`checked ${done.length}/${songs.length}, clip not found in search ${nf}, flagged ${flagged.length}`);
  console.log(Object.entries(byFlag).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--summary')) summary(JSON.parse(fs.readFileSync(SONGS, 'utf8')));
  else await main();
}
