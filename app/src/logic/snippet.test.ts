import { describe, expect, it } from 'vitest';
import {
  CONFIG, applySnippetOverride, buildSnippetRows, finalStandings, makeSnippetLive, resolveSnippetSudden, snippetAllGot, snippetBoard,
  snippetBoxStatus, snippetClock, snippetGameStats, snippetLive, snippetOutcome, snippetStageDone, snippetStep, tiebreakRows, withDistance,
  type SnippetGuess,
} from '.';

// Made-up answers only.
const right = (t: string) => t === 'Velvet Spoon';

describe('Snippet timing', () => {
  it('each clip starts at startAt, plays its length, then the answer window', () => {
    const live = makeSnippetLive(1, 10_000);
    expect(live).toEqual({ stage: 1, startAt: 10_000, clipEndsAt: 13_000, endsAt: 13_000 + CONFIG.snippet.windowSeconds * 1000 });
    expect(snippetLive(live)).toEqual(live);
    expect(snippetLive({ startAt: 1, endsAt: 2, stage: 0 })).toBeNull(); // Blitz timing is not Snippet timing
    expect(snippetClock(live, 9_000)).toEqual({ phase: 'ready', stage: 1, msToStart: 1_000 });
    expect(snippetClock(live, 11_000)).toMatchObject({ phase: 'clip', elapsedMs: 1_000, msLeft: 2_000 });
    expect(snippetClock(live, 14_000)).toMatchObject({ phase: 'window', msLeft: 5_000 });
    expect(snippetClock(live, 30_000)).toEqual({ phase: 'over', stage: 1 });
    expect(snippetClock(null, 0).phase).toBe('ready');
  });

  it('the 1-second clip gets 2 extra seconds to answer; the longer clips do not', () => {
    const first = makeSnippetLive(0, 10_000);
    expect(first.clipEndsAt).toBe(11_000);
    expect(first.endsAt).toBe(11_000 + (CONFIG.snippet.windowSeconds + 2) * 1000);
    expect(snippetClock(first, 11_000)).toMatchObject({ phase: 'window', stage: 0, msLeft: (CONFIG.snippet.windowSeconds + 2) * 1000 });
    for (let stage = 1; stage < CONFIG.snippet.clipSeconds.length; stage++) {
      const l = makeSnippetLive(stage, 0);
      expect(l.endsAt - l.clipEndsAt).toBe(CONFIG.snippet.windowSeconds * 1000);
    }
  });

  it('closes a window early once everyone still in answered or passed; ends the song once everyone has it', () => {
    const live = makeSnippetLive(0, 0);
    const g = (playerId: string, stage: number, verdict: 'right' | 'wrong' | 'pass' | null) => ({ playerId, stage, verdict });
    expect(snippetStep(live, 500, ['a', 'b'], [])).toBe('wait');
    expect(snippetStep(live, 500, ['a', 'b'], [g('a', 0, 'wrong')])).toBe('wait');
    expect(snippetStep(live, 500, ['a', 'b'], [g('a', 0, 'wrong'), g('b', 0, null)])).toBe('wait'); // not checked yet
    expect(snippetStep(live, 500, ['a', 'b'], [g('a', 0, 'wrong'), g('b', 0, 'pass')])).toBe('next-clip');
    expect(snippetStep(live, 500, ['a', 'b'], [g('a', 0, 'right'), g('b', 0, 'right')])).toBe('reveal');
    // time up (plus the grace)
    expect(snippetStep(live, live.endsAt, ['a'], [])).toBe('wait');
    expect(snippetStep(live, live.endsAt + CONFIG.snippet.stageGraceMs, ['a'], [])).toBe('next-clip');
    // the last clip's window ends the song
    const last = makeSnippetLive(CONFIG.snippet.clipSeconds.length - 1, 0);
    expect(snippetStep(last, last.endsAt + CONFIG.snippet.stageGraceMs, ['a'], [])).toBe('reveal');
    // a player who got it on an earlier clip counts as done
    expect(snippetStageDone(['a', 'b'], [g('a', 0, 'right'), g('b', 1, 'wrong')], 1)).toBe(true);
    expect(snippetAllGot([], [])).toBe(false);
  });
});

describe('Snippet scoring', () => {
  const guesses: SnippetGuess[] = [
    { id: 'g1', playerId: 'a', stage: 0, elapsedMs: 900, text: 'Velvet Spoon', verdict: 'right' },
    { id: 'g2', playerId: 'b', stage: 0, elapsedMs: 2000, text: 'Velvet Spun', verdict: 'wrong' },
    { id: 'g3', playerId: 'b', stage: 1, elapsedMs: null, text: '', verdict: 'pass' },
    { id: 'g4', playerId: 'b', stage: 2, elapsedMs: 4000, text: 'Velvet Spoon', verdict: 'right' },
    { id: 'g5', playerId: 'c', stage: 0, elapsedMs: null, text: '', verdict: 'pass' },
  ];

  it('scores the clip of the first guess that counts; everyone right on the same clip scores the same', () => {
    const rows = buildSnippetRows(['a', 'b', 'c', 'd'], guesses, right);
    const by = (id: string) => rows.find((r) => r.playerId === id)!;
    expect(by('a')).toMatchObject({ stage: 0, points: CONFIG.snippet.points[0] });
    expect(by('b')).toMatchObject({ stage: 2, points: CONFIG.snippet.points[2], passes: [1] });
    expect(by('b').guesses.map((g) => g.id)).toEqual(['g2', 'g4']);
    expect(by('c')).toMatchObject({ stage: null, points: 0, passes: [0], guesses: [] });
    expect(by('d')).toMatchObject({ stage: null, points: 0 });
  });

  it('Count it moves a player to the earlier clip; Reject takes it back', () => {
    const rows = buildSnippetRows(['a', 'b'], guesses, right);
    const counted = applySnippetOverride(rows, 'g2', true)!;
    expect(counted.playerId).toBe('b');
    expect(counted.pointsDelta).toBe(CONFIG.snippet.points[0] - CONFIG.snippet.points[2]);
    expect(counted.rows.find((r) => r.playerId === 'b')).toMatchObject({ stage: 0 });
    const rejected = applySnippetOverride(rows, 'g1', false)!;
    expect(rejected.pointsDelta).toBe(-CONFIG.snippet.points[0]);
    expect(applySnippetOverride(rows, 'nope', true)).toBeNull();
  });

  it('a tie for 1st after the last song goes to sudden death; ties lower down share a place', () => {
    expect(snippetOutcome(3, 5, [{ id: 'a', score: 9 }])).toEqual({ status: 'continue' });
    expect(snippetOutcome(5, 5, [{ id: 'a', score: 9 }, { id: 'b', score: 5 }])).toMatchObject({ status: 'winner', winnerId: 'a' });
    expect(snippetOutcome(5, 5, [{ id: 'a', score: 9 }, { id: 'b', score: 9 }, { id: 'c', score: 1 }])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
    const board = snippetBoard([{ id: 'a', name: 'A', score: 5 }, { id: 'b', name: 'B', score: 3 }, { id: 'c', name: 'C', score: 3 }]);
    expect(board.map((r) => r.rank)).toEqual([1, 2, 2]);
  });
});

describe('Snippet sudden death', () => {
  const row = (playerId: string, rightMs: number | null) => ({ playerId, rightMs });
  it('fastest right answer wins; nobody right or an exact tie plays another song', () => {
    expect(resolveSnippetSudden(['a', 'b', 'c'], [row('a', 4000), row('b', 2500), row('c', null)])).toEqual({ status: 'winner', winnerId: 'b', decidedBy: 'suddenDeath' });
    expect(resolveSnippetSudden(['a', 'b'], [row('a', null), row('b', null)])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
    expect(resolveSnippetSudden(['a', 'b', 'c'], [row('a', 2000), row('b', 2000), row('c', 3000)])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
  });

  it('the order they got it in settles 2nd and 3rd in the final standings', () => {
    const rows = withDistance([
      { playerId: 'a', guesses: [], rightMs: 4000, points: 0, order: 2 },
      { playerId: 'b', guesses: [], rightMs: 2500, points: 0, order: 1 },
      { playerId: 'c', guesses: [], rightMs: null, points: 0, order: null },
    ]);
    const tb = tiebreakRows({ kind: 'sudden_death', status: 'revealed', reveal: { rows } });
    const players = [
      { id: 'a', name: 'A', total: 2000 }, { id: 'b', name: 'B', total: 2000 }, { id: 'c', name: 'C', total: 2000 }, { id: 'd', name: 'D', total: 100 },
    ];
    const order = finalStandings('snippet', players, 'b', tb);
    expect(order.map((r) => [r.id, r.rank])).toEqual([['b', 1], ['a', 2], ['c', 3], ['d', 4]]);
  });
});

describe('Snippet phone box', () => {
  it('one guess or pass per clip; got it stays got it', () => {
    expect(snippetBoxStatus([], 0)).toEqual({ kind: 'ready', last: null });
    expect(snippetBoxStatus([{ stage: 0, verdict: null, points: 0 }], 0)).toEqual({ kind: 'checking' });
    expect(snippetBoxStatus([{ stage: 0, verdict: 'wrong', points: 0 }], 0)).toEqual({ kind: 'done', verdict: 'wrong' });
    expect(snippetBoxStatus([{ stage: 0, verdict: 'wrong', points: 0 }], 1)).toEqual({ kind: 'ready', last: 'wrong' });
    expect(snippetBoxStatus([{ stage: 0, verdict: 'pass', points: 0 }, { stage: 1, verdict: 'right', points: 700 }], 2)).toEqual({ kind: 'got', stage: 1, points: 700 });
  });

  it('game stats count songs named and the shortest clip', () => {
    const rv = (rows: Array<{ playerId: string; stage: number | null }>) => ({ mode: 'snippet', kind: 'normal', rows });
    const st = snippetGameStats([rv([{ playerId: 'a', stage: 2 }, { playerId: 'b', stage: null }]), rv([{ playerId: 'a', stage: 1 }]), { mode: 'snippet', kind: 'sudden_death', rows: [] }]);
    expect(st.songs).toBe(2);
    expect(st.players.get('a')).toEqual({ named: 2, bestStage: 1 });
    expect(st.players.get('b')).toEqual({ named: 0, bestStage: null });
  });
});
