// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Suggester } from '../logic/suggest';
import { createGuessBox } from './guessBox';
import { PILE_CHARS } from './letterPile';

// Made-up names only.
const NAMES = ['Paper Lantern', 'Paper Moon Parade', 'Quiet Harbor'];

describe('silly mode letter pile', () => {
  it('has every letter, digit, a space and the title symbols, once each', () => {
    for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 \'&!?.,-()/+$') expect(PILE_CHARS.split(ch).length - 1).toBe(1);
  });

  it('shows the answer as tiles: no keyboard, a tap flicks a tile back, Dump empties it, suggestions after 3', () => {
    const s = new Suggester(NAMES);
    const sent: string[] = [];
    const box = createGuessBox({ label: 'Song title', placeholder: '…', suggest: (t) => s.suggest(t), onSubmit: (t) => sent.push(t), pile: true });
    document.body.replaceChildren(box.el);
    expect(box.input.readOnly).toBe(true);
    expect(box.input.getAttribute('inputmode')).toBe('none');
    const add = (t: string) => { box.input.value += t; box.input.dispatchEvent(new Event('input')); };
    add('PA');
    expect([...box.el.querySelectorAll('[data-tile]')].map((e) => e.getAttribute('data-tile'))).toEqual(['P', 'A']);
    expect(box.el.querySelector('[data-suggestions]')!.classList.contains('pile-none')).toBe(true); // 2 letters: no suggestions yet
    add('P');
    expect(box.el.querySelectorAll('[data-suggestion]').length).toBeGreaterThan(0);
    box.el.querySelectorAll('[data-tile]')[1].dispatchEvent(new Event('pointerup'));
    expect(box.value()).toBe('PP');
    (box.el.querySelector('[data-action=dump]') as HTMLButtonElement).click();
    expect(box.value()).toBe('');
    expect(box.el.querySelectorAll('[data-tile]').length).toBe(0);
    box.destroy();
  });

  it('a normal box has no pile', () => {
    const box = createGuessBox({ label: 'Song title', placeholder: '…', suggest: () => [], onSubmit: () => undefined });
    expect(box.el.querySelector('[data-pile-answer]')).toBeNull();
    expect(box.input.readOnly).toBe(false);
  });
});
