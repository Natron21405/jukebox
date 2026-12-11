import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, blitzLive, blitzPoints, finalStandings, seededRng, tiebreakRows, type BlitzReveal, type BlitzSuddenReveal, type GameSong } from '../logic';
import {
  HostSession, createFakeBackend, createHostRoom, joinGame, memoryKV, startPhoneSession,
  type FakeBackend, type GuessRaw, type PhoneSession,
} from '../net';
import { BlitzGame } from './blitz';
import { gamePhase, suddenDeathContenders, winnerOf } from './closestYear';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 20 }, (_, n) => ({
  id: `bz-${String(n).padStart(3, '0')}`,
  title: `Zibber Lantern ${n}`,
  artists: [`Plonk Choir ${n}`],
  featuredArtists: [],
  year: 1970 + n,
  previewUrl: `https://audio.invalid/bz-${n}.m4a`,
}));
const byId = new Map(POOL.map((s) => [s.id, s]));

interface Rig { fake: FakeBackend; host: HostSession; game: BlitzGame; phones: PhoneSession[]; tick: (ms: number) => void; now: () => number }

const open: PhoneSession[] = [];
afterEach(async () => { while (open.length) await open.pop()!.stop(); });

async function rig(settings: Record<string, unknown> = {}): Promise<Rig> {
  const start = Date.UTC(2026, 0, 1);
  const fake = createFakeBackend(start);
  const creds = await createHostRoom(fake, 'blitz', { blitzSongs: 5, blitzSeconds: 20, ...settings });
  const host = new HostSession(fake, creds);
  const phones: PhoneSession[] = [];
  for (const name of ['Ana', 'Bo', 'Cy']) {
    const j = await joinGame(fake, memoryKV(), { code: creds.code, name });
    if (!j.ok) throw new Error('join failed');
    const p = await startPhoneSession(fake, j.seat);
    phones.push(p); open.push(p);
  }
  let elapsed = 0;
  const now = () => start + elapsed;
  const game = new BlitzGame({ session: host, pool: POOL, rng: seededRng(3), now });
  return { fake, host, game, phones, now, tick: (ms) => { elapsed += ms; fake.advance(ms); } };
}

const guess = (p: PhoneSession, roundId: string, text: string, elapsedMs: number): Promise<GuessRaw> =>
  p.guess(roundId, { text, elapsedMs, stage: 0, maxTries: CONFIG.blitz.maxTries, lockoutMs: CONFIG.blitz.lockoutMs, perStage: false });

async function songOf(r: Rig) { const s = await r.host.state(); return byId.get(s.round!.song_id)!; }

describe('Blitz over the fake net', () => {
  it('opens a song with a countdown, marks guesses at once, ends when everyone is done, scores by time', async () => {
    const r = await rig();
    await r.game.begin();
    const next = await r.game.nextRound();
    if (next.status !== 'started') throw new Error('no round');
    const s0 = await r.host.state();
    const live = blitzLive(s0.round!.live)!;
    expect(live.startAt).toBe(r.now() + CONFIG.blitz.countdownMs);
    expect(live.endsAt - live.startAt).toBe(20_000);
    expect(s0.round!.clip_url).toBeNull(); // sound on the host: phones get no clip
    const song = await songOf(r);

    r.tick(CONFIG.blitz.countdownMs + 2_000); // 2 s into the song
    // Ana: right at 2 s.
    const a = await guess(r.phones[0], next.roundId, song.title.toLowerCase(), 2_000);
    expect(a.ok).toBe(true);
    // Bo: wrong, then (after the wait) right at 6 s.
    const b1 = await guess(r.phones[1], next.roundId, 'Something Else', 2_000);
    expect(b1.ok).toBe(true);
    expect(await r.game.check()).toBeNull();
    const pub = await r.fake.getGuesses(next.roundId);
    expect(pub.find((g) => g.player_id === r.phones[0].seat.playerId)).toMatchObject({ verdict: 'right', points: blitzPoints(2_000, 20) });
    expect(pub.find((g) => g.player_id === r.phones[1].seat.playerId)).toMatchObject({ verdict: 'wrong', points: 0 });
    const tooSoon = await guess(r.phones[1], next.roundId, song.title, 2_100);
    expect(!tooSoon.ok && tooSoon.reason).toBe('locked-out');
    r.tick(4_000);
    expect((await guess(r.phones[1], next.roundId, song.title, 6_000)).ok).toBe(true);
    // Cy: two wrong tries.
    expect((await guess(r.phones[2], next.roundId, 'nope', 6_000)).ok).toBe(true);
    await r.game.check();
    r.tick(3_000);
    expect((await guess(r.phones[2], next.roundId, 'still nope', 9_000)).ok).toBe(true);
    const reveal = await r.game.check();
    expect(reveal).not.toBeNull();
    const s1 = await r.host.state();
    expect(gamePhase(s1)).toBe('reveal');
    const rv = s1.round!.reveal as BlitzReveal;
    const row = (i: number) => rv.rows.find((x) => x.playerId === r.phones[i].seat.playerId)!;
    expect(row(0)).toMatchObject({ order: 1, rightMs: 2_000, points: blitzPoints(2_000, 20) });
    expect(row(1)).toMatchObject({ order: 2, rightMs: 6_000, points: blitzPoints(6_000, 20) });
    expect(row(2)).toMatchObject({ order: null, points: 0 });
    expect(row(2).guesses.map((g) => g.text)).toEqual(['nope', 'still nope']);
    const p = (i: number) => s1.players.find((x) => x.id === r.phones[i].seat.playerId)!;
    expect([p(0).score, p(1).score, p(2).score]).toEqual([blitzPoints(2_000, 20), blitzPoints(6_000, 20), 0]);
    expect([p(0).artist_hits, p(1).artist_hits, p(2).artist_hits]).toEqual([2_000, 6_000, 0]); // the tiebreak time

    // Count it on Cy's first try: scores at its time, and moves Cy to first.
    const counted = await r.game.setGuessOverride(row(2).guesses[0].id, true);
    expect(counted!.rows.find((x) => x.playerId === r.phones[2].seat.playerId)).toMatchObject({ points: blitzPoints(6_000, 20), rightMs: 6_000 });
    const s2 = await r.host.state();
    expect(s2.players.find((x) => x.id === r.phones[2].seat.playerId)!.score).toBe(blitzPoints(6_000, 20));
    // Undo: back to the checker.
    await r.game.setGuessOverride(row(2).guesses[0].id, null);
    expect((await r.host.state()).players.find((x) => x.id === r.phones[2].seat.playerId)!.score).toBe(0);
  });

  it('ends on time, re-stamps a late start, sends the clip to phones, plays to the end and sends a tie on points to sudden death', async () => {
    const r = await rig({ audio: 'phones', blitzSongs: 5 });
    await r.game.begin();
    for (let n = 0; n < 5; n++) {
      const next = await r.game.nextRound();
      if (next.status !== 'started') throw new Error('no round');
      const s = await r.host.state();
      expect(s.round!.clip_url).toMatch(/^https:\/\/audio\.invalid\//);
      const live = blitzLive(s.round!.live)!;
      if (n === 0) {
        // The host's audio started 400 ms late and nobody has answered: the song's start moves.
        expect(await r.game.restamp(next.roundId, live.startAt + 400)).toBe(true);
        expect(blitzLive((await r.host.state()).round!.live)!.startAt).toBe(live.startAt + 400);
        expect(await r.game.restamp(next.roundId, live.startAt + 450)).toBe(false); // close enough
      }
      const song = await songOf(r);
      r.tick(CONFIG.blitz.countdownMs + 1_100);
      // Ana and Bo get every song for the same points, but Ana is 10 ms faster.
      await guess(r.phones[0], next.roundId, song.title, 1_000);
      await guess(r.phones[1], next.roundId, song.title, 1_010);
      await r.game.check();
      expect(gamePhase(await r.host.state())).toBe('listening'); // Cy has not answered
      r.tick(19_500);
      expect(await r.game.check()).toBeNull(); // grace after time is up
      r.tick(CONFIG.host.closeGraceMs + 500);
      const rv = await r.game.check();
      expect(rv).not.toBeNull();
      if (n < 4) expect(rv!.outcome).toEqual({ status: 'continue' });
      else expect(rv!.outcome.status).toBe('suddenDeath');
    }
    const s = await r.host.state();
    const ana = s.players.find((p) => p.name === 'Ana')!, bo = s.players.find((p) => p.name === 'Bo')!;
    expect(ana.score).toBe(bo.score);
    expect(ana.artist_hits).toBeLessThan(bo.artist_hits); // a faster total time no longer wins outright
    expect(winnerOf(s.room.settings)).toBeNull();
    expect(suddenDeathContenders(s.room.settings).sort()).toEqual([ana.id, bo.id].sort());
  });

  it('writes missing live timing after a host refresh between the two writes', async () => {
    const r = await rig();
    await r.game.begin();
    const round = await r.host.startRound(POOL[0].id, { seconds: 30 });
    expect((await r.host.state()).round!.live).toBeNull();
    const fresh = new BlitzGame({ session: r.host, pool: POOL, rng: seededRng(1), now: r.now });
    await fresh.check();
    const live = blitzLive((await r.host.state()).round!.live);
    expect(live?.startAt).toBe(r.now() + CONFIG.blitz.countdownMs);
    expect(round.id).toBe((await r.host.state()).round!.id);
  });
  it('Pause freezes the song: no guesses, no time out; Resume carries on and answer times leave the pause out', async () => {
    const r = await rig();
    await r.game.begin();
    const next = await r.game.nextRound();
    if (next.status !== 'started') throw new Error('no round');
    const song = await songOf(r);
    r.tick(CONFIG.blitz.countdownMs + 4_000); // 4 s into the song
    expect(await r.game.setPaused(true)).toBe(true);
    expect(await r.game.setPaused(true)).toBe(false); // already paused
    let s = await r.host.state();
    expect(s.round!.paused_remaining_ms).not.toBeNull();
    expect(blitzLive(s.round!.live)!.pausedAt).toBe(r.now());
    const refused = await guess(r.phones[0], next.roundId, song.title, 4_000);
    expect(!refused.ok && refused.reason).toBe('paused');
    r.tick(5 * 60_000); // a long pause: the song must not time out
    expect(await r.game.check()).toBeNull();
    expect(gamePhase(await r.host.state())).toBe('listening');
    expect(await r.game.setPaused(false)).toBe(true);
    s = await r.host.state();
    const live = blitzLive(s.round!.live)!;
    expect(live.pausedAt).toBeUndefined();
    expect(r.now() - live.startAt).toBe(4_000); // carries on from 4 s
    r.tick(1_000);
    const a = await guess(r.phones[0], next.roundId, song.title, 5_000);
    if (!a.ok) throw new Error(a.reason);
    expect(a.guess.elapsed_ms).toBe(5_000);
    await r.game.check();
    expect((await r.fake.getGuesses(next.roundId)).find((g) => g.id === a.guess.id)?.points).toBe(blitzPoints(5_000, 20));
    expect(await r.game.restamp(next.roundId, live.startAt + 5_000)).toBe(false); // answered already: no re-stamp
  });

  it('Count it / Reject after the last song re-scores and changes the winner (and the tiebreak time)', async () => {
    const r = await rig({ blitzSongs: 5 });
    await r.game.begin();
    await r.host.updateRoom({ settings: { roundsPlayed: 4 } });
    const next = await r.game.nextRound();
    if (next.status !== 'started') throw new Error('no round');
    const song = await songOf(r);
    const [ana, bo, cy] = r.phones;
    r.tick(CONFIG.blitz.countdownMs + 2_000);
    const a = await guess(ana, next.roundId, song.title, 2_000);
    r.tick(3_000);
    await guess(bo, next.roundId, song.title, 5_000);
    await guess(cy, next.roundId, 'Not Even Close', 5_000);
    await r.game.check();
    r.tick(CONFIG.blitz.lockoutMs + 100);
    await guess(cy, next.roundId, 'Still Not', 9_000);
    const rv = await r.game.check();
    expect(rv?.outcome).toEqual({ status: 'winner', winnerId: ana.seat.playerId, decidedBy: 'score' });
    if (!a.ok) throw new Error('no guess');
    // Reject Ana's answer: Bo wins, Ana's points and time come off.
    const rejected = await r.game.setGuessOverride(a.guess.id, false);
    expect(rejected?.outcome).toEqual({ status: 'winner', winnerId: bo.seat.playerId, decidedBy: 'score' });
    let s = await r.host.state();
    expect(winnerOf(s.room.settings)?.winnerId).toBe(bo.seat.playerId);
    expect(s.room.status).toBe('over');
    expect(s.players.find((p) => p.id === ana.seat.playerId)).toMatchObject({ score: 0, artist_hits: 0 });
    // Undo: back to the checker, Ana wins again.
    await r.game.setGuessOverride(a.guess.id, null);
    s = await r.host.state();
    expect(winnerOf(s.room.settings)?.winnerId).toBe(ana.seat.playerId);
    expect(s.players.find((p) => p.id === ana.seat.playerId)).toMatchObject({ score: blitzPoints(2_000, 20), artist_hits: 2_000 });
  });

  it('never repeats a song across two games in the same room', async () => {
    const r = await rig({ blitzSongs: 8 });
    const ids: string[] = [];
    for (let g = 0; g < 2; g++) {
      await r.game.playAgain();
      for (let n = 0; n < 8; n++) {
        const next = await r.game.nextRound();
        if (next.status !== 'started') throw new Error(`no round: ${next.status}`);
        ids.push(next.songId);
        await r.game.skipRound();
      }
    }
    expect(new Set(ids).size).toBe(16);
  });
});

describe('Blitz sudden death over the fake net', () => {
  it('a full 0-0 tie after the last song plays a sudden-death song among the tied; its points never count', async () => {
    const r = await rig();
    await r.game.begin();
    const [ana, bo, cy] = r.phones;
    await r.host.updateRoom({ settings: { roundsPlayed: 4 } }); // jump to the last song
    const last = await r.game.nextRound();
    if (last.status !== 'started') throw new Error('no round');
    r.tick(CONFIG.blitz.countdownMs + 20_000 + CONFIG.host.closeGraceMs);
    const rv = (await r.game.check()) as BlitzReveal;
    // Nobody named it: everyone is level on points (0) and time (0), so all three play sudden death (no alphabetical winner).
    expect(rv.outcome).toEqual({ status: 'suddenDeath', contenders: expect.arrayContaining([ana.seat.playerId, bo.seat.playerId, cy.seat.playerId]) });
    let s = await r.host.state();
    expect(s.room.status).toBe('playing');
    expect(winnerOf(s.room.settings)).toBeNull();
    expect(suddenDeathContenders(s.room.settings)).toHaveLength(3);

    const sd = await r.game.nextRound();
    if (sd.status !== 'started') throw new Error('no sudden-death round');
    expect(sd.kind).toBe('sudden_death');
    s = await r.host.state();
    const live = blitzLive(s.round!.live)!;
    expect(live.endsAt - live.startAt).toBe(CONFIG.speedSuddenDeath.seconds * 1000);
    const song = await songOf(r);
    r.tick(CONFIG.blitz.countdownMs + 2_000);
    expect((await guess(bo, sd.roundId, song.title, 2_000)).ok).toBe(true);
    expect(await r.game.check()).toBeNull(); // Ana and Cy still race for 2nd
    r.tick(1_000);
    expect((await guess(cy, sd.roundId, song.title, 3_000)).ok).toBe(true);
    // Bo 1st, Cy 2nd: Ana can only be 3rd, so the song ends at once.
    const sdr = (await r.game.check()) as BlitzSuddenReveal;
    expect(sdr.kind).toBe('sudden_death');
    expect(sdr.outcome).toEqual({ status: 'winner', winnerId: bo.seat.playerId, decidedBy: 'suddenDeath' });
    s = await r.host.state();
    expect(s.room.status).toBe('over');
    expect(winnerOf(s.room.settings)).toEqual({ winnerId: bo.seat.playerId, decidedBy: 'suddenDeath', coWinners: [] });
    expect(s.players.map((p) => [p.score, p.artist_hits])).toEqual([[0, 0], [0, 0], [0, 0]]); // sudden-death points never count
    const order = finalStandings('blitz', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score, hits: p.artist_hits })), bo.seat.playerId, tiebreakRows(s.round));
    expect(order.map((x) => [x.id, x.rank])).toEqual([[bo.seat.playerId, 1], [cy.seat.playerId, 2], [ana.seat.playerId, 3]]);
  });

  it('three sudden-death songs in a row that nobody gets end the game in a tie', async () => {
    const r = await rig();
    await r.game.begin();
    const [ana, bo] = r.phones;
    await r.host.updateRoom({ settings: { roundsPlayed: 5, suddenDeath: [ana.seat.playerId, bo.seat.playerId] } });
    for (let k = 1; k <= CONFIG.suddenDeathMaxSongs; k++) {
      const sd = await r.game.nextRound();
      if (sd.status !== 'started') throw new Error('no sudden-death round');
      r.tick(CONFIG.blitz.countdownMs + CONFIG.speedSuddenDeath.seconds * 1000 + CONFIG.host.closeGraceMs);
      const rv = (await r.game.check()) as BlitzSuddenReveal;
      expect(rv.suddenNo).toBe(k);
      expect(rv.outcome.status).toBe(k < CONFIG.suddenDeathMaxSongs ? 'suddenDeath' : 'winner');
    }
    const s = await r.host.state();
    expect(s.room.status).toBe('over');
    const w = winnerOf(s.room.settings)!;
    expect(w.decidedBy).toBe('tie');
    expect([...w.coWinners].sort()).toEqual([ana.seat.playerId, bo.seat.playerId].sort());
  });

  it('only the tied players answer; nobody gets it: another sudden-death song; Count it can settle it', async () => {
    const r = await rig();
    await r.game.begin();
    const [ana, bo, cy] = r.phones;
    await r.host.updateRoom({ settings: { roundsPlayed: 5, suddenDeath: [ana.seat.playerId, bo.seat.playerId] } });
    const sd = await r.game.nextRound();
    if (sd.status !== 'started') throw new Error('no sudden-death round');
    expect(r.game.expectedIds(await r.host.state())).toEqual([ana.seat.playerId, bo.seat.playerId]);
    r.tick(CONFIG.blitz.countdownMs + 1_000);
    await guess(cy, sd.roundId, (await songOf(r)).title, 1_000); // not in it: never counts
    await guess(ana, sd.roundId, 'Wrong Thing', 1_000);
    r.tick(CONFIG.speedSuddenDeath.seconds * 1000 + CONFIG.host.closeGraceMs);
    const rv = (await r.game.check()) as BlitzSuddenReveal;
    expect(rv.outcome).toEqual({ status: 'suddenDeath', contenders: [ana.seat.playerId, bo.seat.playerId] });
    expect(rv.rows.map((x) => x.playerId)).toEqual([ana.seat.playerId, bo.seat.playerId]);
    let s = await r.host.state();
    expect(s.room.status).toBe('playing');
    expect(suddenDeathContenders(s.room.settings)).toHaveLength(2);
    // The host counts Ana's answer after all: she wins the tiebreak.
    const anaGuess = rv.rows[0].guesses[0];
    const fixed = (await r.game.setGuessOverride(anaGuess.id, true)) as BlitzSuddenReveal;
    expect(fixed.outcome).toEqual({ status: 'winner', winnerId: ana.seat.playerId, decidedBy: 'suddenDeath' });
    s = await r.host.state();
    expect(s.room.status).toBe('over');
    expect(s.players.every((p) => p.score === 0)).toBe(true);
    // Undo: still tied, so another sudden-death song comes.
    await r.game.setGuessOverride(anaGuess.id, null);
    s = await r.host.state();
    expect(s.room.status).toBe('playing');
    expect((await r.game.nextRound()).status).toBe('started');
    expect((await r.host.state()).round!.kind).toBe('sudden_death');
  });
});
