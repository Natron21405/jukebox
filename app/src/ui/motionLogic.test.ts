import { describe, expect, it } from 'vitest';
import { countAt, movesFrom, scoreOf, tick, visit, type Clock } from './motionLogic';

describe('which way a new screen comes in', () => {
  it('goes forward to new pages and back to ones already visited', () => {
    let s = visit([], '');
    s = visit(s.stack, '#/daily');
    expect(s.dir).toBe(1);
    s = visit(s.stack, '#/daily/results');
    expect(s.dir).toBe(1);
    s = visit(s.stack, '#/daily');
    expect(s).toEqual({ stack: ['#/', '#/daily'], dir: -1 });
  });
  it('treats Home as back, also when the visit started deeper', () => {
    expect(visit(['#/league/AB'], '#/')).toEqual({ stack: ['#/'], dir: -1 });
  });
});

describe('leaderboard moves', () => {
  it('gives each row the place it had', () => {
    expect(movesFrom(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual([2, 0, 1]);
  });
  it('leaves new players out, and nobody moves because someone left', () => {
    expect(movesFrom(['a', 'b', 'c'], ['b', 'c'])).toEqual([0, 1]);
    expect(movesFrom(['a', 'b'], ['new', 'b', 'a'])).toEqual([null, 2, 1]);
  });
});

describe('counting scores', () => {
  it('counts plain scores only', () => {
    expect(scoreOf('+1,250')).toEqual({ sign: '+', value: 1250 });
    expect(scoreOf('0')).toBeNull();
    expect(scoreOf('No answer')).toBeNull();
  });
  it('starts at zero and ends on the real score', () => {
    const s = scoreOf('+1,250')!;
    expect(countAt(s, 0, 500)).toBe('+0');
    expect(countAt(s, 500, 500)).toBe('+1,250');
    expect(countAt(s, 900, 500)).toBe('+1,250');
  });
});

describe('the last five seconds', () => {
  const beats = (texts: string[]) => { let c: Clock | null = null; return texts.map((t) => { const r = tick(c, t); c = r.clock; return r.beat; }); };
  it('beats once a second from five to one', () => {
    expect(beats(['7', '6', '5', '5', '4', '3', '2', '1', '0'])).toEqual([false, false, true, false, true, true, true, true, false]);
  });
  it('leaves "Get ready 3, 2, 1" alone', () => {
    expect(beats(['3', '2', '1'])).toEqual([false, false, false]);
  });
});
