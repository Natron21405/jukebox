import { applyPlacement, drawStartingCards, type Card } from '../timeline';
import { isObj, type AnswerResult, type TurnRules } from './rules';

/**
 * Timeline in turns: everyone starts from the same pair of year cards and places the same songs in the same order,
 * each in their own timeline. A right placement adds the card and scores 1; a wrong one (or none) adds nothing. The
 * most cards gained after all the songs wins. No tie-break: players level on cards share the place.
 */

/** One answer: the gap the phone picked (slot n = before card n). */
export interface TlInput { slot: number | null }

/** One song's result. `before`/`after` are the years either side of the chosen gap (null at an end or with no pick). */
export interface TlResult {
  slot: number | null;
  correct: boolean;
  before: number | null;
  after: number | null;
  /** Cards in the timeline after this song. */
  cards: number;
}

/** Running data: the player's own timeline, sorted by year. */
export interface TlData { timeline: Card[] }

const isCard = (c: unknown): c is Card => isObj(c) && typeof c.year === 'number' && Number.isFinite(c.year);
const cardsIn = (v: unknown): Card[] => (Array.isArray(v) ? v.filter(isCard).map((c) => ({ ...c })) : []);

/** A player's timeline from their running data (anything malformed reads as no cards). */
export const timelineOf = (d: unknown): Card[] => (isObj(d) ? cardsIn(d.timeline) : []);

const noAnswer = (timeline: Card[]): AnswerResult => ({
  r: { slot: null, correct: false, before: null, after: null, cards: timeline.length } satisfies TlResult,
  points: 0,
  final: true,
});

export const timelineTurns: TurnRules = {
  game: 'timeline',
  limitMs: (s) => s.roundSeconds * 1000,
  initShared: (rng) => drawStartingCards(rng),
  initPlayer: (shared): TlData => ({ timeline: cardsIn(shared) }),
  answer({ input, song, data }) {
    const timeline = timelineOf(data);
    const slot = isObj(input) ? input.slot : null;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot > timeline.length) return noAnswer(timeline);
    const placed = applyPlacement(timeline, slot, { id: song.id, year: song.year });
    const r: TlResult = {
      slot, correct: placed.correct,
      before: slot > 0 ? timeline[slot - 1].year : null,
      after: slot < timeline.length ? timeline[slot].year : null,
      cards: placed.timeline.length,
    };
    return { r, points: placed.correct ? 1 : 0, final: true, data: { timeline: placed.timeline } satisfies TlData };
  },
  timeout: ({ data }) => noAnswer(timelineOf(data)),
  tiebreak: () => 0,
  publicInfo: (d) => ({ cards: timelineOf(d).length }),
};
