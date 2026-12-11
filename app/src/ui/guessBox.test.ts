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
    suggest: (t) => s.suggest(t), exact: (t) => s.exact(t),
    onSubmit: (t) => sent.push(t),
  });
  document.body.replaceChildren(box.el);
  const type = (t: string) => { box.input.value = t; box.input.dispatchEvent(new Event('input')); };
  const submit = () => box.el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  return { box, sent, type, submit };
}

describe('guess box', () => {
  it('Submit sends the marked first suggestion for a partial name, so it matches tapping it', () => {
    const { box, sent, type, submit } = make();
    type('quiet h');
    const marked = box.el.querySelector('[data-chosen]');
    expect(marked?.textContent).toBe('Quiet Harbor');
    expect(box.pick()).toBe('Quiet Harbor');
    submit();
    expect(sent).toEqual(['Quiet Harbor']);
    expect(box.input.value).toBe('Quiet Harbor');
  });

  it('a full name typed is sent as that name, even when it is not the first suggestion', () => {
    const { sent, type, submit } = make();
    type('paper');
    submit();
    expect(sent).toEqual(['Paper']);
  });

  it('with no suggestion the typed text goes as it is', () => {
    const { sent, type, submit } = make();
    type('Zzz nothing');
    submit();
    expect(sent).toEqual(['Zzz nothing']);
  });

  it('a suggestion tap sends that name', () => {
    const { box, sent, type } = make();
    type('pap');
    (box.el.querySelector('[data-suggestion="Paper Moon Parade"]') as HTMLButtonElement).click();
    expect(sent).toEqual(['Paper Moon Parade']);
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
    expect(sent).toEqual(['Quiet Harbor']);
  });
});

describe('Suggester.exact', () => {
  it('finds a full name ignoring case, punctuation and a leading The', () => {
    const s = new Suggester(['The Paper Lantern', 'Quiet Harbor']);
    expect(s.exact('paper lantern')).toBe('The Paper Lantern');
    expect(s.exact('quiet-harbor!')).toBe('Quiet Harbor');
    expect(s.exact('quiet')).toBeNull();
  });
});
