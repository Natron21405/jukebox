// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createAutoNext } from './autoNext';

describe('auto-advance countdown', () => {
  it('counts down per screen, survives redraws, fires once, and a new screen gets its own countdown', () => {
    let t = 0;
    const auto = createAutoNext(() => t);
    expect(auto.view('reveal:1', 0, 'Next song')).toBeNull(); // off
    const show = (key: string) => { document.body.replaceChildren(auto.view(key, 10, 'Next song')!); };
    show('reveal:1');
    expect(document.body.textContent).toContain('Next song in 10 s');
    t = 4000; show('reveal:1'); // a redraw keeps the deadline
    expect(auto.due()).toBeNull();
    expect(document.body.textContent).toContain('in 6 s');
    t = 10_000;
    expect(auto.due()).toBe('reveal:1');
    // Pressing Next draws the tie screen (its own countdown) before done() is called for the old one.
    show('sudden:1');
    auto.done('reveal:1');
    expect(auto.due()).toBeNull();
    t = 20_000;
    expect(auto.due()).toBe('sudden:1'); // the regression: this one used to be marked done and never fired
    auto.done('sudden:1');
    expect(auto.due()).toBeNull();
  });

  it('Hold stops it for this screen only', () => {
    let t = 0;
    const auto = createAutoNext(() => t);
    document.body.replaceChildren(auto.view('reveal:2', 5, 'Next song')!);
    (document.querySelector('[data-action=hold]') as HTMLElement).click();
    expect(document.querySelector('[data-auto-next]')!.getAttribute('data-auto-next')).toBe('held');
    t = 60_000;
    expect(auto.due()).toBeNull();
    document.body.replaceChildren(auto.view('reveal:3', 5, 'Next song')!);
    t = 66_000;
    expect(auto.due()).toBe('reveal:3');
  });
});
