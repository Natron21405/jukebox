// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Suggester } from '../logic/suggest';
import { createGuessBox } from './guessBox';

// Made-up names only.
const NAMES = ['Paper Lantern', 'Paper Moon Parade', 'Paper', 'Quiet Harbor'];

function make() {
  const s = new Suggester(NAMES);
  const sent: string[] = [];
  const box = createGuessBox({
    label: 'Song title', placeholder: '…',
    suggest: (t) => s.suggest(t),
    onSubmit: (t) => sent.push(t),
  });
  document.body.replaceChildren(box.el);
  const type = (t: string) => { box.input.value = t; box.input.dispatchEvent(new Event('input')); };
  const submit = () => box.el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  return { box, sent, type, submit };
}

describe('guess box', () => {
  it('Submit sends exactly what was typed, never a suggestion in its place', () => {
    const { box, sent, type, submit } = make();
    type('quiet h ');
    expect(box.el.querySelectorAll('[data-suggestion]').length).toBeGreaterThan(0);
    submit();
    expect(sent).toEqual(['quiet h']);
  });

  it('a suggestion tap sends that name', () => {
    const { box, sent, type } = make();
    type('pap');
    (box.el.querySelector('[data-suggestion="Paper Moon Parade"]') as HTMLButtonElement).click();
    expect(sent).toEqual(['Paper Moon Parade']);
  });

  it('sends as the finger lifts, even with a small slide or no click from the phone, and never twice', () => {
    const { box, sent, type } = make();
    type('pap');
    const b = box.el.querySelector<HTMLButtonElement>('[data-suggestion="Paper Moon Parade"]')!;
    const touch = (name: string, el: Element, y: number) => el.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, clientX: 5, clientY: y }));
    touch('pointerdown', b, 0); touch('pointerup', b, 10);
    expect(sent).toEqual(['Paper Moon Parade']);
    touch('click', b, 10); // the phone's own click for the same tap
    expect(sent.length).toBe(1);
    touch('pointerdown', b, 0); touch('pointerup', b, 90); // slid well off it: not a tap
    expect(sent.length).toBe(1);
    const submit = box.el.querySelector('[data-action=submit-guess]')!;
    touch('pointerdown', submit, 0); touch('pointerup', submit, 0);
    expect(sent.length).toBe(2);
    touch('click', submit, 0);
    expect(sent.length).toBe(2);
  });

  it('repainting does not replace the suggestion buttons (a tap mid-repaint still lands)', () => {
    const { box, type } = make();
    type('pap');
    const before = box.el.querySelector('[data-suggestion]');
    for (let i = 0; i < 5; i++) { box.setDisabled(false); box.setStatus(''); }
    expect(box.el.querySelector('[data-suggestion]')).toBe(before);
  });

  it('while closed it keeps focus but refuses typing, and does not send', () => {
    const { box, sent, type, submit } = make();
    box.setDisabled(true, 'Get ready');
    expect(box.input.readOnly).toBe(false); // so the phone keyboard can come up early
    expect(box.input.dataset.closed).toBe('true');
    const e = new Event('beforeinput', { cancelable: true });
    box.input.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    type('quiet');
    submit();
    expect(sent).toEqual([]);
    box.setDisabled(false);
    expect(box.input.dataset.closed).toBe('');
    const e2 = new Event('beforeinput', { cancelable: true });
    box.input.dispatchEvent(e2);
    expect(e2.defaultPrevented).toBe(false);
  });

  it('during the wait after a miss: typing goes on, a tap only fills the box, nothing sends until it is over', () => {
    vi.useFakeTimers();
    const { box, sent, type, submit } = make();
    const button = box.el.querySelector<HTMLButtonElement>('[data-action=submit-guess]')!;
    let t = 0;
    box.lockout(3000, () => t, (s) => `wait ${s}`);
    expect(box.lockedOut()).toBe(true);
    const e = new Event('beforeinput', { cancelable: true });
    box.input.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    type('pap');
    box.el.querySelector<HTMLButtonElement>('[data-suggestion="Paper Moon Parade"]')!.click();
    expect(box.value()).toBe('Paper Moon Parade');
    expect(box.el.querySelector('[data-suggestion="Paper Moon Parade"]')!.classList.contains('ready')).toBe(true);
    submit();
    expect(sent).toEqual([]);
    expect(button.disabled).toBe(true);
    t = 3000; vi.advanceTimersByTime(200); vi.useRealTimers();
    expect(box.lockedOut()).toBe(false);
    expect(button.disabled).toBe(false);
    submit();
    expect(sent).toEqual(['Paper Moon Parade']);
    box.destroy();
  });

  it('autoSend sends what is in the box when time runs out, and nothing when empty or locked out', () => {
    const { box, sent, type } = make();
    expect(box.autoSend()).toBe(false);
    type('quiet');
    let t = 0;
    box.lockout(1000, () => t, () => 'wait');
    expect(box.autoSend()).toBe(false);
    t = 2000;
    vi.useFakeTimers(); vi.advanceTimersByTime(200); vi.useRealTimers();
    box.destroy();
    box.setDisabled(false);
    expect(box.autoSend()).toBe(true);
    expect(sent).toEqual(['quiet']);
  });
});
