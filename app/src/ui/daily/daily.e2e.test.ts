// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { DailySeed } from '../../dev/dailySeed';
import { CONFIG } from '../../logic';
import type { Half } from '../../logic/daily/play';
import { forgetHome } from '../home';
import { seeded, settle, testPhone, type TestPhone } from './testCtx';

/** The Daily and league pages in a simulated browser, over the real server code. */
const until = async (f: () => unknown, what: string) => {
  for (let i = 0; i < 300; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`waited for ${what}`);
};

// No names.json here: the boxes just offer no suggestions.
vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); });

let seed: DailySeed;
const phones: TestPhone[] = [];
const phone = (name?: string) => { const p = testPhone(seed, name); phones.push(p); return p; };
beforeEach(async () => { forgetHome(); seed = await seeded(); });
afterEach(async () => { for (const p of phones.splice(0)) await p.close(); });

const songOf = (half: Half, i: number) => seed.songsOf('2027-01-13', half)[i];
const onSong = (p: TestPhone, i: number) => until(() => p.root.querySelector(`[data-song="${i}"]`) && p.text().includes('Song is playing'), `song ${i + 1}`);

async function blitz(p: TestPhone, i: number, text = songOf('blitz', i).title) {
  await onSong(p, i);
  seed.server.advance(2000);
  p.type('.guess-box input', text);
  p.q('.guess-submit').click();
  await until(() => p.root.querySelector('[data-song-card]'), 'the result');
}
async function closest(p: TestPhone, i: number, off = 0) {
  await onSong(p, i);
  const s = songOf('closest_year', i);
  p.q(`[data-decade="${Math.floor(s.year / 10) * 10}"]`).click();
  for (let k = 0; k < 20 && Number(p.q('[data-year]').dataset.year) !== s.year + off; k++) p.q(`[data-step="${Number(p.q('[data-year]').dataset.year) < s.year + off ? 1 : -1}"]`).click();
  p.type('[data-role=artist]', s.artists[0]);
  p.q('[data-action=lock]').click();
  await until(() => p.root.querySelector('[data-song-card]'), 'the result');
}

/** The most you can score: only How to play says it (Nathan, 2026-12-23). */
const MOST = /10,000|5,000|out of \d/;

describe('playing the Daily', () => {
  it('takes a first-time player from home through the rules and both games to the results', async () => {
    const p = phone();
    await p.open('#/');
    expect(p.text()).toContain('Compare Daily scores with family or friends.');
    await p.tap('[data-action=play-daily]');
    expect(p.hash).toBe('#/daily');
    expect(p.text()).not.toMatch(MOST);
    await p.tap('[data-action=play-blitz]');
    expect(p.hash).toBe('#/daily/how/blitz');
    expect(p.text()).toContain('10,000');
    expect(p.log).toEqual([]); // no clip and no clock before Play
    await p.tap('[data-action=got-it]');
    expect(p.log[0]).toBe('unlock');
    for (let i = 0; i < 5; i++) {
      await blitz(p, i);
      expect(p.q('[data-verdict]').dataset.verdict).toBe('right');
      if (i === 0) expect(p.text()).toContain('in 2.0 seconds · 1st try');
      await p.tap('[data-action=next]');
    }
    await settle();
    expect(p.q('[data-page]').dataset.page).toBe('done');
    expect(p.text()).toContain('5 of 5 named');
    expect(p.text()).not.toMatch(MOST);
    await p.tap('[data-action=play-closest_year]');
    for (let i = 0; i < 5; i++) { await closest(p, i, i === 1 ? 2 : 0); if (i === 1) expect(p.text()).toContain('Year 450 + artist 250'); await p.tap('[data-action=next]'); }
    await settle();
    expect(p.q('[data-page]').dataset.page).toBe('results');
    expect(p.text()).toContain('Play against your family');
    expect(p.text()).not.toMatch(MOST);
    await p.tap('[data-action=open-share]');
    await p.tap('[data-action=share]');
    expect(p.shared[0]).toMatch(/^One Track Mind Daily #12\n[\d,]+ points 🔥1\nBlitz 🟩🟩🟩🟩🟩 [\d,]+\nClosest Year 🟩🟨🟩🟩🟩 4,700\nhttps:\/\/game\.test\/$/u);
    await p.open('#/daily/blitz'); // typed by hand: no second go
    await settle();
    expect(p.hash).toBe('#/daily');
    expect(p.root.querySelector('[data-action=play-blitz]')).toBeNull();
    expect(p.text()).not.toMatch(MOST);
  }, 20_000);

  it('gives a second try after a wrong title, then shows the song', async () => {
    const p = phone('Sam');
    await p.open('#/daily');
    await p.tap('[data-action=play-blitz]');
    await onSong(p, 0);
    p.type('.guess-box input', 'Not This One');
    p.q('.guess-submit').click();
    await until(() => p.text().includes('“Not This One” isn’t it · 1 try left'), 'the wrong try');
    seed.server.advance(CONFIG.blitz.lockoutMs + 100);
    await until(() => !p.q<HTMLInputElement>('.guess-box input').readOnly && !p.q<HTMLButtonElement>('.guess-submit').disabled || (p.type('.guess-box input', 'Nor This'), !p.q<HTMLButtonElement>('.guess-submit').disabled), 'the lockout to end');
    p.type('.guess-box input', 'Nor This');
    p.q('.guess-submit').click();
    await until(() => p.root.querySelector('[data-song-card]'), 'the result');
    expect(p.q('[data-verdict]').dataset.verdict).toBe('miss');
    expect(p.text()).toContain('Out of tries');
    expect(p.text()).toContain(songOf('blitz', 0).title);
  });

  it('sends a song with nothing on it when time runs out, and shows it as out of time', async () => {
    const p = phone('Sam');
    await p.open('#/daily');
    await p.tap('[data-action=play-closest_year]');
    await onSong(p, 0);
    expect(p.q<HTMLButtonElement>('[data-action=lock]').disabled).toBe(true); // no year picked yet
    seed.server.advance(CONFIG.daily.roundSeconds * 1000 + 50);
    await until(() => p.root.querySelector('[data-song-card]'), 'the result');
    expect(p.text()).toContain('No year');
  });

  it('stops the clock when the clip does not start, and starts the same song again', async () => {
    const p = phone('Sam');
    const real = p.c.sound.play;
    p.c.sound.play = async () => { throw new Error('blocked'); };
    await p.open('#/daily');
    await p.tap('[data-action=play-blitz]');
    await until(() => p.text().includes('Song didn’t start'), 'the failed clip');
    expect(p.text()).toContain('The clock is paused.');
    seed.server.advance(60_000);
    p.c.sound.play = real;
    await p.tap('[data-action=start-again]');
    await blitz(p, 0);
    expect(p.q('[data-verdict]').dataset.verdict).toBe('right');
  });

  it('says Get ready until the sound starts, and slow loading costs the player nothing', async () => {
    const pauseMs = CONFIG.daily.clipPauseMs;
    onTestFinished(() => { CONFIG.daily.clipPauseMs = pauseMs; });
    CONFIG.daily.clipPauseMs = 100; // real time
    for (const half of ['blitz', 'closest_year'] as const) {
      const p = phone('Sam');
      let start = () => undefined as void;
      p.c.sound.play = () => new Promise<number>((r) => { start = () => r(seed.server.now()); });
      await p.open('#/daily');
      p.q(`[data-action=play-${half}]`).click();
      void p.open(half === 'blitz' ? '#/daily/blitz' : '#/daily/closest-year');
      await until(() => p.root.querySelector('[data-ready]'), 'Get ready');
      await until(() => p.root.querySelector('[data-song="0"]'), 'the song handed out');
      expect(p.text()).toContain('Song 1 is about to play');
      expect(p.q('[data-song="0"]').classList.contains('d-waiting')).toBe(true); // no clock that stands still
      await until(() => p.text().includes('Your clock hasn’t started'), 'the pause');
      await settle();
      seed.server.advance(9000); // far past the grace
      start();
      if (half === 'blitz') {
        await blitz(p, 0);
        expect(p.text()).toContain('in 2.0 seconds');
        expect(p.q('.d-verdict .d-num').textContent).toBe('+967');
      } else {
        await onSong(p, 0);
        expect(p.q('[data-secs]').textContent).toBe(String(CONFIG.daily.roundSeconds));
        await closest(p, 0);
        expect(p.q('.d-verdict .d-num').textContent).toBe('+1,000');
      }
      expect(p.root.querySelector('[data-ready]')).toBeNull();
      await p.close();
    }
  }, 20_000);

  it('counts down before the first song with the answer box already there to tap into', async () => {
    const p = phone('Sam');
    p.c.leadMs = 1200; p.c.now = () => Date.now(); // real time
    const asked: number[] = [];
    const start = p.c.api.start;
    p.c.api = { ...p.c.api, start: (...a) => { asked.push(Date.now()); return start(...a); } };
    let sounds = 0;
    p.c.sound.segment = async (r) => { await new Promise((x) => setTimeout(x, r.startAt - Date.now())); sounds = Date.now(); return sounds; };
    await p.open('#/daily');
    const tapped = Date.now();
    await p.tap('[data-action=play-blitz]');
    const box = p.q<HTMLInputElement>('.guess-box input');
    expect(p.q('[data-count]').textContent).toBe('2');
    box.focus();
    expect(p.q<HTMLButtonElement>('.guess-submit').disabled).toBe(true);
    await onSong(p, 0);
    expect(sounds - tapped).toBeGreaterThanOrEqual(1190);
    expect(p.q('.guess-box input')).toBe(box); // the same box, so the keyboard stays up
    expect(document.activeElement).toBe(box);
    expect(p.q('[data-secs]').textContent).toBe(String(CONFIG.daily.blitzSeconds));
    // The next songs come without a countdown, and the tap on Next goes straight into the box.
    p.type('.guess-box input', songOf('blitz', 0).title);
    p.q('.guess-submit').click();
    await until(() => p.root.querySelector('[data-song-card]'), 'the result');
    p.q('[data-action=next]').click();
    expect(document.activeElement).toBe(p.q('.guess-box input'));
    expect(p.q('[data-count]').hidden).toBe(true);
    await onSong(p, 1);
  });

  it('shows a far-off year in red with the artist right beside it', async () => {
    const p = phone('Sam');
    await p.open('#/daily');
    await p.tap('[data-action=play-closest_year]');
    await until(() => p.root.querySelector('[data-song="0"]'), 'the song');
    const s = songOf('closest_year', 0);
    await closest(p, 0, s.year > 1990 ? -12 : 12);
    expect(p.q('[data-verdict]').dataset.verdict).toBe('miss');
    expect(p.q('.d-verdict .d-num').textContent).toBe('+250');
    expect(p.q('[data-artist-ok]').textContent).toBe('Artist right');
    expect(p.root.querySelector('.d-song .d-ok')).toBeNull();
    expect(p.root.querySelector('.d-ruler-miss')).not.toBeNull();
    expect(p.root.querySelector('.d-dots .d-t-close')).toBeNull();
  });

  it('makes one player when the rules page and the play page both ask', async () => {
    const p = phone();
    const hello = p.c.api.hello;
    let asked = 0;
    p.c.api = { ...p.c.api, hello: async () => { asked++; await settle(5); return hello(); } };
    await p.open('#/daily/how/blitz');
    await p.tap('[data-action=got-it]');
    await blitz(p, 0);
    expect(asked).toBe(1);
  });

  it('keeps sending an answer the network loses', async () => {
    const p = phone('Sam');
    const real = p.c.api.answer;
    let lost = 0;
    p.c.api = { ...p.c.api, answer: (...a) => (lost++ < 1 ? Promise.resolve({ ok: false, reason: 'network' }) : real(...a)) };
    await p.open('#/daily');
    await p.tap('[data-action=play-blitz]');
    await blitz(p, 0);
    expect(lost).toBe(2);
    expect(p.q('[data-verdict]').dataset.verdict).toBe('right');
  });

  it('says so when the Daily cannot be reached, and home still works', async () => {
    const p = phone('Sam');
    p.c.api = { ...p.c.api, today: async () => ({ ok: false, reason: 'network' }), myLeagues: async () => ({ ok: false, reason: 'network' }) };
    await p.open('#/daily');
    expect(p.text()).toContain('Can’t reach the Daily');
    await p.open('#/');
    expect(p.root.querySelector('[data-action=go-host]')).not.toBeNull();
  });
});

describe('leagues', () => {
  it('ranks the board three ways and marks you', async () => {
    const p = phone('Sam');
    await p.open(`#/league/${seed.codes['Miller Family']}`);
    const names = () => [...p.root.querySelectorAll<HTMLElement>('[data-player]')].map((x) => x.dataset.player);
    expect(names()[0]).toBe('Mom');
    expect(names()).toHaveLength(6);
    await p.tap('[data-pick=blitz]');
    expect(names()[0]).toBe('Jodi');
    // Everyone who named a song shows the average time per song named, not only a perfect five.
    const notes = [...p.root.querySelectorAll('[data-board=today-blitz] .d-sub')].map((x) => x.textContent);
    expect(notes.length).toBeGreaterThan(2);
    for (const n of notes) expect(n).toMatch(/^[1-5] of 5 · avg \d+\.\d s$/);
    await p.tap('[data-pick=all]');
    expect(p.root.querySelector('[data-board=all-blitz]')).not.toBeNull();
    expect(p.q('.d-you').dataset.player).toBe('Sam');
    // Leaving and coming back starts on Today, Overall again.
    await p.open('#/');
    await p.open(`#/league/${seed.codes['Miller Family']}`);
    expect(p.root.querySelector('[data-board=today-overall]')).not.toBeNull();
  });

  it('starts one with a first name and gives its link', async () => {
    const p = phone();
    await p.open('#/league/new');
    p.type('main:not([data-under]) #league-name', 'Neighbors');
    await p.tap('[data-action=make-league]');
    expect(p.text()).toContain('Type a name.');
    p.type('main:not([data-under]) #player-name', 'Ana');
    await p.tap('[data-action=make-league]');
    await settle();
    expect(p.text()).toContain('Neighbors is ready');
    expect(p.q('[data-link]').dataset.link).toMatch(/^https:\/\/game\.test\/#\/league\/[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  });

  it('joins from a link, with another name where yours is taken', async () => {
    const p = phone();
    await p.open(`#/league/${seed.codes['Miller Family']}`);
    expect(p.text()).toContain('6 players · started by Sam');
    p.type('#player-name', 'Mom');
    await p.tap('[data-action=join]');
    expect(p.q('[data-taken]').textContent).toContain('There’s already a Mom here.');
    await p.tap('[data-action=join]'); // the suggested name
    await settle();
    expect(p.root.querySelectorAll('[data-player]')).toHaveLength(7);
  });

  it('says when a league is gone, also for a cut-off link', async () => {
    const p = phone('Sam');
    await p.open('#/league/K7QF39XB');
    expect(p.text()).toContain('This league is gone');
    await p.open('#/league/K7');
    expect(p.text()).toContain('This league is gone');
  });

  it('lets the starter remove a player, rename, let one back in and close; members can only leave', async () => {
    const code = seed.codes['Miller Family'];
    const p = phone('Sam');
    await p.open(`#/league/${code}/settings`);
    await p.tap('[data-member=Jodi] [data-action=remove]');
    expect(p.text()).toContain('Remove Jodi?');
    await p.tap('[data-action=confirm]');
    expect(p.root.querySelector('[data-member=Jodi]')).toBeNull();
    p.type('#league-name', 'The Millers');
    await p.tap('[data-action=save-name]');
    expect(p.q('.d-under h1').textContent).toBe('The Millers');
    await p.tap('[data-member="Uncle Randy"] [data-action=let-back]');
    await p.tap('[data-action=confirm]');
    const link = p.q('main:not([data-under]) [data-link]').dataset.link!;
    expect(link).toContain('#/back/');

    const other = phone('Dev');
    await other.open(link.slice(link.indexOf('#')));
    expect(other.text()).toContain('Welcome back, Uncle Randy');
    expect(other.text()).toContain('Dev plays on this device.');
    await other.tap('[data-action=claim]');
    await settle();
    expect(other.hash).toBe('#/me');
    expect(other.text()).toContain('Uncle Randy');
    await other.open(link.slice(link.indexOf('#')));
    expect(other.text()).toContain('This link doesn’t work anymore');
    await other.open(`#/league/${code}`);
    expect(other.root.querySelector('[data-action=settings]')).toBeNull();
    await other.tap('[data-action=league-menu]');
    await other.tap('[data-action=leave]');
    await other.tap('[data-action=leave-yes]');
    expect(other.hash).toBe('#/');

    await p.open(`#/league/${code}/settings`);
    await p.tap('[data-action=close-league]');
    await p.tap('[data-action=confirm]');
    await p.open(`#/league/${code}`);
    expect(p.text()).toContain('This league is gone');
  });
});

describe('profile', () => {
  it('shows bests with their songs, and says where a new name is taken', async () => {
    const p = phone('Sam');
    await p.open('#/me');
    expect(p.text()).toContain('In 4 leagues');
    expect(p.text()).toContain('Only Daily games count here');
    expect(p.q('[data-fun=fastest]').textContent).toMatch(/^Fastest guess.+ · Daily #\d+\d+\.\d s$/);
    expect(p.q('[data-fun=exact] .d-num').textContent).toMatch(/^\d+$/);
    expect(p.q('[data-fun=decade]').textContent).toMatch(/^Best decade\d+\.\d years off on average\d{4}s$/);
    await p.tap('[data-action=rename]');
    p.type('#player-name', 'Mom');
    await p.tap('[data-action=save-name]');
    expect(p.text()).toContain('“Mom” is taken in Miller Family, so you stay Sam there.');
    await p.open('#/me');
    await p.tap('[data-action=best-day]');
    expect(p.root.querySelectorAll('[data-songs] .d-line')).toHaveLength(10);
    await p.open('#/daily/yesterday');
    expect(p.root.querySelectorAll('[data-songs] .d-line')).toHaveLength(10);
  });
});
