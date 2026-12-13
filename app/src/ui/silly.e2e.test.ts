// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { GameSong, GameMode } from '../logic';
import { createFakeBackend, memoryKV } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone, type PhoneApp } from './phone';
import { hostFromSetup } from './testHost';
import { resetTiltForTests } from './tilt';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 12 }, (_, i) => ({
  id: `test-${String(i + 1).padStart(3, '0')}`, title: `Test Song ${i + 1}`, artists: [`Fake Band ${i + 1}`], featuredArtists: [],
  year: 1960 + i * 5, previewUrl: `https://audio.invalid/clip-${i + 1}.m4a`,
}));
const wait = async (n = 15) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) { if (fn()) return; await wait(2); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
const player: ClipPlayer = { play: async () => undefined, stop: () => undefined, onError: () => undefined };

async function game(mode: GameMode, silly: boolean) {
  const backend = createFakeBackend(Date.now());
  const hostRoot = root();
  const apps: Array<{ stop(): Promise<void> }> = [];
  apps.push(await mountHost(hostRoot, {
    tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/', loadPool: async () => POOL, player, rng: () => 0.5, silly,
  }));
  hostFromSetup(hostRoot, { mode });
  await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
  const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
  const phones: HTMLElement[] = [];
  for (const name of ['Ana', 'Ben']) {
    const r = root();
    apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '' }) as PhoneApp);
    q<HTMLInputElement>(r, '#code')!.value = code;
    q<HTMLInputElement>(r, '#name')!.value = name;
    fire(q(r, 'form')!, 'submit');
    await until(() => !!q(r, '[data-you]'), `${name} joined`);
    phones.push(r);
  }
  await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')!.disabled), 'start enabled');
  const badge = !!q(hostRoot, '[data-silly]');
  q(hostRoot, '[data-action=start]')!.click();
  await until(() => !!q(hostRoot, '[data-action=next]'), 'next');
  q(hostRoot, '[data-action=next]')!.click();
  await until(() => phones.every((p) => q(p, '[data-stage=answer]') !== null), 'answer screens');
  return { hostRoot, phones, badge, stop: async () => { for (const a of apps) await a.stop(); } };
}

describe('Silly mode (#/host/silly): tilt to guess', () => {
  const stops: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const s of stops.splice(0)) await s(); document.body.replaceChildren(); resetTiltForTests(); });

  for (const mode of ['closest_year', 'timeline'] as const) {
    it(`${mode}: the phones get a marble that has already picked, and the host lobby says silly mode`, async () => {
      const g = await game(mode, true);
      stops.push(g.stop);
      expect(g.badge).toBe(true);
      for (const p of g.phones) {
        expect(q(p, '.tilt-marble')).not.toBeNull();
        expect(q(p, '[data-tilt-note]')!.textContent).toMatch(/[Tt]ilt|wander/);
        expect(q<HTMLButtonElement>(p, '[data-action=lock]')!.disabled).toBe(false); // the marble's spot is already a pick
      }
    });

    it(`${mode}: a normal game has no marble and no badge`, async () => {
      const g = await game(mode, false);
      stops.push(g.stop);
      expect(g.badge).toBe(false);
      for (const p of g.phones) expect(q(p, '.tilt-marble')).toBeNull();
    });
  }
});
