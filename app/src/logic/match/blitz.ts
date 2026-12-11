import { CONFIG } from '../config';
import { blitzPoints, isGuessRight } from '../speed';
import { isObj, num, str, type AnswerResult, type TurnRules } from './rules';

/**
 * Blitz in turns: a ghost race. Each song plays for settings.blitzSeconds; the player types the title or the artist
 * (settings.nameTarget), CONFIG.blitz.maxTries tries. Each try is one answer call, checked here with isGuessRight (no
 * host to judge). A right try scores blitzPoints for its time and closes the song; a wrong one closes it only once the
 * tries are used up. `{ giveUp: true }` (time is up on the phone) and the server's timeout close it with 0.
 * The wait after a miss (CONFIG.blitz.lockoutMs) is the phone's job.
 *
 * Tie-break as in the party game: lower total time over right answers. A player with no right answers has 0 points,
 * so they can only be level with others who have none either: they share the place (their total time is 0 too).
 */

/** One try: what was typed, whether it named the song, and when (ms from the song's start). */
export interface BzTry { text: string; right: boolean; ms: number }

/** One song's result: the tries in order, and the answer time if one was right. */
export interface BzResult { tries: BzTry[]; rightMs: number | null }

/** Running data: total time of right answers (the tie-break) and songs named. */
export interface BzData { timeMs: number; named: number }

const dataOf = (d: unknown): BzData => (isObj(d) ? { timeMs: num(d.timeMs), named: num(d.named) } : { timeMs: 0, named: 0 });

/** A stored result read back safely (null or junk: no tries yet). */
export function bzResultOf(r: unknown): BzResult {
  const x = isObj(r) ? r : {};
  const tries = Array.isArray(x.tries)
    ? x.tries.filter(isObj).map((t) => ({ text: str(t.text, CONFIG.guessing.maxGuessLength), right: t.right === true, ms: num(t.ms) }))
    : [];
  return { tries, rightMs: typeof x.rightMs === 'number' && Number.isFinite(x.rightMs) ? x.rightMs : null };
}

const closed = (r: BzResult): AnswerResult => ({ r, points: 0, final: true });

export const blitzTurns: TurnRules = {
  game: 'blitz',
  limitMs: (s) => s.blitzSeconds * 1000,
  initShared: () => null,
  initPlayer: (): BzData => ({ timeMs: 0, named: 0 }),
  answer({ input, prev, song, settings, data, elapsedMs }) {
    const before = bzResultOf(prev);
    const i = isObj(input) ? input : {};
    if (i.giveUp === true || before.tries.length >= CONFIG.blitz.maxTries) return closed(before);
    const text = str(i.text, CONFIG.guessing.maxGuessLength).trim();
    if (!text) return { r: before, points: 0, final: false }; // junk or empty: no try
    const ms = Math.max(0, Math.round(num(elapsedMs)));
    const right = isGuessRight(text, song, settings.nameTarget);
    const r: BzResult = { tries: [...before.tries, { text, right, ms }], rightMs: right ? ms : null };
    if (right) {
      const d = dataOf(data);
      return { r, points: blitzPoints(ms, settings.blitzSeconds), final: true, data: { timeMs: d.timeMs + ms, named: d.named + 1 } };
    }
    return { r, points: 0, final: r.tries.length >= CONFIG.blitz.maxTries };
  },
  timeout: ({ prev }) => closed(bzResultOf(prev)),
  tiebreak: (d) => dataOf(d).timeMs,
  publicInfo: (d) => dataOf(d),
};
