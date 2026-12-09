// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG, type GameSong } from '../logic';
import { createFakeBackend, memoryKV } from '../net';
import { mountHost, type HostApp } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone, type PhoneApp } from './phone';
import { hostFromSetup } from './testHost';
import { loadSuggesters, resetSuggesters } from './names';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 8 }, (_, i) => ({
  id: `bze-${String(i + 1).padStart(3, '0')}`,
  title: `Quibble Moon ${i + 1}`,
  artists: [`Snorkel Parade ${i + 1}`],
  featuredArtists: [],
  year: 1975 + i,
  previewUrl: `https://audio.invalid/bze-${i + 1}.m4a`,
}));

const wait = async (n = 15) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(20); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
const type = (p: HTMLElement, text: string) => { const i = q<HTMLInputElement>(p, '[data-role=guess]')!; i.value = text; fire(i, 'input'); };
const submit = (p: HTMLElement) => fire(q(p, '.guess-row')!, 'submit');

describe('Blitz end to end (host + 3 phones, fake network, fake audio)', () => {
  const saved = { ...CONFIG.blitz };
  const apps: Array<{ stop(): Promise<void> }> = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  beforeEach(() => {
    // Short waits so the test runs in a few seconds; the rules are the same.
    CONFIG.blitz.countdownMs = 300;
    CONFIG.blitz.lockoutMs = 500;
    resetSuggesters();
    void loadSuggesters(async () => ({ titles: POOL.map((s) => s.title), artists: POOL.map((s) => s.artists[0]) }));
  });
  afterEach(async () => {
    Object.assign(CONFIG.blitz, saved);
    clearInterval(ticker);
    for (const a of apps.splice(0)) await a.stop();
    document.body.replaceChildren();
    resetSuggesters();
  });

  it('plays a song: get ready, suggestions, got it / not it / lockout / out, reveal with Count it, next song', async () => {
    const backend = createFakeBackend(Date.now());
    let last = Date.now();
    ticker = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 20); // the database clock follows real time
    const played: string[] = [];
    const player: ClipPlayer = { play: async (u) => { played.push(u); }, stop: () => undefined, onError: () => undefined };
    const hostRoot = root();
    const host: HostApp = await mountHost(hostRoot, {
      tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/', loadPool: async () => POOL, player, rng: () => 0.5,
    });
    apps.push(host);
    hostFromSetup(hostRoot);
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const creds = backend.hostCredsFor(code);
    // The setup screen is another agent's work in progress: switch the room to Blitz directly.
    await backend.hostUpdateRoom(creds.roomId, creds.hostToken, { mode: 'blitz', settings: { blitzSongs: 5, blitzSeconds: 20, nameTarget: 'title' } });

    const phones: HTMLElement[] = [];
    for (const name of ['Ana', 'Ben', 'Cy']) {
      const r = root();
      apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '' }) as PhoneApp);
      q<HTMLInputElement>(r, '#code')!.value = code;
      q<HTMLInputElement>(r, '#name')!.value = name;
      fire(q(r, 'form')!, 'submit');
      await until(() => !!q(r, '[data-you]'), `${name} joined`);
      phones.push(r);
    }
    const [ana, ben, cy] = phones;
    await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')?.disabled ?? true), 'start enabled');
    q(hostRoot, '[data-action=start]')!.click();
    await until(() => q(hostRoot, '[data-stage=between]') !== null, 'host between songs');
    expect(hostRoot.textContent).toContain('SONG 1 / 5');
    await until(() => phones.every((p) => q(p, '[data-stage=waiting]') !== null), 'phones waiting');

    // First song: host counts down, phones show the answer box (Submit off until the song starts).
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening]') !== null, 'listening');
    await until(() => phones.every((p) => q(p, '[data-blitz]') !== null), 'answer boxes');
    for (const p of phones) expect(p.textContent).not.toContain('Quibble Moon'); // nothing about the song before the reveal
    await until(() => q(hostRoot, '[data-countdown]')?.getAttribute('data-phase') === 'playing', 'song playing on the host');
    await until(() => played.length === 1, 'clip streamed on the host');
    expect(played[0]).toMatch(/^https:\/\/audio\.invalid\//);
    const state = await backend.hostGetState(creds.roomId, creds.hostToken);
    const song = POOL.find((s) => s.id === state.round!.song_id)!;

    // Ana: types the start, taps the right suggestion.
    type(ana, 'quibble');
    await until(() => ana.querySelectorAll('[data-suggestion]').length > 0, 'suggestions');
    expect(ana.querySelectorAll('[data-suggestion]').length).toBe(CONFIG.guessing.suggestions); // top 4 of the 8 that match
    type(ana, song.title);
    q(ana, `[data-suggestion="${song.title}"]`)!.click();
    await until(() => q(ana, '[data-stage=got]') !== null, 'Ana got it');
    expect(q(ana, '[data-stage=got]')!.textContent).toMatch(/Got it! \d+ points/);
    // The host lights Ana's name with her time, and shows no answer.
    await until(() => q(hostRoot, '.bz-roster [data-player=Ana][data-on=true] [data-time]') !== null, 'Ana lit on the host');
    expect(q(hostRoot, '[data-progress]')!.textContent).toBe('1 of 3 got it');
    expect(hostRoot.textContent).not.toContain(song.title);

    // Ben: wrong first, locked out, then right.
    type(ben, 'Nothing Like It');
    submit(ben);
    await until(() => /Not it · try again in/.test(q(ben, '[data-guess-status]')?.textContent ?? ''), 'Ben sees Not it with a countdown');
    expect(q<HTMLButtonElement>(ben, '[data-action=submit-guess]')!.disabled).toBe(true);
    await until(() => !q<HTMLButtonElement>(ben, '[data-action=submit-guess]')!.disabled, 'Ben may try again');
    expect(q(ben, '[data-guess-status]')!.textContent).toBe('Not it. Last try!');
    type(ben, song.title.toUpperCase());
    submit(ben);
    await until(() => q(ben, '[data-stage=got]') !== null, 'Ben got it');

    // Cy: two wrong tries, then out.
    type(cy, 'Wrong One');
    submit(cy);
    await until(() => !q<HTMLButtonElement>(cy, '[data-action=submit-guess]')!.disabled && /Last try/.test(q(cy, '[data-guess-status]')!.textContent ?? ''), 'Cy second try');
    type(cy, 'Totally Different');
    submit(cy);
    await until(() => q(cy, '[data-stage=out]') !== null || q(cy, '[data-stage=result]') !== null, 'Cy out of tries');

    // Everyone is done: the host reveals by itself.
    await until(() => q(hostRoot, '[data-stage=reveal]') !== null, 'host reveal');
    expect(q(hostRoot, '[data-answer-song]')!.textContent).toBe(song.title);
    const row = (n: string) => q(hostRoot, `.lb-row[data-player=${n}]`)!;
    expect(q(row('Ana'), '[data-order]')!.getAttribute('data-order')).toBe('1');
    expect(q(row('Ben'), '[data-order]')!.getAttribute('data-order')).toBe('2');
    expect(Number(row('Ana').getAttribute('data-round'))).toBeGreaterThanOrEqual(Number(row('Ben').getAttribute('data-round')));
    expect(row('Cy').getAttribute('data-round')).toBe('0');
    expect(row('Cy').querySelectorAll('[data-guess]').length).toBe(2);
    // Count it on Cy's first answer: Cy scores.
    q(row('Cy'), '[data-try="1"] [data-override=true]')!.click();
    await until(() => Number(row('Cy').getAttribute('data-round')) > 0, 'Count it scored');
    expect(q(row('Cy'), '[data-try="1"] [data-override=auto]')!.textContent).toBe('Undo your call');

    // Phones show the song and their own result.
    await until(() => phones.every((p) => q(p, '[data-stage=result]') !== null), 'phone results');
    for (const p of phones) expect(q(p, '[data-answer-song]')!.textContent).toBe(song.title);
    await until(() => Number(q(cy, '[data-points]')?.getAttribute('data-points')) > 0, 'Cy sees the override');

    // Next song.
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening]') !== null && hostRoot.textContent!.includes('SONG 2 / 5'), 'second song');
    await until(() => phones.every((p) => q(p, '[data-blitz]') !== null), 'second answer boxes');
    await wait();
  }, 20_000);
});
