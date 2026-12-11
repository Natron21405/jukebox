// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { memoryKV } from '../../net';
import { fakeMatchServer, matchStore } from '../../net/match/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { silentTurnSound } from './kit';
import { mountMatch } from './match';

const ok = <T extends { ok: boolean }>(r: T) => { if (!r.ok) throw new Error('failed'); return r as Extract<T, { ok: true }>; };

describe('Group: who can see the scores', () => {
  afterEach(() => document.body.replaceChildren());

  it('shows anyone with the link the scores, with a Left note for a removed player, and the removed player their own screen', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const api = f.api;
    const c = ok(await api.create({ game: 'closest_year', kind: 'group', settings: { sets: 2, perSet: 3 }, name: 'Priya' }));
    const sam = ok(await api.join({ code: c.code, name: 'Sam', tokens: [] }));
    const leo = ok(await api.join({ code: c.code, name: 'Leo', tokens: [] }));
    for (const t of [c.token, sam.token]) {
      for (let i = 0; i < 3; i++) { const s = ok(await api.start(c.code, t)); ok(await api.answer(c.code, t, s.song.index, { year: 1990, artist: '' }, 1000)); }
    }
    f.advance(25 * 3_600_000); // set 1 runs out: Leo is removed, set 2 opens

    const mount = async (kv = memoryKV()) => {
      const root = document.createElement('div');
      document.body.append(root);
      await mountMatch(root, { api, kv, code: c.code, pageUrl: () => 'https://example.invalid/', go: () => undefined, sound: silentTurnSound(), share: async () => 'shared' });
      return root;
    };
    // Someone who only has the link: no seat, but the scores.
    const viewer = await mount();
    expect(viewer.querySelector('[data-turns=claim]')!.textContent).toContain('you start from set 1 and catch up'); // late friends can still join
    expect(viewer.querySelector('[data-player=Leo] .tb-sub')!.textContent).toBe('Left · missed set 1');
    expect(viewer.querySelector('[data-player=Sam]')).not.toBeNull();
    expect(viewer.querySelector('#turn-name')).not.toBeNull();

    // Leo's own phone: "You're out", with the same scoreboard.
    const kv = memoryKV();
    matchStore(kv).put({ code: c.code, token: leo.token, name: 'Leo', game: 'closest_year', kind: 'group', savedAt: 0 });
    const out = await mount(kv);
    expect(out.querySelector('[data-turns=out]')).not.toBeNull();
    expect(out.querySelector('[data-player=Leo] .tb-sub')!.textContent).toBe('Left · missed set 1');
  });
});
