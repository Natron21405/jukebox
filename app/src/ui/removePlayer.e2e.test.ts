// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { GameMode, GameSong } from '../logic';
import { createFakeBackend, memoryKV } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone } from './phone';
import { hostFromSetup, type SetupChoice } from './testHost';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 12 }, (_, i) => ({
  id: `rme-${i + 1}`, title: `Biscuit Radar ${i + 1}`, artists: [`Moss Parade ${i + 1}`], featuredArtists: [], year: 1960 + i * 5,
  previewUrl: `https://audio.invalid/rme-${i + 1}.m4a`,
}));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(10); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };

describe('the host removes a player during a game (host + 3 phones, fake network and audio)', () => {
  const apps: Array<{ stop(): Promise<void> }> = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  afterEach(async () => { clearInterval(ticker); for (const a of apps.splice(0)) await a.stop(); document.body.replaceChildren(); });

  async function setup(choice: SetupChoice, tutorial = false) {
    const backend = createFakeBackend(Date.now());
    let last = Date.now();
    ticker = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 20);
    const player: ClipPlayer = { play: async () => undefined, stop: () => undefined, onError: () => undefined };
    const host = root();
    apps.push(await mountHost(host, { tutorial, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/', loadPool: async () => POOL, player, rng: () => 0.5 }));
    hostFromSetup(host, choice);
    await until(() => !!q(host, '[data-room-code]'), 'room code');
    const code = q(host, '[data-room-code]')!.getAttribute('data-room-code')!;
    const phones: HTMLElement[] = [];
    for (const name of ['Ana', 'Ben', 'Ben2']) {
      const r = root();
      apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '' }));
      q<HTMLInputElement>(r, '#code')!.value = code;
      q<HTMLInputElement>(r, '#name')!.value = name;
      q(r, 'form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await until(() => !!q(r, '[data-you]'), `${name} joined`);
      phones.push(r);
    }
    await until(() => !(q<HTMLButtonElement>(host, '[data-action=start]')?.disabled ?? true), 'start enabled');
    q(host, '[data-action=start]')!.click();
    await until(() => !!q(host, '[data-stage=between]'), 'started');
    return { host, phones };
  }
  const row = (host: HTMLElement, name: string) => q(host, `[data-remove-row="${name}"]`);
  async function remove(host: HTMLElement, name: string) {
    await until(() => !!q(host, '[data-action=remove-player]:not([disabled])'), 'the button');
    q(host, '[data-action=remove-player]')!.click();
    q(row(host, name)!, '[data-action=remove]')!.click();
    expect(q(row(host, name)!, '[data-action=remove]')!.textContent).toBe('Remove?'); // one tap only arms it
    q(row(host, name)!, '[data-action=remove]')!.click();
    await until(() => !row(host, name), `${name} gone from the panel`);
  }

  it.each(['closest_year', 'timeline', 'blitz', 'snippet'] as GameMode[])('%s: in the middle of a song, from the Paused card', async (mode) => {
    const { host, phones } = await setup({ mode });
    q(host, '[data-action=next]')!.click();
    await until(() => !!q(host, '[data-stage=listening]'), 'listening');
    expect(q(host, '[data-action=remove-player]')).toBeNull(); // not while the song runs
    q(host, '[data-action=pause]')!.click();
    await until(() => !!q(host, '[data-paused]'), 'paused');
    await remove(host, 'Ben2');
    await until(() => !!q(phones[2], '[data-ended=kicked]'), 'the removed phone says so');
    q(host, '[data-action=remove-done]')!.click();
    expect(q(host, '[data-remove-panel]')).toBeNull();
    q(host, '[data-action=resume]')!.click();
    await until(() => !q(host, '[data-paused]'), 'resumed');
    await until(() => host.querySelectorAll('.roster [data-player]').length === 2, 'two left on the host screen');
    expect(q(host, '[data-progress]')!.textContent).toContain('of 2');
    for (const p of phones.slice(0, 2)) expect(q(p, '[data-stage=answer]')).not.toBeNull(); // the others play on
  });

  it('on How to play, right after Start', async () => {
    const { host } = await setup({}, true);
    await until(() => !!q(host, '[data-tutorial]'), 'tutorial');
    await remove(host, 'Ben2');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(q(host, '[data-remove-panel]')).toBeNull();
    expect(q(host, '[data-tutorial-step="1"]')).not.toBeNull();
  });

  it('on the answer: opening the panel holds auto-advance; the last player left cannot be removed', async () => {
    const { host, phones } = await setup({ autoAdvance: 5 });
    q(host, '[data-action=next]')!.click();
    await until(() => phones.every((p) => !!q(p, '[data-action=lock]')), 'answer screens');
    for (const p of phones) {
      const artist = q<HTMLInputElement>(p, '[data-role=artist]')!;
      artist.value = 'someone'; artist.dispatchEvent(new Event('input', { bubbles: true }));
      q(p, '[data-step="1"]')!.click();
      q(p, '[data-action=lock]')!.click();
    }
    await until(() => !!q(host, '[data-stage=reveal]'), 'reveal');
    expect(q(host, '[data-auto-next]')!.getAttribute('data-auto-next')).not.toBe('held');
    await remove(host, 'Ben2');
    expect(q(host, '[data-auto-next]')!.getAttribute('data-auto-next')).toBe('held');
    expect(q(host, '[data-leaderboard]')!.getAttribute('data-leaderboard')).toBe('2');
    q(row(host, 'Ben')!, '[data-action=remove]')!.click();
    q(row(host, 'Ben')!, '[data-action=remove]')!.click();
    await until(() => !q(host, '[data-remove-panel]'), 'panel closes with one player left');
    expect(q(host, '[data-action=remove-player]')).toBeNull();
    q(host, '[data-action=next]')!.click();
    await until(() => !!q(host, '[data-stage=listening]'), 'the game goes on');
  });
});
