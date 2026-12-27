// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG, blitzPoints } from '../../logic';
import { memoryKV, type KV } from '../../net';
import { fakeMatchServer, matchStore, type FakeMatchServer } from '../../net/match/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { loadSuggesters, resetSuggesters } from '../names';
import { silentTurnSound } from './kit';
import { mountMatch } from './match';

/**
 * A short Blitz Duel (2 sets of 3) through the phone screens. The phones run on the fake server's clock, so answer
 * times are exact: the test moves the clock to "wait" before answering. Covers right, wrong then right (with the wait),
 * out of tries, a reload that gives up once the time is gone, and a reload mid-song that keeps the earlier try.
 */
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until<T>(f: () => T | null | undefined | false, what: string, tries = 400): Promise<T> {
  for (let i = 0; i < tries; i++) { const v = f(); if (v) return v; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel);
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

interface Phone { root: HTMLElement; kv: KV; sound: string[]; stop?: () => Promise<void> }
function phone(): Phone {
  const root = document.createElement('div');
  document.body.append(root);
  return { root, kv: memoryKV(), sound: [] };
}

async function open(p: Phone, f: FakeMatchServer, code: string) {
  await p.stop?.();
  const page = await mountMatch(p.root, {
    api: f.api, kv: p.kv, code, pageUrl: () => 'https://example.invalid/game/', go: () => undefined,
    sound: silentTurnSound(f.now, p.sound), now: f.now, share: async () => 'shared',
  });
  p.stop = () => page.stop();
}

/** The answer box, once the sound has started and it takes a try. */
const ready = (p: Phone) => until(() => {
  const i = q<HTMLInputElement>(p.root, '[data-stage=answer] [data-role=guess]');
  return i && i.dataset.closed !== 'true' && !i.closest('.locked') && i;
}, 'the answer box');

async function guess(p: Phone, text: string) {
  const i = await ready(p);
  i.value = text; fire(i, 'input');
  fire(q(p.root, '.guess-row')!, 'submit');
}

const titleOf = (f: FakeMatchServer, code: string, index: number) => f.peek(code)!.songs[index].title;

async function next(p: Phone) {
  (await until(() => q<HTMLButtonElement>(p.root, '[data-stage=result] [data-action=next]'), 'the result')).click();
}
async function playSet(p: Phone) {
  (await until(() => q<HTMLButtonElement>(p.root, '[data-action=play-set]'), 'Play')).click();
}

describe('Blitz Duel through the phone screens', () => {
  beforeEach(() => {
    resetSuggesters();
    void loadSuggesters(async () => ({ titles: fakeTurnSongs().map((s) => s.title), artists: fakeTurnSongs().map((s) => s.artists[0]) }));
  });
  afterEach(() => { document.body.replaceChildren(); resetSuggesters(); });

  it('plays 2 sets of 3: tries, waits, ghost race, reloads, final', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    // An old match with 2 sets of 3 (new games are one set): these screens still have to play them through.
    const c = await f.api.create({ game: 'blitz', kind: 'duel', settings: { songs: 6, blitzSeconds: 20 }, name: 'Nathan' });
    if (c.ok) f.edit(c.code, (m) => { m.settings.sets = 2; m.settings.perSet = 3; });
    if (!c.ok) throw new Error(c.reason);
    const code = c.code;
    const nathan = phone();
    const sam = phone();
    matchStore(nathan.kv).put({ code, token: c.token, name: 'Nathan', game: 'blitz', kind: 'duel', savedAt: f.now() });

    // ---- Nathan, set 1
    await open(nathan, f, code);
    await playSet(nathan);
    // Song 1: right after 4 s. The clip starts 1.5 s into the preview; suggestions show under the box.
    await ready(nathan);
    expect(nathan.sound.some((l) => l.startsWith('segment https://example.invalid/clip/') && l.endsWith(`+${CONFIG.blitz.clipStartSeconds}`))).toBe(true);
    expect(q(nathan.root, '[data-points-now]')!.textContent).toBe(`Up to ${CONFIG.blitz.maxPoints} points`);
    const box = await ready(nathan);
    box.value = titleOf(f, code, 0).slice(0, 8); fire(box, 'input');
    await until(() => nathan.root.querySelectorAll('[data-suggestion]').length > 0, 'suggestions');
    f.advance(4000);
    await guess(nathan, titleOf(f, code, 0));
    await until(() => q(nathan.root, '[data-stage=result]'), 'result 1');
    expect(q(nathan.root, '[data-right-ms]')!.getAttribute('data-right-ms')).toBe('4000');
    expect(q(nathan.root, '[data-state-word]')!.textContent).toBe('Song result');
    expect(nathan.root.textContent).toContain(`+${blitzPoints(4000, 20)}`);
    expect(q(nathan.root, '.apple-credit')).not.toBeNull();
    expect(q(nathan.root, '[data-other=Sam]')).toBeNull(); // nobody else yet
    await next(nathan);

    // Song 2: a miss, the wait, then right.
    await guess(nathan, 'Glass Canyon Nowhere');
    await until(() => /try again in/.test(q(nathan.root, '[data-guess-status]')!.textContent ?? ''), 'the wait');
    // Typing goes on during the wait; only sending is off.
    const waiting = q<HTMLInputElement>(nathan.root, '[data-role=guess]')!;
    expect(waiting.dataset.closed).toBe('');
    waiting.value = 'Half an ans'; fire(waiting, 'input');
    expect(q<HTMLButtonElement>(nathan.root, '[data-action=submit-guess]')!.disabled).toBe(true);
    f.advance(CONFIG.blitz.lockoutMs + 100);
    await ready(nathan);
    expect(q(nathan.root, '[data-guess-status]')!.textContent).toBe('Not it. Last try!');
    expect(waiting.value).toBe('Half an ans'); // still there, ready to finish and send
    await guess(nathan, titleOf(f, code, 1));
    await until(() => q(nathan.root, '[data-stage=result]'), 'result 2');
    expect(nathan.root.querySelectorAll('[data-mark=wrong]').length).toBe(1);
    expect(nathan.root.querySelectorAll('[data-mark=right]').length).toBe(1);
    await next(nathan);

    // Song 3: out of tries.
    await guess(nathan, 'Not It One');
    await until(() => /try again in/.test(q(nathan.root, '[data-guess-status]')!.textContent ?? ''), 'the wait');
    f.advance(CONFIG.blitz.lockoutMs + 100);
    await until(() => q(nathan.root, '[data-guess-status]')?.textContent === 'Not it. Last try!', 'the last try');
    await guess(nathan, 'Not It Two');
    await until(() => q(nathan.root, '[data-stage=result]'), 'result 3');
    expect(nathan.root.querySelectorAll('[data-mark=wrong]').length).toBe(2);
    expect(q(nathan.root, '[data-right-ms]')!.getAttribute('data-right-ms')).toBe('');
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=next]'), 'next')).click();
    await until(() => q(nathan.root, '[data-turns=set-done]'), 'Nathan set 1 done');

    // ---- Sam takes the seat, set 1
    const s = await f.api.join({ code, name: 'Sam', tokens: [] });
    if (!s.ok) throw new Error(s.reason);
    matchStore(sam.kv).put({ code, token: s.token, name: 'Sam', game: 'blitz', kind: 'duel', savedAt: f.now() });
    await open(sam, f, code);
    await playSet(sam);
    await ready(sam);
    f.advance(2500);
    await guess(sam, titleOf(f, code, 0));
    await until(() => q(sam.root, '[data-stage=result]'), 'Sam result 1');
    // The ghost race: Nathan's time on this song, slower than Sam's.
    const other = q(sam.root, '[data-other=Nathan]')!;
    expect(other.textContent).toContain('4.0 s');
    expect(other.textContent).toContain('slower');
    await next(sam);
    await guess(sam, titleOf(f, code, 1));
    await until(() => q(sam.root, '[data-stage=result]'), 'Sam result 2');
    expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('slower');
    await next(sam);
    // Song 3: Sam leaves mid-song and comes back once the time is gone: the phone gives up for him.
    await ready(sam);
    await sam.stop?.();
    f.advance(25_000);
    await open(sam, f, code);
    (await until(() => q<HTMLButtonElement>(sam.root, '[data-action=play-set]'), 'Carry on')).click();
    await until(() => q(sam.root, '[data-stage=result]'), 'Sam result 3');
    expect(q(sam.root, '[data-mark=none]')).not.toBeNull();
    expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('missed');
    await next(sam);
    await until(() => q(sam.root, '[data-turns=set-done]'), 'Sam set 1 done');

    // ---- Sam, set 2: Nathan has not played these yet.
    await playSet(sam);
    for (let i = 3; i < 6; i++) {
      if (i === 3) {
        // Typed but never sent: just before the time runs out, the phone sends it (the marked suggestion).
        const b = await ready(sam);
        b.value = titleOf(f, code, i); fire(b, 'input');
        f.advance(20_000 - CONFIG.guessing.autoSendMs + 50);
        await until(() => q(sam.root, '[data-stage=result]'), 'Sam song 3 sent by itself', 2000);
        expect(q(sam.root, '[data-mark=right]')).not.toBeNull();
        expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('hasn’t played it yet');
        await next(sam);
        continue;
      }
      await guess(sam, titleOf(f, code, i));
      await until(() => q(sam.root, '[data-stage=result]'), `Sam song ${i}`);
      expect(q(sam.root, '[data-other=Nathan]')!.textContent).toContain('hasn’t played it yet');
      await next(sam);
    }
    await until(() => q(sam.root, '[data-turns=set-done]'), 'Sam set 2 done');

    // ---- Nathan, set 2: one miss, a reload, and the second try still counts as his last.
    await open(nathan, f, code);
    await playSet(nathan);
    await guess(nathan, 'Glass Canyon Nowhere');
    await until(() => /try again in/.test(q(nathan.root, '[data-guess-status]')!.textContent ?? ''), 'the wait');
    await nathan.stop?.();
    f.advance(5000);
    await open(nathan, f, code);
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=play-set]'), 'Carry on')).click();
    await ready(nathan);
    expect(q(nathan.root, '[data-guess-status]')!.textContent).toBe('Not it. Last try!');
    expect(nathan.sound[nathan.sound.length - 1]).toMatch(/\+6\.5$/); // the clip picks up where the song had got to
    await guess(nathan, titleOf(f, code, 3));
    await until(() => q(nathan.root, '[data-stage=result]'), 'Nathan song 4');
    expect(q(nathan.root, '[data-right-ms]')!.getAttribute('data-right-ms')).toBe('5000');
    expect(nathan.root.querySelectorAll('[data-mark=wrong]').length).toBe(1);
    await next(nathan);
    for (let i = 4; i < 6; i++) {
      await guess(nathan, titleOf(f, code, i));
      await until(() => q(nathan.root, '[data-stage=result]'), `Nathan song ${i}`);
      await next(nathan);
    }
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=see-final]'), 'See the final')).click();
    const fin = await until(() => q(nathan.root, '[data-turns=final]'), 'the final');
    expect(fin.getAttribute('data-end')).toBe('done');
    const songs = nathan.root.querySelectorAll('.tb-songs .tb-song');
    expect(songs.length).toBe(6);
    expect(songs[0].textContent).toContain('Nathan 4.0 s · +');
    expect(songs[2].textContent).toContain('Nathan missed · +0');
    expect(songs[2].textContent).toContain('Sam missed · +0');
    const m = f.peek(code)!;
    const [pn, ps] = m.players;
    expect(m.winners).toEqual([pn.score > ps.score ? pn.id : ps.id]);
    expect(pn.data).toEqual({ timeMs: 4000 + 3100 + 5000 + 0 + 0, fastMs: 0, named: 5 }); // the tie-break is the fastest right answer
    await nathan.stop?.();
  });
});
