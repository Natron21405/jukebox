import { CONFIG } from '../logic';
import { h, type Child } from './dom';
import { icon } from './kit';

/**
 * The phone's answer box for the typed-guess games (Blitz, Snippet). It sits at the top of the screen so the iPhone
 * keyboard never covers it, with the suggestions right under it:
 *
 *   [ type here …                ] [Submit]
 *   suggestion 1 · suggestion 2 · …          (top CONFIG.guessing.suggestions, tap one to send it)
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
  /** Send a guess (typed and Submit, Enter, or a tapped suggestion). Ignored while disabled or locked out. */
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
  clear(): void;
  focus(): void;
  setSubmitLabel(label: string): void;
  /** The line under the suggestions. Empty text hides it. */
  setStatus(text: string, kind?: GuessStatusKind): void;
  /** Turn sending off (the box stays focusable, so the keyboard does not jump) or back on. `reason` goes on the button. */
  setDisabled(off: boolean, reason?: string): void;
  /**
   * Lock the box until `untilMs` (on the `now` clock) with a visible countdown: "Not it · try again in 3".
   * `onDone` runs when it opens again. A new lockout or setDisabled(false) replaces it.
   */
  lockout(untilMs: number, now: () => number, text: (secondsLeft: number) => string, onDone?: () => void): void;
  /** Stop timers (the screen is going away). */
  destroy(): void;
}

export function createGuessBox(o: GuessBoxOptions): GuessBox {
  const input = h('input', {
    class: 'ph-input guess-input', id: 'guess', name: 'guess', type: 'text', autocomplete: 'off', autocapitalize: 'words',
    autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'send', maxlength: CONFIG.guessing.maxGuessLength,
    placeholder: o.placeholder, 'aria-label': o.label, 'data-role': 'guess',
  });
  const submit = h('button', { class: 'pbtn primary guess-submit', type: 'submit', 'data-action': 'submit-guess' }, o.submitLabel ?? 'Submit');
  const list = h('ul', { class: 'guess-suggest', 'data-suggestions': '', 'aria-label': 'Suggestions' });
  const status = h('p', { class: 'guess-status', 'data-guess-status': '', role: 'status', 'aria-live': 'polite' });
  status.hidden = true;
  const form = h('form', { class: 'guess-row', autocomplete: 'off' }, input, submit);
  const el = h('section', { class: 'guess-box', 'data-component': 'guess-box' },
    h('label', { class: 'guess-label', for: 'guess' }, o.label),
    form, list, status, o.extra ?? null);

  let label = o.submitLabel ?? 'Submit';
  let off = false;
  let locked = false;
  let lockTimer: ReturnType<typeof setInterval> | undefined;

  const paintButton = (text?: string) => {
    submit.disabled = off || locked || input.value.trim() === '';
    if (text !== undefined) submit.textContent = text;
    else if (!off && !locked) submit.textContent = label;
  };
  const paintList = () => {
    const typed = input.value;
    const names = off || locked || typed.trim() === '' ? [] : o.suggest(typed).slice(0, CONFIG.guessing.suggestions);
    list.replaceChildren(...names.map((n) => h('li', {}, h('button', {
      class: 'ph-suggest guess-pick', type: 'button', 'data-suggestion': n,
      // pointerdown keeps the keyboard up on phones (the input does not lose focus before the tap lands)
      onpointerdown: (e: Event) => e.preventDefault(),
      onclick: () => { input.value = n; send(); },
    }, n))));
    list.hidden = names.length === 0;
  };
  const send = () => {
    const text = input.value.trim();
    if (!text || off || locked) return;
    o.onSubmit(text);
  };

  if (o.keepKey) input.value = keptText(o.keepKey).slice(0, CONFIG.guessing.maxGuessLength);
  const keep = () => { if (o.keepKey) keepText(o.keepKey, input.value); };
  input.addEventListener('input', () => { keep(); paintList(); paintButton(); });
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  paintList(); paintButton();

  const setStatus = (text: string, kind: GuessStatusKind = 'info') => {
    status.textContent = text;
    status.hidden = text === '';
    status.dataset.kind = kind;
  };
  const stopLock = () => { clearInterval(lockTimer); lockTimer = undefined; locked = false; el.classList.remove('locked'); };

  return {
    el, input,
    value: () => input.value,
    clear() { input.value = ''; keep(); paintList(); paintButton(); },
    focus() { input.focus({ preventScroll: true }); },
    setSubmitLabel(l) { label = l; paintButton(); },
    setStatus,
    setDisabled(v, reason) {
      if (!v) stopLock();
      off = v;
      input.readOnly = v; // readOnly, not disabled: the keyboard and focus stay where they are
      el.classList.toggle('off', v);
      paintList();
      paintButton(v ? reason ?? label : undefined);
    },
    lockout(untilMs, now, text, onDone) {
      stopLock();
      locked = true;
      el.classList.add('locked');
      input.readOnly = true;
      const tick = () => {
        const left = untilMs - now();
        if (left <= 0) {
          stopLock();
          input.readOnly = off;
          paintList(); paintButton();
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
    destroy() { stopLock(); },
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
