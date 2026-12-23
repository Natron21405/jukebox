import fs from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../../logic/config';
import { addDays, dailyDate, emptyPlay, noStats } from '../../logic/daily';
import { seededRng } from '../../logic/rng';
import { fakeTurnSongs } from '../match/testSongs';
import { dailyApi, memoryDailyStore } from './client';
import { answerFrom, directTransport, type Snapshot } from './direct';
import type { DailyRequest, DailyResponse } from './protocol';
import { handleDaily, hashToken } from './server';

const D = CONFIG.daily;
const SQL = fs.readFileSync(new URL('../../../../supabase/migrations/20261223010000_daily_direct.sql', import.meta.url), 'utf8');
const TOKEN = 'made-up-token-0001';

describe('daily_read and daily_start: the numbers written in SQL', () => {
  it('match CONFIG.daily', () => {
    const sql = Object.fromEntries([...SQL.matchAll(/when '(\w+)' then (\d+)\n/g)].map((m) => [m[1], Number(m[2])]));
    expect(sql).toEqual({
      songsPerHalf: D.songsPerHalf, blitzMs: D.blitzSeconds * 1000, closestYearMs: D.roundSeconds * 1000, loadGraceMs: D.loadGraceMs,
      retriesPerHalf: D.retriesPerHalf, seenEveryMs: D.seenEveryMs, starterAwayDays: D.starterAwayDays,
    });
    expect(new Set([...SQL.matchAll(/time zone '([^']+)'/g)].map((m) => m[1]))).toEqual(new Set([D.timeZone]));
  });
});

describe('directTransport: the database first, the Edge Function when it cannot', () => {
  const NOW = Date.UTC(2027, 0, 4, 18);
  const snap: Snapshot = {
    now: NOW, player: { id: 'p1', name: 'Sam', stats: noStats() },
    days: [{ date: '2027-01-04', number: 1, counts: true, blitz: [null, null, null, null, null], closestYear: [null, null, null, null, null] }],
    plays: [{ day: '2027-01-04', play: emptyPlay() }], leagues: [], members: [], results: [],
  };
  const setup = (answer: () => Promise<unknown>) => {
    const rpc = vi.fn(answer);
    const fn = vi.fn(async (_: DailyRequest): Promise<DailyResponse> => ({ ok: false, reason: 'from-function' }));
    return { rpc, fn, api: dailyApi(directTransport(rpc, fn)) };
  };

  it('works a page out from the rows, without calling the function', async () => {
    const { api, fn, rpc } = setup(async () => snap);
    const r = await api.today(TOKEN);
    expect(r).toMatchObject({ ok: true, today: { number: 1, name: 'Sam', me: { blitz: { started: false, songs: [] } } } });
    expect(rpc).toHaveBeenCalledWith('daily_read', { p_token: TOKEN, p_what: 'today', p_arg: null });
    expect(fn).not.toHaveBeenCalled();
  });

  it('starts a song from the database, naming the Daily the phone has open', async () => {
    const song = { index: 0, clipUrl: 'https://example.invalid/clip/1.m4a', elapsedMs: 0, limitMs: 30000, partial: null, retriesLeft: 1 };
    const { api, fn, rpc } = setup(async () => ({ ok: true, date: '2027-01-04', song }));
    expect(await api.start(TOKEN, 'blitz', '2027-01-04')).toEqual({ ok: true, date: '2027-01-04', song });
    expect(rpc).toHaveBeenCalledWith('daily_start', { p_token: TOKEN, p_half: 'blitz', p_date: '2027-01-04' });
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ['says fallback', async () => ({ fallback: true })],
    ['is not there yet or refuses', async () => null],
    ['cannot be reached', async () => { throw new Error('offline'); }],
    ['sends something odd', async () => ({ days: 7 })],
  ])('asks the function when the database %s', async (_, answer) => {
    const { api, fn } = setup(answer);
    expect(await api.today(TOKEN)).toEqual({ ok: false, reason: 'from-function' });
    expect(fn).toHaveBeenCalledWith({ action: 'today', token: TOKEN });
  });

  it('sends answers and changes only to the function', async () => {
    const { api, fn, rpc } = setup(async () => snap);
    await api.answer(TOKEN, '2027-01-04', 'blitz', 0, { text: 'x' }, 100);
    await api.joinLeague(TOKEN, 'ABCDEFGH');
    await api.peekLeague('ABCDEFGH');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(rpc).not.toHaveBeenCalled();
  });
});

// The real SQL against the server's own code: the same made-up history in both, every page and every kind of start
// compared. OPT-IN, on a throwaway local Postgres with all migrations applied (it empties the Daily tables and songs):
//   DAILY_TEST_DB_URL=postgres://postgres@localhost:5499/daily_test npx vitest run src/net/daily/direct.test.ts
const url = process.env.DAILY_TEST_DB_URL;
const local = !!url && /^(localhost|127\.0\.0\.1|)$/.test(new URL(url).hostname);
describe.skipIf(!local)('the SQL gives the same pages as the server code (opt-in: DAILY_TEST_DB_URL)', () => {
  it('for 24 players over 20 days', async () => {
    const { Client } = createRequire(new URL('../../../../package.json', import.meta.url))('pg');
    const db = new Client({ connectionString: url });
    await db.connect();
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    try {
      // --- a made-up history, played through the server code
      const rng = seededRng(5);
      const pick = (n: number) => Math.floor(rng() * n);
      const real = Date.now(), today = dailyDate(real), first = addDays(today, -20);
      const songs = fakeTurnSongs(210);
      const id = (n: number) => songs[n].id;
      const days = Array.from({ length: 21 }, (_, i) => ({
        date: addDays(first, i), number: i, counts: i !== 0 && i !== 19,
        blitz: [0, 1, 2, 3, 4].map((k) => id(i * 10 + k)), closestYear: [5, 6, 7, 8, 9].map((k) => id(i * 10 + k)),
      }));
      const store = memoryDailyStore({ songs, days });
      let now = real - 20 * 86_400_000, n = 0;
      const deps = { store, now: () => now, rng, token: () => `made-up-token-${String(++n).padStart(4, '0')}`, id: () => `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}` };
      const send = async (req: DailyRequest) => JSON.parse(JSON.stringify(await handleDaily(deps, req)));
      const players: Array<{ token: string; playerId: string }> = [];
      for (let i = 0; i < 24; i++) players.push(await send({ action: 'hello' }));
      const codes: string[] = [];
      for (let l = 0; l < 4; l++) {
        now += 1000;
        codes.push((await send({ action: 'league-create', token: players[l].token, name: `League ${l}`, playerName: `P${l}` })).code);
        for (let i = 0; i < 22; i++) if (i !== l && rng() < 0.5) { now += 1000; await send({ action: 'league-join', token: players[i].token, code: codes[l], playerName: `P${i}` }); }
      }
      const playHalf = async (token: string, half: 'blitz' | 'closest_year', leave: number) => {
        for (let i = 0; i < 5; i++) {
          const s = await send({ action: 'start', token, half });
          if (!s.ok) return;
          if (rng() < 0.05) { now += 3000; await send({ action: 'clip-failed', token, date: s.date, half, index: s.song.index, elapsedMs: 1000 }); if (rng() < leave) return; await send({ action: 'start', token, half }); }
          if (rng() < leave) return; // walks away mid-song
          const song = songs.find((x) => x.previewUrl === s.song.clipUrl)!;
          for (let t = 0; t < 2; t++) {
            now += 1000 + pick(9000);
            const input = half === 'blitz' ? { text: rng() < 0.6 ? song.title : 'nope' } : { year: rng() < 0.1 ? null : song.year + pick(9) - 4, artist: rng() < 0.5 ? song.artists[0] : '' };
            const a = await send({ action: 'answer', token, date: s.date, half, index: s.song.index, input, elapsedMs: 900 + pick(9000) });
            if (a.ok && a.outcome.final) break;
          }
        }
      };
      for (let i = 0; i <= 20; i++) {
        for (const [k, p] of players.entries()) {
          if (k === 0 && i > 2) continue; // a starter who stopped playing: handed over after 14 days
          now = real - (20 - i) * 86_400_000 - (i === 20 ? [600_000, 40_000, 15_000][k % 3] : 0);
          if (rng() < 0.75) await playHalf(p.token, 'blitz', i === 20 ? 0.2 : 0.03);
          now = Math.min(now, real - (20 - i) * 86_400_000);
          if (rng() < 0.7) await playHalf(p.token, 'closest_year', i === 20 ? 0.2 : 0.03);
        }
      }

      // --- the same rows into Postgres
      await q('truncate public.daily_days, public.daily_players, public.daily_player_tokens, public.daily_results, public.daily_leagues, public.daily_league_members, public.daily_links');
      await q("delete from public.songs where id like 'test-%'");
      for (const s of songs) await q('insert into public.songs (id, year, data) values ($1, $2, $3)', [s.id, s.year, JSON.stringify(s)]);
      for (const d of days) await q('insert into public.daily_days (date, number, blitz, closest_year, counts) values ($1,$2,$3,$4,$5)', [d.date, d.number, d.blitz, d.closestYear, d.counts]);
      for (const p of players) {
        const r = (await store.player(p.playerId))!, s = r.stats;
        await q('insert into public.daily_players (id, name, seen_at, days, total, streak, best_streak, last_day, best, halves) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
          [r.id, r.name, new Date(r.seenAt), s.days, s.total, s.streak, s.bestStreak, s.lastDay, JSON.stringify(s.best), JSON.stringify(s.halves)]);
        await q('insert into public.daily_player_tokens (token_hash, player_id) values ($1, $2)', [await hashToken(p.token), p.playerId]);
        for (const d of days) {
          const x = store.rawResult(p.playerId, d.date);
          if (x) await q('insert into public.daily_results (player_id, day, play, blitz, closest_year, total, years_off, blitz_ms, blitz_named, cy_exact, flagged, version) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
            [p.playerId, d.date, JSON.stringify(x.play), x.summary.blitz, x.summary.closestYear, x.summary.total, x.summary.yearsOff, x.summary.blitzMs, x.summary.named, x.summary.exact, x.summary.flagged, x.version]);
        }
      }
      for (const c of codes) {
        const l = (await store.league(c))!;
        await q('insert into public.daily_leagues (code, name, starter_id, last_active_at) values ($1,$2,$3,$4)', [l.code, l.name, l.starterId, new Date(l.lastActiveAt)]);
        for (const m of await store.members(c)) await q('insert into public.daily_league_members (league_code, player_id, name, name_key, joined_at) values ($1,$2,$3,$4,$5)', [c, m.playerId, m.name, m.name.toLowerCase(), new Date(m.joinedAt)]);
      }

      // --- as the browser (role anon): every page, for everyone
      const rpc = async (fn: string, args: unknown[]) => {
        await q('begin'); await q('set local role anon');
        const r = (await q(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as r`, args))[0].r;
        await q('commit');
        return r;
      };
      let pages = 0;
      const compare = async (req: DailyRequest, what: string, arg: string | null) => {
        const token = 'token' in req ? req.token ?? null : null;
        const snap = await rpc('daily_read', [token, what, arg]);
        now = snap.now;
        const mine = JSON.parse(JSON.stringify(await answerFrom(snap, req)));
        expect(mine, `${what} ${arg}`).toEqual(await send(req));
        pages++;
        return JSON.stringify(snap);
      };
      const secret = (day: typeof days[number], playerId: string) => {
        const p = store.rawResult(playerId, day.date)?.play;
        const open = (half: 'blitz' | 'closest_year', ids: string[]) => ids.filter((_, i) => !p?.[half]?.songs[i]);
        return [...open('blitz', day.blitz), ...open('closest_year', day.closestYear)].map((x) => songs.find((s) => s.id === x)!);
      };
      // The first starter looks last (looking counts as being seen): someone else's look hands their league over.
      for (const p of [...players.slice(1), players[0], { token: 'nobody-has-this-token', playerId: '' }]) {
        const seen = await compare({ action: 'today', token: p.token }, 'today', null);
        for (const s of secret(days[20], p.playerId)) { expect(seen).not.toContain(`"${s.id}"`); expect(seen).not.toContain(`"${s.title}"`); expect(seen).not.toContain(s.previewUrl); }
        expect(seen).not.toContain(p.token);
        await compare({ action: 'my-leagues', token: p.token }, 'my-leagues', null);
        await compare({ action: 'profile', token: p.token }, 'profile', null);
        await compare({ action: 'past-day', token: p.token }, 'past-day', null);
        for (const i of [0, 7, 19, 20, 21]) await compare({ action: 'past-day', token: p.token, date: addDays(first, i) }, 'past-day', addDays(first, i));
        for (const c of [...codes, 'NQSUCHAA']) await compare({ action: 'league-board', token: p.token, code: c }, 'league-board', c);
      }
      const [{ starter_id: starter }] = await q('select starter_id from public.daily_leagues where code = $1', [codes[0]]);
      expect(starter).not.toBe(players[0].playerId);
      expect(starter).toBe((await store.league(codes[0]))!.starterId);
      now = real; await compare({ action: 'today', token: null }, 'today', null);

      // --- starting the next song: same play saved, same answer; what needs the rules goes to the function
      const kinds = { fresh: 0, running: 0, done: 0, fallback: 0 };
      for (const p of players) for (const half of ['blitz', 'closest_year'] as const) {
        const stored = async () => (await q('select play from public.daily_results where player_id = $1 and day = $2', [p.playerId, today]))[0];
        const before = (await stored())?.play[half];
        const cur = before?.songs[before.next];
        const r = await rpc('daily_start', [p.token, half, today]);
        const row = await stored();
        if (r.fallback) { kinds.fallback++; expect(cur && (cur.pausedMs !== undefined || Date.now() - cur.startedAt > 35_000)).toBe(true); continue; }
        now = r.ok ? row.play[half].songs[r.song.index].startedAt + r.song.elapsedMs : Date.now();
        // The server also closes the other game's timed-out song here; daily_start leaves that to the next answer.
        const other = half === 'blitz' ? 'closest_year' : 'blitz';
        expect(await send({ action: 'start', token: p.token, half, date: today })).toEqual(r);
        expect(row.play[half]).toEqual(store.rawResult(p.playerId, today)!.play[half]);
        expect(Object.keys(row.play).sort()).toEqual([other, half].sort());
        kinds[!r.ok ? 'done' : cur ? 'running' : 'fresh']++;
      }
      for (const [k, v] of Object.entries(kinds)) expect(v, k).toBeGreaterThan(0);
      expect(await rpc('daily_start', [players[0].token, 'blitz', addDays(today, -1)])).toEqual({ fallback: true });
      expect(await rpc('daily_start', ['nobody-has-this-token', 'blitz', today])).toEqual({ ok: false, reason: 'no-player' });

      // --- the browser reaches nothing else
      for (const sql of ["select public.daily_player_of('x')", "select public.daily_day_seen(current_date, null, 0)", "select public.daily_rows('{}', current_date, current_date)", "select public.daily_fun('00000000-0000-4000-8000-000000000001')", 'select * from public.daily_results', 'select * from public.daily_players', 'select * from public.daily_days', 'select * from public.songs']) {
        await q('begin'); await q('set local role anon');
        await expect(q(sql), sql).rejects.toThrow(/permission denied/);
        await q('rollback');
      }
      // The fun stats were really compared: somebody has each of them.
      const fun = await Promise.all(players.map(async (p) => (await send({ action: 'profile', token: p.token })).profile.fun));
      expect(fun.some((f) => f.fastest && f.exact && f.bestDecade)).toBe(true);
      expect(pages).toBeGreaterThan(300);
      console.log(`pages compared: ${pages}; starts: ${JSON.stringify(kinds)}`);
    } finally { await db.end(); }
  }, 120_000);
});
