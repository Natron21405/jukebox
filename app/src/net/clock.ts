import { CONFIG } from '../logic';
import type { Backend } from './backend';

/**
 * Clock sync for the speed games. Asks the server for its time a few times and keeps the sample with the fastest round
 * trip: offset = server time at the midpoint of the request minus our clock then. Accurate to roughly 20 to 50 ms.
 */
export interface ServerClock {
  /** Server time now, in epoch ms. Our own clock until the first sync lands. */
  now(): number;
  /** ms to add to Date.now() to get server time. */
  offset(): number;
  /** Re-measure now (also runs every CONFIG.clockSync.resyncSeconds). */
  sync(): Promise<void>;
  stop(): void;
}

/** Pure: pick the offset from samples of (sent, serverTime, received), all in ms. Null when there are none. */
export function bestOffset(samples: ReadonlyArray<{ sent: number; server: number; received: number }>): number | null {
  let best: { rtt: number; offset: number } | null = null;
  for (const s of samples) {
    const rtt = s.received - s.sent;
    if (!(rtt >= 0) || !Number.isFinite(s.server)) continue;
    const offset = s.server - (s.sent + rtt / 2);
    if (!best || rtt < best.rtt) best = { rtt, offset };
  }
  return best ? Math.round(best.offset) : null;
}

export function startServerClock(backend: Pick<Backend, 'serverNow'>, local: () => number = Date.now): ServerClock {
  let off = 0;
  let stopped = false;
  const sync = async () => {
    const samples: Array<{ sent: number; server: number; received: number }> = [];
    for (let i = 0; i < CONFIG.clockSync.samples && !stopped; i++) {
      const sent = local();
      try {
        const server = await backend.serverNow();
        samples.push({ sent, server, received: local() });
      } catch { /* offline: keep the old offset */ }
    }
    const o = bestOffset(samples);
    if (o !== null && !stopped) off = o;
  };
  void sync();
  const timer = setInterval(() => void sync(), CONFIG.clockSync.resyncSeconds * 1000);
  return {
    now: () => local() + off,
    offset: () => off,
    sync,
    stop() { stopped = true; clearInterval(timer); },
  };
}
