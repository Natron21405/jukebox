// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { GameSong, GameMode } from '../logic';
import { createFakeBackend, memoryKV } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone, type PhoneApp } from './phone';
import { hostFromSetup } from './testHost';

// Made-up songs only.
const song = (prefix: string, i: number): GameSong => ({
  id: `${prefix}-${String(i + 1).padStart(3, '0')}`, title: `${prefix} Song ${i + 1}`, artists: [`${prefix} Band ${i + 1}`], featuredArtists: [],
  year: 1990 + i * 2, previewUrl: `https://audio.invalid/${prefix}-${i + 1}.m4a`,
});
const MAIN: GameSong[] = Array.from({ length: 12 }, (_, i) => song('main', i));
const FAMILY: GameSong[] = Array.from({ length: 12 }, (_, i) => song('family', i));
const NATHAN: GameSong[] = Array.from({ length: 12 }, (_, i) => song('nathan', i));
const wait = async (n = 15) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) { if (fn()) return; await wait(2); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

async function game(mode: GameMode, bank: 'main' | 'family' | 'nathan') {
  const backend = createFakeBackend(Date.now());
  const played: string[] = [];
  const player: ClipPlayer = {
    play: async (url) => { played.push(url); }, stop: () => undefined, onError: () => undefined,
    playSegment: async (req) => { played.push(req.url); return Date.now(); },
  };
  const hostRoot = root();
  const apps: Array<{ stop(): Promise<void> }> = [];
  apps.push(await mountHost(hostRoot, {
    tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/game/', player, rng: () => 0.5, family: bank === 'family', nathan: bank === 'nathan',
    loadPool: async () => MAIN, loadFamilyPool: async () => FAMILY, loadNathanPool: async () => NATHAN,
  }));
  hostFromSetup(hostRoot, { mode });
  await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
  const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
  // The lobby as drawn, minus what differs between any two rooms (the code, its spoken letters, its QR code, and the
  // wider lettering some codes get).
  const lobby = hostRoot.innerHTML.replace(`data-room-code="${code}"`, '').replace(`>${code}<`, '><').replace('room-code-big wide', 'room-code-big').replace(/aria-label="Room code [A-Z ]+"/, '').replace(/<svg version="1.1"[\s\S]*?<\/svg>/, 'QR');
  for (const name of ['Ana', 'Ben']) {
    const r = root();
    apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '' }) as PhoneApp);
    q<HTMLInputElement>(r, '#code')!.value = code;
    q<HTMLInputElement>(r, '#name')!.value = name;
    fire(q(r, 'form')!, 'submit');
    await until(() => !!q(r, '[data-you]'), `${name} joined`);
  }
  await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')!.disabled), 'start enabled');
  q(hostRoot, '[data-action=start]')!.click();
  await until(() => !!q(hostRoot, '[data-action=next]'), 'next');
  q(hostRoot, '[data-action=next]')!.click();
  await until(() => played.length > 0, 'a clip played');
  return { lobby, played, stop: async () => { for (const a of apps) await a.stop(); } };
}

describe.each(['family', 'nathan'] as const)('%s songs (#/host/family, /nathan)', (bank) => {
  const stops: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const s of stops.splice(0)) await s(); document.body.replaceChildren(); });

  for (const mode of ['closest_year', 'timeline', 'blitz', 'snippet'] as const) {
    it(`${mode}: plays a song from that bank, and the lobby looks exactly like a normal game's`, async () => {
      const fam = await game(mode, bank);
      stops.push(fam.stop);
      expect(fam.played.every((u) => u.includes(`/${bank}-`))).toBe(true);
      const normal = await game(mode, 'main');
      stops.push(normal.stop);
      expect(normal.played.every((u) => u.includes('/main-'))).toBe(true);
      expect(fam.lobby).toBe(normal.lobby);
    });
  }
});
