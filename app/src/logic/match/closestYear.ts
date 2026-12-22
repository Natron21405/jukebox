import { CONFIG } from '../config';
import { artistResult, isUsableYear } from '../closestYearRound';
import { CY_SCALE, scoreClosestYearRound, type ClosestYearScale } from '../scoring';
import { isObj, num, str, type TurnRules } from './rules';
import type { MatchSettings } from './types';

/**
 * Closest Year in turns: the party game's scoring unchanged (up to 1,000 a song; see scaleOf for older matches), no sudden
 * death. A tie goes to fewer total years off (a song with no year counts as CONFIG.turns.noAnswerYearsOff), then is shared.
 */

/** One answer: what the phone sends. */
export interface CyInput { year: number | null; artist: string }

/** One song's result, stored and shown to everyone who has played the song. */
export interface CyResult {
  year: number | null;
  distance: number | null;
  yearPoints: number;
  artist: string;
  artistHit: boolean;
  artistPoints: number;
  /** Why a typed artist did not count ("Only a featured artist"), or null. */
  note: string | null;
}

/** Running data: total years off (the tie-break). */
export interface CyData { off: number }

/** The points scale a match plays on: today's, or the old one for a match started before it. */
export const scaleOf = (s: Pick<MatchSettings, 'cyScale'>): ClosestYearScale => (s.cyScale === 2 ? CY_SCALE : CONFIG.closestYear.legacy);

const offOf = (d: unknown) => (isObj(d) ? num(d.off) : 0);

export const closestYearTurns: TurnRules = {
  game: 'closest_year',
  limitMs: (s) => s.roundSeconds * 1000,
  initShared: () => null,
  initPlayer: (): CyData => ({ off: 0 }),
  answer({ input, song, settings, data }) {
    const i = isObj(input) ? input : {};
    const year = isUsableYear(i.year) ? i.year : null;
    const typed = str(i.artist).trim();
    const art = artistResult(typed, song, null);
    const s = scoreClosestYearRound(year, song.year, art.hit, scaleOf(settings));
    const r: CyResult = {
      year, distance: s.distance, yearPoints: s.yearPoints, artist: typed, artistHit: art.hit, artistPoints: s.artistPoints,
      note: art.hit ? null : art.note,
    };
    return { r, points: s.total, final: true, data: { off: offOf(data) + (s.distance ?? CONFIG.turns.noAnswerYearsOff) } };
  },
  timeout({ data }) {
    const r: CyResult = { year: null, distance: null, yearPoints: 0, artist: '', artistHit: false, artistPoints: 0, note: null };
    return { r, points: 0, final: true, data: { off: offOf(data) + CONFIG.turns.noAnswerYearsOff } };
  },
  tiebreak: offOf,
  publicInfo: (d) => ({ off: offOf(d) }),
};
