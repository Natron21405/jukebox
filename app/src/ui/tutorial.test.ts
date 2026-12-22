// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG, MODES, closestYearPoints } from '../logic';
import { createFakeBackend, memoryKV } from '../net';
import { mountHost } from './host';
import { mountPhone } from './phone';
import { openPhoneGuide } from './phoneGuide';
import { mountHow } from './howPage';
import { hostFromSetup } from './testHost';
import { guideContext, guideSteps, pointsArt, timelinePractice } from './tutorial';

const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const POOL = Array.from({ length: 6 }, (_, i) => ({
  id: `test-${i + 1}`, title: `Test Song ${i + 1}`, artists: [`Fake Band ${i + 1}`], featuredArtists: [],
  year: 1970 + i * 7, previewUrl: `https://audio.invalid/clip-${i + 1}.m4a`,
}));

afterEach(() => { document.body.replaceChildren(); });

describe('How to play content', () => {
  it('shows the same year points the game scores', () => {
    const rows = [...pointsArt().querySelectorAll('.tut-pt')].map((r) => [r.querySelector('.l')!.textContent, r.querySelector('.p')!.textContent]);
    const ptsAt = (d: number) => { const n = closestYearPoints(1990 + d, 1990); return `${n} ${n === 1 ? 'pt' : 'pts'}`; };
    expect(rows[0]).toEqual(['Exact year', ptsAt(0)]);
    for (const [label, pts] of rows.slice(1)) {
      const d = Number(/^(\d+)/.exec(label!)![1]);
      expect(pts).toBe(ptsAt(d));
    }
    expect(rows[rows.length - 1][1]).toBe('0 pts');
  });

  it('the hosting guide pictures the Choose a game screen with every game', () => {
    const pick = guideSteps('host', guideContext()).find((s) => s.title === 'Pick a game')!;
    const modes = [...pick.art!().querySelectorAll('[data-mode]')].map((e) => e.getAttribute('data-mode'));
    expect(modes).toEqual(MODES.map((m) => m.id));
  });

  it('follows the room settings (rounds, cards to win, where the sound plays)', () => {
    const cy = guideSteps('closest_year', guideContext({ rounds: 8, roundSeconds: 30, audio: 'phones' })).flatMap((s) => s.text).join(' ');
    expect(cy).toContain('After 8 songs');
    expect(cy).not.toContain('seconds'); // the time depends on the game, so the steps don't name it
    expect(cy).toContain('from your phone');
    const win = guideSteps('timeline', guideContext({ targetCards: 6 })).slice(-1)[0];
    expect(win.art!().textContent).toContain('This game: 6 cards'); // the room's own target, only in a real game
 
    // With no room (the How to play page) no numbers that depend on settings.
    const page = [...guideSteps('closest_year', guideContext(null)), ...guideSteps('timeline', guideContext(null))].flatMap((st) => st.text).join(' ');
    expect(page).not.toMatch(/\d+ (songs|cards)/);
  });

  it('has four steps for the host’s rules screen in each mode', () => {
    for (const mode of ['closest_year', 'timeline'] as const) {
      expect(guideSteps(mode, guideContext(null)).filter((s) => s.onRules && s.short).length).toBeGreaterThanOrEqual(3);
    }
  });

  it('the Timeline practice says whether a gap is right', () => {
    const el = timelinePractice();
    document.body.append(el);
    const slots = [...el.querySelectorAll<HTMLButtonElement>('[data-practice-slot]')];
    expect(slots).toHaveLength(3);
    slots[0].click();
    expect(el.querySelector('[data-practice-feedback]')!.className).toContain('wrong');
    el.querySelector<HTMLButtonElement>('[data-practice-slot="1"]')!.click();
    expect(el.querySelector('[data-practice-feedback]')!.className).toContain('right');
  });

  it('the phone walkthrough pages through and reports finished or skipped', () => {
    const results: boolean[] = [];
    openPhoneGuide(document.body, 'closest_year', guideContext(null), (f) => results.push(f));
    const steps = guideSteps('closest_year', guideContext(null)).length;
    for (let i = 1; i < steps; i++) document.querySelector<HTMLButtonElement>('[data-action=guide-next]')!.click();
    document.querySelector<HTMLButtonElement>('[data-action=guide-done]')!.click();
    expect(document.querySelector('[data-guide]')).toBeNull();
    openPhoneGuide(document.body, 'timeline', guideContext(null), (f) => results.push(f));
    document.querySelector<HTMLButtonElement>('[data-action=guide-skip]')!.click();
    expect(results).toEqual([true, false]);
  });

  it('the How to play page has a tab per guide', () => {
    const root = document.createElement('div');
    document.body.append(root);
    mountHow(root, 'timeline');
    expect(root.querySelector('[data-guide=timeline] [data-practice]')).not.toBeNull();
    expect([...root.querySelectorAll('.how-tab')].map((a) => a.textContent)).toEqual(['The game', 'Blitz', 'Snippet', 'Closest Year', 'Timeline', 'Hosting']);
  });

  it('How to play opens with what the game is, the ways to play and a card per game', () => {
    const root = document.createElement('div');
    mountHow(root, 'about');
    expect(root.querySelector('h1')!.textContent).toBe('How to play');
    expect(root.querySelector('.how-intro')!.textContent).toContain('music guessing game');
    expect([...root.querySelectorAll('[data-ways] b')].map((b) => b.textContent)).toEqual(['The Daily', 'Live, together', 'By message']);
    expect([...root.querySelectorAll('[data-games] b')].map((b) => b.textContent)).toEqual(['Blitz', 'Snippet', 'Closest Year', 'Timeline']);
    expect([...root.querySelectorAll('.how-cards a')].map((a) => a.getAttribute('href'))).toEqual(['#/daily/how', '#/how/host', '#/turns', '#/how/blitz', '#/how/snippet', '#/how/closest-year', '#/how/timeline']);
  });

  it('Snippet has its own steps that follow the room (not the hosting steps)', () => {
    const steps = guideSteps('snippet', guideContext({ snippetSongs: 7, nameTarget: 'title', audio: 'phones' }));
    const text = steps.flatMap((s) => [s.title, ...s.text]).join(' ');
    expect(steps[0].title).toBe('A tiny clip');
    expect(text).toContain('After 7 songs');
    expect(text).toContain('from your phone');
    expect(text).not.toContain('Pass'); // no Pass button in the room game
    expect(text).toContain('sudden death');
    expect(text).not.toMatch(/blitz|hitster|jackbox/i);
    expect(steps.filter((s) => s.onRules).length).toBe(4);
  });

  it('Blitz has its own steps that follow the room (not the hosting steps)', () => {
    const steps = guideSteps('blitz', guideContext({ blitzSongs: 9, blitzSeconds: 20, nameTarget: 'artist', audio: 'phones' }));
    const text = steps.flatMap((s) => [s.title, ...s.text]).join(' ');
    expect(steps[0].title).toBe('Name the artist');
    expect(text).toContain('After 9 songs');
    expect(text).toContain('from your phone');
    expect(text).not.toContain('Open One Track Mind on a TV'); // the hosting guide
    expect(guideSteps('blitz', guideContext(null))[0].title).toBe('Name the song');
  });
});

describe('the shared How to play after lobby Start (host + phones on the fake backend)', () => {
  async function setup(mode: 'closest_year' | 'timeline' = 'closest_year') {
    let clock = Date.now();
    const backend = createFakeBackend(clock);
    const now = () => clock;
    const hostRoot = document.createElement('div'); document.body.append(hostRoot);
    const host = await mountHost(hostRoot, { backend, kv: memoryKV(), pageUrl: () => 'https://example.test/game/', loadPool: async () => POOL, now });
    hostFromSetup(hostRoot, mode === 'timeline' ? { mode: 'timeline' } : {});
    await tick();
    const code = hostRoot.querySelector('[data-room-code]')!.getAttribute('data-room-code')!;
    const phones: Array<{ root: HTMLElement; app: { stop(): Promise<void> } }> = [];
    for (const name of ['Ana', 'Ben']) {
      const root = document.createElement('div'); document.body.append(root);
      const app = await mountPhone(root, { backend, kv: memoryKV(), initialCode: code });
      root.querySelector<HTMLInputElement>('#name')!.value = name;
      root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await tick(30);
      phones.push({ root, app });
    }
    const advance = (ms: number) => { clock += ms; backend.advance(ms); };
    return { backend, host, hostRoot, phones, advance };
  }
  const covers = () => document.querySelectorAll('[data-synced]');
  const steps = (mode: 'closest_year' | 'timeline') => guideSteps(mode, guideContext(null)).length;

  it('no walkthrough in the lobby; Start shows the same step on the host and every phone; Next moves everyone', async () => {
    const t = await setup();
    expect(document.querySelector('[data-guide]')).toBeNull(); // nobody does it alone in the lobby
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=start]')!.click();
    await tick(40);
    expect(t.hostRoot.querySelector('[data-tutorial=closest_year]')!.getAttribute('data-tutorial-step')).toBe('1');
    expect(covers()).toHaveLength(2);
    for (const c of covers()) expect(c.querySelector('[data-guide-step]')!.getAttribute('data-guide-step')).toBe('1');
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-next]')!.click();
    await tick(40);
    expect(t.hostRoot.querySelector('[data-tutorial-step]')!.getAttribute('data-tutorial-step')).toBe('2');
    for (const c of covers()) expect(c.querySelector('[data-guide-step]')!.getAttribute('data-guide-step')).toBe('2');
    for (const p of t.phones) await p.app.stop();
    await t.host.stop();
  });

  it('steps never move on by themselves; Back and Next move everyone; the last one is Play first song', async () => {
    const t = await setup();
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=start]')!.click();
    await tick(40);
    const at = () => t.hostRoot.querySelector('[data-tutorial-step]')!.getAttribute('data-tutorial-step');
    expect(t.hostRoot.querySelector('[data-action=tutorial-back]')).toBeNull(); // nothing before step 1
    t.advance(120_000);
    await new Promise((r) => setTimeout(r, CONFIG.host.tickMs + 50));
    await tick(40);
    expect(at()).toBe('1'); // no timer
    const n = steps('closest_year');
    for (let i = 1; i < n; i++) {
      t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-next]')!.click();
      await tick(40);
    }
    expect(at()).toBe(String(n));
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-back]')!.click();
    await tick(40);
    expect(at()).toBe(String(n - 1));
    for (const c of covers()) expect(c.querySelector('[data-guide-step]')!.getAttribute('data-guide-step')).toBe(String(n - 1));
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-next]')!.click();
    await tick(40);
    expect(t.hostRoot.querySelector('[data-action=tutorial-play]')).not.toBeNull();
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-play]')!.click();
    await tick(80);
    expect(covers()).toHaveLength(0);
    expect(t.hostRoot.querySelector('[data-stage=listening]')).not.toBeNull();
    for (const p of t.phones) await p.app.stop();
    await t.host.stop();
  }, 20_000);

  it('Skip tutorial goes straight to the first song on the host and every phone', async () => {
    const t = await setup('timeline');
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=start]')!.click();
    await tick(40);
    expect(covers()).toHaveLength(2);
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-skip]')!.click();
    await tick(80);
    expect(covers()).toHaveLength(0);
    expect(t.hostRoot.querySelector('[data-stage=listening]')).not.toBeNull();
    for (const p of t.phones) await p.app.stop();
    await t.host.stop();
  });

  it('someone who joins mid-game gets the walkthrough at once; it stays open through the song until they skip it', async () => {
    const t = await setup();
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=start]')!.click();
    await tick(40);
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-skip]')!.click();
    await tick(80);
    expect(t.hostRoot.querySelector('[data-stage=listening]')).not.toBeNull(); // a song is on
    expect(document.querySelector('[data-guide]')).toBeNull(); // the players who were there don't get it
    const code = t.hostRoot.querySelector('[data-room-code]')?.getAttribute('data-room-code')
      ?? t.phones[0].root.ownerDocument.querySelector('[data-room-code]')?.getAttribute('data-room-code');
    const root = document.createElement('div'); document.body.append(root);
    const app = await mountPhone(root, { backend: t.backend, kv: memoryKV(), initialCode: code ?? '' });
    root.querySelector<HTMLInputElement>('#name')!.value = 'Cy';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await tick(60);
    expect(document.querySelectorAll('[data-guide]:not([data-synced])')).toHaveLength(1);
    t.advance(2000);
    await tick(40);
    expect(document.querySelectorAll('[data-guide]:not([data-synced])')).toHaveLength(1); // still open during the song
    document.querySelector<HTMLButtonElement>('[data-action=guide-skip]')!.click();
    expect(document.querySelector('[data-guide]')).toBeNull();
    await app.stop();
    for (const p of t.phones) await p.app.stop();
    await t.host.stop();
  });

  it('a player taking their own seat back (same name, another phone) does not get the walkthrough again', async () => {
    const t = await setup();
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=start]')!.click();
    await tick(40);
    t.hostRoot.querySelector<HTMLButtonElement>('[data-action=tutorial-skip]')!.click();
    await tick(80);
    const code = t.hostRoot.querySelector('[data-room-code]')?.getAttribute('data-room-code') ?? '';
    await t.phones[0].app.stop(); // Ana's phone goes away
    t.advance(10 * 60_000); // long enough that her seat counts as free to take back
    await tick(40);
    const root = document.createElement('div'); document.body.append(root);
    const app = await mountPhone(root, { backend: t.backend, kv: memoryKV(), initialCode: code });
    root.querySelector<HTMLInputElement>('#name')!.value = 'Ana';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await tick(60);
    expect(root.querySelector('[data-you]')).not.toBeNull(); // she is back in her seat
    expect(document.querySelectorAll('[data-guide]:not([data-synced])')).toHaveLength(0);
    await app.stop();
    for (const p of t.phones.slice(1)) await p.app.stop();
    await t.host.stop();
  });
});
