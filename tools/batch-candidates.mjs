#!/usr/bin/env node
// Turn data/work/missing-hits-*.tsv into a batch candidate list, keeping only real US hits.
//   node tools/batch-candidates.mjs [--peak 40] [--weeks 4] [--artists "A,B"] [--out data/work/batch-candidates.json] [--chart FILE]
// --artists: also add every qualifying chart hit where one of these artists is in the main credit (not only
// featured), even if it was not in the Deezer missing-hits list. Same peak/weeks/holiday/in-game rules.
// Rule (Nathan, 2026-12-08): peaked at #peak or better on the Billboard Hot 100 AND spent at least --weeks weeks
// in the Top 40 (drops one-week album-release entries). Holiday songs and songs already in the game are dropped.
// Chart history: utdata/rwd-billboard-data (downloaded to data/work/hot-100.csv unless --chart is given).
// The chart's first week is kept only as a hint (chartDebut); the year must come from the normal curation and
// blind verification steps, never from the chart. Prints counts only.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson } from './lib.mjs';
import { isRemoved, loadRemovedTitles } from './removed-songs.mjs';

const CHART_URL = 'https://raw.githubusercontent.com/utdata/rwd-billboard-data/main/data-out/hot-100-current.csv';
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : def; };
const PEAK = Number(arg('--peak', 40));
const WEEKS = Number(arg('--weeks', 4));
const OUT = path.resolve(arg('--out', path.join(ROOT, 'data/work/batch-candidates.json')));
const HOLIDAY = /christmas|santa|holiday|jingle|mistletoe|navidad|rudolph|sleigh|feliz/i;

export const norm = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\bthe\b/g, ' ').replace(/\s+/g, ' ').trim();
export const bare = (t) => norm(String(t || '').replace(/\s*[(\[][^)\]]*[)\]]/g, '').replace(/\s+-\s+.*$/, ''));
const has = (hay, needle) => needle !== '' && ` ${hay} `.includes(` ${needle} `);

/** Minimal CSV parser (quoted fields, doubled quotes). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let f = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

/** Split a Billboard performer into main credits and featured artists. */
export function splitPerformer(performer) {
  const [main, ...feat] = String(performer).split(/\s+(?:featuring|feat\.?|ft\.?)\s+/i);
  const parts = (s) => s.split(/\s*,\s*|\s+&\s+|\s+x\s+|\s+with\s+/i).map((x) => x.trim()).filter(Boolean);
  return { main: main.trim(), featured: feat.flatMap(parts) };
}

async function chartRows() {
  const file = arg('--chart', path.join(ROOT, 'data/work/hot-100.csv'));
  if (!fs.existsSync(file)) {
    const res = await fetch(CHART_URL);
    if (!res.ok) throw new Error(`chart download failed (HTTP ${res.status})`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, await res.text());
  }
  return parseCsv(fs.readFileSync(file, 'utf8'));
}

async function main() {
  const dir = path.join(ROOT, 'data/work');
  const files = fs.readdirSync(dir).filter((f) => /^missing-hits-\d+\.tsv$/.test(f));
  if (!files.length) { console.log('batch-candidates: no data/work/missing-hits-*.tsv; run tools/missing-hits.mjs first'); process.exit(1); }
  const hits = files.flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => {
    const [artist, fans, title, rank] = l.split('\t');
    return { artist, fans: Number(fans) || 0, title, rank: Number(rank) || 0 };
  }));
  const byTitle = new Map();
  for (const r of await chartRows()) {
    const k = bare(r.title);
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(r);
  }
  const raw = readJson(path.join(ROOT, 'app/public/songs.json'), []);
  const pool = Array.isArray(raw) ? raw : raw.songs;
  const poolKeys = new Map();
  for (const s of pool) {
    const k = bare(s.title);
    if (!poolKeys.has(k)) poolKeys.set(k, []);
    poolKeys.get(k).push([...s.artists, ...(s.featuredArtists || [])].map(norm).join(' '));
  }
  const removed = loadRemovedTitles();
  const named = String(arg('--artists', '')).split(',').map((x) => x.trim()).filter(Boolean);
  if (named.length) {
    const have = new Set(hits.map((h) => `${norm(h.artist)}#${bare(h.title)}`));
    for (const name of named) {
      const a = norm(name);
      const titles = new Map();
      for (const [k, rows] of byTitle) {
        const r = rows.find((x) => has(norm(splitPerformer(x.performer).main), a));
        if (r && !titles.has(k)) titles.set(k, r.title);
      }
      for (const [k, title] of titles) if (!have.has(`${a}#${k}`)) { hits.push({ artist: name, fans: 0, title, rank: 0, named: true }); have.add(`${a}#${k}`); }
    }
  }
  const counts = { input: hits.length, charted: 0, peakOk: 0, weeksOk: 0, holiday: 0, inGame: 0, removed: 0, dupInBatch: 0 };
  const out = [];
  const seen = new Set();
  for (const h of hits) {
    const a = norm(h.artist);
    const weeks = (byTitle.get(bare(h.title)) || []).filter((r) => has(norm(h.named ? splitPerformer(r.performer).main : r.performer), a));
    if (!weeks.length) continue;
    counts.charted++;
    const peak = Math.min(...weeks.map((r) => Number(r.current_week)));
    if (peak > PEAK) continue;
    counts.peakOk++;
    const top40 = weeks.filter((r) => Number(r.current_week) <= 40).length;
    if (top40 < WEEKS) continue;
    counts.weeksOk++;
    if (HOLIDAY.test(h.title)) { counts.holiday++; continue; }
    const words = a.split(' ').filter((w) => w.length > 2);
    if ((poolKeys.get(bare(h.title)) || []).some((credit) => words.some((w) => has(credit, w)))) { counts.inGame++; continue; }
    if (isRemoved({ title: h.title }, removed)) { counts.removed++; continue; }
    const key = `${bare(h.title)}#${a}`;
    if (seen.has(key)) { counts.dupInBatch++; continue; }
    seen.add(key);
    const first = weeks.reduce((x, y) => (y.chart_week < x.chart_week ? y : x));
    const { main: mainCredit, featured } = splitPerformer(first.performer);
    out.push({
      title: h.title,
      artist: h.artist,
      billboardPerformer: first.performer,
      mainCredit,
      featuredArtists: featured.filter((f) => !has(norm(f), a)),
      peak,
      weeksTop40: top40,
      chartDebut: first.chart_week,
      deezerRank: h.rank,
      source: h.named ? 'named-artist' : 'deezer-missing-hits',
      artistFans: h.fans,
    });
  }
  out.sort((x, y) => y.deezerRank - x.deezerRank || x.peak - y.peak || y.weeksTop40 - x.weeksTop40);
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  const dec = {};
  for (const c of out) { const d = `${c.chartDebut.slice(0, 3)}0s`; dec[d] = (dec[d] || 0) + 1; }
  console.log(`batch-candidates: ${JSON.stringify(counts)}`);
  console.log(`batch-candidates: ${out.length} candidates written to ${path.relative(ROOT, OUT)}; by chart-debut decade ${JSON.stringify(dec)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main();
