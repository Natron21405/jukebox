import type { DayRow, PlayerStats } from '../../logic/daily/boards';
import type { FunFacts } from '../../logic/daily/fun';
import type { DayPlay, DaySummary } from '../../logic/daily/play';
import type { RevealedSong } from '../../logic/match/types';
import type { Song } from '../../logic/types';
import type { DailyTransport } from './client';
import type { DailyRequest, DailyResponse } from './protocol';
import { cleanCode, handleDaily, type DailyStore } from './server';

/**
 * Page loads and song starts straight from the database, because Supabase counts Edge Function calls against the plan
 * but not database calls (supabase/migrations/20261223010000_daily_direct.sql).
 *
 * `daily_read` sends the stored rows this player may see, and the phone runs the server's own code (handleDaily) over
 * them, so a page comes out the same either way. Only pages for the player's own eyes: nothing worked out here is ever
 * sent back or saved. Answers, and everything that changes something, still go to the Edge Function, and so does any
 * call the database can't do (`fallback`, an error, or the migration not applied yet).
 */

/** What daily_read sends. A song is null until this player's go at it is over. */
export interface Snapshot {
  now: number;
  player: { id: string; name: string | null; stats: PlayerStats } | null;
  days?: Array<{ date: string; number: number; counts: boolean; blitz: Array<RevealedSong | null>; closestYear: Array<RevealedSong | null> } | null>;
  plays?: Array<{ day: string; play: DayPlay | null }>;
  leagues?: Array<{ code: string; name?: string; starterId?: string }>;
  members?: Array<{ leagueCode: string; playerId: string; name: string }>;
  stats?: Array<PlayerStats & { playerId: string }>;
  results?: DayRow[];
  uncounted?: string[];
  fun?: FunFacts;
}

/** Calls a database function; null when it failed in any way. */
export type Rpc = (fn: 'daily_read' | 'daily_start', args: Record<string, unknown>) => Promise<unknown>;

/** The parts of a DailyStore the page loads use, over one snapshot. */
function snapshotStore(s: Snapshot): DailyStore {
  const songs = new Map<string, Song>();
  const slot = (date: string, half: string) => (song: RevealedSong | null, i: number) => {
    // A song not played yet is a blank with a made-up id: pages only list songs the player is done with.
    const id = song?.id ?? `hidden:${date}:${half}:${i}`;
    songs.set(id, { ...(song ?? { title: '', artists: [], featuredArtists: [], year: 0 }), id, previewUrl: 'hidden' } as Song);
    return id;
  };
  const days = new Map((s.days ?? []).flatMap((d) => (d ? [[d.date, {
    date: d.date, number: d.number, counts: d.counts, blitz: d.blitz.map(slot(d.date, 'b')), closestYear: d.closestYear.map(slot(d.date, 'c')),
  }] as const] : [])));
  const leagues = (s.leagues ?? []).map((l) => ({ code: l.code, name: l.name ?? '', starterId: l.starterId ?? '', createdAt: 0, lastActiveAt: 0 }));
  // In joining order, as the database sent them.
  const members = (s.members ?? []).map((m, i) => ({ ...m, joinedAt: i }));
  const results = s.results ?? [];
  const store: Partial<DailyStore> = {
    async day(date) { return days.get(date) ?? null; },
    async songs(ids) { return ids.flatMap((id) => songs.get(id) ?? []); },
    async uncountedDays() { return new Set(s.uncounted ?? []); },
    async playerByToken() { return s.player && { ...s.player, seenAt: s.now }; },
    // The database has already done the starter hand-over: everyone counts as seen.
    async seen(ids) { return new Map(ids.map((id) => [id, s.now])); },
    async stats(ids) { return new Map((s.stats ?? []).filter((r) => ids.includes(r.playerId)).map((r) => [r.playerId, r])); },
    async result(playerId, day) {
      const play = s.plays?.find((p) => p.day === day)?.play;
      if (!play) return null;
      const r = results.find((x) => x.playerId === playerId && x.day === day);
      const summary: DaySummary = { blitz: null, closestYear: null, total: 0, yearsOff: null, blitzMs: null, named: null, exact: null, ...r, flagged: false };
      return { playerId, day, play, summary, version: 0 };
    },
    async days(ids, since) { return results.filter((r) => ids.includes(r.playerId) && (since === null || r.day >= since)); },
    // Sent since migration 20261223200000; without it the function answers instead.
    async funFacts() { if (!s.fun) throw new Error('no fun stats sent'); return s.fun; },
    async league(code) { return leagues.find((l) => l.code === code) ?? null; },
    async members(code) { return members.filter((m) => m.leagueCode === code); },
    async leaguesOf(playerId) {
      return leagues.flatMap((league) => {
        const all = members.filter((m) => m.leagueCode === league.code);
        const me = all.find((m) => m.playerId === playerId);
        return me ? [{ league, myName: me.name, members: all.length }] : [];
      });
    },
  };
  // Anything else would be a change: a page load never makes one, and handleDaily throwing means "ask the function".
  return store as DailyStore;
}

const never = (): never => { throw new Error('page loads only'); };

/** The answer to a page load, worked out on the phone from what daily_read sent. */
export function answerFrom(s: Snapshot, req: DailyRequest): Promise<DailyResponse> {
  return handleDaily({ store: snapshotStore(s), now: () => s.now, rng: never, token: never, id: never }, req);
}

const arg = (req: DailyRequest): string | null =>
  req.action === 'past-day' ? req.date ?? null : req.action === 'league-board' ? cleanCode(req.code) : null;

const READS: ReadonlySet<string> = new Set(['today', 'past-day', 'my-leagues', 'league-board', 'profile'] satisfies Array<DailyRequest['action']>);

const usable = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !('fallback' in v);

/** The transport the site uses: the database where it can, else the Edge Function (`fn`). */
export function directTransport(rpc: Rpc, fn: DailyTransport): DailyTransport {
  const direct = async (req: DailyRequest): Promise<DailyResponse | null> => {
    if (READS.has(req.action)) {
      const s = await rpc('daily_read', { p_token: 'token' in req ? req.token ?? null : null, p_what: req.action, p_arg: arg(req) });
      return usable(s) ? answerFrom(s as unknown as Snapshot, req) : null;
    }
    // The database says `fallback` for a Daily from before midnight (`date` is not today's any more).
    if (req.action === 'start') {
      const r = await rpc('daily_start', { p_token: req.token, p_half: req.half, p_date: req.date ?? null });
      return usable(r) ? (r as unknown as DailyResponse) : null;
    }
    return null;
  };
  return async (req) => (await direct(req).catch(() => null)) ?? fn(req);
}
