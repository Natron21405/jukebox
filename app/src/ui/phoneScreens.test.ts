// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { CONFIG } from '../logic';
import type { AnswerInput, MyState, PhoneSession, PublicRoomState, StoredSeat } from '../net';
import { createPhoneGame } from './phoneGame';

// Made-up song and players only.
const seat = { code: 'ABCD', roomId: 'r', playerId: 'p1', seatToken: 'tok', name: 'Ana' } as StoredSeat;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const player = (id: string, name: string, score: number) => ({ id, room_id: 'r', name, connected: true, score, artist_hits: 0, timeline: [], joined_at: '' });
const room = (status: 'playing' | 'over', roundsPlayed: number) =>
  ({ id: 'r', code: 'ABCD', mode: 'closest_year' as const, status, game_no: 1, round_no: roundsPlayed, settings: { yearMin: 1960, yearMax: 2020, rounds: 5, roundsPlayed } as Record<string, unknown>, created_at: '', updated_at: '' });
const SONG = { id: 's1', title: 'Paper Lanterns', artists: ['Sparrowfield'], featuredArtists: [], year: 1991 };

function revealed(row: Record<string, unknown> | null, status: 'playing' | 'over' = 'playing'): MyState {
  const rows = row ? [{ playerId: 'p1', year: null, distance: null, yearPoints: 0, typed: '', autoMatched: false, override: null, artistHit: false, artistPoints: 0, total: 0, ...row }] : [];
  return {
    player: player('p1', 'Ana', 2),
    room: room(status, 2),
    round: { id: 'round-2', room_id: 'r', game_no: 1, round_no: 2, kind: 'normal', status: 'revealed', started_at: '', ends_at: null, reveal: { kind: 'normal', song: SONG, rows, roundsPlayed: 2, roundsTotal: 5, outcome: { status: 'continue' } } },
    answer: null,
  };
}

function mount(state: MyState, sent: AnswerInput[] = []) {
  const phone = { seat, state: async () => state, submit: async (_r: string, a: AnswerInput) => { sent.push(a); return { ok: true, locked: false }; }, stop: async () => undefined } as unknown as PhoneSession;
  const root = document.createElement('div');
  document.body.append(root);
  const game = createPhoneGame(root, { phone, seat });
  game.onPublic({ room: state.room, round: state.round, players: [state.player, player('p2', 'Ben', 5)], locked: [] } as unknown as PublicRoomState);
  return { root, game };
}

describe('phone result screens (Closest Year)', () => {
  it('artist with no year still scores: grey "No year in time", the artist row is Correct +2', async () => {
    const { root, game } = mount(revealed({ typed: 'sparrowfield', autoMatched: true, artistHit: true, artistPoints: 2, total: 2 }));
    await wait(20);
    expect(root.querySelector('[data-stage=result]')).not.toBeNull();
    expect(root.querySelector('[data-mark=year]')!.textContent).toContain('No year in time');
    expect(root.querySelector('[data-artist-hit]')!.getAttribute('data-artist-hit')).toBe('true');
    expect(root.querySelector('[data-artist-hit]')!.textContent).toContain('+2');
    expect(root.querySelector('[data-points]')!.getAttribute('data-points')).toBe('2');
    expect(root.querySelector('[data-answer-song]')!.textContent).toBe('Paper Lanterns');
    expect(root.querySelector('[data-times-up]')).toBeNull();
    expect(root.textContent).toContain('ROUND 2 / 5');
    game.stop();
  });

  it('"No answer this round" only when nothing at all was entered', async () => {
    const { root, game } = mount(revealed({}));
    await wait(20);
    expect(root.querySelector('[data-times-up]')).not.toBeNull();
    expect(root.textContent).toContain('No answer this round');
    game.stop();
  });

  it('the game ended on this round: its result first; the winner waits for the host, then "See final standings" opens the game-over screen', async () => {
    const state = revealed({ year: 1991, distance: 0, yearPoints: 5, total: 5 }, 'over');
    const { root, game } = mount(state);
    await wait(20);
    expect(root.querySelector('[data-stage=result]')).not.toBeNull();
    // The host has not shown the final results yet: no button, no winner, a note instead.
    expect(root.querySelector('[data-action=final]')).toBeNull();
    expect(root.querySelector('[data-winner]')).toBeNull();
    expect(root.textContent).toContain('The winner is coming up on the host’s screen');
    // The host shows them: the button appears.
    state.room.settings = { ...state.room.settings, finalShown: true };
    game.onPublic({ room: state.room, round: state.round, players: [state.player, player('p2', 'Ben', 5)], locked: [] } as unknown as PublicRoomState);
    await wait(20);
    root.querySelector<HTMLButtonElement>('[data-action=final]')!.click();
    expect(root.querySelector('[data-stage=over]')).not.toBeNull();
    expect(root.querySelector('[data-winner]')!.getAttribute('data-winner')).toBe('Ben');
    expect(root.textContent).toContain('3 behind Ben');
    game.stop();
  });

  it('a player with no last answer sees "That’s the last song" until the host shows the winner, then the standings', async () => {
    const state = revealed(null, 'over');
    const { root, game } = mount(state);
    await wait(20);
    expect(root.querySelector('[data-stage=finale]')).not.toBeNull();
    expect(root.querySelector('[data-winner]')).toBeNull();
    state.room.settings = { ...state.room.settings, finalShown: true };
    game.onPublic({ room: state.room, round: state.round, players: [state.player, player('p2', 'Ben', 5)], locked: [] } as unknown as PublicRoomState);
    await wait(20);
    expect(root.querySelector('[data-winner]')!.getAttribute('data-winner')).toBe('Ben');
    game.stop();
  });
});

describe('phone answer screen (Closest Year)', () => {
  const open = (endsInMs: number): MyState => ({
    player: player('p1', 'Ana', 0),
    room: room('playing', 0),
    round: { id: 'round-1', room_id: 'r', game_no: 1, round_no: 1, kind: 'normal', status: 'open', started_at: new Date(Date.now() - 1000).toISOString(), ends_at: new Date(Date.now() + endsInMs).toISOString(), reveal: null },
    answer: null,
  });

  it('Lock in waits for a year, then reads "Lock in 1989 · <artist>"', async () => {
    const { root, game } = mount(open(30_000));
    await wait(20);
    const lock = root.querySelector<HTMLButtonElement>('[data-action=lock]')!;
    expect(lock.disabled).toBe(true);
    expect(lock.textContent).toBe('Pick a year to lock in');
    expect(root.querySelector('.year-readout')!.classList.contains('untouched')).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-step="1"]')!.click();
    expect(lock.disabled).toBe(false);
    expect(lock.textContent).toBe('Lock in 1991 · no artist');
    const artist = root.querySelector<HTMLInputElement>('[data-role=artist]')!;
    artist.value = 'Sparrowfield';
    artist.dispatchEvent(new Event('input'));
    expect(lock.textContent).toBe('Lock in 1991 · Sparrowfield');
    expect(root.querySelector('[data-countdown]')!.textContent).toMatch(/^\d+$/);
    game.stop();
  });

  it('first round: the neutral start year is not an answer, so only the typed artist is sent', async () => {
    const sent: AnswerInput[] = [];
    const { root, game } = mount(open(120), sent);
    await wait(20);
    const artist = root.querySelector<HTMLInputElement>('[data-role=artist]')!;
    artist.value = 'Sparrowfield';
    artist.dispatchEvent(new Event('input'));
    await wait(200);
    const last = sent[sent.length - 1];
    expect(last.year).toBeNull();
    expect(last.artist).toBe('Sparrowfield');
    game.stop();
  });

  it('a year carried over from the last round counts: it starts lit, can be locked in, and is sent at time-up untouched', async () => {
    const sent: AnswerInput[] = [];
    let state = open(30_000);
    const phone = { seat, state: async () => state, submit: async (_r: string, a: AnswerInput) => { sent.push(a); return { ok: true, locked: false }; }, stop: async () => undefined } as unknown as PhoneSession;
    const root = document.createElement('div');
    document.body.append(root);
    const game = createPhoneGame(root, { phone, seat });
    const feed = () => game.onPublic({ room: state.room, round: state.round, players: [state.player], locked: [] } as unknown as PublicRoomState);
    feed();
    await wait(20);
    root.querySelector<HTMLButtonElement>('[data-step="1"]')!.click(); // round 1: 1991
    // Round 2 opens; the player leaves the year alone.
    state = { ...open(150), round: { ...open(150).round!, id: 'round-2', round_no: 2 } };
    feed();
    await wait(20);
    expect(root.querySelector('.year-readout')!.textContent).toBe('1991');
    expect(root.querySelector('.year-readout')!.classList.contains('untouched')).toBe(false);
    expect(root.querySelector<HTMLButtonElement>('[data-action=lock]')!.textContent).toBe('Lock in 1991 · no artist');
    await wait(250);
    const last = sent.filter((a) => a.year !== undefined).pop()!;
    expect(last.year).toBe(1991);
    game.stop();
  });

  it('at time-up with nothing entered, nothing is sent', async () => {
    const sent: AnswerInput[] = [];
    const { game } = mount(open(80), sent);
    await wait(CONFIG.yearPicker.saveDebounceMs + 100);
    expect(sent).toHaveLength(0);
    game.stop();
  });
});
