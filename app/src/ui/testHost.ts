// Test helper (not a test file): drive the host's setup pages (Choose a game, Setup, More options), then press Host game.
import type { AudioOutput, GameMode, NameTarget } from '../logic';

export interface SetupChoice {
  mode?: GameMode;
  roundSeconds?: number;
  rounds?: number;
  targetCards?: number;
  blitzSongs?: number;
  snippetSongs?: number;
  blitzSeconds?: number;
  nameTarget?: NameTarget;
  audio?: AudioOutput;
  autoAdvance?: number;
  lateJoin?: boolean;
}

const LABEL = {
  roundSeconds: 'Time to answer', blitzSeconds: 'Time per song', rounds: 'Rounds', targetCards: 'Cards to win', blitzSongs: 'Songs', snippetSongs: 'Songs',
  autoAdvance: 'Auto-advance',
} as const;

/** Choose a game (on Choose a game, or through Change game on the Setup page), so the Setup page shows `mode`. */
export function chooseGame(root: HTMLElement, mode?: GameMode): void {
  const click = (sel: string) => {
    const el = root.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`setup pages: nothing matches ${sel}`);
    el.click();
  };
  const view = () => root.querySelector('[data-stage=setup]')?.getAttribute('data-view');
  const game = () => root.querySelector('[data-stage=setup]')?.getAttribute('data-game');
  if (view() === 'more') click('[data-action=more-done]');
  if (view() === 'main' && mode && game() !== mode) click('[data-action=change-game]');
  if (view() === 'pick') {
    if (mode) click(`[data-mode=${mode}]`);
    else if (!root.querySelector('.game-card.on')) click('[data-mode=closest_year]'); // nothing is preselected
    click('[data-action=use-game]');
  }
}

/** Choose on the setup pages (they redraw at once, so no waiting is needed). */
export function chooseSetup(root: HTMLElement, o: SetupChoice = {}): void {
  chooseGame(root, o.mode);
  // Timers, auto-advance and late joiners live in the More options view: open it when a setting is not on screen.
  const q = (sel: string) => {
    if (!root.querySelector(sel) && root.querySelector('[data-action=more-options]')) root.querySelector<HTMLElement>('[data-action=more-options]')!.click();
    const el = root.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`setup screen: nothing matches ${sel}`);
    return el;
  };
  if (o.audio) q(`[data-audio=${o.audio}]`).click();
  if (o.nameTarget) q(`[data-name-target=${o.nameTarget}]`).click();
  for (const key of ['rounds', 'targetCards', 'blitzSongs', 'snippetSongs', 'roundSeconds', 'blitzSeconds', 'autoAdvance'] as const) {
    const want = o[key];
    if (want === undefined) continue;
    for (let i = 0; i < 200; i++) {
      const now = Number(q(`[data-setting=${key}] .stepper-value`).textContent!.replace(/\D/g, '') || 0); // "Off" = 0
      if (now === want) break;
      q(`[data-setting=${key}] [aria-label="${now > want ? 'Less' : 'More'}: ${LABEL[key]}"]`).click();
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
