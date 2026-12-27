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
  id: `sne-${String(i + 1).padStart(3, '0')}`,
  title: `Pickle Harbor ${i + 1}`,
  artists: [`Tangerine Static ${i + 1}`],
  featuredArtists: [],
  year: 1980 + i,
  previewUrl: `https://audio.invalid/sne-${i + 1}.m4a`,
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
const canSend = (p: HTMLElement) => { const i = q<HTMLInputElement>(p, '[data-role=guess]'); return !!i && i.dataset.closed !== 'true' && !i.closest('.locked'); };

describe('Snippet end to end (host + 3 phones, fake network, fake audio)', () => {
  const saved = { ...CONFIG.snippet };
  const savedBlitz = { ...CONFIG.blitz };
  const apps: Array<{ stop(): Promise<void> }> = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  beforeEach(() => {
    // Short waits so the test runs in a few seconds; the rules are the same.
    Object.assign(CONFIG.snippet, { countdownMs: 300, nextClipMs: 300, windowSeconds: 3 });
    Object.assign(CONFIG.blitz, { countdownMs: 300, lockoutMs: 500 });
    resetSuggesters();
    void loadSuggesters(async () => ({ titles: POOL.map((s) => s.title), artists: POOL.map((s) => s.artists[0]) }));
  });
  afterEach(async () => {
    Object.assign(CONFIG.snippet, saved);
    Object.assign(CONFIG.blitz, savedBlitz);
    clearInterval(ticker);
    for (const a of apps.splice(0)) await a.stop();
    document.body.replaceChildren();
    resetSuggesters();
  });

  it('plays the last song clip by clip, then a tie for 1st goes to a sudden-death song that settles 1st, 2nd and 3rd', async () => {
    const backend = createFakeBackend(Date.now());
    let last = Date.now();
    ticker = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 20); // the database clock follows real time
    const played: string[] = [];
    const player: ClipPlayer = { play: async (u) => { played.push(u); }, stop: () => undefined, onError: () => undefined };
    const hostRoot = root();
    const host: HostApp = await mountHost(hostRoot, {
      tutorial: false, backend, kv: memoryKV(), pageUrl: () => 'https://example.test/game/', loadPool: async () => POOL, player, rng: () => 0.5,
    });
    apps.push(host);
    hostFromSetup(hostRoot);
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const creds = backend.hostCredsFor(code);
    // The setup screen is another agent's work in progress: switch the room to Snippet directly.
    await backend.hostUpdateRoom(creds.roomId, creds.hostToken, { mode: 'snippet', settings: { snippetSongs: 5, nameTarget: 'title' } });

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

    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening] [data-strip]') !== null, 'host clip strip');
    await until(() => phones.every((p) => q(p, '[data-snippet]') !== null), 'answer boxes');
    for (const p of phones) expect(p.textContent).not.toContain('Pickle Harbor'); // nothing about the song before the reveal
    await until(() => q(hostRoot, '[data-strip] [data-step="0"].on') !== null && q(hostRoot, '[data-countdown]')?.getAttribute('data-phase') !== 'ready', 'clip 1 on the host');
    await until(() => played.length === 1, 'clip streamed on the host');
    const state = await backend.hostGetState(creds.roomId, creds.hostToken);
    const song = POOL.find((s) => s.id === state.round!.song_id)!;

    // Clip 1: Ana gets it from a suggestion, Ben and Cy are wrong. (No Pass button in the room game.)
    await until(() => canSend(ana) && canSend(ben) && canSend(cy), 'clip 1 open on the phones');
    type(ana, 'pickle');
    await until(() => ana.querySelectorAll('[data-suggestion]').length > 0, 'suggestions');
    type(ana, song.title);
    q(ana, `[data-suggestion="${song.title}"]`)!.click();
    await until(() => q(ana, '[data-stage=got]') !== null, 'Ana got it');
    expect(q(ana, '[data-stage=got]')!.textContent).toMatch(/Got it on the 1.second clip!/);
    expect(q(ana, '[data-stage=got]')!.textContent).toContain('1,000 points');
    type(ben, 'Nothing Like It');
    submit(ben);
    await until(() => /Not it. Try again on the next clip/.test(q(ben, '[data-guess-status]')?.textContent ?? ''), 'Ben: Not it');
    expect(q(hostRoot, '[data-stage=listening]')).not.toBeNull();
    expect(q(cy, '[data-action=pass]')).toBeNull();
    type(cy, 'No Idea Yet');
    submit(cy);
    // Everyone still in answered: clip 2 starts without waiting out the window.
    await until(() => q(hostRoot, '[data-strip] [data-step="1"].on') !== null, 'clip 2 on the host');
    await until(() => q(hostRoot, '.sn-roster [data-player=Ana] [data-clip="0"]') !== null, 'Ana lit with her clip');
    expect(hostRoot.textContent).not.toContain(song.title);

    // Clip 2: Ben gets it; Cy is wrong. Clip 3: Cy gets it, and the song ends at once.
    await until(() => canSend(ben) && canSend(cy), 'clip 2 open');
    type(ben, song.title.toUpperCase());
    submit(ben);
    await until(() => /3.second clip/.test(q(ben, '[data-stage=got]')?.textContent ?? ''), 'Ben got it on clip 2');
    type(cy, 'Wrong Again');
    submit(cy);
    await until(() => q(hostRoot, '[data-strip] [data-step="2"].on') !== null, 'clip 3');
    await until(() => canSend(cy), 'clip 3 open');
    type(cy, song.title);
    submit(cy);
    await until(() => q(hostRoot, '[data-stage=reveal]') !== null, 'host reveal');
    expect(q(hostRoot, '[data-answer-song]')!.textContent).toBe(song.title);
    const row = (n: string) => q(hostRoot, `.lb-row[data-player=${n}]`)!;
    expect(q(row('Ana'), '[data-clip]')!.getAttribute('data-clip')).toBe('0');
    expect(q(row('Ben'), '[data-clip]')!.getAttribute('data-clip')).toBe('1');
    expect(q(row('Cy'), '[data-clip]')!.getAttribute('data-clip')).toBe('2');
    expect(row('Ben').getAttribute('data-round')).toBe(String(CONFIG.snippet.points[1]));
    expect(q(hostRoot, '[data-action=next]')!.textContent).toContain('Final results');

    // Count it on Ben's wrong first answer: he moves to the 1-second clip, level with Ana: sudden death.
    // Only Ben's latest answer shows; "+1 more" opens his whole list, each with its own Count it.
    expect(row('Ben').querySelectorAll('[data-guess]').length).toBe(1);
    q<HTMLButtonElement>(row('Ben'), '[data-action=more-guesses]')!.click();
    await until(() => row('Ben').querySelectorAll('[data-guess]').length === 2, 'Ben\'s full list');
    q(row('Ben'), '[data-stage="0"] [data-override=true]')!.click();
    await until(() => row('Ben').getAttribute('data-round') === String(CONFIG.snippet.points[0]), 'Count it scored');
    await until(() => q(hostRoot, '[data-action=next]')!.textContent!.includes('Sudden death'), 'sudden death button');
    await until(() => q(ana, '[data-sudden-note=play]') !== null && q(ben, '[data-sudden-note=play]') !== null && q(cy, '[data-sudden-note=watch]') !== null, 'phones told sudden death is next');
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-sudden][data-stage=between]') !== null, 'sudden-death explainer');
    expect(hostRoot.textContent).toContain('The song just plays. First to name the song title wins.');
    expect(hostRoot.textContent).not.toMatch(/blitz/i);

    // The tiebreak song: only Ana and Ben answer. Ana misses first, then Ben names it: with two tied that settles it,
    // so the song ends at once (Ana can only be 2nd).
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening][data-sudden]') !== null, 'sudden-death song on the host');
    await until(() => q(ana, '[data-snippet][data-sudden]') !== null && q(ben, '[data-snippet][data-sudden]') !== null, 'tied players answer');
    await until(() => q(cy, '[data-sudden-intro=watch]') !== null, 'Cy watches');
    const st2 = await backend.hostGetState(creds.roomId, creds.hostToken);
    const sd = POOL.find((s) => s.id === st2.round!.song_id)!;
    await until(() => q<HTMLInputElement>(ben, '[data-role=guess]')!.dataset.closed !== 'true', 'sudden-death box open');
    type(ana, 'Not This');
    submit(ana);
    await until(() => /Not it/.test(q(ana, '[data-guess-status]')?.textContent ?? ''), 'Ana: Not it');
    expect(q(hostRoot, '[data-stage=listening]')).not.toBeNull(); // nobody has it yet: the song goes on
    type(ben, sd.title);
    submit(ben);
    await until(() => q(hostRoot, '[data-stage=reveal][data-sudden]') !== null, 'sudden-death reveal');
    expect(q(hostRoot, '[data-action=next]')!.textContent).toContain('Final results');
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=over]') !== null, 'game over');
    expect(hostRoot.textContent).toContain('Won in sudden death');
    await until(() => phones.every((p) => q(p, '[data-action=final]') !== null), 'phones final');
    // Cy was not tied, but sees the sudden-death result like the others before the final standings.
    expect(q(cy, '[data-sudden] [data-action=final]')).not.toBeNull();
    for (const p of phones) q(p, '[data-action=final]')?.click();
    await until(() => phones.every((p) => q(p, '[data-stage=over]') !== null), 'phones over');
    expect(q(ben, '[data-own-rank]')!.getAttribute('data-own-rank')).toBe('1');
    expect(q(ana, '[data-own-rank]')!.getAttribute('data-own-rank')).toBe('2');
    expect(q(cy, '[data-own-rank]')!.getAttribute('data-own-rank')).toBe('3');
  }, 30_000);
});
