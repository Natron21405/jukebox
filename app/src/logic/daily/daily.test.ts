import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import type { MatchSong } from '../match/types';
import { addDays, dailyDate, weekStart } from './dates';
import { answerHalf, creditedMs, halfScore, newHalf, retrySong, startHalf, summarize, tickHalf } from './play';
import { compareDays, currentStreak, leagueBoards, statsOf, type DayRow } from './boards';

// Made-up songs only.
const song = (i: number): MatchSong => ({
  id: `test-${i}`, title: `Paper Lantern ${i}`, artists: [`The Fake Band ${i}`], featuredArtists: [], year: 1970 + i, previewUrl: `https://example.invalid/${i}.m4a`,
});
const SONGS = [0, 1, 2, 3, 4].map(song);
const T0 = Date.UTC(2027, 0, 4, 18, 0, 0);

describe('Daily dates (US Central)', () => {
  it('turns over at midnight Central, in winter and summer time', () => {
    expect(dailyDate(Date.UTC(2027, 0, 5, 5, 59))).toBe('2027-01-04'); // 11:59 pm CST
    expect(dailyDate(Date.UTC(2027, 0, 5, 6, 0))).toBe('2027-01-05');
    expect(dailyDate(Date.UTC(2027, 6, 2, 4, 59))).toBe('2027-07-01'); // 11:59 pm CDT
    expect(dailyDate(Date.UTC(2027, 6, 2, 5, 0))).toBe('2027-07-02');
  });
  it('weeks start on Monday', () => {
    expect(weekStart('2027-01-04')).toBe('2027-01-04'); // a Monday
    expect(weekStart('2027-01-10')).toBe('2027-01-04'); // Sunday
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  });
});

describe('Daily server timing', () => {
  it('credits the phone time, but never less than the server time minus the grace', () => {
    const g = CONFIG.daily.loadGraceMs;
    expect(creditedMs(2000, 2500, 20000)).toBe(2000);
    expect(creditedMs(100, 12000, 20000)).toBe(12000 - g); // looked it up, claims 0.1 s
    expect(creditedMs(9000, 4000, 20000)).toBe(4000); // never more than the server's own time
    expect(creditedMs(null, 7000, 20000)).toBe(7000);
    expect(creditedMs(25000, 30000, 20000)).toBe(20000);
  });

  it('a Blitz answer after the time plus the grace scores 0 and closes the song', () => {
    const h = newHalf('blitz');
    startHalf(h, 'blitz', SONGS, T0);
    const late = T0 + CONFIG.daily.blitzSeconds * 1000 + CONFIG.daily.loadGraceMs + 1;
    const r = answerHalf(h, 'blitz', SONGS, 0, { text: 'Paper Lantern 0' }, 500, late);
    expect(r.ok && r.outcome).toMatchObject({ final: true, points: 0, late: true });
    expect(h.next).toBe(1);
  });

  it('a right Blitz title scores by the credited time; two wrong tries close the song', () => {
    const h = newHalf('blitz');
    startHalf(h, 'blitz', SONGS, T0);
    const right = answerHalf(h, 'blitz', SONGS, 0, { text: 'paper lantern 0' }, 100, T0 + 10_000);
    // Credited at 5 s (10 s on the server minus the 5 s grace), not the 0.1 s the phone claimed.
    expect(right.ok && right.outcome.points).toBe(Math.round(1000 - 500 * (5000 / (CONFIG.daily.blitzSeconds * 1000))));
    startHalf(h, 'blitz', SONGS, T0 + 11_000);
    const w1 = answerHalf(h, 'blitz', SONGS, 1, { text: 'Something Else' }, 2000, T0 + 13_000);
    expect(w1.ok && w1.outcome.final).toBe(false);
    const w2 = answerHalf(h, 'blitz', SONGS, 1, { text: 'Still Wrong' }, 6000, T0 + 17_000);
    expect(w2.ok && w2.outcome).toMatchObject({ final: true, points: 0 });
    expect(w2.ok && w2.outcome.song?.title).toBe('Paper Lantern 1');
  });

  it('a song left while playing closes as a miss once its time is up, and resumes with its clock before that', () => {
    const h = newHalf('closest_year');
    startHalf(h, 'closest_year', SONGS, T0);
    const again = startHalf(h, 'closest_year', SONGS, T0 + 15_000);
    expect(again.ok && again.song).toMatchObject({ index: 0, elapsedMs: 15_000 });
    expect(tickHalf(h, 'closest_year', SONGS, T0 + 46_000)).toBe(true);
    expect(h.songs[0]).toMatchObject({ final: true, points: 0 });
    const next = startHalf(h, 'closest_year', SONGS, T0 + 46_000);
    expect(next.ok && next.song.index).toBe(1);
  });

  it('a clip that will not load can be restarted once per half, early and before any try', () => {
    const h = newHalf('blitz');
    startHalf(h, 'blitz', SONGS, T0);
    expect(retrySong(h, 0, T0 + CONFIG.daily.retryWithinMs + 1)).toEqual({ ok: false, reason: 'too-late' });
    expect(retrySong(h, 0, T0 + 4000)).toEqual({ ok: true });
    expect(h.songs[0]!.startedAt).toBe(T0 + 4000);
    expect(retrySong(h, 0, T0 + 5000)).toEqual({ ok: false, reason: 'no-retries' });
  });
});

describe('Daily scores', () => {
  it('Closest Year is scaled so 5 perfect songs make 5,000; the day adds both halves', () => {
    const c = newHalf('closest_year');
    for (let i = 0; i < 5; i++) {
      startHalf(c, 'closest_year', SONGS, T0 + i * 1000);
      answerHalf(c, 'closest_year', SONGS, i, { year: 1970 + i, artist: `The Fake Band ${i}` }, 900, T0 + i * 1000 + 900);
    }
    expect(halfScore('closest_year', c)).toBe(5000);
    const sum = summarize({ blitz: null, closest_year: c });
    expect(sum).toMatchObject({ blitz: null, closestYear: 5000, total: 5000, yearsOff: 0, blitzMs: null });
  });

  it('Closest Year points: 750 / 600 / 450 / 350 / 250 / 150 / 100 / 50 by years off, 0 from 8 off, +250 for the artist', () => {
    const one = (guess: number, artist: string) => {
      const c = newHalf('closest_year');
      startHalf(c, 'closest_year', SONGS, T0);
      const r = answerHalf(c, 'closest_year', SONGS, 0, { year: guess, artist }, 900, T0 + 900);
      return r.ok ? r.outcome.points : -1;
    };
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 12].map((off) => one(1970 + off, ''))).toEqual([750, 600, 450, 350, 250, 150, 100, 50, 0, 0]);
    expect(one(1969, 'The Fake Band 0')).toBe(850); // 1 year early + artist
    expect(one(1990, 'The Fake Band 0')).toBe(250); // 20 years off, artist only
  });

  it('flags a run with many near-instant Blitz titles', () => {
    const b = newHalf('blitz');
    for (let i = 0; i < 5; i++) {
      startHalf(b, 'blitz', SONGS, T0 + i * 10_000);
      answerHalf(b, 'blitz', SONGS, i, { text: `Paper Lantern ${i}` }, 300, T0 + i * 10_000 + 400);
    }
    expect(summarize({ blitz: b, closest_year: null }).flagged).toBe(true);
  });
});

describe('League boards', () => {
  const row = (playerId: string, day: string, blitz: number | null, closestYear: number | null, yearsOff: number | null = 10, blitzMs: number | null = 9000): DayRow =>
    ({ playerId, day, blitz, closestYear, total: (blitz ?? 0) + (closestYear ?? 0), yearsOff, blitzMs, named: blitz === null ? null : 4, exact: closestYear === null ? null : 2 });

  it('streaks count days in a row and still stand the day after', () => {
    const s = statsOf([row('a', '2027-01-01', 100, null), row('a', '2027-01-02', null, 50), row('a', '2027-01-04', 1, 1), row('a', '2027-01-05', 1, 1)]);
    expect(s).toMatchObject({ days: 4, total: 154, streak: 2, bestStreak: 2, lastDay: '2027-01-05' });
    expect(s.best).toEqual({ day: { score: 100, date: '2027-01-01' }, blitz: { score: 100, date: '2027-01-01' }, closestYear: { score: 50, date: '2027-01-02' } });
    expect(currentStreak(s, '2027-01-06')).toBe(2);
    expect(currentStreak(s, '2027-01-07')).toBe(0);
  });

  it('ties go to fewer years off, then less Blitz time, then share the place', () => {
    expect(compareDays(row('a', 'd', 4000, 3000, 5), row('b', 'd', 4000, 3000, 9))).toBeLessThan(0);
    expect(compareDays(row('a', 'd', 4000, 3000, 5, 9000), row('b', 'd', 4000, 3000, 5, 8000))).toBeGreaterThan(0);
    const members = ['a', 'b', 'c', 'd'].map((id) => ({ playerId: id, name: id.toUpperCase() }));
    const today = '2027-01-06';
    const rows = [row('a', today, 4000, 3000), row('b', today, 4000, 3000), row('c', today, 4500, 3000), row('a', '2027-01-05', 2000, null)];
    const stats = new Map(['a', 'b', 'c', 'd'].map((id) => [id, statsOf(rows.filter((r) => r.playerId === id))]));
    const b = leagueBoards({ members, stats, rows, today });
    expect(b.today.map((r) => [r.name, r.rank])).toEqual([['C', 1], ['A', 2], ['B', 2]]);
    expect(b.notYet.map((r) => r.name)).toEqual(['D']);
    // Each Daily on its own: Blitz by score (A and B level, same time: shared), Closest Year all level.
    expect(b.todayBlitz.map((r) => [r.name, r.rank, r.score])).toEqual([['C', 1, 4500], ['A', 2, 4000], ['B', 2, 4000]]);
    expect(b.todayClosestYear.map((r) => r.rank)).toEqual([1, 1, 1]);
    expect(b.week[0]).toMatchObject({ name: 'A', total: 9000, days: [null, 2000, 7000] });
    // All time shows everyone from their first Daily; D has not played, so is not on it.
    expect(b.allTime.map((r) => [r.name, r.rank, r.average, r.best, r.days])).toEqual([['C', 1, 7500, 7500, 1], ['B', 2, 7000, 7000, 1], ['A', 3, 4500, 7000, 2]]);
  });

  it('All time is the average day score', () => {
    const days = ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'];
    const rows = days.map((d, i) => row('a', d, 1000 * i, 0));
    const b = leagueBoards({ members: [{ playerId: 'a', name: 'A' }], stats: new Map([['a', statsOf(rows)]]), rows: [], today: '2027-01-05' });
    expect(b.allTime).toEqual([{ playerId: 'a', name: 'A', rank: 1, average: 2000, best: 4000, days: 5, bestStreak: 5 }]);
    expect(b.allTimeBlitz).toEqual([{ playerId: 'a', name: 'A', rank: 1, average: 2000, best: 4000, days: 5, bestStreak: 5 }]);
    expect(b.allTimeClosestYear.map((r) => [r.average, r.best])).toEqual([[0, 0]]);
  });

  it('each Daily has its own week and All time boards, averaged over the days it was played', () => {
    const days = ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'];
    // A plays Blitz every day (3000) and Closest Year on 4 days (2000); B plays Closest Year every day (4000) only.
    const rows = [
      ...days.map((d) => row('a', d, 3000, d === '2027-01-08' ? null : 2000)),
      ...days.map((d) => row('b', d, null, 4000)),
    ];
    const stats = new Map(['a', 'b'].map((id) => [id, statsOf(rows.filter((r) => r.playerId === id))]));
    const members = [{ playerId: 'a', name: 'A' }, { playerId: 'b', name: 'B' }];
    const b = leagueBoards({ members, stats, rows, today: '2027-01-08' });
    expect(b.week.map((r) => [r.name, r.total])).toEqual([['A', 23000], ['B', 20000]]);
    expect(b.weekBlitz.map((r) => [r.name, r.total, r.days])).toEqual([['A', 15000, [3000, 3000, 3000, 3000, 3000]]]);
    expect(b.weekClosestYear.map((r) => [r.name, r.total, r.days[4]])).toEqual([['B', 20000, 4000], ['A', 8000, null]]);
    expect(b.allTime.map((r) => [r.name, r.average, r.best])).toEqual([['A', 4600, 5000], ['B', 4000, 4000]]);
    expect(b.allTimeBlitz.map((r) => r.name)).toEqual(['A']);
    // Closest Year: A's average is over the 4 days A played it.
    expect(b.allTimeClosestYear.map((r) => [r.name, r.average, r.days])).toEqual([['B', 4000, 5], ['A', 2000, 4]]);
    expect(stats.get('a')!.halves).toEqual({ blitz: { days: 5, total: 15000 }, closestYear: { days: 4, total: 8000 } });
  });
});
