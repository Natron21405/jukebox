import { CONFIG, familyOf, type Suggester } from '../logic';
import { h } from './dom';
import { bankOf, suggesterFor } from './names';

/** A finger that moves less than this is a tap. */
const TAP_SLOP_PX = 12;
/** How long a picked name's list waits for the click that follows the finger lifting. */
const CLICK_WAIT_MS = 400;
/** The list is never shorter than one name. */
const MIN_LIST_PX = 64;

/** The artist list for a room: the Family bank's artists in a Family room (#/host/family), else every artist. */
export const roomArtists = (settings: Record<string, unknown> | null | undefined) => () => suggesterFor('artist', undefined, bankOf(familyOf(settings)));

/**
 * Artist suggestions for the artist box in Closest Year and Timeline (live and turn-based), like the Blitz/Snippet
 * answer box: the same list (every artist in the song bank, most songs first, so it gives nothing away) and the same
 * matching (Suggester). Scoring does not change: the host still checks whatever ends up typed in the box.
 *
 * The box sits low on the screen (Timeline pins it above Lock in), so the iPhone keyboard would cover anything under
 * it. The suggestions open upward instead, floating over the card above, with the best match nearest the box. Tapping
 * one fills the box and closes the keyboard; it does not lock in (the year or spot still has to be picked).
 *
 * As in Blitz, the list does not depend on the box keeping focus: a phone may drop the focus before a tap lands, or the
 * player may put the keyboard away first to see the list, and it must still be there to tap. It closes on a pick, on
 * Enter or Escape, when the player taps or moves to anything else (scrolling is fine), and when the box is frozen.
 *
 * A name is picked as the finger lifts, not on the browser's click, which a phone can drop if the page moves. The list
 * never reaches past the visible page: with a keyboard squeezing a short phone it goes over the header, and scrolls if that is still not enough.
 */
export function artistBox(input: HTMLInputElement, load: () => Promise<Suggester> = () => suggesterFor('artist')): HTMLElement {
  const list = h('ul', { class: 'artist-suggest', 'data-suggestions': '', 'aria-label': 'Artist suggestions' });
  list.hidden = true;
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
    if (!el.contains(e.target as Node) && still(e)) close(); // a tap elsewhere; a scroll keeps the list
    else if (press?.name && still(e)) { pick(press.name); return; }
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
  const show = () => { open = true; watch(true); ensure(); paint(); };
  const close = () => { open = false; press = null; clearTimeout(picked); picked = undefined; watch(false); paint(); };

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

  /**
   * Keep the list between the top of what is visible and the box. Where a keyboard squeezes the page so far that the
   * scrolling middle has no room for it, the list goes over the header instead (fixed, so the middle cannot clip it).
   */
  const fit = () => {
    if (list.hidden) return;
    const at = list.scrollTop;
    Object.assign(list.style, { position: '', left: '', right: '', width: '', bottom: '', maxHeight: '' });
    const box = input.getBoundingClientRect();
    const seen = vv?.offsetTop ?? 0;
    const middle = el.closest('.ph-body')?.getBoundingClientRect().top ?? 0;
    const over = middle > seen && list.scrollHeight > box.top - middle - 16;
    if (over) Object.assign(list.style, { position: 'fixed', left: `${box.left}px`, right: 'auto', width: `${box.width}px`, bottom: `${window.innerHeight - box.top + 8}px` });
    list.style.maxHeight = `${Math.max(MIN_LIST_PX, Math.floor(box.top - (over ? seen : Math.max(seen, middle)) - 16))}px`;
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
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Enter') close(); });
  // Time is up or the answer is locked in: the game makes the box read-only.
  new MutationObserver(() => { if (input.readOnly) close(); }).observe(input, { attributes: true, attributeFilter: ['readonly'] });

  const el = h('div', { class: 'artist-box', 'data-component': 'artist-box' }, list, input);
  // Moving on with the Tab key (a tap elsewhere is caught by `outside`; a plain loss of focus keeps the list).
  el.addEventListener('focusout', (e) => { const to = (e as FocusEvent).relatedTarget as Node | null; if (to && !el.contains(to)) close(); });
  return el;
}
