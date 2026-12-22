#!/usr/bin/env node
// Rechecks that the clips of upcoming Dailies still play (Apple can pull a preview after a day was uploaded).
// Reads the uploaded days from the private daily_days table, today and the next N days (US Central), and plays each
// clip the same way the upload did (tools/daily-clips.mjs; never saves audio). Prints dates, counts and song ids only.
//   node tools/check-daily-clips.mjs              today + the next 7 days
//   node tools/check-daily-clips.mjs --days 30    today + the next 30 days
// A failing day that is not live yet: swap the song in its day file and run node tools/upload-days.mjs.
// Exits 1 when any clip fails. Needs SUPABASE_DB_URL in .env.
import pg from 'pg';
import { loadEnv } from './env.mjs';
import { checkClips } from './daily-clips.mjs';

const i = process.argv.indexOf('--days');
const days = i > 0 ? Number(process.argv[i + 1]) : 7;
if (!Number.isInteger(days) || days < 0 || days > 366) { console.error('--days must be 0 to 366'); process.exit(1); }
const central = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const today = central(new Date());
const last = central(new Date(Date.now() + days * 86_400_000));

const env = loadEnv();
if (!env.SUPABASE_DB_URL) { console.error('missing SUPABASE_DB_URL in .env'); process.exit(1); }
const c = new pg.Client({ connectionString: env.SUPABASE_DB_URL });
await c.connect();
let failed = false;
try {
  const dayRows = (await c.query(
    `select to_char(date, 'YYYY-MM-DD') as date, blitz || closest_year as ids from public.daily_days where date between $1 and $2 order by date`,
    [today, last],
  )).rows;
  const ids = [...new Set(dayRows.flatMap((d) => d.ids))];
  const songs = (await c.query(`select id, data->>'previewUrl' as url from public.songs where id = any($1::text[])`, [ids])).rows;
  const urlOf = new Map(songs.map((s) => [s.id, s.url]));
  const bad = await checkClips(ids.map((id) => ({ id, url: urlOf.get(id) ?? null })));
  if (!dayRows.length) console.log(`no Dailies uploaded from ${today} to ${last}`);
  if (bad.length) {
    failed = true;
    console.error(`${bad.length} of ${ids.length} clips failed:`);
    for (const b of bad) {
      const dates = dayRows.filter((d) => d.ids.includes(b.id)).map((d) => `${d.date}${d.date === today ? ' (live today)' : ''}`);
      console.error(`  - ${dates.join(', ')}: ${b.id} ${b.reason}`);
    }
  } else if (dayRows.length) {
    console.log(`${dayRows.length} Dailies (${dayRows[0].date} to ${dayRows.at(-1).date}), ${ids.length} clips: all play`);
  }
} finally {
  await c.end();
}
process.exit(failed ? 1 : 0);
