import { afterEach, describe, expect, it } from 'vitest';
import { seededRng, type GameSong } from '../logic';
import {
  HostSession, createFakeBackend, createHostRoom, joinGame, memoryKV, playedStore, startPhoneSession, type FakeBackend, type PhoneSession,
} from '../net';
import { ClosestYearGame, type NextRound } from './closestYear';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 12 }, (_, n) => ({
  id: `h-${String(n).padStart(2, '0')}`, title: `Pretend Tune ${n}`, artists: [`Imaginary Act ${n}`], featuredArtists: [], year: 1970 + n,
}));
const ALL = POOL.map((s) => s.id);

const open: PhoneSession[] = [];
afterEach(async () => { while (open.length) await open.pop()!.stop(); });

async function rig(pool: GameSong[] = POOL) {
  const fake: FakeBackend = createFakeBackend();
  const creds = await createHostRoom(fake, 'closest_year');
  const host = new HostSession(fake, creds);
  for (const name of ['Ana', 'Bo']) {
    const j = await joinGame(fake, memoryKV(), { code: creds.code, name });
    if (!j.ok) throw new Error('join failed');
    const p = await startPhoneSession(fake, j.seat);
    open.push(p);
  }
  const base = Date.UTC(2026, 0, 1);
  const game = new ClosestYearGame({ session: host, pool, rng: seededRng(3), now: () => base });
  return { fake, host, game };
}

/** Plays n songs in the current game (dead-clip skips: they still count as played). Returns the song ids. */
async function playSongs(game: ClosestYearGame, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r: NextRound = await game.nextRound();
    if (r.status !== 'started') throw new Error(`expected a round, got ${r.status}`);
    ids.push(r.songId);
    await game.skipRound();
  }
  return ids;
}

describe('no repeats across games on one device group', () => {
  it('two consecutive games (same room, same players) never repeat a song, and the pool then runs out', async () => {
    const { host, game } = await rig();
    await game.begin();
    const g1 = await playSongs(game, 5);
    await game.playAgain();
    expect((await host.state()).room.game_no).toBe(2);
    const g2 = await playSongs(game, 5);

    expect(new Set(g1).size).toBe(5);
    expect(g2.filter((id) => g1.includes(id))).toEqual([]);
    const s = await host.state();
    expect([...s.played_this_game].sort()).toEqual([...g2].sort());
    expect([...s.played_earlier].sort()).toEqual([...g1].sort());

    // Game 3 can only use the 2 songs nobody has heard.
    await game.playAgain();
    const g3 = await playSongs(game, 2);
    expect([...g3, ...g1, ...g2].sort()).toEqual([...ALL].sort());
    const out = await game.nextRound();
    expect(out).toEqual({ status: 'exhausted', resetWouldHelp: true });
  });

  it('keeps remembering across a lobby round trip (history lives in the database, not the page)', async () => {
    const { host, game } = await rig();
    await game.begin();
    const g1 = await playSongs(game, 3);
    await host.updateRoom({ status: 'lobby' });
    await game.playAgain();
    const g2 = await playSongs(game, 3);
    expect(g2.filter((id) => g1.includes(id))).toEqual([]);
  });
});

describe('reset played songs', () => {
  it('makes earlier games available again but never repeats a song inside the current game', async () => {
    const { host, game } = await rig();
    await game.begin();
    const g1 = await playSongs(game, 6);
    await game.playAgain();
    const g2 = await playSongs(game, 6);
    expect(await game.nextRound()).toEqual({ status: 'exhausted', resetWouldHelp: true });

    const removed = await host.resetPlayed();
    expect(removed).toBe(g1.length);
    const s = await host.state();
    expect(s.played_earlier).toEqual([]);
    expect([...s.played_this_game].sort()).toEqual([...g2].sort());

    // The 6 from this game stay out; the next 6 all come from the first game's songs.
    const more = await playSongs(game, 6);
    expect([...more].sort()).toEqual([...g1].sort());
    expect(await game.nextRound()).toEqual({ status: 'exhausted', resetWouldHelp: false });
  });
});

describe('separate hosts', () => {
  const session = async (fake: FakeBackend, kv: ReturnType<typeof memoryKV>) => new HostSession(fake, await createHostRoom(fake, 'closest_year'), playedStore(kv));

  it('one device remembers its earlier rooms; another host is not affected, not even by a reset', async () => {
    const fake = createFakeBackend();
    const mine = memoryKV(), theirs = memoryKV();
    const first = await session(fake, mine);
    await first.startRound(ALL[0]);
    await first.deleteRoom(true); // the game ended and its tab closed

    const other = await session(fake, theirs);
    await other.startRound(ALL[1]);
    expect((await other.state()).played_earlier).toEqual([]);

    const second = await session(fake, mine);
    await second.startRound(ALL[2]);
    expect(await second.state()).toMatchObject({ played_this_game: [ALL[2]], played_earlier: [ALL[0]] });

    await other.resetPlayed();
    expect((await second.state()).played_earlier).toEqual([ALL[0]]);
    await second.resetPlayed();
    expect((await second.state()).played_earlier).toEqual([]);
    expect(playedStore(mine).load()).toEqual([ALL[2]]); // this game's songs stay remembered
    expect(playedStore(theirs).load()).toEqual([ALL[1]]);
  });

  it('survives broken or blocked storage', () => {
    const kv = memoryKV();
    kv.setItem('jukebox.played', '{not json');
    expect(playedStore(kv).load()).toEqual([]);
    const blocked = playedStore({ getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }, removeItem: () => undefined });
    blocked.add('x');
    expect(blocked.load()).toEqual([]);
  });
});

describe('pool exhaustion', () => {
  it('a reset does not help when the pool is simply used up inside one game', async () => {
    const { game } = await rig(POOL.slice(0, 3));
    await game.begin();
    await playSongs(game, 3);
    expect(await game.nextRound()).toEqual({ status: 'exhausted', resetWouldHelp: false });
  });
});
