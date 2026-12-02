import { chooseSlot, describeSlots, groupStacks, keepSlot, slotRange, type Card, type CardStack } from '../logic';
import { h } from './dom';
import { icon } from './kit';

export interface TimelinePicker {
  el: HTMLElement;
  /** The chosen slot, or null when nothing is chosen yet. */
  value(): number | null;
  set(slot: number | null, notify?: boolean): void;
  /** Freeze the picker (time is up). */
  disable(): void;
  /** Fill in card titles that arrived after the picker was drawn. */
  retitle(titleOf: TitleOf): void;
}

/** What a card row says beside its year: the song title once known, "Start card" for a starting card. */
export type TitleOf = (c: Card) => string;
export const defaultTitle: TitleOf = (c) => (c.starter || !c.songId ? 'Start card' : '');

export interface TimelinePickerOptions {
  timeline: readonly Card[];
  /** The player's saved slot (changeable until time is up). Dropped if it no longer fits the timeline. */
  initial?: number | null;
  onChange?: (slot: number) => void;
  titleOf?: TitleOf;
}

/**
 * A player's own timeline as a vertical list, oldest at the top (mockup D-PhoneTimeline): earned cards are quiet rows
 * (year + title), and every gap between them is a 56px row with a pink "+". Tap a gap to choose it (it turns solid
 * pink and says "This song"); tap another to change. Equal years form one stack with no gap through it.
 */
export function createTimelinePicker(o: TimelinePickerOptions): TimelinePicker {
  const { timeline } = o;
  const titleOf = o.titleOf ?? defaultTitle;
  let slot = keepSlot(timeline, o.initial);
  const slots = describeSlots(timeline);
  const buttons: (HTMLButtonElement | undefined)[] = [];

  const paint = () => buttons.forEach((b, i) => {
    if (!b) return;
    const on = i === slot;
    b.classList.toggle('chosen', on);
    b.setAttribute('aria-pressed', String(on));
    b.querySelector('.ic')!.replaceWith(icon(on ? 'slotChosen' : 'slotPlus', on ? 24 : 30));
    (b.querySelector('.slot-tag') as HTMLElement).hidden = !on;
  });

  const set = (next: number | null, notify = false) => {
    const before = slot;
    slot = next === null ? null : chooseSlot(timeline, slot, next);
    paint();
    if (slot !== null && slot !== before && notify) o.onChange?.(slot);
  };

  const list = h('ol', { class: 'tl-list', 'data-component': 'timeline-picker', 'data-cards': String(timeline.length), 'aria-label': 'Your timeline, oldest to newest' });
  const addGap = (n: number) => {
    const s = slots[n];
    const b = h('button', {
      class: 'tl-slot', type: 'button', 'data-slot': String(s.slot), 'aria-label': s.label, 'aria-pressed': 'false',
      onclick: () => set(s.slot, true),
    }, icon('slotPlus', 30), h('span', { class: 'slot-text' }, slotRange(timeline, s.slot)), h('span', { class: 'slot-tag', hidden: true }, 'This song'));
    buttons[n] = b;
    list.append(h('li', { class: 'tl-gap' }, b));
  };
  // Gaps go around a stack of equal years, never through it (equal years are always valid).
  const items: Array<{ li: HTMLElement; st: CardStack }> = [];
  for (const st of groupStacks(timeline)) {
    addGap(st.start);
    const li = stackItem(st, titleOf);
    items.push({ li, st });
    list.append(li);
  }
  addGap(timeline.length);
  paint();

  return {
    el: list, value: () => slot, set,
    disable() { for (const b of buttons) if (b) b.disabled = true; },
    retitle(t) { for (const { li, st } of items) li.querySelector('.tl-title')!.textContent = stackTitle(st, t); },
  };
}

const stackTitle = (st: CardStack, titleOf: TitleOf) => [...new Set(st.cards.map(titleOf).filter((t) => t !== ''))].join(' · ');

/** One card row, or a pile of equal-year cards with an "x2" / "x3" badge. */
function stackItem(st: CardStack, titleOf: TitleOf, newest?: (c: Card, i: number) => boolean): HTMLElement {
  const isNew = st.cards.some((c, k) => newest?.(c, st.start + k));
  const cls = `tl-card${isNew ? ' newest' : ''}${st.count > 1 ? ' stack' : ''}`;
  const attrs: Record<string, string> = { class: cls, 'data-card-year': String(st.year), 'data-stack-size': String(st.count) };
  if (st.count > 1) attrs['aria-label'] = `${st.year}, ${st.count} cards`;
  return h('li', attrs,
    h('span', { class: 'tl-year' }, String(st.year)),
    h('span', { class: 'tl-title' }, stackTitle(st, titleOf)),
    st.count > 1 ? h('span', { class: 'stack-badge', 'data-stack-badge': '' }, `x${st.count}`) : null,
    isNew ? h('span', { class: 'tl-new' }, 'NEW') : null);
}

/** A read-only list of cards (result screen). The card just won is pink with "NEW". Cards of one year form a stack. */
export function cardRow(timeline: readonly Card[], newest?: (c: Card, i: number) => boolean, titleOf: TitleOf = defaultTitle): HTMLElement {
  return h('ol', { class: 'tl-list static', 'data-component': 'card-row', 'data-cards': String(timeline.length) },
    ...groupStacks(timeline).map((st) => stackItem(st, titleOf, newest)));
}
