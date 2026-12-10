import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, NAME_TAKEN_MESSAGE } from '../logic';
import type { Backend } from './backend';
import { createHostRoom, HostSession } from './host';
import { memoryKV } from './storage';
import { joinGame, resumeSeat, startPhoneSession } from './room';
import { loadPublicState, watchRoom, type PublicRoomState } from './watch';

/** Opaque made-up ids, never real songs. */
export const SONG_A = 'test-001';
export const SONG_B = 'test-002';

export async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * The behaviour every Backend must have. Run against the in-memory fake (fast, always) and against the real
 * Supabase project (throwaway rooms, deleted afterwards), so the fake cannot drift from the database.
 */
export function backendContract(label: string, make: () => Backend, opts: {
    after?: () => Promise<void>; makeOther?: () => Backend;
    /** True against a shared project: skip tests that change global tables (played history) beyond this room. */
    skipGlobal?: boolean;
  } = {}) {
  describe(`backend contract: ${label}`, () => {
    const backend = make();
    const cleanups: Array<() => Promise<unknown> | unknown> = [];
    const rooms: Array<{ roomId: string; hostToken: string }> = [];

    const newRoom = async () => {
      const creds = await createHostRoom(backend, 'timeline', { marker: 'net-test' });
      rooms.push({ roomId: creds.roomId, hostToken: creds.hostToken });
      return { creds, host: new HostSession(backend, creds) };
    };
    const phone = async (code: string, name: string, kv = memoryKV()) => {
      const r = await joinGame(backend, kv, { code, name });
      return { r, kv };
    };

    afterEach(async () => {
      for (const c of cleanups.splice(0).reverse()) await c();
    });
    // Delete throwaway rooms last (a failing test must not leave data behind).
    afterEach(async () => {
      for (const r of rooms.splice(0)) await backend.hostDeleteRoom(r.roomId, r.hostToken).catch(() => undefined);
    });
    it('creates a room with a short code that anyone can look up, case-insensitively', async () => {
      const { creds } = await newRoom();
      expect(creds.code).toMatch(/^[A-Z]{4}$/);
      const room = await backend.getRoomByCode(creds.code.toLowerCase());
      expect(room?.id).toBe(creds.roomId);
      expect(room?.status).toBe('lobby');
    });

    it('joins a new player and remembers the seat', async () => {
      const { creds } = await newRoom();
      const { r, kv } = await phone(creds.code, '  Ana   Test ');
      expect(r.ok && r.kind).toBe('new');
      if (!r.ok) return;
      expect(r.seat.name).toBe('Ana Test');
      expect((await backend.getPlayers(creds.roomId)).map((p) => p.name)).toEqual(['Ana Test']);
      // Refresh: same storage, same seat, no name needed.
      const back = await resumeSeat(backend, kv);
      expect(back?.seat.playerId).toBe(r.seat.playerId);
      expect(back?.state.room.id).toBe(creds.roomId);
    });

    it('rejects an unknown room, an empty name and an over-long name with friendly messages', async () => {
      const { creds } = await newRoom();
      if (!(await backend.getRoomByCode('QQQQ'))) {
        const none = await phone('QQQQ', 'Ana');
        expect(!none.r.ok && none.r.reason).toBe('no-room');
      }
      const empty = await phone(creds.code, '   ');
      expect(!empty.r.ok && empty.r.reason).toBe('empty');
      const long = await phone(creds.code, 'x'.repeat(CONFIG.maxNameLength + 1));
      expect(!long.r.ok && long.r.reason).toBe('too-long');
      expect(await backend.getPlayers(creds.roomId)).toHaveLength(0);
    });

    it('rejects a name used by a connected player (case and spacing ignored)', async () => {
      const { creds } = await newRoom();
      const first = await phone(creds.code, 'Sam');
      expect(first.r.ok).toBe(true);
      const dup = await phone(creds.code, ' sAM ');
      expect(dup.r.ok).toBe(false);
      if (!dup.r.ok) {
        expect(dup.r.reason).toBe('taken');
        expect(dup.r.message).toBe(NAME_TAKEN_MESSAGE);
      }
      expect(await backend.getPlayers(creds.roomId)).toHaveLength(1);
    });

    it('lets a disconnected player take the seat back by name; the old token stops working', async () => {
      const { creds } = await newRoom();
      const a = await phone(creds.code, 'Robin');
      if (!a.r.ok) throw new Error('join failed');
      await backend.seatPing(a.r.seat.seatToken, false); // phone closed
      const b = await phone(creds.code, 'robin'); // new browser, no stored seat
      expect(b.r.ok && b.r.kind).toBe('reclaimed');
      if (!b.r.ok) return;
      expect(b.r.seat.playerId).toBe(a.r.seat.playerId);
      expect(b.r.seat.seatToken).not.toBe(a.r.seat.seatToken);
      expect(await backend.getMyState(a.r.seat.seatToken)).toBeNull();
      expect((await backend.getMyState(b.r.seat.seatToken))?.player.connected).toBe(true);
      expect(await backend.getPlayers(creds.roomId)).toHaveLength(1);
      // And now the name is held again.
      const c = await phone(creds.code, 'Robin');
      expect(!c.r.ok && c.r.reason).toBe('taken');
    });

    it('a goodbye is not undone by stale presence on the host screen', async () => {
      const { creds } = await newRoom();
      const a = await phone(creds.code, 'Sam');
      if (!a.r.ok) throw new Error('join failed');
      await backend.seatPing(a.r.seat.seatToken, false); // phone says goodbye
      await backend.hostSetConnected(creds.roomId, creds.hostToken, [a.r.seat.playerId]); // host still lists it as present
      expect((await backend.getPlayers(creds.roomId))[0].connected).toBe(false);
      const b = await phone(creds.code, 'Sam');
      expect(b.r.ok && b.r.kind).toBe('reclaimed');
    });

    it('resumes with the remembered seat even if the flag says disconnected', async () => {
      const { creds } = await newRoom();
      const a = await phone(creds.code, 'Kim');
      if (!a.r.ok) throw new Error('join failed');
      await backend.seatPing(a.r.seat.seatToken, false);
      const again = await joinGame(backend, a.kv, { code: creds.code, name: 'whatever' });
      expect(again.ok && again.kind).toBe('resumed');
      if (again.ok) expect(again.seat.seatToken).toBe(a.r.seat.seatToken);
      expect((await backend.getPlayers(creds.roomId))[0].connected).toBe(true);
    });

    it('stops at the player limit', async () => {
      const { creds } = await newRoom();
      for (const n of ['One', 'Two']) {
        const r = await backend.joinRoom({ code: creds.code, name: n, maxPlayers: 2, maxNameLength: 20 });
        expect(r.ok).toBe(true);
      }
      const third = await backend.joinRoom({ code: creds.code, name: 'Three', maxPlayers: 2, maxNameLength: 20 });
      expect(third).toEqual({ ok: false, reason: 'full' });
    });

    it('shows a started round to phones without the song, then publishes the reveal', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Pat');
      if (!a.r.ok) throw new Error('join failed');
      const round = await host.startRound(SONG_A);
      expect(round.song_id).toBe(SONG_A);

      const pub = await backend.getLatestRound(creds.roomId);
      expect(pub?.status).toBe('open');
      expect(pub?.reveal).toBeNull();
      expect(JSON.stringify(pub)).not.toContain(SONG_A);
      const mine = await backend.getMyState(a.r.seat.seatToken);
      expect(JSON.stringify(mine)).not.toContain(SONG_A);

      await host.closeRound(round.id);
      await host.reveal(round.id, { title: 'Made Up', artist: 'Nobody', year: 1999 }, [
        { id: a.r.seat.playerId, score: 3, timeline: [{ year: 1999, songId: SONG_A }] },
      ]);
      const after = await backend.getLatestRound(creds.roomId);
      expect(after?.status).toBe('revealed');
      expect(after?.reveal).toEqual({ title: 'Made Up', artist: 'Nobody', year: 1999 });
      const all = await backend.getRounds(creds.roomId, after!.game_no);
      expect(all.map((r) => r.id)).toEqual([round.id]);
      expect(await backend.getRounds(creds.roomId, after!.game_no + 1)).toEqual([]);
      const p =(await backend.getPlayers(creds.roomId))[0];
      expect(p.score).toBe(3);
      expect(p.timeline).toEqual([{ year: 1999, songId: SONG_A }]);
    });

    it('join mid-game: allowed by default; with lateJoin off, new players are refused but seats come back', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Pat');
      if (!a.r.ok) throw new Error('join failed');
      await host.startRound(SONG_A);
      const late = await backend.joinRoom({ code: creds.code, name: 'Lee', maxPlayers: 20, maxNameLength: 20 });
      expect(late.ok).toBe(true); // the default: anyone can join a running game

      await host.updateRoom({ settings: { lateJoin: false } });
      const refused = await backend.joinRoom({ code: creds.code, name: 'Max', maxPlayers: 20, maxNameLength: 20 });
      expect(refused).toEqual({ ok: false, reason: 'closed' });
      const back = await backend.joinRoom({ code: creds.code, name: 'Pat', seatToken: a.r.seat.seatToken, maxPlayers: 20, maxNameLength: 20 });
      expect(back.ok && back.kind).toBe('resumed'); // a remembered seat still gets back in

      await host.newGame(); // back in the lobby: anyone may join again
      const lobby = await backend.joinRoom({ code: creds.code, name: 'Max', maxPlayers: 20, maxNameLength: 20 });
      expect(lobby.ok).toBe(true);
    });

    it('sound on the phones: the clip address goes on the public round only when given (https only)', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Pat');
      if (!a.r.ok) throw new Error('join failed');
      const plain = await host.startRound(SONG_A);
      expect(plain.clip_url ?? null).toBeNull();
      const clip = 'https://audio.invalid/made-up-clip.m4a';
      const r = await host.startRound(SONG_B, { clipUrl: clip });
      expect(r.clip_url).toBe(clip);
      expect((await backend.getLatestRound(creds.roomId))?.clip_url).toBe(clip);
      const mine = await backend.getMyState(a.r.seat.seatToken);
      expect(mine?.round?.clip_url).toBe(clip);
      expect(JSON.stringify(mine)).not.toContain(SONG_B); // the address, never the song id
      const bad = await host.startRound(SONG_A, { clipUrl: 'javascript:alert(1)' });
      expect(bad.clip_url ?? null).toBeNull();
    });

    it('takes answers until locked and the round closes; the host sees them, others do not', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Ann');
      const b = await phone(creds.code, 'Bo');
      if (!a.r.ok || !b.r.ok) throw new Error('join failed');
      const round = await host.startRound(SONG_A);

      expect(await backend.submitAnswer(a.r.seat.seatToken, round.id, { slot: 1, artist: 'guess one' })).toEqual({ ok: true, locked: false });
      expect(await backend.submitAnswer(a.r.seat.seatToken, round.id, { slot: 2, artist: 'guess two', lock: true })).toEqual({ ok: true, locked: true });
      expect(await backend.submitAnswer(a.r.seat.seatToken, round.id, { slot: 0 })).toEqual({ ok: false, reason: 'already-locked' });
      expect(await backend.submitAnswer('not-a-token', round.id, { slot: 0 })).toEqual({ ok: false, reason: 'no-seat' });

      expect((await backend.getLocks(round.id)).map((l) => l.player_id)).toEqual([a.r.seat.playerId]);
      const mine = await backend.getMyState(a.r.seat.seatToken);
      expect(mine?.answer).toMatchObject({ slot: 2, artist_guess: 'guess two', locked: true });
      expect((await backend.getMyState(b.r.seat.seatToken))?.answer).toBeNull();

      const answers = await host.answers(round.id);
      expect(answers).toHaveLength(1);
      expect(answers[0]).toMatchObject({ player_id: a.r.seat.playerId, slot: 2, artist_guess: 'guess two' });
      expect(await host.setArtistOverride(round.id, a.r.seat.playerId, true)).toBe(true);
      expect((await host.answers(round.id))[0].artist_override).toBe(true);

      await host.closeRound(round.id);
      expect(await backend.submitAnswer(b.r.seat.seatToken, round.id, { slot: 0 })).toEqual({ ok: false, reason: 'round-closed' });
    });

    it('change answer: a lock can be taken back while the round is open, then locked again; never after it closes', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Ann');
      const b = await phone(creds.code, 'Bo');
      if (!a.r.ok || !b.r.ok) throw new Error('join failed');
      const round = await host.startRound(SONG_A);
      const ta = a.r.seat.seatToken;

      await backend.submitAnswer(ta, round.id, { year: 1990, artist: 'first', lock: true });
      expect((await host.state()).locked_player_ids).toEqual([a.r.seat.playerId]);

      expect(await backend.unlockAnswer(ta, round.id)).toEqual({ ok: true });
      const s = await host.state();
      expect(s.locked_player_ids).toEqual([]); // the host waits for this player again
      expect(s.answers[0]).toMatchObject({ year: 1990, artist_guess: 'first', locked: false }); // the answer itself stays
      expect((await backend.getMyState(ta))?.answer).toMatchObject({ year: 1990, locked: false });
      expect(await backend.unlockAnswer(ta, round.id)).toEqual({ ok: true }); // unlocking twice is harmless

      // Edit and lock in again: the last answer is what the host reads.
      expect(await backend.submitAnswer(ta, round.id, { year: 1994, artist: 'second', lock: true })).toEqual({ ok: true, locked: true });
      expect((await host.state()).locked_player_ids).toEqual([a.r.seat.playerId]);
      expect((await host.answers(round.id))[0]).toMatchObject({ year: 1994, artist_guess: 'second', locked: true });

      expect(await backend.unlockAnswer('not-a-token', round.id)).toEqual({ ok: false, reason: 'no-seat' });
      await host.closeRound(round.id);
      expect(await backend.unlockAnswer(ta, round.id)).toEqual({ ok: false, reason: 'round-closed' });
      expect((await host.answers(round.id))[0].locked).toBe(true);
    });

    it('change name in the lobby: every reason, and the new name is what everyone reads', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Sam');
      const b = await phone(creds.code, 'Ana');
      const c = await phone(creds.code, 'Away');
      if (!a.r.ok || !b.r.ok || !c.r.ok) throw new Error('join failed');
      const ta = a.r.seat.seatToken;
      const sam = a.r.seat.playerId;
      const max = CONFIG.maxNameLength;
      await backend.seatPing(c.r.seat.seatToken, false); // this seat is away, but keeps its name

      expect(await backend.renamePlayer(ta, '  Sam   Two ', max)).toEqual({ ok: true, name: 'Sam Two' });
      expect((await backend.getPlayers(creds.roomId)).find((p) => p.id === sam)?.name).toBe('Sam Two');
      expect(await backend.renamePlayer(ta, 'SAM two', max)).toEqual({ ok: true, name: 'SAM two' }); // capitals only: allowed
      expect(await backend.renamePlayer(ta, 'SAM two', max)).toEqual({ ok: true, name: 'SAM two' }); // no change: fine
      expect(await backend.renamePlayer(ta, 'ana', max)).toEqual({ ok: false, reason: 'taken' });
      expect(await backend.renamePlayer(ta, 'Away', max)).toEqual({ ok: false, reason: 'taken' }); // connected or not
      expect(await backend.renamePlayer(ta, '   ', max)).toEqual({ ok: false, reason: 'empty' });
      expect(await backend.renamePlayer(ta, 'x'.repeat(max + 1), max)).toEqual({ ok: false, reason: 'too-long' });
      expect(await backend.renamePlayer('not-a-token', 'Zed', max)).toEqual({ ok: false, reason: 'no-seat' });
      // The old name is free again for someone new.
      expect((await phone(creds.code, 'Sam')).r.ok).toBe(true);

      await host.updateRoom({ status: 'playing' });
      expect(await backend.renamePlayer(ta, 'Late Change', max)).toEqual({ ok: false, reason: 'not-lobby' });
      expect((await backend.getPlayers(creds.roomId)).find((p) => p.id === sam)?.name).toBe('SAM two');
    });

    it('pause holds the time left and stops the clock; resume starts it again from there', async () => {
      const { creds, host } = await newRoom();
      const round = await host.startRound(SONG_A, { seconds: 30 });
      const paused = await host.pauseRound(round.id, true);
      expect(paused?.ends_at).toBeNull();
      expect(paused?.paused_remaining_ms).toBeGreaterThan(20_000);
      expect(paused?.paused_remaining_ms).toBeLessThanOrEqual(30_000);
      // Phones read the same thing from the public round row.
      expect(await backend.getLatestRound(creds.roomId)).toMatchObject({ ends_at: null, paused_remaining_ms: paused?.paused_remaining_ms });
      expect((await host.pauseRound(round.id, true))?.paused_remaining_ms).toBe(paused?.paused_remaining_ms); // twice: no change

      const resumed = await host.pauseRound(round.id, false);
      expect(resumed?.paused_remaining_ms).toBeNull();
      expect(resumed?.ends_at).not.toBeNull();
      const left = Date.parse(resumed!.ends_at!) - Date.parse(round.started_at);
      expect(left).toBeGreaterThan(20_000); // ends_at moved on by the paused time, never back

      await host.closeRound(round.id);
      expect(await host.pauseRound(round.id, true)).toBeNull(); // only an open round can pause
      await expect(backend.hostPauseRound(creds.roomId, 'wrong', round.id, true)).rejects.toThrow();
    });

    it('rejects host actions without the right token', async () => {
      const { creds } = await newRoom();
      const other = await newRoom();
      await expect(backend.hostGetState(creds.roomId, 'wrong')).rejects.toThrow();
      await expect(backend.hostGetState(creds.roomId, other.creds.hostToken)).rejects.toThrow();
      await expect(backend.hostStartRound(creds.roomId, 'wrong', { songId: SONG_A })).rejects.toThrow();
      expect(await backend.getLatestRound(creds.roomId)).toBeNull();
    });

    it('rebuilds the whole host view from the database with just the room credentials', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Ann');
      const b = await phone(creds.code, 'Bo');
      if (!a.r.ok || !b.r.ok) throw new Error('join failed');
      const r1 = await host.startRound(SONG_A);
      await host.closeRound(r1.id);
      await host.reveal(r1.id, { note: 'first' }, [{ id: a.r.seat.playerId, score: 2, artist_hits: 1, timeline: [{ year: 2001, songId: SONG_A }] }]);
      const r2 = await host.startRound(SONG_B);
      await backend.submitAnswer(b.r.seat.seatToken, r2.id, { slot: 0, artist: 'x', lock: true });

      // Everything the host screen shows comes back from the database, with nothing but the room credentials.
      const s = await new HostSession(backend, creds).state();
      expect(s.room.id).toBe(creds.roomId);
      expect(s.room.round_no).toBe(2);
      expect(s.room.status).toBe('playing');
      expect(s.players.map((p) => p.name).sort()).toEqual(['Ann', 'Bo']);
      expect(s.players.find((p) => p.name === 'Ann')).toMatchObject({ score: 2, artist_hits: 1, timeline: [{ year: 2001, songId: SONG_A }] });
      expect(s.round).toMatchObject({ id: r2.id, status: 'open', song_id: SONG_B, round_no: 2 });
      expect(s.answers).toHaveLength(1);
      expect(s.locked_player_ids).toEqual([b.r.seat.playerId]);
      expect(s.played_this_game.sort()).toEqual([SONG_A, SONG_B]);
    });

    it('a deleted room no longer answers host calls', async () => {
      const { creds, host } = await newRoom();
      await host.deleteRoom();
      await expect(new HostSession(backend, creds).state()).rejects.toThrow();
    });

    it('lets the host kick a player: the seat is gone and the name is free again', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Kick Me');
      if (!a.r.ok) throw new Error('join failed');
      await host.kickPlayer(a.r.seat.playerId);
      expect((await host.state()).players).toHaveLength(0);
      expect(await backend.getMyState(a.r.seat.seatToken)).toBeNull();
      expect((await resumeSeat(backend, a.kv))).toBeNull();
      expect((await phone(creds.code, 'Kick Me')).r.ok).toBe(true);
    });

    (opts.skipGlobal ? it.skip : it)('resetting played songs keeps the current game songs', async () => {
      const { host } = await newRoom();
      await host.startRound(SONG_A);
      expect(await host.resetPlayed()).toBe(0);
      expect((await host.state()).played_this_game).toEqual([SONG_A]);
    });

    it('plays again: new game clears scores and timelines, keeps players, history becomes "earlier"', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Ann');
      if (!a.r.ok) throw new Error('join failed');
      const r = await host.startRound(SONG_A);
      await host.reveal(r.id, { note: 'x' }, [{ id: a.r.seat.playerId, score: 5, timeline: [{ year: 1990 }] }]);
      const room = await host.newGame();
      expect(room).toMatchObject({ game_no: 2, round_no: 0, status: 'lobby' });
      const s = await host.state();
      expect(s.players).toHaveLength(1);
      expect(s.players[0]).toMatchObject({ score: 0, timeline: [] });
      expect(s.played_this_game).toEqual([]);
      expect(s.played_earlier).toContain(SONG_A);
      expect(s.round).toBeNull(); // the old game's round, answers and locks are gone
      expect(s.answers).toEqual([]);
      expect(s.locked_player_ids).toEqual([]);
    });

    it('keeps a public view in step with changes (watchRoom)', async () => {
      const { creds, host } = await newRoom();
      let last: PublicRoomState | null = null;
      const stop = await watchRoom(backend, creds.roomId, (s) => { last = s; });
      cleanups.push(stop);
      const a = await phone(creds.code, 'Watcher');
      if (!a.r.ok) throw new Error('join failed');
      await until(() => last, (s) => s?.players.length === 1);
      const round = await host.startRound(SONG_A);
      await until(() => last, (s) => s?.round?.id === round.id);
      await backend.submitAnswer(a.r.seat.seatToken, round.id, { slot: 0, lock: true });
      await until(() => last, (s) => s?.locked.length === 1);
      await host.closeRound(round.id);
      await host.reveal(round.id, { note: 'r' });
      const done = await until(() => last, (s) => s?.round?.status === 'revealed');
      expect(done?.round?.reveal).toEqual({ note: 'r' });
      expect(await loadPublicState(backend, creds.roomId)).toMatchObject({ locked: [a.r.seat.playerId], round: { status: 'revealed' } });
    });

    it('presence alone does not bring back a seat that said goodbye; a heartbeat does', async () => {
      const { creds, host } = await newRoom();
      const a = await phone(creds.code, 'Pres');
      if (!a.r.ok) throw new Error('join failed');
      await backend.seatPing(a.r.seat.seatToken, false); // goodbye
      expect((await backend.getPlayers(creds.roomId))[0].connected).toBe(false);
      const stopMirror = await host.mirrorPresence();
      cleanups.push(stopMirror);
      // The phone is a different browser from the host, so it gets its own connection when the backend needs that.
      const phoneSide = opts.makeOther?.() ?? backend;
      const untrack = await phoneSide.trackPresence(creds.code, a.r.seat.playerId);
      cleanups.push(untrack);
      await new Promise((r) => setTimeout(r, 1500)); // let the host see the presence and push it
      expect((await backend.getPlayers(creds.roomId))[0].connected).toBe(false);
      await backend.seatPing(a.r.seat.seatToken, true); // what a returning phone does first
      const seen = await until(() => backend.getPlayers(creds.roomId), (ps) => ps[0]?.connected === true);
      expect(seen[0].connected).toBe(true);
    });

    it('phones see the host screen in presence (and the host does not count itself as a player)', async () => {
      const { creds } = await newRoom();
      const a = await phone(creds.code, 'Seer');
      if (!a.r.ok) throw new Error('join failed');
      const phoneSide = opts.makeOther?.() ?? backend;
      let hostHere: boolean | null = null;
      const untrack = await phoneSide.trackPresence(creds.code, a.r.seat.playerId, (here) => { hostHere = here; });
      cleanups.push(untrack);
      let seen: string[] = [];
      const unwatch = await backend.watchPresence(creds.code, (ids) => { seen = ids; });
      await until(async () => hostHere, (v) => v === true);
      await until(async () => seen, (ids) => ids.includes(a.r.ok ? a.r.seat.playerId : ''));
      expect(seen.every((id) => !id.startsWith('host-'))).toBe(true);
      await unwatch();
      expect(await until(async () => hostHere, (v) => v === false)).toBe(false);
    });

    it('starts and stops a phone session without errors', async () => {
      const { creds } = await newRoom();
      const a = await phone(creds.code, 'Sess');
      if (!a.r.ok) throw new Error('join failed');
      const sess = await startPhoneSession(backend, a.r.seat);
      expect((await sess.state())?.player.name).toBe('Sess');
      await sess.stop();
      expect((await backend.getPlayers(creds.roomId))[0].connected).toBe(false);
    });

    describe('typed guesses (Blitz, Snippet)', () => {
      const blitz = { maxTries: 2, lockoutMs: 0, perStage: false };
      const seatOf = async (code: string, name: string) => {
        const a = await phone(code, name);
        if (!a.r.ok) throw new Error('join failed');
        return a.r.seat;
      };

      it('reports the server time', async () => {
        const t = await backend.serverNow();
        expect(typeof t).toBe('number');
        expect(t).toBeGreaterThan(Date.UTC(2020, 0, 1));
      });

      it('stores a guess without its text in public; the host reads the text and marks it; phones see the verdict', async () => {
        const { creds, host } = await newRoom();
        const seat = await seatOf(creds.code, 'Gus');
        const round = await host.startRound(SONG_A);
        const now = await backend.serverNow();
        await host.setLive(round.id, { startAt: now - 2000, stage: 0 });
        const g = await backend.submitGuess(seat.seatToken, round.id, { text: 'Made Up Tune', elapsedMs: 1900, stage: 0, ...blitz });
        if (!g.ok) throw new Error(`guess failed: ${g.reason}`);
        expect(g.guess).toMatchObject({ try_no: 1, verdict: null, points: 0, player_id: seat.playerId });
        expect(g.guess.elapsed_ms).toBe(1900); // within 3 s of arrival: the phone's own time is kept
        expect(JSON.stringify(await backend.getGuesses(round.id))).not.toContain('Made Up Tune');
        const hostView = await host.guesses(round.id);
        expect(hostView.map((x) => x.text)).toEqual(['Made Up Tune']);
        // Waiting for the verdict: no second guess yet.
        const early = await backend.submitGuess(seat.seatToken, round.id, { text: 'again', elapsedMs: 2000, stage: 0, ...blitz });
        expect(!early.ok && early.reason).toBe('pending');
        const marked = await host.markGuess(g.guess.id, 'right', 905);
        expect(marked).toMatchObject({ verdict: 'right', points: 905 });
        expect((await backend.getGuesses(round.id))[0]).toMatchObject({ verdict: 'right', points: 905 });
        const after = await backend.submitGuess(seat.seatToken, round.id, { text: 'again', elapsedMs: 3000, stage: 0, ...blitz });
        expect(!after.ok && after.reason).toBe('already-right');
      });

      it('refuses an answer before the song has started (no guessing blind); a pass may come early', async () => {
        const { creds, host } = await newRoom();
        const seat = await seatOf(creds.code, 'Early');
        const round = await host.startRound(SONG_A);
        const none = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 0, ...blitz });
        expect(!none.ok && none.reason).toBe('not-started'); // no timing yet ("Get ready")
        await host.setLive(round.id, { startAt: (await backend.serverNow()) + 60_000, stage: 0 });
        const early = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 0, ...blitz });
        expect(!early.ok && early.reason).toBe('not-started');
        const pass = await backend.submitGuess(seat.seatToken, round.id, { text: '', elapsedMs: null, stage: 0, pass: true, maxTries: 99, lockoutMs: 0, perStage: true });
        expect(pass.ok).toBe(true);
      });

      it('replaces an answer time that does not fit the arrival time', async () => {
        const { creds, host } = await newRoom();
        const seat = await seatOf(creds.code, 'Liar');
        const round = await host.startRound(SONG_A);
        const now = await backend.serverNow();
        await host.setLive(round.id, { startAt: now - 10_000, stage: 0 });
        const g = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 100, stage: 0, ...blitz });
        if (!g.ok) throw new Error(g.reason);
        expect(g.guess.elapsed_ms).toBeGreaterThanOrEqual(9_000);
      });

      it('Blitz: two tries, then no more; a wait after each guess', async () => {
        const { creds, host } = await newRoom();
        const seat = await seatOf(creds.code, 'Tri');
        const round = await host.startRound(SONG_A);
        await host.setLive(round.id, { startAt: await backend.serverNow(), stage: 0 });
        const one = await backend.submitGuess(seat.seatToken, round.id, { text: 'a', elapsedMs: 0, stage: 0, ...blitz });
        if (!one.ok) throw new Error(one.reason);
        await host.markGuess(one.guess.id, 'wrong', 0);
        const locked = await backend.submitGuess(seat.seatToken, round.id, { text: 'b', elapsedMs: 0, stage: 0, ...blitz, lockoutMs: 600_000 });
        expect(!locked.ok && locked.reason).toBe('locked-out');
        const two = await backend.submitGuess(seat.seatToken, round.id, { text: 'b', elapsedMs: 0, stage: 0, ...blitz });
        if (!two.ok) throw new Error(two.reason);
        expect(two.guess.try_no).toBe(2);
        await host.markGuess(two.guess.id, 'wrong', 0);
        const three = await backend.submitGuess(seat.seatToken, round.id, { text: 'c', elapsedMs: 0, stage: 0, ...blitz });
        expect(!three.ok && three.reason).toBe('no-tries');
      });

      it('Snippet: one guess or pass per clip, only on the current clip; closed rounds take none', async () => {
        const { creds, host } = await newRoom();
        const seat = await seatOf(creds.code, 'Snip');
        const round = await host.startRound(SONG_A);
        const snip = { maxTries: 99, lockoutMs: 0, perStage: true };
        await host.setLive(round.id, { startAt: await backend.serverNow(), stage: 0 });
        const pass = await backend.submitGuess(seat.seatToken, round.id, { text: '', elapsedMs: null, stage: 0, pass: true, ...snip });
        if (!pass.ok) throw new Error(pass.reason);
        expect(pass.guess).toMatchObject({ verdict: 'pass', elapsed_ms: null });
        const again = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 0, ...snip });
        expect(!again.ok && again.reason).toBe('stage-done');
        const ahead = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 1, ...snip });
        expect(!ahead.ok && ahead.reason).toBe('wrong-stage');
        await host.setLive(round.id, { startAt: await backend.serverNow(), stage: 1 });
        const next = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 1, ...snip });
        if (!next.ok) throw new Error(next.reason);
        expect(next.guess).toMatchObject({ stage: 1, try_no: 2 });
        expect((await backend.getLatestRound(creds.roomId))?.live).toMatchObject({ stage: 1 });
        await host.markGuess(next.guess.id, 'wrong', 0);
        await host.closeRound(round.id);
        await host.setLive(round.id, { startAt: await backend.serverNow(), stage: 2 });
        const closed = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 2, ...snip });
        expect(!closed.ok && closed.reason).toBe('round-closed');
      });

      it('takes no guesses while the host has paused the song (round row or live pausedAt)', async () => {
        const { creds, host } = await newRoom();
        const seat = await seatOf(creds.code, 'Paws');
        const round = await host.startRound(SONG_A);
        const t0 = await backend.serverNow();
        await host.setLive(round.id, { startAt: t0, endsAt: t0 + 20_000, stage: 0, pausedAt: t0 });
        const one = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 0, ...blitz });
        expect(!one.ok && one.reason).toBe('paused');
        await host.setLive(round.id, { startAt: t0, endsAt: t0 + 20_000, stage: 0 });
        await host.pauseRound(round.id, true);
        const two = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 0, ...blitz });
        expect(!two.ok && two.reason).toBe('paused');
        await host.pauseRound(round.id, false);
        const three = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 0, ...blitz });
        expect(three.ok).toBe(true);
      });

      it('delivers guesses to watchRoom and clears them with the round', async () => {
        const { creds, host } = await newRoom();
        let last: PublicRoomState | null = null;
        cleanups.push(await watchRoom(backend, creds.roomId, (s) => { last = s; }));
        const seat = await seatOf(creds.code, 'Wat');
        const round = await host.startRound(SONG_A);
        await host.setLive(round.id, { startAt: await backend.serverNow(), stage: 0 });
        const g = await backend.submitGuess(seat.seatToken, round.id, { text: 'x', elapsedMs: 0, stage: 0, ...blitz });
        if (!g.ok) throw new Error(g.reason);
        await until(() => last, (s) => s?.guesses.length === 1);
        await host.markGuess(g.guess.id, 'right', 1000);
        await until(() => last, (s) => s?.guesses[0]?.verdict === 'right');
        await host.startRound(SONG_B);
        const fresh = await until(() => last, (s) => s?.round?.id !== round.id && !!s?.round);
        expect(fresh?.guesses).toEqual([]);
      });
    });

    if (opts.after) it('cleans up', async () => { await opts.after!(); });
  });
}
