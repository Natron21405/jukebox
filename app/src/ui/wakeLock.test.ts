// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { keepScreenAwake } from './wakeLock';

function fakeNav() {
  const log: string[] = [];
  let releaseFn: (() => void) | null = null;
  return {
    log,
    browserDrops: () => releaseFn?.(),
    nav: { wakeLock: { request: async () => { log.push('lock'); return { release: async () => { log.push('release'); }, addEventListener: (_: 'release', fn: () => void) => { releaseFn = fn; } }; } } },
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('keep the screen on during a game', () => {
  it('asks once while a game runs, lets go at the end, and asks again after the page was hidden', async () => {
    const f = fakeNav();
    const a = keepScreenAwake({ nav: f.nav, doc: document });
    a.set(true); a.set(true); await flush(); a.set(true); await flush();
    expect(f.log).toEqual(['lock']); // one request, not a ping
    f.browserDrops(); // the phone switched apps: the browser lets go
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(f.log).toEqual(['lock', 'lock']);
    a.set(false); await flush();
    expect(f.log).toEqual(['lock', 'lock', 'release']);
    a.stop();
  });
  it('does nothing where the browser has no wake lock', () => {
    const a = keepScreenAwake({ nav: {}, doc: document });
    expect(() => a.set(true)).not.toThrow();
    a.stop();
  });
});
