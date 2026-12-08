import type { GameMode } from '../logic';
import type { HostSession } from '../net';
import { h } from './dom';
import { bindSpace, hostStage, icon } from './kit';
import { MODE_NAME, roomTag, stageTop } from './hostScreens';
import { GUIDE_NAME, guideContext, guideSteps, stepBlock, tutorialStep } from './tutorial';

/**
 * The shared How to play at the start of a game, host side. The host's screen shows one step at a time, big, and
 * writes the step to the room (`settings.tutorial`) so every phone shows the same one. The host moves it with Back and
 * Next (no timer, Nathan's call); Skip tutorial ends it. The last step's button is "Play first song".
 */
export interface HostTutorial {
  /** The tutorial screen, or null when the tutorial is not running. */
  view(o: { settings: Record<string, unknown>; code: string; busy: boolean; onPlay: () => void }): HTMLElement | null;
}

export function createHostTutorial(mode: GameMode, session: HostSession): HostTutorial {
  let writing = false;
  const setStep = async (step: number | null) => {
    if (writing) return;
    writing = true;
    try { await session.updateRoom({ settings: { tutorial: step === null ? null : { step } } }); } catch { /* the host can press again */ }
    finally { writing = false; }
  };

  return {
    view(o) {
      const step = tutorialStep(o.settings);
      if (step === null) return null;
      const steps = guideSteps(mode, guideContext(o.settings));
      const i = Math.min(step, steps.length - 1);
      const last = i === steps.length - 1;
      const off = o.busy ? true : null;
      const finish = async () => { await setStep(null); o.onPlay(); };
      const next = h('button', {
        class: 'hbtn primary', 'data-action': last ? 'tutorial-play' : 'tutorial-next', 'aria-keyshortcuts': 'Space',
        disabled: off, onclick: () => void (last ? finish() : setStep(i + 1)),
      }, last ? icon('play', 26) : null, last ? 'Play first song' : 'Next', last ? null : icon('arrowRight', 26));
      bindSpace(() => next);
      const back = i > 0 && h('button', { class: 'hbtn quiet', 'data-action': 'tutorial-back', disabled: off, onclick: () => void setStep(i - 1) }, icon('arrowLeft', 26), 'Back');
      return hostStage({ class: 'tutorial', 'data-stage': 'between', 'data-tutorial': mode, 'data-tutorial-step': String(i + 1) },
        stageTop('HOW TO PLAY', MODE_NAME[mode], roomTag(o.code)),
        h('div', { class: 'tut-host-dots', 'aria-label': `Step ${i + 1} of ${steps.length}` },
          ...steps.map((_, k) => h('span', { class: k === i ? 'on' : k < i ? 'done' : '' }))),
        h('div', { class: 'tut-host-step' }, stepBlock(steps[i], i + 1, 'stage')),
        h('div', { class: 'stage-foot' },
          h('button', { class: 'hbtn quiet', 'data-action': 'tutorial-skip', disabled: off, onclick: () => void finish() }, icon('skip', 24), 'Skip tutorial'),
          h('div', { class: 'right' }, back, h('span', { class: 'kbd', 'aria-hidden': 'true' }, 'Space'), next)));
    },
  };
}

export { GUIDE_NAME };
