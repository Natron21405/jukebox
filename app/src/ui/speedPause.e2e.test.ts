// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG, blitzLive, snippetLive, type GameSong } from '../logic';
import { createFakeBackend, memoryKV, type FakeBackend } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone } from './phone';
import { hostFromSetup } from './testHost';
import { loadSuggesters, resetSuggesters } from './names';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 6 }, (_, i) => ({
  id: `spz-${String(i + 1).padStart(3, '0')}`,
  title: `Wobble Harbour ${i + 1}`,
  artists: [`Gristle Owls ${i + 1}`],
  featuredArtists: [],
  year: 1980 + i,
  previewUrl: `https://audio.invalid/spz-${i + 1}.m4a`,
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(20); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

describe('Pause and End game in Blitz and Snippet (host + 2 phones, fake network and audio)', () => {
  const savedBlitz = { ...CONFIG.blitz };
  const savedSnippet = { ...CONFIG.snippet };
  const apps: Array<{ stop(): Promise<void> }> = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  beforeEach(() => {
    CONFIG.blitz.countdownMs = 300;
    Object.assign(CONFIG.snippet, { countdownMs: 300, nextClipMs: 300 });
    resetSuggesters();
    void loadSuggesters(async () => ({ titles: POOL.map((s) => s.title), artists: POOL.map((s) => s.artists[0]) }));
  });
  afterEach(async () => {
    Object.assign(CONFIG.blitz, savedBlitz);
    Object.assign(CONFIG.snippet, savedSnippet);
    clearInterval(ticker);
    for (const a of apps.splice(0)) await a.stop();
    document.body.replaceChildren();
    resetSuggesters();
  });

  async function setup(mode: 'blitz' | 'snippet') {
    const backend: FakeBackend = createFakeBackend(Date.now());
    let last = Date.now();
    ticker = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 20); // the database clock follows real time
    const log: string[] = [];
    const player: ClipPlayer = { play: async (u) => { log.push(`play ${u}`); }, stop: () => { log.push('stop'); }, onError: () => undefined };
    const hostRoot = root();
    let ended = 0;
    apps.push(await mountHost(hostRoot, {
      tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/',
      loadPool: async () => POOL, player, rng: () => 0.5, onEnded: () => { ended++; },
    }));
    hostFromSetup(hostRoot, mode === 'blitz' ? { mode, blitzSongs: 5, blitzSeconds: 20, nameTarget: 'title' } : { mode, snippetSongs: 5, nameTarget: 'title' });
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const creds = backend.hostCredsFor(code);
    const phones: HTMLElement[] = [];
    for (const name of ['Ana', 'Ben']) {
      const r = root();
      apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '' }));
      q<HTMLInputElement>(r, '#code')!.value = code;
      q<HTMLInputElement>(r, '#name')!.value = name;
      fire(q(r, 'form')!, 'submit');
      await until(() => !!q(r, '[data-you]'), `${name} joined`);
      phones.push(r);
    }
    await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')?.disabled ?? true), 'start enabled');
    q(hostRoot, '[data-action=start]')!.click();
    await until(() => q(hostRoot, '[data-stage=between]') !== null, 'host between songs');
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening]') !== null, 'listening');
    await until(() => phones.every((p) => q(p, '[data-stage=answer]') !== null), 'answer screens');
    const live = async () => (await backend.hostGetState(creds.roomId, creds.hostToken)).round!.live;
    return { backend, log, hostRoot, phones, ended: () => ended, live };
  }

  async function pauseResumeEnd(mode: 'blitz' | 'snippet') {
    const { log, hostRoot, phones, ended, live } = await setup(mode);
    await until(() => log.some((l) => l.startsWith('play')), 'clip playing on the host');
    await sleep(150);
    q(hostRoot, '[data-action=pause]')!.click();
    await until(() => q(hostRoot, '[data-paused]') !== null, 'paused card');
    expect(log[log.length - 1]).toBe('stop'); // the music stops
    expect(q(hostRoot, '[data-paused]')!.textContent).toContain('Paused');
    expect(q<HTMLButtonElement>(hostRoot, '[data-action=pause]')!.disabled).toBe(true);
    await until(() => phones.every((p) => q(p, '[data-playing]')?.hasAttribute('data-paused') === true), 'phones show Paused');
    for (const p of phones) {
      expect(q<HTMLInputElement>(p, '[data-role=guess]')!.readOnly).toBe(true);
      expect(q(p, '[data-guess-status]')!.textContent).toContain('paused');
    }
    // Typing goes on while paused (the box keeps it), and the clock stands still.
    const shown = q(hostRoot, '[data-countdown]')!.textContent;
    const plays = log.filter((l) => l.startsWith('play')).length;
    await sleep(600);
    expect(q(hostRoot, '[data-countdown]')!.textContent).toBe(shown);
    const pausedLive = await live();
    expect((pausedLive as { pausedAt?: number }).pausedAt).toBeTypeOf('number');

    q(hostRoot, '[data-action=resume]')!.click();
    await until(() => q(hostRoot, '[data-paused]') === null, 'resumed');
    await until(() => phones.every((p) => !q(p, '[data-playing]')!.hasAttribute('data-paused')), 'phones running again');
    await until(() => log.filter((l) => l.startsWith('play')).length > plays, 'the clip plays again');
    const back = await live();
    expect((back as { pausedAt?: number }).pausedAt).toBeUndefined();
    const start = mode === 'blitz' ? blitzLive(back)!.startAt : snippetLive(back)!.startAt;
    const before = mode === 'blitz' ? blitzLive(pausedLive)!.startAt : snippetLive(pausedLive)!.startAt;
    expect(start - before).toBeGreaterThanOrEqual(500); // moved on by the pause

    // End game needs two taps; the phones are told.
    q(hostRoot, '[data-action=pause]')!.click();
    await until(() => q(hostRoot, '[data-action=end-game]') !== null, 'paused again');
    q(hostRoot, '[data-action=end-game]')!.click();
    expect(q(hostRoot, '[data-action=end-game]')!.textContent).toBe('Tap again to end');
    expect(ended()).toBe(0);
    q(hostRoot, '[data-action=end-game]')!.click();
    await until(() => ended() === 1, 'host left the ended game');
    await until(() => phones.every((p) => q(p, '[data-ended=ended]') !== null), 'phones show the host ended the game');
  }

  it('Blitz: Pause stops the music, freezes points and time everywhere; Resume carries on; End game closes the room', async () => {
    await pauseResumeEnd('blitz');
  }, 20_000);

  it('Snippet: the same', async () => {
    await pauseResumeEnd('snippet');
  }, 20_000);
});
