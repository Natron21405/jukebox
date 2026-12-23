import { CONFIG } from '../../logic/config';
import type { GameMode } from '../../logic/lobby';
import type { Rng } from '../../logic/rng';
import type { Song } from '../../logic/types';
import {
  answerSong, canSwap, cleanMatchCode, endMatch, giveUp, skipSong, createMatch, hasTurnRules, joinMatch, keepMs, newMatchCode, normalizeMatchSettings, pickMatchSongs,
  rematchArgs, seatOf, startSong, tick, viewOf,
  type MatchKind, type MatchSong, type MatchState,
} from '../../logic/match';
import type { MatchRequest, MatchResponse } from './protocol';

/**
 * The turn-based server: one entry point, `handleMatch`, that the Supabase Edge Function (supabase/functions/match)
 * and the in-memory fake both call. It loads the match, brings its clock up to date, runs one action and saves it with a
 * version check (two phones answering at once never overwrite each other: the loser retries).
 *
 * Nothing here reads the database directly: the caller passes a MatchStore.
 */
export interface MatchRow { code: string; state: MatchState; version: number }

export interface MatchStore {
  get(code: string): Promise<MatchRow | null>;
  getMany(codes: readonly string[]): Promise<MatchRow[]>;
  /** False if the code is already taken. */
  insert(code: string, state: MatchState, deleteAfter: number): Promise<boolean>;
  /** Save only if the row is still at `version` (it becomes version + 1). False on a clash. */
  update(code: string, state: MatchState, version: number, deleteAfter: number): Promise<boolean>;
  /** Delete matches whose keep time has passed. */
  purge(now: number): Promise<void>;
  /** The song pool (the server's private copy of songs.json), narrowed to the chosen decades when it can. */
  songs(decades: readonly number[]): Promise<Song[]>;
}

export interface ServerDeps {
  store: MatchStore;
  now: () => number;
  rng: Rng;
  /** A new secret seat token. */
  token: () => string;
}

const MAX_RETRIES = 4;
const fail = (reason: string): MatchResponse => ({ ok: false, reason });
const tokensOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string' && t.length >= 16 && t.length <= 64).slice(0, CONFIG.turns.maxRemembered + 5) : []);
const tokenOf = (v: unknown): string | null => (typeof v === 'string' && v.length >= 16 && v.length <= 64 ? v : null);
const deleteAfter = (m: MatchState) => m.updatedAt + keepMs(m);

/** Load a match, tick it, run `act`, save if it changed (retrying on a clash). */
async function withMatch(d: ServerDeps, rawCode: unknown, act: (m: MatchState, now: number) => MatchResponse | Promise<MatchResponse>): Promise<MatchResponse> {
  const code = typeof rawCode === 'string' ? cleanMatchCode(rawCode) : '';
  if (code.length !== CONFIG.turns.codeLength) return fail('no-match');
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const row = await d.store.get(code);
    if (!row) return fail('no-match');
    const before = JSON.stringify(row.state);
    const m = row.state;
    const now = d.now();
    tick(m, now);
    const out = await act(m, now);
    if (JSON.stringify(m) === before) return out;
    if (await d.store.update(code, m, row.version, deleteAfter(m))) return out;
  }
  return fail('busy');
}

async function insertNew(d: ServerDeps, make: (code: string) => MatchState): Promise<MatchState | null> {
  for (let i = 0; i < 5; i++) {
    const m = make(newMatchCode(d.rng));
    if (await d.store.insert(m.code, m, deleteAfter(m))) return m;
  }
  return null;
}

export async function handleMatch(d: ServerDeps, req: MatchRequest): Promise<MatchResponse> {
  switch (req?.action) {
    case 'time':
      return { ok: true, now: d.now() };

    case 'create': {
      if (!hasTurnRules(req.game)) return fail('bad-game');
      const kind: MatchKind = req.kind === 'group' ? 'group' : 'duel';
      const settings = normalizeMatchSettings(req.settings);
      const name = typeof req.name === 'string' ? req.name : '';
      const nameKeyLen = name.trim().replace(/\s+/g, ' ').length;
      if (!nameKeyLen) return fail('empty');
      if (nameKeyLen > CONFIG.maxNameLength) return fail('too-long');
      await d.store.purge(d.now()).catch(() => undefined);
      const pool = await d.store.songs(settings.decades);
      const songs = pickMatchSongs(pool, settings, settings.sets * settings.perSet, [], d.rng);
      if (!songs) return fail('few-songs');
      const token = d.token();
      const m = await insertNew(d, (code) => createMatch({
        code, game: req.game as GameMode, kind, settings, songs, now: d.now(), rng: d.rng, seats: [{ name, token }],
      }));
      if (!m) return fail('busy');
      return { ok: true, code: m.code, token, view: viewOf(m, token, d.now()) };
    }

    case 'join': {
      const tokens = tokensOf(req.tokens);
      const newToken = d.token();
      let token = '';
      return withMatch(d, req.code, (m, now) => {
        const r = joinMatch(m, { name: typeof req.name === 'string' ? req.name : '', tokens, newToken, now, reclaim: req.reclaim === true });
        if (!r.ok) return fail(r.reason);
        token = r.player.token;
        return { ok: true, token, kind: r.kind, view: viewOf(m, token, now) };
      });
    }

    case 'view':
      return withMatch(d, req.code, (m, now) => ({ ok: true, view: viewOf(m, tokenOf(req.token), now) }));

    case 'start':
      return withMatch(d, req.code, (m, now) => {
        const p = seatOf(m, tokenOf(req.token));
        if (!p) return fail('no-seat');
        const r = startSong(m, p, now);
        return r.ok ? { ok: true, song: r.song } : fail(r.reason);
      });

    case 'answer':
      return withMatch(d, req.code, (m, now) => {
        const p = seatOf(m, tokenOf(req.token));
        if (!p) return fail('no-seat');
        const r = answerSong(m, p, typeof req.index === 'number' ? req.index : -1, req.input, req.elapsedMs, now);
        return r.ok ? { ok: true, ...r.outcome, view: viewOf(m, p.token, now) } : fail(r.reason);
      });

    case 'skip': {
      // A spare is only looked up when the song can still be swapped (nobody has finished it).
      let spare: MatchSong | null | undefined;
      return withMatch(d, req.code, async (m, now) => {
        const p = seatOf(m, tokenOf(req.token));
        if (!p) return fail('no-seat');
        const index = typeof req.index === 'number' ? req.index : -1;
        if (spare === undefined && index === p.next && canSwap(m, index)) {
          const inMatch = new Set(m.songs.map((s) => s.id));
          const pool = (await d.store.songs(m.settings.decades)).filter((s) => !inMatch.has(s.id));
          spare = pickMatchSongs(pool, m.settings, 1, m.series.usedSongs, d.rng)?.[0] ?? null;
        }
        const r = skipSong(m, p, index, spare ?? null, now);
        if (!r.ok) return fail(r.reason);
        return r.kind === 'swapped' ? { ok: true, kind: 'swapped', song: r.song } : { ok: true, kind: 'missed', ...r.outcome, view: viewOf(m, p.token, now) };
      });
    }

    case 'give-up':
      return withMatch(d, req.code, (m, now) => {
        const p = seatOf(m, tokenOf(req.token));
        if (!p) return fail('no-seat');
        const r = giveUp(m, p, now);
        return r.ok ? { ok: true, view: viewOf(m, p.token, now) } : fail(r.reason);
      });

    case 'end':
      return withMatch(d, req.code, (m, now) => {
        const p = seatOf(m, tokenOf(req.token));
        if (!p) return fail('no-seat');
        const r = endMatch(m, p, now);
        return r.ok ? { ok: true, view: viewOf(m, p.token, now) } : fail(r.reason);
      });

    case 'rematch': {
      const token = tokenOf(req.token);
      // Rematch with new settings: a game this server can run, and the settings cleaned like a new game's.
      const change = req.game !== undefined || req.settings !== undefined
        ? (typeof req.game === 'string' && hasTurnRules(req.game as GameMode) ? { game: req.game as GameMode, settings: normalizeMatchSettings(req.settings) } : null)
        : undefined;
      if (change === null) return fail('bad-request');
      let made: MatchState | null = null;
      const first = await withMatch(d, req.code, async (m, now) => {
        if (!seatOf(m, token)) return fail('no-seat');
        if (m.status !== 'over') return fail('not-over');
        if (m.rematch) return { ok: true, code: m.rematch };
        const settings = change?.settings ?? m.settings;
        const pool = await d.store.songs(settings.decades);
        const used = [...m.series.usedSongs, ...m.songs.map((s) => s.id)];
        const count = change ? settings.perSet * settings.sets : m.songs.length;
        const songs = pickMatchSongs(pool, settings, count, used, d.rng);
        if (!songs) return fail('few-songs');
        made = made ?? await insertNew(d, (code) => createMatch(rematchArgs(m, code, songs, now, d.rng, token ?? undefined, change)));
        if (!made) return fail('busy');
        m.rematch = made.code;
        return { ok: true, code: made.code };
      });
      return first;
    }

    case 'list': {
      const items = Array.isArray(req.items) ? req.items.slice(0, CONFIG.turns.maxRemembered) : [];
      const want = new Map<string, string>();
      for (const it of items) {
        const code = typeof it?.code === 'string' ? cleanMatchCode(it.code) : '';
        const token = tokenOf(it?.token);
        if (code && token) want.set(code, token);
      }
      const rows = await d.store.getMany([...want.keys()]);
      const now = d.now();
      const views = rows.map((r) => { tick(r.state, now); return viewOf(r.state, want.get(r.code) ?? null, now, true); });
      // Deadlines that passed are applied to the copies only; the next visit to each match saves them.
      return { ok: true, views, gone: [...want.keys()].filter((c) => !rows.some((r) => r.code === c)) };
    }

    default:
      return fail('bad-request');
  }
}
