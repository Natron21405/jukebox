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
  /** Blitz titles named and Closest Year exact years (null until that half is done). */
  named: number | null;
  exact: number | null;
}

/** Kept on the player row, recomputed from all their days whenever a half finishes. */
/** "New best!" on results: today beat every earlier day (only once there is an earlier day for that score). */
export interface NewBest { day: boolean; blitz: boolean; closestYear: boolean }
export function newBestOf(s: Pick<PlayerStats, 'best' | 'days' | 'halves'>, today: string): NewBest {
  return {
    day: s.best.day?.date === today && s.days > 1,
    blitz: s.best.blitz?.date === today && s.halves.blitz.days > 1,
    closestYear: s.best.closestYear?.date === today && s.halves.closestYear.days > 1,
  };
}

export interface PlayerStats {
  /** Days with at least one half finished. */
  days: number;
  /** Sum of those days' totals (the All time average is total / days). */
  total: number;
  /** Days in a row up to lastDay, counting only days with BOTH Dailies finished (Nathan, 2026-12-21). */
  streak: number;
  bestStreak: number;
  lastDay: string | null;
  /** Best single days: the day total, the Blitz Daily alone, the Closest Year Daily alone (null until played). */
  best: PlayerBests;
  /** Each Daily on its own: days it was finished and the sum of its scores (its average is total / days). */
  halves: PlayerHalves;
}

export interface HalfTotals { days: number; total: number }
export interface PlayerHalves { blitz: HalfTotals; closestYear: HalfTotals }
export const noHalves = (): PlayerHalves => ({ blitz: { days: 0, total: 0 }, closestYear: { days: 0, total: 0 } });

/** One best score and the day it was set (the first day, if equalled later). */
export interface BestOf { score: number; date: string }
export interface PlayerBests { day: BestOf | null; blitz: BestOf | null; closestYear: BestOf | null }

export const noBests = (): PlayerBests => ({ day: null, blitz: null, closestYear: null });
export const noStats = (): PlayerStats => ({ days: 0, total: 0, streak: 0, bestStreak: 0, lastDay: null, best: noBests(), halves: noHalves() });

function bestsOf(rows: readonly DayRow[]): PlayerBests {
  const out = noBests();
  const keep = (cur: BestOf | null, score: number | null, date: string): BestOf | null =>
    score === null ? cur : !cur || score > cur.score || (score === cur.score && date < cur.date) ? { score, date } : cur;
  for (const r of rows) {
    if (!counted(r)) continue;
    out.day = keep(out.day, r.total, r.day);
    out.blitz = keep(out.blitz, r.blitz, r.day);
    out.closestYear = keep(out.closestYear, r.closestYear, r.day);
  }
  return out;
}

function halvesOf(rows: readonly DayRow[]): PlayerHalves {
  const out = noHalves();
  for (const r of rows) {
    if (r.blitz !== null) { out.blitz.days++; out.blitz.total += r.blitz; }
    if (r.closestYear !== null) { out.closestYear.days++; out.closestYear.total += r.closestYear; }
  }
  return out;
}

/** Averages over the days each was played (0 with none). */
export function averagesOf(s: Pick<PlayerStats, 'days' | 'total' | 'halves'>): { day: number; blitz: number; closestYear: number } {
  const avg = (t: number, d: number) => (d ? Math.round(t / d) : 0);
  return { day: avg(s.total, s.days), blitz: avg(s.halves.blitz.total, s.halves.blitz.days), closestYear: avg(s.halves.closestYear.total, s.halves.closestYear.days) };
}

export const counted = (r: Pick<DayRow, 'blitz' | 'closestYear'>) => r.blitz !== null || r.closestYear !== null;

export function statsOf(rows: readonly DayRow[]): PlayerStats {
  const days = [...new Set(rows.filter(counted).map((r) => r.day))].sort();
  const total = rows.filter(counted).reduce((t, r) => t + r.total, 0);
  const full = [...new Set(rows.filter((r) => r.blitz !== null && r.closestYear !== null).map((r) => r.day))].sort();
  let streak = 0, best = 0;
  for (let i = 0; i < full.length; i++) {
    streak = i > 0 && daysBetween(full[i - 1], full[i]) === 1 ? streak + 1 : 1;
    best = Math.max(best, streak);
  }
  return { days: days.length, total, streak, bestStreak: best, lastDay: full.length ? full[full.length - 1] : null, best: bestsOf(rows), halves: halvesOf(rows) };
}

/** The streak to show today: it still stands if the last day with both Dailies was today or yesterday. */
export const currentStreak = (s: Pick<PlayerStats, 'streak' | 'lastDay'>, today: string) =>
  s.lastDay !== null && daysBetween(s.lastDay, today) <= 1 ? s.streak : 0;

export interface Member { playerId: string; name: string }

export interface TodayRow { playerId: string; name: string; rank: number; total: number; blitz: number | null; closestYear: number | null; streak: number }
export interface WeekRow { playerId: string; name: string; rank: number; total: number; days: Array<number | null>; streak: number }
/** Ranked by average day score; `best` is the player's highest day total. */
export interface AllTimeRow { playerId: string; name: string; rank: number; average: number; best: number; days: number; bestStreak: number }
/** One Daily alone today: Blitz ranked by its score then less time on right answers; Closest Year by its score then fewer years off. */
export interface HalfRow {
  playerId: string; name: string; rank: number; score: number;
  /** Blitz: titles named and total time on them ("5 of 5 · 11.2 s"). Closest Year: exact years and total years off. */
  named: number | null; timeMs: number | null; exact: number | null; yearsOff: number | null;
}

export interface Boards {
  date: string;
  weekStart: string;
  /** Today, overall: both Dailies added up (a Daily not played yet counts 0). */
  today: TodayRow[];
  /** Today, each Daily on its own: only members who finished that one. */
  todayBlitz: HalfRow[];
  todayClosestYear: HalfRow[];
  /** Members who have not finished either half today. */
  notYet: Array<{ playerId: string; name: string; streak: number }>;
  /** This week: overall (day totals), and each Daily on its own (that Daily's scores). */
  week: WeekRow[];
  weekBlitz: WeekRow[];
  weekClosestYear: WeekRow[];
  /**
   * All time, everyone from their first Daily (Nathan, 2026-12-21: no minimum), ranked by average, with best.
   * Overall: a day counts once either Daily is finished, a Daily not played that day counting 0. Blitz and Closest Year:
   * averaged over the days that Daily was played.
   */
  allTime: AllTimeRow[];
  allTimeBlitz: AllTimeRow[];
  allTimeClosestYear: AllTimeRow[];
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

/** uncounted: test days (scores that don't count); they show on Today but not in This week. All time comes from stats. */
export function leagueBoards(a: { members: readonly Member[]; stats: ReadonlyMap<string, PlayerStats>; rows: readonly DayRow[]; today: string; uncounted?: ReadonlySet<string> }): Boards {
  const { members, stats, rows, today } = a;
  const uncounted = a.uncounted ?? new Set<string>();
  const start = weekStart(today);
  const none = noStats();
  const st = (id: string) => stats.get(id) ?? none;
  const byPlayerDay = new Map(rows.filter(counted).map((r) => [`${r.playerId}|${r.day}`, r]));

  const todayRows = members.flatMap((m) => {
    const r = byPlayerDay.get(`${m.playerId}|${today}`);
    return r ? [{ m, r }] : [];
  }).sort((x, y) => compareDays(x.r, y.r) || x.m.name.localeCompare(y.m.name));
  const todayRanked = rank(todayRows, (x, y) => compareDays(x.r, y.r) === 0).map(({ m, r, rank: place }) => ({
    playerId: m.playerId, name: m.name, rank: place, total: r.total, blitz: r.blitz, closestYear: r.closestYear, streak: currentStreak(st(m.playerId), today),
  }));
  const halfBoard = (score: (r: DayRow) => number | null, tie: (r: DayRow) => number | null, blitz: boolean): HalfRow[] => {
    const list = members.flatMap((m) => {
      const r = byPlayerDay.get(`${m.playerId}|${today}`);
      const v = r ? score(r) : null;
      return r && v !== null ? [{ m, r, v, t: inf(tie(r)), blitz }] : [];
    }).sort((x, y) => y.v - x.v || x.t - y.t || x.m.name.localeCompare(y.m.name));
    return rank(list, (x, y) => x.v === y.v && x.t === y.t).map((x) => ({
      playerId: x.m.playerId, name: x.m.name, rank: x.rank, score: x.v,
      named: x.blitz ? x.r.named : null, timeMs: x.blitz ? x.r.blitzMs : null, exact: x.blitz ? null : x.r.exact, yearsOff: x.blitz ? null : x.r.yearsOff,
    }));
  };
  const playedToday = new Set(todayRanked.map((r) => r.playerId));

  const weekDays = Array.from({ length: daysBetween(start, today) + 1 }, (_, i) => addDays(start, i));
  type Pick3 = 'day' | 'blitz' | 'closestYear';
  const scoreOf = (r: DayRow | undefined, k: Pick3) => (!r ? null : k === 'day' ? r.total : k === 'blitz' ? r.blitz : r.closestYear);
  const weekBoard = (k: Pick3) => rank(members.map((m) => {
    const days = weekDays.map((d) => (uncounted.has(d) ? null : scoreOf(byPlayerDay.get(`${m.playerId}|${d}`), k)));
    return { playerId: m.playerId, name: m.name, total: days.reduce<number>((t, v) => t + (v ?? 0), 0), days, streak: currentStreak(st(m.playerId), today) };
  }).filter((r) => r.days.some((d) => d !== null)).sort((x, y) => y.total - x.total || x.name.localeCompare(y.name)), (x, y) => x.total === y.total);

  const allTimeBoard = (k: Pick3) => rank(members.flatMap((m) => {
    const s = st(m.playerId);
    const n = k === 'day' ? s.days : s.halves[k].days;
    if (n < 1) return [];
    return [{ playerId: m.playerId, name: m.name, average: averagesOf(s)[k], best: s.best[k]?.score ?? 0, days: n, bestStreak: s.bestStreak }];
  }).sort((x, y) => y.average - x.average || x.name.localeCompare(y.name)), (x, y) => x.average === y.average);

  return {
    date: today,
    weekStart: start,
    today: todayRanked,
    todayBlitz: halfBoard((r) => r.blitz, (r) => r.blitzMs, true),
    todayClosestYear: halfBoard((r) => r.closestYear, (r) => r.yearsOff, false),
    notYet: members.filter((m) => !playedToday.has(m.playerId)).map((m) => ({ playerId: m.playerId, name: m.name, streak: currentStreak(st(m.playerId), today) })),
    week: weekBoard('day'),
    weekBlitz: weekBoard('blitz'),
    weekClosestYear: weekBoard('closestYear'),
    allTime: allTimeBoard('day'),
    allTimeBlitz: allTimeBoard('blitz'),
    allTimeClosestYear: allTimeBoard('closestYear'),
  };
}
