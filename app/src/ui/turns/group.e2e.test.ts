// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { memoryKV } from '../../net';
import { fakeMatchServer, matchStore } from '../../net/match/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { silentTurnSound } from './kit';
import { mountMatch } from './match';

const q = (root: ParentNode, sel: string) => root.querySelector<HTMLElement>(sel)!;
const ok = <T extends { ok: boolean }>(r: T) => { if (!r.ok) throw new Error('failed'); return r as Extract<T, { ok: true }>; };

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until<T>(f: () => T | null | undefined | false, what: string, tries = 200): Promise<T> {
  for (let i = 0; i < tries; i++) { const v = f(); if (v) return v; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}

describe('Group: who can see the scores', () => {
  afterEach(() => document.body.replaceChildren());

  it('an open Group: late friends can join for a day; once everyone has played the starter can end it', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const api = f.api;
    const c = ok(await api.create({ game: 'closest_year', kind: 'group', settings: { songs: 3 }, name: 'Priya' }));
    const sam = ok(await api.join({ code: c.code, name: 'Sam', tokens: [] }));
    for (const t of [c.token, sam.token]) {
      for (let i = 0; i < 3; i++) { const s = ok(await api.start(c.code, t)); ok(await api.answer(c.code, t, s.song.index, { year: 1990, artist: '' }, 1000)); }
    }
    const mount = async (kv = memoryKV()) => {
      const root = document.createElement('div');
      document.body.append(root);
      await mountMatch(root, { api, kv, code: c.code, pageUrl: () => 'https://example.invalid/', go: () => undefined, sound: silentTurnSound(), share: async () => 'shared' });
      return root;
    };
    // A friend with the link can still join, and is told for how long.
    const viewer = await mount();
    expect(viewer.querySelector('[data-turns=claim]')!.textContent).toContain('any time in the next 24 h');
    // Sam (not the starter): scores so far, no End button.
    const samKv = memoryKV();
    matchStore(samKv).put({ code: c.code, token: sam.token, name: 'Sam', game: 'closest_year', kind: 'group', savedAt: 0 });
    const samPage = await mount(samKv);
    expect(samPage.querySelector('[data-turns=wait]')!.textContent).toContain('Scores so far');
    expect(samPage.querySelector('[data-action=end-match]')).toBeNull();
    // Priya, who started it: End the game now.
    const kv = memoryKV();
    matchStore(kv).put({ code: c.code, token: c.token, name: 'Priya', game: 'closest_year', kind: 'group', savedAt: 0 });
    const priya = await mount(kv);
    q(priya, '[data-action=end-match]').click();
    const fin = await until(() => priya.querySelector('[data-turns=final]'), 'the final');
    expect(fin.getAttribute('data-end')).toBe('ended');
    expect(fin.textContent).toContain('You ended it once everyone had played');
  });

  it('share first: the starter sends the link before playing, and a friend can play before the starter', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const api = f.api;
    const c = ok(await api.create({ game: 'closest_year', kind: 'group', settings: { songs: 3 }, name: 'Priya' }));
    const mount = async (kv: ReturnType<typeof memoryKV>, shared: string[] = []) => {
      const root = document.createElement('div');
      document.body.append(root);
      const page = await mountMatch(root, { api, kv, code: c.code, pageUrl: () => 'https://example.invalid/', go: () => undefined, sound: silentTurnSound(), share: async (d) => { shared.push(d.text); return 'copied'; } });
      return { root, stop: () => page.stop() };
    };
    const kv = memoryKV();
    matchStore(kv).put({ code: c.code, token: c.token, name: 'Priya', game: 'closest_year', kind: 'group', savedAt: 0 });
    const shared: string[] = [];
    const priya = await mount(kv, shared);
    const first = q(priya.root, '[data-turns=send-first]');
    expect(first.textContent).toContain('Send it to your friends');
    expect(first.textContent).toContain('group chat first');
    q(priya.root, '[data-action=send]').click();
    await until(() => priya.root.querySelector('[data-turns=turn]'), 'Priya’s turn');
    expect(shared[0]).toBe('Play our One Track Mind Closest Year game with us. Tap the link to play.');
    expect(priya.root.querySelector('[data-notice]')!.textContent).toContain('Link copied');
    await priya.stop();
    // Sam joins from the link and plays all 3 before Priya has played any.
    const sam = ok(await api.join({ code: c.code, name: 'Sam', tokens: [] }));
    for (let i = 0; i < 3; i++) { const s = ok(await api.start(c.code, sam.token)); ok(await api.answer(c.code, sam.token, s.song.index, { year: 1990, artist: '' }, 1000)); }
    const samKv = memoryKV();
    matchStore(samKv).put({ code: c.code, token: sam.token, name: 'Sam', game: 'closest_year', kind: 'group', savedAt: 0 });
    const samPage = await mount(samKv);
    expect(samPage.root.querySelector('[data-turns=wait]')!.textContent).toContain('Waiting on Priya');
    await samPage.stop();
    // Priya, back later: no send step now (sent, and someone has played), straight to her turn.
    const again = await mount(kv);
    expect(again.root.querySelector('[data-turns=send-first]')).toBeNull();
    expect(again.root.querySelector('[data-turns=turn]')).not.toBeNull();
    // A fresh phone of Priya's (never sent from it): still no send step, since Sam has already played.
    const other = memoryKV();
    matchStore(other).put({ code: c.code, token: c.token, name: 'Priya', game: 'closest_year', kind: 'group', savedAt: 0 });
    const fresh = await mount(other);
    expect(fresh.root.querySelector('[data-turns=turn]')).not.toBeNull();
  });

  it('shows anyone with the link the scores, with a Left note for a removed player, and the removed player their own screen', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const api = f.api;
    // An old Group with 2 sets of 3 (from before one-set games).
    const c = ok(await api.create({ game: 'closest_year', kind: 'group', settings: { songs: 6 }, name: 'Priya' }));
    f.edit(c.code, (m) => { m.settings.sets = 2; m.settings.perSet = 3; delete m.settings.openDay; });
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
    expect(viewer.querySelector('[data-player=Leo] .tb-sub')!.textContent).toBe('Out · missed set 1');
    expect(viewer.querySelector('[data-player=Sam]')).not.toBeNull();
    expect(viewer.querySelector('#turn-name')).not.toBeNull();

    // Leo's own phone: "You're out", with the same scoreboard.
    const kv = memoryKV();
    matchStore(kv).put({ code: c.code, token: leo.token, name: 'Leo', game: 'closest_year', kind: 'group', savedAt: 0 });
    const out = await mount(kv);
    expect(out.querySelector('[data-turns=out]')).not.toBeNull();
    expect(out.querySelector('[data-player=Leo] .tb-sub')!.textContent).toBe('Out · missed set 1');
  });
});
