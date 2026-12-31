// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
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

const touch = (type: string, el: Element, y = 0) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 5, clientY: y }));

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

  it('a tap still lands when the box lost its focus first (keyboard put away, or the phone dropped it)', async () => {
    const { input, box, type, shown } = await make();
    type('velv');
    const button = box.querySelector<HTMLButtonElement>('[data-suggestion="Velvet Harbor"]')!;
    input.blur();
    expect(shown().length).toBe(2);
    expect(button.isConnected).toBe(true); // the same button, not a rebuilt one
    touch('pointerdown', button); touch('pointerup', button);
    button.click();
    expect(input.value).toBe('Velvet Harbor');
    expect(shown()).toEqual([]);
  });

  it('fills the box as the finger lifts, even if the phone never sends the click', async () => {
    vi.useFakeTimers();
    const { input, box, type, shown } = await make();
    type('velv');
    const button = box.querySelector<HTMLButtonElement>('[data-suggestion="Velvet Harbor"]')!;
    touch('pointerdown', button); touch('pointerup', button);
    expect(input.value).toBe('Velvet Harbor');
    expect(button.isConnected).toBe(true); // still there, so a late click lands on it and not on the year behind it
    vi.advanceTimersByTime(500); vi.useRealTimers();
    expect(shown()).toEqual([]);
    expect(document.activeElement).not.toBe(input);
  });

  it('scrolling, on the list or off it, neither picks nor closes; touching another control closes', async () => {
    const { input, box, type, shown } = await make();
    type('velv');
    const button = box.querySelector('[data-suggestion="Velvet Harbor"]')!;
    touch('pointerdown', button); touch('pointerup', button, 60);
    touch('pointerdown', document.body); touch('pointerup', document.body, 60);
    expect(input.value).toBe('velv');
    expect(shown().length).toBe(2);
    const other = document.createElement('button');
    document.body.append(other);
    touch('pointerdown', other);
    expect(shown()).toEqual([]);
  });

  it('closes on a touch anywhere else, on Enter, on Escape and when time is up (read-only)', async () => {
    const { input, type, shown } = await make();
    const reopen = () => { input.dispatchEvent(new Event('focus')); expect(shown().length).toBe(2); };
    type('velv');
    touch('pointerdown', document.body); touch('pointerup', document.body);
    expect(shown()).toEqual([]);
    for (const key of ['Enter', 'Escape']) {
      reopen();
      input.dispatchEvent(new KeyboardEvent('keydown', { key }));
      expect(shown()).toEqual([]);
    }
    reopen();
    input.blur();
    input.readOnly = true;
    await new Promise((r) => setTimeout(r, 0));
    expect(shown()).toEqual([]);
    input.dispatchEvent(new Event('focus'));
    expect(shown()).toEqual([]);
  });

  it('on a phone the box lifts into the typing panel, and drops back after a pick or a tap elsewhere', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === '(pointer: coarse)' })) as typeof window.matchMedia;
    try {
      const { input, box, type, shown } = await make();
      const up = () => box.classList.contains('typing');
      expect(up()).toBe(true);
      type('velv');
      expect(shown().length).toBe(2);
      box.querySelector<HTMLButtonElement>('[data-suggestion="Velvet Harbor"]')!.click();
      expect(input.value).toBe('Velvet Harbor');
      expect(up()).toBe(false);
      input.focus();
      expect(up()).toBe(true);
      touch('pointerdown', document.body); touch('pointerup', document.body);
      expect(up()).toBe(false);
      expect(document.activeElement).not.toBe(input);
    } finally { window.matchMedia = real; }
  });

  it('still lets the player type any name (free typing, scoring unchanged)', async () => {
    const { input, type, shown } = await make();
    type('Someone Not Listed');
    expect(shown()).toEqual([]);
    expect(input.value).toBe('Someone Not Listed');
  });
});
