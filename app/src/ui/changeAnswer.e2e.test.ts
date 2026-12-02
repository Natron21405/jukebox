// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { GameSong } from '../logic';
import { createFakeBackend, memoryKV, type FakeBackend } from '../net';
import { mountHost } from './host';
import type { ClipPlayer } from './hostGame';
import { mountPhone } from './phone';

// Made-up songs only.
const POOL: GameSong[] = Array.from({ length: 12 }, (_, i) => ({
  id: `test-${String(i + 1).padStart(3, '0')}`,
  title: `Test Song ${i + 1}`,
  artists: [`Fake Band ${i + 1}`],
  featuredArtists: [],
  year: 1960 + i * 5,
  previewUrl: `https://audio.invalid/clip-${i + 1}.m4a`,
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls for up to 4 s: the host re-reads locks on its 1 s tick, so some steps take a real second. */
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 200; i++) { if (fn()) return; await sleep(20); }
  throw new Error(`timed out waiting for: ${what}`);
};
const q = <T extends Element = HTMLElement>(root: Element, sel: string) => root.querySelector<T>(sel);
const root = () => { const el = document.createElement('div'); document.body.append(el); return el; };
const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

function fakePlayer() {
  const log: string[] = [];
  const p: ClipPlayer = {
    play: async (u) => { log.push(`play ${u}`); },
    stop: () => { log.push('stop'); },
    pause: () => { log.push('pause'); },
    resume: async () => { log.push('resume'); },
    onError: () => undefined,
  };
  return { p, log };
}

describe('Change answer and Pause, end to end (host + 2 phones, fake network and fake audio)', () => {
  const apps: Array<{ stop(): Promise<void> }> = [];
  afterEach(async () => { for (const a of apps.splice(0)) await a.stop(); document.body.replaceChildren(); });

  async function setup(mode: 'closest_year' | 'timeline') {
    const backend: FakeBackend = createFakeBackend(Date.now());
    const audio = fakePlayer();
    const hostRoot = root();
    let ended = 0;
    apps.push(await mountHost(hostRoot, {
      backend, kv: memoryKV(), pageUrl: () => 'https://example.test/jukebox/',
      loadPool: async () => POOL, player: audio.p, rng: () => 0.5, onEnded: () => { ended++; },
    }));
    await until(() => !!q(hostRoot, '[data-room-code]'), 'room code');
    const code = q(hostRoot, '[data-room-code]')!.getAttribute('data-room-code')!;
    const phones: HTMLElement[] = [];
    for (const name of ['Ana', 'Ben']) {
      const r = root();
      apps.push(await mountPhone(r, { backend, kv: memoryKV(), initialCode: '' }));
      q<HTMLInputElement>(r, '#code')!.value = code;
      q<HTMLInputElement>(r, '#name')!.value = name;
      fire(q(r, 'form')!, 'submit');
      await until(() => !!q(r, '[data-you]'), `${name} joined`);
      phones.push(r);
    }
    if (mode === 'timeline') {
      q(hostRoot, '[data-mode=timeline]')!.click();
      await until(() => q(hostRoot, '[data-mode=timeline]')!.classList.contains('on'), 'timeline chosen');
    }
    await until(() => !(q<HTMLButtonElement>(hostRoot, '[data-action=start]')!.disabled), 'start enabled');
    q(hostRoot, '[data-action=start]')!.click();
    await until(() => q(hostRoot, '[data-stage=between]') !== null, 'host between rounds');
    q(hostRoot, '[data-action=next]')!.click();
    await until(() => q(hostRoot, '[data-stage=listening]') !== null, 'listening');
    await until(() => phones.every((p) => q(p, '[data-stage=answer]') !== null), 'answer screens');
    return { backend, audio, hostRoot, phones, code, ended: () => ended };
  }
  const progress = (hostRoot: HTMLElement) => q(hostRoot, '[data-progress]')?.textContent;

  it('Closest Year: lock in, change answer, lock in again; the reveal uses the last answer', async () => {
    const { hostRoot, phones: [ana, ben] } = await setup('closest_year');

    // Ana locks in 1990 with one artist guess.
    for (let k = 0; k < 2; k++) q(ana, '[data-step="1"]')!.click();
    q<HTMLInputElement>(ana, '[data-role=artist]')!.value = 'first guess';
    fire(q(ana, '[data-role=artist]')!, 'input');
    q(ana, '[data-action=lock]')!.click();
    await until(() => q(ana, '[data-stage=locked]') !== null, 'Ana locked');
    expect(q(ana, '[data-locked-year]')!.getAttribute('data-locked-year')).toBe('1990');
    expect(q(ana, '[data-action=change-answer]')!.textContent).toBe('Change answer');
    expect(q(ana, '[data-change-hint]')!.textContent).toBe('You can change it until time runs out.');
    expect(ana.textContent).not.toContain('cannot be changed');
    expect(q(ana, '[data-countdown]')!.textContent).not.toBe(''); // the timer stays on the locked screen
    await until(() => progress(hostRoot) === '1 of 2 locked in', 'host counts the lock');

    // Change answer: back to the answer screen, prefilled, and the host waits for Ana again.
    q(ana, '[data-action=change-answer]')!.click();
    await until(() => q(ana, '[data-stage=answer]') !== null, 'Ana answering again');
    expect(q(ana, '.year-readout')!.textContent).toBe('1990');
    expect(q<HTMLInputElement>(ana, '[data-role=artist]')!.value).toBe('first guess');
    expect(q<HTMLButtonElement>(ana, '[data-action=lock]')!.disabled).toBe(false);
    await until(() => progress(hostRoot) === '0 of 2 locked in', 'host sees the lock taken back (on its tick)');

    // Ben locks in meanwhile: the round must NOT end, because Ana is answering again.
    q(ben, '[data-step="1"]')!.click();
    q(ben, '[data-action=lock]')!.click();
    await until(() => progress(hostRoot) === '1 of 2 locked in', 'Ben counted');
    await sleep(1200); // a full host tick
    expect(q(hostRoot, '[data-stage=listening]')).not.toBeNull();

    // Ana edits and locks in again: everyone is in, the host reveals, and Ana's row has her last answer.
    for (let k = 0; k < 3; k++) q(ana, '[data-step="1"]')!.click();
    q<HTMLInputElement>(ana, '[data-role=artist]')!.value = 'second guess';
    fire(q(ana, '[data-role=artist]')!, 'input');
    q(ana, '[data-action=lock]')!.click();
    await until(() => q(hostRoot, '[data-stage=reveal]') !== null, 'host reveal');
    expect(q(hostRoot, '.lb-row[data-player=Ana] [data-year-guess]')!.getAttribute('data-year-guess')).toBe('1993');
    expect(q(hostRoot, '.lb-row[data-player=Ana] [data-mark=artist] .typed')!.textContent).toContain('second guess');
    await until(() => q(ana, '[data-stage=result]') !== null, 'Ana result');
    expect(q(ana, '[data-mark=year]')!.getAttribute('data-year-guess')).toBe('1993');
  });

  it('Timeline: change answer reopens the same spot; the reveal uses the spot locked in last', async () => {
    const { backend, code, hostRoot, phones: [ana, ben] } = await setup('timeline');
    const slots = () => [...ana.querySelectorAll('[data-slot]')].map((e) => e.getAttribute('data-slot')!);
    const [first, , last] = slots();

    q(ana, `[data-slot="${first}"]`)!.click();
    q(ana, '[data-action=lock]')!.click();
    await until(() => q(ana, '[data-stage=locked]') !== null, 'Ana locked');
    expect(q(ana, '[data-locked-slot]')!.getAttribute('data-locked-slot')).toBe(first);

    q(ana, '[data-action=change-answer]')!.click();
    await until(() => q(ana, '[data-stage=answer]') !== null, 'Ana answering again');
    expect(q(ana, `[data-slot="${first}"]`)!.classList.contains('chosen')).toBe(true); // prefilled with the saved spot
    q(ana, `[data-slot="${last}"]`)!.click();
    q(ana, '[data-action=lock]')!.click();
    await until(() => q(ana, '[data-stage=locked]') !== null, 'Ana locked again');
    expect(q(ana, '[data-locked-slot]')!.getAttribute('data-locked-slot')).toBe(last);

    q(ben, '[data-slot="0"]')!.click();
    q(ben, '[data-action=lock]')!.click();
    await until(() => q(hostRoot, '[data-stage=reveal]') !== null, 'host reveal');
    const creds = backend.hostCredsFor(code);
    const round = (await backend.getLatestRound(creds.roomId))!;
    const anaId = (await backend.getPlayers(creds.roomId)).find((p) => p.name === 'Ana')!.id;
    const row = (round.reveal as { rows: Array<{ playerId: string; slot: number | null }> }).rows.find((r) => r.playerId === anaId)!;
    expect(String(row.slot)).toBe(last);
  });

  it('Pause freezes the clip and the timers on the host and the phones; Resume carries on; End game closes the room', async () => {
    const { audio, hostRoot, phones, ended } = await setup('closest_year');
    const [ana] = phones;
    // Ana starts typing; the pause must not wipe it.
    q<HTMLInputElement>(ana, '[data-role=artist]')!.value = 'still here';
    fire(q(ana, '[data-role=artist]')!, 'input');

    q(hostRoot, '[data-action=pause]')!.click();
    await until(() => q(hostRoot, '[data-paused]') !== null, 'paused card');
    expect(audio.log).toContain('pause');
    expect(q(hostRoot, '[data-paused]')!.textContent).toContain('Paused');
    expect(q<HTMLButtonElement>(hostRoot, '[data-action=pause]')!.disabled).toBe(true);
    await until(() => phones.every((p) => q(p, '[data-playing]')?.hasAttribute('data-paused') === true), 'phones show Paused');
    for (const p of phones) expect(q(p, '[data-playing]')!.textContent).toBe('Paused');
    const hostAt = q(hostRoot, '[data-countdown]')!.textContent;
    const phoneAt = q(ana, '[data-countdown]')!.textContent;
    await sleep(1300); // the clocks run on, the timers do not
    expect(q(hostRoot, '[data-countdown]')!.textContent).toBe(hostAt);
    expect(q(ana, '[data-countdown]')!.textContent).toBe(phoneAt);
    expect(q(hostRoot, '[data-stage=listening]')).not.toBeNull();
    expect(q<HTMLInputElement>(ana, '[data-role=artist]')!.value).toBe('still here');

    q(hostRoot, '[data-action=resume]')!.click();
    await until(() => q(hostRoot, '[data-paused]') === null, 'resumed');
    expect(audio.log.filter((x) => x.startsWith('play'))).toHaveLength(1); // resumed, not restarted
    expect(audio.log).toContain('resume');
    await until(() => phones.every((p) => !q(p, '[data-playing]')!.hasAttribute('data-paused')), 'phones running again');
    expect(q(ana, '[data-playing]')!.textContent).toBe('Song is playing');

    // End game needs a second tap, then the room is gone for everyone.
    q(hostRoot, '[data-action=pause]')!.click();
    await until(() => q(hostRoot, '[data-action=end-game]') !== null, 'paused again');
    q(hostRoot, '[data-action=end-game]')!.click();
    expect(q(hostRoot, '[data-action=end-game]')!.textContent).toBe('Tap again to end');
    expect(ended()).toBe(0);
    q(hostRoot, '[data-action=end-game]')!.click();
    await until(() => ended() === 1, 'host left the ended game');
    await until(() => phones.every((p) => q(p, '[data-ended=ended]') !== null), 'phones show the host ended the game');
  });
});
