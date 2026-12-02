import { clampYear, createHold, decadeChips, fraction, startYear, stepYear, type YearRange } from '../logic';
import { h } from './dom';

export interface YearPicker {
  el: HTMLElement;
  value(): number;
  set(year: number, notify?: boolean): void;
  /** Has the player picked a year yet (this round, or a saved answer)? Until then the readout is dim. */
  touched(): boolean;
  /** Freeze the picker (time is up): no more changes by touch, slider, buttons or chips. */
  disable(): void;
  /** Stop any press-and-hold that is still running (call when the screen goes away). */
  destroy(): void;
}

export interface YearPickerOptions {
  range: YearRange;
  /** Where to start: the player's saved answer or last guess. Never anything derived from the song. */
  initial?: number | null;
  /** True when `initial` is a year the player already picked this round (a saved answer): the readout starts lit. */
  touched?: boolean;
  /** Called on every change the player makes, and on their first touch even if it lands on the same year. */
  onChange?: (year: number) => void;
}

/**
 * The year picker (mockup D-PhoneYear): −1 / readout / +1 (the buttons repeat while held), then a slider with boxed
 * decade buttons in two staggered rows above and below it. The readout stays dim until the player touches anything.
 */
export function createYearPicker(o: YearPickerOptions): YearPicker {
  const { range } = o;
  let year = startYear(range, o.initial);
  let last = year;
  let touched = !!o.touched;

  const readout = h('output', { class: 'year-readout', 'data-year': String(year), 'aria-live': 'polite', for: 'year-slider' }, String(year));
  const slider = h('input', {
    class: 'year-slider', id: 'year-slider', type: 'range', min: range.min, max: range.max, step: 1, value: year,
    'aria-label': 'Release year', 'data-role': 'slider',
  });

  // Decade buttons sit at the start of their decade along the slider, alternating above and below so they never collide.
  const decades = decadeChips(range);
  const chips: HTMLButtonElement[] = [];
  const track = h('div', { class: 'year-track' });
  decades.forEach((c, i) => {
    const side = i % 2 === 0 ? 'up' : 'down';
    const at = `--at:${fraction(Math.max(c.decade, range.min), range).toFixed(4)}`;
    const chip = h('button', {
      class: `chip decade-chip ${side}`, type: 'button', style: at, 'data-chip': c.label, 'aria-label': `Jump to the ${c.decade}s`,
      'aria-pressed': 'false', onclick: () => set(c.year, true),
    }, c.label);
    chips.push(chip);
    track.append(chip, h('span', { class: `year-tick ${side}`, style: at, 'aria-hidden': 'true' }));
  });
  track.append(slider);

  function paint() {
    readout.textContent = String(year);
    readout.setAttribute('data-year', String(year));
    readout.classList.toggle('untouched', !touched);
    slider.setAttribute('aria-valuetext', String(year));
    slider.value = String(year);
    chips.forEach((chip, i) => {
      const d = decades[i];
      const on = touched && year >= d.decade && year <= d.decade + 9;
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', String(on));
    });
  }
  function set(next: number, notify = false) {
    year = clampYear(next, range);
    const first = notify && !touched;
    if (notify) touched = true;
    paint();
    if (notify && (year !== last || first)) { last = year; o.onChange?.(year); }
  }

  slider.addEventListener('input', () => set(Number(slider.value), true));

  const holds: Array<{ stop(): void }> = [];
  function stepButton(delta: 1 | -1, label: string, glyph: string) {
    const hold = createHold(() => {
      const before = year;
      set(stepYear(year, delta, range), true);
      return year !== before;
    });
    holds.push(hold);
    const btn = h('button', {
      class: `step-btn ${delta > 0 ? 'plus' : 'minus'}`, type: 'button', 'aria-label': label, 'data-step': String(delta),
    }, glyph);
    btn.addEventListener('pointerdown', (e) => {
      if (e instanceof MouseEvent && e.button > 0) return;
      e.preventDefault();
      hold.start();
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) btn.addEventListener(ev, () => hold.stop());
    btn.addEventListener('contextmenu', (e) => e.preventDefault()); // long-press must not open a menu on a phone
    // Keyboard and screen readers click without a pointer (detail 0): that is one step.
    btn.addEventListener('click', (e) => { if (e.detail === 0) set(stepYear(year, delta, range), true); });
    return btn;
  }

  const el = h('div', { class: 'year-picker', 'data-component': 'year-picker' },
    h('div', { class: 'year-top' },
      stepButton(-1, 'One year earlier', '−1'),
      readout,
      stepButton(1, 'One year later', '+1'),
    ),
    track,
  );
  paint();

  return {
    el,
    value: () => year,
    set: (y, notify) => set(y, notify),
    touched: () => touched,
    disable() {
      holds.forEach((x) => x.stop());
      for (const control of el.querySelectorAll('button, input')) (control as HTMLButtonElement | HTMLInputElement).disabled = true;
    },
    destroy: () => holds.forEach((x) => x.stop()),
  };
}
