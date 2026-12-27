// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG, type GameSong } from '../logic';
import { createFakeBackend, memoryKV, type FakeBackend } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone } from './phone';
import { hostFromSetup } from './testHost';
import { loadSuggesters, resetSuggesters } from './names';

// Play again and Change settings after a whole Blitz or Snippet game, as in the Closest Year / Timeline tests.
// Made-up songs only. Every title is unique, so a leftover result is easy to spot.
const POOL: GameSong[] = Array.from({ length: 30 }, (_, i) => ({
  id: `spa-${String(i + 1).padStart(3, '0')}`,
  title: `Pelican Spoon ${i + 1}q`,
  artists: [`Doodle Ferry ${i + 1}q`],
  featuredArtists: [],
  year: 1960 + i,
  previewUrl: `https://audio.invalid/spa-${i + 1}.m4a`,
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
const open = (p: HTMLElement) => { const i = q<HTMLInputElement>(p, '[data-role=guess]'); return !!i && i.dataset.closed !== 'true' && !i.closest('.locked'); };
const answer = (p: HTMLElement, text: string) => {
  const i = q<HTMLInputElement>(p, '[data-role=guess]')!; i.value = text; fire(i, 'input'); fire(q(p, '.guess-row')!, 'submit');
};

/** Game over: "Songs played" on the host swaps the leaderboard for the game's songs (and back); each phone lists the same songs. */
async function checkSongsList(hostRoot: HTMLElement, phones: HTMLElement[], label: string, min: number) {
  const titles = POOL.map((s) => s.title);
  q(hostRoot, '[data-action=songs-played]')!.click();
  await until(() => Number(q(hostRoot, '[data-songs-played]')?.getAttribute('data-songs-played')) >= min, `${label} host songs list`);
  const rows = [...hostRoot.querySelectorAll('.sp-row')];
  for (const r of rows) expect(titles).toContain(q(r, '.sp-title')!.textContent);
  expect(rows.map((r) => r.getAttribute('data-song-n'))).toEqual(rows.map((_, i) => String(i + 1)));
  expect(q(hostRoot, '[data-leaderboard]')).toBeNull();
  q(hostRoot, '[data-action=songs-played]')!.click();
  expect(q(hostRoot, '[data-leaderboard]')).not.toBeNull();
  expect(q(hostRoot, '[data-songs-played]')).toBeNull();
  for (const p of phones) {
    await until(() => p.querySelectorAll('[data-songs-card] .ph-gsong').length === rows.length, `${label} phone songs list`);
    expect(q(p, '[data-songs-card]')!.hidden).toBe(false);
  }
}

describe('Blitz and Snippet: Play again and Change settings after the final results', () => {
  const savedBlitz = { ...CONFIG.blitz };
  const savedSnippet = { ...CONFIG.snippet };
  const apps: Array<{ stop(): Promise<void> }> = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  beforeEach(() => {
    CONFIG.blitz.countdownMs = 150;
    CONFIG.blitz.lockoutMs = 50;
    Object.assign(CONFIG.snippet, { countdownMs: 150, nextClipMs: 100, stageGraceMs: 100 });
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
    ticker = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 20);
    const player: ClipPlayer = { play: async () => undefined, stop: () => undefined, onError: () => undefined };
    const hostRoot = root();
    apps.push(await mountHost(hostRoot, {
      tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/game/', loadPool: async () => POOL, player, rng: () => 0.5,
    }));
    hostFromSetup(hostRoot, mode === 'blitz' ? { mode, blitzSongs: 5, nameTarget: 'title' } : { mode, snippetSongs: 5, nameTarget: 'title' });
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const creds = backend.hostCredsFor(code);
    const phoneKvs = ['Ana', 'Ben', 'Cy'].map(() => memoryKV());
    const phones: HTMLElement[] = [];
    for (const [i, name] of ['Ana', 'Ben', 'Cy'].entries()) {
      const r = root();
      apps.push(await mountPhone(r, { backend, kv: phoneKvs[i], initialCode: '' }));
      q<HTMLInputElement>(r, '#code')!.value = code;
      q<HTMLInputElement>(r, '#name')!.value = name;
      fire(q(r, 'form')!, 'submit');
      await until(() => !!q(r, '[data-you]'), `${name} joined`);
      phones.push(r);
    }
    const title = async () => { const st = await backend.hostGetState(creds.roomId, creds.hostToken); return POOL.find((s) => s.id === st.round!.song_id)!.title; };
    return { backend, hostRoot, phones, title, phoneKvs };
  }

  /**
   * Five songs. Blitz: Ana names it, Ben and Cy guess wrong until they are out of tries (if everyone named it at once
   * they could tie on points, and a tie for 1st now plays sudden death). Snippet: Ana names it on the first clip, Ben and Cy pass every clip. */
  async function playGame(mode: 'blitz' | 'snippet', o: Awaited<ReturnType<typeof setup>>, label: string) {
    const { hostRoot, phones } = o;
    for (let n = 1; n <= 5; n++) {
      q(hostRoot, '[data-action=next]')!.click();
      await until(() => stage(hostRoot) === 'listening', `${label} song ${n} listening`);
      const t = await o.title();
      while (stage(hostRoot) === 'listening') {
        for (const [i, p] of phones.entries()) {
          if (!open(p)) continue;
          if (i === 0) answer(p, t);
          else answer(p, 'Nothing Like It At All');
        }
        await sleep(30);
      }
      await until(() => stage(hostRoot) === 'reveal', `${label} song ${n} reveal`);
    }
    expect(q(hostRoot, '[data-action=next]')!.textContent).toBe('Final results');
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => stage(hostRoot) === 'over', `${label} game over`);
    expect(q(hostRoot, '[data-stage=over]')!.textContent).toContain('Ana');
    await until(() => phones.every((p) => { q(p, '[data-action=final]')?.click(); return q(p, '[data-winner]') !== null; }), `${label} winner on phones`);
    // Blitz: the over table's extra column is the total answer time, never "artists".
    if (mode === 'blitz') expect(q(hostRoot, '[data-stage=over] .lb-head')!.textContent).not.toMatch(/artist/i);
    await checkSongsList(hostRoot, phones, label, 5);
  }

  function expectFresh(host: HTMLElement, phones: HTMLElement[]) {
    expect(stage(host)).toBe('between');
    for (const sel of ['[data-winner]', '.lb-row', '[data-action=play-again]']) expect(q(host, sel), `host still shows ${sel}`).toBeNull();
    expect(host.textContent).not.toContain('Pelican');
    for (const p of phones) {
      expect(stage(p)).toBe('waiting');
      for (const sel of ['[data-winner]', '[data-points]', '[data-got]']) expect(q(p, sel), `phone still shows ${sel}`).toBeNull();
      expect(p.textContent).not.toContain('Pelican');
      expect(q(p, '[data-score]')!.getAttribute('data-score')).toBe('0');
    }
  }

  for (const mode of ['blitz', 'snippet'] as const) {
    it(`${mode}: a whole game, Play again gives a fresh game for host and phones (also after a phone refresh)`, async () => {
      const o = await setup(mode);
      const { hostRoot, phones } = o;
      await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')?.disabled ?? true), 'start enabled');
      q(hostRoot, '[data-action=start]')!.click();
      await until(() => stage(hostRoot) === 'between', 'host between songs');
      await playGame(mode, o, 'game 1');
      q(hostRoot, '[data-action=play-again]')!.click();
      await until(() => stage(hostRoot) === 'between', 'host leaves the game-over screen');
      await until(() => phones.every((p) => stage(p) === 'waiting'), 'phones leave the results');
      expectFresh(hostRoot, phones);
      expect(hostRoot.textContent).toContain('SONG 1 / 5');
      // A phone refresh lands on the fresh waiting screen.
      const again = root();
      apps.push(await mountPhone(again, { backend: o.backend, kv: o.phoneKvs[0], initialCode: '' }));
      await until(() => stage(again) === 'waiting', 'phone back after a refresh');
      // Back to the lobby from the final screen: the same game again, its settings kept.
      await playGame(mode, o, 'game 2');
      q(hostRoot, '[data-action=back-to-lobby]')!.click();
      await until(() => q(hostRoot, '[data-action=start]') !== null, 'lobby');
      expect(hostRoot.textContent).toContain('5 songs');
    }, 40_000);
  }
});
