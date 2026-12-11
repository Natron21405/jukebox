// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG, type GameSong } from '../logic';
import { createFakeBackend, memoryKV, type FakeBackend, type KV } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone } from './phone';
import { hostFromSetup } from './testHost';
import { loadSuggesters, resetSuggesters } from './names';

// Blitz and Snippet against what Closest Year already does: no typing during "Get ready", someone joining mid-song
// plays that song, and a phone that reloads mid-song keeps its typed text, its verdict and its wait. Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 12 }, (_, i) => ({
  id: `spp-${String(i + 1).padStart(3, '0')}`,
  title: `Marmalade Kite ${i + 1}`,
  artists: [`Wobble Sisters ${i + 1}`],
  featuredArtists: [],
  year: 1965 + i,
  previewUrl: `https://audio.invalid/spp-${i + 1}.m4a`,
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(15); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
const stage = (el: Element) => q(el, '[data-stage]')?.getAttribute('data-stage') ?? '(none)';
const box = (p: HTMLElement) => q<HTMLInputElement>(p, '[data-role=guess]');
const open = (p: HTMLElement) => { const i = box(p); return !!i && i.dataset.closed !== 'true'; };
const type = (p: HTMLElement, text: string) => { const i = box(p)!; i.value = text; fire(i, 'input'); };
const submit = (p: HTMLElement) => fire(q(p, '.guess-row')!, 'submit');

describe('Blitz and Snippet: the same care as Closest Year around a song', () => {
  const savedBlitz = { ...CONFIG.blitz };
  const savedSnippet = { ...CONFIG.snippet };
  const apps: Array<{ stop(): Promise<void> }> = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  beforeEach(() => {
    // A countdown long enough to try typing in it; a wait long enough to reload during it.
    Object.assign(CONFIG.blitz, { countdownMs: 700, lockoutMs: 4000 });
    Object.assign(CONFIG.snippet, { countdownMs: 700, nextClipMs: 500, windowSeconds: 30 });
    resetSuggesters();
    void loadSuggesters(async () => ({ titles: POOL.map((s) => s.title), artists: POOL.map((s) => s.artists[0]) }));
    sessionStorage.clear();
  });
  afterEach(async () => {
    Object.assign(CONFIG.blitz, savedBlitz);
    Object.assign(CONFIG.snippet, savedSnippet);
    clearInterval(ticker);
    for (const a of apps.splice(0)) await a.stop();
    document.body.replaceChildren();
    resetSuggesters();
  });

  async function joinPhone(backend: FakeBackend, code: string, name: string, kv: KV = memoryKV(), el = root()) {
    const app = await mountPhone(el, { backend, kv, initialCode: '' });
    apps.push(app);
    if (q(el, '#code')) {
      q<HTMLInputElement>(el, '#code')!.value = code;
      q<HTMLInputElement>(el, '#name')!.value = name;
      fire(q(el, 'form')!, 'submit');
    }
    await until(() => !!q(el, '[data-you]') || stage(el) !== '(none)', `${name} joined`);
    return { el, kv, app };
  }

  async function setup(mode: 'blitz' | 'snippet') {
    const backend = createFakeBackend(Date.now());
    let last = Date.now();
    ticker = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 20);
    const player: ClipPlayer = { play: async () => undefined, stop: () => undefined, onError: () => undefined };
    const hostRoot = root();
    apps.push(await mountHost(hostRoot, {
      tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/', loadPool: async () => POOL, player, rng: () => 0.5,
    }));
    hostFromSetup(hostRoot, mode === 'blitz' ? { mode, blitzSongs: 5, blitzSeconds: 30, nameTarget: 'title' } : { mode, snippetSongs: 5, nameTarget: 'title' });
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const creds = backend.hostCredsFor(code);
    const phones = [];
    for (const name of ['Ana', 'Ben']) phones.push(await joinPhone(backend, code, name));
    await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')?.disabled ?? true), 'start enabled');
    q(hostRoot, '[data-action=start]')!.click();
    await until(() => stage(hostRoot) === 'between', 'host between songs');
    const hs = () => backend.hostGetState(creds.roomId, creds.hostToken);
    const title = async () => { const id = (await hs()).round!.song_id; return POOL.find((s) => s.id === id)!.title; };
    const guesses = async () => backend.getGuesses((await hs()).round!.id);
    return { backend, hostRoot, code, phones, title, guesses };
  }

  /** "Get ready": the box is there but nothing can be typed or sent, and the server got nothing. */
  async function expectGetReady(p: HTMLElement, guesses: () => Promise<unknown[]>) {
    const i = box(p)!;
    expect(i.dataset.closed).toBe('true');
    expect(q<HTMLButtonElement>(p, '[data-action=submit-guess]')!.disabled).toBe(true);
    expect(q(p, '[data-action=submit-guess]')!.textContent).toBe('Get ready');
    i.value = 'Marmalade Kite 1'; // as if a key got through: Submit and Enter still send nothing
    submit(p);
    await sleep(50);
    expect(await guesses()).toHaveLength(0);
    i.value = '';
  }

  it('Blitz: no typing during Get ready; a late joiner plays the song; a reload keeps typed text, verdict and wait', async () => {
    const { backend, hostRoot, code, phones, title, guesses } = await setup('blitz');
    const [ana, ben] = phones;
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => phones.every((p) => q(p.el, '[data-blitz]') !== null), 'answer boxes');
    expect(q(ana.el, '[data-playing]')!.textContent).toBe('Get ready');
    await expectGetReady(ana.el, guesses);
    await until(() => open(ana.el) && open(ben.el), 'the song starts and the boxes open');

    // Cy joins with the code while the song plays: like Closest Year, Cy answers this song.
    const cy = await joinPhone(backend, code, 'Cy');
    await until(() => open(cy.el), 'late joiner can answer this song');
    await until(() => q(hostRoot, '.bz-roster [data-player=Cy]') !== null, 'host waits for the late joiner too');
    const t = await title();
    type(cy.el, t); submit(cy.el);
    await until(() => stage(cy.el) === 'got', 'late joiner got it');

    // Ana: a wrong answer, then a reload during the wait. The wait goes on where it was (it does not start again).
    type(ana.el, 'Not This One'); submit(ana.el);
    await until(() => /try again in/.test(q(ana.el, '[data-guess-status]')?.textContent ?? ''), 'Ana waits after a wrong answer');
    // Ben types half an answer and has not sent it.
    type(ben.el, 'Marmal');
    await sleep(2600);
    for (const p of [ana, ben]) { await p.app.stop(); p.el.replaceChildren(); }
    const ana2 = await joinPhone(backend, code, 'Ana', ana.kv, ana.el);
    const ben2 = await joinPhone(backend, code, 'Ben', ben.kv, ben.el);
    await until(() => q(ben2.el, '[data-blitz]') !== null && q(ana2.el, '[data-blitz]') !== null, 'answer boxes after the reload');
    expect(box(ben2.el)!.value).toBe('Marmal');
    await until(() => /try again in \d/.test(q(ana2.el, '[data-guess-status]')?.textContent ?? ''), 'Ana still waits after the reload');
    const left = Number(/try again in (\d)/.exec(q(ana2.el, '[data-guess-status]')!.textContent!)![1]);
    expect(left).toBeLessThanOrEqual(Math.ceil(CONFIG.blitz.lockoutMs / 1000) - 1);
    await until(() => open(ana2.el), 'Ana may try again', 6000);
    expect(q(ana2.el, '[data-guess-status]')!.textContent).toBe('Not it. Last try!');
    type(ana2.el, t); submit(ana2.el);
    type(ben2.el, t); submit(ben2.el);
    await until(() => stage(hostRoot) === 'reveal', 'everyone has it: reveal');
    expect(q(hostRoot, '.lb-row[data-player=Cy] [data-time]')).not.toBeNull();
    await until(() => stage(cy.el) === 'result', 'late joiner sees the result');
  }, 25_000);

  it('Snippet: no typing before a clip; a late joiner plays the song; a reload keeps typed text', async () => {
    const { backend, hostRoot, code, phones, title, guesses } = await setup('snippet');
    const [ana, ben] = phones;
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => phones.every((p) => q(p.el, '[data-snippet]') !== null), 'answer boxes');
    await expectGetReady(ana.el, guesses);
    expect(q<HTMLButtonElement>(ana.el, '[data-action=pass]')!.disabled).toBe(true);
    await until(() => open(ana.el) && open(ben.el), 'clip 1 plays and the boxes open');

    // Both pass the first clip: the next clip's beat is "Get ready" again (nothing typed blind for more points).
    for (const p of phones) q(p.el, '[data-action=pass]')!.click();
    await until(() => (q(ana.el, '[data-playing]')?.textContent ?? '').startsWith('Next clip'), 'next clip coming');
    expect(box(ana.el)!.dataset.closed).toBe('true');
    expect(q<HTMLButtonElement>(ana.el, '[data-action=pass]')!.disabled).toBe(true);
    await until(() => open(ana.el), 'clip 2 open');

    // Cy joins during clip 2 and answers it.
    const cy = await joinPhone(backend, code, 'Cy');
    await until(() => open(cy.el), 'late joiner can answer this clip');
    const t = await title();
    type(cy.el, t); submit(cy.el);
    await until(() => stage(cy.el) === 'got', 'late joiner got it');

    // Ben types without sending, then reloads: the text is still there.
    type(ben.el, 'Marmalade K');
    await ben.app.stop(); ben.el.replaceChildren();
    const ben2 = await joinPhone(backend, code, 'Ben', ben.kv, ben.el);
    await until(() => q(ben2.el, '[data-snippet]') !== null, 'answer box after the reload');
    expect(box(ben2.el)!.value).toBe('Marmalade K');
    type(ben2.el, t); submit(ben2.el);
    type(ana.el, t); submit(ana.el);
    await until(() => stage(hostRoot) === 'reveal', 'everyone has it: reveal');
    expect(q(hostRoot, '.lb-row[data-player=Cy] [data-clip="1"]')).not.toBeNull();
    await until(() => stage(cy.el) === 'result', 'late joiner sees the result');
    expect(box(ben2.el)).toBeNull();
    expect(JSON.stringify(await guesses()).includes('Marmalade')).toBe(false); // public guesses never carry the text
  }, 25_000);
});
