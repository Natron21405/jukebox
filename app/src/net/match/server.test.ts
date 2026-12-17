import { describe, expect, it } from 'vitest';
import { CONFIG } from '../../logic/config';
import type { MatchView } from '../../logic/match';
import { fakeMatchServer, type MatchApi } from './client';
import { fakeTurnSongs } from './testSongs';

const HOUR = 3_600_000;
const ok = <T extends { ok: boolean }>(r: T) => { if (!r.ok) throw new Error(`failed: ${(r as unknown as { reason: string }).reason}`); return r as Extract<T, { ok: true }>; };

async function playSet(api: MatchApi, code: string, token: string, n: number, year = 1990, artist = '') {
  let last: MatchView | null = null;
  for (let i = 0; i < n; i++) {
    const s = ok(await api.start(code, token));
    const a = ok(await api.answer(code, token, s.song.index, { year, artist }, 5000));
    expect(a.final).toBe(true);
    last = a.view;
  }
  return last!;
}

describe('turn-based server: Duel', () => {
  it('runs a 3 x 5 duel back and forth and picks a winner', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: {}, name: 'Nathan' }));
    expect(c.code).toHaveLength(CONFIG.turns.codeLength);
    expect(c.view.total).toBe(15);
    expect(c.view.me?.canPlay).toBe(true);
    // Nathan plays set 1, then has to wait.
    let v = await playSet(f.api, c.code, c.token, 5);
    expect(v.me?.next).toBe(5);
    expect(v.me?.canPlay).toBe(false);
    expect((await f.api.start(c.code, c.token)).ok).toBe(false);
    // Someone with only the link sees no songs.
    const peek = ok(await f.api.view(c.code, null));
    expect(peek.view.me).toBeNull();
    expect(peek.view.songs).toEqual([]);
    expect(peek.view.canJoin).toBe(true);
    // Sam joins (a taken name is refused), plays set 1 and goes on into set 2.
    expect((await f.api.join({ code: c.code, name: ' nathan ', tokens: [] })).ok).toBe(false);
    const s = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    expect(s.kind).toBe('new');
    f.advance(HOUR);
    v = await playSet(f.api, c.code, s.token, 5, 1960 + 5, 'The Fake Band 0');
    expect(v.openSet).toBe(2);
    expect(v.me?.canPlay).toBe(true);
    // Sam sees Nathan's answers for set 1 songs, Nathan's results are in each played song.
    expect(Object.keys(v.songs[0].results).sort()).toEqual(['p1', 'p2']);
    v = await playSet(f.api, c.code, s.token, 5);
    expect(v.me?.canPlay).toBe(false);
    // A third person is turned away.
    expect(await f.api.join({ code: c.code, name: 'Leo', tokens: [] })).toEqual({ ok: false, reason: 'full' });
    // Nathan: before he plays set 2 he cannot see Sam's set 2 answers.
    const nv = ok(await f.api.view(c.code, c.token)).view;
    expect(nv.songs.length).toBe(5);
    await playSet(f.api, c.code, c.token, 10);
    v = await playSet(f.api, c.code, s.token, 5);
    expect(v.status).toBe('over');
    expect(v.end).toBe('done');
    expect(v.winners.length).toBeGreaterThan(0);
    expect(v.songs.length).toBe(15);
  });

  it('never times out a duel: it waits, then carries on when the other player comes back', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: { sets: 2, perSet: 3 }, name: 'Nathan' }));
    const s = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    await playSet(f.api, c.code, c.token, 3, 1800);
    await playSet(f.api, c.code, s.token, 3, 1960);
    await playSet(f.api, c.code, s.token, 3, 1960); // Sam is through set 2, Nathan hasn't played it
    f.advance(30 * 24 * HOUR);
    let v = ok(await f.api.view(c.code, c.token)).view;
    expect(v.status).toBe('open');
    expect(v.sets[1].deadline).toBeNull();
    await playSet(f.api, c.code, c.token, 3, 1800);
    v = ok(await f.api.view(c.code, c.token)).view;
    expect(v.status).toBe('over');
    expect(v.end).toBe('done');
    expect(v.winners).toEqual(['p2']);
  });

  it('lets a player who lost their seat take it back by name, on an open match only', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: { sets: 1, perSet: 3 }, name: 'Nathan' }));
    const s = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    expect(await f.api.join({ code: c.code, name: 'Sam', tokens: [] })).toMatchObject({ ok: false, reason: 'full' });
    const back = ok(await f.api.join({ code: c.code, name: ' sam ', tokens: [], reclaim: true }));
    expect(back.kind).toBe('resumed');
    expect(back.token).toBe(s.token);
    expect(await f.api.join({ code: c.code, name: 'Priya', tokens: [], reclaim: true })).toMatchObject({ ok: false });
    await playSet(f.api, c.code, c.token, 3, 1960);
    await playSet(f.api, c.code, back.token, 3, 1960);
    expect(await f.api.join({ code: c.code, name: 'Sam', tokens: [], reclaim: true })).toMatchObject({ ok: false, reason: 'over' });
  });

  it('keeps a duel open for its second player however long it takes', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: {}, name: 'Nathan' }));
    await playSet(f.api, c.code, c.token, 5);
    f.advance(60 * 24 * HOUR);
    const v = ok(await f.api.view(c.code, c.token)).view;
    expect(v.status).toBe('open');
    expect(v.canJoin).toBe(true);
    ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
  });

  it('resumes a started song on the same clock and closes it as no answer once far too late', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: {}, name: 'Nathan' }));
    const a = ok(await f.api.start(c.code, c.token));
    f.advance(10_000);
    const b = ok(await f.api.start(c.code, c.token));
    expect(b.song.index).toBe(a.song.index);
    expect(b.song.elapsedMs).toBe(10_000);
    f.advance(a.song.limitMs + CONFIG.turns.lateGraceMs);
    const r = ok(await f.api.answer(c.code, c.token, 0, { year: 1960, artist: 'The Fake Band 0' }, 1000));
    expect(r.final).toBe(true);
    expect(r.points).toBe(0);
    // Answering the same song twice is refused.
    expect((await f.api.answer(c.code, c.token, 0, { year: 1960 }, 1000)).ok).toBe(false);
  });

  it('rematch keeps both seats and a running series score', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: { sets: 1, perSet: 3 }, name: 'Nathan' }));
    const s = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    await playSet(f.api, c.code, c.token, 3, 1800);
    const v = await playSet(f.api, c.code, s.token, 3, 2000);
    expect(v.status).toBe('over');
    expect(v.series).toBeNull();
    const r1 = ok(await f.api.rematch(c.code, c.token));
    const r2 = ok(await f.api.rematch(c.code, s.token));
    expect(r2.code).toBe(r1.code);
    const used = new Set(f.peek(c.code)!.songs.map((x) => x.id));
    expect(f.peek(r1.code)!.songs.some((x) => used.has(x.id))).toBe(false);
    // Sam's phone finds its seat in the rematch with the tokens it already holds.
    const back = ok(await f.api.join({ code: r1.code, name: 'whatever', tokens: [s.token] }));
    expect(back.kind).toBe('resumed');
    expect(back.view.me?.name).toBe('Sam');
    expect(back.view.series?.played).toBe(1);
    const sam = back.view.series!.rows.find((x) => x.name === 'Sam')!;
    expect(sam.wins + back.view.series!.rows.find((x) => x.name === 'Nathan')!.wins).toBeLessThanOrEqual(1);
  });
});

describe('turn-based server: Group', () => {
  it('opens the next set at the deadline, removes who did not play, and ends when fewer than 2 are left', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'group', settings: { sets: 3, perSet: 3 }, name: 'Priya' }));
    const sam = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    const leo = ok(await f.api.join({ code: c.code, name: 'Leo', tokens: [] }));
    await playSet(f.api, c.code, c.token, 3);
    await playSet(f.api, c.code, sam.token, 3);
    // Leo has not played: set 2 is not open yet.
    expect(ok(await f.api.view(c.code, c.token)).view.openSet).toBe(1);
    f.advance(24 * HOUR + 1);
    let v = ok(await f.api.view(c.code, c.token)).view;
    expect(v.openSet).toBe(2);
    expect(v.players.find((p) => p.name === 'Leo')!.outAt).toBe(1);
    expect((await f.api.start(c.code, leo.token)).ok).toBe(false);
    // A late friend can still join: they start from set 1 (and here never play, so they are out at set 2's deadline too).
    const ana = ok(await f.api.join({ code: c.code, name: 'Ana', tokens: [] }));
    expect(ok(await f.api.start(c.code, ana.token)).song.index).toBe(0);
    // Only Priya plays set 2: at its deadline the match ends with her as the winner.
    await playSet(f.api, c.code, c.token, 3);
    f.advance(24 * HOUR + 1);
    v = ok(await f.api.view(c.code, leo.token)).view;
    expect(v.status).toBe('over');
    expect(v.end).toBe('expired');
    expect(v.winners).toEqual([v.players.find((p) => p.name === 'Priya')!.id]);
    expect(v.me?.outAt).toBe(1);
  });

  it('lets a slow friend join after the first two finished set 1: they start from set 1, and set 2 waits for them', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'group', settings: { sets: 2, perSet: 3 }, name: 'Priya' }));
    const sam = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    await playSet(f.api, c.code, c.token, 3);
    await playSet(f.api, c.code, sam.token, 3);
    expect(ok(await f.api.view(c.code, null)).view.openSet).toBe(2);
    f.advance(20 * HOUR); // set 2 has 4 hours left
    const leo = ok(await f.api.join({ code: c.code, name: 'Leo', tokens: [] }));
    expect(leo.view.canJoin).toBe(true);
    // Set 2's time is stretched to a full day from when Leo joined, so he is not removed 4 hours in.
    expect(leo.view.sets[1].deadline).toBe(leo.view.now + CONFIG.turns.turnHours * HOUR);
    f.advance(10 * HOUR);
    await playSet(f.api, c.code, leo.token, 3); // he catches up on set 1
    await playSet(f.api, c.code, c.token, 3);
    await playSet(f.api, c.code, sam.token, 3);
    await playSet(f.api, c.code, leo.token, 3);
    const v = ok(await f.api.view(c.code, leo.token)).view;
    expect(v.status).toBe('over');
    expect(v.end).toBe('done');
    expect(v.players.every((p) => p.outAt === null)).toBe(true);
  });

  it('lists matches briefly for Your games, and says which are gone', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'group', settings: {}, name: 'Priya' }));
    const l = ok(await f.api.list([{ code: c.code, token: c.token }, { code: 'ABCDEFGH', token: c.token }]));
    expect(l.views).toHaveLength(1);
    expect(l.views[0].songs).toEqual([]);
    expect(l.gone).toEqual(['ABCDEFGH']);
  });

  it('refuses a game without turn rules and choices that leave too few songs', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs(8) });
    expect((await f.api.create({ game: 'closest_year', kind: 'duel', settings: {}, name: 'A' })).ok).toBe(false);
  });
});

describe('turn-based server: a song that will not play, and giving up', () => {
  it('swaps a dead song for a spare while nobody has played it, else counts it as a miss', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: {}, name: 'Nathan' }));
    const before = f.peek(c.code)!.songs.map((s) => s.id);
    const first = ok(await f.api.start(c.code, c.token));
    f.advance(5000);
    const sk = ok(await f.api.skip(c.code, c.token, first.song.index));
    if (sk.kind !== 'swapped') throw new Error('expected a swap');
    expect(sk.song.index).toBe(0);
    expect(sk.song.elapsedMs).toBe(0); // a fresh clock
    expect(sk.song.clipUrl).not.toBe(first.song.clipUrl);
    const after = f.peek(c.code)!;
    expect(after.songs[0].id).not.toBe(before[0]);
    expect(before).not.toContain(after.songs[0].id); // never a song already in the match
    expect(after.songs.slice(1).map((s) => s.id)).toEqual(before.slice(1));
    expect(after.swaps).toBe(1);
    // Skipping a song not started, or a later one, is refused.
    expect((await f.api.skip(c.code, c.token, 3)).ok).toBe(false);
    await playSet(f.api, c.code, c.token, 5);

    // Sam joins; song 1 played fine for Nathan, so Sam's skip counts as a miss (0 points) and he moves on.
    const s = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    ok(await f.api.start(c.code, s.token));
    const miss = ok(await f.api.skip(c.code, s.token, 0));
    if (miss.kind !== 'missed') throw new Error('expected a miss');
    expect(miss.points).toBe(0);
    expect(miss.view.me?.next).toBe(1);
    expect(miss.played?.index).toBe(0);
    expect(f.peek(c.code)!.swaps).toBe(1);
  });

  it('stops swapping after the cap', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: {}, name: 'Nathan' }));
    let kinds: string[] = [];
    for (let i = 0; i < CONFIG.turns.maxSwaps + 1; i++) {
      ok(await f.api.start(c.code, c.token));
      const r = ok(await f.api.skip(c.code, c.token, f.peek(c.code)!.players[0].next));
      kinds = [...kinds, r.kind];
    }
    expect(kinds).toEqual([...Array(CONFIG.turns.maxSwaps).fill('swapped'), 'missed']);
  });

  it('Duel: giving up hands the other player the win; alone, nobody wins', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'blitz', kind: 'duel', settings: {}, name: 'Nathan' }));
    const s = ok(await f.api.join({ code: c.code, name: 'Sam', tokens: [] }));
    const g = ok(await f.api.giveUp(c.code, s.token));
    expect(g.view.status).toBe('over');
    expect(g.view.end).toBe('gave-up');
    expect(g.view.winners).toEqual([c.view.me!.id]);
    expect(g.view.players.find((p) => p.name === 'Sam')?.gaveUp).toBe(true);
    expect((await f.api.giveUp(c.code, c.token)).ok).toBe(false); // already over
    // The series counts it.
    const re = ok(await f.api.rematch(c.code, c.token));
    expect(ok(await f.api.view(re.code, c.token)).view.series?.rows.find((r) => r.name === 'Nathan')?.wins).toBe(1);
    // Both come back for the rematch, the one who gave up included (their seat, not an open one).
    const samRe = ok(await f.api.view(re.code, s.token)).view;
    expect(samRe.me?.name).toBe('Sam');
    expect(samRe.players.map((p) => p.name)).toEqual(['Nathan', 'Sam']);
    expect(samRe.canJoin).toBe(false);
    expect(samRe.series?.rows.map((r) => `${r.name} ${r.wins}`)).toEqual(['Nathan 1', 'Sam 0']);
    // Asking from the side that gave up finds the same rematch.
    expect(ok(await f.api.rematch(c.code, s.token)).code).toBe(re.code);

    const solo = ok(await f.api.create({ game: 'closest_year', kind: 'duel', settings: {}, name: 'Leo' }));
    const sg = ok(await f.api.giveUp(solo.code, solo.token));
    expect(sg.view.status).toBe('over');
    expect(sg.view.winners).toEqual([]);
    expect(sg.view.canJoin).toBe(false);
  });

  it('Group: a player who gives up is out and the rest play on; the last one left wins', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const c = ok(await f.api.create({ game: 'closest_year', kind: 'group', settings: { sets: 2, perSet: 3 }, name: 'Ana' }));
    const b = ok(await f.api.join({ code: c.code, name: 'Ben', tokens: [] }));
    const d = ok(await f.api.join({ code: c.code, name: 'Cy', tokens: [] }));
    await playSet(f.api, c.code, c.token, 3);
    await playSet(f.api, c.code, b.token, 3);
    // Cy gives up mid set 1: Ana and Ben were done with it, so set 2 opens at once.
    const g = ok(await f.api.giveUp(c.code, d.token));
    expect(g.view.status).toBe('open');
    expect(g.view.me?.outAt).toBe(1);
    expect(g.view.openSet).toBe(2);
    expect((await f.api.start(c.code, d.token)).ok).toBe(false);
    // Ben gives up too: Ana is the only one left and wins.
    const g2 = ok(await f.api.giveUp(c.code, b.token));
    expect(g2.view.status).toBe('over');
    expect(g2.view.end).toBe('gave-up');
    expect(g2.view.winners).toEqual([c.view.me!.id]);
  });
});
