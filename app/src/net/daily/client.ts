import type { SupabaseClient } from '@supabase/supabase-js';
import { noStats, type DayRow, type NewBest, type PlayerStats } from '../../logic/daily/boards';
import { funFacts } from '../../logic/daily/fun';
import { dailySong, type AnswerOutcome, type DailyStartedSong, type DaySummary, type Half, type HalfView } from '../../logic/daily/play';
import { nameKey } from '../../logic/names';
import { seededRng, type Rng } from '../../logic/rng';
import type { Song } from '../../logic/types';
import type { KV } from '../storage';
import { directTransport } from './direct';
import type { DailyRequest, DailyResponse, LeagueBoardView, LeaguePeek, LeagueSummary, LinkPeek, PastDayView, ProfileView, RenameTaken, TodayView } from './protocol';
import { handleDaily, type DailyStore, type DayRecord, type LeagueRow, type LinkRow, type MemberRow, type ResultRow } from './server';

/**
 * The phone's side of the Daily: typed calls over one transport. The real transport calls the Supabase Edge Function
 * `daily`; the fake runs the same server code over in-memory tables (tests and, later, the dev pages).
 * Screens are built in a later step; this is only what they will call.
 */
export type Fail = { ok: false; reason: string; suggestion?: string };
export type Res<T> = ({ ok: true } & T) | Fail;

export interface DailyApi {
  time(): Promise<Res<{ now: number }>>;
  /** A new guest player: keep the token (dailyPlayer(kv).setToken). */
  hello(): Promise<Res<{ token: string; playerId: string }>>;
  today(token: string | null): Promise<Res<{ today: TodayView }>>;
  /** Play the next song. `date`: finish a Daily started before midnight (yesterday); omit for today's. */
  start(token: string, half: Half, date?: string): Promise<Res<{ date: string; song: DailyStartedSong }>>;
  answer(token: string, date: string, half: Half, index: number, input: unknown, elapsedMs: number | null): Promise<Res<{ outcome: AnswerOutcome; half: HalfView; summary: DaySummary; newBest: NewBest }>>;
  /** The clip would not load: start the song again (once per half, before any try). */
  retry(token: string, date: string, half: Half, index: number): Promise<Res<{ date: string; song: DailyStartedSong }>>;
  /** The clip did not start: pauses the clock until start() (uses the one retry). */
  clipFailed(token: string, date: string, half: Half, index: number, elapsedMs: number): Promise<Res<{ retriesLeft: number }>>;
  /** Whose a phone link is, without using it up ("Use this device as Sam?"). */
  peekLink(code: string): Promise<Res<LinkPeek>>;
  /** Your profile: days played, average, streaks, and your best day, best Blitz and best Closest Year with their songs. */
  profile(token: string): Promise<Res<{ profile: ProfileView }>>;
  /** A past Daily as you played it (default yesterday): songs, scores, your place in each league that day. */
  pastDay(token: string, date?: string): Promise<Res<{ day: PastDayView }>>;
  myLeagues(token: string): Promise<Res<{ leagues: LeagueSummary[] }>>;
  /** The starter renames a league. */
  renameLeague(token: string, code: string, name: string): Promise<Res<object>>;
  /** Change your name in every league you are in; `taken` lists leagues where someone already has it (kept as before there). */
  /** Changes the main name, and the name in every league where it is free; `taken` leagues keep their current name. */
  renameMe(token: string, name: string): Promise<Res<{ name: string; renamed: string[]; taken: RenameTaken[] }>>;
  /** playerName: omit to use the main name. */
  createLeague(token: string, name: string, playerName?: string): Promise<Res<{ code: string }>>;
  /** Before joining: the league's name, player count and today's boards. */
  peekLeague(code: string): Promise<Res<LeaguePeek>>;
  /** playerName: omit to join as the main name; give one for a league-only name (or the first name). */
  joinLeague(token: string, code: string, playerName?: string): Promise<Res<{ kind: 'joined' | 'already' }>>;
  board(token: string, code: string): Promise<Res<{ board: LeagueBoardView }>>;
  /** Fails 'starter-closes' for the starter of a league with others in it: they close it instead. */
  leaveLeague(token: string, code: string): Promise<Res<object>>;
  closeLeague(token: string, code: string): Promise<Res<object>>;
  removeMember(token: string, code: string, playerId: string): Promise<Res<object>>;
  /** "Add another phone": a one-time code for this player's other phone. */
  phoneLink(token: string): Promise<Res<{ code: string; expiresAt: number }>>;
  /** "Let Sam back in": the league starter makes a one-time code for a member who lost their phone. */
  letBack(token: string, code: string, playerId: string): Promise<Res<{ code: string; expiresAt: number }>>;
  /** Use a phone link: a token for that player on this phone. */
  claimPhone(code: string): Promise<Res<{ token: string; playerId: string }>>;
}

export type DailyTransport = (req: DailyRequest) => Promise<DailyResponse>;

export function dailyApi(send: DailyTransport): DailyApi {
  const call = <T>(req: DailyRequest) => send(req).catch((): Fail => ({ ok: false, reason: 'network' })) as Promise<Res<T>>;
  return {
    time: () => call({ action: 'time' }),
    hello: () => call({ action: 'hello' }),
    today: (token) => call({ action: 'today', token }),
    start: (token, half, date) => call({ action: 'start', token, half, ...(date ? { date } : {}) }),
    answer: (token, date, half, index, input, elapsedMs) => call({ action: 'answer', token, date, half, index, input, elapsedMs }),
    retry: (token, date, half, index) => call({ action: 'retry', token, date, half, index }),
    clipFailed: (token, date, half, index, elapsedMs) => call({ action: 'clip-failed', token, date, half, index, elapsedMs }),
    peekLink: (code) => call({ action: 'link-peek', code }),
    pastDay: (token, date) => call({ action: 'past-day', token, ...(date ? { date } : {}) }),
    profile: (token) => call({ action: 'profile', token }),
    myLeagues: (token) => call({ action: 'my-leagues', token }),
    renameLeague: (token, code, name) => call({ action: 'league-rename', token, code, name }),
    renameMe: (token, name) => call({ action: 'rename-me', token, name }),
    createLeague: (token, name, playerName) => call({ action: 'league-create', token, name, ...(playerName !== undefined ? { playerName } : {}) }),
    peekLeague: (code) => call({ action: 'league-peek', code }),
    joinLeague: (token, code, playerName) => call({ action: 'league-join', token, code, ...(playerName !== undefined ? { playerName } : {}) }),
    board: (token, code) => call({ action: 'league-board', token, code }),
    leaveLeague: (token, code) => call({ action: 'league-leave', token, code }),
    closeLeague: (token, code) => call({ action: 'league-close', token, code }),
    removeMember: (token, code, playerId) => call({ action: 'league-remove', token, code, playerId }),
    phoneLink: (token) => call({ action: 'phone-link', token }),
    letBack: (token, code, playerId) => call({ action: 'league-let-back', token, code, playerId }),
    claimPhone: (code) => call({ action: 'phone-claim', code }),
  };
}

/**
 * The real thing: page loads and song starts from the database, the rest from the Supabase Edge Function `daily`
 * (deployed from supabase/functions/daily). See direct.ts.
 */
export function supabaseDailyApi(client: SupabaseClient): DailyApi {
  return dailyApi(directTransport(
    async (fn, args) => { const { data, error } = await client.rpc(fn, args); return error ? null : data; },
    async (req) => {
      const { data, error } = await client.functions.invoke('daily', { body: req });
      if (error || !data) return { ok: false, reason: 'network' };
      return data as DailyResponse;
    },
  ));
}

// ------------------------------------------------------------------ in memory

export interface FakeDailyServer {
  api: DailyApi;
  send: DailyTransport;
  advance(ms: number): void;
  setNow(ms: number): void;
  now(): number;
  /** Add or replace a day (as the upload script would). */
  putDay(day: DayRecord): void;
  /** The raw stored result (tests only). */
  peekResult(playerId: string, day: string): ResultRow | null;
}

/** The server code over in-memory tables with their own clock. Every call goes through JSON, like the network. */
export function memoryDailyStore(o: { songs: Song[]; days?: DayRecord[] }): DailyStore & { putDay(d: DayRecord): void; rawResult(p: string, d: string): ResultRow | null } {
  const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);
  const songs = new Map(o.songs.map((s) => [s.id, s]));
  const days = new Map((o.days ?? []).map((d) => [d.date, d]));
  const players = new Map<string, PlayerStats>();
  const names = new Map<string, string>();
  const seen = new Map<string, number>();
  const tokens = new Map<string, string>();
  const results = new Map<string, ResultRow>();
  const leagues = new Map<string, LeagueRow>();
  let members: Array<MemberRow & { key: string }> = [];
  const links = new Map<string, LinkRow & { usedAt: number | null }>();
  const rowOf = (r: ResultRow): DayRow => ({
    playerId: r.playerId, day: r.day, blitz: r.summary.blitz, closestYear: r.summary.closestYear, total: r.summary.total, yearsOff: r.summary.yearsOff, blitzMs: r.summary.blitzMs,
    named: r.summary.named, exact: r.summary.exact,
  });
  return {
    putDay: (d) => { days.set(d.date, clone(d)); },
    rawResult: (p, d) => clone(results.get(`${p}|${d}`) ?? null),
    async day(date) { return clone(days.get(date) ?? null); },
    async unusedSongs(limit) {
      const used = new Set([...days.values()].flatMap((d) => [...d.blitz, ...d.closestYear]));
      return [...songs.values()].filter((x) => !used.has(x.id) && x.previewUrl).slice(0, limit).map(clone);
    },
    async uncountedDays() { return new Set([...days.values()].filter((x) => x.counts === false).map((x) => x.date)); },
    async insertBackupDay(date, blitz, closestYear) {
      if (days.has(date)) return;
      const number = Math.max(0, ...[...days.values()].map((x) => x.number)) + 1;
      days.set(date, { date, number, blitz: [...blitz], closestYear: [...closestYear] });
    },
    async songs(ids) { return ids.flatMap((id) => (songs.has(id) ? [clone(songs.get(id)!)] : [])); },
    async playerByToken(hash) { const id = tokens.get(hash); return id && players.has(id) ? { id, stats: clone(players.get(id)!), name: names.get(id) ?? null, seenAt: seen.get(id) ?? 0 } : null; },
    async insertPlayer(id, hash, now) { players.set(id, noStats()); tokens.set(hash, id); seen.set(id, now); },
    async setPlayerName(id, name) { names.set(id, name); },
    async player(id) { return players.has(id) ? { id, stats: clone(players.get(id)!), name: names.get(id) ?? null, seenAt: seen.get(id) ?? 0 } : null; },
    async touchPlayer(id, now) { seen.set(id, now); },
    async seen(ids) { return new Map(ids.map((id) => [id, seen.get(id) ?? 0])); },
    async addToken(hash, playerId) { tokens.set(hash, playerId); },
    async setStats(playerId, stats) { players.set(playerId, clone(stats)); },
    async stats(ids) { return new Map(ids.map((id) => [id, clone(players.get(id) ?? noStats())])); },
    async result(playerId, day) { return clone(results.get(`${playerId}|${day}`) ?? null); },
    async saveResult(row, version) {
      const k = `${row.playerId}|${row.day}`;
      const cur = results.get(k);
      if (version === null ? !!cur : cur?.version !== version) return false;
      results.set(k, { ...clone(row), version: (version ?? 0) + 1 });
      return true;
    },
    async days(ids, since) { return [...results.values()].filter((r) => ids.includes(r.playerId) && (since === null || r.day >= since)).map(rowOf); },
    async funFacts(playerId) {
      const list = (ids: string[]) => ids.map((id) => dailySong(songs.get(id)!)!);
      return funFacts([...results.values()].filter((r) => r.playerId === playerId).map((r) => {
        const d = days.get(r.day)!;
        return { play: r.play, songs: { date: d.date, number: d.number, counts: d.counts !== false, blitz: list(d.blitz), closest_year: list(d.closestYear) } };
      }));
    },
    async league(code) { return clone(leagues.get(code) ?? null); },
    async insertLeague(row) { if (leagues.has(row.code)) return false; leagues.set(row.code, clone(row)); return true; },
    async setStarter(code, playerId) { const l = leagues.get(code); if (l) l.starterId = playerId; },
    async deleteLeague(code) { leagues.delete(code); members = members.filter((m) => m.leagueCode !== code); },
    async members(code) { return members.filter((m) => m.leagueCode === code).map(({ key: _k, ...m }) => clone(m)); },
    async leaguesOf(playerId) {
      return members.filter((m) => m.playerId === playerId && leagues.has(m.leagueCode)).map((m) => ({
        league: clone(leagues.get(m.leagueCode)!), myName: m.name, members: members.filter((x) => x.leagueCode === m.leagueCode).length,
      }));
    },
    async insertMember(row, key) {
      if (members.some((m) => m.leagueCode === row.leagueCode && m.key === key && m.playerId !== row.playerId)) return 'taken';
      members.push({ ...clone(row), key });
      return 'ok';
    },
    async renameLeague(code, name) { const l = leagues.get(code); if (l) l.name = name; },
    async renameMember(code, playerId, name, key) {
      if (members.some((m) => m.leagueCode === code && m.key === key && m.playerId !== playerId)) return 'taken';
      for (const m of members) if (m.leagueCode === code && m.playerId === playerId) { m.name = name; m.key = key; }
      return 'ok';
    },
    async deleteMember(code, playerId) { members = members.filter((m) => !(m.leagueCode === code && m.playerId === playerId)); },
    async touchLeagues(playerId, now) { for (const m of members) if (m.playerId === playerId) { const l = leagues.get(m.leagueCode); if (l) l.lastActiveAt = now; } },
    async insertLink(row) { if (links.has(row.code)) return false; links.set(row.code, { ...clone(row), usedAt: null }); return true; },
    async peekLink(code, now) {
      const l = links.get(code);
      if (!l || l.usedAt !== null || l.expiresAt <= now) return null;
      const { usedAt: _u, ...row } = l;
      return clone(row);
    },
    async takeLink(code, now) {
      const l = links.get(code);
      if (!l || l.usedAt !== null || l.expiresAt <= now) return null;
      l.usedAt = now;
      const { usedAt: _u, ...row } = l;
      return clone(row);
    },
    async purge(idleBefore, linksBefore) {
      for (const [code, l] of leagues) if (l.lastActiveAt < idleBefore) { leagues.delete(code); members = members.filter((m) => m.leagueCode !== code); }
      for (const [code, l] of links) if (l.expiresAt < linksBefore) links.delete(code);
    },
  };
}

export function fakeDailyServer(o: { songs: Song[]; days?: DayRecord[]; now?: number; rng?: Rng }): FakeDailyServer {
  let clock = o.now ?? Date.UTC(2027, 0, 4, 18, 0, 0);
  const store = memoryDailyStore(o);
  const rng = o.rng ?? seededRng(11);
  let n = 0;
  const hex = () => Math.floor(rng() * 0xffffffff).toString(16).padStart(8, '0');
  const deps = {
    store, now: () => clock, rng,
    token: () => `dtok-${(++n).toString().padStart(4, '0')}-${hex()}${hex()}`,
    id: () => `${hex()}-0000-4000-8000-${hex()}${hex().slice(0, 4)}`,
  };
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const send: DailyTransport = async (req) => clone(await handleDaily(deps, clone(req)));
  return {
    api: dailyApi(send),
    send,
    advance(ms) { clock += ms; },
    setNow(ms) { clock = ms; },
    now: () => clock,
    putDay: (d) => store.putDay(d),
    peekResult: (p, d) => store.rawResult(p, d),
  };
}

// ------------------------------------------------------------------ what the browser keeps

/** This browser's Daily player: the secret token, and the name it used last (suggested when joining a league). */
export const DAILY_KEY = 'jukebox.daily';

export interface StoredDailyPlayer { token: string; playerId: string; lastName: string }

export const dailyPlayer = (kv: KV) => {
  const load = (): StoredDailyPlayer | null => {
    try {
      const v = JSON.parse(kv.getItem(DAILY_KEY) ?? 'null') as Partial<StoredDailyPlayer> | null;
      return v && typeof v.token === 'string' && typeof v.playerId === 'string' ? { token: v.token, playerId: v.playerId, lastName: typeof v.lastName === 'string' ? v.lastName : '' } : null;
    } catch { return null; }
  };
  const save = (p: StoredDailyPlayer) => { try { kv.setItem(DAILY_KEY, JSON.stringify(p)); } catch { /* storage full or blocked */ } };
  return {
    get: load,
    set: save,
    setName(name: string) { const p = load(); if (p && nameKey(name)) save({ ...p, lastName: name.trim() }); },
    clear() { try { kv.removeItem(DAILY_KEY); } catch { /* blocked */ } },
  };
};

/** The token for this browser, making a guest player the first time. */
const making = new WeakMap<KV, Promise<Res<StoredDailyPlayer>>>();
export async function ensureDailyPlayer(api: DailyApi, kv: KV): Promise<Res<StoredDailyPlayer>> {
  const have = dailyPlayer(kv).get();
  if (have) return { ok: true, ...have };
  // Asked again while the first is on its way (the rules page starts it, then the play page): one player, not two.
  let p = making.get(kv);
  if (!p) { p = makePlayer(api, kv).finally(() => making.delete(kv)); making.set(kv, p); }
  return p;
}
async function makePlayer(api: DailyApi, kv: KV): Promise<Res<StoredDailyPlayer>> {
  const store = dailyPlayer(kv);
  const r = await api.hello();
  if (!r.ok) return r;
  const p = { token: r.token, playerId: r.playerId, lastName: '' };
  store.set(p);
  return { ok: true, ...p };
}
