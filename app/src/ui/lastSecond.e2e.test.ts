// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { AnswerInput, MyState, PhoneSession, PublicRoomState, StoredSeat } from '../net';
import { createPhoneGame } from './phoneGame';

const seat: StoredSeat = { code: 'ABCD', playerId: 'p1', seatToken: 'tok', name: 'Ana' } as StoredSeat;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A phone whose round ends in a moment: the player changes the year just before the end.
describe('last-second answers on the phone', () => {
  it('freezes the screen at zero and sends the latest pick at once, without waiting for the save pause', async () => {
    const endsAt = new Date(Date.now() + 150).toISOString();
    const state: MyState = {
      player: { id: 'p1', room_id: 'r', name: 'Ana', connected: true, score: 0, artist_hits: 0, timeline: [], joined_at: '' },
      room: { id: 'r', code: 'ABCD', mode: 'closest_year', status: 'playing', game_no: 1, round_no: 1, settings: { yearMin: 1960, yearMax: 2020 }, created_at: '', updated_at: '' },
      round: { id: 'round-1', room_id: 'r', game_no: 1, round_no: 1, kind: 'normal', status: 'open', started_at: '', ends_at: endsAt, reveal: null },
      answer: null,
    };
    const sent: AnswerInput[] = [];
    const phone = { seat, state: async () => state, submit: async (_r: string, a: AnswerInput) => { sent.push(a); return { ok: true, locked: false }; }, stop: async () => undefined } as unknown as PhoneSession;
    const root = document.createElement('div');
    document.body.append(root);
    const game = createPhoneGame(root, { phone, seat });
    const pub = { room: state.room, round: state.round, players: [state.player] } as unknown as PublicRoomState;
    game.onPublic(pub);
    await wait(30);
    const slider = root.querySelector<HTMLInputElement>('[data-role=slider]')!;
    expect(slider).not.toBeNull();

    slider.value = '1987';
    slider.dispatchEvent(new Event('input', { bubbles: true })); // starts the (slow) save pause
    expect(sent).toHaveLength(0);
    await wait(250); // past the end of the round, but well inside the 400 ms save pause

    expect(slider.disabled).toBe(true); // the screen is closed to changes
    expect(sent[sent.length - 1]?.year).toBe(1987); // and the final pick was sent without waiting
    expect(sent[sent.length - 1]?.lock).toBe(false);
    game.stop();
  });
});
