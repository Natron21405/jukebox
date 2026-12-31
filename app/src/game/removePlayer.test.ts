import { describe, expect, it } from 'vitest';
import { seededRng, type GameMode, type GameSong } from '../logic';
import { HostSession, createFakeBackend, createHostRoom, joinGame, memoryKV } from '../net';
import { BlitzGame } from './blitz';
import { ClosestYearGame, finalShownOn, gamePhase, suddenDeathContenders, winnerOf } from './closestYear';
import { SnippetGame } from './snippet';
import { TimelineGame } from './timeline';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 40 }, (_, n) => ({
  id: `rm-${n}`, title: `Pebble Choir ${n}`, artists: [`Fizz Lodge ${n}`], featuredArtists: [], year: 1960 + n,
}));
const GAMES = { closest_year: ClosestYearGame, timeline: TimelineGame, blitz: BlitzGame, snippet: SnippetGame };

async function rig(mode: GameMode) {
  const base = Date.UTC(2026, 0, 1);
  const fake = createFakeBackend(base);
  const creds = await createHostRoom(fake, mode);
  const host = new HostSession(fake, creds);
  const seats = [];
  for (const name of ['Ana', 'Bo', 'Cy', 'Di']) {
    const j = await joinGame(fake, memoryKV(), { code: creds.code, name });
    if (!j.ok) throw new Error('join failed');
    await fake.seatPing(j.seat.seatToken, true);
    seats.push(j.seat);
  }
  const game = new GAMES[mode]({ session: host, pool: POOL, rng: seededRng(3), now: () => base });
  await game.begin();
  return { fake, host, game, seats, ids: seats.map((s) => s.playerId) };
}

describe.each(Object.keys(GAMES) as GameMode[])('removing a player during %s', (mode) => {
  it('mid-song: their seat goes, the song is waited out for the others only, and the reveal leaves them out', async () => {
    const { host, game, ids } = await rig(mode);
    await game.nextRound();
    await game.setPaused(true);
    await game.removePlayer(ids[3]);
    let s = await host.state();
    expect(s.players.map((p) => p.id)).toEqual(ids.slice(0, 3));
    expect(gamePhase(s)).toBe('listening'); // still paused, still the same song
    if ('expectedIds' in game) expect(game.expectedIds(s)).toEqual(ids.slice(0, 3));
    else expect(game.progress(s).expected).toBe(3);
    await game.setPaused(false);
    const rv = await game.endRound();
    expect((rv!.rows as Array<{ playerId: string }>).map((r) => r.playerId).sort()).toEqual(ids.slice(0, 3).sort());
    s = await host.state();
    expect(s.room.status).toBe('playing');
    expect((await game.nextRound()).status).toBe('started');
  });

  it('in sudden death: a removed player leaves the tie, and the last one tied wins', async () => {
    const { host, game, ids } = await rig(mode);
    await host.updateRoom({ settings: { roundsPlayed: 5, suddenDeath: ids.slice(0, 3) } });
    await game.removePlayer(ids[3]); // was not tied: nothing changes
    expect(suddenDeathContenders((await host.state()).room.settings)).toEqual(ids.slice(0, 3));
    await game.nextRound();
    await game.removePlayer(ids[0]);
    let s = await host.state();
    expect(suddenDeathContenders(s.room.settings)).toEqual([ids[1], ids[2]]);
    expect(gamePhase(s)).toBe('listening');

    // Nobody answers: still tied, and the answer screen says so. Removing one there ends the game.
    const rv = await game.endRound();
    expect(rv!.outcome).toEqual({ status: 'suddenDeath', contenders: [ids[1], ids[2]] });
    await game.removePlayer(ids[1]);
    s = await host.state();
    expect(s.room.status).toBe('over');
    expect(winnerOf(s.room.settings)?.winnerId).toBe(ids[2]);
    const shown = s.round!.reveal as { outcome: unknown; rows: Array<{ playerId: string }> };
    expect(shown.outcome).toMatchObject({ status: 'winner', winnerId: ids[2] });
    expect(shown.rows.map((r) => r.playerId)).toEqual([ids[2]]);
    expect(finalShownOn(s.room.settings)).toBe(false); // the host still presses Final results
    expect(await game.repairOutcome()).toBe(false); // reveal and room agree
  });

  it('during a tiebreak song between two: the other one wins at once', async () => {
    const { host, game, ids } = await rig(mode);
    await host.updateRoom({ settings: { roundsPlayed: 5, suddenDeath: ids.slice(0, 2) } });
    await game.nextRound();
    await game.removePlayer(ids[0]);
    const s = await host.state();
    expect(s.room.status).toBe('over');
    expect(s.round!.status).toBe('skipped');
    expect(winnerOf(s.room.settings)?.winnerId).toBe(ids[1]);
    expect(finalShownOn(s.room.settings)).toBe(true);
  });

  it('finishes a removal whose second step was lost', async () => {
    const { host, game, ids } = await rig(mode);
    await host.updateRoom({ settings: { roundsPlayed: 5, suddenDeath: ids.slice(0, 3) } });
    await host.kickPlayer(ids[0]);
    expect(await game.repairOutcome()).toBe(true);
    expect(suddenDeathContenders((await host.state()).room.settings)).toEqual([ids[1], ids[2]]);
  });
});
