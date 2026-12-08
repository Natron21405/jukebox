import type { GameMode } from '../logic';
import { h } from './dom';
import { GUIDE_NAME, guideSteps, stepBlock, timelinePractice, type GuideContext } from './tutorial';

/**
 * The phone's How to play walkthrough: one step per page, Back / Next, Skip at the top. It covers the screen it opens
 * over (the lobby, or the Get ready screen for a late joiner) and closes itself when a song starts (phone.ts).
 */
export interface PhoneGuide { close(): void; readonly mode: GameMode }

export function openPhoneGuide(host: HTMLElement, mode: GameMode, ctx: GuideContext, onClose: (finished: boolean) => void): PhoneGuide {
  const steps = guideSteps(mode, ctx);
  let page = 0;
  let closed = false;
  const el = h('div', { class: 'ph-guide-cover', role: 'dialog', 'aria-modal': 'true', 'aria-label': `How to play ${GUIDE_NAME[mode]}`, 'data-guide': mode });
  host.append(el);

  const close = (finished: boolean) => {
    if (closed) return;
    closed = true;
    el.remove();
    onClose(finished);
  };

  function draw() {
    const step = steps[page];
    const last = page === steps.length - 1;
    const dots = h('div', { class: 'tut-dots', 'aria-label': `Step ${page + 1} of ${steps.length}` },
      ...steps.map((_, i) => h('span', { class: i === page ? 'on' : i < page ? 'done' : '' })));
    const next = h('button', { class: 'pbtn primary', type: 'button', 'data-action': last ? 'guide-done' : 'guide-next' }, last ? 'Got it' : 'Next');
    next.addEventListener('click', () => { if (last) close(true); else { page++; draw(); } });
    const back = page > 0 && h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'guide-back', onclick: () => { page--; draw(); } }, 'Back');
    el.replaceChildren(h('main', { class: 'screen phone ph guide', 'data-stage': 'guide', 'data-guide-step': String(page + 1) },
      h('header', { class: 'ph-head' },
        h('div', { class: 'ph-top' },
          h('div', { class: 'ph-label' }, `HOW TO PLAY · ${GUIDE_NAME[mode].toUpperCase()}`),
          h('button', { class: 'pbtn quiet small', type: 'button', 'data-action': 'guide-skip', onclick: () => close(false) }, 'Skip')),
        dots),
      h('div', { class: 'ph-body' }, h('div', { class: 'ph-center' },
        stepBlock(step.practice ? { ...step, art: undefined } : step, null, 'phone', step.practice ? timelinePractice() : undefined))),
      h('footer', { class: 'ph-foot' }, next, back)));
    el.querySelector<HTMLElement>('.ph-body')?.scrollTo(0, 0);
  }
  draw();
  return { close: () => close(false), mode };
}

/**
 * The shared tutorial on a phone: the same step the host's screen shows, with no buttons (the host moves everyone on).
 * Timeline's practice step stays interactive. `show(step)` redraws only when the step changes, so a practice tap
 * survives room updates.
 */
export interface SyncedGuide { show(step: number): void; close(): void; readonly mode: GameMode }

export function openSyncedGuide(host: HTMLElement, mode: GameMode, ctx: GuideContext): SyncedGuide {
  const steps = guideSteps(mode, ctx);
  let current = -1;
  const el = h('div', { class: 'ph-guide-cover', role: 'dialog', 'aria-label': `How to play ${GUIDE_NAME[mode]}`, 'data-guide': mode, 'data-synced': '' });
  host.append(el);
  return {
    mode,
    show(step: number) {
      const i = Math.min(Math.max(0, step), steps.length - 1);
      if (i === current) return;
      current = i;
      const s = steps[i];
      el.replaceChildren(h('main', { class: 'screen phone ph guide', 'data-stage': 'guide', 'data-guide-step': String(i + 1) },
        h('header', { class: 'ph-head' },
          h('div', { class: 'ph-top' }, h('div', { class: 'ph-label' }, `HOW TO PLAY · ${GUIDE_NAME[mode].toUpperCase()}`), h('div', { class: 'ph-label' }, `${i + 1} / ${steps.length}`)),
          h('div', { class: 'tut-dots' }, ...steps.map((_, k) => h('span', { class: k === i ? 'on' : k < i ? 'done' : '' })))),
        h('div', { class: 'ph-body' }, h('div', { class: 'ph-center' },
          stepBlock(s.practice ? { ...s, art: undefined } : s, null, 'phone', s.practice ? timelinePractice() : undefined))),
        h('footer', { class: 'ph-foot' }, h('p', { class: 'ph-note' }, 'Everyone is on this step together. The host’s screen moves it on.'))));
    },
    close() { el.remove(); },
  };
}
