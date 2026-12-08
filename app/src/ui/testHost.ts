// Test helper (not a test file): drive the host's setup screen, then press Host game.
import type { AudioOutput, GameMode } from '../logic';

export interface SetupChoice {
  mode?: GameMode;
  roundSeconds?: number;
  rounds?: number;
  targetCards?: number;
  audio?: AudioOutput;
  autoAdvance?: number;
  lateJoin?: boolean;
}

const LABEL = { roundSeconds: 'Timer', rounds: 'Rounds', targetCards: 'Cards to win', autoAdvance: 'Auto-advance' } as const;

/** Choose on the setup screen (it redraws at once, so no waiting is needed). */
export function chooseSetup(root: HTMLElement, o: SetupChoice = {}): void {
  // Timer, auto-advance and late joiners live in the More options view: open it when a setting is not on screen.
  const q = (sel: string) => {
    if (!root.querySelector(sel) && root.querySelector('[data-action=more-options]')) root.querySelector<HTMLElement>('[data-action=more-options]')!.click();
    const el = root.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`setup screen: nothing matches ${sel}`);
    return el;
  };
  if (o.mode) q(`[data-mode=${o.mode}]`).click();
  if (o.audio) q(`[data-audio=${o.audio}]`).click();
  for (const key of ['rounds', 'targetCards', 'roundSeconds', 'autoAdvance'] as const) {
    const want = o[key];
    if (want === undefined) continue;
    for (let i = 0; i < 200; i++) {
      const now = Number(q(`[data-setting=${key}] .stepper-value`).textContent!.replace(/\D/g, '') || 0); // "Off" = 0
      if (now === want) break;
      q(`[aria-label="${now > want ? 'Less' : 'More'}: ${LABEL[key]}"]`).click();
      if (i === 199) throw new Error(`setup screen: could not set ${key} to ${want}`);
    }
  }
  if (o.lateJoin !== undefined) q(`[data-late-join=${o.lateJoin ? 'on' : 'off'}]`).click();
}

/** Choose, then press Host game. The caller waits for the room code as before. */
export function hostFromSetup(root: HTMLElement, o: SetupChoice = {}): void {
  chooseSetup(root, o);
  const btn = root.querySelector<HTMLElement>('[data-action=create]');
  if (!btn) throw new Error('setup screen: no Host game button');
  btn.click();
}
