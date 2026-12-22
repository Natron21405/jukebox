#!/usr/bin/env node
// One-off: turn a live Daily into Daily #0, a test day with new songs (Nathan 2026-12-22). Run on Nathan's Mac.
// A test day shows on that day's league boards, but its scores never count (weeks, All time, bests, averages,
// streaks). In ONE transaction, with daily_days locked so no phone can make a backup day in between:
//   1. today's plays are cleared (they were on the old songs), and players whose only Daily was that day are reset
//      to no days (refused if any of them has other days);
//   2. if the day is #1, every Daily moves down one number (#1 -> #0, #2 -> #1, ...);
//   3. the day gets the file's songs and counts = false.
// Checks the file and plays every clip first (tools/daily-clips.mjs). Prints counts and opaque ids only.
//   node tools/make-test-day.mjs --file <day file.json> --dry-run         check and count only
//   node tools/make-test-day.mjs --file <day file.json>                   do it
//   add --days-dir data/work/daily/days to also move the later day files' numbers down one and put this file in as that
//   date's file (keeps upload-days in step)
// The file is a normal day file (format in FORMAT.md) for that date with "number": 0. Needs SUPABASE_DB_URL in .env.
// Needs migration 20261222230000_daily_test_day.sql applied first.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadEnv } from './env.mjs';
import { ROOT } from './lib.mjs';
import { checkDay } from './daily-days.mjs';
import { checkClips } from './daily-clips.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const file = arg('--file');
const daysDir = arg('--days-dir');
const dryRun = process.argv.includes('--dry-run');
if (!file) { console.error('usage: node tools/make-test-day.mjs --file <day file.json> [--days-dir <folder>] [--dry-run]'); process.exit(1); }

const day = JSON.parse(fs.readFileSync(file, 'utf8'));
const songs = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'public', 'songs.json'), 'utf8'));
const songsById = new Map((Array.isArray(songs) ? songs : songs.songs).map((s) => [s.id, s]));
const problems = checkDay(`${day.date}.json`, day, songsById);
if (day.number !== 0) problems.push('number must be 0 for the test day');
if (problems.length) { console.error(`${problems.length} problem(s) with the file:`); for (const p of problems) console.error(`  - ${p}`); process.exit(1); }
const blitz = day.blitz.map((x) => x.id);
const closestYear = day.closestYear.map((x) => x.id);
const ids = [...blitz, ...closestYear];

const env = loadEnv();
if (!env.SUPABASE_DB_URL) { console.error('missing SUPABASE_DB_URL in .env'); process.exit(1); }
const c = new pg.Client({ connectionString: env.SUPABASE_DB_URL });
await c.connect();
let failed = false;
try {
  const cur = (await c.query(`select number, counts from public.daily_days where date = $1`, [day.date])).rows[0];
  if (!cur) throw new Error(`no Daily for ${day.date} on the server`);
  if (cur.number !== 1 && !(cur.number === 0 && cur.counts === false)) throw new Error(`${day.date} is Daily #${cur.number}; only #1 (or an existing #0) can become the test day`);
  const renumber = cur.number === 1;
  const usedElsewhere = (await c.query(
    `select count(*)::int n from public.daily_days where date <> $1 and (blitz && $2::text[] or closest_year && $2::text[])`, [day.date, ids])).rows[0].n;
  if (usedElsewhere) throw new Error(`${usedElsewhere} other Daily day(s) already use some of these songs; pick others`);
  const rows = (await c.query(`select id, data->>'previewUrl' as url from public.songs where id = any($1::text[])`, [ids])).rows;
  if (rows.length !== ids.length) throw new Error(`${ids.length - rows.length} song(s) are not in the server's songs table yet: run node tools/upload-songs.mjs first`);
  console.log('checking 10 clips play...');
  const bad = await checkClips(rows.map((r) => ({ id: r.id, url: r.url })));
  if (bad.length) throw new Error(`clips that do not play: ${bad.map((b) => `${b.id} (${b.reason})`).join(', ')}`);

  const players = (await c.query(`select player_id from public.daily_results where day = $1`, [day.date])).rows.map((r) => r.player_id);
  const others = (await c.query(`select count(distinct player_id)::int n from public.daily_results where player_id = any($1::uuid[]) and day <> $2`, [players, day.date])).rows[0].n;
  console.log(`${day.date}: Daily #${cur.number}, ${players.length} play(s) to clear, ${others} of those players have other days${renumber ? '; every Daily moves down one number' : ''}`);
  if (others) throw new Error('some players have other Daily days; their stats would need a full recount. Stopping.');
  if (dryRun) { console.log('Dry run: nothing changed.'); }
  else {
    await c.query('begin');
    await c.query('lock table public.daily_days in exclusive mode');
    await c.query('delete from public.daily_results where day = $1', [day.date]);
    await c.query(
      `update public.daily_players set days = 0, total = 0, streak = 0, best_streak = 0, last_day = null,
         best = '{"day": null, "blitz": null, "closestYear": null}',
         halves = '{"blitz": {"days": 0, "total": 0}, "closestYear": {"days": 0, "total": 0}}'
       where id = any($1::uuid[])`, [players]);
    if (renumber) {
      // Two steps so no two days ever hold the same number partway through.
      await c.query('update public.daily_days set number = number + 100000');
      await c.query('update public.daily_days set number = number - 100001');
    }
    await c.query(`update public.daily_days set blitz = $2, closest_year = $3, counts = false, uploaded_at = now() where date = $1`, [day.date, blitz, closestYear]);
    await c.query('commit');
    const n = (await c.query(`select min(number) lo, max(number) hi, count(*)::int n from public.daily_days`)).rows[0];
    console.log(`done: ${day.date} is Daily #0 (test day, new songs); ${n.n} days, numbers ${n.lo} to ${n.hi}`);
    if (renumber && daysDir) {
      let moved = 0;
      for (const f of fs.readdirSync(daysDir).filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x) && x.slice(0, 10) > day.date)) {
        const p = path.join(daysDir, f);
        const d = JSON.parse(fs.readFileSync(p, 'utf8'));
        d.number -= 1;
        fs.writeFileSync(p, `${JSON.stringify(d, null, 2)}\n`);
        moved++;
      }
      fs.writeFileSync(path.join(daysDir, `${day.date}.json`), `${JSON.stringify(day, null, 2)}\n`);
      console.log(`${moved} later day file(s) in ${daysDir} moved down one number; ${day.date}.json is now the test day`);
    }
  }
} catch (e) {
  await c.query('rollback').catch(() => undefined);
  console.error(`stopped: ${e.message}`);
  failed = true;
} finally {
  await c.end();
}
process.exit(failed ? 1 : 0);
