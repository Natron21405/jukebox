import { h, type Child } from './dom';
import { isPaused, timeLeftMs, type RoundTiming } from '../logic';
import { icon, logoMark, wave, type IconName, type ResultKind } from './kit';

/**
 * Shared pieces of the phone screens ("Soft Signal v2", mockups D-Phone*, E-Phone*, F-Phone*): the screen frame with a
 * pinned bottom bar, the header (player chip, round label, state line, timer box and bar), cards, result rows and
 * footer notes. Plain builders over h(); the mode screens (phone.ts, phoneGame.ts, phoneTimeline.ts) fill them in.
 */

export interface PhoneScreenParts {
  /** Top area: never scrolls. */
  head?: Child[];
  /** Middle: scrolls when it does not fit; content is centred when it does. */
  body?: Child[];
  /** Pinned to the bottom (main action or a footer note). */
  foot?: Child | Child[];
  /** Extra class on the screen (e.g. 'list' for a body that is one scrolling list). */
  cls?: string;
  attrs?: Record<string, string>;
}

/** The phone frame: 100dvh, fluid up to about 480px, header / scrolling middle / pinned bottom bar. */
export function phoneScreen(stage: string, p: PhoneScreenParts): HTMLElement {
  const center = h('div', { class: 'ph-center' }, ...(p.body ?? []));
  const body = h('div', { class: 'ph-body' }, center);
  const hint = moreBelow(body, center);
  return h('main', { class: `screen phone ph${p.cls ? ` ${p.cls}` : ''}`, 'data-stage': stage, ...(p.attrs ?? {}) },
    p.head ? h('header', { class: 'ph-head' }, ...p.head) : null,
    body,
    hint,
    p.foot ? h('footer', { class: 'ph-foot' }, ...(Array.isArray(p.foot) ? p.foot : [p.foot])) : null);
}

/**
 * A small "Scroll down" pill in its own row between a phone screen's scrolling middle and its bottom bar, shown only
 * while part of the middle is out of sight below (short phones: the artist box, Timeline gaps, the game-over list).
 * It takes its own space rather than floating over the content, so it never covers a name box or a row. Tapping it
 * scrolls down.
 */
function moreBelow(body: HTMLElement, content: HTMLElement): HTMLElement {
  const hint = h('button', { class: 'ph-more', type: 'button', 'data-more-below': '', tabindex: '-1', 'aria-hidden': 'true' }, icon('chevronDown', 18), 'Scroll down');
  hint.hidden = true;
  hint.addEventListener('click', () => body.scrollBy({ top: Math.max(120, body.clientHeight * 0.6), behavior: 'smooth' }));
  let ro: ResizeObserver | null = null;
  const paint = () => {
    if (!body.isConnected) { ro?.disconnect(); return; } // the screen was replaced (removing it fires one last resize)
    hint.hidden = body.scrollHeight - body.scrollTop - body.clientHeight <= 32; // a sliver of padding or a hint line is not worth a pill
  };
  body.addEventListener('scroll', paint, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(paint);
    ro.observe(body); ro.observe(content);
  }
  requestAnimationFrame(paint);
  return hint;
}

/** "Priya · 27 pts": pink dot, name, muted stat. Never wraps; a long name is cut with an ellipsis. */
export function youChip(name: string, stat: string, attrs: Record<string, string> = {}): HTMLElement {
  return h('div', { class: 'player-chip', 'data-you': name },
    h('span', { class: 'pc-name' }, name),
    stat && h('span', { class: 'pc-stat', ...attrs }, `· ${stat}`));
}

/** Small "One Track Mind" mark (lobby, host ended). */
export const brandMark = () => h('div', { class: 'ph-brand' }, logoMark(28), h('span', {}, 'One Track Mind'));

/**
 * The 40px top row: chip (or brand) on the left, a spaced caps label on the right ("ROUND 9 / 15"). The pink label is
 * SUDDEN DEATH: it sits on two short lines and the chip drops its score, so the player's name still fits.
 */
export function topRow(left: Child, label: string, pink = false): HTMLElement {
  return h('div', { class: `ph-top${pink ? ' sd' : ''}` }, left, label && h('div', { class: `ph-label${pink ? ' pink' : ''}`, 'data-round-label': '' }, label));
}

/** The state line: a 26px word ("Year + artist", "Locked in", "Round result") with a muted line under it, and the timer box on the right. */
export function stateRow(word: string, sub: Child, timer?: Child): HTMLElement {
  return h('div', { class: 'ph-state' },
    h('div', { class: 'ph-state-text' }, h('div', { class: 'ph-word', 'data-state-word': '' }, word), sub ? h('div', { class: 'ph-sub' }, sub) : null),
    timer);
}

export interface PhoneTimer {
  box: HTMLElement;
  bar: HTMLElement;
  /** The line under the state word: "Song is playing", or "Paused" while the host has paused the round. */
  status: HTMLElement;
  stop(): void;
}

/**
 * The round timer: a big number in a box ("18 sec") and a 10px pink bar that drains. Repaints itself until stop().
 * `round` is read on every paint, so a pause or resume that changes the round row shows up without a redraw: while
 * paused the number and bar stand still and the status line reads "Paused".
 */
export function phoneTimer(round: () => RoundTiming | null | undefined, totalSeconds: number, now: () => number): PhoneTimer {
  const n = h('span', { class: 'n', 'data-countdown': '' });
  const box = h('div', { class: 'timer-box', role: 'timer' }, n, h('span', { class: 'u' }, 'sec'));
  const fill = h('span', {});
  const bar = h('div', { class: 'timer-bar', role: 'progressbar', 'aria-label': 'Time left', 'aria-valuemin': '0' }, fill);
  const status = h('span', { class: 'ph-playing', 'data-playing': '' });
  const total = Math.max(1, totalSeconds) * 1000;
  let shownPaused: boolean | null = null;
  const paint = () => {
    const r = round();
    const paused = isPaused(r);
    if (paused !== shownPaused) {
      shownPaused = paused;
      status.replaceChildren(...(paused ? [icon('pause', 18), 'Paused'] : [wave('small'), 'Song is playing']));
      status.toggleAttribute('data-paused', paused);
      box.classList.toggle('paused', paused);
      bar.classList.toggle('paused', paused);
    }
    const left = timeLeftMs(r, now());
    if (left === null) { n.textContent = ''; fill.style.width = '0%'; return; }
    const secs = Math.ceil(left / 1000);
    n.textContent = String(secs);
    box.setAttribute('aria-label', paused ? `Paused at ${secs} seconds` : `${secs} seconds left`);
    bar.setAttribute('aria-valuemax', String(Math.round(total / 1000)));
    bar.setAttribute('aria-valuenow', String(secs));
    fill.style.width = `${Math.min(100, (left / total) * 100).toFixed(1)}%`;
  };
  paint();
  const t = setInterval(paint, 250);
  return { box, bar, status, stop: () => clearInterval(t) };
}

/** A phone card (Year / Artist / results). `label` is the bold header row with an optional muted note on the right. */
export function card(label: string | null, note: Child, ...kids: Child[]): HTMLElement {
  return h('section', { class: 'ph-card', 'aria-label': label ?? undefined },
    label && h('div', { class: 'ph-card-head' }, h('span', { class: 'ph-card-label' }, label), note ? h('span', { class: 'ph-card-note' }, note) : null),
    ...kids);
}

/** A big centred message: optional icon or waveform, a 32px title, a muted line. */
export function heroMessage(art: Child, title: string, text: Child | Child[], attrs: Record<string, string> = {}): HTMLElement {
  const lines = Array.isArray(text) ? text : [text];
  return h('div', { class: 'ph-hero', ...attrs }, art, h('h1', { class: 'ph-title' }, title), lines.some(Boolean) ? h('p', { class: 'ph-text' }, ...lines) : null);
}

/** A footer note with the idle grey waveform ("Next song starts when the host is ready"). */
export const footNote = (text: string) => h('div', { class: 'ph-note' }, wave('tiny', 'idle'), h('span', {}, text));

/** An inline error line under a field: red alert icon + text, optional action button on the right. */
export function errorLine(text: Child, attrs: Record<string, string> = {}, action?: Child): HTMLElement {
  return h('div', { class: 'ph-error', role: 'alert', ...attrs }, icon('alert', 22, 'ic-miss'), h('span', { class: 'ph-error-text' }, text), action);
}

/** One row of the result card: result icon, "Year · you said 1992", "Close · off by 1", and the points on the right. */
export function resultRow(o: { kind: ResultKind; label: Child | Child[]; word: string; detail?: string; points: string; attrs?: Record<string, string> }): HTMLElement {
  const none = o.kind === 'none';
  return h('div', { class: 'ph-rrow', ...(o.attrs ?? {}) },
    icon(RESULT_ICONS[o.kind], 32, `r-${o.kind}`),
    h('div', { class: 'ph-rrow-text' },
      h('div', { class: 'ph-rrow-label' }, ...(Array.isArray(o.label) ? o.label : [o.label])),
      h('div', { class: 'ph-rrow-word' }, h('span', { class: `r-${o.kind}` }, o.word), o.detail ? h('span', { class: 'ph-rrow-detail' }, ` · ${o.detail}`) : null)),
    h('span', { class: `ph-rrow-pts${none ? ' none' : ''}` }, o.points));
}
const RESULT_ICONS: Record<ResultKind, IconName> = { correct: 'correct', close: 'close', miss: 'miss', none: 'clock' };

/** "you said <b>Sparrowfield</b>" with the typed text in bold white. */
export const youSaid = (label: string, said: string) => [label, ' · you said ', h('b', {}, said)] as Child[];

/** Primary (pink) and secondary (grey) full-width phone buttons. */
export function bigButton(label: string, attrs: Record<string, string | boolean> = {}, kind: 'primary' | 'secondary' = 'primary', onClick?: () => void): HTMLButtonElement {
  const b = h('button', { class: `pbtn ${kind}`, type: 'button', ...attrs }, label);
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/** "14 of 20 locked in · Waiting on the rest" with a grey progress bar. Repaint with paintLockProgress. */
export function lockProgress(): HTMLElement {
  return h('div', { class: 'ph-progress', 'data-lock-progress': '' },
    h('div', { class: 'ph-progress-row' }, h('span', { class: 'ph-progress-count' }), h('span', { class: 'ph-progress-note' }, 'Waiting on the rest')),
    h('div', { class: 'ph-progress-bar', 'aria-hidden': 'true' }, h('span', {})));
}
export function paintLockProgress(root: ParentNode, locked: number, expected: number) {
  const el = root.querySelector('[data-lock-progress]');
  if (!el) return;
  el.querySelector('.ph-progress-count')!.textContent = `${locked} of ${expected} locked in`;
  el.querySelector('.ph-progress-note')!.textContent = expected > 0 && locked >= expected ? 'Everyone is in' : 'Waiting on the rest';
  (el.querySelector('.ph-progress-bar > span') as HTMLElement).style.width = `${expected > 0 ? Math.round((locked / expected) * 100) : 0}%`;
}

/** The song as revealed on a result screen: year (56px) beside title and artist. Carries the data-answer-* hooks. */
export function songCard(song: { title?: string; artists?: string[]; featuredArtists?: string[]; year?: number } | undefined): HTMLElement | null {
  if (!song) return null;
  const artists = [...(song.artists ?? []), ...(song.featuredArtists ?? []).map((a) => `feat. ${a}`)].join(', ');
  return h('section', { class: 'ph-card ph-song', 'aria-label': 'The song', 'data-answer-block': '' },
    song.year !== undefined && h('div', { class: 'ph-song-year', 'data-answer-year': String(song.year) }, String(song.year)),
    h('div', { class: 'ph-song-text' },
      song.title && h('div', { class: 'ph-song-title', 'data-answer-song': '' }, song.title),
      artists && h('div', { class: 'ph-song-artist', 'data-answer-artist': '' }, artists)));
}

/** The artist box used on both answer screens (always open, as prominent as the year). */
export function artistInput(value: string): HTMLInputElement {
  const input = h('input', {
    class: 'ph-input', id: 'artist', name: 'artist', type: 'text', autocomplete: 'off', autocapitalize: 'words',
    autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'done', maxlength: 100, value,
    placeholder: 'Who sings it?', 'aria-label': 'Artist', 'data-role': 'artist',
  });
  const mark = () => input.classList.toggle('filled', input.value.trim() !== '');
  input.addEventListener('input', mark);
  mark();
  // "Done" on the phone keyboard just closes it.
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  return input;
}

/** A little "up 2 places" / "down 1 place" / "same place" line under the standings. */
export function placeMove(change: number | null): HTMLElement | null {
  if (change === null) return null;
  if (change === 0) return h('span', { class: 'ph-move same', 'data-move': '0' }, 'Same place');
  const up = change > 0;
  const n = Math.abs(change);
  return h('span', { class: `ph-move ${up ? 'up' : 'down'}`, 'data-move': String(change) },
    icon(up ? 'chevronUp' : 'chevronDown', 14), `${up ? 'Up' : 'Down'} ${n} place${n === 1 ? '' : 's'}`);
}
