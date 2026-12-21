import { CONFIG } from '../config';
import { addDays, daysBetween, weekStart } from './dates';

/**
 * League boards and player stats, as pure functions over stored rows (the server loads the rows, these rank them).
 * A day counts once either half is finished; playing only one half counts that one with 0 for the other.
 */

/** One player's stored day (a row of daily_results, summed up). */
export interface DayRow {
  playerId: string;
  day: string;
  blitz: number | null;
  closestYear: number | null;
  total: number;
  yearsOff: number | null;
  blitzMs: number | null;
}

/** Kept on the player row, recomputed from all their days whenever a half finishes. */
export interface PlayerStats {
  /** Days with at least one half finished. */
  days: number;
  /** Sum of those days' totals (the All time average is total / days). */
  total: number;
  /** Days in a row up to lastDay. */
  streak: number;
  bestStreak: number;
  lastDay: string | null;
}

export const counted = (r: Pick<DayRow, 'blitz' | 'closestYear'>) => r.blitz !== null || r.closestYear !== null;

export function statsOf(rows: readonly DayRow[]): PlayerStats {
  const days = [...new Set(rows.filter(counted).map((r) => r.day))].sort();
  const total = rows.filter(counted).reduce((t, r) => t + r.total, 0);
  let streak = 0, best = 0;
  for (let i = 0; i < days.length; i++) {
    streak = i > 0 && daysBetween(days[i - 1], days[i]) === 1 ? streak + 1 : 1;
    best = Math.max(best, streak);
  }
  return { days: days.length, total, streak, bestStreak: best, lastDay: days.length ? days[days.length - 1] : null };
}

/** The streak to show today: it still stands if the last day played was today or yesterday. */
export const currentStreak = (s: Pick<PlayerStats, 'streak' | 'lastDay'>, today: string) =>
  s.lastDay !== null && daysBetween(s.lastDay, today) <= 1 ? s.streak : 0;

export interface Member { playerId: string; name: string }

export interface TodayRow { playerId: string; name: string; rank: number; total: number; blitz: number | null; closestYear: number | null; streak: number }
export interface WeekRow { playerId: string; name: string; rank: number; total: number; days: Array<number | null>; streak: number }
export interface AllTimeRow { playerId: string; name: string; rank: number; average: number; days: number; bestStreak: number }

export interface Boards {
  date: string;
  weekStart: string;
  today: TodayRow[];
  /** Members who have not finished either half today. */
  notYet: Array<{ playerId: string; name: string; streak: number }>;
  week: WeekRow[];
  allTime: AllTimeRow[];
  /** Members with fewer than CONFIG.daily.allTimeMinDays days, not yet on All time. */
  allTimeSoon: Array<{ playerId: string; name: string; days: number }>;
}

/** Ranks from a sorted list: rows that compare equal share a place (1, 2, 2, 4). */
function rank<T>(sorted: readonly T[], same: (a: T, b: T) => boolean): Array<T & { rank: number }> {
  const out: Array<T & { rank: number }> = [];
  sorted.forEach((r, i) => {
    const place = i > 0 && same(sorted[i - 1], r) ? out[i - 1].rank : i + 1;
    out.push({ ...r, rank: place });
  });
  return out;
}

const inf = (v: number | null) => (v === null ? Infinity : v);

/** Today: total, then fewer years off, then less Blitz time; still level = shared place. */
export function compareDays(a: Pick<DayRow, 'total' | 'yearsOff' | 'blitzMs'>, b: Pick<DayRow, 'total' | 'yearsOff' | 'blitzMs'>): number {
  return b.total - a.total || inf(a.yearsOff) - inf(b.yearsOff) || inf(a.blitzMs) - inf(b.blitzMs);
}

export function leagueBoards(a: { members: readonly Member[]; stats: ReadonlyMap<string, PlayerStats>; rows: readonly DayRow[]; today: string }): Boards {
  const { members, stats, rows, today } = a;
  const start = weekStart(today);
  const noStats: PlayerStats = { days: 0, total: 0, streak: 0, bestStreak: 0, lastDay: null };
  const st = (id: string) => stats.get(id) ?? noStats;
  const byPlayerDay = new Map(rows.filter(counted).map((r) => [`${r.playerId}|${r.day}`, r]));

  const todayRows = members.flatMap((m) => {
    const r = byPlayerDay.get(`${m.playerId}|${today}`);
    return r ? [{ m, r }] : [];
  }).sort((x, y) => compareDays(x.r, y.r) || x.m.name.localeCompare(y.m.name));
  const todayRanked = rank(todayRows, (x, y) => compareDays(x.r, y.r) === 0).map(({ m, r, rank: place }) => ({
    playerId: m.playerId, name: m.name, rank: place, total: r.total, blitz: r.blitz, closestYear: r.closestYear, streak: currentStreak(st(m.playerId), today),
  }));
  const playedToday = new Set(todayRanked.map((r) => r.playerId));

  const weekDays = Array.from({ length: daysBetween(start, today) + 1 }, (_, i) => addDays(start, i));
  const week = members.map((m) => {
    const days = weekDays.map((d) => byPlayerDay.get(`${m.playerId}|${d}`)?.total ?? null);
    return { playerId: m.playerId, name: m.name, total: days.reduce<number>((t, v) => t + (v ?? 0), 0), days, streak: currentStreak(st(m.playerId), today) };
  }).filter((r) => r.days.some((d) => d !== null)).sort((x, y) => y.total - x.total || x.name.localeCompare(y.name));

  const min = CONFIG.daily.allTimeMinDays;
  const allTime = members.filter((m) => st(m.playerId).days >= min).map((m) => {
    const s = st(m.playerId);
    return { playerId: m.playerId, name: m.name, average: Math.round(s.total / s.days), days: s.days, bestStreak: s.bestStreak };
  }).sort((x, y) => y.average - x.average || x.name.localeCompare(y.name));

  return {
    date: today,
    weekStart: start,
    today: todayRanked,
    notYet: members.filter((m) => !playedToday.has(m.playerId)).map((m) => ({ playerId: m.playerId, name: m.name, streak: currentStreak(st(m.playerId), today) })),
    week: rank(week, (x, y) => x.total === y.total),
    allTime: rank(allTime, (x, y) => x.average === y.average),
    allTimeSoon: members.filter((m) => { const d = st(m.playerId).days; return d > 0 && d < min; }).map((m) => ({ playerId: m.playerId, name: m.name, days: st(m.playerId).days })),
  };
}
