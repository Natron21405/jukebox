// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG, blitzLive, snippetLive, type GameSong } from '../logic';
import { createFakeBackend, memoryKV, type FakeBackend } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone } from './phone';
import type { PhoneClipPlayer } from './phoneAudio';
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

  /** A phone clip player that logs each segment (offset, how late it was asked for) and each stop. */
  function phonePlayer() {
    const log: string[] = [];
    const p: PhoneClipPlayer = {
      play: async () => undefined, pause: () => { log.push('pause'); }, resume: async () => undefined, stop: () => { log.push('stop'); },
      unlock: async () => undefined, beep: async () => undefined, onError: () => undefined,
      playSegment: async (req) => { log.push(`seg ${req.offsetSeconds} late=${Date.now() - req.startAt}`); return Math.max(Date.now(), req.startAt); },
    };
    return { p, log };
  }

  async function setup(mode: 'blitz' | 'snippet', audio: 'host' | 'phones' = 'host') {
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
    hostFromSetup(hostRoot, mode === 'blitz' ? { mode, blitzSongs: 5, blitzSeconds: 20, nameTarget: 'title', audio } : { mode, snippetSongs: 5, nameTarget: 'title', audio });
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const creds = backend.hostCredsFor(code);
    const phones: HTMLElement[] = [];
    const sounds: Array<ReturnType<typeof phonePlayer>> = [];
    for (const name of ['Ana', 'Ben']) {
      const r = root();
      const snd = phonePlayer(); sounds.push(snd);
      apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '', audio: snd.p }));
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
    return { backend, log, hostRoot, phones, ended: () => ended, live, sounds };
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
      expect(q<HTMLInputElement>(p, '[data-role=guess]')!.dataset.closed).toBe('true');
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

  for (const mode of ['blitz', 'snippet'] as const) {
    it(`${mode}, Sound on phones: each phone plays the clip (the other games' screens leave it alone), stops on Pause, plays on after Resume`, async () => {
      const { hostRoot, log, sounds } = await setup(mode, 'phones');
      await until(() => sounds.every((s) => s.log.some((l) => l.startsWith('seg'))), 'phones start the clip');
      await sleep(500);
      for (const s of sounds) expect(s.log.filter((l) => l === 'stop')).toHaveLength(0); // nothing else stopped it
      expect(log.filter((l) => l.startsWith('play'))).toHaveLength(0); // the host stays silent
      const before = sounds.map((s) => s.log.length);
      q(hostRoot, '[data-action=pause]')!.click();
      await until(() => sounds.every((s, i) => s.log.slice(before[i]).includes('stop')), 'phones stop on Pause');
      await sleep(400);
      const paused = sounds.map((s) => s.log.length);
      q(hostRoot, '[data-action=resume]')!.click();
      await until(() => sounds.every((s, i) => s.log.slice(paused[i]).some((l) => l.startsWith('seg'))), 'phones play again on Resume');
      if (mode === 'blitz') {
        // Blitz carries on from where it stopped: the segment is asked for late by the time already played.
        const seg = sounds[0].log.slice(paused[0]).find((l) => l.startsWith('seg'))!;
        expect(Number(/late=(-?\d+)/.exec(seg)![1])).toBeGreaterThan(0);
      }
    }, 20_000);
  }
});
