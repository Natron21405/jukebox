// Supabase Edge Function `daily`: the server for the Daily (Blitz Daily + Closest Year Daily) and leagues.
// All game rules live in app/src (shared with the web app and its tests); tools/build-daily-function.mjs bundles them
// into ./engine.js, which this file imports. Deploy (after the migration 20261221100000_daily.sql):
//   node tools/build-daily-function.mjs
//   npx supabase functions deploy daily --no-verify-jwt --project-ref <project ref>
// --no-verify-jwt: phones call it with the publishable key only; every action checks the player's secret code itself.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleDaily } from './engine.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const iso = (ms: number) => new Date(ms).toISOString();
const ms = (t: string) => Date.parse(t);
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const must = <T>(r: { data: T; error: unknown }): T => { if (r.error) throw r.error; return r.data; };
const isDup = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: string }).code === '23505';

const statsOf = (r: Row) => ({
  days: r.days, total: Number(r.total), streak: r.streak, bestStreak: r.best_streak, lastDay: r.last_day,
  best: r.best ?? { day: null, blitz: null, closestYear: null },
  halves: r.halves ?? { blitz: { days: 0, total: 0 }, closestYear: { days: 0, total: 0 } },
});
const playerRow = (p: Row) => ({ id: p.id as string, stats: statsOf(p), name: (p.name ?? null) as string | null, seenAt: p.seen_at ? ms(p.seen_at) : 0 });
const dayRowOf = (r: Row) => ({
  playerId: r.player_id, day: r.day, blitz: r.blitz, closestYear: r.closest_year, total: r.total, yearsOff: r.years_off, blitzMs: r.blitz_ms,
  named: r.blitz_named, exact: r.cy_exact,
});
const leagueOf = (r: Row) => ({ code: r.code, name: r.name, starterId: r.starter_id, createdAt: ms(r.created_at), lastActiveAt: ms(r.last_active_at) });

/** Read every page of a select (PostgREST returns at most 1,000 rows at a time). */
async function all(q: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const data = must(await q(from, from + 999)) ?? [];
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

const store = {
  async day(date: string) {
    const r = must(await db.from('daily_days').select('date, number, blitz, closest_year, counts').eq('date', date).maybeSingle()) as Row | null;
    return r ? { date: r.date, number: r.number, blitz: r.blitz, closestYear: r.closest_year, counts: r.counts !== false } : null;
  },
  async uncountedDays() {
    return new Set((must(await db.from('daily_days').select('date').eq('counts', false)) as Row[]).map((r) => r.date as string));
  },
  async unusedSongs(limit: number) {
    return (must(await db.rpc('daily_unused_songs', { p_limit: limit })) as Row[]).map((r) => r.data);
  },
  async insertBackupDay(date: string, blitz: string[], closestYear: string[]) {
    must(await db.rpc('daily_insert_backup_day', { p_date: date, p_blitz: blitz, p_closest_year: closestYear }));
  },
  async songs(ids: readonly string[]) {
    if (!ids.length) return [];
    return (must(await db.from('songs').select('data').in('id', [...ids])) as Row[]).map((r) => r.data);
  },
  async playerByToken(hash: string) {
    const t = must(await db.from('daily_player_tokens').select('player_id').eq('token_hash', hash).maybeSingle()) as Row | null;
    if (!t) return null;
    const p = must(await db.from('daily_players').select('*').eq('id', t.player_id).maybeSingle()) as Row | null;
    return p ? playerRow(p) : null;
  },
  async player(id: string) {
    const p = must(await db.from('daily_players').select('*').eq('id', id).maybeSingle()) as Row | null;
    return p ? playerRow(p) : null;
  },
  async setPlayerName(id: string, name: string) {
    must(await db.from('daily_players').update({ name }).eq('id', id));
  },
  async touchPlayer(id: string, now: number) {
    must(await db.from('daily_players').update({ seen_at: iso(now) }).eq('id', id));
  },
  async seen(ids: readonly string[]) {
    const rows = ids.length ? (must(await db.from('daily_players').select('id, seen_at').in('id', [...new Set(ids)])) as Row[]) : [];
    return new Map(rows.map((r) => [r.id as string, ms(r.seen_at)]));
  },
  async insertPlayer(id: string, hash: string, now: number) {
    must(await db.from('daily_players').insert({ id, created_at: iso(now), seen_at: iso(now) }));
    must(await db.from('daily_player_tokens').insert({ token_hash: hash, player_id: id, created_at: iso(now) }));
  },
  async addToken(hash: string, playerId: string, now: number) {
    must(await db.from('daily_player_tokens').insert({ token_hash: hash, player_id: playerId, created_at: iso(now) }));
  },
  // deno-lint-ignore no-explicit-any
  async setStats(playerId: string, s: { days: number; total: number; streak: number; bestStreak: number; lastDay: string | null; best: any; halves: any }) {
    must(await db.from('daily_players').update({ days: s.days, total: s.total, streak: s.streak, best_streak: s.bestStreak, last_day: s.lastDay, best: s.best, halves: s.halves }).eq('id', playerId));
  },
  async stats(ids: readonly string[]) {
    const rows = ids.length ? (must(await db.from('daily_players').select('*').in('id', [...ids])) as Row[]) : [];
    return new Map(rows.map((r) => [r.id as string, statsOf(r)]));
  },
  async result(playerId: string, day: string) {
    const r = must(await db.from('daily_results').select('*').eq('player_id', playerId).eq('day', day).maybeSingle()) as Row | null;
    if (!r) return null;
    return {
      playerId: r.player_id, day: r.day, play: r.play, version: r.version,
      summary: { blitz: r.blitz, closestYear: r.closest_year, total: r.total, yearsOff: r.years_off, blitzMs: r.blitz_ms, named: r.blitz_named, exact: r.cy_exact, flagged: r.flagged },
    };
  },
  // deno-lint-ignore no-explicit-any
  async saveResult(row: any, version: number | null, now: number) {
    const s = row.summary;
    const fields = {
      play: row.play, blitz: s.blitz, closest_year: s.closestYear, total: s.total, years_off: s.yearsOff, blitz_ms: s.blitzMs, blitz_named: s.named, cy_exact: s.exact, flagged: s.flagged,
      updated_at: iso(now),
    };
    if (version === null) {
      const { error } = await db.from('daily_results').insert({ player_id: row.playerId, day: row.day, version: 1, ...fields });
      if (isDup(error)) return false;
      if (error) throw error;
      return true;
    }
    const data = must(await db.from('daily_results').update({ ...fields, version: version + 1 })
      .eq('player_id', row.playerId).eq('day', row.day).eq('version', version).select('day')) as Row[];
    return data.length === 1;
  },
  async days(ids: readonly string[], since: string | null) {
    if (!ids.length) return [];
    const rows = await all((from, to) => {
      let q = db.from('daily_results').select('player_id, day, blitz, closest_year, total, years_off, blitz_ms, blitz_named, cy_exact').in('player_id', [...ids]);
      if (since) q = q.gte('day', since);
      return q.order('day').order('player_id').range(from, to);
    });
    return rows.map(dayRowOf);
  },
  async funFacts(playerId: string) {
    return must(await db.rpc('daily_fun', { p_player: playerId }));
  },
  async league(code: string) {
    if (!code) return null;
    const r = must(await db.from('daily_leagues').select('*').eq('code', code).maybeSingle()) as Row | null;
    return r ? leagueOf(r) : null;
  },
  // deno-lint-ignore no-explicit-any
  async insertLeague(l: any) {
    const { error } = await db.from('daily_leagues').insert({
      code: l.code, name: l.name, starter_id: l.starterId, created_at: iso(l.createdAt), last_active_at: iso(l.lastActiveAt),
    });
    if (isDup(error)) return false;
    if (error) throw error;
    return true;
  },
  async setStarter(code: string, playerId: string) {
    must(await db.from('daily_leagues').update({ starter_id: playerId }).eq('code', code));
  },
  async deleteLeague(code: string) {
    must(await db.from('daily_leagues').delete().eq('code', code));
  },
  async members(code: string) {
    const rows = must(await db.from('daily_league_members').select('league_code, player_id, name, joined_at').eq('league_code', code)) as Row[];
    return rows.map((r) => ({ leagueCode: r.league_code, playerId: r.player_id, name: r.name, joinedAt: ms(r.joined_at) }));
  },
  async leaguesOf(playerId: string) {
    const mine = must(await db.from('daily_league_members').select('league_code, name').eq('player_id', playerId)) as Row[];
    if (!mine.length) return [];
    const codes = mine.map((m) => m.league_code as string);
    const leagues = must(await db.from('daily_leagues').select('*').in('code', codes)) as Row[];
    const everyone = must(await db.from('daily_league_members').select('league_code').in('league_code', codes)) as Row[];
    const count = (c: string) => everyone.filter((m) => m.league_code === c).length;
    return leagues.map((l) => ({ league: leagueOf(l), myName: mine.find((m) => m.league_code === l.code)!.name, members: count(l.code) }));
  },
  // deno-lint-ignore no-explicit-any
  async insertMember(m: any, nameKey: string) {
    const { error } = await db.from('daily_league_members').insert({
      league_code: m.leagueCode, player_id: m.playerId, name: m.name, name_key: nameKey, joined_at: iso(m.joinedAt),
    });
    if (isDup(error)) return 'taken';
    if (error) throw error;
    return 'ok';
  },
  async renameLeague(code: string, name: string) {
    must(await db.from('daily_leagues').update({ name }).eq('code', code));
  },
  async renameMember(code: string, playerId: string, name: string, nameKey: string) {
    const { error } = await db.from('daily_league_members').update({ name, name_key: nameKey }).eq('league_code', code).eq('player_id', playerId);
    if (isDup(error)) return 'taken';
    if (error) throw error;
    return 'ok';
  },
  async deleteMember(code: string, playerId: string) {
    must(await db.from('daily_league_members').delete().eq('league_code', code).eq('player_id', playerId));
  },
  async touchLeagues(playerId: string, now: number) {
    const mine = must(await db.from('daily_league_members').select('league_code').eq('player_id', playerId)) as Row[];
    if (mine.length) must(await db.from('daily_leagues').update({ last_active_at: iso(now) }).in('code', mine.map((m) => m.league_code)));
  },
  // deno-lint-ignore no-explicit-any
  async insertLink(l: any) {
    const { error } = await db.from('daily_links').insert({ code: l.code, player_id: l.playerId, made_by: l.madeBy, expires_at: iso(l.expiresAt) });
    if (isDup(error)) return false;
    if (error) throw error;
    return true;
  },
  async peekLink(code: string, now: number) {
    if (!code) return null;
    const r = must(await db.from('daily_links').select('code, player_id, made_by, expires_at')
      .eq('code', code).is('used_at', null).gt('expires_at', iso(now)).maybeSingle()) as Row | null;
    return r ? { code: r.code, playerId: r.player_id, madeBy: r.made_by, expiresAt: ms(r.expires_at) } : null;
  },
  async takeLink(code: string, now: number) {
    if (!code) return null;
    const rows = must(await db.from('daily_links').update({ used_at: iso(now) })
      .eq('code', code).is('used_at', null).gt('expires_at', iso(now)).select('code, player_id, made_by, expires_at')) as Row[];
    const r = rows[0];
    return r ? { code: r.code, playerId: r.player_id, madeBy: r.made_by, expiresAt: ms(r.expires_at) } : null;
  },
  async purge(idleBefore: number, linksBefore: number) {
    await db.from('daily_leagues').delete().lt('last_active_at', iso(idleBefore));
    await db.from('daily_links').delete().lt('expires_at', iso(linksBefore));
  },
};

const deps = { store, now: () => Date.now(), rng: Math.random, token: () => crypto.randomUUID(), id: () => crypto.randomUUID() };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  let body: unknown;
  try { body = await req.json(); } catch { body = null; }
  try {
    // deno-lint-ignore no-explicit-any
    const out = await handleDaily(deps as any, body as any);
    return Response.json(out, { headers: CORS });
  } catch (e) {
    console.error('daily failed', e instanceof Error ? e.message : String(e));
    return Response.json({ ok: false, reason: 'server' }, { status: 500, headers: CORS });
  }
});
