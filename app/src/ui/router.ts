/** A page the app can show: stop() makes it inert at once and then cleans up (which may take a while on the network). */
export interface Page { stop(): Promise<void>; hosting?(): boolean }

/**
 * Runs navigations one at a time, and only the newest one mounts. Stopping a page can take seconds (closing its
 * realtime channels) and the person may click a link or Back meanwhile. Before this, two overlapping navigations could
 * each mount a page and the one left over was never stopped: two host pages then each made a room and drew over each
 * other, flashing between two lobbies.
 */
export function makeRouter(mount: () => Promise<Page>, opts: { stopWaitMs?: number; after?: () => void } = {}) {
  let current: Page | null = null;
  let seq = 0;
  let chain: Promise<void> = Promise.resolve();
  const route = (): Promise<void> => {
    const mine = ++seq;
    chain = chain.then(async () => {
      if (mine !== seq) return; // a newer navigation is queued; it does the work
      const old = current; current = null;
      if (old) await Promise.race([old.stop().catch(() => undefined), new Promise((r) => setTimeout(r, opts.stopWaitMs ?? 1500))]);
      if (mine !== seq) return;
      current = await mount();
      opts.after?.();
    }).catch((e) => { console.error(e); });
    return chain;
  };
  return { route, current: () => current };
}
