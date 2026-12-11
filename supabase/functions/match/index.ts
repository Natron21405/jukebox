// Supabase Edge Function `match`: the server for turn-based play (Duel and Group).
// All game rules live in app/src (shared with the web app and its tests); tools/build-match-function.mjs bundles them
// into ./engine.js, which this file imports. Deploy (after the migration 20261211100000_turn_based.sql):
//   node tools/build-match-function.mjs
//   npx supabase functions deploy match --no-verify-jwt --project-ref <project ref>
// --no-verify-jwt: phones call it with the publishable key only; every action checks the seat token itself.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleMatch } from './engine.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const iso = (ms: number) => new Date(ms).toISOString();

const store = {
  async get(code: string) {
    const { data, error } = await db.from('matches').select('code, state, version').eq('code', code).maybeSingle();
    if (error) throw error;
    return data;
  },
  async getMany(codes: readonly string[]) {
    if (codes.length === 0) return [];
    const { data, error } = await db.from('matches').select('code, state, version').in('code', [...codes]);
    if (error) throw error;
    return data ?? [];
  },
  async insert(code: string, state: unknown, deleteAfter: number) {
    const { error } = await db.from('matches').insert({ code, state, version: 1, delete_after: iso(deleteAfter) });
    if (error && error.code === '23505') return false; // code already taken
    if (error) throw error;
    return true;
  },
  async update(code: string, state: unknown, version: number, deleteAfter: number) {
    const { data, error } = await db.from('matches')
      .update({ state, version: version + 1, updated_at: iso(Date.now()), delete_after: iso(deleteAfter) })
      .eq('code', code).eq('version', version).select('code');
    if (error) throw error;
    return (data ?? []).length === 1;
  },
  async purge(now: number) {
    await db.from('matches').delete().lt('delete_after', iso(now));
  },
  async songs(decades: readonly number[]) {
    const lo = decades.length ? Math.min(...decades) : 1900;
    const hi = decades.length ? Math.max(...decades) + 9 : 2100;
    const out: unknown[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('songs').select('data').gte('year', lo).lte('year', hi).order('id').range(from, from + 999);
      if (error) throw error;
      for (const r of data ?? []) out.push(r.data);
      if (!data || data.length < 1000) break;
    }
    return out;
  },
};

const deps = { store, now: () => Date.now(), rng: Math.random, token: () => crypto.randomUUID() };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  let body: unknown;
  try { body = await req.json(); } catch { body = null; }
  try {
    // deno-lint-ignore no-explicit-any
    const out = await handleMatch(deps as any, body as any);
    return Response.json(out, { headers: CORS });
  } catch (e) {
    console.error('match failed', e instanceof Error ? e.message : String(e));
    return Response.json({ ok: false, reason: 'server' }, { status: 500, headers: CORS });
  }
});
