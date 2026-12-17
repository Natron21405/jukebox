import { CONFIG } from '../config';
import { isGuessRight, snippetPoints, snippetWindowsTotalSeconds } from '../speed';
import { int, isObj, num, str, type AnswerResult, type TurnRules } from './rules';

/**
 * Snippet in turns: the party game played alone. Clips of CONFIG.snippet.clipSeconds (1, 3, 5, 10 s), each followed by
 * an answer window; one guess or pass per clip. Each guess is one answer call: `{ stage, text }` or `{ stage, pass: true }`
 * (`{ giveUp: true }` when the phone ran out of time). Right scores snippetPoints(stage) and ends the song; wrong or pass
 * goes on to the next clip, or ends the song with 0 after the last one. No sudden death.
 *
 * Tie-break as in Duel Blitz: the lower total answer time over the right answers (ms from the start of the song, as
 * the phone measured it, never more than the server's). Players level on points and time share the place.
 * `stages` (the sum of the clips songs were named on, a miss counting one past the last) is still kept for the screens.
 */

/** One clip's go: a typed guess (with the checker's verdict) or a pass (text ''). */
export interface SnipTry { stage: number; text: string; pass: boolean; right: boolean; /** A pass because the clip's time ran out (not a tap on Pass). */ late?: boolean }

/** One song's result, stored and shown to everyone who has played it. */
export interface SnipResult {
  tries: SnipTry[];
  /** The clip it was named on, or null (missed, or not yet). */
  got: number | null;
}

/** Running data: total answer time of right answers (the tie-break) and the clip sum. */
export interface SnipData { stages: number; timeMs: number }

export const snipLastStage = () => CONFIG.snippet.clipSeconds.length - 1;
/** What a missed song adds to the tie-break. */
export const snipMissCost = () => CONFIG.snippet.clipSeconds.length;

/** The whole song at most: the countdown, then every clip, its answer window and the pause before the next clip. */
export function snippetTurnLimitMs(): number {
  const c = CONFIG.snippet;
  const clips = c.clipSeconds.reduce((a, b) => a + b, 0) * 1000;
  const n = c.clipSeconds.length;
  return c.countdownMs + clips + snippetWindowsTotalSeconds() * 1000 + (n - 1) * c.nextClipMs;
}

/** A stored result read back safely (null or junk: no tries). */
export function snipResultOf(raw: unknown): SnipResult {
  if (!isObj(raw) || !Array.isArray(raw.tries)) return { tries: [], got: null };
  const tries: SnipTry[] = raw.tries.filter(isObj).map((t) => ({
    stage: int(t.stage) ?? -1, text: str(t.text), pass: t.pass === true, right: t.right === true, ...(t.late === true ? { late: true } : {}),
  })).filter((t) => t.stage >= 0);
  const got = int(raw.got);
  return { tries, got: got !== null && got >= 0 ? got : null };
}

/** The highest clip used so far (-1 before any). */
export const snipUsed = (r: SnipResult) => r.tries.reduce((hi, t) => Math.max(hi, t.stage), -1);

const stagesOf = (d: unknown) => (isObj(d) ? num(d.stages) : 0);
/** Total answer time; 0 in matches started before it was recorded. */
const timeOf = (d: unknown) => (isObj(d) ? num(d.timeMs) : 0);

function closeMissed(prev: SnipResult, data: unknown): AnswerResult {
  return { r: { tries: prev.tries, got: null }, points: 0, final: true, data: { stages: stagesOf(data) + snipMissCost(), timeMs: timeOf(data) } satisfies SnipData };
}

export const snippetTurns: TurnRules = {
  game: 'snippet',
  limitMs: () => snippetTurnLimitMs(),
  initShared: () => null,
  initPlayer: (): SnipData => ({ stages: 0, timeMs: 0 }),
  answer({ input, prev, song, settings, data, elapsedMs }) {
    const before = snipResultOf(prev);
    const keep: AnswerResult = { r: before, points: 0, final: false };
    if (!isObj(input)) return keep;
    if (input.giveUp === true) return closeMissed(before, data);
    const stage = int(input.stage);
    const last = snipLastStage();
    // One go per clip, always forwards.
    if (stage === null || stage < 0 || stage > last || stage <= snipUsed(before)) return keep;
    const pass = input.pass === true;
    const text = pass ? '' : str(input.text).trim();
    if (!pass && !text) return keep;
    const right = !pass && isGuessRight(text, song, settings.nameTarget);
    const tries: SnipTry[] = [...before.tries, { stage, text, pass, right, ...(pass && input.timedOut === true ? { late: true } : {}) }];
    if (right) {
      const ms = Math.max(0, Math.round(num(elapsedMs)));
      return {
        r: { tries, got: stage }, points: snippetPoints(stage), final: true,
        data: { stages: stagesOf(data) + stage, timeMs: timeOf(data) + ms } satisfies SnipData,
      };
    }
    if (stage >= last) return closeMissed({ tries, got: null }, data);
    return { r: { tries, got: null }, points: 0, final: false };
  },
  timeout({ prev, data }) {
    return closeMissed(snipResultOf(prev), data);
  },
  tiebreak: timeOf,
  publicInfo: (d) => ({ stages: stagesOf(d), timeMs: timeOf(d) }),
};
