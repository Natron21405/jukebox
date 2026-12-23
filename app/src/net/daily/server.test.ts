import { describe, expect, it } from 'vitest';
import { CONFIG } from '../../logic/config';
import { memoryKV } from '../storage';
import { fakeTurnSongs } from '../match/testSongs';
import { dailyPlayer, ensureDailyPlayer, fakeDailyServer, type DailyApi } from './client';
import { cleanCode } from './server';

// Made-up songs only ("Paper Lantern N" by "The Fake Band N", year 1960 + N).
const SONGS = fakeTurnSongs(40);
const ids = (from: number) => [0, 1, 2, 3, 4].map((i) => `test-${String(from + i).padStart(3, '0')}`);
const DAYS = [
  { date: '2027-01-04', number: 1, blitz: ids(0), closestYear: ids(5) },
  { date: '2027-01-05', number: 2, blitz: ids(10), closestYear: ids(15) },
];
const NOON_JAN4 = Date.UTC(2027, 0, 4, 18, 0, 0); // 12:00 Central
const DAY = 86_400_000;
const ok = <T extends { ok: boolean }>(r: T) => { if (!r.ok) throw new Error(`failed: ${(r as unknown as { reason: string }).reason}`); return r as Extract<T, { ok: true }>; };

async function playBlitz(api: DailyApi, token: string, advance: (ms: number) => void, right: boolean[]) {
  let last = null as Awaited<ReturnType<DailyApi['answer']>> | null;
  for (let i = 0; i < 5; i++) {
    const s = ok(await api.start(token, 'blitz'));
    advance(3000);
    const n = Number(SONGS.findIndex((x) => x.previewUrl === s.song.clipUrl));
    last = await api.answer(token, s.date, 'blitz', s.song.index, { text: right[i] ? `Paper Lantern ${n}` : 'nope' }, 2500);
    if (!right[i]) last = await api.answer(token, s.date, 'blitz', s.song.index, { text: 'still nope' }, 2900);
  }
  return ok(last!);
}

async function playCy(api: DailyApi, token: string, advance: (ms: number) => void, exact: boolean) {
  let last = null as Awaited<ReturnType<DailyApi['answer']>> | null;
  for (let i = 0; i < 5; i++) {
    const s = ok(await api.start(token, 'closest_year'));
    advance(8000);
    const n = SONGS.findIndex((x) => x.previewUrl === s.song.clipUrl);
    last = await api.answer(token, s.date, 'closest_year', s.song.index, { year: 1960 + n + (exact ? 0 : 2), artist: '' }, 7000);
  }
  return ok(last!);
}

describe('Daily server: playing', () => {
  it('plays both halves separately, scores out of 10,000, and counts one play per half', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const before = ok(await f.api.today(p.token));
    expect(before.today).toMatchObject({ date: '2027-01-04', number: 1 });
    expect(before.today.me?.blitz).toMatchObject({ started: false, done: false });
    // Nothing about the songs reaches the phone before it plays them.
    expect(JSON.stringify(before)).not.toMatch(/Paper Lantern|Fake Band|test-0/);
    const started = ok(await f.api.start(p.token, 'closest_year'));
    expect(Object.keys(started.song).sort()).toEqual(['clipUrl', 'elapsedMs', 'index', 'limitMs', 'partial', 'retriesLeft']);
    expect(JSON.stringify(started)).not.toMatch(/Paper Lantern|Fake Band/);

    // Closest Year first (either order works): exact years, no artists = 750 a song.
    f.advance(8000);
    ok(await f.api.answer(p.token, started.date, 'closest_year', 0, { year: 1965, artist: '' }, 7000));
    for (let i = 1; i < 5; i++) {
      const s = ok(await f.api.start(p.token, 'closest_year'));
      f.advance(8000);
      const a = ok(await f.api.answer(p.token, s.date, 'closest_year', i, { year: 1965 + i, artist: '' }, 7000));
      expect(a.outcome.song?.title).toBe(`Paper Lantern ${5 + i}`);
    }
    let t = ok(await f.api.today(p.token)).today;
    expect(t.me?.closest_year).toMatchObject({ done: true, score: 3750, played: 5 });
    expect(t.me?.summary).toMatchObject({ closestYear: 3750, blitz: null, total: 3750, yearsOff: 0 });
    expect(await f.api.start(p.token, 'closest_year')).toEqual({ ok: false, reason: 'done' });

    const b = await playBlitz(f.api, p.token, f.advance, [true, true, false, true, true]);
    expect(b.half.done).toBe(true);
    t = ok(await f.api.today(p.token)).today;
    // 4 right at 2.5 s each (958 points each with 30 s songs).
    const each = Math.round(1000 - 500 * (2500 / (CONFIG.daily.blitzSeconds * 1000)));
    expect(each).toBe(958);
    expect(t.me?.summary).toMatchObject({ blitz: 4 * each, closestYear: 3750, total: 4 * each + 3750, blitzMs: 4 * 2500 });
    expect(await f.api.start(p.token, 'blitz')).toEqual({ ok: false, reason: 'done' });
  });

  it('times answers on the server: a phone claiming a fast answer late is credited the server time', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const s = ok(await f.api.start(p.token, 'blitz'));
    f.advance(15_000); // looked it up
    const a = ok(await f.api.answer(p.token, s.date, 'blitz', 0, { text: 'Paper Lantern 0' }, 200));
    expect(a.outcome.points).toBe(Math.round(1000 - 500 * ((15_000 - CONFIG.daily.loadGraceMs) / (CONFIG.daily.blitzSeconds * 1000))));
    const s2 = ok(await f.api.start(p.token, 'blitz'));
    f.advance(CONFIG.daily.blitzSeconds * 1000 + CONFIG.daily.loadGraceMs + 1000);
    const late = ok(await f.api.answer(p.token, s2.date, 'blitz', 1, { text: 'Paper Lantern 1' }, 1000));
    expect(late.outcome).toMatchObject({ final: true, points: 0, late: true });
  });

  it('leaving midway: the song that was playing counts as a miss', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    ok(await f.api.start(p.token, 'blitz'));
    f.advance(10 * 60_000);
    const t = ok(await f.api.today(p.token)).today;
    expect(t.me?.blitz).toMatchObject({ played: 1, done: false });
    expect(t.me?.blitz.songs[0].points).toBe(0);
    const next = ok(await f.api.start(p.token, 'blitz'));
    expect(next.song.index).toBe(1);
  });

  it('only today is playable; a song started before midnight can still be answered just after', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: Date.UTC(2027, 0, 5, 5, 59, 50) }); // 11:59:50 pm Jan 4
    const p = ok(await f.api.hello());
    const s = ok(await f.api.start(p.token, 'blitz'));
    expect(s.date).toBe('2027-01-04');
    f.advance(15_000);
    expect(ok(await f.api.answer(p.token, s.date, 'blitz', 0, { text: 'Paper Lantern 0' }, 14_000)).outcome.final).toBe(true);
    expect(ok(await f.api.today(p.token)).today.number).toBe(2);
    f.advance(2 * DAY);
    expect(ok(await f.api.today(p.token)).today.number).toBe(3); // no upload: a backup Daily
    expect(await f.api.answer(p.token, '2027-01-04', 'blitz', 1, { text: 'x' }, 1)).toEqual({ ok: false, reason: 'day-over' });
  });

  it('the next song only starts when the player asks for it, however long they stay on a result', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    for (const half of ['blitz', 'closest_year'] as const) {
      const s = ok(await f.api.start(p.token, half));
      f.advance(2000);
      ok(await f.api.answer(p.token, s.date, half, 0, half === 'blitz' ? { text: 'nope' } : { year: 1990, artist: '' }, 1500));
      if (half === 'blitz') ok(await f.api.answer(p.token, s.date, half, 0, { text: 'still nope' }, 1900));
      f.advance(30 * 60_000); // half an hour on the result screen
      const t = ok(await f.api.today(p.token)).today;
      expect(t.me?.[half].played).toBe(1); // nothing was closed while waiting
      const next = ok(await f.api.start(p.token, half));
      expect(next.song).toMatchObject({ index: 1, elapsedMs: 0 });
    }
  });

  it('a clip retry restarts the clock once per half', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const s = ok(await f.api.start(p.token, 'blitz'));
    f.advance(6000);
    const r = ok(await f.api.retry(p.token, s.date, 'blitz', 0));
    expect(r.song).toMatchObject({ index: 0, elapsedMs: 0, retriesLeft: 0 });
    expect(await f.api.retry(p.token, s.date, 'blitz', 0)).toEqual({ ok: false, reason: 'no-retries' });
  });

  it('refuses unknown tokens and junk', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    expect(await f.api.start('x'.repeat(30), 'blitz')).toEqual({ ok: false, reason: 'no-player' });
    expect(await f.send({ action: 'start', token: 'x'.repeat(30), half: 'timeline' as never })).toEqual({ ok: false, reason: 'bad-request' });
    expect(await f.send({ action: 'nope' } as never)).toEqual({ ok: false, reason: 'bad-request' });
    // A day whose song left the bank is not played rather than half-played.
    f.putDay({ date: '2027-01-04', number: 1, blitz: ['gone', ...ids(1).slice(0, 4)], closestYear: ids(5) });
    const p = ok(await f.api.hello());
    expect(await f.api.start(p.token, 'blitz')).toEqual({ ok: false, reason: 'no-daily' });
  });
});

describe('Daily server: leagues', () => {
  it('create, join by link, names unique per league, board with today, week and streaks', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const nat = ok(await f.api.hello());
    const sam = ok(await f.api.hello());
    const leo = ok(await f.api.hello());
    const { code } = ok(await f.api.createLeague(nat.token, '  Miller   Family ', 'Nat'));
    expect(code).toHaveLength(CONFIG.daily.codeLength);
    expect(ok(await f.api.peekLeague(`miller-family-${code}`))).toMatchObject({ name: 'Miller Family', members: 1 });
    expect(await f.api.joinLeague(sam.token, code, ' nat ')).toEqual({ ok: false, reason: 'taken', suggestion: 'nat2' });
    expect(ok(await f.api.joinLeague(sam.token, code, 'Sam')).kind).toBe('joined');
    expect(ok(await f.api.joinLeague(sam.token, code, 'Sam')).kind).toBe('already');
    expect(await f.api.board(leo.token, code)).toEqual({ ok: false, reason: 'not-member' });

    await playCy(f.api, nat.token, f.advance, true);
    await playCy(f.api, sam.token, f.advance, false);
    const board = ok(await f.api.board(sam.token, code)).board;
    expect(board).toMatchObject({ name: 'Miller Family', starter: false, me: sam.playerId });
    // Score to beat: the best of everyone else in your leagues, per game; nothing where nobody else has played.
    expect(ok(await f.api.today(sam.token)).today.toBeat).toEqual({ blitz: null, closestYear: { name: 'Nat', score: 3750 } });
    expect(ok(await f.api.today(nat.token)).today.toBeat).toEqual({ blitz: null, closestYear: { name: 'Sam', score: 2250 } });
    expect(ok(await f.api.today(leo.token)).today.toBeat).toEqual({ blitz: null, closestYear: null });
    // Before joining, Leo sees today's full board from the link.
    const peek = ok(await f.api.peekLeague(code));
    expect(peek.today.map((r) => [r.name, r.total])).toEqual([['Nat', 3750], ['Sam', 2250]]);
    expect(peek.todayClosestYear).toHaveLength(2);
    expect(peek).toMatchObject({ members: 2, notYet: 0, todayBlitz: [] });
    expect(ok(await f.api.board(nat.token, code)).board.starter).toBe(true); // only the starter gets the settings gear
    expect(board.boards.today.map((r) => [r.name, r.rank, r.closestYear, r.streak])).toEqual([['Nat', 1, 3750, 0], ['Sam', 2, 2250, 0]]); // streak days need both games
    // Next day: Nat plays again, Sam does not.
    f.advance(DAY);
    await playBlitz(f.api, nat.token, f.advance, [true, true, true, true, true]);
    const b2 = ok(await f.api.board(nat.token, code)).board.boards;
    expect(b2.today.map((r) => [r.name, r.streak])).toEqual([['Nat', 0]]);
    expect(b2.notYet.map((r) => r.name)).toEqual(['Sam']);
    expect(b2.week.map((r) => [r.name, r.days.map((d) => d !== null)])).toEqual([['Nat', [true, true]], ['Sam', [true, false]]]);
    expect(b2.todayBlitz.map((r) => r.name)).toEqual(['Nat']);
    expect(b2.todayClosestYear).toEqual([]);
    expect(b2.todayBlitz[0]).toMatchObject({ named: 5, timeMs: 5 * 2500, exact: null });
    expect(board.boards.todayClosestYear[0]).toMatchObject({ name: 'Nat', exact: 5, yearsOff: 0, named: null });
    expect(ok(await f.api.myLeagues(nat.token)).leagues).toEqual([{ code, name: 'Miller Family', members: 2, starter: true, myName: 'Nat', today: { rank: 1, of: 1 }, top: 4790 }]);
  });

  it('the starter can remove a player; a starter cannot leave, only close', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const [a, b, c] = [ok(await f.api.hello()), ok(await f.api.hello()), ok(await f.api.hello())];
    const { code } = ok(await f.api.createLeague(a.token, 'Work', 'Ann'));
    ok(await f.api.joinLeague(b.token, code, 'Ben'));
    f.advance(1000);
    ok(await f.api.joinLeague(c.token, code, 'Cy'));
    expect(await f.api.removeMember(b.token, code, c.playerId)).toEqual({ ok: false, reason: 'not-starter' });
    ok(await f.api.removeMember(a.token, code, c.playerId));
    expect(await f.api.board(c.token, code)).toEqual({ ok: false, reason: 'not-member' });
    expect(await f.api.leaveLeague(a.token, code)).toEqual({ ok: false, reason: 'starter-closes' });
    expect(await f.api.closeLeague(b.token, code)).toEqual({ ok: false, reason: 'not-starter' });
    ok(await f.api.leaveLeague(b.token, code));
    expect(ok(await f.api.myLeagues(a.token)).leagues[0]).toMatchObject({ starter: true, members: 1 });
    ok(await f.api.joinLeague(b.token, code, 'Ben'));
    ok(await f.api.closeLeague(a.token, code));
    expect(await f.api.peekLeague(code)).toEqual({ ok: false, reason: 'no-league' });
    expect(ok(await f.api.myLeagues(b.token)).leagues).toEqual([]);
    // A starter alone in the league: leaving closes it.
    const solo = ok(await f.api.createLeague(a.token, 'Solo', 'Ann')).code;
    ok(await f.api.leaveLeague(a.token, solo));
    expect(await f.api.peekLeague(solo)).toEqual({ ok: false, reason: 'no-league' });
  });

  it('the starter renames the league; a player changes their name in all leagues, or gets a free name to try', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const [a, b] = [ok(await f.api.hello()), ok(await f.api.hello())];
    const one = ok(await f.api.createLeague(a.token, 'One', 'Ann')).code;
    const two = ok(await f.api.createLeague(a.token, 'Two', 'Ann')).code;
    ok(await f.api.joinLeague(b.token, one, 'Ben'));
    ok(await f.api.joinLeague(b.token, two, 'Sam'));
    expect(await f.api.renameLeague(b.token, one, 'Mine')).toEqual({ ok: false, reason: 'not-starter' });
    ok(await f.api.renameLeague(a.token, one, '  Miller   Family '));
    expect(ok(await f.api.peekLeague(one)).name).toBe('Miller Family');
    // Main name changes; leagues where it is taken keep the current name there.
    const c = ok(await f.api.hello());
    ok(await f.api.joinLeague(c.token, two, 'Max'));
    const r = ok(await f.api.renameMe(b.token, 'max'));
    expect(r).toEqual({ ok: true, name: 'max', renamed: [one], taken: [{ code: two, name: 'Two', myName: 'Sam' }] });
    expect(ok(await f.api.profile(b.token)).profile.name).toBe('max');
    expect(ok(await f.api.myLeagues(b.token)).leagues.map((l) => l.myName)).toEqual(['max', 'Sam']);
    ok(await f.api.renameMe(b.token, 'Sam'));
    expect(await f.api.renameMe(b.token, 'x'.repeat(21))).toEqual({ ok: false, reason: 'too-long' });
  });

  it('a player can be in at most 20 leagues', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    for (let i = 0; i < CONFIG.daily.maxLeaguesPerPlayer; i++) ok(await f.api.createLeague(p.token, `L${i}`, 'Me'));
    expect(await f.api.createLeague(p.token, 'One more', 'Me')).toEqual({ ok: false, reason: 'too-many-leagues' });
    const q = ok(await f.api.hello());
    const { code } = ok(await f.api.createLeague(q.token, 'Q', 'Q'));
    expect(await f.api.joinLeague(p.token, code, 'Me')).toEqual({ ok: false, reason: 'too-many-leagues' });
  });

  it('idle leagues are deleted after 60 days', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const { code } = ok(await f.api.createLeague(p.token, 'Old', 'Me'));
    f.advance(61 * DAY);
    ok(await f.api.createLeague(p.token, 'New', 'Me'));
    expect(await f.api.peekLeague(code)).toEqual({ ok: false, reason: 'no-league' });
  });
});

describe('Daily server: profile', () => {
  it('shows days, average, streaks and the best day, best Blitz and best Closest Year with their songs', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const empty = ok(await f.api.profile(p.token)).profile;
    expect(empty).toMatchObject({ days: 0, average: 0, streak: 0, best: { day: null, blitz: null, closestYear: null } });
    // Day 1: Closest Year only, perfect years. Day 2: Blitz only, all right.
    await playCy(f.api, p.token, f.advance, true);
    f.advance(DAY);
    await playBlitz(f.api, p.token, f.advance, [true, true, true, true, true]);
    const pr = ok(await f.api.profile(p.token)).profile;
    expect(pr).toMatchObject({ days: 2, streak: 0, bestStreak: 0 }); // a streak day needs both games
    expect(pr.best.blitz).toMatchObject({ date: '2027-01-05', number: 2, score: 5 * 958 });
    expect(pr.best.blitz?.half.songs.map((s) => s.song.title)).toEqual([10, 11, 12, 13, 14].map((n) => `Paper Lantern ${n}`));
    expect(pr.best.closestYear).toMatchObject({ date: '2027-01-04', number: 1, score: 3750 });
    expect(pr.best.closestYear?.half.songs).toHaveLength(5);
    expect(pr.best.day).toMatchObject({ date: '2027-01-05', score: 5 * 958 });
    expect(pr.best.day?.blitz.songs).toHaveLength(5);
    expect(pr.best.day?.closestYear.started).toBe(false);
    expect(pr.average).toBe(Math.round((3750 + 5 * 958) / 2));
    expect(pr.averages).toEqual({ day: Math.round((3750 + 5 * 958) / 2), blitz: 5 * 958, closestYear: 3750 });
    expect(pr.played).toEqual({ blitz: 1, closestYear: 1 });
    expect(pr.recent.map((r) => r.date)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05']);
    expect(pr.recent.slice(-2)).toEqual([
      { date: '2027-01-04', blitz: null, closestYear: 3750, total: 3750 },
      { date: '2027-01-05', blitz: 5 * 958, closestYear: null, total: 5 * 958 },
    ]);
    expect(pr.recent[0].total).toBeNull();
    // Fun stats: equal times keep the first song; a best decade waits for enough Closest Year Dailies.
    expect(empty.fun).toEqual({ fastest: null, exact: 0, bestDecade: null, decadeIn: 7 });
    expect(pr.fun).toEqual({ fastest: { ms: 2500, date: '2027-01-05', number: 2, title: 'Paper Lantern 10' }, exact: 5, bestDecade: null, decadeIn: 6 });
  });
});

describe('Daily server: yesterday', () => {
  it("gives yesterday's songs, scores and league places, never today's", async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const [a, b] = [ok(await f.api.hello()), ok(await f.api.hello())];
    const { code } = ok(await f.api.createLeague(a.token, 'Fam', 'Ann'));
    ok(await f.api.joinLeague(b.token, code, 'Ben'));
    await playCy(f.api, a.token, f.advance, false);
    await playCy(f.api, b.token, f.advance, true);
    // Today works too (results screen), tomorrow does not.
    expect(ok(await f.api.pastDay(a.token, '2027-01-04')).day.leagues).toEqual([{ code, name: 'Fam', rank: 2, of: 2, leader: { name: 'Ben', total: 3750 } }]);
    expect(await f.api.pastDay(a.token, '2027-01-05')).toEqual({ ok: false, reason: 'bad-date' });
    expect(ok(await f.api.myLeagues(a.token)).leagues[0].today).toEqual({ rank: 2, of: 2 });
    f.advance(DAY);
    expect(ok(await f.api.myLeagues(a.token)).leagues[0].today).toBeNull();
    const y = ok(await f.api.pastDay(a.token)).day;
    expect(y).toMatchObject({ date: '2027-01-04', number: 1, leagues: [{ code, name: 'Fam', rank: 2, of: 2 }] });
    expect(y.me?.summary).toMatchObject({ exact: 0, named: null });
    expect(y.me?.closest_year.songs.map((s) => s.points)).toEqual([450, 450, 450, 450, 450]);
    expect(y.me?.summary.closestYear).toBe(2250);
    // Someone who did not play yesterday gets the day without their play.
    const c = ok(await f.api.hello());
    expect(ok(await f.api.pastDay(c.token)).day).toMatchObject({ number: 1, me: null, leagues: [] });
  });
});

describe('Daily server: phones', () => {
  it('Add another phone: a one-time link gives the same player (and the same counted play)', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    await playBlitz(f.api, p.token, f.advance, [true, true, true, true, true]);
    const link = ok(await f.api.phoneLink(p.token));
    const second = ok(await f.api.claimPhone(link.code));
    expect(second.playerId).toBe(p.playerId);
    expect(second.token).not.toBe(p.token);
    expect(await f.api.claimPhone(link.code)).toEqual({ ok: false, reason: 'no-link' });
    expect(await f.api.start(second.token, 'blitz')).toEqual({ ok: false, reason: 'done' });
    const late = ok(await f.api.phoneLink(p.token));
    f.advance(CONFIG.daily.linkHours * 3_600_000 + 1);
    expect(await f.api.claimPhone(late.code)).toEqual({ ok: false, reason: 'no-link' });
  });

  it('Let Sam back in: only the starter, only for a member', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const [a, b, c] = [ok(await f.api.hello()), ok(await f.api.hello()), ok(await f.api.hello())];
    const { code } = ok(await f.api.createLeague(a.token, 'Fam', 'Ann'));
    ok(await f.api.joinLeague(b.token, code, 'Sam'));
    expect(await f.api.letBack(b.token, code, a.playerId)).toEqual({ ok: false, reason: 'not-starter' });
    expect(await f.api.letBack(a.token, code, c.playerId)).toEqual({ ok: false, reason: 'not-member' });
    const link = ok(await f.api.letBack(a.token, code, b.playerId));
    expect(ok(await f.api.claimPhone(link.code)).playerId).toBe(b.playerId);
  });

  it('the browser keeps one guest player', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const kv = memoryKV();
    const first = ok(await ensureDailyPlayer(f.api, kv));
    const again = ok(await ensureDailyPlayer(f.api, kv));
    expect(again.token).toBe(first.token);
    dailyPlayer(kv).setName(' Sam ');
    expect(dailyPlayer(kv).get()?.lastName).toBe('Sam');
  });

  it('reads codes from links with or without the league name', () => {
    expect(cleanCode('K7QF-39XB')).toBe('K7QF39XB');
    expect(cleanCode('miller-family-K7QF39XB')).toBe('K7QF39XB');
    expect(cleanCode('abc')).toBe('');
  });
});

describe('Daily server: review round (blank year, new best, streaks, names, midnight)', () => {
  it('Closest Year accepts a blank year: 0 for the year, the artist still counts', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    let s = ok(await f.api.start(p.token, 'closest_year'));
    f.advance(5000);
    const withArtist = ok(await f.api.answer(p.token, s.date, 'closest_year', 0, { year: null, artist: 'The Fake Band 5' }, 4000));
    expect(withArtist.outcome).toMatchObject({ final: true, points: CONFIG.daily.cyArtistPoints });
    s = ok(await f.api.start(p.token, 'closest_year'));
    f.advance(5000);
    const nothing = ok(await f.api.answer(p.token, s.date, 'closest_year', 1, { year: null, artist: '' }, 4000));
    expect(nothing.outcome).toMatchObject({ final: true, points: 0 });
  });

  it('flags a new best for Blitz, Closest Year and the day, never on the first day', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const none = { day: false, blitz: false, closestYear: false };
    expect((await playCy(f.api, p.token, f.advance, false)).newBest).toEqual(none); // first day: nothing to beat
    expect((await playBlitz(f.api, p.token, f.advance, [true, false, false, false, false])).newBest).toEqual(none);
    f.advance(DAY);
    // Day 2: a better Closest Year is a new best (and so is the day once it passes day 1's total).
    const cy = await playCy(f.api, p.token, f.advance, true);
    expect(cy.newBest).toEqual({ day: true, blitz: false, closestYear: true });
    const bl = await playBlitz(f.api, p.token, f.advance, [false, false, false, false, false]);
    expect(bl.newBest).toEqual({ day: true, blitz: false, closestYear: true });
    expect(ok(await f.api.today(p.token)).today.me?.newBest).toEqual({ day: true, blitz: false, closestYear: true });
    expect(ok(await f.api.pastDay(p.token, '2027-01-04')).day.me?.newBest).toEqual(none);
  });

  it('a streak day needs both games', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    await playCy(f.api, p.token, f.advance, true);
    expect(ok(await f.api.profile(p.token)).profile.streak).toBe(0);
    await playBlitz(f.api, p.token, f.advance, [true, true, true, true, true]);
    expect(ok(await f.api.profile(p.token)).profile.streak).toBe(1);
    f.advance(DAY);
    await playBlitz(f.api, p.token, f.advance, [true, true, true, true, true]);
    expect(ok(await f.api.profile(p.token)).profile).toMatchObject({ streak: 1, bestStreak: 1 }); // today still open
    await playCy(f.api, p.token, f.advance, true);
    expect(ok(await f.api.profile(p.token)).profile).toMatchObject({ streak: 2, bestStreak: 2 });
  });

  it('a game started before midnight can be finished after it, on the same day; a new one cannot be', async () => {
    const lateJan4 = Date.UTC(2027, 0, 5, 5, 59, 0); // 11:59 pm Central, Jan 4
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: lateJan4 });
    const p = ok(await f.api.hello());
    const first = ok(await f.api.start(p.token, 'blitz'));
    expect(first.date).toBe('2027-01-04');
    f.advance(3000);
    ok(await f.api.answer(p.token, first.date, 'blitz', 0, { giveUp: true }, 2500));
    f.advance(60_000); // now past midnight
    for (let i = 1; i < 5; i++) {
      const s = ok(await f.api.start(p.token, 'blitz', '2027-01-04'));
      expect(s).toMatchObject({ date: '2027-01-04', song: { index: i } });
      f.advance(2000);
      ok(await f.api.answer(p.token, s.date, 'blitz', i, { giveUp: true }, 1500));
    }
    expect(ok(await f.api.pastDay(p.token, '2027-01-04')).day.me?.blitz).toMatchObject({ done: true, played: 5 });
    // Finished, or never started yesterday: no more of yesterday's Daily.
    expect(await f.api.start(p.token, 'blitz', '2027-01-04')).toEqual({ ok: false, reason: 'day-over' });
    expect(await f.api.start(p.token, 'closest_year', '2027-01-04')).toEqual({ ok: false, reason: 'day-over' });
    expect(await f.api.start(p.token, 'blitz', '2027-01-02')).toEqual({ ok: false, reason: 'day-over' });
    // Without a date it is today's Daily.
    expect(ok(await f.api.start(p.token, 'blitz')).date).toBe('2027-01-05');
  });

  it('a first-timer plays with no name and no league, then starts one with today already counted', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const t = ok(await f.api.today(p.token)).today;
    expect(t.toBeat).toEqual({ blitz: null, closestYear: null });
    await playBlitz(f.api, p.token, f.advance, [true, true, true, true, true]);
    await playCy(f.api, p.token, f.advance, true);
    const results = ok(await f.api.pastDay(p.token, '2027-01-04')).day;
    expect(results.me?.summary.total).toBeGreaterThan(0);
    expect(results.leagues).toEqual([]);
    const { code } = ok(await f.api.createLeague(p.token, 'Family', 'Pat'));
    const board = ok(await f.api.board(p.token, code)).board.boards;
    expect(board.today.map((r) => [r.name, r.total])).toEqual([['Pat', results.me?.summary.total]]);
    expect(ok(await f.api.myLeagues(p.token)).leagues[0].today).toEqual({ rank: 1, of: 1 });
  });

  it('one main name: set by the first league, used to join, a league-only name where it is taken', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const [a, b] = [ok(await f.api.hello()), ok(await f.api.hello())];
    expect(ok(await f.api.today(b.token)).today.name).toBeNull();
    expect(await f.api.createLeague(b.token, 'No name yet')).toEqual({ ok: false, reason: 'no-name' });
    const one = ok(await f.api.createLeague(a.token, 'One', 'Sam')).code;
    const two = ok(await f.api.createLeague(a.token, 'Two')).code; // joins as the main name
    ok(await f.api.joinLeague(b.token, one, 'Jo'));
    expect(ok(await f.api.today(b.token)).today.name).toBe('Jo');
    expect(ok(await f.api.joinLeague(b.token, two)).kind).toBe('joined'); // no name needed now
    const c = ok(await f.api.hello());
    ok(await f.api.joinLeague(c.token, one, 'Kim'));
    expect(await f.api.joinLeague(c.token, two, 'Sam')).toEqual({ ok: false, reason: 'taken', suggestion: 'Sam2' });
    const d = ok(await f.api.hello());
    ok(await f.api.createLeague(d.token, 'Three', 'Jo'));
    expect(await f.api.joinLeague(d.token, one)).toEqual({ ok: false, reason: 'taken', suggestion: 'Jo2' });
    ok(await f.api.joinLeague(d.token, one, 'Jo M')); // league-only name; the main name stays
    expect(ok(await f.api.profile(d.token)).profile.name).toBe('Jo');
    expect(ok(await f.api.myLeagues(d.token)).leagues.map((l) => [l.name, l.myName])).toEqual([['Three', 'Jo'], ['One', 'Jo M']]);
    expect(ok(await f.api.peekLeague(one)).starterName).toBe('Sam');
  });

  it('a starter unseen for 14 days hands the league to the longest-standing member seen since', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const [a, b, c] = [ok(await f.api.hello()), ok(await f.api.hello()), ok(await f.api.hello())];
    const code = ok(await f.api.createLeague(a.token, 'Fam', 'Ann')).code;
    ok(await f.api.joinLeague(b.token, code, 'Ben'));
    f.advance(1000);
    ok(await f.api.joinLeague(c.token, code, 'Cy'));
    f.advance(13 * DAY);
    expect(ok(await f.api.board(c.token, code)).board.members.find((m) => m.starter)?.name).toBe('Ann');
    f.advance(2 * DAY); // Ann now unseen 15 days; Ben unseen since joining, Cy seen 2 days ago
    const board = ok(await f.api.board(c.token, code)).board;
    expect(board.starter).toBe(true);
    expect(board.members.find((m) => m.starter)?.name).toBe('Cy');
    expect(ok(await f.api.myLeagues(a.token)).leagues[0].starter).toBe(false); // Ann stays as a member
  });

  it('clip failed: the clock stops until the song is started again, keeping the time used', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const p = ok(await f.api.hello());
    const s = ok(await f.api.start(p.token, 'blitz'));
    f.advance(4000);
    expect(ok(await f.api.clipFailed(p.token, s.date, 'blitz', 0, 1500))).toEqual({ ok: true, retriesLeft: 0 });
    f.advance(10 * 60_000); // paused: no time runs, the song does not time out
    expect(await f.api.answer(p.token, s.date, 'blitz', 0, { text: 'x' }, 100)).toEqual({ ok: false, reason: 'not-started' });
    const again = ok(await f.api.start(p.token, 'blitz'));
    expect(again.song).toMatchObject({ index: 0, elapsedMs: 1500, retriesLeft: 0 });
    expect(await f.api.retry(p.token, s.date, 'blitz', 0)).toEqual({ ok: false, reason: 'no-retries' });
    // Only in the first 15 s, before any try:
    f.advance(20_000);
    const q = ok(await f.api.hello());
    const s2 = ok(await f.api.start(q.token, 'blitz'));
    f.advance(16_000);
    expect(await f.api.clipFailed(q.token, s2.date, 'blitz', 0, 100)).toEqual({ ok: false, reason: 'too-late' });
  });

  it('a phone link can be looked at without using it; today has the streak and main name', async () => {
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: NOON_JAN4 });
    const [a, b] = [ok(await f.api.hello()), ok(await f.api.hello())];
    const code = ok(await f.api.createLeague(a.token, 'Fam', 'Ann')).code;
    ok(await f.api.joinLeague(b.token, code, 'Ben'));
    await playBlitz(f.api, b.token, f.advance, [true, true, true, true, true]);
    await playCy(f.api, b.token, f.advance, true);
    const t = ok(await f.api.today(b.token)).today;
    expect(t.name).toBe('Ben');
    expect(t.me?.streak).toBe(1);
    const own = ok(await f.api.phoneLink(b.token));
    expect(ok(await f.api.peekLink(own.code))).toEqual({ ok: true, name: 'Ben', streak: 1, leagues: ['Fam'], letBackBy: null });
    const back = ok(await f.api.letBack(a.token, code, b.playerId));
    expect(ok(await f.api.peekLink(back.code)).letBackBy).toEqual({ name: 'Ann', league: 'Fam' });
    expect(ok(await f.api.claimPhone(back.code)).playerId).toBe(b.playerId); // still usable after peeking
    expect(await f.api.peekLink(back.code)).toEqual({ ok: false, reason: 'no-link' });
  });

  it('no Daily uploaded for today: a backup of unused songs is saved once, the same for everyone', async () => {
    const lateDay = Date.UTC(2027, 0, 6, 18, 0, 0); // Jan 6: DAYS end on Jan 5
    const f = fakeDailyServer({ songs: SONGS, days: DAYS, now: lateDay });
    const [a, b] = [ok(await f.api.hello()), ok(await f.api.hello())];
    const t = ok(await f.api.today(a.token)).today;
    expect(t).toMatchObject({ date: '2027-01-06', number: 3 });
    expect(JSON.stringify(t)).not.toMatch(/Paper Lantern|Fake Band|test-0/); // still nothing before play
    const sa = ok(await f.api.start(a.token, 'blitz'));
    const sb = ok(await f.api.start(b.token, 'blitz'));
    expect(sb.song.clipUrl).toBe(sa.song.clipUrl);
    const used = new Set(DAYS.flatMap((d) => [...d.blitz, ...d.closestYear]));
    const n = SONGS.findIndex((s) => s.previewUrl === sa.song.clipUrl);
    expect(used.has(SONGS[n].id)).toBe(false);
    // The next day gets new songs, never this day's again.
    f.advance(DAY);
    expect(ok(await f.api.today(a.token)).today.number).toBe(4);
    const next = ok(await f.api.start(a.token, 'blitz'));
    expect(next.song.clipUrl).not.toBe(sa.song.clipUrl);
  });

  it('a test day (#0) shows on today\'s board but never counts', async () => {
    const days = [{ ...DAYS[0], number: 0, counts: false }, { ...DAYS[1], number: 1 }];
    const f = fakeDailyServer({ songs: SONGS, days, now: NOON_JAN4 });
    const [a, b] = [ok(await f.api.hello()), ok(await f.api.hello())];
    const code = ok(await f.api.createLeague(a.token, 'Fam', 'Ann')).code;
    ok(await f.api.joinLeague(b.token, code, 'Ben'));
    expect(ok(await f.api.today(a.token)).today).toMatchObject({ number: 0, counts: false });
    await playBlitz(f.api, a.token, f.advance, [true, true, true, true, true]);
    await playCy(f.api, a.token, f.advance, true);
    const board = ok(await f.api.board(b.token, code)).board.boards;
    expect(board.today.map((r) => r.name)).toEqual(['Ann']); // shows today
    expect(board.week).toEqual([]);
    expect(board.allTime).toEqual([]);
    expect(ok(await f.api.today(b.token)).today.toBeat.blitz?.name).toBe('Ann');
    const pr = ok(await f.api.profile(a.token)).profile;
    expect(pr).toMatchObject({ days: 0, streak: 0, best: { day: null, blitz: null, closestYear: null } });
    expect(pr.recent.every((r) => r.total === null)).toBe(true);
    expect(ok(await f.api.today(a.token)).today.me?.newBest).toEqual({ day: false, blitz: false, closestYear: false });
    expect(ok(await f.api.pastDay(a.token, '2027-01-04')).day.number).toBe(0);
    // The next day is #1 and counts as the first.
    f.advance(DAY);
    expect(ok(await f.api.today(a.token)).today).toMatchObject({ number: 1, counts: true });
    await playBlitz(f.api, a.token, f.advance, [true, true, true, true, true]);
    await playCy(f.api, a.token, f.advance, true);
    expect(ok(await f.api.profile(a.token)).profile).toMatchObject({ days: 1, streak: 1 });
    expect(ok(await f.api.board(b.token, code)).board.boards.week.map((r) => r.days.filter((x) => x !== null).length)).toEqual([1]);
  });
});
