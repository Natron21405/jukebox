import { describe, expect, it } from 'vitest';
import { CONFIG, resolveSnippetSudden, resolveSpeedSudden, speedSuddenSeconds, suddenSettled, withDistance } from '.';

describe('speed-game sudden death (shared by Blitz and Snippet)', () => {
  const row = (playerId: string, rightMs: number | null) => ({ playerId, rightMs });
  it('the fastest right answer wins; nobody or an exact tie on time: another song among those still level', () => {
    expect(resolveSpeedSudden(['a', 'b'], [row('a', 5_000), row('b', 3_000)])).toEqual({ status: 'winner', winnerId: 'b', decidedBy: 'suddenDeath' });
    expect(resolveSpeedSudden(['a', 'b'], [row('a', null), row('b', null)])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
    expect(resolveSpeedSudden(['a', 'b'], [])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
    expect(resolveSpeedSudden(['a', 'b', 'c'], [row('a', 2_000), row('b', 2_000), row('c', null)])).toEqual({ status: 'suddenDeath', contenders: ['a', 'b'] });
    expect(resolveSpeedSudden(['a'], [])).toEqual({ status: 'winner', winnerId: 'a', decidedBy: 'suddenDeath' });
    expect(() => resolveSpeedSudden([], [])).toThrow();
    expect(resolveSnippetSudden).toBe(resolveSpeedSudden); // Snippet uses the same rule
  });
  it('settles early once nobody can change the order', () => {
    const v = (playerId: string, verdict: 'right' | 'wrong' | null) => ({ playerId, verdict });
    expect(suddenSettled(['a', 'b'], [v('a', 'right')])).toBe(true); // b can only be 2nd
    expect(suddenSettled(['a', 'b', 'c'], [v('a', 'right')])).toBe(false); // b and c race for 2nd
    expect(suddenSettled(['a', 'b'], [v('a', 'wrong'), v('a', 'wrong')])).toBe(false); // nobody has it: b may still win
    expect(suddenSettled(['a', 'b'], [v('a', 'wrong'), v('a', 'wrong'), v('b', 'wrong'), v('b', 'wrong')])).toBe(true); // all out
    expect(suddenSettled(['a', 'b', 'c'], [v('a', 'right'), v('b', null)])).toBe(false); // b's guess is not checked yet
    expect(suddenSettled([], [])).toBe(false);
  });
  it('rows carry the answer time as the tiebreak distance; one shared length', () => {
    const rows = withDistance([{ playerId: 'a', guesses: [], rightMs: 1_200, points: 970, order: 1 }, { playerId: 'b', guesses: [], rightMs: null, points: 0, order: null }]);
    expect(rows.map((r) => r.distance)).toEqual([1_200, null]);
    expect(speedSuddenSeconds()).toBe(CONFIG.speedSuddenDeath.seconds);
  });
});
