import { afterEach, describe, expect, it } from 'vitest';
import {
  CONFIG, blitzLive, seededRng, snippetLive, tiebreakRows, finalStandings,
  type GameSong, type SnippetReveal, type SnippetSuddenReveal,
} from '../logic';
import {
  HostSession, createFakeBackend, createHostRoom, joinGame, memoryKV, startPhoneSession,
  type FakeBackend, type GuessRaw, type PhoneSession,
} from '../net';
import { SnippetGame } from './snippet';
import { gamePhase, suddenDeathContenders, winnerOf } from './closestYear';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 20 }, (_, n) => ({
  id: `sn-${String(n).padStart(3, '0')}`,
  title: `Marmalade Comet ${n}`,
  artists: [`Fizzwick Band ${n}`],
  featuredArtists: [],
  year: 1970 + n,
  previewUrl: `https://audio.invalid/sn-${n}.m4a`,
}));
const byId = new Map(POOL.map((s) => [s.id, s]));

interface Rig { fake: FakeBackend; host: HostSession; game: SnippetGame; phones: PhoneSession[]; tick: (ms: number) => void; now: () => number }

const open: PhoneSession[] = [];
afterEach(async () => { while (open.length) await open.pop()!.stop(); });

async function rig(settings: Record<string, unknown> = {}): Promise<Rig> {
  const start = Date.UTC(2026, 0, 1);
  const fake = createFakeBackend(start);
  const creds = await createHostRoom(fake, 'snippet', { snippetSongs: 5, ...settings });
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
  const game = new SnippetGame({ session: host, pool: POOL, rng: seededRng(5), now });
  return { fake, host, game, phones, now, tick: (ms) => { elapsed += ms; fake.advance(ms); } };
}

const snip = { maxTries: 99, lockoutMs: 0, perStage: true };
const guess = (p: PhoneSession, roundId: string, text: string, stage: number): Promise<GuessRaw> =>
  p.guess(roundId, { text, elapsedMs: 500, stage, ...snip });
const pass = (p: PhoneSession, roundId: string, stage: number): Promise<GuessRaw> =>
  p.guess(roundId, { text: '', elapsedMs: null, stage, pass: true, ...snip });
const blitzGuess = (p: PhoneSession, roundId: string, text: string, elapsedMs: number) =>
  p.guess(roundId, { text, elapsedMs, stage: 0, maxTries: CONFIG.blitz.maxTries, lockoutMs: CONFIG.blitz.lockoutMs, perStage: false });

async function songOf(r: Rig) { const s = await r.host.state(); return byId.get(s.round!.song_id)!; }
async function liveOf(r: Rig) { return snippetLive((await r.host.state()).round!.live)!; }

describe('Snippet over the fake net', () => {
  it('plays clips that grow, closes windows early, scores by clip, reveals once everyone has it', async () => {
    const r = await rig();
    await r.game.begin();
    const next = await r.game.nextRound();
    if (next.status !== 'started' || next.kind !== 'normal') throw new Error('no round');
    const live0 = await liveOf(r);
    expect(live0).toMatchObject({ stage: 0, startAt: r.now() + CONFIG.snippet.countdownMs });
    const song = await songOf(r);
    const [ana, bo, cy] = r.phones;

    r.tick(CONFIG.snippet.countdownMs + 1500); // in clip 0's window
    expect((await guess(ana, next.roundId, song.title, 0)).ok).toBe(true);
    expect((await guess(bo, next.roundId, 'Wrong Thing', 0)).ok).toBe(true);
    expect(await r.game.check()).toBeNull();
    expect((await liveOf(r)).stage).toBe(0); // Cy has not answered: the window stays open
    const again = await guess(bo, next.roundId, song.title, 0);
    expect(!again.ok && again.reason).toBe('stage-done'); // one guess per clip
    expect((await pass(cy, next.roundId, 0)).ok).toBe(true);
    await r.game.check();
    const live1 = await liveOf(r);
    expect(live1.stage).toBe(1); // everyone still in answered or passed: next clip at once
    expect(live1.startAt).toBe(r.now() + CONFIG.snippet.nextClipMs);
    expect(live1.clipEndsAt - live1.startAt).toBe(CONFIG.snippet.clipSeconds[1] * 1000);
    const late = await guess(bo, next.roundId, song.title, 0);
    expect(!late.ok && late.reason).toBe('wrong-stage');

    // Clip 1: nobody answers, the window runs out (plus the grace) -> clip 2.
    r.tick(live1.endsAt - r.now() + CONFIG.snippet.stageGraceMs);
    await r.game.check();
    expect((await liveOf(r)).stage).toBe(2);
    r.tick(CONFIG.snippet.nextClipMs + 500);
    expect((await guess(bo, next.roundId, song.title.toUpperCase(), 2)).ok).toBe(true);
    expect((await guess(cy, next.roundId, song.title, 2)).ok).toBe(true);
    const rv = (await r.game.check()) as SnippetReveal;
    expect(rv).not.toBeNull(); // everyone has it: straight to the reveal
    const by = (i: number) => rv.rows.find((x) => x.playerId === r.phones[i].seat.playerId)!;
    expect(by(0)).toMatchObject({ stage: 0, points: CONFIG.snippet.points[0] });
    expect(by(1)).toMatchObject({ stage: 2, points: CONFIG.snippet.points[2] });
    expect(by(2)).toMatchObject({ stage: 2, points: CONFIG.snippet.points[2], passes: [0] });
    const s = await r.host.state();
    expect(gamePhase(s)).toBe('reveal');
    expect(s.players.find((p) => p.id === ana.seat.playerId)!.score).toBe(CONFIG.snippet.points[0]);

    // Count it on Bo's wrong first guess: he moves to the 1-second clip.
    const boWrong = by(1).guesses.find((g) => !g.checker)!;
    const fixed = (await r.game.setGuessOverride(boWrong.id, true)) as SnippetReveal;
    expect(fixed.rows.find((x) => x.playerId === bo.seat.playerId)).toMatchObject({ stage: 0 });
    expect((await r.host.state()).players.find((p) => p.id === bo.seat.playerId)!.score).toBe(CONFIG.snippet.points[0]);
  });

  it('after the last clip the song ends; a tie for 1st plays a sudden-death song on Blitz rules', async () => {
    const r = await rig({ snippetSongs: 5 });
    await r.game.begin();
    const [ana, bo, cy] = r.phones;
    for (let n = 0; n < 5; n++) {
      const next = await r.game.nextRound();
      if (next.status !== 'started') throw new Error('no round');
      const song = await songOf(r);
      r.tick(CONFIG.snippet.countdownMs + 500);
      // Ana and Bo both get every song on the first clip; Cy never answers.
      await guess(ana, next.roundId, song.title, 0);
      await guess(bo, next.roundId, song.title, 0);
      if (n === 0) {
        // Song 1: Cy sits out; the last clip's window running out ends it.
        await r.game.check();
        for (let st = 0; st < CONFIG.snippet.clipSeconds.length; st++) {
          const live = await liveOf(r);
          r.tick(Math.max(0, live.endsAt - r.now()) + CONFIG.snippet.stageGraceMs);
          await r.game.check();
        }
      } else {
        await pass(cy, next.roundId, 0);
        await r.game.check(); // clip 1
        await pass(cy, next.roundId, 1);
        await r.game.check();
        await pass(cy, next.roundId, 2);
        await r.game.check();
        await pass(cy, next.roundId, 3);
        await r.game.check();
      }
      expect(gamePhase(await r.host.state())).toBe('reveal');
    }
    let s = await r.host.state();
    const rv = s.round!.reveal as SnippetReveal;
    expect(rv.outcome).toEqual({ status: 'suddenDeath', contenders: expect.arrayContaining([ana.seat.playerId, bo.seat.playerId]) });
    expect(suddenDeathContenders(s.room.settings)).toHaveLength(2);
    expect(s.room.status).toBe('playing');

    // The sudden-death song: Blitz timing, only Ana and Bo; Bo gets it first, Ana after.
    const sd = await r.game.nextRound();
    if (sd.status !== 'started') throw new Error('no sd round');
    expect(sd.kind).toBe('sudden_death');
    s = await r.host.state();
    expect(blitzLive(s.round!.live)).not.toBeNull();
    const song = await songOf(r);
    r.tick(CONFIG.blitz.countdownMs + 3000);
    expect((await blitzGuess(bo, sd.roundId, song.title, 3000)).ok).toBe(true);
    // Two tied and Bo has it: Ana can only be 2nd now, so the song ends at once (the places are settled).
    const sdr = (await r.game.check()) as SnippetSuddenReveal;
    expect(sdr.kind).toBe('sudden_death');
    expect(sdr.outcome).toEqual({ status: 'winner', winnerId: bo.seat.playerId, decidedBy: 'suddenDeath' });
    s = await r.host.state();
    expect(s.room.status).toBe('over');
    expect(winnerOf(s.room.settings)?.winnerId).toBe(bo.seat.playerId);
    // Sudden-death points never add to the totals; Ana is 2nd (tied on points, slower in sudden death), Cy 3rd.
    expect(s.players.find((p) => p.id === bo.seat.playerId)!.score).toBe(s.players.find((p) => p.id === ana.seat.playerId)!.score);
    const order = finalStandings('snippet', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score })), bo.seat.playerId, tiebreakRows(s.round));
    expect(order.map((x) => x.id)).toEqual([bo.seat.playerId, ana.seat.playerId, cy.seat.playerId]);
  });

  it('nobody tied gets the sudden-death song: another one', async () => {
    const r = await rig({ snippetSongs: 5 });
    await r.game.begin();
    // Jump to the end with a tie (rounds played = 5, Ana and Bo level).
    await r.host.updateRoom({ settings: { roundsPlayed: 5, suddenDeath: [r.phones[0].seat.playerId, r.phones[1].seat.playerId] } });
    const sd = await r.game.nextRound();
    if (sd.status !== 'started') throw new Error('no sd round');
    r.tick(CONFIG.blitz.countdownMs + CONFIG.snippet.suddenDeathSeconds * 1000 + CONFIG.host.closeGraceMs);
    const rv = (await r.game.check()) as SnippetSuddenReveal;
    expect(rv.outcome.status).toBe('suddenDeath');
    const s = await r.host.state();
    expect(s.room.status).toBe('playing');
    expect(suddenDeathContenders(s.room.settings)).toHaveLength(2);
    expect((await r.game.nextRound()).status).toBe('started');
    expect((await r.host.state()).round!.kind).toBe('sudden_death');
  });

  it('sudden death with three tied ends once two have it (the third is 3rd), and lasts 40 s', async () => {
    const r = await rig({ snippetSongs: 5 });
    await r.game.begin();
    const [ana, bo, cy] = r.phones;
    await r.host.updateRoom({ settings: { roundsPlayed: 5, suddenDeath: [ana.seat.playerId, bo.seat.playerId, cy.seat.playerId] } });
    const sd = await r.game.nextRound();
    if (sd.status !== 'started') throw new Error('no sd round');
    const live = blitzLive((await r.host.state()).round!.live)!;
    expect(live.endsAt - live.startAt).toBe(CONFIG.snippet.suddenDeathSeconds * 1000);
    const song = await songOf(r);
    r.tick(CONFIG.blitz.countdownMs + 2000);
    expect((await blitzGuess(cy, sd.roundId, song.title, 2000)).ok).toBe(true);
    expect(await r.game.check()).toBeNull(); // Ana and Bo still race for 2nd
    r.tick(25_000); // well past the 20 s Blitz used to give: the whole preview plays
    expect((await blitzGuess(ana, sd.roundId, song.title, 27_000)).ok).toBe(true);
    const rv = (await r.game.check()) as SnippetSuddenReveal;
    expect(rv?.outcome).toEqual({ status: 'winner', winnerId: cy.seat.playerId, decidedBy: 'suddenDeath' });
    const s = await r.host.state();
    const order = finalStandings('snippet', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score })), cy.seat.playerId, tiebreakRows(s.round));
    expect(order.map((x) => [x.id, x.rank])).toEqual([[cy.seat.playerId, 1], [ana.seat.playerId, 2], [bo.seat.playerId, 3]]);
  });

  it('Pause freezes the clip and its window; a clip cut off plays again from its start on Resume; no guesses while paused', async () => {
    const r = await rig();
    await r.game.begin();
    const next = await r.game.nextRound();
    if (next.status !== 'started') throw new Error('no round');
    r.tick(CONFIG.snippet.countdownMs + 400); // in the 1-second clip
    expect(await r.game.setPaused(true)).toBe(true);
    let s = await r.host.state();
    expect(s.round!.paused_remaining_ms).not.toBeNull();
    expect(snippetLive(s.round!.live)!.pausedAt).toBe(r.now());
    expect((await pass(r.phones[0], next.roundId, 0)).ok).toBe(false); // the server takes nothing while paused
    r.tick(60_000);
    expect(await r.game.check()).toBeNull();
    expect((await liveOf(r)).stage).toBe(0); // nothing moved on
    expect(await r.game.setPaused(false)).toBe(true);
    s = await r.host.state();
    const live = snippetLive(s.round!.live)!;
    expect(s.round!.paused_remaining_ms).toBeNull();
    expect(live.pausedAt).toBeUndefined();
    expect(live.stage).toBe(0);
    expect(live.startAt).toBe(r.now() + CONFIG.snippet.nextClipMs); // the clip plays again from its start
    expect(live.seg).toBe(1);
  });

  it('a host refresh carries on mid-song (state lives in the room)', async () => {
    const r = await rig();
    await r.game.begin();
    const next = await r.game.nextRound();
    if (next.status !== 'started') throw new Error('no round');
    r.tick(CONFIG.snippet.countdownMs + 500);
    for (const p of r.phones) await pass(p, next.roundId, 0);
    const fresh = new SnippetGame({ session: r.host, pool: POOL, rng: seededRng(9), now: r.now });
    await fresh.check();
    expect((await liveOf(r)).stage).toBe(1);
  });

  it('Count it / Reject after the last song can settle a tie for 1st (no sudden death then)', async () => {
    const r = await rig({ snippetSongs: 5 });
    await r.game.begin();
    await r.host.updateRoom({ settings: { roundsPlayed: 4 } });
    const next = await r.game.nextRound();
    if (next.status !== 'started') throw new Error('no round');
    const song = await songOf(r);
    const [ana, bo, cy] = r.phones;
    r.tick(CONFIG.snippet.countdownMs + 1500);
    const a = await guess(ana, next.roundId, song.title, 0);
    await guess(bo, next.roundId, song.title, 0);
    await pass(cy, next.roundId, 0);
    await r.game.check(); // clip 2 for Cy
    r.tick(CONFIG.snippet.nextClipMs + 500);
    await pass(cy, next.roundId, 1);
    await r.game.check();
    r.tick(CONFIG.snippet.nextClipMs + 500);
    await pass(cy, next.roundId, 2);
    await r.game.check();
    r.tick(CONFIG.snippet.nextClipMs + 500);
    await pass(cy, next.roundId, 3);
    const rv = await r.game.check();
    expect(rv?.outcome).toMatchObject({ status: 'suddenDeath' });
    expect(suddenDeathContenders((await r.host.state()).room.settings).sort()).toEqual([ana.seat.playerId, bo.seat.playerId].sort());
    if (!a.ok) throw new Error('no guess');
    // Reject Ana's answer: Bo is alone in 1st, the game is over without sudden death.
    const fixed = await r.game.setGuessOverride(a.guess.id, false);
    expect(fixed?.outcome).toEqual({ status: 'winner', winnerId: bo.seat.playerId, decidedBy: 'score' });
    const s = await r.host.state();
    expect(s.room.status).toBe('over');
    expect(suddenDeathContenders(s.room.settings)).toEqual([]);
    // Undo: tied again, sudden death is back on.
    await r.game.setGuessOverride(a.guess.id, null);
    const s2 = await r.host.state();
    expect(s2.room.status).toBe('playing');
    expect(suddenDeathContenders(s2.room.settings)).toHaveLength(2);
  });

  it('never repeats a song across two games, sudden-death songs included', async () => {
    const r = await rig({ snippetSongs: 6 });
    const ids: string[] = [];
    for (let g = 0; g < 2; g++) {
      await r.game.playAgain();
      for (let n = 0; n < 6; n++) {
        const next = await r.game.nextRound();
        if (next.status !== 'started') throw new Error(`no round: ${next.status}`);
        ids.push(next.songId);
        await r.game.skipRound();
      }
    }
    await r.host.updateRoom({ settings: { roundsPlayed: 6, suddenDeath: [r.phones[0].seat.playerId, r.phones[1].seat.playerId] } });
    const sd = await r.game.nextRound();
    if (sd.status !== 'started' || sd.kind !== 'sudden_death') throw new Error('no sudden-death round');
    ids.push(sd.songId);
    expect(new Set(ids).size).toBe(13);
  });
});
