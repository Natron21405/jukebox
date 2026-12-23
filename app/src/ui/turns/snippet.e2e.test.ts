// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG } from '../../logic';
import { memoryKV, type KV } from '../../net';
import { fakeMatchServer, matchStore, type FakeMatchServer } from '../../net/match/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { loadSuggesters, resetSuggesters } from '../names';
import { silentTurnSound } from './kit';
import { mountMatch } from './match';

/**
 * A short Snippet Duel (2 sets of 3) through the phone screens: guesses on different clips, passes, a wrong guess, a
 * reload mid-song that carries on from the next clip, a song missed on every clip, and the other player's clip on
 * each result. The countdown and the pause between clips are set to 0 so the test does not wait for them.
 */
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until<T>(f: () => T | null | undefined | false, what: string, tries = 400): Promise<T> {
  for (let i = 0; i < tries; i++) { const v = f(); if (v) return v; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel);

interface Phone { root: HTMLElement; kv: KV; stop?: () => Promise<void> }
function phone(): Phone {
  const root = document.createElement('div');
  document.body.append(root);
  return { root, kv: memoryKV() };
}

async function open(p: Phone, f: FakeMatchServer, code: string) {
  await p.stop?.();
  const page = await mountMatch(p.root, {
    api: f.api, kv: p.kv, code, pageUrl: () => 'https://example.invalid/game/', go: () => undefined,
    sound: silentTurnSound(), share: async () => 'shared',
  });
  p.stop = () => page.stop();
}

/** Wait until clip `stage` is open for answers. */
async function live(p: Phone, stage: number) {
  await until(() => q(p.root, `[data-stage=answer] [data-step="${stage}"].on`) && !q<HTMLButtonElement>(p.root, '[data-action=pass]')!.disabled, `clip ${stage}`);
}
async function guess(p: Phone, stage: number, text: string) {
  await live(p, stage);
  const input = q<HTMLInputElement>(p.root, '[data-role=guess]')!;
  input.value = text; input.dispatchEvent(new Event('input'));
  const submit = q<HTMLButtonElement>(p.root, '[data-action=submit-guess]')!;
  expect(submit.disabled).toBe(false);
  submit.click();
}
async function pass(p: Phone, stage: number) {
  await live(p, stage);
  q<HTMLButtonElement>(p.root, '[data-action=pass]')!.click();
}
async function next(p: Phone) {
  (await until(() => q<HTMLButtonElement>(p.root, '[data-stage=result] [data-action=next]'), 'the result')).click();
}
async function play(p: Phone) {
  (await until(() => q<HTMLButtonElement>(p.root, '[data-action=play-set]'), 'Play')).click();
}
const gotOn = (p: Phone) => q(p.root, '[data-stage=result] [data-got]')!.getAttribute('data-got');

describe('Snippet Duel through the phone screens', () => {
  const saved = { countdownMs: CONFIG.snippet.countdownMs, nextClipMs: CONFIG.snippet.nextClipMs };
  beforeAll(async () => {
    CONFIG.snippet.countdownMs = 0;
    CONFIG.snippet.nextClipMs = 0;
    await loadSuggesters(async () => ({ titles: ['Paper Lantern 1'], artists: ['The Fake Band 1'] }));
  });
  afterAll(() => { Object.assign(CONFIG.snippet, saved); resetSuggesters(); });
  afterEach(() => document.body.replaceChildren());

  it('plays 2 sets of 3 with clips, passes, a reload mid-song and the other player’s clip on each result', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    // An old match with 2 sets of 3 (new games are one set): these screens still have to play them through.
    const c = await f.api.create({ game: 'snippet', kind: 'duel', settings: { songs: 6 }, name: 'Nathan' });
    if (c.ok) f.edit(c.code, (m) => { m.settings.sets = 2; m.settings.perSet = 3; });
    if (!c.ok) throw new Error(c.reason);
    const code = c.code;
    const title = (i: number) => f.peek(code)!.songs[i].title;
    const nathan = phone();
    const sam = phone();
    matchStore(nathan.kv).put({ code, token: c.token, name: 'Nathan', game: 'snippet', kind: 'duel', savedAt: f.now() });

    // Nathan, set 1: the 1-second clip; pass then the 3-second clip; wrong, reload, then passes to the end (missed).
    await open(nathan, f, code);
    await play(nathan);
    await guess(nathan, 0, title(0).toLowerCase());
    await until(() => q(nathan.root, '[data-stage=result]'), 'result 1');
    expect(gotOn(nathan)).toBe('0');
    expect(q(nathan.root, '[data-other=Sam]')).toBeNull(); // nobody else yet
    await next(nathan);
    await pass(nathan, 0);
    await guess(nathan, 1, title(1));
    await until(() => q(nathan.root, '[data-stage=result]'), 'result 2');
    expect(gotOn(nathan)).toBe('1');
    expect(q(nathan.root, '[data-try="0"]')!.textContent).toContain('Passed');
    await next(nathan);
    await guess(nathan, 0, 'Not The Song At All');
    await live(nathan, 1);
    expect(q(nathan.root, '[data-guess-status]')!.textContent).toContain('Not it');
    // Reload: the song carries on from the 3-second clip.
    await open(nathan, f, code);
    expect(q(nathan.root, '[data-turns=turn]')!.textContent).toContain('Carry on');
    await play(nathan);
    await live(nathan, 1);
    expect(q(nathan.root, '[data-step="0"]')!.classList.contains('done')).toBe(true);
    await pass(nathan, 1);
    await pass(nathan, 2);
    await pass(nathan, 3);
    await until(() => q(nathan.root, '[data-stage=result]'), 'result 3');
    expect(gotOn(nathan)).toBe('missed');
    expect(q(nathan.root, '[data-stage=result]')!.textContent).toContain('+0 this song');
    await next(nathan);
    await until(() => q(nathan.root, '[data-turns=set-done]'), 'Nathan set 1 done');

    let m = f.peek(code)!;
    expect(m.players[0].score).toBe(CONFIG.snippet.points[0] + CONFIG.snippet.points[1]);
    expect(m.players[0].data).toMatchObject({ stages: 0 + 1 + CONFIG.snippet.clipSeconds.length });
    expect(typeof (m.players[0].data as { timeMs: unknown }).timeMs).toBe('number'); // the tie-break (the test clock stands still)

    // Sam joins and plays both sets, seeing Nathan's clip on each set-1 song.
    await open(sam, f, code);
    const sn = q<HTMLInputElement>(sam.root, '#turn-name')!;
    sn.value = 'Sam'; sn.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>(sam.root, '[data-action=join-match]')!.click();
    await play(sam);
    await guess(sam, 0, 'wrong');
    await guess(sam, 1, title(0));
    await until(() => q(sam.root, '[data-stage=result]'), 'Sam result 1');
    expect(gotOn(sam)).toBe('1');
    expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('1‑second clip');
    await next(sam);
    await guess(sam, 0, title(1));
    await until(() => q(sam.root, '[data-stage=result]'), 'Sam result 2');
    expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('3‑second clip');
    await next(sam);
    await guess(sam, 0, title(2));
    await until(() => q(sam.root, '[data-stage=result]'), 'Sam result 3');
    expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('missed');
    await next(sam);
    await until(() => q(sam.root, '[data-turns=set-done]'), 'Sam set 1 done');
    await play(sam);
    for (let i = 3; i < 6; i++) {
      await guess(sam, 0, title(i));
      await until(() => q(sam.root, '[data-stage=result]'), `Sam result ${i + 1}`);
      expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('hasn’t played it yet');
      await next(sam);
    }
    await until(() => q(sam.root, '[data-turns=set-done]'), 'Sam set 2 done');

    // Nathan, set 2: three on the 1-second clip; then the final for both.
    await open(nathan, f, code);
    await play(nathan);
    for (let i = 3; i < 6; i++) {
      await guess(nathan, 0, title(i));
      await until(() => q(nathan.root, '[data-stage=result]'), `Nathan result ${i + 1}`);
      expect(q(nathan.root, '[data-other=Sam]')!.textContent).toContain('1‑second clip');
      await next(nathan);
    }
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=see-final]'), 'See the final')).click();
    expect(q(nathan.root, '[data-turns=final]')!.getAttribute('data-end')).toBe('done');
    m = f.peek(code)!;
    const [n, s] = m.players;
    expect(n.score).toBe(1000 + 700 + 0 + 3000);
    expect(s.score).toBe(700 + 1000 + 1000 + 3000);
    expect(m.winners).toEqual([s.id]);
    const songs = q(nathan.root, '.tb-songs')!;
    expect(songs.querySelectorAll('.tb-song').length).toBe(6);
    expect(songs.textContent).toContain('Nathan missed');
    expect(songs.textContent).toContain('Sam 3s · +700');
    await nathan.stop?.();
    await sam.stop?.();
  });
});
