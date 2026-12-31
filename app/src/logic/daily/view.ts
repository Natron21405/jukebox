import { CONFIG } from '../config';
import { bzResultOf } from '../match/blitz';
import type { CyResult } from '../match/closestYear';
import type { Boards, NewBest } from './boards';
import { addDays, daysBetween } from './dates';
import type { DaySummary, Half, HalfView } from './play';

/** What the Daily, league and profile screens say, as pure functions over what the server sends. */

/** 7,522 */
export const points = (n: number) => n.toLocaleString('en-US');
export const HALF_NAME: Record<Half, string> = { blitz: 'Blitz', closest_year: 'Closest Year' };
export const otherHalf = (h: Half): Half => (h === 'blitz' ? 'closest_year' : 'blitz');

// ------------------------------------------------------------------ dates

const at = (date: string) => new Date(`${date}T12:00:00Z`);
const part = (date: string, o: Intl.DateTimeFormatOptions) => at(date).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });
/** Dec 21 */
export const shortDay = (date: string) => part(date, { month: 'short', day: 'numeric' });
/** Sun, Dec 21 */
export const longDay = (date: string) => part(date, { weekday: 'short', month: 'short', day: 'numeric' });
/** Sun */
export const weekday = (date: string) => part(date, { weekday: 'short' });
/** "Dec 15 to 21", or "Dec 29 to Jan 4" across a month. */
export function weekLabel(start: string): string {
  const end = addDays(start, 6);
  return `${shortDay(start)} to ${start.slice(0, 7) === end.slice(0, 7) ? String(Number(end.slice(8))) : shortDay(end)}`;
}

// ------------------------------------------------------------------ songs

export type SongKind = 'right' | 'close' | 'miss';
type PlayedSong = HalfView['songs'][number];

const cyOf = (r: unknown) => (r ?? {}) as Partial<CyResult>;

/**
 * Right: named it, or the exact year. Close: a year near enough for points. Miss: the rest, also with the artist right,
 * since the colour is about the year (Nathan, 2026-12-23: yellow made a year 12 off look close).
 */
export function songKind(half: Half, s: Pick<PlayedSong, 'points' | 'r'>): SongKind {
  if (half === 'blitz') return bzResultOf(s.r).rightMs !== null ? 'right' : 'miss';
  const { year, distance } = cyOf(s.r);
  if (year == null || distance == null) return 'miss';
  return distance === 0 ? 'right' : distance < CONFIG.daily.cyYearPoints.length ? 'close' : 'miss';
}

/** One mark per song of the half, null for songs not played. */
export function marksOf(half: Half, v: HalfView): Array<SongKind | null> {
  return Array.from({ length: CONFIG.daily.songsPerHalf }, (_, i) => {
    const s = v.songs.find((x) => x.index === i);
    return s ? songKind(half, s) : null;
  });
}

export const soFar = (v: HalfView) => v.songs.reduce((t, s) => t + s.points, 0);

/** "4 of 5 named" / "2 exact". */
export function halfNote(half: Half, v: HalfView): string {
  const n = v.songs.filter((s) => songKind(half, s) === 'right').length;
  return half === 'blitz' ? `${n} of ${CONFIG.daily.songsPerHalf} named` : `${n} exact`;
}

/** "8.4 s" */
export const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

/**
 * The line of years under a Closest Year answer: whole decades around both years, at least 20 years long, so that one
 * year is about as wide from song to song. It never runs past `lastYear` (this year): there it ends on that year instead
 * of the next whole decade. `ticks` are the years written under it (at most five).
 */
export function yearScale(real: number, mine: number, lastYear: number): { from: number; to: number; ticks: number[] } {
  const lo = Math.min(real, mine), hi = Math.max(real, mine);
  const end = Math.ceil(Math.max(hi, lastYear) / 10) * 10;
  let from = Math.floor(lo / 10) * 10, to = Math.max(from + 10, Math.ceil(hi / 10) * 10);
  if (to - from < 20) { if (to + 10 <= end && hi - from >= to - lo) to += 10; else from -= 10; } // room on the nearer side
  to = Math.max(hi, Math.min(to, lastYear));
  const step = [10, 20, 30].find((n) => (to - from) / n <= 4) ?? 50;
  const ticks: number[] = [];
  for (let y = from; y <= to; y += step) ticks.push(y);
  if (ticks[ticks.length - 1] !== to) {
    if ((to - ticks[ticks.length - 1]) / (to - from) < 0.15) ticks.pop(); // too close to the end to fit both
    ticks.push(to);
  }
  return { from, to, ticks };
}

/** A song in a list: its title line and the line under it. `why`: say how a missed Blitz song was missed. */
export function songLines(half: Half, s: PlayedSong, why: boolean): { title: string; sub: string } {
  const artist = s.song.artists.join(', ');
  if (half === 'blitz') {
    const r = bzResultOf(s.r);
    const bits = [artist, String(s.song.year)];
    if (r.rightMs !== null) bits.push(...(r.tries.length > 1 ? ['2nd try'] : []), seconds(r.rightMs));
    else if (why) bits.push(r.tries.length ? `you typed “${r.tries[r.tries.length - 1].text}”` : 'out of time');
    return { title: s.song.title, sub: bits.join(' · ') };
  }
  const r = cyOf(s.r);
  return { title: `${s.song.title} · ${s.song.year}`, sub: `You: ${r.year ?? 'no year'} · ${r.artistHit ? 'artist right' : 'no artist'}` };
}

/** The last song closed by itself (nothing was sent for it): what "Keep going" explains. */
export function ranOut(half: Half, v: HalfView): number | null {
  const last = v.songs[v.songs.length - 1];
  if (!last || last.points > 0) return null;
  const nothing = half === 'blitz' ? bzResultOf(last.r).tries.length === 0 : cyOf(last.r).year == null && !cyOf(last.r).artist;
  return nothing ? last.index + 1 : null;
}

// ------------------------------------------------------------------ share

const SQUARE: Record<SongKind, string> = { right: '🟩', close: '🟨', miss: '🟥' };

/** The lines of the share text. The address is the game's only, never a league's (Nathan, 2026-12-21). */
export function shareLines(a: { number: number; summary: DaySummary; streak: number; blitz: HalfView; closestYear: HalfView; site: string }): string[] {
  const row = (half: Half, v: HalfView, score: number) => `${HALF_NAME[half]} ${marksOf(half, v).map((k) => SQUARE[k ?? 'miss']).join('')} ${points(score)}`;
  const { blitz, closestYear, total } = a.summary;
  return [
    `One Track Mind Daily #${a.number}`,
    ...(blitz !== null && closestYear !== null ? [`${points(total)} points${a.streak > 0 ? ` 🔥${a.streak}` : ''}`] : []),
    ...(blitz !== null ? [row('blitz', a.blitz, blitz)] : []),
    ...(closestYear !== null ? [row('closest_year', a.closestYear, closestYear)] : []),
    a.site,
  ];
}

// ------------------------------------------------------------------ leagues

export const byName = <T extends { name: string }>(list: readonly T[]): T[] => [...list].sort((a, b) => a.name.localeCompare(b.name));

export type BoardTab = 'today' | 'week' | 'all';
export type BoardGame = 'overall' | 'blitz' | 'closest_year';

export interface BoardRow {
  playerId: string;
  name: string;
  you: boolean;
  /** Null: nothing to rank yet (shown as a dash, after everyone else). */
  rank: number | null;
  /** The number the board ranks by. */
  score: number | null;
  /** Today only. */
  streak: number;
  /** Under the name on a phone: "4 of 5 · avg 8.4 s" (the time per song named), "2 exact", "Blitz only". */
  note: string;
  blitz: number | null;
  closestYear: number | null;
  /** This week, Monday to Sunday (days still to come are null). */
  days: Array<number | null>;
  /** All time. */
  dailies: number;
  best: number | null;
}

/** One league board as rows: everyone ranked, then the members with nothing on it, A to Z. */
export function boardRows(b: Boards, members: ReadonlyArray<{ playerId: string; name: string }>, me: string, tab: BoardTab, game: BoardGame): BoardRow[] {
  const blank = (m: { playerId: string; name: string }): BoardRow => ({
    playerId: m.playerId, name: m.name, you: m.playerId === me, rank: null, score: null, streak: 0, note: '', blitz: null, closestYear: null,
    days: Array.from({ length: 7 }, () => null), dailies: 0, best: null,
  });
  const today = new Map(b.today.map((r) => [r.playerId, r]));
  let ranked: BoardRow[];
  if (tab === 'today') {
    const extra = (id: string) => ({ streak: today.get(id)?.streak ?? 0, blitz: today.get(id)?.blitz ?? null, closestYear: today.get(id)?.closestYear ?? null });
    if (game === 'overall') {
      ranked = b.today.map((r) => ({
        ...blank(r), ...extra(r.playerId), rank: r.rank, score: r.total,
        note: r.closestYear === null ? 'Blitz only' : r.blitz === null ? 'Closest Year only' : '',
      }));
    } else {
      ranked = (game === 'blitz' ? b.todayBlitz : b.todayClosestYear).map((r) => ({
        ...blank(r), ...extra(r.playerId), rank: r.rank, score: r.score,
        note: game === 'blitz' ? `${r.named ?? 0} of ${CONFIG.daily.songsPerHalf}${r.named && r.timeMs !== null ? ` · avg ${seconds(r.timeMs / r.named)}` : ''}` : `${r.exact ?? 0} exact`,
      }));
    }
  } else if (tab === 'week') {
    ranked = (game === 'overall' ? b.week : game === 'blitz' ? b.weekBlitz : b.weekClosestYear)
      .map((r) => ({ ...blank(r), rank: r.rank, score: r.total, days: Array.from({ length: 7 }, (_, i) => r.days[i] ?? null) }));
  } else {
    ranked = (game === 'overall' ? b.allTime : game === 'blitz' ? b.allTimeBlitz : b.allTimeClosestYear)
      .map((r) => ({ ...blank(r), rank: r.rank, score: r.average, dailies: r.days, best: r.best }));
  }
  const on = new Set(ranked.map((r) => r.playerId));
  return [...ranked, ...byName(members.filter((m) => !on.has(m.playerId))).map(blank)];
}

/** The right-hand side of a league in a list: your place, or the score to chase before you have played. */
export function leaguePlace(l: { today: { rank: number; of: number } | null; top: number | null }, bothDone: boolean): string {
  if (l.today) return bothDone ? `#${l.today.rank} of ${l.today.of}` : `#${l.today.rank} so far`;
  return l.top === null ? 'No scores yet' : `Top today ${points(l.top)}`;
}

/** This week Monday to Sunday: played both, missed, today still open, or to come. From the profile's last 7 days. */
export function streakWeek(recent: ReadonlyArray<{ date: string; blitz: number | null; closestYear: number | null }>, monday: string, today: string): Array<'both' | 'missed' | 'today' | 'later'> {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(monday, i);
    const r = recent.find((x) => x.date === date);
    if (r && r.blitz !== null && r.closestYear !== null) return 'both';
    const gap = daysBetween(date, today);
    return gap === 0 ? 'today' : gap > 0 ? 'missed' : 'later';
  });
}

/** The best that is new today, biggest first; null when none. */
export const newBestLabel = (n: NewBest): string | null =>
  n.day ? 'New best!' : n.blitz ? 'New best Blitz!' : n.closestYear ? 'New best Closest Year!' : null;
