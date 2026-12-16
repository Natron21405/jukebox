import { describe, expect, it } from 'vitest';
import {
  CONFIG, applyBlitzOverride, blitzBoard, blitzClock, blitzLive, blitzOutcome, blitzPoints, blitzRoundDone, blitzGameStats, buildBlitzRows, finalStandings, formatSeconds,
  guessBoxStatus, makeBlitzLive, type BlitzGuess,
} from '.';

const g = (id: string, playerId: string, tryNo: number, elapsedMs: number, text: string, verdict: BlitzGuess['verdict'] = null): BlitzGuess =>
  ({ id, playerId, tryNo, elapsedMs, text, verdict });
const right = (t: string) => t.toLowerCase() === 'made up tune';

describe('Blitz live timing', () => {
  it('builds and reads the live JSON', () => {
    const live = makeBlitzLive(10_000, 20);
    expect(live).toEqual({ startAt: 10_000, endsAt: 30_000, stage: 0 });
    expect(blitzLive(JSON.parse(JSON.stringify(live)))).toEqual(live);
    expect(blitzLive(null)).toBeNull();
    expect(blitzLive({ startAt: 'x', endsAt: 3 })).toBeNull();
  });
  it('says where the song is', () => {
    const live = makeBlitzLive(10_000, 20);
    expect(blitzClock(null, 0)).toEqual({ phase: 'ready', msToStart: CONFIG.blitz.countdownMs });
    expect(blitzClock(live, 8_000)).toEqual({ phase: 'ready', msToStart: 2_000 });
    expect(blitzClock(live, 12_500)).toEqual({ phase: 'playing', elapsedMs: 2_500, msLeft: 17_500 });
    expect(blitzClock(live, 30_000)).toEqual({ phase: 'over' });
  });
  it('formats answer times', () => {
    expect(formatSeconds(2_449)).toBe('2.4s');
    expect(formatSeconds(-5)).toBe('0.0s');
  });
});

describe('Blitz round end', () => {
  it('waits for everyone expected to get it or use both tries', () => {
    const ids = ['a', 'b'];
    expect(blitzRoundDone(ids, [])).toBe(false);
    expect(blitzRoundDone([], [])).toBe(false);
    expect(blitzRoundDone(ids, [{ playerId: 'a', verdict: 'right' }])).toBe(false);
    expect(blitzRoundDone(ids, [{ playerId: 'a', verdict: 'right' }, { playerId: 'b', verdict: 'wrong' }])).toBe(false);
    expect(blitzRoundDone(ids, [{ playerId: 'a', verdict: 'right' }, { playerId: 'b', verdict: 'wrong' }, { playerId: 'b', verdict: null }])).toBe(false); // second try not checked yet
    expect(blitzRoundDone(ids, [{ playerId: 'a', verdict: 'right' }, { playerId: 'b', verdict: 'wrong' }, { playerId: 'b', verdict: 'wrong' }])).toBe(true);
    expect(blitzRoundDone(ids, [{ playerId: 'a', verdict: 'right' }, { playerId: 'b', verdict: 'wrong' }, { playerId: 'b', verdict: 'right' }])).toBe(true);
  });
});

describe('Blitz reveal rows', () => {
  const guesses = [
    g('1', 'a', 1, 4_000, 'Made Up Tune', 'right'),
    g('2', 'b', 1, 1_000, 'Wrong Thing', 'wrong'),
    g('3', 'b', 2, 6_000, 'made up tune', 'right'),
    g('4', 'c', 1, 2_000, 'Made Up Tun', 'wrong'), // the checker says no; the host may count it
  ];
  const rows = buildBlitzRows(['a', 'b', 'c', 'd'], guesses, right, 20);

  it('scores the first right answer by its time and orders who got it', () => {
    const by = Object.fromEntries(rows.map((r) => [r.playerId, r]));
    expect(by.a).toMatchObject({ rightMs: 4_000, points: blitzPoints(4_000, 20), order: 1 });
    expect(by.b).toMatchObject({ rightMs: 6_000, points: blitzPoints(6_000, 20), order: 2 });
    expect(by.b.guesses.map((x) => x.checker)).toEqual([false, true]);
    expect(by.c).toMatchObject({ rightMs: null, points: 0, order: null });
    expect(by.d).toMatchObject({ guesses: [], points: 0, order: null });
    expect(blitzPoints(0, 20)).toBe(CONFIG.blitz.maxPoints);
    expect(blitzPoints(20_000, 20)).toBe(CONFIG.blitz.minPoints);
  });

  it('Count it and Reject re-score the player and re-order the song', () => {
    const counted = applyBlitzOverride(rows, 20, '4', true)!;
    expect(counted.playerId).toBe('c');
    expect(counted.pointsDelta).toBe(blitzPoints(2_000, 20));
    expect(counted.msDelta).toBe(2_000);
    const c = counted.rows.find((r) => r.playerId === 'c')!;
    expect(c).toMatchObject({ order: 1, rightMs: 2_000 });
    expect(counted.rows.find((r) => r.playerId === 'a')!.order).toBe(2);
    // Counting b's earlier wrong try moves b's time to it.
    const earlier = applyBlitzOverride(rows, 20, '2', true)!;
    expect(earlier.rows.find((r) => r.playerId === 'b')).toMatchObject({ rightMs: 1_000, points: blitzPoints(1_000, 20) });
    expect(earlier.msDelta).toBe(-5_000);
    // Reject a right one: no points.
    const rejected = applyBlitzOverride(rows, 20, '1', false)!;
    expect(rejected.rows.find((r) => r.playerId === 'a')).toMatchObject({ points: 0, rightMs: null, order: null });
    expect(rejected.pointsDelta).toBe(-blitzPoints(4_000, 20));
    expect(rejected.msDelta).toBe(-4_000);
    // Undo hands it back to the checker.
    const undone = applyBlitzOverride(rejected.rows, 20, '1', null)!;
    expect(undone.rows.find((r) => r.playerId === 'a')!.points).toBe(blitzPoints(4_000, 20));
    expect(applyBlitzOverride(rows, 20, 'nope', true)).toBeNull();
  });

  it('keeps overrides when rows are rebuilt', () => {
    const again = buildBlitzRows(['c'], guesses, right, 20, new Map([['4', true]]));
    expect(again.find((r) => r.playerId === 'c')!.points).toBe(blitzPoints(2_000, 20));
  });
});

describe('Blitz standings and the end of the game', () => {
  const p = (id: string, score: number, timeMs: number) => ({ id, name: id.toUpperCase(), score, timeMs });
  it('ranks by points only: equal points share a place, whatever the time', () => {
    const board = blitzBoard([p('a', 1800, 9_000), p('b', 1800, 7_000), p('c', 2000, 20_000), p('d', 0, 0)]);
    expect(board.map((r) => [r.id, r.rank])).toEqual([['c', 1], ['a', 2], ['b', 2], ['d', 4]]);
    expect(blitzBoard([p('a', 5, 10), p('b', 5, 10)]).map((r) => r.rank)).toEqual([1, 1]);
  });
  it('carries on until the last song, then names the winner (time never breaks a tie)', () => {
    expect(blitzOutcome(4, 5, [p('a', 10, 1)])).toEqual({ status: 'continue' });
    expect(blitzOutcome(5, 5, [p('a', 900, 5_000), p('b', 800, 1_000)])).toEqual({ status: 'winner', winnerId: 'a', decidedBy: 'score' });
    expect(blitzOutcome(5, 5, [p('a', 900, 5_000), p('b', 900, 4_000)])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
  });
});

describe('Blitz sudden death (a full tie for 1st)', () => {
  const p = (id: string, score: number, timeMs: number) => ({ id, name: id.toUpperCase(), score, timeMs });
  it('level on points for 1st after the last song: sudden death among them, never alphabetical', () => {
    expect(blitzOutcome(5, 5, [p('b', 0, 0), p('a', 0, 0)])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
    expect(blitzOutcome(5, 5, [p('a', 1800, 6_000), p('b', 1800, 6_000), p('c', 1800, 6_000), p('d', 900, 1_000)]))
      .toEqual({ status: 'suddenDeath', contenders: ['a', 'b', 'c'] });
    // Level on points with different times: still sudden death (time is not a tiebreak).
    expect(blitzOutcome(5, 5, [p('a', 1800, 6_000), p('b', 1800, 6_001)])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
    // Not the last song yet: carry on even when everyone is level.
    expect(blitzOutcome(4, 5, [p('a', 0, 0), p('b', 0, 0)])).toEqual({ status: 'continue' });
  });
  it('only a tie for 1st plays sudden death: lower full ties share a place', () => {
    const players = [p('a', 2000, 5_000), p('b', 900, 3_000), p('c', 900, 3_000), p('d', 0, 0), p('e', 0, 0)];
    expect(blitzOutcome(5, 5, players)).toEqual({ status: 'winner', winnerId: 'a', decidedBy: 'score' });
    expect(blitzBoard(players).map((r) => [r.id, r.rank])).toEqual([['a', 1], ['b', 2], ['c', 2], ['d', 4], ['e', 4]]);
  });
  it('the final places put the sudden-death winner alone in 1st, the others by their sudden-death time', () => {
    const players = [p('a', 0, 0), p('b', 0, 0), p('c', 0, 0)].map((x) => ({ id: x.id, name: x.name, total: x.score, hits: x.timeMs }));
    const order = finalStandings('blitz', players, 'c', [{ playerId: 'a', distance: null }, { playerId: 'b', distance: 4_000 }, { playerId: 'c', distance: 2_000 }]);
    expect(order.map((r) => [r.id, r.rank])).toEqual([['c', 1], ['b', 2], ['a', 3]]);
  });
  it('game stats leave out sudden-death songs', () => {
    const row = { playerId: 'a', guesses: [], rightMs: 1_000, points: 0, order: 1 };
    const st = blitzGameStats([{ mode: 'blitz', kind: 'normal', rows: [row] }, { mode: 'blitz', kind: 'sudden_death', rows: [{ ...row, rightMs: 500, distance: 500 }] }]);
    expect(st.songs).toBe(1);
    expect(st.players.get('a')).toEqual({ named: 1, fastestMs: 1_000, avgMs: 1_000 });
  });
});

describe('the phone answer box', () => {
  const t0 = Date.UTC(2026, 0, 1);
  const iso = (ms: number) => new Date(t0 + ms).toISOString();
  const mine = (tryNo: number, verdict: 'right' | 'wrong' | null, at: number, points = 0) => ({ tryNo, verdict, points, elapsed_ms: at, created_at: iso(at) });
  it('walks through ready, checking, locked out, last try and out', () => {
    expect(guessBoxStatus([], t0)).toEqual({ kind: 'ready', triesLeft: 2 });
    expect(guessBoxStatus([mine(1, null, 1_000)], t0 + 1_100)).toEqual({ kind: 'checking' });
    expect(guessBoxStatus([mine(1, 'wrong', 1_000)], t0 + 1_500)).toEqual({ kind: 'locked', until: t0 + 4_000, triesLeft: 1 });
    // Seen later than it was sent: the wait runs from when the phone saw it.
    expect(guessBoxStatus([mine(1, 'wrong', 1_000)], t0 + 3_900, t0 + 1_400)).toMatchObject({ kind: 'locked', until: t0 + 4_400 });
    expect(guessBoxStatus([mine(1, 'wrong', 1_000)], t0 + 4_400)).toEqual({ kind: 'ready', triesLeft: 1 });
    expect(guessBoxStatus([mine(1, 'wrong', 1_000), mine(2, 'wrong', 6_000)], t0 + 6_100)).toEqual({ kind: 'out' });
    expect(guessBoxStatus([mine(1, 'wrong', 1_000), mine(2, 'right', 6_000, 820)], t0 + 6_100)).toEqual({ kind: 'right', points: 820, elapsedMs: 6_000 });
  });
  it('a verdict found after a refresh keeps the wait it had; a fresh one gets the full wait', async () => {
    const { wrongSeenAt } = await import('.');
    const slack = CONFIG.blitz.verdictSeenWithinMs;
    expect(wrongSeenAt(iso(1_000), t0 + 1_300)).toBe(t0 + 1_300); // seen at once: from now
    expect(wrongSeenAt(iso(1_000), t0 + 2_600)).toBe(t0 + 1_000 + slack); // a refresh 1.6 s later: not from scratch
    expect(guessBoxStatus([mine(1, 'wrong', 1_000)], t0 + 2_600, wrongSeenAt(iso(1_000), t0 + 2_600)))
      .toMatchObject({ kind: 'locked', until: t0 + 1_000 + slack + CONFIG.blitz.lockoutMs });
    expect(wrongSeenAt('not a time', t0 + 5)).toBe(t0 + 5);
  });
});

describe('Blitz game stats', () => {
  it('counts songs named, the fastest and the average answer from the reveals', async () => {
    const { blitzGameStats } = await import('.');
    const rows = (a: number | null, b: number | null) => [
      { playerId: 'a', guesses: [], rightMs: a, points: 0, order: null }, { playerId: 'b', guesses: [], rightMs: b, points: 0, order: null }];
    const st = blitzGameStats([{ mode: 'blitz', rows: rows(3_000, null) }, { mode: 'blitz', rows: rows(1_500, 9_000) }, { rows: [] }, null]);
    expect(st.songs).toBe(2);
    expect(st.players.get('a')).toEqual({ named: 2, fastestMs: 1_500, avgMs: 2_250 });
    expect(st.players.get('b')).toEqual({ named: 1, fastestMs: 9_000, avgMs: 9_000 });
  });
  it('the average leaves out misses, and is empty for a player who named nothing', async () => {
    const { blitzGameStats } = await import('.');
    const row = (rightMs: number | null) => ({ mode: 'blitz', rows: [{ playerId: 'a', guesses: [], rightMs, points: 0, order: null }] });
    const st = blitzGameStats([row(2_000), row(null), row(4_001), row(null)]);
    expect(st.players.get('a')).toEqual({ named: 2, fastestMs: 2_000, avgMs: 3_001 });
    expect(blitzGameStats([row(null)]).players.get('a')).toEqual({ named: 0, fastestMs: null, avgMs: null });
  });
});
