import { describe, expect, it } from 'vitest';
import { makeRouter, type Page } from './router';

describe('router: overlapping navigations', () => {
  it('a click during a slow stop never leaves two pages alive', async () => {
    const live = new Set<string>();
    let n = 0;
    const mount = async (): Promise<Page> => {
      const id = `page${++n}`;
      live.add(id);
      // Every page is slow to finish stopping (like closing realtime channels), but inert at once.
      return { stop: async () => { live.delete(id); await new Promise((r) => setTimeout(r, 50)); } };
    };
    const r = makeRouter(mount, { stopWaitMs: 1000 });
    await r.route(); // page1
    const a = r.route(); // Back: stops page1 (slow)...
    const b = r.route(); // ...and a link clicked meanwhile
    const c = r.route();
    await Promise.all([a, b, c]);
    expect([...live]).toHaveLength(1);
    expect(r.current()).not.toBeNull();
  });

  it('does not wait forever on a page that never finishes stopping', async () => {
    let n = 0;
    const r = makeRouter(async () => ({ stop: () => (++n === 1 ? new Promise<void>(() => undefined) : Promise.resolve()) }), { stopWaitMs: 20 });
    await r.route();
    await r.route();
    expect(r.current()).not.toBeNull();
  });
});
