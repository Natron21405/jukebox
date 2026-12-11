/**
 * Keep the screen on while a game is running (Nathan, 2026-12-11), so phones do not lock during a reveal and the host
 * laptop or TV does not sleep. One request to the browser (the Screen Wake Lock API), not a repeated ping: the only
 * battery cost is the screen staying lit. The browser drops the lock when the page is hidden, so it is asked for again
 * when the page comes back. Browsers without the API (older iPhones before iOS 16.4) simply keep their usual sleep.
 */
interface Sentinel { release(): Promise<void>; addEventListener?(type: 'release', fn: () => void): void }
interface WakeLockApi { request(type: 'screen'): Promise<Sentinel> }

export interface ScreenAwake {
  /** true while a game is running, false otherwise. Safe to call on every update. */
  set(on: boolean): void;
  stop(): void;
}

export function keepScreenAwake(o: { nav?: { wakeLock?: WakeLockApi }; doc?: Document } = {}): ScreenAwake {
  const nav = o.nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as { wakeLock?: WakeLockApi }) : undefined);
  const doc = o.doc ?? (typeof document !== 'undefined' ? document : undefined);
  let want = false;
  let lock: Sentinel | null = null;
  let asking = false;

  const take = () => {
    if (!want || lock || asking || !nav?.wakeLock || (doc && doc.visibilityState === 'hidden')) return;
    asking = true;
    nav.wakeLock.request('screen').then((l) => {
      asking = false;
      if (!want) { void l.release().catch(() => undefined); return; }
      lock = l;
      l.addEventListener?.('release', () => { if (lock === l) lock = null; });
    }, () => { asking = false; }); // refused (low battery mode, or not allowed): the screen just sleeps as usual
  };
  const drop = () => { const l = lock; lock = null; if (l) void l.release().catch(() => undefined); };
  const onVisible = () => { if (doc?.visibilityState === 'visible') take(); };
  doc?.addEventListener('visibilitychange', onVisible);

  return {
    set(on) {
      if (on === want) { if (on) take(); return; }
      want = on;
      if (on) take(); else drop();
    },
    stop() { want = false; drop(); doc?.removeEventListener('visibilitychange', onVisible); },
  };
}
