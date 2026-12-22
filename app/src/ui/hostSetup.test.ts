// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, defaultSetup, rememberSetup } from '../logic';
import { createFakeBackend, memoryKV, setupStore, type KV } from '../net';
import { mountHost, type HostApp } from './host';
import { pickByArrow } from './hostSetup';
import { HOST_SCREENS } from './modeScreens';
import { mountPhone } from './phone';
import { chooseGame, hostFromSetup } from './testHost';

const PAGE = 'https://example.test/game/';
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const POOL = Array.from({ length: 6 }, (_, i) => ({
  id: `test-${i + 1}`, title: `Test Song ${i + 1}`, artists: [`Fake Band ${i + 1}`], featuredArtists: [],
  year: 1970 + i * 7, previewUrl: `https://audio.invalid/clip-${i + 1}.m4a`,
}));
const key = (k: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === ' ' ? 'Space' : k }));

describe('host setup pages: Choose a game, each game’s Setup page and More options', () => {
  const apps: HostApp[] = [];
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.stop();
    document.body.replaceChildren();
  });
  async function open(kv: KV = memoryKV(), backend = createFakeBackend()) {
    const root = document.createElement('div');
    document.body.append(root);
    apps.push(await mountHost(root, { tutorial: false, backend, kv, pageUrl: () => PAGE, loadPool: async () => POOL }));
    await tick();
    return root;
  }
  const view = (root: HTMLElement) => q(root, '[data-stage=setup]')!;

  it('Choose a game: four cards with name, blurb and tags; arrows move the choice and Space carries on', async () => {
    const root = await open();
    const cards = [...root.querySelectorAll('.game-card')];
    expect(cards.map((c) => q(c, '.game-name')!.textContent)).toEqual(['Blitz', 'Snippet', 'Closest Year', 'Timeline']);
    for (const c of cards) {
      expect(q(c, 'svg')).not.toBeNull();
      expect(q(c, '.game-blurb')!.textContent!.length).toBeGreaterThan(20);
      expect(c.querySelectorAll('.game-fact').length).toBe(2);
    }
    expect(q(root, '[data-action=use-game]')!.textContent).toBe('Next');
    expect(root.textContent).toContain('Pick a game to carry on.'); // nothing preselected
    key('ArrowDown'); // the first arrow lands on Blitz
    expect(q(root, '[data-mode=blitz]')!.getAttribute('aria-checked')).toBe('true');
    expect(root.textContent).toContain('You can change this later from the lobby.');
    key('ArrowDown'); // to Closest Year, under Blitz
    expect(q(root, '[data-mode=closest_year]')!.getAttribute('aria-checked')).toBe('true');
    key('ArrowRight');
    expect(view(root).getAttribute('data-game')).toBe('timeline');
    key('ArrowUp');
    expect(view(root).getAttribute('data-game')).toBe('snippet');
    key(' ');
    expect(view(root).getAttribute('data-view')).toBe('main');
    expect(view(root).getAttribute('data-game')).toBe('snippet');
    expect(pickByArrow('blitz', 'ArrowLeft')).toBeNull();
    expect(pickByArrow('snippet', 'ArrowDown')).toBe('timeline');
  });

  it('Blitz: Players name the (song title by default) above Sound, Songs 15, its rules line; More options has Time per song', async () => {
    const root = await open();
    chooseGame(root, 'blitz');
    expect(q(root, '[data-crumbs]')!.getAttribute('data-crumbs')).toBe('HOST A GAME › BLITZ');
    expect(q(root, '.ghead-name')!.textContent).toBe('Blitz');
    const rows = [...root.querySelectorAll('.setup-row')].map((r) => r.getAttribute('data-setting'));
    expect(rows).toEqual(['name-target', 'audio']);
    expect(q(root, '[data-name-target=title]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(root, '[data-setting=blitzSongs] .setting-label')!.textContent).toBe('Songs');
    expect(q(root, '[data-setting=blitzSongs] .stepper-value')!.textContent).toBe(String(CONFIG.blitz.songs));
    expect(q(root, '[data-summary]')!.textContent).toBe(`All decades · ${CONFIG.blitz.seconds} s per song`);
    expect(q(root, '[data-rules]')!.textContent).toContain(`${CONFIG.blitz.maxTries} guesses, `);
    q(root, '[data-name-target=artist]')!.click();
    expect(q(root, '[data-name-target=artist]')!.getAttribute('aria-pressed')).toBe('true');
    q(root, '[data-action=more-options]')!.click();
    expect(q(root, '[data-crumbs]')!.getAttribute('data-crumbs')).toBe('HOST A GAME › BLITZ › MORE OPTIONS');
    expect(q(root, '[data-setting=blitzSeconds] .setting-label')!.textContent).toBe('Time per song');
    expect(q(root, '[data-setting=roundSeconds]')).toBeNull(); // a setting the game does not use is hidden
    expect(root.textContent).toContain(`Points slide ${CONFIG.blitz.maxPoints} → ${CONFIG.blitz.minPoints}`);
    // 15 to 30 in steps of 5.
    for (let i = 0; i < 6; i++) q<HTMLButtonElement>(root, '[aria-label="More: Time per song"]')!.click();
    expect(q(root, '[data-setting=blitzSeconds] .stepper-value')!.textContent).toBe('30 s');
    expect(q<HTMLButtonElement>(root, '[aria-label="More: Time per song"]')!.disabled).toBe(true);
    // Reset to defaults shows once something changed, and puts this game's More options back.
    q(root, '[data-action=reset-more]')!.click();
    expect(q(root, '[data-setting=blitzSeconds] .stepper-value')!.textContent).toBe(`${CONFIG.blitz.seconds} s`);
    expect(q(root, '[data-action=reset-more]')).toBeNull();
    key('Escape');
    expect(view(root).getAttribute('data-view')).toBe('main');
    expect(q(root, '[data-name-target=artist]')!.getAttribute('aria-pressed')).toBe('true'); // reset left the names choice alone
  });

  it('Snippet: no timer, a read-only Clip grows tile marked Set by game; Songs 12', async () => {
    const root = await open();
    chooseGame(root, 'snippet');
    expect(q(root, '[data-setting=name-target]')).not.toBeNull();
    expect(q(root, '[data-setting=snippetSongs] .stepper-value')!.textContent).toBe(String(CONFIG.snippet.songs));
    expect(q(root, '[data-summary]')!.textContent).toBe('All decades');
    q(root, '[data-action=more-options]')!.click();
    const tile = q(root, '[data-setting=clip-steps]')!;
    expect(tile.textContent).toContain('Set by game'.toUpperCase());
    expect([...tile.querySelectorAll('.clip-s')].map((e) => e.textContent)).toEqual(CONFIG.snippet.clipSeconds.map((s) => `${s} s`));
    expect([...tile.querySelectorAll('.clip-p')].map((e) => e.textContent)).toEqual(CONFIG.snippet.points.map((p) => `${p} pts`));
    expect(tile.querySelector('button')).toBeNull();
    expect(q(root, '[data-setting=roundSeconds], [data-setting=blitzSeconds]')).toBeNull();
    expect(q(root, '[data-setting=autoAdvance]')).not.toBeNull();
    expect(q(root, '[data-setting=late-join]')).not.toBeNull();
  });

  it('Timeline and Closest Year: Sound only, then their own length', async () => {
    const root = await open();
    chooseGame(root, 'timeline');
    expect([...root.querySelectorAll('.setup-row')].map((r) => r.getAttribute('data-setting'))).toEqual(['audio']);
    expect(q(root, '[data-setting=targetCards] .setting-label')!.textContent).toBe('Cards to win');
    q(root, '[data-action=more-options]')!.click();
    expect(q(root, '[data-setting=roundSeconds] .setting-label')!.textContent).toBe('Time to answer');
  });

  it('Change game goes back to Choose a game with Back; switching keeps sound and each game’s own length', async () => {
    const root = await open();
    chooseGame(root, 'closest_year');
    q(root, '[data-audio=phones]')!.click();
    q(root, '[aria-label="More: Rounds"]')!.click();
    q(root, '[data-action=change-game]')!.click();
    expect(view(root).getAttribute('data-view')).toBe('pick');
    expect(q(root, '[data-mode=closest_year]')!.getAttribute('aria-checked')).toBe('true');
    q(root, '[data-mode=blitz]')!.click();
    q(root, '[data-action=pick-back]')!.click(); // Back: still Closest Year
    expect(view(root).getAttribute('data-game')).toBe('closest_year');
    chooseGame(root, 'blitz');
    expect(q(root, '[data-audio=phones]')!.getAttribute('aria-pressed')).toBe('true'); // shared
    chooseGame(root, 'closest_year');
    expect(q(root, '[data-setting=rounds] .stepper-value')!.textContent).toBe(String(CONFIG.closestYear.rounds + 1)); // its own, kept for the visit
  });

  it('remembers each game’s last setup in this browser; a new visit opens Choose a game and the game comes back as it was', async () => {
    const kv = memoryKV();
    const backend = createFakeBackend();
    const first = await open(kv, backend);
    hostFromSetup(first, { mode: 'blitz', blitzSongs: 9, nameTarget: 'artist', audio: 'phones', blitzSeconds: 25 });
    await tick();
    expect(q(first, '[data-room-code]')).not.toBeNull();
    expect(q(first, '[data-facts]')!.textContent).toBe('· Artist · 9 songs · 25 s per song');

    const again = await open(kv, backend);
    expect(view(again).getAttribute('data-view')).toBe('pick'); // no shortcut back into the last game
    expect(again.querySelectorAll('.game-card[aria-checked=true]').length).toBe(0);
    chooseGame(again, 'blitz');
    expect(view(again).getAttribute('data-view')).toBe('main');
    expect(view(again).getAttribute('data-game')).toBe('blitz');
    expect(q(again, '[data-setting=blitzSongs] .stepper-value')!.textContent).toBe('9');
    expect(q(again, '[data-name-target=artist]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(again, '[data-audio=phones]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(again, '[data-summary]')!.textContent).toContain('25 s per song');

    // A fresh Choose a game preselects nothing, and brings back the shared sound choice.
    const fresh = await open(kv);
    expect(fresh.querySelectorAll('.game-card[aria-checked=true]').length).toBe(0);
    chooseGame(fresh);
    expect(q(fresh, '[data-audio=phones]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(fresh, '[data-setting=rounds] .stepper-value')!.textContent).toBe(String(CONFIG.closestYear.rounds));
  });

  it('a game without screens yet opens the lobby, but Start says it is not ready', async () => {
    const backend = createFakeBackend();
    const kv = memoryKV();
    setupStore(kv).save(rememberSetup(null, defaultSetup('snippet')));
    const root = await open(kv, backend);
    chooseGame(root, 'snippet');
    q(root, '[data-action=create]')!.click();
    await tick();
    const code = q(root, '[data-room-code]')!.getAttribute('data-room-code')!;
    for (const name of ['Ann', 'Bo']) {
      const p = document.createElement('div');
      document.body.append(p);
      apps.push(await mountPhone(p, { backend, kv: memoryKV(), initialCode: code, confirmRejoin: false }) as unknown as HostApp);
      q<HTMLInputElement>(p, '#code')!.value = code;
      q<HTMLInputElement>(p, '#name')!.value = name;
      q<HTMLFormElement>(p, 'form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await tick();
    }
    await tick();
    const start = q<HTMLButtonElement>(root, '[data-action=start]')!;
    if (HOST_SCREENS.snippet) {
      expect(start.disabled).toBe(false);
    } else {
      expect(start.disabled).toBe(true);
      expect(start.textContent).toBe('Snippet is not ready yet');
    }
  });
});
