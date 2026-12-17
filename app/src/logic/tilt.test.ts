import { describe, expect, it } from 'vitest';
import { posOf, rollMarble, sillyOf, stopAt, TILT } from './tilt';

describe('silly tilt mode', () => {
  it('is off for every normal room', () => {
    expect(sillyOf({})).toBeNull();
    expect(sillyOf(null)).toBeNull();
    expect(sillyOf({ silly: true })).toBeNull();
    expect(sillyOf({ silly: 'tilt' })).toBe('tilt');
  });

  it('rolls toward the tilt and stays on the picker', () => {
    let m = { pos: 0.5, vel: 0 };
    for (let i = 0; i < 30; i++) m = rollMarble(m, 20, 1 / 60);
    expect(m.pos).toBeGreaterThan(0.5);
    for (let i = 0; i < 600; i++) m = rollMarble(m, 45, 1 / 60);
    expect(m.pos).toBeLessThanOrEqual(1);
    expect(m.pos).toBeGreaterThan(0.9);
    for (let i = 0; i < 600; i++) m = rollMarble(m, -45, 1 / 60);
    expect(m.pos).toBeGreaterThanOrEqual(0);
    expect(m.pos).toBeLessThan(0.1);
  });

  it('ignores a tiny wobble and a huge frame gap', () => {
    expect(rollMarble({ pos: 0.5, vel: 0 }, TILT.deadDeg / 2, 1 / 60).pos).toBe(0.5);
    const jump = rollMarble({ pos: 0.5, vel: 0 }, 30, 30); // tab came back after 30 s
    expect(jump.pos).toBeLessThan(0.52);
  });

  it('bounces off the ends', () => {
    const m = rollMarble({ pos: 0.99, vel: 1 }, 0, 0.05);
    expect(m.vel).toBeLessThan(0);
    expect(m.pos).toBeLessThanOrEqual(1);
  });

  it('maps a position to a stop and back', () => {
    expect(stopAt(0, 71)).toBe(0);
    expect(stopAt(1, 71)).toBe(70);
    expect(stopAt(0.5, 5)).toBe(2);
    expect(stopAt(0.5, 1)).toBe(0);
    expect(posOf(2, 5)).toBe(0.5);
    expect(stopAt(posOf(37, 71), 71)).toBe(37);
  });
});
