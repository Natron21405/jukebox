// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { memoryKV, type KV } from '../../net';
import { fakeMatchServer, matchStore, type FakeMatchServer } from '../../net/match/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { silentTurnSound } from './kit';
import { mountMatch } from './match';
import { mountStart } from './start';
import { testCtx } from '../daily/testCtx';
import { mountHome } from '../home';

/**
 * A whole Duel through the phone screens: Nathan starts a 5-song game and plays it, sends it, Sam takes the seat and plays
 * it, both see the final, then rematches. Two phones = two separate storages, one server.
 */
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until<T>(f: () => T | null | undefined | false, what: string, tries = 200): Promise<T> {
  for (let i = 0; i < tries; i++) { const v = f(); if (v) return v; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}
const ok = <T extends { ok: boolean }>(r: T) => { if (!r.ok) throw new Error('failed'); return r as Extract<T, { ok: true }>; };
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel);

interface Phone { root: HTMLElement; kv: KV; hash: string; shared: string[]; stop?: () => Promise<void> }
function phone(): Phone {
  const root = document.createElement('div');
  document.body.append(root);
  return { root, kv: memoryKV(), hash: '#/', shared: [] };
}

async function open(p: Phone, f: FakeMatchServer, code: string) {
  await p.stop?.();
  const page = await mountMatch(p.root, {
    api: f.api, kv: p.kv, code, pageUrl: () => 'https://example.invalid/game/', go: (h) => { p.hash = h; },
    sound: silentTurnSound(), share: async (d) => { p.shared.push(`${d.text} ${d.url}`); return 'shared'; },
  });
  p.stop = () => page.stop();
}

/** Play whatever songs are open: tap Play, then answer each song (a decade chip, then Lock in) and tap Next, until the songs run out. */
async function playSet(p: Phone) {
  // A starter's new game asks them to send the link first; "Play first, send later" goes straight to the songs.
  const first = await until(() => q<HTMLButtonElement>(p.root, '[data-action=play-set]') || q<HTMLButtonElement>(p.root, '[data-action=play-first]'), 'Play');
  if (first.dataset.action === 'play-first') first.click();
  (await until(() => q<HTMLButtonElement>(p.root, '[data-action=play-set]'), 'Play')).click();
  await until(() => q(p.root, '[data-stage=answer]'), 'the first song');
  for (;;) {
    await until(() => q(p.root, '[data-stage=answer]') || q(p.root, '[data-turns=wait]') || q(p.root, '[data-turns=final]'), 'a song or the end');
    if (!q(p.root, '[data-stage=answer]')) return;
    q<HTMLButtonElement>(p.root, '[data-chip]')!.click();
    const lock = q<HTMLButtonElement>(p.root, '[data-action=lock]')!;
    expect(lock.disabled).toBe(false);
    lock.click();
    (await until(() => q<HTMLButtonElement>(p.root, '[data-stage=result] [data-action=next]'), 'the result')).click();
  }
}

describe('Duel through the phone screens', () => {
  afterEach(() => document.body.replaceChildren());

  it('starts a 5-song game, sends it, the friend plays, final, rematch with a running total, and a rematch with new settings', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const nathan = phone();
    const sam = phone();

    // Nathan: start page (defaults: Duel, Blitz, 10 songs), picks Closest Year and 5 songs. No sets anywhere.
    mountStart(nathan.root, { api: f.api, kv: nathan.kv, go: (h) => { nathan.hash = h; } });
    expect([...nathan.root.querySelectorAll('[data-game]')].map((b) => b.getAttribute('data-game'))).toEqual(['blitz', 'snippet', 'closest_year', 'timeline']);
    expect(q(nathan.root, '[data-game=blitz]')!.getAttribute('aria-pressed')).toBe('true');
    q(nathan.root, '[data-game=closest_year]')!.click();
    expect(q(nathan.root, '[data-kind=duel]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(nathan.root, '[data-value=songs]')!.textContent).toBe('10');
    expect(nathan.root.textContent).not.toMatch(/\bsets?\b/i);
    for (let i = 0; i < 5; i++) q<HTMLButtonElement>(nathan.root, '[data-step=songs-down]')!.click();
    expect(q(nathan.root, '[data-value=songs]')!.textContent).toBe('5');
    expect(q(nathan.root, '[data-summary]')!.textContent).toContain('No time limit');
    // No name yet: no Start bar at all (a greyed "Type your name to start" bar read as a box to tap). Typing shows it.
    const startBtn = q<HTMLButtonElement>(nathan.root, '[data-action=start-match]')!;
    expect(startBtn.hidden).toBe(true);
    expect(nathan.root.textContent).not.toContain('Type your name');
    const name = q<HTMLInputElement>(nathan.root, '#turn-name')!;
    name.value = 'Nathan'; name.dispatchEvent(new Event('input'));
    expect(startBtn.hidden).toBe(false);
    expect(startBtn.textContent).toBe('Start the game');
    startBtn.click();
    await until(() => nathan.hash.startsWith('#/m/'), 'the match link');
    const code = nathan.hash.slice(4);
    expect(matchStore(nathan.kv).get(code)?.name).toBe('Nathan');
    expect(f.peek(code)!.songs).toHaveLength(5);

    // Nathan's phone asks him to send the link first, so Sam can play straight away. Send, then his turn.
    await open(nathan, f, code);
    const sendFirst = q(nathan.root, '[data-turns=send-first]')!;
    expect(sendFirst.textContent).toContain('Send it to a friend');
    expect(sendFirst.textContent).toContain('STEP 1 OF 2');
    q<HTMLButtonElement>(nathan.root, '[data-action=send]')!.click();
    await until(() => q(nathan.root, '[data-turns=turn]'), 'Nathan’s turn after sending');
    expect(nathan.shared[0]).toMatch(/^I challenge you to a One Track Mind Closest Year duel\. Tap the link to play\. https/);
    expect(nathan.shared[0]).toContain(`#/m/${code}`);
    expect(q(nathan.root, '[data-turns=turn]')!.textContent).toContain('5 songs');
    // Shown once: a reload goes straight to his turn.
    await open(nathan, f, code);
    expect(q(nathan.root, '[data-turns=send-first]')).toBeNull();
    expect(q(nathan.root, '[data-turns=turn]')).not.toBeNull();

    // Sam opens the link: the challenge and the settings, a name, then the 5 songs (seeing Nathan's answers).
    await open(sam, f, code);
    expect(q(sam.root, '[data-turns=claim]')!.textContent).toContain('Nathan challenged you');
    const settings = q(sam.root, '[data-settings]')!.textContent!;
    for (const part of ['Closest Year', '5 songs', 'Decades', 'All decades', 'Genres', 'All genres', 'Songs']) expect(settings).toContain(part);
    const sn = q<HTMLInputElement>(sam.root, '#turn-name')!;
    sn.value = 'Sam'; sn.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>(sam.root, '[data-action=join-match]')!.click();
    await until(() => q(sam.root, '[data-turns=turn]'), 'Sam’s turn');
    (await until(() => q<HTMLButtonElement>(sam.root, '[data-action=play-set]'), 'Play')).click();
    await until(() => q(sam.root, '[data-stage=answer]'), 'Sam’s first song');
    expect(q(sam.root, '[data-round-label]')!.textContent).toBe('Song 1/5');
    q<HTMLButtonElement>(sam.root, '[data-chip]')!.click();
    q<HTMLButtonElement>(sam.root, '[data-action=lock]')!.click();
    await until(() => q(sam.root, '[data-stage=result]'), 'Sam’s first result');
    expect(q(sam.root, '[data-other=Nathan]')!.classList.contains('pending')).toBe(true); // Sam plays before Nathan: his answer isn't in yet
    q<HTMLButtonElement>(sam.root, '[data-action=next]')!.click();
    for (let i = 0; i < 4; i++) {
      await until(() => q(sam.root, '[data-stage=answer]'), 'song');
      q<HTMLButtonElement>(sam.root, '[data-chip]')!.click();
      q<HTMLButtonElement>(sam.root, '[data-action=lock]')!.click();
      const next = await until(() => q<HTMLButtonElement>(sam.root, '[data-stage=result] [data-action=next]'), 'result');
      if (i === 3) expect(next.textContent).toBe('See the scores');
      next.click();
    }
    // Sam is done first: he waits on Nathan, and Send now carries his score.
    const wait = await until(() => q(sam.root, '[data-turns=wait]'), 'Sam waits');
    expect(wait.textContent).toContain('Waiting on Nathan');
    q<HTMLButtonElement>(sam.root, '[data-action=send]')!.click();
    await until(() => sam.shared.length, 'Sam’s share');
    expect(sam.shared[0]).toContain('Your turn in our One Track Mind Closest Year duel. Tap the link to play.');
    // Nathan plays his turn after Sam: that ends it. The final: this game's scores, the songs, two ways to rematch.
    await open(nathan, f, code);
    expect(q(nathan.root, '[data-turns=send-first]')).toBeNull();
    await playSet(nathan);
    await until(() => q(nathan.root, '[data-turns=final]'), 'Nathan’s final');
    await open(sam, f, code);
    const fin = await until(() => q(sam.root, '[data-turns=final]'), 'the final');
    expect(fin.getAttribute('data-end')).toBe('done');
    q<HTMLButtonElement>(sam.root, '[data-turns=final] [data-action=send]')!.click();
    await until(() => sam.shared.length > 1, 'the results share');
    expect(sam.shared[1]).toMatch(/^Final in our One Track Mind Closest Year duel: .*\. Tap the link to see the scores\. https/);
    expect(q(sam.root, '.tb-songs')!.querySelectorAll('.tb-song').length).toBe(5);
    expect(q(sam.root, '[data-action=rematch-new]')).not.toBeNull();
    await open(nathan, f, code);
    expect(q(nathan.root, '[data-turns=final]')).not.toBeNull();
    const first = ok(await f.api.view(code, null)).view.players;

    // Rematch (same settings): both phones land in the same new match.
    q<HTMLButtonElement>(nathan.root, '[data-action=rematch]')!.click();
    await until(() => nathan.hash !== '#/' && nathan.hash !== `#/m/${code}` && nathan.hash, 'the rematch link');
    const again = nathan.hash.slice(4);
    expect(again).not.toBe(code);
    expect(f.peek(again)!.songs).toHaveLength(5);
    await open(nathan, f, again);
    expect(q(nathan.root, '[data-turns=send-first]')!.textContent).toContain('Send the rematch');
    expect(q(nathan.root, '[data-turns=send-first]')!.textContent).toContain('so Sam knows');
    await playSet(nathan);
    await open(sam, f, again);
    expect(q(sam.root, '[data-turns=turn]')).not.toBeNull(); // Sam's phone found its seat with no name typed
    await playSet(sam);
    // Its final: this game's scores, then the running total (points from both games, and wins).
    await until(() => q(sam.root, '[data-turns=final]'), 'the second final');
    expect(sam.root.textContent).toContain('This game');
    expect(sam.root.textContent).toContain('Running total');
    const second = ok(await f.api.view(again, null)).view.players;
    const total = (who: string) => first.find((p) => p.name === who)!.score + second.find((p) => p.name === who)!.score;
    expect(q(sam.root, '[data-series-player=Sam] .tb-pts')!.textContent).toBe(total('Sam').toLocaleString('en-US'));
    expect(q(sam.root, '[data-series-player=Nathan] .tb-pts')!.textContent).toBe(total('Nathan').toLocaleString('en-US'));

    // Rematch with new settings: the setup page, filled in, without Duel/Group or a name.
    q<HTMLButtonElement>(sam.root, '[data-action=rematch-new]')!.click();
    expect(sam.hash).toBe(`#/turns/again/${again}`);
    await sam.stop?.();
    mountStart(sam.root, { api: f.api, kv: sam.kv, go: (h) => { sam.hash = h; }, again });
    await until(() => q(sam.root, '[data-again]'), 'the rematch setup');
    expect(q(sam.root, '[data-again]')!.textContent).toContain('With Nathan');
    expect(q(sam.root, '[data-kind]')).toBeNull();
    expect(q(sam.root, '#turn-name')).toBeNull();
    expect(q(sam.root, '[data-game=closest_year]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(sam.root, '[data-value=songs]')!.textContent).toBe('5');
    q(sam.root, '[data-game=blitz]')!.click();
    q<HTMLButtonElement>(sam.root, '[data-step=songs-down]')!.click();
    const go = q<HTMLButtonElement>(sam.root, '[data-action=start-match]')!;
    expect(go.textContent).toBe('Start the rematch');
    go.click();
    await until(() => sam.hash.startsWith('#/m/') && sam.hash !== `#/m/${again}`, 'the new rematch');
    const third = sam.hash.slice(4);
    expect(f.peek(third)!.game).toBe('blitz');
    expect(f.peek(third)!.songs).toHaveLength(4);
    expect(f.peek(third)!.series.played).toBe(2);
    // Nathan's "Rematch" on the old final now goes to that one.
    expect(ok(await f.api.rematch(again, matchStore(nathan.kv).get(again)!.token)).code).toBe(third);

    // The home page lists the games.
    const home = document.createElement('div');
    document.body.append(home);
    mountHome(home, testCtx(sam.kv), f.api);
    await until(() => home.querySelector(`[data-match="${third}"][data-tone=go]`), 'Your games: my turn in the newest rematch');
  });
  it('a rejoin link takes the seat back on another phone and leaves the address bar', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const nathan = phone();
    mountStart(nathan.root, { api: f.api, kv: nathan.kv, go: (h) => { nathan.hash = h; } });
    q(nathan.root, '[data-game=closest_year]')!.click();
    const name = q<HTMLInputElement>(nathan.root, '#turn-name')!;
    name.value = 'Nathan'; name.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>(nathan.root, '[data-action=start-match]')!.click();
    await until(() => nathan.hash.startsWith('#/m/'), 'the match link');
    const code = nathan.hash.slice(4);
    await open(nathan, f, code);
    await playSet(nathan);
    await open(nathan, f, code); // back later: the wait screen
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-turns=wait] [data-action=rejoin-link]'), 'the rejoin button')).click();
    await until(() => nathan.shared.length, 'the rejoin share');
    const url = nathan.shared[0].split(' ').pop()!;
    expect(url).toMatch(new RegExp(`#/m/${code}/seat/[A-Za-z0-9_-]{16,64}$`));
    expect(nathan.shared[0]).toContain('Keep this link to yourself');
    await nathan.stop?.();

    // A fresh browser (nothing stored) opens the link: it is Nathan again, waiting on his opponent.
    const other = phone();
    const replaced: string[] = [];
    const seat = url.split('/seat/')[1];
    const page = await mountMatch(other.root, {
      api: f.api, kv: other.kv, code, seat, replaceUrl: (u) => replaced.push(u), pageUrl: () => 'https://example.invalid/game/',
      go: (h) => { other.hash = h; }, sound: silentTurnSound(), share: async () => 'shared',
    });
    await until(() => q(other.root, '[data-turns=wait]') || q(other.root, '[data-turns=turn]'), 'Nathan’s seat');
    expect(q(other.root, '[data-turns=claim]')).toBeNull();
    expect(matchStore(other.kv).get(code)?.name).toBe('Nathan');
    expect(replaced).toEqual([`https://example.invalid/game/#/m/${code}`]);
    await page.stop();
  });
  it('a song that will not play can be skipped; Give up asks first; a finished game can be hidden', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const nathan = phone();
    mountStart(nathan.root, { api: f.api, kv: nathan.kv, go: (h) => { nathan.hash = h; } });
    q(nathan.root, '[data-game=closest_year]')!.click();
    const name = q<HTMLInputElement>(nathan.root, '#turn-name')!;
    name.value = 'Nathan'; name.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>(nathan.root, '[data-action=start-match]')!.click();
    await until(() => nathan.hash.startsWith('#/m/'), 'the match link');
    const code = nathan.hash.slice(4);
    const dead = f.peek(code)!.songs[0].previewUrl;
    const played: string[] = [];
    const sound = { ...silentTurnSound(), async play(url: string) { if (url === dead) throw new Error('gone'); played.push(url); return Date.now(); } };
    const page = await mountMatch(nathan.root, {
      api: f.api, kv: nathan.kv, code, pageUrl: () => 'https://example.invalid/game/', go: (h) => { nathan.hash = h; },
      sound, share: async () => 'shared',
    });
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=play-first]'), 'Play first')).click();
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=play-set]'), 'Play')).click();
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=tap-to-hear]'), 'Tap to hear')).click();
    const skip = await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=skip-song]'), 'Skip this song');
    expect(q(nathan.root, '[data-skip-note]')!.textContent).toContain('new song');
    skip.click();
    await until(() => played.length === 1, 'the new song’s clip');
    expect(played[0]).not.toBe(dead);
    expect(q(nathan.root, '[data-action=skip-song]')).toBeNull();
    expect(q(nathan.root, '[data-stage=answer]')).not.toBeNull();
    expect(f.peek(code)!.songs[0].previewUrl).toBe(played[0]);
    await page.stop();

    // Back on the turn screen: Give up asks first, Keep playing puts the button back.
    await open(nathan, f, code);
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=give-up]'), 'Give up')).click();
    expect(q(nathan.root, '[data-give-up]')!.textContent).toContain('The duel ends here.');
    q<HTMLButtonElement>(nathan.root, '[data-action=cancel-give-up]')!.click();
    expect(q(nathan.root, '[data-give-up]')).toBeNull();
    // A friend joins; then Nathan gives up for real and Sam wins.
    const sam = ok(await f.api.join({ code, name: 'Sam', tokens: [] }));
    await open(nathan, f, code);
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=give-up]'), 'Give up')).click();
    expect(q(nathan.root, '[data-give-up]')!.textContent).toContain('Sam wins the duel.');
    q<HTMLButtonElement>(nathan.root, '[data-action=confirm-give-up]')!.click();
    const fin = await until(() => q(nathan.root, '[data-turns=final]'), 'the final');
    expect(fin.getAttribute('data-end')).toBe('gave-up');
    expect(fin.textContent).toContain('You gave up');
    expect(q(nathan.root, '[data-player=Nathan]')!.textContent).toContain('Gave up');
    const sv = ok(await f.api.view(code, sam.token)).view;
    expect(sv.winners).toEqual([sv.me!.id]);
    await nathan.stop?.();

    // Your games: the finished game has Hide; hiding takes it off the list but keeps the seat.
    const home = document.createElement('div');
    document.body.append(home);
    mountHome(home, testCtx(nathan.kv), f.api);
    const hide = await until(() => home.querySelector<HTMLButtonElement>(`[data-match-item="${code}"] [data-action=hide-game]`), 'Hide');
    expect(home.querySelector(`[data-match="${code}"]`)!.textContent).toContain('You gave up');
    hide.click();
    expect(home.querySelector(`[data-match="${code}"]`)).toBeNull();
    expect(matchStore(nathan.kv).get(code)?.hidden).toBe(true);
    expect(matchStore(nathan.kv).tokens()).toHaveLength(1);
  });
});
