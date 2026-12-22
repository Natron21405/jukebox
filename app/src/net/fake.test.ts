import { describe, expect, it } from 'vitest';
import { CONFIG } from '../logic';
import { backendContract, SONG_A } from './contract';
import { createFakeBackend, LIVE_WINDOW_MS, PRESENCE_GRACE_MS } from './fakeBackend';
import { createHostRoom } from './host';
import { joinGame } from './room';
import { memoryKV } from './storage';

backendContract('in-memory fake', () => createFakeBackend());

describe('fake backend: liveness and spoilers', () => {
  it('treats a silent seat as reclaimable once its heartbeat is stale', async () => {
    const b = createFakeBackend();
    const creds = await createHostRoom(b, 'timeline');
    const first = await joinGame(b, memoryKV(), { code: creds.code, name: 'Lee' });
    expect(first.ok).toBe(true);
    expect((await joinGame(b, memoryKV(), { code: creds.code, name: 'Lee' })).ok).toBe(false);
    b.advance(LIVE_WINDOW_MS + 1000); // phone died without saying goodbye, and no host screen is mirroring presence
    const again = await joinGame(b, memoryKV(), { code: creds.code, name: 'Lee' });
    expect(again.ok && again.kind).toBe('reclaimed');
  });

  it('a phone that keeps its heartbeat is never away, even if the host cannot see it in presence', async () => {
    const b = createFakeBackend();
    const creds = await createHostRoom(b, 'blitz');
    const p = await joinGame(b, memoryKV(), { code: creds.code, name: 'Lee' });
    if (!p.ok) throw new Error('join failed');
    const connected = async () => { await b.hostSetConnected(creds.roomId, creds.hostToken, []); return (await b.getPlayers(creds.roomId))[0].connected; };
    for (let i = 0; i < 6; i++) {
      b.advance(CONFIG.net.heartbeatSeconds * 1000 - 1);
      expect(await connected()).toBe(true); // just before each heartbeat: the longest normal silence
      await b.seatPing(p.seat.seatToken, true);
    }
    b.advance(PRESENCE_GRACE_MS + 1000); // three heartbeats missed: really away
    expect(await connected()).toBe(false);
  });

  it('never puts the current song in anything a phone can read', async () => {
    const b = createFakeBackend();
    const kv = memoryKV();
    const creds = await createHostRoom(b, 'timeline');
    const p = await joinGame(b, memoryKV(), { code: creds.code, name: 'Lee' });
    if (!p.ok) throw new Error('join failed');
    const round = await b.hostStartRound(creds.roomId, creds.hostToken, { songId: SONG_A });
    await b.submitAnswer(p.seat.seatToken, round.id, { slot: 0, artist: 'secret-guess', lock: true });
    expect(b.publicSnapshot()).not.toContain(SONG_A);
    expect(b.publicSnapshot()).not.toContain('secret-guess');
    expect(JSON.stringify(await b.getMyState(p.seat.seatToken))).not.toContain(SONG_A);
  });
});
