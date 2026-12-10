/** The seat a phone remembers (so a refresh puts the player straight back), and a host's room credentials (in memory only). */
export interface StoredSeat { code: string; roomId: string; playerId: string; seatToken: string; name: string }
export interface StoredHost { code: string; roomId: string; hostToken: string }

/** The slice of localStorage we use, so tests can pass a plain in-memory object. */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export const SEAT_KEY = 'jukebox.seat';
const OLD_HOST_KEYS = ['jukebox.host', 'jukebox.hosts']; // saved by earlier versions

export function memoryKV(): KV {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

/** localStorage when available (it throws in some private modes), otherwise memory. */
export function browserKV(): KV {
  try {
    const ls = globalThis.localStorage;
    ls.setItem('jukebox.probe', '1');
    ls.removeItem('jukebox.probe');
    return ls;
  } catch {
    return memoryKV();
  }
}

function load<T>(kv: KV, key: string, ok: (v: Record<string, unknown>) => boolean): T | null {
  try {
    const raw = kv.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as Record<string, unknown>;
    return v && typeof v === 'object' && ok(v) ? (v as unknown as T) : null;
  } catch {
    return null;
  }
}
const str = (v: unknown) => typeof v === 'string' && v !== '';

export const seatStore = (kv: KV) => ({
  load: () => load<StoredSeat>(kv, SEAT_KEY, (v) => str(v.code) && str(v.roomId) && str(v.playerId) && str(v.seatToken)),
  save: (s: StoredSeat) => kv.setItem(SEAT_KEY, JSON.stringify(s)),
  clear: () => kv.removeItem(SEAT_KEY),
});

/**
 * The setup this browser last hosted (see logic/setup.ts: each game's own length and pacing, the shared sound and song
 * mix, and which game was last). Only choices are kept, never a room: a game still lives only in its open tab.
 */
export const SETUP_KEY = 'jukebox.setup';
export const setupStore = (kv: KV) => ({
  /** The remembered setup as loose JSON (logic/setup.ts checks every field), or null. */
  load: (): unknown => {
    try { const raw = kv.getItem(SETUP_KEY); return raw ? JSON.parse(raw) as unknown : null; } catch { return null; }
  },
  save: (v: unknown) => { try { kv.setItem(SETUP_KEY, JSON.stringify(v)); } catch { /* storage full or blocked: just not remembered */ } },
});

/**
 * The host page keeps no room: a game lives in the open tab. Earlier versions saved the host's room credentials here,
 * which brought old games back by surprise, so those leftovers are wiped.
 */
export function clearOldHostStorage(kv: KV): void {
  for (const k of OLD_HOST_KEYS) { try { kv.removeItem(k); } catch { /* storage unavailable */ } }
}
