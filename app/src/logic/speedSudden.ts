import { CONFIG } from './config';
import type { Outcome } from './endgame';
import type { BlitzRevealRow } from './blitz';

/**
 * Sudden death in the speed games (Blitz and Snippet), pure. A full tie for 1st after the last song plays one song on
 * the Blitz rules (Blitz live timing, points by time, CONFIG.blitz.maxTries tries, a wait after a wrong one) among the
 * tied players only, for CONFIG.speedSuddenDeath.seconds. The order they name it in settles their places; its points
 * are never added to the totals. Nobody gets it, or the fastest time is shared exactly: another sudden-death song.
 */

/** Seconds a sudden-death song runs for: the whole preview, then time to answer. */
export const speedSuddenSeconds = () => CONFIG.speedSuddenDeath.seconds;

/** A sudden-death row: the Blitz row, plus `distance` = the answer time (null: did not get it), the shared tiebreak key. */
export type SpeedSuddenRow = BlitzRevealRow & { distance: number | null };

export const withDistance = (rows: readonly BlitzRevealRow[]): SpeedSuddenRow[] => rows.map((r) => ({ ...r, distance: r.rightMs }));

/**
 * Who wins the sudden-death song: the fastest right answer among the contenders. Nobody got it, or the fastest time is
 * shared exactly: another song among those still level.
 */
export function resolveSpeedSudden(contenders: readonly string[], rows: readonly Pick<BlitzRevealRow, 'playerId' | 'rightMs'>[]): Outcome {
  if (contenders.length === 0) throw new Error('sudden death needs at least one contender');
  if (contenders.length === 1) return { status: 'winner', winnerId: contenders[0], decidedBy: 'suddenDeath' };
  const times = contenders.map((id) => ({ id, ms: rows.find((r) => r.playerId === id)?.rightMs ?? null }));
  const got = times.filter((t) => t.ms !== null) as Array<{ id: string; ms: number }>;
  if (got.length === 0) return { status: 'suddenDeath', contenders: [...contenders] };
  const best = Math.min(...got.map((t) => t.ms));
  const top = got.filter((t) => t.ms === best);
  if (top.length === 1) return { status: 'winner', winnerId: top[0].id, decidedBy: 'suddenDeath' };
  return { status: 'suddenDeath', contenders: top.map((t) => t.id) };
}

/**
 * Is the sudden-death song settled before its time? Yes once nobody can change the order any more: every tied player
 * still in (`expected`) has it or is out of tries; or someone has it and at most one player is still trying (that one
 * can only come after them). A player whose guess is not checked yet is still trying. Nobody has it yet: wait for
 * everyone (or the time), because the song may still find a winner.
 */
export function suddenSettled(
  expected: readonly string[], guesses: readonly { playerId: string; verdict: 'right' | 'wrong' | 'pass' | null }[], maxTries = CONFIG.blitz.maxTries,
): boolean {
  if (expected.length === 0) return false;
  let right = 0;
  let trying = 0;
  for (const id of expected) {
    const mine = guesses.filter((g) => g.playerId === id && g.verdict !== 'pass');
    if (mine.some((g) => g.verdict === 'right')) right += 1;
    else if (mine.length < maxTries || mine.some((g) => g.verdict === null)) trying += 1;
  }
  return trying === 0 || (right > 0 && trying <= 1);
}
