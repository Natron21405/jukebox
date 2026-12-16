// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Suggester } from '../logic/suggest';
import { artistBox } from './artistSuggest';
import { artistInput } from './phoneKit';

// Made-up names only.
const NAMES = ['Velvet Comets', 'Velvet Harbor', 'The Quiet Lanterns', 'Moss Avenue'];

async function make(start = '') {
  const input = artistInput(start);
  const box = artistBox(input, async () => new Suggester(NAMES));
  document.body.replaceChildren(box);
  const typed: string[] = [];
  input.addEventListener('input', () => typed.push(input.value));
  input.focus();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  const type = (t: string) => { input.value = t; input.dispatchEvent(new Event('input')); };
  const shown = () => [...box.querySelectorAll<HTMLButtonElement>('[data-suggestion]')].map((b) => b.dataset.suggestion);
  const list = () => box.querySelector<HTMLElement>('.artist-suggest')!;
  return { input, box, type, shown, list, typed };
}

describe('artist suggestions (Closest Year, Timeline)', () => {
  it('shows nothing until something is typed', async () => {
    const { list, shown } = await make();
    expect(shown()).toEqual([]);
    expect(list().hidden).toBe(true);
  });

  it('suggests artists from the bank as the player types, ignoring a leading "The"', async () => {
    const { type, shown, list } = await make();
    type('velv');
    expect(shown()).toEqual(['Velvet Comets', 'Velvet Harbor']);
    expect(list().hidden).toBe(false);
    type('quiet');
    expect(shown()).toEqual(['The Quiet Lanterns']);
    type('mos ave');
    expect(shown()).toEqual(['Moss Avenue']);
  });

  it('a tap fills the box, tells the game (input event), closes the list and the keyboard', async () => {
    const { input, type, box, shown, typed } = await make();
    type('velvet h');
    box.querySelector<HTMLButtonElement>('[data-suggestion="Velvet Harbor"]')!.click();
    expect(input.value).toBe('Velvet Harbor');
    expect(typed[typed.length - 1]).toBe('Velvet Harbor');
    expect(input.classList.contains('filled')).toBe(true);
    expect(document.activeElement).not.toBe(input);
    expect(shown()).toEqual([]);
  });

  it('closes when the box loses focus or time is up (read-only)', async () => {
    const { input, type, shown } = await make();
    type('velv');
    expect(shown().length).toBe(2);
    input.blur();
    expect(shown()).toEqual([]);
    input.focus();
    expect(shown().length).toBe(2);
    input.readOnly = true;
    input.blur();
    input.focus();
    expect(shown()).toEqual([]);
  });

  it('still lets the player type any name (free typing, scoring unchanged)', async () => {
    const { input, type, shown } = await make();
    type('Someone Not Listed');
    expect(shown()).toEqual([]);
    expect(input.value).toBe('Someone Not Listed');
  });
});
