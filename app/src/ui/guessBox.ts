import { CONFIG } from '../logic';
import { h, type Child } from './dom';
import { icon } from './kit';
import { onLift } from './liftTap';
import { mountLetterPile, type LetterPile } from './letterPile';

/**
 * The phone's answer box for the typed-guess games (Blitz, Snippet). It sits at the top of the screen so the iPhone
 * keyboard never covers it, with the suggestions right under it:
 *
 *   [ type here …                ] [Submit]
 *   suggestion 1 · suggestion 2 · …          (top CONFIG.guessing.suggestions, tap one to send it; Submit sends
 *                                             exactly what is typed)
 *   status line                              ("Checking…", "Not it · try again in 3", "Last try")
 *   extra slot                               (Snippet: "Pass, play more")
 *
 * Typing never redraws the screen: the game updates the box in place (status, lockout, disabled), and the box keeps
 * focus after a send so the keyboard stays up for the next try. Free typing is allowed; the host's checker decides.
 */
export interface GuessBoxOptions {
  /** "Song title" / "Artist": the box's label and placeholder. */
  label: string;
  placeholder: string;
  /** Suggestions for what has been typed (Suggester.suggest), or [] while the list is still loading. */
  suggest: (typed: string) => string[];
  /** Send a guess (typed and Submit, Enter, or a tapped suggestion). Never called while disabled or locked out. */
  onSubmit: (text: string) => void;
  /** The button's label (Blitz "Submit", Snippet "Lock in"). Change it later with setSubmitLabel. */
  submitLabel?: string;
  /** An extra button under the box (Snippet: "Pass, play more"). */
  extra?: Child;
  /**
   * Keep what is typed in this tab’s sessionStorage under this key (player and round), so a phone that reloads mid-song
   * gets it back. Only the latest box's text is kept; it is never sent anywhere.
   */
  keepKey?: string;
  /**
   * Silly mode: no keyboard. The answer is built by dragging tiles up out of a letter pile (ui/letterPile.ts), shown as
   * tiles that a tap flicks back into the pile; Dump empties it. Suggestions start after 3 characters.
   */
  pile?: boolean;
}

const KEEP = 'jukebox.typed';
function keptText(key: string): string {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEEP) ?? 'null') as { key?: string; text?: string } | null;
    return v && v.key === key && typeof v.text === 'string' ? v.text : '';
  } catch { return ''; }
}
function keepText(key: string, text: string) {
  try { sessionStorage.setItem(KEEP, JSON.stringify({ key, text })); } catch { /* private mode: nothing kept */ }
}

export type GuessStatusKind = 'info' | 'right' | 'wrong' | 'muted';

export interface GuessBox {
  el: HTMLElement;
  input: HTMLInputElement;
  value(): string;
  /** What Submit would send now: exactly what is typed (trimmed); '' when empty. */
  pick(): string;
  /**
   * Time is running out: send whatever is in the box (as Submit would), unless it is empty, turned off or locked out.
   * Returns whether something was sent.
   */
  autoSend(): boolean;
  clear(): void;
  focus(): void;
  setSubmitLabel(label: string): void;
  /** The line under the suggestions. Empty text hides it. */
  setStatus(text: string, kind?: GuessStatusKind): void;
  /** Turn sending off (the box stays focusable, so the keyboard does not jump) or back on. `reason` goes on the button. */
  setDisabled(off: boolean, reason?: string): void;
  /**
   * Stop sending until `untilMs` (on the `now` clock) with a visible countdown: "Not it · try again in 3". Typing goes on,
   * and a tapped suggestion only fills the box, so the next answer is ready to send the moment it opens.
   * `onDone` runs when it opens again. A new lockout or setDisabled(false) replaces it.
   */
  lockout(untilMs: number, now: () => number, text: (secondsLeft: number) => string, onDone?: () => void): void;
  /** Is a lockout counting down? */
  lockedOut(): boolean;
  /** Stop timers (the screen is going away). */
  destroy(): void;
}

export function createGuessBox(o: GuessBoxOptions): GuessBox {
  const input = h('input', {
    class: 'ph-input guess-input', id: 'guess', name: 'guess', type: 'text', autocomplete: 'off', autocapitalize: 'words',
    autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'send', maxlength: CONFIG.guessing.maxGuessLength,
    placeholder: o.placeholder, 'aria-label': o.label, 'data-role': 'guess',
  });
  const submit = h('button', {
    class: 'pbtn primary guess-submit', type: 'submit', 'data-action': 'submit-guess',
  }, o.submitLabel ?? 'Submit');
  const list = h('ul', { class: 'guess-suggest', 'data-suggestions': '', 'aria-label': 'Suggestions' });
  const status = h('p', { class: 'guess-status', 'data-guess-status': '', role: 'status', 'aria-live': 'polite' });
  status.hidden = true;
  // Silly mode: the typed text is shown as tiles (the input stays, hidden, so everything else works unchanged).
  const tiles = o.pile ? h('div', { class: 'pile-answer', 'data-pile-answer': '', 'aria-live': 'polite' }) : null;
  const dump = o.pile ? h('button', { class: 'pile-dump', type: 'button', 'data-action': 'dump', 'aria-label': 'Dump all letters back' }, 'Dump') : null;
  const pileHost = o.pile ? h('div', { class: 'pile-host' }) : null;
  if (o.pile) {
    input.readOnly = true;
    input.setAttribute('inputmode', 'none');
    input.tabIndex = -1;
    input.classList.add('pile-hidden');
  }
  const form = h('form', { class: 'guess-row', autocomplete: 'off' }, input, tiles, submit);
  const el = h('section', { class: `guess-box${o.pile ? ' pile-mode' : ''}`, 'data-component': 'guess-box' },
    dump ? h('div', { class: 'pile-head' }, h('label', { class: 'guess-label', for: 'guess' }, o.label), dump)
      : h('label', { class: 'guess-label', for: 'guess' }, o.label),
    form, list, status, o.extra ?? null, pileHost);

  let label = o.submitLabel ?? 'Submit';
  let off = false;
  let locked = false;
  let lockTimer: ReturnType<typeof setInterval> | undefined;
  let gone = false;

  const paintButton = (text?: string) => {
    submit.disabled = off || locked || input.value.trim() === '';
    // Only on a change: this runs many times a second, and rewriting a button under a finger can cost it the tap.
    const next = text ?? (!off && !locked ? label : null);
    if (next !== null && submit.textContent !== next) submit.textContent = next;
  };
  const pick = () => input.value.trim();
  let listKey = '';
  const paintList = () => {
    const typed = input.value;
    const names = off || typed.trim().length < (o.pile ? 3 : 1) ? [] : o.suggest(typed).slice(0, CONFIG.guessing.suggestions);
    // The game repaints the box many times a second: only rebuild the buttons when they change, or a tap that lands
    // between pointerdown and click hits a button that was just replaced and does nothing (it took several taps).
    const key = JSON.stringify(names);
    if (key === listKey) { markReady(); return; }
    listKey = key;
    list.replaceChildren(...names.map((n) => h('li', {}, h('button', {
      class: 'ph-suggest guess-pick', type: 'button', 'data-suggestion': n,
      onclick: () => choose(n), // touches are taken as the finger lifts (onLift below)
    }, n))));
    markReady();
    // Silly mode keeps the list's space even when empty, so the pile under it never jumps mid-drag.
    if (o.pile) list.classList.toggle('pile-none', names.length === 0);
    else list.hidden = names.length === 0;
  };
  const choose = (n: string) => {
    if (off) return;
    if (locked) setText(n); // the wait after a miss: ready in the box, sent with Submit once it is over
    else { input.value = n; o.onSubmit(n); }
  };
  /** During the wait, show which name is ready in the box, so a tap there is never without an answer. */
  const markReady = () => {
    for (const b of list.querySelectorAll<HTMLElement>('[data-suggestion]')) b.classList.toggle('ready', locked && b.dataset.suggestion === input.value);
  };
  const send = () => {
    const text = pick();
    if (!text || off || locked) return false;
    o.onSubmit(text);
    return true;
  };

  if (o.keepKey) input.value = keptText(o.keepKey).slice(0, CONFIG.guessing.maxGuessLength);
  const keep = () => { if (o.keepKey) keepText(o.keepKey, input.value); };
  let pile: LetterPile | null = null;
  const paintTiles = () => {
    if (!tiles || !dump) return;
    const chars = [...input.value];
    tiles.replaceChildren(...(chars.length ? chars.map((ch, i) => h('button', {
      class: `pile-tile${ch === ' ' ? ' space' : ''}`, type: 'button', 'data-tile': ch, 'aria-label': `Remove ${ch === ' ' ? 'space' : ch}`,
      // A tap or a flick sends the tile back into the pile.
      onpointerup: () => setText(chars.filter((_, k) => k !== i).join(''), ch),
    }, ch === ' ' ? '' : ch)) : [h('span', { class: 'pile-empty' }, 'Drag letters up here')]));
    dump.classList.toggle('pile-none', chars.length === 0);
  };
  /** Change the answer (silly mode) and throw `back` into the pile. */
  const setText = (text: string, back = '') => {
    input.value = text.slice(0, CONFIG.guessing.maxGuessLength);
    if (back.trim() !== '') pile?.drop(back.replace(/ /g, ''));
    input.dispatchEvent(new Event('input'));
  };
  input.addEventListener('input', () => { keep(); paintList(); paintButton(); paintTiles(); });
  // While closed (Get ready, Checking, Paused; not the wait after a miss, which only stops sending) the box keeps focus and the keyboard, so a player can
  // tap it early and be ready the moment it opens; only the typing itself is refused. (A read-only box would not bring
  // the iPhone keyboard up at all, and the page cannot raise it later without another tap.)
  const closed = () => off;
  const refuse = (e: Event) => { if (closed()) e.preventDefault(); };
  input.addEventListener('beforeinput', refuse);
  input.addEventListener('paste', refuse);
  input.addEventListener('drop', refuse);
  input.addEventListener('keydown', (e) => { if (closed() && e.key.length === 1 && !e.metaKey && !e.ctrlKey) e.preventDefault(); });
  const paintClosed = () => { input.setAttribute('aria-readonly', String(closed())); input.dataset.closed = closed() ? 'true' : ''; };
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  onLift(list, (t) => {
    const b = t.closest<HTMLElement>('[data-suggestion]');
    return b && { el: b, act: () => choose(b.dataset.suggestion!) };
  });
  onLift(submit, () => ({ el: submit, act: () => void send() }));
  paintList(); paintButton(); paintClosed(); paintTiles();
  if (pileHost && dump) {
    dump.addEventListener('click', () => setText('', input.value));
    // Wait until the box is on the page, so the pile knows how wide it is.
    const mount = () => {
      if (pile || !el.isConnected) { if (!pile && !gone) requestAnimationFrame(mount); return; }
      pile = mountLetterPile({ host: pileHost, canTake: () => !closed(), onLetter: (ch) => setText(input.value + ch) });
    };
    requestAnimationFrame(mount);
  }

  const setStatus = (text: string, kind: GuessStatusKind = 'info') => {
    if (status.textContent !== text) status.textContent = text;
    status.hidden = text === '';
    status.dataset.kind = kind;
  };
  const stopLock = () => { clearInterval(lockTimer); lockTimer = undefined; locked = false; el.classList.remove('locked'); markReady(); };

  return {
    el, input,
    value: () => input.value,
    pick,
    autoSend: () => send(),
    clear() { input.value = ''; keep(); paintList(); paintButton(); paintTiles(); },
    focus() { input.focus({ preventScroll: true }); },
    setSubmitLabel(l) { label = l; paintButton(); },
    setStatus,
    setDisabled(v, reason) {
      if (!v) stopLock();
      off = v;
      paintClosed(); // not disabled or read-only: the keyboard and focus stay where they are
      el.classList.toggle('off', v);
      paintList();
      paintButton(v ? reason ?? label : undefined);
    },
    lockout(untilMs, now, text, onDone) {
      stopLock();
      locked = true;
      el.classList.add('locked');
      const tick = () => {
        const left = untilMs - now();
        if (left <= 0) {
          stopLock();
          paintButton();
          onDone?.();
          return;
        }
        const secs = Math.ceil(left / 1000);
        setStatus(text(secs), 'wrong');
        paintButton(`Wait ${secs}`);
      };
      paintList();
      tick();
      if (locked) lockTimer = setInterval(tick, 100);
    },
    lockedOut: () => locked,
    destroy() { stopLock(); gone = true; pile?.destroy(); pile = null; },
  };
}

/** The little "Got it" / "Not it" mark used beside status text. */
export const guessMark = (ok: boolean) => icon(ok ? 'correct' : 'miss', 22, ok ? 'r-correct' : 'r-miss');

/**
 * What a phone says when the server turns a typed guess away (submit_guess reasons), so a tap on Submit never just
 * does nothing. Unknown reasons get a general line.
 */
export function guessRefusalText(reason: string): string {
  switch (reason) {
    case 'round-closed': case 'no-round': return 'Too late: the song is over.';
    case 'wrong-stage': return 'Too late for that clip. Try this one.';
    case 'stage-done': return 'You already answered this clip. Wait for the next one.';
    case 'locked-out': return 'One moment, then try again.';
    case 'paused': return 'Paused: send it again when the song carries on.';
    case 'not-started': return 'Wait for the song to start, then send it.';
    case 'pending': return 'Still checking your last answer. One moment.';
    case 'already-right': return 'You already got this one.';
    case 'no-tries': return 'You are out of tries for this song.';
    case 'no-seat': return 'This phone is no longer in the game. Join again with the room code.';
    default: return 'That did not go through. Try again.';
  }
}
