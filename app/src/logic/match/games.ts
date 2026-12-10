import type { GameMode } from '../lobby';
import { blitzTurns } from './blitz';
import { closestYearTurns } from './closestYear';
import { snippetTurns } from './snippet';
import type { TurnRules } from './rules';
import { timelineTurns } from './timeline';

/**
 * Which games can be played in turns, and their rules. A game missing here is not offered on the start page.
 * (ui/turns/screens.ts holds the matching phone screens.)
 */
export const TURN_RULES: Partial<Record<GameMode, TurnRules>> = {
  closest_year: closestYearTurns,
  timeline: timelineTurns,
  blitz: blitzTurns,
  snippet: snippetTurns,
};

export function turnRules(game: GameMode): TurnRules {
  const r = TURN_RULES[game];
  if (!r) throw new Error(`no turn rules for ${game}`);
  return r;
}

export const hasTurnRules = (game: unknown): game is GameMode => typeof game === 'string' && game in TURN_RULES;
