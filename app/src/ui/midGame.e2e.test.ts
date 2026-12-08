// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameSong } from '../logic';
import { createFakeBackend, memoryKV, type FakeBackend } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone } from './phone';
import type { PhoneClipPlayer } from './phoneAudio';
import { hostFromSetup, type SetupChoice } from './testHost';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 12 }, (_, i) => ({
  id: `test-${String(i + 1).padStart(3, '0')}`,
  title: `Test Song ${i + 1}`,
  artists: [`Fake Band ${i + 1}`],
  featuredArtists: [],
  year: 1960 + i * 5,
  previewUrl: `https://audio.invalid/clip-${i + 1}.m4a`,
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 200; i++) { if (fn()) return; await sleep(20); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
const stage = (el: Element) => q(el, '[data-stage]')?.getAttribute('data-stage');

function hostPlayer() {
  const log: string[] = [];
  const p: ClipPlayer = {
    play: async (u) => { log.push(`play ${u}`); }, stop: () => undefined,
    pause: () => { log.push('pause'); }, resume: async () => { log.push('resume'); }, onError: () => undefined,
  };
  return { p, log };
}
function phonePlayer() {
  const log: string[] = [];
  const p: PhoneClipPlayer = {
    play: async (u, at) => { log.push(`play ${u} @${Math.round(at)}`); },
    pause: () => { log.push('pause'); }, resume: async () => { log.push('resume'); }, stop: () => { log.push('stop'); },
    unlock: async () => undefined, beep: async () => undefined, onError: () => undefined,
  };
  return { p, log };
}

describe('joining mid-game, the room code on every game screen, and sound on the phones', () => {
  const apps: Array<{ stop(): Promise<void> }> = [];
  afterEach(async () => { for (const a of apps.splice(0)) await a.stop(); document.body.replaceChildren(); });

  async function joinPhone(backend: FakeBackend, code: string, name: string, audio?: PhoneClipPlayer) {
    const r = root();
    apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '', audio }));
    q<HTMLInputElement>(r, '#code')!.value = code;
    q<HTMLInputElement>(r, '#name')!.value = name;
    fire(q(r, 'form')!, 'submit');
    await until(() => !!q(r, '[data-you]') || !!q(r, '[data-stage]:not([data-stage=lobby])'), `${name} joined`);
    return r;
  }

  async function setup(choice: SetupChoice, phoneAudio = false, now?: () => number) {
    const backend = createFakeBackend(Date.now());
    const audio = hostPlayer();
    const hostRoot = root();
    apps.push(await mountHost(hostRoot, { tutorial: false,
      backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/', loadPool: async () => POOL, player: audio.p, rng: () => 0.5, now,
    }));
    hostFromSetup(hostRoot, choice);
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const players = ['Ana', 'Ben'].map(() => phonePlayer());
    const phones: HTMLElement[] = [];
    for (const [i, name] of ['Ana', 'Ben'].entries()) phones.push(await joinPhone(backend, code, name, phoneAudio ? players[i].p : undefined));
    await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')?.disabled ?? true), 'start enabled');
    q(hostRoot, '[data-action=start]')!.click();
    await until(() => stage(hostRoot) === 'between', 'host between rounds');
    return { backend, audio, hostRoot, code, phones, players };
  }

  const lockYear = (p: HTMLElement) => { q(p, '[data-step="1"]')!.click(); q(p, '[data-action=lock]')!.click(); };

  it('Closest Year: someone joins with the code during a song, answers it, and is on the reveal; the code stays top right', async () => {
    const { backend, hostRoot, code, phones } = await setup({ mode: 'closest_year' });
    expect(q(hostRoot, '[data-stage=between] .stage-top [data-room-code]')!.getAttribute('data-room-code')).toBe(code);

    q(hostRoot, '[data-action=next]')!.click();
    await until(() => stage(hostRoot) === 'listening', 'listening');
    // The code is in the top-right corner while the song plays.
    expect(q(hostRoot, '[data-stage=listening] .stage-top [data-room-code]')!.textContent).toContain(code);

    // Cy reads the code off the screen and joins while the song is playing.
    const cy = await joinPhone(backend, code, 'Cy');
    await until(() => stage(cy) === 'answer', 'late joiner can answer this song');
    await until(() => q(hostRoot, '[data-player=Cy]') !== null, 'host lists the late joiner');
    for (const p of [...phones, cy]) lockYear(p);
    await until(() => stage(hostRoot) === 'reveal', 'reveal');
    expect(q(hostRoot, '.lb-row[data-player=Cy] [data-year-guess]')!.getAttribute('data-year-guess')).not.toBe('');
    expect(q(hostRoot, '[data-stage=reveal] .corner-code [data-room-code]')!.getAttribute('data-room-code')).toBe(code);
    await until(() => stage(cy) === 'result', 'late joiner sees the result');
  });

  it('Timeline: someone who joins during a song waits, then gets starting cards and plays the next song', async () => {
    const { backend, hostRoot, code, phones } = await setup({ mode: 'timeline' });
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => stage(hostRoot) === 'listening', 'listening');
    expect(q(hostRoot, '[data-stage=listening] [data-room-code]')).not.toBeNull();

    const cy = await joinPhone(backend, code, 'Cy');
    await until(() => stage(cy) === 'waiting', 'late joiner waits for the next song');
    // The others finish the round (the timer would too): lock in a slot each.
    for (const p of phones) {
      await until(() => stage(p) === 'answer', 'answer screen');
      q(p, '[data-slot]')!.click();
      q(p, '[data-action=lock]')!.click();
    }
    await until(() => stage(hostRoot) === 'reveal', 'reveal');
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => stage(hostRoot) === 'listening', 'second song');
    await until(() => stage(cy) === 'answer', 'late joiner plays the next song');
    expect(q(cy, '[data-cards]')?.getAttribute('data-cards') ?? String(cy.querySelectorAll('[data-card-year]').length)).toBe('2');
  });

  it('Sound on phones: the host stays silent, each phone plays the clip, pauses with Pause, and stops at the end of the song', async () => {
    const { hostRoot, phones, players, audio, backend, code } = await setup({ mode: 'closest_year', audio: 'phones' }, true);
    // The phones' lobby said so (checked below on a late joiner); the host lobby showed it before Start.
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => stage(hostRoot) === 'listening', 'listening');
    await until(() => players.every((pl) => pl.log.some((x) => x.startsWith('play https://audio.invalid/'))), 'phones play the clip');
    expect(audio.log.filter((x) => x.startsWith('play'))).toHaveLength(0); // nothing from the host
    expect(q(hostRoot, '[data-audio=phones]')!.textContent).toContain('phones');
    expect(players[0].log[0]).toMatch(/@0$/); // from the start
    // Nothing about the song reaches a phone before the reveal (the address is only a stream).
    for (const p of phones) { expect(p.textContent).not.toContain('Test Song'); expect(p.textContent).not.toContain('Fake Band'); }

    // A phone that joins 12 seconds into the song starts where the song has got to.
    const realNow = Date.now.bind(Date);
    const later = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 12_000);
    const late = phonePlayer();
    let cy: HTMLElement;
    try {
      cy = await joinPhone(backend, code, 'Cy', late.p);
      await until(() => late.log.some((x) => x.startsWith('play')), 'late phone plays');
    } finally { later.mockRestore(); }
    expect(Number(late.log.find((x) => x.startsWith('play'))!.split('@')[1])).toBeGreaterThanOrEqual(11);

    q(hostRoot, '[data-action=pause]')!.click();
    await until(() => players.every((pl) => pl.log.includes('pause')), 'phones pause');
    q(hostRoot, '[data-action=resume]')!.click();
    await until(() => players.every((pl) => pl.log.includes('resume')), 'phones resume');

    for (const p of [...phones, cy]) lockYear(p);
    await until(() => stage(hostRoot) === 'reveal', 'reveal');
    await until(() => [...players, late].every((pl) => pl.log.includes('stop')), 'phones stop at the end of the song');
  });

  it('Sound on phones: the phone lobby says the songs play on the phone, with a Test sound button', async () => {
    const backend = createFakeBackend(Date.now());
    const hostRoot = root();
    apps.push(await mountHost(hostRoot, { tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/', loadPool: async () => POOL, player: hostPlayer().p }));
    hostFromSetup(hostRoot, { audio: 'phones' });
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    let beeps = 0;
    const pl = { ...phonePlayer().p, beep: async () => { beeps++; } };
    const p = await joinPhone(backend, code, 'Ana', pl);
    await until(() => q(p, '[data-sound=phones]') !== null, 'sound card');
    q(p, '[data-action=test-sound]')!.click();
    await until(() => beeps === 1, 'beep');

    // Host-screen sound (the default): no sound card on the phone.
    const hostRoot2 = root();
    apps.push(await mountHost(hostRoot2, { tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/', loadPool: async () => POOL, player: hostPlayer().p }));
    hostFromSetup(hostRoot2);
    await until(() => !!q(hostRoot2, '[data-room-code]'), 'second room');
    const p2 = await joinPhone(backend, q(hostRoot2, '[data-room-code]')!.getAttribute('data-room-code')!, 'Ben');
    await until(() => q(p2, '[data-you]') !== null, 'joined');
    expect(q(p2, '[data-sound]')).toBeNull();
  });

  it('Late joiners off: once the game has started a new name is refused with a clear message', async () => {
    const { backend, hostRoot, code } = await setup({ lateJoin: false });
    expect(q(hostRoot, '[data-stage=between] [data-room-code]')).not.toBeNull();
    const r = root();
    apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '' }));
    q<HTMLInputElement>(r, '#code')!.value = code;
    q<HTMLInputElement>(r, '#name')!.value = 'Cy';
    fire(q(r, 'form')!, 'submit');
    await until(() => !q(r, '[data-message=code]')!.hidden, 'refused');
    expect(q(r, '[data-message=code]')!.textContent).toContain('already started');
    expect(q(r, '[data-you]')).toBeNull();
    expect(q(hostRoot, '[data-player=Cy]')).toBeNull();
  });

  it('Auto-advance: the reveal counts down and starts the next song by itself; Hold stops it', async () => {
    let skew = 0; // the host's clock, moved forward instead of waiting
    const { hostRoot, phones } = await setup({ autoAdvance: 10 }, false, () => Date.now() + skew);
    q(hostRoot, '[data-action=next]')!.click(); // the first song is always started by the host
    await until(() => stage(hostRoot) === 'listening', 'listening');
    for (const p of phones) lockYear(p);
    await until(() => stage(hostRoot) === 'reveal', 'reveal');
    const first = q(hostRoot, '[data-answer-year]')!.getAttribute('data-answer-year');
    await until(() => /Next song in \d+ s/.test(q(hostRoot, '[data-auto-next]')?.textContent ?? ''), 'countdown shown');
    expect(stage(hostRoot)).toBe('reveal');
    skew += 11_000;
    await until(() => stage(hostRoot) === 'listening', 'next song started by itself');

    // Second answer: Hold keeps it on screen.
    await until(() => phones.every((p) => stage(p) === 'answer'), 'answer screens');
    for (const p of phones) lockYear(p);
    await until(() => stage(hostRoot) === 'reveal' && q(hostRoot, '[data-answer-year]')!.getAttribute('data-answer-year') !== first, 'second reveal');
    await until(() => q(hostRoot, '[data-action=hold]') !== null, 'hold button');
    q(hostRoot, '[data-action=hold]')!.click();
    expect(q(hostRoot, '[data-auto-next]')!.getAttribute('data-auto-next')).toBe('held');
    skew += 30_000;
    await sleep(1500);
    expect(stage(hostRoot)).toBe('reveal');
    skew = 11_000; // back within a song's 40 s, so the next round is not already over on the host's clock
    q(hostRoot, '[data-action=next]')!.click(); // the host carries on by hand
    await until(() => stage(hostRoot) === 'listening', 'third song');
   }, 20_000); // waits on the host's 1 s tick a few times

  it('Auto-advance off (the default): no countdown, the reveal waits for the host', async () => {
    const { hostRoot, phones } = await setup({});
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => stage(hostRoot) === 'listening', 'listening');
    for (const p of phones) lockYear(p);
    await until(() => stage(hostRoot) === 'reveal', 'reveal');
    expect(q(hostRoot, '[data-auto-next]')).toBeNull();
  });
});
