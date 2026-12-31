import { CONFIG, songBankOf, type Suggester } from '../logic';
import { h } from './dom';
import { suggesterFor } from './names';

/** A finger that moves less than this is a tap. */
const TAP_SLOP_PX = 12;
/** How long a picked name's list waits for the click that follows the finger lifting. */
const CLICK_WAIT_MS = 400;
/** The list is never shorter than one name. */
const MIN_LIST_PX = 64;
/** Room a phone's typing panel wants: the box and three rows of names. With less than this under the header it goes over it. */
const PANEL_PX = 244;

/** A phone or tablet: fingers first, so an on-screen keyboard. */
const touchScreen = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

/** The artist list for a room: its own song bank's artists (Family, Nathan's playlist, or the usual bank). */
export const roomArtists = (settings: Record<string, unknown> | null | undefined) => () => suggesterFor('artist', undefined, songBankOf(settings));

/**
 * Artist suggestions for the artist box in Closest Year and Timeline (live and turn-based), like the Blitz/Snippet
 * answer box: the same list (every artist in the song bank, most songs first, so it gives nothing away) and the same
 * matching (Suggester). Scoring does not change: the host still checks whatever ends up typed in the box.
 *
 * On a phone, tapping the box lifts it to the top of the screen (under the timer when there is room) with the names in
 * rows right under it, as in Blitz, so the keyboard covers neither. It drops back when a name is picked or the player
 * taps elsewhere. With a mouse the box stays put and the names open upward over the card above, best match nearest the
 * box. Picking fills the box and closes the keyboard; it does not lock in (the year or spot still has to be picked).
 *
 * As in Blitz, the list does not depend on the box keeping focus: a phone may drop the focus before a tap lands, or the
 * player may put the keyboard away first to see the list, and it must still be there to tap. It closes on a pick, on
 * Enter or Escape, when the player taps or moves to anything else (scrolling is fine), and when the box is frozen.
 *
 * A name is picked as the finger lifts, not on the browser's click, which a phone can drop.
 */
export function artistBox(input: HTMLInputElement, load: () => Promise<Suggester> = () => suggesterFor('artist')): HTMLElement {
  const list = h('ul', { class: 'artist-suggest', 'data-suggestions': '', 'aria-label': 'Artist suggestions' });
  list.hidden = true;
  const panel = h('div', { class: 'artist-panel' }, list, input);
  let suggester: Suggester | null = null;
  let loading = false;
  const ensure = () => {
    if (suggester || loading) return;
    loading = true;
    void load().then((s) => { suggester = s; paint(); }).catch(() => undefined).finally(() => { loading = false; });
  };

  let open = false;
  let picked: ReturnType<typeof setTimeout> | undefined;
  /** The touch in progress, and the name it began on (null: outside the list). */
  let press: { x: number; y: number; name: string | null } | null = null;
  const still = (e: PointerEvent) => !!press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < TAP_SLOP_PX;
  const down = (e: PointerEvent) => {
    if (!el.isConnected) { close(); return; }
    const t = e.target as Element;
    press = { x: e.clientX, y: e.clientY, name: list.contains(t) ? t.closest<HTMLElement>('[data-suggestion]')?.dataset.suggestion ?? null : null };
    if (!el.contains(t) && t.closest?.('button, input')) close(); // the year, Lock in: never leave the list over them
  };
  const up = (e: PointerEvent) => {
    if (!el.contains(e.target as Node) && still(e)) { if (lifted) input.blur(); close(); } // a tap elsewhere; a scroll keeps the list
    else if (press?.name && still(e)) { pick(press.name); press = null; return; }
    press = null;
  };
  const cancel = () => { press = null; };
  const vv = typeof window === 'undefined' ? null : window.visualViewport ?? null;
  const watch = (on: boolean) => {
    const f = on ? 'addEventListener' : 'removeEventListener';
    document[f]('pointerdown', down as EventListener, true);
    document[f]('pointerup', up as EventListener, true);
    document[f]('pointercancel', cancel, true);
    document[f]('scroll', moved, true);
    for (const type of ['resize', 'scroll']) vv?.[f](type, fit);
  };
  const moved = (e: Event) => { if (e.target !== list) fit(); }; // not for the list's own scrolling
  const show = () => {
    if (input.readOnly) return;
    open = true; watch(true); ensure();
    if (!lifted && touchScreen()) lift(true);
    paint(); fit();
  };
  const close = () => { open = false; if (lifted) lift(false); press = null; clearTimeout(picked); picked = undefined; watch(false); paint(); };

  /** Put the name in the box at once; the list goes when the tap is over, so its click cannot land on what is under it. */
  const pick = (name: string) => {
    if (input.readOnly) return;
    clearTimeout(picked);
    picked = setTimeout(done, CLICK_WAIT_MS);
    if (input.value !== name) {
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true })); // the game saves the draft and repaints Lock in
    }
  };
  const done = () => { input.blur(); close(); };

  /** Phones: is the box up at the top of the screen, for typing? Its old place keeps its height, so nothing else moves. */
  let lifted = false;
  const lift = (on: boolean) => {
    el.style.height = on ? `${el.offsetHeight}px` : '';
    lifted = on;
    el.classList.toggle('typing', on);
    if (!on) { panel.style.top = ''; list.style.maxHeight = ''; }
  };

  /** Keep the panel (phones) or the list (mouse) inside what is visible: a keyboard shrinks or shifts that part of the page. */
  const fit = () => {
    const top = vv?.offsetTop ?? 0;
    if (lifted) {
      const bottom = top + (vv?.height ?? window.innerHeight);
      const head = el.closest('main')?.querySelector('.ph-head, .d-askwrap')?.getBoundingClientRect().bottom ?? 0;
      const y = Math.max(top, Math.min(head, bottom - PANEL_PX));
      panel.style.top = `${Math.round(y)}px`;
      list.style.maxHeight = `${Math.max(MIN_LIST_PX, Math.floor(bottom - y - input.offsetHeight - 32))}px`;
      return;
    }
    if (list.hidden) return;
    const at = list.scrollTop;
    const middle = el.closest('.ph-body')?.getBoundingClientRect().top ?? 0;
    list.style.maxHeight = `${Math.max(MIN_LIST_PX, Math.floor(input.getBoundingClientRect().top - Math.max(top, middle) - 16))}px`;
    list.scrollTop = at;
  };

  let key = '';
  const paint = () => {
    if (picked !== undefined && open) return; // a tap is landing: leave its button where it is
    const typed = input.value;
    const offer = open && !input.readOnly && typed.trim() !== '' && !!suggester;
    let names = offer ? suggester!.suggest(typed, CONFIG.guessing.suggestions) : [];
    // Nothing to offer when the box already holds exactly the only match.
    if (names.length === 1 && names[0] === typed.trim()) names = [];
    const k = JSON.stringify(names);
    if (k === key) return;
    key = k;
    // Rebuild only when the names change, so a tap never lands on a button that was just replaced.
    list.replaceChildren(...names.map((n) => h('li', {}, h('button', {
      class: 'ph-suggest artist-pick', type: 'button', 'data-suggestion': n,
      // Keep the input focused, so the keyboard does not drop and move the page before the tap lands.
      onpointerdown: (e: Event) => e.preventDefault(),
      onmousedown: (e: Event) => e.preventDefault(),
      onclick: () => { pick(n); done(); },
    }, n))));
    list.hidden = names.length === 0;
    list.scrollTop = 0;
    fit();
  };

  input.addEventListener('focus', show);
  input.addEventListener('input', show);
  input.addEventListener('click', () => { if (!open) show(); }); // still focused after a tap elsewhere: no new focus event
  // The keyboard's own Done: with no names to tap, there is nothing left to keep open.
  input.addEventListener('blur', () => { if (lifted && list.hidden) close(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Enter') close(); });
  // Time is up or the answer is locked in: the game makes the box read-only.
  new MutationObserver(() => { if (input.readOnly) close(); }).observe(input, { attributes: true, attributeFilter: ['readonly'] });

  const el = h('div', { class: 'artist-box', 'data-component': 'artist-box' }, panel);
  // Moving on with the Tab key (a tap elsewhere is caught by `outside`; a plain loss of focus keeps the list).
  el.addEventListener('focusout', (e) => { const to = (e as FocusEvent).relatedTarget as Node | null; if (to && !el.contains(to)) close(); });
  return el;
}
