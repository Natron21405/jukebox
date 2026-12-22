import { createClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it } from 'vitest';
import { createSupabaseBackend } from './supabaseBackend';

/**
 * The real supabase-js client over a made-up socket that behaves like Supabase Realtime: presence belongs to one
 * connection, so when a connection drops, the server forgets who was on it until they announce themselves again.
 */
function fakeRealtime() {
  type Sock = { deliver(m: unknown[]): void; onclose: ((e: unknown) => void) | null; readyState: number };
  const here = new Map<string, Map<Sock, string>>(); // topic -> socket -> presence key (only sockets that tracked)
  const joined = new Map<string, Map<Sock, string>>(); // topic -> socket -> its key
  const get = (m: typeof here, t: string) => { if (!m.has(t)) m.set(t, new Map()); return m.get(t)!; };
  const state = (t: string) => Object.fromEntries([...get(here, t).values()].map((k) => [k, { metas: [{ phx_ref: k }] }]));
  const tellAll = (t: string) => { for (const s of get(joined, t).keys()) s.deliver([null, null, t, 'presence_state', state(t)]); };
  const sockets: Sock[] = [];
  class FakeSocket {
    readyState = 0; binaryType = ''; bufferedAmount = 0;
    onopen: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    constructor() { sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.({}); }, 0); }
    deliver(m: unknown[]) { setTimeout(() => { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) }); }, 0); }
    send(raw: string) {
      const [joinRef, ref, topic, event, payload] = JSON.parse(raw);
      const ok = () => this.deliver([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {} }]);
      if (event === 'phx_join') { get(joined, topic).set(this, payload.config.presence.key); ok(); this.deliver([null, null, topic, 'presence_state', state(topic)]); return; }
      if (event === 'presence' && payload.event === 'track') get(here, topic).set(this, get(joined, topic).get(this)!);
      if (event === 'phx_leave') { get(here, topic).delete(this); get(joined, topic).delete(this); }
      ok();
      if (event !== 'heartbeat') tellAll(topic);
    }
    close() { drop(this); }
  }
  /** The line drops: the server forgets the socket, and the client reconnects by itself. */
  function drop(s: Sock) {
    if (s.readyState === 3) return;
    s.readyState = 3;
    for (const t of joined.keys()) { get(joined, t).delete(s); if (get(here, t).delete(s)) tellAll(t); }
    s.onclose?.({ code: 1006, reason: '', wasClean: false });
  }
  const client = () => createSupabaseBackend(createClient('http://localhost:9', 'key', {
    auth: { persistSession: false, autoRefreshToken: false, storageKey: `t${Math.random()}` },
    realtime: { transport: FakeSocket as never, reconnectAfterMs: () => 20 },
  }));
  return { client, sockets, drop };
}

const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); return f(); };

describe('presence survives a dropped connection', () => {
  const stops: Array<() => unknown> = [];
  afterEach(async () => { for (const s of stops.splice(0)) await s(); });

  const pair = async () => {
    const net = fakeRealtime();
    let players: string[] = [];
    let host: boolean | null = null;
    stops.push(await net.client().watchPresence('ABCD', (ids) => { players = ids; }));
    stops.push(await net.client().trackPresence('ABCD', 'p1', (h) => { host = h; }));
    expect(await until(() => players.includes('p1') && host === true)).toBe(true);
    return { net, players: () => players, host: () => host };
  };

  it('a phone whose connection blips is seen by the host again', async () => {
    const t = await pair();
    t.net.drop(t.net.sockets[1]);
    expect(await until(() => !t.players().includes('p1'))).toBe(true);
    expect(await until(() => t.players().includes('p1'))).toBe(true);
  });

  it('a host whose connection blips is seen by the phones again', async () => {
    const t = await pair();
    t.net.drop(t.net.sockets[0]);
    expect(await until(() => t.host() === false)).toBe(true);
    expect(await until(() => t.host() === true)).toBe(true);
  });
});
