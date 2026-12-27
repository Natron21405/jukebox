import { CONFIG, familyOf, type Suggester } from '../logic';
import { h } from './dom';
import { bankOf, suggesterFor } from './names';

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
 * Enter or Escape, when the player touches or moves to anything else, and when the box is frozen.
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
  const outside = (e: Event) => { if (!el.isConnected || !el.contains(e.target as Node)) close(); };
  const show = () => { open = true; document.addEventListener('pointerdown', outside, true); ensure(); paint(); };
  const close = () => { open = false; document.removeEventListener('pointerdown', outside, true); paint(); };

  let key = '';
  const paint = () => {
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
      onclick: () => {
        if (input.readOnly) return;
        input.value = n;
        input.dispatchEvent(new Event('input', { bubbles: true })); // the game saves the draft and repaints Lock in
        input.blur();
        close();
      },
    }, n))));
    list.hidden = names.length === 0;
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
