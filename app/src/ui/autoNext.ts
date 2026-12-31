import { h } from './dom';
import { icon } from './kit';

/**
 * Auto-advance on the host (setup screen "Auto-advance"). After each answer, and on the sudden-death tie screen, a
 * countdown in the bottom bar ("Next song in 8 s") presses the screen's main button when it runs out, so a game can run
 * without anyone at the host screen. Hold stops it for this screen; the main button and Space still work as before.
 * One countdown per screen (its key), so redraws do not restart it.
 */
export interface AutoNext {
  /** While drawing a screen that may move on by itself: its countdown, or null when auto-advance is off. */
  view(key: string, seconds: number, what: string): HTMLElement | null;
  /**
   * On every host tick: repaint, and the screen's key when its time is up (null otherwise). Press the button, then
   * call done(key): pressing it can draw the next screen, which starts its own countdown, so done() names the old one.
   */
  due(): string | null;
  done(key: string): void;
  /** Stop the countdown of the screen on show, as its Hold button does. */
  hold(): void;
}

export function createAutoNext(now: () => number): AutoNext {
  let key = '';
  let deadline = 0;
  let held = false;
  let fired = false;
  let label = '';
  let el: HTMLElement | null = null;

  const left = () => Math.max(0, Math.ceil((deadline - now()) / 1000));
  function paint() {
    if (!el) return;
    el.setAttribute('data-auto-next', held ? 'held' : String(left()));
    const text = el.querySelector('.auto-text')!;
    text.textContent = held ? 'Auto-advance on hold' : `${label} in ${left()} s`;
    (el.querySelector('[data-action=hold]') as HTMLElement).hidden = held;
  }

  const hold = () => { held = true; paint(); };

  return {
    hold,
    view(k, seconds, what) {
      if (seconds <= 0) { key = ''; el = null; return null; }
      if (k !== key) { key = k; deadline = now() + seconds * 1000; held = false; fired = false; }
      label = what;
      el = h('div', { class: 'auto-next', role: 'timer' },
        icon('clock', 24),
        h('span', { class: 'auto-text' }),
        h('button', {
          class: 'hbtn quiet', type: 'button', 'data-action': 'hold',
          onclick: hold,
        }, 'Hold'));
      paint();
      return el;
    },
    due() {
      if (!el || !el.isConnected || held || fired) return null;
      paint();
      return now() >= deadline ? key : null;
    },
    done(k) { if (k === key) fired = true; },
  };
}

/** Press the main button of the screen on show, if it is there and not busy. True if it was pressed. */
export function pressNext(root: HTMLElement): boolean {
  const b = root.querySelector<HTMLButtonElement>('[data-stage=reveal] [data-action=next], [data-sudden] [data-action=next]');
  if (!b || b.disabled) return false;
  b.click();
  return true;
}
