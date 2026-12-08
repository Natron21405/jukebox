import type { GameMode } from '../logic';
import type { HostSession, PlayerRow } from '../net';
import { h } from './dom';
import { bindSpace, hostStage, icon } from './kit';
import { MODE_NAME, roomTag, stageTop } from './hostScreens';
import { GUIDE_NAME, guideContext, guideSteps, stepBlock, stepMs, tutorialStep } from './tutorial';

/**
 * The shared How to play at the start of a game, host side. The host's screen shows one step at a time, big, and
 * writes the step to the room (`settings.tutorial`) so every phone shows the same one. Steps move on by themselves
 * (CONFIG.tutorial); Next goes faster, Skip tutorial ends it. The last step waits for "Play first song".
 */
export interface HostTutorial {
  /** The tutorial screen, or null when the tutorial is not running. */
  view(o: { settings: Record<string, unknown>; players: readonly PlayerRow[]; code: string; busy: boolean; onPlay: () => void }): HTMLElement | null;
  /** Called on the host's 1 s tick: move on when the step's time is up, and paint the time bar. */
  tick(settings: Record<string, unknown> | null | undefined): void;
}

export function createHostTutorial(mode: GameMode, session: HostSession, now: () => number): HostTutorial {
  let shown: { step: number; at: number } | null = null;
  let writing = false;
  let bar: HTMLElement | null = null;

  const setStep = async (step: number | null) => {
    if (writing) return;
    writing = true;
    try { await session.updateRoom({ settings: { tutorial: step === null ? null : { step } } }); } catch { /* the next tick tries again */ }
    finally { writing = false; }
  };

  return {
    view(o) {
      const step = tutorialStep(o.settings);
      if (step === null) { shown = null; bar = null; return null; }
      if (!shown || shown.step !== step) shown = { step, at: now() };
      const steps = guideSteps(mode, guideContext(o.settings));
      const i = Math.min(step, steps.length - 1);
      const last = i === steps.length - 1;
      const finish = async () => { await setStep(null); o.onPlay(); };
      const next = h('button', {
        class: 'hbtn primary', 'data-action': last ? 'tutorial-play' : 'tutorial-next', 'aria-keyshortcuts': 'Space',
        disabled: o.busy ? true : null, onclick: () => void (last ? finish() : setStep(i + 1)),
      }, last ? icon('play', 26) : null, last ? 'Play first song' : 'Next', last ? null : icon('arrowRight', 26));
      bindSpace(() => next);
      bar = last ? null : h('span', {});
      const here = o.players.filter((p) => p.connected).length;
      return hostStage({ class: 'tutorial', 'data-stage': 'between', 'data-tutorial': mode, 'data-tutorial-step': String(i + 1) },
        stageTop('HOW TO PLAY', MODE_NAME[mode], roomTag(o.code)),
        h('div', { class: 'tut-host-dots', 'aria-label': `Step ${i + 1} of ${steps.length}` },
          ...steps.map((_, k) => h('span', { class: k === i ? 'on' : k < i ? 'done' : '' }))),
        h('div', { class: 'tut-host-step' }, stepBlock(steps[i], i + 1, 'stage')),
        h('div', { class: 'stage-foot' },
          h('div', { class: 'tut-host-left' },
            h('button', { class: 'hbtn quiet', 'data-action': 'tutorial-skip', disabled: o.busy ? true : null, onclick: () => void finish() }, icon('skip', 24), 'Skip tutorial'),
            h('span', { class: 'tut-host-note' }, `Everyone sees this on their phone · ${here} of ${o.players.length} here`)),
          h('div', { class: 'right' },
            bar && h('span', { class: 'tut-host-bar', 'data-tutorial-bar': '', 'aria-hidden': 'true' }, bar),
            h('span', { class: 'kbd', 'aria-hidden': 'true' }, 'Space'), next)));
    },
    tick(settings) {
      const step = tutorialStep(settings);
      if (step === null || !shown || shown.step !== step) return;
      const steps = guideSteps(mode, guideContext(settings ?? {}));
      if (step >= steps.length - 1) return; // the last step waits for the host
      const total = stepMs(steps[step]);
      const left = Math.max(0, total - (now() - shown.at));
      if (bar?.isConnected) bar.style.width = `${(left / total) * 100}%`;
      if (left === 0) void setStep(step + 1);
    },
  };
}

export { GUIDE_NAME };
