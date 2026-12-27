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
  id: `bsd-${String(i + 1).padStart(3, '0')}`,
  title: `Waffle Comet ${i + 1}`,
  artists: [`Gravel Owls ${i + 1}`],
  featuredArtists: [],
  year: 1975 + i,
  previewUrl: `https://audio.invalid/bsd-${i + 1}.m4a`,
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(20); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
const type = (p: HTMLElement, text: string) => { const i = q<HTMLInputElement>(p, '[data-role=guess]')!; i.value = text; fire(i, 'input'); };
const submit = (p: HTMLElement) => fire(q(p, '.guess-row')!, 'submit');
const open = (p: HTMLElement) => { const i = q<HTMLInputElement>(p, '[data-role=guess]'); return !!i && i.dataset.closed !== 'true' && !i.closest('.locked'); };

describe('Blitz sudden death end to end (host + 3 phones, fake network, fake audio)', () => {
  const saved = { ...CONFIG.blitz };
  const savedSd = { ...CONFIG.speedSuddenDeath };
  const savedHost = { ...CONFIG.host };
  const apps: Array<{ stop(): Promise<void> }> = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  beforeEach(() => {
    // Short waits so the test runs in a few seconds; the rules are the same.
    Object.assign(CONFIG.blitz, { countdownMs: 300, lockoutMs: 300 });
    Object.assign(CONFIG.speedSuddenDeath, { seconds: 3 });
    Object.assign(CONFIG.host, { closeGraceMs: 300 });
    resetSuggesters();
    void loadSuggesters(async () => ({ titles: POOL.map((s) => s.title), artists: POOL.map((s) => s.artists[0]) }));
  });
  afterEach(async () => {
    Object.assign(CONFIG.blitz, saved);
    Object.assign(CONFIG.speedSuddenDeath, savedSd);
    Object.assign(CONFIG.host, savedHost);
    clearInterval(ticker);
    for (const a of apps.splice(0)) await a.stop();
    document.body.replaceChildren();
    resetSuggesters();
  });

  it('a 0-0 tie after the last song: explainer, a sudden-death song nobody gets (another one), then a winner', async () => {
    const backend = createFakeBackend(Date.now());
    let last = Date.now();
    ticker = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 20); // the database clock follows real time
    const player: ClipPlayer = { play: async () => undefined, stop: () => undefined, onError: () => undefined };
    const hostRoot = root();
    const host: HostApp = await mountHost(hostRoot, {
      tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/game/', loadPool: async () => POOL, player, rng: () => 0.5,
    });
    apps.push(host);
    hostFromSetup(hostRoot, { mode: 'blitz', blitzSongs: 5, blitzSeconds: 20, nameTarget: 'title' });
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const creds = backend.hostCredsFor(code);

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
    // Make this the last song, so its reveal decides the game.
    await backend.hostUpdateRoom(creds.roomId, creds.hostToken, { settings: { roundsPlayed: 4 } });
    await until(() => hostRoot.textContent!.includes('SONG 5 / 5'), 'song 5 of 5');

    // The last song: nobody names it (two wrong tries each), so all three end on 0 points and 0 s.
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => phones.every((p) => open(p)), 'answer boxes open');
    for (const p of phones) { type(p, 'Not A Song'); submit(p); }
    await until(() => phones.every((p) => /Not it/.test(q(p, '[data-guess-status]')?.textContent ?? '')), 'first tries wrong');
    await until(() => phones.every((p) => open(p)), 'second tries open');
    for (const p of phones) { type(p, 'Still Not It'); submit(p); }
    await until(() => q(hostRoot, '[data-stage=reveal]') !== null, 'host reveal');
    await until(() => q(hostRoot, '[data-action=next]')!.textContent!.includes('Sudden death'), 'sudden death button (not an alphabetical winner)');
    await until(() => phones.every((p) => q(p, '[data-sudden-note=play]') !== null), 'phones told sudden death is next');

    // The explainer, then the sudden-death song.
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-sudden][data-stage=between]') !== null, 'sudden-death explainer');
    expect(hostRoot.textContent).toContain('The song just plays. First to name the song title wins.');
    expect(hostRoot.querySelectorAll('[data-contender]')).toHaveLength(3);
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening][data-sudden]') !== null, 'sudden-death song on the host');
    expect(hostRoot.textContent).toContain('SUDDEN DEATH');
    await until(() => phones.every((p) => q(p, '[data-blitz][data-sudden]') !== null), 'tied players answer');
    expect(ana.textContent).toContain('SUDDEN DEATH');
    // Nobody names it before time is up: still tied, another sudden-death song.
    await until(() => q(hostRoot, '[data-stage=reveal][data-sudden]') !== null, 'first sudden-death reveal', 10_000);
    expect(q(hostRoot, '[data-action=next]')!.textContent).toContain('Sudden death');
    await until(() => phones.every((p) => /Still tied/.test(p.textContent ?? '')), 'phones: still tied');
    let s = await backend.hostGetState(creds.roomId, creds.hostToken);
    expect(s.room.status).toBe('playing');
    expect(s.players.every((p) => p.score === 0)).toBe(true);

    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-sudden][data-stage=between]') !== null, 'explainer again');
    // A longer song this time, so there is room to answer.
    CONFIG.speedSuddenDeath.seconds = 20;
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening][data-sudden]') !== null, 'second sudden-death song');
    s = await backend.hostGetState(creds.roomId, creds.hostToken);
    const sd = POOL.find((x) => x.id === s.round!.song_id)!;
    await until(() => open(ben) && open(cy), 'boxes open');
    type(ben, sd.title);
    submit(ben);
    await until(() => q(ben, '[data-got=sudden]') !== null, 'Ben got it');
    await until(() => q(hostRoot, '.bz-roster [data-player=Ben] [data-time]')?.textContent?.startsWith('1st') ?? false, 'Ben lit 1st on the host');
    expect(q(hostRoot, '[data-stage=listening]')).not.toBeNull(); // Ana and Cy still race for 2nd
    type(cy, sd.title);
    submit(cy);
    // Ben 1st, Cy 2nd: Ana can only be 3rd, so the song ends at once.
    await until(() => q(hostRoot, '[data-stage=reveal][data-sudden]') !== null, 'sudden-death reveal');
    expect(q(hostRoot, '[data-answer-song]')!.textContent).toBe(sd.title);
    expect(q(hostRoot, '[data-action=next]')!.textContent).toContain('Final results');
    expect(q(hostRoot, '.lb-row[data-player=Ben]')!.getAttribute('data-rank')).toBe('1');
    expect(q(hostRoot, '.lb-row[data-player=Cy]')!.getAttribute('data-rank')).toBe('2');
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=over]') !== null, 'game over');
    expect(hostRoot.textContent).toContain('Won in sudden death');
    await until(() => phones.every((p) => q(p, '[data-sudden] [data-action=final]') !== null), 'phones final');
    for (const p of phones) q(p, '[data-action=final]')!.click();
    await until(() => phones.every((p) => q(p, '[data-stage=over]') !== null), 'phones over');
    expect(q(ben, '[data-own-rank]')!.getAttribute('data-own-rank')).toBe('1');
    expect(q(cy, '[data-own-rank]')!.getAttribute('data-own-rank')).toBe('2');
    expect(q(ana, '[data-own-rank]')!.getAttribute('data-own-rank')).toBe('3');
    s = await backend.hostGetState(creds.roomId, creds.hostToken);
    expect(s.players.every((p) => p.score === 0 && p.artist_hits === 0)).toBe(true); // sudden-death points never count
  }, 40_000);
});
