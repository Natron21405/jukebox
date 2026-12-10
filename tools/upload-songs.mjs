#!/usr/bin/env node
// Copies app/public/songs.json into the private `songs` table that turn-based play (the `match` Edge Function) picks
// songs from. Run it once after the migration 20261211100000_turn_based.sql, and again after every song batch.
// Songs no longer in songs.json are deleted from the table. Needs SUPABASE_DB_URL in .env. Prints counts only.
//   node tools/upload-songs.mjs
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadEnv } from './env.mjs';
import { ROOT } from './lib.mjs';

const env = loadEnv();
if (!env.SUPABASE_DB_URL) { console.error('missing SUPABASE_DB_URL in .env'); process.exit(1); }
const songs = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'public', 'songs.json'), 'utf8'));
const usable = songs.filter((s) => s && typeof s.id === 'string' && Number.isInteger(s.year));

const c = new pg.Client({ connectionString: env.SUPABASE_DB_URL });
await c.connect();
try {
  await c.query('begin');
  const CHUNK = 500;
  for (let i = 0; i < usable.length; i += CHUNK) {
    const part = usable.slice(i, i + CHUNK);
    await c.query(
      `insert into public.songs (id, year, data, updated_at)
       select x.id, x.year, x.data, now() from jsonb_to_recordset($1::jsonb) as x(id text, year int, data jsonb)
       on conflict (id) do update set year = excluded.year, data = excluded.data, updated_at = now()`,
      [JSON.stringify(part.map((s) => ({ id: s.id, year: s.year, data: s })))],
    );
  }
  const del = await c.query('delete from public.songs where not (id = any($1::text[]))', [usable.map((s) => s.id)]);
  const n = (await c.query('select count(*)::int n from public.songs')).rows[0].n;
  await c.query('commit');
  console.log(`songs table: ${usable.length} uploaded, ${del.rowCount} removed, ${n} in the table`);
} catch (e) {
  await c.query('rollback').catch(() => undefined);
  console.error(`upload failed: ${e.message}`);
  process.exit(1);
} finally {
  await c.end();
}
