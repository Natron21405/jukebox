import type { GameMode } from '../../logic';
import { closestYearScreens } from './closestYear';
import { snippetScreens } from './snippet';
import type { TurnGameScreens } from './kit';

/**
 * The phone half of turn-based play per game (logic/match/games.ts holds the rules half). The start page offers a game
 * only when it has both.
 */
export const TURN_SCREENS: Partial<Record<GameMode, TurnGameScreens>> = {
  closest_year: closestYearScreens,
  snippet: snippetScreens,
};
