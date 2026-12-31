// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG } from '../logic';
import { createFakeBackend } from '../net';
import { memoryKV } from '../net';
import { mountHost, type HostApp } from './host';
import { mountPhone, type PhoneApp } from './phone';
import { chooseGame, hostFromSetup, type SetupChoice } from './testHost';

const PAGE = 'https://example.test/game/';
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);

// Made-up songs, just enough for Start to deal a game.
const POOL = Array.from({ length: 6 }, (_, i) => ({
  id: `test-${i + 1}`, title: `Test Song ${i + 1}`, artists: [`Fake Band ${i + 1}`], featuredArtists: [],
  year: 1970 + i * 7, previewUrl: `https://audio.invalid/clip-${i + 1}.m4a`,
}));

function newRoot() {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
}

describe('lobby screens (host + phones, driven by the fake net layer)', () => {
  const apps: Array<{ stop(): Promise<void> }> = [];
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.stop();
    document.body.replaceChildren();
  });
  const track = <T extends { stop(): Promise<void> }>(a: T) => { apps.push(a); return a; };

  async function startHost(backend = createFakeBackend(), kv = memoryKV(), setup: SetupChoice = {}) {
    const root = newRoot();
    const app = track(await mountHost(root, { tutorial: false, backend, kv, pageUrl: () => PAGE, loadPool: async () => POOL }));
    hostFromSetup(root, setup); // the setup screen comes first; Host game makes the room
    await tick();
    return { root, app, backend, kv };
  }
  async function startPhone(backend: ReturnType<typeof createFakeBackend>, kv = memoryKV(), code = '', confirmRejoin = false) {
    const root = newRoot();
    const app = track(await mountPhone(root, { backend, kv, initialCode: code, confirmRejoin }));
    return { root, app, kv };
  }
  async function submitJoin(root: HTMLElement, code: string, name: string) {
    q<HTMLInputElement>(root, '#code')!.value = code;
    q<HTMLInputElement>(root, '#name')!.value = name;
    q<HTMLFormElement>(root, 'form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await tick();
  }
  const roomCode = (host: HTMLElement) => q(host, '[data-room-code]')!.getAttribute('data-room-code')!;
  const names = (host: HTMLElement) => [...host.querySelectorAll('[data-player]')].map((e) => e.getAttribute('data-player'));

  it('copies the invite link for friends who are somewhere else', async () => {
    const { root } = await startHost();
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { copied = t; } } });
    q<HTMLButtonElement>(root, '[data-action=copy-invite]')!.click();
    await tick();
    expect(copied).toBe(`${PAGE}#/join/${roomCode(root)}`);
    expect(q(root, '[data-action=copy-invite]')!.textContent).toContain('Link copied');
  });

  it('shows the invite link to copy by hand when the clipboard is blocked', async () => {
    const { root } = await startHost();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
    const exec = document.execCommand;
    document.execCommand = () => false;
    try {
      q<HTMLButtonElement>(root, '[data-action=copy-invite]')!.click();
      await tick();
      expect(q(root, '[data-invite-link]')!.textContent).toContain(`#/join/${roomCode(root)}`);
    } finally { document.execCommand = exec; }
  });

  it('creates a room and shows the code, the join address and a QR code', async () => {
    const { root } = await startHost();
    expect(roomCode(root)).toMatch(/^[A-Z]{4}$/);
    expect(root.textContent).toContain('example.test/game');
    expect(q(root, '.qr svg')).not.toBeNull();
    expect((q(root, '[data-action=start]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('joins 3 phones, rejects a duplicate name kindly, and keeps seats across refreshes', async () => {
    const backend = createFakeBackend();
    const host = await startHost(backend);
    await tick();
    const code = roomCode(host.root);

    const phones = [];
    for (const name of ['Ann', 'Bo', 'Cy']) {
      const p = await startPhone(backend, memoryKV(), code);
      await submitJoin(p.root, code, name);
      expect(q(p.root, '[data-state=waiting]')).not.toBeNull();
      phones.push({ ...p, name });
    }
    await tick();
    expect(names(host.root).sort()).toEqual(['Ann', 'Bo', 'Cy']);
    expect(q(host.root, '[data-count]')!.getAttribute('data-count')).toBe('3');
    expect((q(host.root, '[data-action=start]') as HTMLButtonElement).disabled).toBe(false);

    // A fourth phone cannot take a name that is in use, and is told so in plain words.
    const dup = await startPhone(backend, memoryKV(), code);
    await submitJoin(dup.root, code, 'Bo');
    const msg = q(dup.root, '[data-message=name]')!;
    expect(msg.hidden).toBe(false);
    expect(msg.textContent).toContain('Bo is taken. Try Bo2?');
    expect(q(dup.root, '[data-action=join]')!.textContent).toBe('Pick another name'); // disabled, with the reason
    expect((q(dup.root, '[data-action=join]') as HTMLButtonElement).disabled).toBe(true);
    expect(q(dup.root, '[data-state=waiting]')).toBeNull();
    expect(names(host.root)).toHaveLength(3);
    // "Use Bo2" fills the suggestion in, and that name joins.
    q(dup.root, '[data-action=use-suggestion]')!.click();
    expect(q<HTMLInputElement>(dup.root, '#name')!.value).toBe('Bo2');
    expect(q(dup.root, '[data-message=name]')!.hidden).toBe(true);
    q<HTMLFormElement>(dup.root, 'form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await tick();
    expect(q(dup.root, '[data-state=waiting]')).not.toBeNull();
    await tick();
    expect(names(host.root).sort()).toEqual(['Ann', 'Bo', 'Bo2', 'Cy']);
    await dup.app.stop();
    await tick();
    expect(names(host.root).filter((n) => n === 'Bo')).toHaveLength(1);

    // Refresh phone "Bo": stop the page, mount again with the same browser storage. Same seat, no new player.
    const bo = phones[1];
    await bo.app.stop();
    const reopened = await startPhone(backend, bo.kv, code);
    await tick();
    expect(q(reopened.root, '[data-you]')!.getAttribute('data-you')).toBe('Bo');
    expect(q(reopened.root, '[data-state=waiting]')).not.toBeNull();
    expect(q(reopened.root, '#name')).toBeNull(); // no join form: it went straight back to its seat
    expect(names(host.root).sort()).toEqual(['Ann', 'Bo', 'Bo2', 'Cy']); // Bo2 closed the page: still listed, as away
  });

  it('a refreshed host page starts a brand new game; nothing about the old one is remembered', async () => {
    const backend = createFakeBackend();
    const kv = memoryKV();
    const first = await startHost(backend, kv);
    await tick();
    const oldCode = roomCode(first.root);
    await first.app.stop();
    first.root.remove();

    const again = await startHost(backend, kv); // the host page opened again, same browser
    await tick();
    expect(again.root.textContent).not.toContain(oldCode); // the old game does not come back
    expect(q(again.root, '[data-saved-game]')).toBeNull(); // and there is no list of past games
    expect(roomCode(again.root)).not.toBe(oldCode);
  });

  it('wipes the host credentials that earlier versions saved in the browser', async () => {
    const kv = memoryKV();
    kv.setItem('jukebox.host', JSON.stringify({ code: 'ABCD', roomId: 'x', hostToken: 'y' }));
    kv.setItem('jukebox.hosts', JSON.stringify([{ code: 'ABCD', roomId: 'x', hostToken: 'y' }]));
    await startHost(createFakeBackend(), kv);
    expect(kv.getItem('jukebox.host')).toBeNull();
    expect(kv.getItem('jukebox.hosts')).toBeNull();
  });

  it('creating a game keeps only the choices in the browser, never the room', async () => {
    const kv = memoryKV();
    const saved: string[] = [];
    const spy = { getItem: (k: string) => kv.getItem(k), setItem: (k: string, v: string) => { saved.push(k); kv.setItem(k, v); }, removeItem: (k: string) => kv.removeItem(k) };
    const { root } = await startHost(createFakeBackend(), spy, { mode: 'timeline', targetCards: 9 });
    await tick();
    const code = roomCode(root);
    expect(saved).toEqual(['jukebox.setup']);
    const stored = kv.getItem('jukebox.setup')!;
    expect(stored).not.toContain(code);
    expect(stored).not.toMatch(/hostToken|roomId/);
    expect(JSON.parse(stored)).toMatchObject({ last: 'timeline', games: { timeline: { length: 9 } } });
  });

  it('reports a game as open once it exists (so a new deploy never reloads a live game)', async () => {
    const { app } = await startHost();
    expect(app.hosting()).toBe(true);
  });

  it('opens on Choose a game (no room yet), Closest Year first; Next shows its Setup page with the defaults; Host game makes the room', async () => {
    const backend = createFakeBackend();
    let made = 0;
    const real = backend.createRoom.bind(backend);
    backend.createRoom = (async (...a: Parameters<typeof real>) => { made++; return real(...a); }) as typeof backend.createRoom;
    const root = newRoot();
    const app = track(await mountHost(root, { tutorial: false, backend, kv: memoryKV(), pageUrl: () => PAGE, loadPool: async () => POOL }));
    await tick();
    expect(q(root, '[data-stage=setup]')).not.toBeNull();
    expect(q(root, '[data-room-code]')).toBeNull();
    expect(made).toBe(0);
    expect(app.hosting()).toBe(false);
    expect(q(root, 'a[data-action=home]')!.getAttribute('href')).toBe('#/');
    // Choose a game: four cards in the registry's order, none chosen yet (Nathan: the host must pick one).
    expect(q(root, '[data-view=pick]')).not.toBeNull();
    expect([...root.querySelectorAll('[data-mode]')].map((e) => e.getAttribute('data-mode'))).toEqual(['blitz', 'snippet', 'closest_year', 'timeline']);
    expect(root.querySelectorAll('.game-card[aria-checked=true]').length).toBe(0);
    expect(q<HTMLButtonElement>(root, '[data-action=use-game]')!.disabled).toBe(true);
    expect(q(root, '[data-action=pick-back]')).toBeNull(); // nothing to go back to
    q(root, '[data-mode=closest_year]')!.click();
    expect(q(root, '[data-mode=closest_year]')!.getAttribute('aria-checked')).toBe('true');
    q(root, '[data-action=use-game]')!.click();
    // Defaults: Closest Year, 40 s, 15 rounds, every decade, sound on the host screen.
    // The Setup page: the game's header, sound and length; everything else is summed up on the More options card.
    expect(q(root, '[data-view=main][data-game=closest_year]')).not.toBeNull();
    expect(q(root, '[data-crumbs]')!.getAttribute('data-crumbs')).toBe('HOST A GAME › CLOSEST YEAR');
    expect(q(root, '[data-action=change-game]')).not.toBeNull();
    expect(q(root, '[data-setting=name-target]')).toBeNull(); // Closest Year has no names row
    expect(q(root, '[data-setting=rounds] .stepper-value')!.textContent).toBe(String(CONFIG.closestYear.rounds));
    expect(q(root, '[data-audio=host]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(root, '[data-audio=phones]')!.getAttribute('aria-pressed')).toBe('false');
    expect(q(root, '[data-setting=roundSeconds]')).toBeNull();
    expect(q(root, '[data-summary]')!.textContent).toBe(`All decades · ${CONFIG.roundSeconds} s to answer`);
    expect(q(root, '[data-changed]')).toBeNull();
    expect(q(root, '[data-rules]')!.textContent).toContain('points by how close the year is');
    // More options: the song mix and the pacing, at their defaults; Done goes back.
    q(root, '[data-action=more-options]')!.click();
    expect(q(root, '[data-view=more]')).not.toBeNull();
    expect(q(root, '[data-crumbs]')!.getAttribute('data-crumbs')).toBe('HOST A GAME › CLOSEST YEAR › MORE OPTIONS');
    expect(q(root, '[data-setting=roundSeconds] .stepper-value')!.textContent).toBe(`${CONFIG.roundSeconds} s`);
    expect(root.querySelectorAll('[data-decade][aria-pressed=true]').length).toBe(root.querySelectorAll('[data-decade]').length);
    expect(q(root, '[data-setting=autoAdvance] .stepper-value')!.textContent).toBe('Off');
    expect(q(root, '[data-late-join=on]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(root, '[data-action=reset-more]')).toBeNull(); // nothing to reset
    q(root, '[data-action=more-done]')!.click();
    expect(q(root, '[data-view=main]')).not.toBeNull();

    q(root, '[data-action=create]')!.click();
    await tick();
    expect(made).toBe(1);
    expect(q(root, '[data-room-code]')).not.toBeNull();
    expect(app.hosting()).toBe(true);
  });

  it('the setup choices make the room; the lobby shows them (only the chosen game) and Change settings edits them', async () => {
    const backend = createFakeBackend();
    const { root } = await startHost(backend, memoryKV(), { mode: 'timeline', targetCards: 8, roundSeconds: 30, audio: 'phones' });
    expect(q(root, '[data-stage=lobby]')).not.toBeNull();
    // Only the chosen game is named; there is no switch to the other one.
    expect(q(root, '[data-mode-name]')!.getAttribute('data-mode-name')).toBe('timeline');
    expect(q(root, '[data-mode-name]')!.textContent).toBe('Timeline');
    expect(root.textContent).not.toContain('Closest Year');
    expect(q(root, '[data-mode]')).toBeNull();
    expect(q(root, '[data-facts]')!.textContent).toBe('· 8 cards to win · 30 s to answer');
    expect(q(root, '[data-setting=targetCards] .stepper-value')!.textContent).toBe('8');
    expect(q(root, '[data-setting=roundSeconds] .stepper-value')!.textContent).toBe('30 s');
    expect(q(root, '[aria-label^="More"]')).toBeNull(); // read-only in the lobby
    // The lobby's top line holds only the length and the timer; Change settings sits beside the Host menu.
    expect(q(root, '[data-setting=decades]')).toBeNull();
    expect(q(root, '[data-action=change-settings]')).not.toBeNull();

    // Change settings: the same screen, filled in; Save updates the same room (players keep their seats).
    const code = roomCode(root);
    const ann = await startPhone(backend, memoryKV(), code);
    await submitJoin(ann.root, code, 'Ann');
    await tick();
    q(root, '[data-action=change-settings]')!.click();
    expect(q(root, '[data-stage=setup][data-view=main][data-game=timeline]')).not.toBeNull();
    expect(q(root, '[data-crumbs]')!.getAttribute('data-crumbs')).toBe('CHANGE SETTINGS › TIMELINE');
    expect(q(root, '[data-setting=targetCards] .stepper-value')!.textContent).toBe('8');
    // Change game: the same Choose a game page, saying players stay; Use this game goes back to the Setup page.
    q(root, '[data-action=change-game]')!.click();
    expect(q(root, '[data-crumbs]')!.getAttribute('data-crumbs')).toBe('CHANGE SETTINGS › CHOOSE A GAME');
    expect(q(root, '[data-mode=timeline]')!.getAttribute('aria-checked')).toBe('true');
    expect(root.textContent).toContain('Players stay in the room');
    q(root, '[data-mode=closest_year]')!.click();
    expect(q(root, '[data-action=use-game]')!.textContent).toBe('Use this game');
    q(root, '[data-action=use-game]')!.click();
    expect(q(root, '[data-view=main][data-game=closest_year]')).not.toBeNull();
    expect(q(root, '[data-setting=rounds] .stepper-value')!.textContent).toBe(String(CONFIG.closestYear.rounds)); // its own length
    q(root, '[data-audio=host]')!.click();
    q(root, '[data-action=more-options]')!.click();
    q(root, '[data-decade="1950"]')!.click();
    q(root, '[aria-label="More: Auto-advance"]')!.click();
    q(root, '[data-late-join=off]')!.click();
    q(root, '[data-action=more-done]')!.click();
    expect(q(root, '[data-summary]')!.textContent).toBe(`60s–20s · ${CONFIG.roundSeconds} s to answer · Next song after 5 s · No late joiners`);
    expect(q(root, '[data-changed]')!.textContent).toBe('3 changed');
    q(root, '[data-action=save-settings]')!.click();
    await tick();
    expect(q(root, '[data-stage=lobby]')).not.toBeNull();
    expect(roomCode(root)).toBe(code);
    expect(q(root, '[data-mode-name]')!.textContent).toBe('Closest Year');
    expect(names(root)).toEqual(['Ann']);
    // The saved choices come back on Change settings.
    q(root, '[data-action=change-settings]')!.click();
    expect(q(root, '[data-audio=host]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(root, '[data-summary]')!.textContent).toBe(`60s–20s · ${CONFIG.roundSeconds} s to answer · Next song after 5 s · No late joiners`);
    q(root, '[data-action=cancel-settings]')!.click();
    await tick();
    // Cancel leaves everything as it was.
    q(root, '[data-action=change-settings]')!.click();
    q(root, '[data-action=change-game]')!.click();
    q(root, '[data-mode=timeline]')!.click();
    q(root, '[data-action=use-game]')!.click();
    q(root, '[data-action=cancel-settings]')!.click();
    await tick();
    expect(q(root, '[data-mode-name]')!.textContent).toBe('Closest Year');
  });

  it('if the room cannot be made, says so on the setup screen (choices kept) and Host game tries again', async () => {
    const backend = createFakeBackend();
    const real = backend.createRoom.bind(backend);
    let fail = true;
    backend.createRoom = (async (...a: Parameters<typeof real>) => { if (fail) throw new Error('offline'); return real(...a); }) as typeof backend.createRoom;
    const { root, app } = await startHost(backend, memoryKV(), { mode: 'timeline' });
    expect(app.hosting()).toBe(false);
    expect(q(root, '[role=alert]')).not.toBeNull();
    expect(q(root, 'a[data-action=home]')).not.toBeNull();
    expect(q(root, '[data-stage=setup][data-view=main][data-game=timeline]')).not.toBeNull();
    fail = false;
    q(root, '[data-action=create]')!.click();
    await tick();
    expect(roomCode(root)).toMatch(/^[A-Z]{4}$/);
    expect(q(root, '[data-mode-name]')!.getAttribute('data-mode-name')).toBe('timeline');
  });

  it('two games can be hosted at once, each with its own players', async () => {
    const backend = createFakeBackend();
    const h1 = await startHost(backend);
    const h2 = await startHost(backend);
    await tick();
    const c1 = roomCode(h1.root);
    const c2 = roomCode(h2.root);
    expect(c1).not.toBe(c2);
    const p = await startPhone(backend, memoryKV(), c1);
    await submitJoin(p.root, c1, 'Ann');
    await tick();
    expect(names(h1.root)).toEqual(['Ann']);
    expect(names(h2.root)).toEqual([]);
  });

  it('changes the win target in Timeline mode and stays inside the allowed range', async () => {
    const root = newRoot();
    track(await mountHost(root, { tutorial: false, backend: createFakeBackend(), kv: memoryKV(), pageUrl: () => PAGE, loadPool: async () => POOL }));
    await tick();
    expect(q(root, '[data-mode=blitz]')!.getAttribute('aria-checked')).toBe('false'); // nothing preselected; shown first
    expect(q(root, '[data-mode]')!.getAttribute('data-mode')).toBe('blitz');
    q(root, '[data-mode=timeline]')!.click();
    q(root, '[data-action=use-game]')!.click();
    await tick();
    const read = () => Number(q(root, '[data-setting=targetCards] .stepper-value')!.textContent);
    const before = read();
    q(root, '[data-setting=targetCards] [aria-label^="More"]')!.click();
    await tick();
    expect(read()).toBe(before + 1);
    for (let i = 0; i < 40; i++) { q(root, '[data-setting=targetCards] [aria-label^="More"]')!.click(); await tick(2); }
    await tick();
    expect(read()).toBeLessThanOrEqual(20);
  });

  it('offers genres and Hits / Everything / Deep cuts only once the songs have that data', async () => {
    const plain = newRoot();
    track(await mountHost(plain, { tutorial: false, backend: createFakeBackend(), kv: memoryKV(), pageUrl: () => PAGE, loadPool: async () => POOL }));
    await tick();
    chooseGame(plain);
    q(plain, '[data-action=more-options]')!.click();
    expect(q(plain, '[data-setting=genres]')).toBeNull();
    expect(q(plain, '[data-setting=popularity]')).toBeNull();

    const tagged = POOL.map((s, i) => ({ ...s, genres: i % 2 ? ['rock'] : ['pop', 'rock'], pop: i / 5 }));
    const root = newRoot();
    track(await mountHost(root, { tutorial: false, backend: createFakeBackend(), kv: memoryKV(), pageUrl: () => PAGE, loadPool: async () => tagged }));
    await tick();
    chooseGame(root);
    q(root, '[data-action=more-options]')!.click();
    expect(q(root, '[data-popularity=everything]')!.getAttribute('aria-pressed')).toBe('true'); // default: no change to picks
    expect(q(root, '[data-genre=pop]')!.getAttribute('aria-pressed')).toBe('true');
    for (const g of ['pop', 'hiphop', 'rnb', 'country', 'dance', 'alternative', 'other']) { q(root, `[data-genre=${g}]`)!.click(); await tick(2); }
    q(root, '[data-genre=rock]')!.click(); // the last genre stays on
    await tick(2);
    expect(q(root, '[data-genre=rock]')!.getAttribute('aria-pressed')).toBe('true');
    q(root, '[data-popularity=hits]')!.click();
    await tick(2);
    expect(q(root, '[data-action=create]')).not.toBeNull(); // Host game is on both views
    q(root, '[data-action=more-done]')!.click();
    expect(q(root, '[data-summary]')!.textContent).toContain('Hits · All decades · Rock ·');
    q(root, '[data-action=create]')!.click();
    await tick(30);
    // The room keeps them: Change settings shows them again.
    q(root, '[data-action=change-settings]')!.click();
    expect(q(root, '[data-summary]')!.textContent).toContain('Hits · All decades · Rock ·');
  });

  it('player chips keep the name whole on one line: name element with a title; Kick a player shows a remove button', async () => {
    const backend = createFakeBackend();
    const host = await startHost(backend);
    await tick();
    const code = roomCode(host.root);
    const ann = await startPhone(backend, memoryKV(), code);
    await submitJoin(ann.root, code, 'Annabelle');
    await tick();
    const row = q(host.root, '[data-player=Annabelle]')!;
    expect(q(row, '.player-name')!.textContent).toBe('Annabelle');
    expect(q(row, '.player-name')!.getAttribute('title')).toBe('Annabelle');
    expect(q(row, '[data-action=kick]')).toBeNull(); // hidden until the host asks to kick
    q(host.root, '[data-action=host-menu]')!.click();
    q(host.root, '[data-action=kick-mode]')!.click();
    await tick();
    expect(q(host.root, '[data-player=Annabelle] [data-action=kick]')).not.toBeNull();
  });

  it('kicks a player with a two-tap confirm; their phone returns to the join form and the name is free', async () => {
    const backend = createFakeBackend();
    const host = await startHost(backend);
    await tick();
    const code = roomCode(host.root);
    const ann = await startPhone(backend, memoryKV(), code);
    await submitJoin(ann.root, code, 'Ann');
    const bo = await startPhone(backend, memoryKV(), code);
    await submitJoin(bo.root, code, 'Bo');
    await tick();

    const kickBtn = () => q(host.root, '[data-player=Bo] [data-action=kick]')!;
    q(host.root, '[data-action=kick-start]')!.click(); // "Remove a player" beside the Players heading
    await tick();
    kickBtn().click(); // first tap only arms it
    await tick();
    expect(names(host.root)).toContain('Bo');
    expect(kickBtn().textContent).toBe('Remove?');
    kickBtn().click();
    await tick();
    expect(names(host.root)).toEqual(['Ann']);
    await tick();
    expect(q(bo.root, '[data-ended=kicked]')).not.toBeNull();
    expect(bo.root.textContent).toMatch(/host removed you/i);
    q(bo.root, '[data-action=join-another]')!.click(); // back to the join form, code filled in
    expect(q(bo.root, '#name')).not.toBeNull();
    expect(q<HTMLInputElement>(bo.root, '#code')!.value).toBe(code);

    const again = await startPhone(backend, memoryKV(), code);
    await submitJoin(again.root, code, 'Bo');
    expect(q(again.root, '[data-state=waiting]')).not.toBeNull();
  });

  it('starts the game once 2 players are in, and phones stop saying "waiting"', async () => {
    const backend = createFakeBackend();
    const host = await startHost(backend);
    await tick();
    const code = roomCode(host.root);
    const phones = [];
    for (const name of ['Ann', 'Bo']) {
      const p = await startPhone(backend, memoryKV(), code);
      await submitJoin(p.root, code, name);
      phones.push(p);
    }
    await tick();
    q(host.root, '[data-action=start]')!.click();
    await tick();
    expect(q(host.root, '[data-stage=between]')).not.toBeNull(); // the host moved on to the game screens
    // Phones move on to the game screens too (the lobby "waiting" line is gone).
    for (const p of phones) {
      expect(q(p.root, '[data-stage=waiting]')).not.toBeNull();
      expect(q(p.root, '[data-state=waiting]')).toBeNull();
    }
  });

  it('tells a phone about a wrong room code and a short code without joining', async () => {
    const backend = createFakeBackend();
    const p = await startPhone(backend);
    await submitJoin(p.root, 'AB', 'Zed');
    // A short code cannot be sent: the button says why.
    q(p.root, '#code')!.dispatchEvent(new Event('input'));
    expect(q(p.root, '[data-action=join]')!.textContent).toBe('Enter the room code');
    expect((q(p.root, '[data-action=join]') as HTMLButtonElement).disabled).toBe(true);
    await submitJoin(p.root, 'ZZZZ', 'Zed');
    const msg = q(p.root, '[data-message=code]')!;
    expect(msg.hidden).toBe(false);
    expect(msg.textContent).toBe('No game uses ZZZZ. Check the code on the host’s screen.');
    expect(p.root.querySelectorAll('.code-box.bad').length).toBe(4);
    expect(q(p.root, '[data-action=join]')!.textContent).toBe('Fix the room code');
    // Typing a different code clears the error.
    q<HTMLInputElement>(p.root, '#code')!.value = 'ZZZY';
    q(p.root, '#code')!.dispatchEvent(new Event('input'));
    expect(q(p.root, '[data-message=code]')!.hidden).toBe(true);
    expect(q(p.root, '[data-action=join]')!.textContent).toBe('Join game');
  });

  /** Bo joins, then closes the page. */
  async function boWasHere() {
    const backend = createFakeBackend();
    const code = roomCode((await startHost(backend)).root);
    const kv = memoryKV();
    const first = await startPhone(backend, kv, code);
    await submitJoin(first.root, code, 'Bo');
    await first.app.stop();
    return { backend, code, kv };
  }
  const you = (root: HTMLElement) => q(root, '[data-you]')?.getAttribute('data-you');
  const HOUR = 3_600_000;

  it('Join game always opens on an empty code box; a game from a moment ago is only a card on it', async () => {
    const { backend, code, kv } = await boWasHere();
    const again = await startPhone(backend, kv, '', true);
    expect(q<HTMLInputElement>(again.root, '#code')!.value).toBe('');
    expect(q(again.root, '[data-action=home]')!.getAttribute('href')).toBe('#/');
    expect(q(again.root, `[data-back=${code}]`)!.textContent).toContain('Bo');
    q(again.root, '[data-action=rejoin]')!.click();
    await tick();
    expect(you(again.root)).toBe('Bo');
  });

  it('a game from yesterday is not offered, not even after a reload, but its code and name still work', async () => {
    const { backend, code, kv } = await boWasHere();
    backend.advance(24 * HOUR);
    for (const fresh of [true, false]) {
      const p = await startPhone(backend, kv, '', fresh);
      expect(q(p.root, '[data-back]')).toBeNull();
      expect(q<HTMLInputElement>(p.root, '#code')!.value).toBe('');
      await p.app.stop();
    }
    const back = await startPhone(backend, kv, '', true);
    await submitJoin(back.root, code, 'Bo');
    expect(you(back.root)).toBe('Bo');
  });

  it('a game that has ended leaves a plain join form', async () => {
    const { backend, code, kv } = await boWasHere();
    const creds = backend.hostCredsFor(code);
    await backend.hostDeleteRoom(creds.roomId, creds.hostToken);
    const p = await startPhone(backend, kv, '', true);
    expect(q<HTMLInputElement>(p.root, '#code')!.value).toBe('');
    expect(p.root.textContent).not.toContain('has ended');
  });

  it('the link to the same room fills in code and name; another name on this phone is another player', async () => {
    const { backend, code, kv } = await boWasHere();
    const p = await startPhone(backend, kv, code, true);
    expect(q<HTMLInputElement>(p.root, '#code')!.value).toBe(code);
    expect(q<HTMLInputElement>(p.root, '#name')!.value).toBe('Bo');
    await submitJoin(p.root, code, 'Cy');
    expect(you(p.root)).toBe('Cy');
  });

  it('a reload mid-game goes straight back in', async () => {
    const { backend, code, kv } = await boWasHere();
    const p = await startPhone(backend, kv, code, false);
    await tick();
    expect(you(p.root)).toBe('Bo');
  });

  it('the host ends the room: phones show "The host ended the game"', async () => {
    const backend = createFakeBackend();
    const host = await startHost(backend);
    const code = roomCode(host.root);
    const p = await startPhone(backend, memoryKV(), code);
    await submitJoin(p.root, code, 'Ann');
    const creds = backend.hostCredsFor(code);
    await backend.hostDeleteRoom(creds.roomId, creds.hostToken);
    await tick();
    expect(q(p.root, '[data-ended=ended]')).not.toBeNull();
    expect(p.root.textContent).toContain(`Room ${code} is closed`);
    q(p.root, '[data-action=join-another]')!.click();
    expect(q(p.root, '#code')).not.toBeNull();
  });

  it('a shaky connection while joining never costs the seat: the phone keeps trying', async () => {
    const { root: host, backend } = await startHost();
    const real = backend.subscribe;
    let fails = 1;
    backend.subscribe = async (...a) => { if (fails-- > 0) throw new Error('subscribe: CHANNEL_ERROR'); return real(...a); };
    const p = await startPhone(backend);
    await submitJoin(p.root, roomCode(host), 'Ann');
    expect(q(p.root, '[data-page=ended]')).toBeNull();
    await new Promise((r) => setTimeout(r, CONFIG.net.retrySeconds * 1000 + 100));
    await tick();
    expect(q(p.root, '[data-count]')!.textContent).toBe('1 here'); // following the room again
  });

  it('phones list a player who dropped as away, not missing', async () => {
    const { root: host, backend } = await startHost();
    const code = roomCode(host);
    const p = await startPhone(backend);
    await submitJoin(p.root, code, 'Ann');
    const bo = await backend.joinRoom({ code, name: 'Bo', seatToken: null, maxPlayers: 20, maxNameLength: 20 });
    if (!bo.ok) throw new Error('join failed');
    await backend.seatPing(bo.seat_token, false);
    await tick();
    expect(q(p.root, '[data-count]')!.textContent).toBe('1 here · 1 away');
    expect(q(p.root, '[data-player=Bo]')!.textContent).toBe('Bo · away');
  });

  it('a dropped connection shows "Reconnecting…" after a moment, and it goes away when the line is back', async () => {
    const before = { ...CONFIG.net };
    CONFIG.net.reconnectingAfterSeconds = 0.03;
    CONFIG.net.offlineProbeSeconds = 0.02;
    try {
      const backend = createFakeBackend();
      const host = await startHost(backend);
      const code = roomCode(host.root);
      let down = false;
      const ping = backend.seatPing.bind(backend);
      backend.seatPing = (t, c) => (down ? Promise.reject(new Error('offline')) : ping(t, c));
      const p = await startPhone(backend, memoryKV(), code);
      await submitJoin(p.root, code, 'Ann');
      const cover = () => document.querySelector<HTMLElement>('[data-reconnecting]')!;
      down = true;
      window.dispatchEvent(new Event('offline'));
      await new Promise((r) => setTimeout(r, 80));
      expect(cover().hidden).toBe(false);
      expect(cover().textContent).toContain('Reconnecting…');
      expect(cover().querySelector('[data-action=reload]')).not.toBeNull();
      down = false;
      await new Promise((r) => setTimeout(r, 80)); // the next probe gets through
      expect(cover().hidden).toBe(true);
    } finally {
      Object.assign(CONFIG.net, before);
    }
  });

  it('the host screen closes: "Waiting for the host…", then "has closed" with Join another game; it clears if the host is back', async () => {
    const before = { ...CONFIG.net };
    CONFIG.net.hostAwaySeconds = 0.03;
    CONFIG.net.hostGoneSeconds = 0.08;
    try {
      const backend = createFakeBackend();
      const host = await startHost(backend);
      const code = roomCode(host.root);
      const p = await startPhone(backend, memoryKV(), code);
      await submitJoin(p.root, code, 'Ann');
      const cover = () => document.querySelector<HTMLElement>('[data-host-away]')!;
      await new Promise((r) => setTimeout(r, 120));
      expect(cover().hidden).toBe(true); // the host is here: nothing shows

      // The host tab closes (the room is still there: nobody pressed End game).
      await host.app.stop();
      await new Promise((r) => setTimeout(r, 50));
      expect(cover().hidden).toBe(false);
      expect(cover().querySelector('[data-host-stage=away]')).not.toBeNull();
      expect(cover().textContent).toContain('Waiting for the host…');
      await new Promise((r) => setTimeout(r, 60));
      expect(cover().querySelector('[data-host-stage=gone]')).not.toBeNull();
      expect(cover().textContent).toContain('The host’s screen has closed');

      // The host screen comes back (its connection returns): the cover goes away on its own.
      const stopWatch = await backend.watchPresence(code, () => undefined);
      await tick();
      expect(cover().hidden).toBe(true);
      await stopWatch();
      await new Promise((r) => setTimeout(r, 120));
      expect(cover().hidden).toBe(false);

      // Join another game: back to the join form, name kept, the old seat forgotten.
      cover().querySelector<HTMLElement>('[data-action=join-another]')!.click();
      await tick();
      expect(cover().hidden).toBe(true);
      expect(q<HTMLInputElement>(p.root, '#name')!.value).toBe('Ann');
      expect(q<HTMLInputElement>(p.root, '#code')!.value).toBe('');
    } finally {
      Object.assign(CONFIG.net, before);
    }
  });

  it('a phone opened for an old code that joins a new game stays in the new game after a reload', async () => {
    const backend = createFakeBackend();
    const oldHost = await startHost(backend);
    const oldCode = roomCode(oldHost.root);
    const newHost = await startHost(backend);
    const newCode = roomCode(newHost.root);
    history.replaceState(null, '', `#/join/${oldCode}`); // the page was opened from the old game's QR code
    const kv = memoryKV();
    const p = await startPhone(backend, kv, oldCode);
    await submitJoin(p.root, newCode, 'Ann'); // ...then joined the new game by typing its code
    await tick();
    expect(location.hash).toBe(`#/join/${newCode}`); // the address follows the game
    await p.app.stop();
    // A reload reads the code from the address: back in the new game, not the join form with the old code.
    const again = await startPhone(backend, kv, location.hash.split('/')[2], false);
    await tick(); await tick();
    expect(q(again.root, '[data-you]')).not.toBeNull();
    expect(q<HTMLInputElement>(again.root, '#code')).toBeNull();
  });

  it('after the final results, the host screen leaving closes the old game on the phones', async () => {
    const before = { ...CONFIG.net };
    CONFIG.net.hostAwaySeconds = 0.03;
    CONFIG.net.hostGoneSeconds = 0.08;
    try {
      const backend = createFakeBackend();
      const host = await startHost(backend);
      const code = roomCode(host.root);
      const p = await startPhone(backend, memoryKV(), code);
      await submitJoin(p.root, code, 'Ann');
      const creds = backend.hostCredsFor(code);
      await backend.hostUpdateRoom(creds.roomId, creds.hostToken, { status: 'over' });
      await new Promise((r) => setTimeout(r, 60));
      await host.app.stop(); // the host closes the tab (the room is still there)
      await new Promise((r) => setTimeout(r, 120));
      expect(q(p.root, '[data-ended=ended]')).not.toBeNull();
      expect(p.root.textContent).toContain('The host ended the game');
    } finally {
      Object.assign(CONFIG.net, before);
    }
  });

  it('End game shows "The host ended the game", never the host-away cover', async () => {
    const before = { ...CONFIG.net };
    CONFIG.net.hostAwaySeconds = 0.03;
    try {
      const backend = createFakeBackend();
      const host = await startHost(backend);
      const code = roomCode(host.root);
      const p = await startPhone(backend, memoryKV(), code);
      await submitJoin(p.root, code, 'Ann');
      const creds = backend.hostCredsFor(code);
      await host.app.stop(); // the host page lets go of presence first…
      await backend.hostDeleteRoom(creds.roomId, creds.hostToken); // …then the room is deleted
      await new Promise((r) => setTimeout(r, 80));
      expect(q(p.root, '[data-ended=ended]')).not.toBeNull();
      expect(document.querySelector<HTMLElement>('[data-host-away]')?.hidden ?? true).toBe(true);
    } finally {
      Object.assign(CONFIG.net, before);
    }
  });

  it('Change name in the lobby: taken names get a suggestion, the host list updates live, a refresh keeps the new name', async () => {
    const backend = createFakeBackend();
    const host = await startHost(backend);
    const code = roomCode(host.root);
    const kv = memoryKV();
    const sam = await startPhone(backend, kv, code);
    await submitJoin(sam.root, code, 'Sam');
    const ana = await startPhone(backend, memoryKV(), code);
    await submitJoin(ana.root, code, 'Ana');
    await tick();
    expect(names(host.root).sort()).toEqual(['Ana', 'Sam']);

    // Cancel leaves everything as it was.
    q(sam.root, '[data-action=change-name]')!.click();
    expect(q(sam.root, '[data-state=renaming]')).not.toBeNull();
    expect(q<HTMLInputElement>(sam.root, '#new-name')!.value).toBe('Sam');
    expect(q(sam.root, '.ph-players')).toBeNull(); // the form takes the Players card's place
    q(sam.root, '[data-action=cancel-rename]')!.click();
    expect(q(sam.root, '[data-state=waiting]')).not.toBeNull();

    // A name in use: the Join screen's error and suggestion.
    q(sam.root, '[data-action=change-name]')!.click();
    const input = q<HTMLInputElement>(sam.root, '#new-name')!;
    input.value = 'ana';
    input.dispatchEvent(new Event('input'));
    q(sam.root, '[data-action=save-name]')!.click();
    await tick();
    const msg = q(sam.root, '[data-message=rename]')!;
    expect(msg.hidden).toBe(false);
    expect(msg.textContent).toContain('ana is taken. Try ana2?');
    expect(q(sam.root, '[data-action=save-name]')!.textContent).toBe('Pick another name');
    // A player joining while the form is open does not wipe what is typed.
    const cy = await startPhone(backend, memoryKV(), code);
    await submitJoin(cy.root, code, 'Cy');
    await tick();
    expect(q(sam.root, '#new-name')).toBe(input);
    q(sam.root, '[data-action=use-suggestion]')!.click();
    expect(input.value).toBe('ana2');
    q(sam.root, '[data-action=save-name]')!.click();
    await tick();

    // Saved: the phone says hello with the new name, the host's grid has it without a refresh.
    expect(q(sam.root, '[data-state=waiting]')).not.toBeNull();
    expect(q(sam.root, '.ph-title')!.textContent).toBe('You’re in, ana2');
    expect(q(sam.root, '.ph-name-chip.you')!.textContent).toBe('ana2 (you)');
    await tick();
    expect(names(host.root).sort()).toEqual(['Ana', 'Cy', 'ana2']);
    expect(JSON.parse(kv.getItem('jukebox.seat')!).name).toBe('ana2');

    // A refresh keeps the new name; the old one is free for someone new.
    await sam.app.stop();
    const again = await startPhone(backend, kv, code);
    await tick();
    expect(q(again.root, '.ph-title')!.textContent).toBe('You’re in, ana2');
    const late = await startPhone(backend, memoryKV(), code);
    await submitJoin(late.root, code, 'Sam');
    expect(q(late.root, '[data-state=waiting]')).not.toBeNull();

    // Once the game starts there is no Change name.
    q(host.root, '[data-action=start]')!.click();
    await tick(30);
    expect(q(again.root, '[data-action=change-name]')).toBeNull();
  });
});
