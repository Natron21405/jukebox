import { h, type Child } from './dom';

/**
 * Shared pieces of the "Soft Signal v2" design (see design/HANDOFF.md): icons, the waveform motif, the year dial,
 * the scaled 1440 x 810 host stage and the scrolling host table. Shapes and sizes come from design/mockups/source.
 */

// ------------------------------------------------------------------ icons
// Static markup only (never user text). Colours come from CSS through currentColor, so each icon follows its class.
const ICONS = {
  correct: '<circle cx="12" cy="12" r="9.5"/><path d="M8 12.5l3 3 5-6"/>',
  close: '<path d="M12 2.8l9.2 9.2-9.2 9.2-9.2-9.2z"/><path d="M8.2 12.6c1.3-1.6 2.5-1.6 3.8 0s2.5 1.6 3.8 0"/>',
  miss: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M9 9l6 6M15 9l-6 6"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2"/><path d="M9.5 2.8h5"/>',
  waiting: '<circle cx="12" cy="12" r="10" stroke-dasharray="3 3"/>',
  tick: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  pause: '<path d="M9 6v12"/><path d="M15 6v12"/>',
  skip: '<path d="M6 6l8 6-8 6z"/><path d="M18 6v12"/>',
  kick: '<circle cx="9" cy="8" r="4"/><path d="M2 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/><path d="M16 11h6"/>',
  replay: '<path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/>',
  enter: '<path d="M10 5h8a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-8"/><path d="M4 12h10M10 8l4 4-4 4"/>',
  x: '<path d="M7 7l10 10M17 7L7 17"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v9h12v-9"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  alert: '<circle cx="12" cy="12" r="9.5"/><path d="M12 7.5v5.5"/><path d="M12 16.5v.5"/>',
  chevronUp: '<path d="M6 15l6-6 6 6"/>',
  ended: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9.5 9.5h5v5h-5z"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18h3"/>',
  speaker: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6"/><path d="M18 6.5a8 8 0 0 1 0 11"/>',
  help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.3 9.3a2.8 2.8 0 0 1 5.4 1c0 1.9-2.7 2.3-2.7 4"/><path d="M12 17.5v.3"/>',
  screen: '<rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/>',
  note: '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  // The four games (Choose a game cards, Setup header): Closest Year's gauge, Timeline's cards in a row, Blitz's bolt,
  // Snippet's stopwatch. Plus the artist mic and Change game's back chevron.
  gauge: '<path d="M4 16a8 8 0 0 1 16 0"/><path d="M12 16l4-5"/><circle cx="12" cy="16" r="1.4" fill="currentColor"/>',
  timeline: '<rect x="3" y="8" width="5" height="9" rx="1.5"/><rect x="9.5" y="6" width="5" height="11" rx="1.5" fill="currentColor"/><rect x="16" y="8" width="5" height="9" rx="1.5"/>',
  bolt: '<path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z" fill="currentColor"/>',
  stopwatch: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4.5l3 2"/><path d="M10 2.5h4"/>',
  mic: '<rect x="9" y="2.5" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v4M8.5 21.5h7"/>',
  chevronLeft: '<path d="M15 6l-6 6 6 6"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>',
  // The Daily and leagues (Daily design canvas): streak flame, share, score to beat, midnight, profile, let back in, etc.
  flame: '<path d="M12 3c1 3 5 5 5 10a5 5 0 01-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-5 1-8.5z" fill="currentColor" stroke="none"/>',
  share: '<path d="M12 3v13M7 8l5-5 5 5M5 14v5a2 2 0 002 2h10a2 2 0 002-2v-5"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 01-8 0zM8 6H5a3 3 0 003 4M16 6h3a3 3 0 01-3 4M12 13v4M8 20h8"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>',
  offline: '<path d="M2 8.8a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16.1a5 5 0 0 1 7 0"/><path d="M12 20h.01"/><path d="M3 3l18 18"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  diamond: '<path d="M12 3l9 9-9 9-9-9z"/>',
} as const;
export type IconName = keyof typeof ICONS | 'play' | 'joined' | 'slotPlus' | 'slotChosen' | 'pausedDisc';

const STROKE: Partial<Record<IconName, number>> = { link: 2.2, correct: 2.4, close: 2.4, miss: 2.4, clock: 2, waiting: 2, tick: 2.6, arrowRight: 2.6, arrowLeft: 2.6, chevronDown: 3, pause: 2.2, skip: 2.2, kick: 2, replay: 2.6, enter: 2.4, x: 2.6, home: 2.2, lock: 2.2, alert: 2.2, chevronUp: 3, ended: 1.8, phone: 2.2, speaker: 2.2, screen: 2.2, gauge: 2.4, timeline: 2, bolt: 1.6, stopwatch: 2.2, mic: 2.2, chevronLeft: 2.6, flame: 2.2, share: 2.2, trophy: 2.2, calendar: 2.2, user: 2.2, key: 2.2, offline: 2.2, gear: 2, pencil: 2.2, diamond: 2.6 };

function svgFrom(markup: string): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstElementChild as SVGElement;
}

/** An icon at `size` px. `cls` sets its colour (see .ic-* in style.css). */
export function icon(name: IconName, size = 24, cls = ''): SVGElement {
  const attrs = `width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="ic ic-${name}${cls ? ` ${cls}` : ''}"`;
  if (name === 'play') return svgFrom(`<svg ${attrs}><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`);
  if (name === 'joined') return svgFrom(`<svg ${attrs}><circle cx="12" cy="12" r="11" fill="var(--accent)"/><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="var(--on-accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
  // F-HostPaused: a pink disc with two dark bars.
  if (name === 'pausedDisc') return svgFrom(`<svg ${attrs}><circle cx="12" cy="12" r="11" fill="var(--accent)"/><path d="M9.5 7.5v9M14.5 7.5v9" stroke="var(--on-accent)" stroke-width="2.4" stroke-linecap="round"/></svg>`);
  // Timeline slots on the phone: a pink filled "+" (open gap) and a dark disc with a pink check (the chosen gap).
  if (name === 'slotPlus') return svgFrom(`<svg ${attrs}><circle cx="12" cy="12" r="11" fill="var(--accent)"/><path d="M12 7v10M7 12h10" fill="none" stroke="var(--on-accent)" stroke-width="2.6" stroke-linecap="round"/></svg>`);
  if (name === 'slotChosen') return svgFrom(`<svg ${attrs}><circle cx="12" cy="12" r="11" fill="var(--on-accent)"/><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
  return svgFrom(`<svg ${attrs} fill="none" stroke="currentColor" stroke-width="${STROKE[name] ?? 2}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`);
}

// ------------------------------------------------------------------ results
export type ResultKind = 'correct' | 'close' | 'miss' | 'none';
const RESULT_WORD: Record<ResultKind, string> = { correct: 'Correct', close: 'Close', miss: 'Miss', none: 'No answer' };
const RESULT_ICON: Record<ResultKind, IconName> = { correct: 'correct', close: 'close', miss: 'miss', none: 'clock' };

/** Closest Year: exact = Correct, within the points table = Close, otherwise Miss. */
export function yearResult(distance: number | null, closeWithin: number): ResultKind {
  if (distance === null) return 'none';
  return distance === 0 ? 'correct' : distance <= closeWithin ? 'close' : 'miss';
}

/** Icon + coloured word: results never rely on colour alone. */
export function resultMark(kind: ResultKind, size = 24, word = RESULT_WORD[kind]): HTMLElement {
  return h('span', { class: `result r-${kind}` }, icon(RESULT_ICON[kind], size), h('span', { class: 'result-word' }, word));
}

// ------------------------------------------------------------------ logo mark
/** The game's mark: a waveform whose middle bar rises into a pink pin (the song, and your guess pinned on the timeline).
 *  No letters, so it survives a rename. Same drawing as public/mark.svg and the app icons. */
export function logoMark(size = 48, cls = ''): SVGElement {
  return svgFrom(`<svg width="${size}" height="${size}" viewBox="10 10 80 80" aria-hidden="true" focusable="false" class="logo-mark${cls ? ` ${cls}` : ''}">`
    + '<g fill="var(--faint)"><rect x="15" y="45" width="9.5" height="18" rx="4.75" opacity=".55"/><rect x="28.75" y="35" width="9.5" height="38" rx="4.75"/>'
    + '<rect x="61.75" y="39" width="9.5" height="30" rx="4.75"/><rect x="75.5" y="47" width="9.5" height="14" rx="4.75" opacity=".55"/></g>'
    + '<g fill="var(--accent)"><rect x="45.25" y="28" width="9.5" height="56" rx="4.75"/><circle cx="50" cy="26" r="12.5"/></g></svg>');
}

// ------------------------------------------------------------------ waveform
const WAVES = {
  hero: [20, 36, 56, 72, 52, 32, 18],
  /** Phone hero (locked in, reconnecting, sudden death): 7 bars, 10px wide. */
  phone: [18, 32, 48, 64, 48, 32, 18],
  small: [8, 14, 18, 11, 6],
  /** Footer notes ("Next song starts when the host is ready"), always idle grey. */
  tiny: [6, 10, 14, 10, 6],
} as const;
export type WaveKind = keyof typeof WAVES;
/** The waveform motif. Hero: 7 bars, 12px wide. Small: 5 bars, 4px wide (next to "Song is playing"). */
export function wave(kind: WaveKind = 'hero', cls = ''): HTMLElement {
  const heights = WAVES[kind];
  return h('div', { class: `wave wave-${kind}${cls ? ` ${cls}` : ''}`, 'aria-hidden': 'true' },
    ...heights.map((px) => h('i', { style: `height:${px}px` })));
}

/** The host countdown: 30 bars; the lit (pink) ones drain from the right as time passes. */
export const COUNTDOWN_BARS = [24, 40, 56, 72, 60, 44, 36, 52, 76, 92, 80, 60, 44, 56, 72, 88, 96, 80, 60, 48, 64, 80, 68, 52, 40, 48, 60, 44, 32, 20];
export function countdownWave(): HTMLElement {
  return h('div', { class: 'countdown-wave', 'aria-hidden': 'true' }, ...COUNTDOWN_BARS.map((px) => h('i', { style: `height:${px}px` })));
}
/** Light the first bars in proportion to the time left. */
export function paintCountdownWave(el: Element | null, secondsLeft: number | null, totalSeconds: number) {
  if (!el) return;
  const bars = el.children;
  const lit = secondsLeft === null || totalSeconds <= 0 ? 0 : Math.ceil((Math.min(secondsLeft, totalSeconds) / totalSeconds) * bars.length);
  for (let i = 0; i < bars.length; i++) bars[i].classList.toggle('lit', i < lit);
}

// ------------------------------------------------------------------ year dial
const DIAL_FROM = 1950;
const DIAL_TO = 2026;
/** A 1950-2026 tick ruler with decade labels and a pink needle at the song's year (host reveal). */
export function yearDial(year: number, width = 520): HTMLElement {
  const pad = 24;
  const span = width - pad * 2;
  const x = (y: number) => pad + ((Math.min(DIAL_TO, Math.max(DIAL_FROM, y)) - DIAL_FROM) / (DIAL_TO - DIAL_FROM)) * span;
  const kids: HTMLElement[] = [h('div', { class: 'dial-line', style: `width:${width - pad * 2}px` })];
  for (let y = DIAL_FROM; y <= DIAL_TO; y++) {
    const tall = y % 10 === 0 ? 16 : y % 5 === 0 ? 10 : 6;
    if (width < 480 && tall === 6) continue; // a short dial keeps only the 5-year and decade ticks
    kids.push(h('div', { class: `dial-tick${y % 10 === 0 ? ' decade' : ''}`, style: `left:${(x(y) - 1).toFixed(1)}px;top:${24 - tall}px;height:${tall}px` }));
  }
  for (let d = DIAL_FROM; d <= 2020; d += 10) {
    kids.push(h('div', { class: 'dial-label', style: `left:${(x(d) - 24).toFixed(1)}px` }, String(d).slice(2)));
  }
  kids.push(h('div', { class: 'dial-needle', style: `left:${(x(year) - 3).toFixed(1)}px` }));
  return h('div', { class: 'year-dial', 'aria-hidden': 'true', style: `width:${width}px` }, ...kids);
}

// ------------------------------------------------------------------ host stage
export const STAGE_W = 1440;
export const STAGE_H = 810;

let scaleListening = false;
function setStageScale() {
  const w = window.innerWidth || STAGE_W;
  const hgt = window.innerHeight || STAGE_H;
  const scale = Math.min(w / STAGE_W, hgt / STAGE_H);
  document.documentElement.style.setProperty('--stage-scale', String(scale));
  // A phone held sideways scales the stage below 0.6: screens that opt in use bigger type there (.stage-compact).
  document.documentElement.classList.toggle('stage-compact', scale < 0.6);
}

/**
 * Every host screen is built at a fixed 1440 x 810 and scaled to fit the window (letterboxed), so the layout is the
 * same on any laptop, tablet or screen. The page underneath does not scroll; lists inside the stage do.
 */
export function hostStage(props: Record<string, string>, ...children: Child[]): HTMLElement {
  if (!scaleListening && typeof window !== 'undefined') {
    scaleListening = true;
    window.addEventListener('resize', setStageScale);
  }
  setStageScale();
  const { class: cls = '', ...rest } = props;
  return h('div', { class: 'stage-wrap' }, h('main', { class: `stage ${cls}`.trim(), ...rest }, ...children), rotateHint());
}

/**
 * The host screens are a wide 16:9 canvas, so on a phone held upright everything shrinks to a thin strip. A cover asks
 * to turn the phone sideways (CSS shows it only on a narrow portrait screen); "Keep it upright" hides it for this visit.
 */
let keepUpright = false;
function rotateHint(): HTMLElement | null {
  if (keepUpright) return null;
  const el = h('div', { class: 'rotate-hint', role: 'dialog', 'aria-label': 'Turn your phone sideways', 'data-rotate-hint': '' },
    h('div', { class: 'rotate-card' },
      h('span', { class: 'rotate-icon' }, icon('phone', 72, 'ic-accent')),
      h('div', { class: 'rotate-title' }, 'Turn your phone sideways'),
      h('div', { class: 'rotate-note' }, 'The host screen is made for a wide screen. Everyone else plays on their own phone.'),
      h('button', {
        class: 'rotate-keep', type: 'button', 'data-action': 'keep-upright',
        onclick: () => { keepUpright = true; document.querySelectorAll('[data-rotate-hint]').forEach((n) => n.remove()); },
      }, 'Keep it upright')));
  return el;
}

// ------------------------------------------------------------------ scrolling host table
/**
 * A list that scrolls inside the stage, with a fade at the bottom and an "N more below · scroll the list" line under
 * it. The count follows the scroll position (rows not yet fully in view below).
 */
export function scrollTable(o: { label: string; head: HTMLElement; rows: HTMLElement[]; attrs?: Record<string, string>; more: HTMLElement }) {
  const list = h('div', { class: 'lb', role: 'table', 'aria-label': o.label, ...(o.attrs ?? {}) }, ...o.rows);
  const update = () => {
    const view = list.scrollTop + list.clientHeight;
    const below = list.clientHeight > 0 ? o.rows.filter((r) => r.offsetTop + r.offsetHeight > view + 1).length : 0;
    o.more.replaceChildren();
    o.more.hidden = below === 0;
    if (below > 0) o.more.append(icon('chevronDown', 22, 'ic-accent'), `${below} more below · scroll the list`);
  };
  list.addEventListener('scroll', update, { passive: true });
  requestAnimationFrame(update);
  o.more.hidden = true;
  return h('div', { class: 'lb-block' }, o.head, h('div', { class: 'lb-frame' }, list, h('div', { class: 'lb-fade', 'aria-hidden': 'true' })));
}

/** The "N more below" line; place it under the table (bottom-left of the stage). */
export const moreLine = () => h('div', { class: 'more-below', 'data-more-below': '' });

/** Space bar presses the main button on host screens (as the reveal mockup shows). One listener, reattached per screen. */
let spaceTarget: (() => HTMLButtonElement | null) | null = null;
let spaceListening = false;
export function bindSpace(find: (() => HTMLButtonElement | null) | null) {
  spaceTarget = find;
  if (spaceListening || typeof window === 'undefined') return;
  spaceListening = true;
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' && e.key !== ' ') return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.isContentEditable)) return;
    const b = spaceTarget?.();
    if (b && b.isConnected && !b.disabled) { e.preventDefault(); b.click(); }
  });
}
