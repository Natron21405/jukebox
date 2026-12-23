import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG } from '../../logic/config';
import type { GameMode } from '../../logic/lobby';
import { seededRng, type Rng } from '../../logic/rng';
import type { Song } from '../../logic/types';
import type { MatchKind, MatchState, MatchView, PlayedSong, StartedSong } from '../../logic/match/types';
import type { KV } from '../storage';
import type { MatchRequest, MatchResponse } from './protocol';
import { handleMatch, type MatchRow, type MatchStore } from './server';

/**
 * The phone's side of turn-based play: typed calls over one transport. The real transport calls the Supabase Edge
 * Function `match`; the fake runs the same server code in memory (tests and the dev pages).
 */
export type Fail = { ok: false; reason: string };
export type Res<T> = ({ ok: true } & T) | Fail;

export interface MatchApi {
  create(a: { game: GameMode; kind: MatchKind; settings: Record<string, unknown>; name: string }): Promise<Res<{ code: string; token: string; view: MatchView }>>;
  join(a: { code: string; name: string; tokens: string[]; reclaim?: boolean }): Promise<Res<{ token: string; kind: 'new' | 'resumed'; view: MatchView }>>;
  view(code: string, token: string | null): Promise<Res<{ view: MatchView }>>;
  start(code: string, token: string): Promise<Res<{ song: StartedSong }>>;
  answer(code: string, token: string, index: number, input: unknown, elapsedMs: number | null): Promise<Res<{ final: boolean; points: number; r: unknown; played: PlayedSong | null; view: MatchView }>>;
  /** The clip will not play: a spare song in its place (`swapped`), or the song closes as a miss (`missed`). */
  skip(code: string, token: string, index: number): Promise<Res<{ kind: 'swapped'; song: StartedSong } | { kind: 'missed'; final: boolean; points: number; r: unknown; played: PlayedSong | null; view: MatchView }>>;
  giveUp(code: string, token: string): Promise<Res<{ view: MatchView }>>;
  /** The next game of the series; `change` picks a new game and settings (otherwise the same ones). */
  rematch(code: string, token: string, change?: { game: GameMode; settings: Record<string, unknown> }): Promise<Res<{ code: string }>>;
  /** An open Group's starter ends it now (everyone who joined has played). */
  end(code: string, token: string): Promise<Res<{ view: MatchView }>>;
  list(items: Array<{ code: string; token: string }>): Promise<Res<{ views: MatchView[]; gone: string[] }>>;
}

export type Transport = (req: MatchRequest) => Promise<MatchResponse>;

export function matchApi(send: Transport): MatchApi {
  const call = <T>(req: MatchRequest) => send(req).catch((): Fail => ({ ok: false, reason: 'network' })) as Promise<Res<T>>;
  return {
    create: (a) => call({ action: 'create', ...a }),
    join: (a) => call({ action: 'join', ...a }),
    view: (code, token) => call({ action: 'view', code, token }),
    start: (code, token) => call({ action: 'start', code, token }),
    answer: (code, token, index, input, elapsedMs) => call({ action: 'answer', code, token, index, input, elapsedMs }),
    skip: (code, token, index) => call({ action: 'skip', code, token, index }),
    giveUp: (code, token) => call({ action: 'give-up', code, token }),
    rematch: (code, token, change) => call({ action: 'rematch', code, token, ...(change ? { game: change.game, settings: change.settings } : {}) }),
    end: (code, token) => call({ action: 'end', code, token }),
    list: (items) => call({ action: 'list', items }),
  };
}

/** The real thing: the Supabase Edge Function `match` (deployed from supabase/functions/match). */
export function supabaseMatchApi(client: SupabaseClient): MatchApi {
  return matchApi(async (req) => {
    const { data, error } = await client.functions.invoke('match', { body: req });
    if (error || !data) return { ok: false, reason: 'network' };
    return data as MatchResponse;
  });
}

// ------------------------------------------------------------------ in memory

export interface FakeMatchServer {
  api: MatchApi;
  /** The raw transport (the dev server answers plain JSON requests with it). */
  send: Transport;
  /** Move the fake clock (ms). */
  advance(ms: number): void;
  setNow(ms: number): void;
  now(): number;
  /** The raw stored match (tests only). */
  peek(code: string): MatchState | null;
  /** Change the stored match in place (tests only: e.g. make it an old match with several sets). */
  edit(code: string, fn: (m: MatchState) => void): void;
}

/** The server code over an in-memory table, with its own clock. Every call goes through JSON, like the network. */
export function fakeMatchServer(o: { songs: Song[]; now?: number; rng?: Rng } = { songs: [] }): FakeMatchServer {
  let clock = o.now ?? Date.UTC(2026, 11, 10, 18, 0, 0);
  const rows = new Map<string, MatchRow & { deleteAfter: number }>();
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const store: MatchStore = {
    async get(code) { const r = rows.get(code); return r ? clone({ code: r.code, state: r.state, version: r.version }) : null; },
    async getMany(codes) { return codes.flatMap((c) => { const r = rows.get(c); return r ? [clone({ code: r.code, state: r.state, version: r.version })] : []; }); },
    async insert(code, state, deleteAfter) { if (rows.has(code)) return false; rows.set(code, { code, state: clone(state), version: 1, deleteAfter }); return true; },
    async update(code, state, version, deleteAfter) {
      const r = rows.get(code);
      if (!r || r.version !== version) return false;
      rows.set(code, { code, state: clone(state), version: version + 1, deleteAfter });
      return true;
    },
    async purge(now) { for (const [c, r] of rows) if (r.deleteAfter < now) rows.delete(c); },
    async songs() { return o.songs; },
  };
  const rng = o.rng ?? seededRng(7);
  let n = 0;
  const deps = { store, now: () => clock, rng, token: () => `tok-${(++n).toString().padStart(4, '0')}-${Math.floor(rng() * 1e9).toString(36).padStart(8, '0')}` };
  const send: Transport = async (req) => clone(await handleMatch(deps, clone(req)));
  return {
    api: matchApi(send),
    send,
    advance(ms) { clock += ms; },
    setNow(ms) { clock = ms; },
    now: () => clock,
    peek: (code) => (rows.get(code) ? clone(rows.get(code)!.state) : null),
    edit(code, fn) { const r = rows.get(code); if (r) fn(r.state); },
  };
}

// ------------------------------------------------------------------ the phone's own list of matches

/** A match this phone has a seat in (Your games). The token is the seat's secret. */
export interface StoredMatch {
  code: string; token: string; name: string; game: GameMode; kind: MatchKind; savedAt: number;
  /** Hidden from Your games. The seat token stays, so the link (or a rematch) still finds the seat; opening it un-hides it. */
  hidden?: boolean;
}

export const MATCHES_KEY = 'jukebox.matches';

export const matchStore = (kv: KV) => {
  const load = (): StoredMatch[] => {
    try {
      const v = JSON.parse(kv.getItem(MATCHES_KEY) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is StoredMatch => !!x && typeof x.code === 'string' && typeof x.token === 'string') : [];
    } catch { return []; }
  };
  const save = (list: StoredMatch[]) => { try { kv.setItem(MATCHES_KEY, JSON.stringify(list.slice(0, CONFIG.turns.maxRemembered))); } catch { /* storage full or blocked */ } };
  return {
    all: load,
    get: (code: string) => load().find((m) => m.code === code) ?? null,
    /** Remember a seat (newest first). */
    put(m: StoredMatch) { save([m, ...load().filter((x) => x.code !== m.code)]); },
    remove(code: string) { save(load().filter((x) => x.code !== code)); },
    /** Take a match off Your games but keep its seat (see StoredMatch.hidden). */
    hide(code: string) { save(load().map((x) => (x.code === code ? { ...x, hidden: true } : x))); },
    /** Every seat token this phone holds (sent on join, so a rematch or a second visit finds its seat). */
    tokens: () => [...new Set(load().map((m) => m.token))],
  };
};
