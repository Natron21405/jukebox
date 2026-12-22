#!/usr/bin/env node
// Uploads Daily day files into the private daily_days table (migration 20261221100000_daily.sql). Run on Nathan's Mac.
// Day files are NEVER committed (the repo is public): keep them in the git-ignored data/work/daily/days/ folder.
// Checks every file first (format, check text against songs.json, numbers with no gaps, no song used twice, every song
// in the server's songs table) and uploads nothing if anything is wrong. A day that is already live (today or earlier,
// US Central) is never changed. Every song's clip must exist and really play (tools/daily-clips.mjs: streamed muted in a
// headless browser, never saved); one that does not stops the upload. Prints dates, numbers, counts and song ids only.
//   node tools/upload-days.mjs                    check and upload data/work/daily/days/*.json
//   node tools/upload-days.mjs --dir <folder>     another folder
//   node tools/upload-days.mjs --dry-run          check only
// Needs SUPABASE_DB_URL in .env. Run `node tools/upload-songs.mjs` first if songs were added since the last upload.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadEnv } from './env.mjs';
import { ROOT } from './lib.mjs';
import { checkDays, readDayFiles } from './daily-days.mjs';
import { checkClips } from './daily-clips.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const dir = path.resolve(arg('--dir', path.join(ROOT, 'data', 'work', 'daily', 'days')));
const songsFile = path.resolve(arg('--songs', path.join(ROOT, 'app', 'public', 'songs.json')));
const dryRun = process.argv.includes('--dry-run');

if (!fs.existsSync(dir)) { console.error(`no day folder at ${dir}`); process.exit(1); }
const songs = JSON.parse(fs.readFileSync(songsFile, 'utf8'));
const songsById = new Map((Array.isArray(songs) ? songs : songs.songs).map((s) => [s.id, s]));
const files = readDayFiles(dir);
if (!files.length) { console.error(`no YYYY-MM-DD.json files in ${dir}`); process.exit(1); }

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const env = loadEnv();
if (!env.SUPABASE_DB_URL) { console.error('missing SUPABASE_DB_URL in .env'); process.exit(1); }
const c = new pg.Client({ connectionString: env.SUPABASE_DB_URL });
await c.connect();
let failed = false;
try {
  const known = (await c.query(`select to_char(date, 'YYYY-MM-DD') as date, number, blitz || closest_year as ids from public.daily_days order by date`)).rows;
  const fileDates = new Set(files.map((f) => f.date));
  const problems = checkDays(files, songsById, known.filter((k) => !fileDates.has(k.date)));

  // A live day keeps its songs: people may have played it.
  const knownByDate = new Map(known.map((k) => [k.date, k]));
  const fresh = [];
  for (const f of files) {
    if (f.error) continue;
    const ids = [...f.day.blitz, ...f.day.closestYear].map((x) => x.id);
    const k = knownByDate.get(f.date);
    const same = k && k.number === f.day.number && k.ids.join(',') === ids.join(',');
    if (same) continue;
    if (k && f.date <= today) problems.push(`${f.file}: this Daily is already live (${f.date}) and cannot be changed`);
    fresh.push(f);
  }
  const ids = [...new Set(fresh.flatMap((f) => [...f.day.blitz, ...f.day.closestYear].map((x) => x.id)))];
  if (ids.length) {
    const have = new Set((await c.query('select id from public.songs where id = any($1::text[])', [ids])).rows.map((r) => r.id));
    const missing = ids.filter((id) => !have.has(id));
    if (missing.length) problems.push(`${missing.length} song(s) are not in the server's songs table yet: run node tools/upload-songs.mjs first (${missing.slice(0, 5).join(', ')})`);
    // Every clip must play, checked against the address players will get (the server's songs table).
    if (!problems.length) {
      const rows = (await c.query(`select id, data->>'previewUrl' as url from public.songs where id = any($1::text[])`, [ids])).rows;
      console.log(`checking ${rows.length} clips play...`);
      const bad = await checkClips(rows.map((r) => ({ id: r.id, url: r.url })));
      const dayOf = (id) => fresh.find((f) => [...f.day.blitz, ...f.day.closestYear].some((x) => x.id === id))?.date;
      for (const b of bad) problems.push(`${dayOf(b.id)}: clip for ${b.id} ${b.reason}; swap that song`);
    }
  }

  if (problems.length) {
    console.error(`${problems.length} problem(s), nothing uploaded:`);
    for (const p of problems) console.error(`  - ${p}`);
    failed = true;
  } else if (!fresh.length) {
    console.log(`${files.length} day files checked; all already uploaded, nothing to do`);
  } else if (dryRun) {
    console.log(`${files.length} day files checked, ${fresh.length} would be uploaded (${fresh[0].date} to ${fresh.at(-1).date}, Daily #${fresh[0].day.number} to #${fresh.at(-1).day.number}). Dry run: nothing uploaded.`);
  } else {
    await c.query('begin');
    for (const f of fresh) {
      await c.query(
        `insert into public.daily_days (date, number, blitz, closest_year, uploaded_at) values ($1, $2, $3, $4, now())
         on conflict (date) do update set number = excluded.number, blitz = excluded.blitz, closest_year = excluded.closest_year, uploaded_at = now()`,
        [f.date, f.day.number, f.day.blitz.map((x) => x.id), f.day.closestYear.map((x) => x.id)],
      );
    }
    await c.query('commit');
    const n = (await c.query('select count(*)::int n from public.daily_days')).rows[0];
    console.log(`${files.length} day files checked, ${fresh.length} uploaded (${fresh[0].date} to ${fresh.at(-1).date}). The table now has ${n.n} days.`);
  }
} catch (e) {
  await c.query('rollback').catch(() => undefined);
  console.error(`upload failed: ${e.message}`);
  failed = true;
} finally {
  await c.end();
}
process.exit(failed ? 1 : 0);
