import { describe, expect, it } from 'vitest';
import { bestOffset } from './clock';

describe('clock sync', () => {
  it('keeps the sample with the fastest round trip, measured at its midpoint', () => {
    expect(bestOffset([
      { sent: 0, server: 1500, received: 400 },
      { sent: 1000, server: 2060, received: 1100 },
    ])).toBe(1010);
  });
  it('is null without usable samples', () => {
    expect(bestOffset([])).toBeNull();
    expect(bestOffset([{ sent: 10, server: 5, received: 5 }])).toBeNull();
  });
});
