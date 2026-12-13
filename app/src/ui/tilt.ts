import { posOf, rollMarble, stopAt, type Marble } from '../logic';
import { h } from './dom';

/**
 * Silly mode's tilt pickers: a marble rolls along the year picker (tilt left/right) or the timeline (tilt toward or
 * away from you), and the stop it sits on is the player's pick. Touch on the picker is switched off.
 *
 * iPhone Safari only sends motion data after the player taps a button that asks (DeviceOrientationEvent.requestPermission),
 * so the first round shows "Tap to start tilting". Permission lasts for the page, so later rounds roll at once.
 * A device with no sensor (a laptop) gets a marble that wanders on its own.
 */

type Permission = 'unknown' | 'granted' | 'denied';
let permission: Permission = 'unknown';
let listening = false;
let reading: { beta: number; gamma: number } | null = null;

type PermissionApi = { requestPermission?: () => Promise<'granted' | 'denied'> };
const permissionApi = (): PermissionApi['requestPermission'] =>
  typeof DeviceOrientationEvent !== 'undefined' ? (DeviceOrientationEvent as unknown as PermissionApi).requestPermission : undefined;

function onOrientation(e: DeviceOrientationEvent) {
  if (e.beta === null || e.gamma === null) return;
  reading = { beta: e.beta, gamma: e.gamma };
}
function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('deviceorientation', onOrientation);
}

/** Needs a tap first (iPhone) and has not had one yet. */
const needsTap = () => permission === 'unknown' && !!permissionApi();

async function askPermission(): Promise<void> {
  const ask = permissionApi();
  if (!ask) { permission = 'granted'; listen(); return; }
  try { permission = (await ask.call(DeviceOrientationEvent)) === 'granted' ? 'granted' : 'denied'; } catch { permission = 'denied'; }
  if (permission === 'granted') listen();
}

/** Left/right and toward/away tilt in degrees, corrected for a phone held sideways. */
function tiltNow(): { x: number; y: number } | null {
  if (!reading) return null;
  const angle = (typeof screen !== 'undefined' && screen.orientation?.angle) || 0;
  const { beta, gamma } = reading;
  if (angle === 90) return { x: beta, y: -gamma };
  if (angle === 270 || angle === -90) return { x: -beta, y: gamma };
  return { x: gamma, y: beta };
}

export interface TiltOptions {
  /** The picker element: gets the marble, the note, and touch switched off. */
  el: HTMLElement;
  /** 'x' rolls left/right (year picker), 'y' rolls up/down (timeline). */
  axis: 'x' | 'y';
  /** How many stops the marble can land on (years, or gaps in the timeline). */
  count: number;
  /** The stop it starts on. */
  start: number;
  /** The marble moved onto another stop (also called once at the start). */
  onStop: (i: number) => void;
  /** Draw the marble at `pos` (0..1 along the picker). */
  place: (marble: HTMLElement, pos: number) => void;
}

export interface Tilt {
  /** The note and "Tap to start tilting" button, shown just above the picker. */
  bar: HTMLElement;
  /** Freeze the marble where it is (time is up, or the screen went away). */
  stop(): void;
}

export function attachTilt(o: TiltOptions): Tilt {
  let m: Marble = { pos: posOf(o.start, o.count), vel: 0 };
  let at = -1;
  let neutral: number | null = null; // the toward/away angle the phone was held at when the marble started
  let running = false;
  let stopped = false;
  let frame = 0;
  let last = 0;
  let seen = false;
  let drift = 0;
  const startedAt = performance.now();

  const marble = h('span', { class: 'tilt-marble', 'aria-hidden': 'true' });
  const note = h('p', { class: 'tilt-note', 'data-tilt-note': '' });
  const startBtn = h('button', { class: 'tilt-start', type: 'button', 'data-action': 'start-tilt' }, 'Tap to start tilting');
  o.el.classList.add('tilt-on', `tilt-${o.axis}`);
  o.el.append(marble);
  const bar = h('div', { class: 'tilt-bar' }, note, startBtn);
  if (o.el.parentNode) o.el.before(bar); // otherwise the caller places `bar`

  const say = () => {
    startBtn.hidden = !needsTap();
    note.textContent = needsTap() ? 'Silly mode: your phone picks by tilting. Tap the button, then tilt.'
      : permission === 'denied' ? 'No tilt allowed, so the marble rolls wherever it likes. Good luck.'
      : !reading && performance.now() - startedAt > 1500 ? 'No tilt sensor here, so the marble wanders on its own.'
      : o.axis === 'x' ? 'Tilt left or right. Wherever the marble stops is your guess.'
      : 'Tilt toward you or away. Wherever the marble stops is your guess.';
  };
  startBtn.addEventListener('click', () => { void askPermission().then(() => { say(); listen(); }); });

  const move = () => {
    o.place(marble, m.pos);
    const i = stopAt(m.pos, o.count);
    if (i !== at) { at = i; o.onStop(i); }
  };

  const tick = (t: number) => {
    if (stopped) return;
    if (o.el.isConnected) seen = true;
    else if (seen) { stopped = true; return; } // the screen went away
    const dt = last ? (t - last) / 1000 : 0;
    last = t;
    const tilt = tiltNow();
    let deg: number;
    if (needsTap()) deg = 0; // waiting for the tap: the marble sits still
    else if (tilt && permission !== 'denied') {
      if (o.axis === 'x') deg = tilt.x;
      else { neutral ??= tilt.y; deg = tilt.y - neutral; } // tip the top toward you: rolls down (newer)
    } else {
      // No sensor (or no permission): a lazy random wander, so the joke still works.
      drift = Math.max(-25, Math.min(25, drift + (Math.random() - 0.5) * 6));
      deg = drift;
    }
    m = rollMarble(m, deg, dt);
    move();
    if (Math.floor(t / 500) !== Math.floor((t - dt * 1000) / 500)) say();
    frame = requestAnimationFrame(tick);
  };

  function begin() {
    if (!needsTap()) listen();
    if (running || stopped) return;
    running = true;
    frame = requestAnimationFrame(tick);
  }

  say();
  move(); // the marble's first stop counts as a pick straight away: whatever it lands on is the guess
  if (permission === 'unknown' && !permissionApi()) permission = 'granted';
  begin();
  return {
    bar,
    stop() {
      stopped = true; cancelAnimationFrame(frame);
      startBtn.hidden = true;
      o.el.classList.add('tilt-frozen');
    },
  };
}

/** Testing hook: forget the permission and readings (each test starts like a fresh page). */
export function resetTiltForTests(): void {
  permission = 'unknown'; reading = null;
  if (listening) window.removeEventListener('deviceorientation', onOrientation);
  listening = false;
}

/** Tilt left/right to roll the year. Picks a year at once (the marble's starting spot). */
export function tiltYears(picker: { el: HTMLElement; value(): number; set(y: number, notify?: boolean): void }, range: { min: number; max: number }): Tilt {
  const track = (picker.el.querySelector('.year-track') as HTMLElement | null) ?? picker.el;
  picker.el.classList.add('tilt-picker');
  return attachTilt({
    el: track, axis: 'x', count: range.max - range.min + 1, start: picker.value() - range.min,
    onStop: (i) => picker.set(range.min + i, true),
    place: (marble, pos) => { marble.style.left = `${(pos * 100).toFixed(2)}%`; },
  });
}

/**
 * Tilt toward/away to roll down/up the timeline. The marble sits beside the gaps; the gap it is on is chosen (and
 * scrolled into view, which is half the fun). The caller puts `bar` above the list.
 */
export function tiltTimeline(picker: { el: HTMLElement; value(): number | null; set(slot: number | null, notify?: boolean): void }): Tilt {
  const list = picker.el;
  list.classList.add('tilt-picker');
  const gaps = () => [...list.querySelectorAll<HTMLButtonElement>('.tl-slot')];
  const n = gaps().length;
  const saved = picker.value();
  const savedAt = gaps().findIndex((b) => Number(b.dataset.slot) === saved);
  return attachTilt({
    el: list, axis: 'y', count: n, start: savedAt >= 0 ? savedAt : Math.floor(n / 2),
    onStop: (i) => {
      const b = gaps()[i];
      if (!b) return;
      picker.set(Number(b.dataset.slot), true);
      b.scrollIntoView?.({ block: 'nearest' });
    },
    place: (marble, pos) => {
      const all = gaps();
      if (all.length === 0) return;
      // Between the centres of the two nearest gaps (the list is the offset parent), so it rolls smoothly past the cards.
      const f = pos * (all.length - 1);
      const k = Math.floor(f);
      const centre = (b: HTMLElement) => b.offsetTop + b.offsetHeight / 2;
      const a = centre(all[k]), b = centre(all[Math.min(all.length - 1, k + 1)]);
      marble.style.top = `${(a + (b - a) * (f - k)).toFixed(1)}px`;
    },
  });
}
