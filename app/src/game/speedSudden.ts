import {
  CONFIG, applyBlitzOverride, blitzLive, buildBlitzRows, resolveSpeedSudden, speedSuddenSeconds, suddenSettled, withDistance,
  type Outcome, type SpeedSuddenRow,
} from '../logic';
import type { HostGuessRow } from '../net';

/**
 * Sudden death in the speed games, host side (shared by BlitzGame and SnippetGame). The round is kind 'sudden_death',
 * runs on Blitz live timing for CONFIG.speedSuddenDeath.seconds, and only the tied players (room.settings.suddenDeath)
 * answer. Its points are never added to the totals; the reveal rows carry `distance` = answer time, so the shared
 * finalStandings / suddenDeathBoard place the tied players.
 */

/** The round row's length in seconds (ends_at): countdown, the song, a little grace. */
export const suddenRoundSeconds = () => Math.ceil(CONFIG.blitz.countdownMs / 1000 + speedSuddenSeconds() + CONFIG.host.closeGraceMs / 1000 + 1);

/** Seconds the sudden-death song runs for, from its live timing (falls back to the config). */
export const suddenLiveSeconds = (live: unknown) => {
  const l = blitzLive(live);
  return l ? (l.endsAt - l.startAt) / 1000 : speedSuddenSeconds();
};

/** Is the song over: the places are settled, or time (plus grace) is up. */
export function suddenDone(expected: readonly string[], guesses: readonly HostGuessRow[], live: unknown, now: number): boolean {
  const l = blitzLive(live);
  const settled = suddenSettled(expected, guesses.map((g) => ({ playerId: g.player_id, verdict: g.verdict })), CONFIG.blitz.maxTries);
  return settled || (!!l && now >= l.endsAt + CONFIG.host.closeGraceMs);
}

/** The reveal rows (contenders only) and what happens next. */
export function suddenResult(contenders: readonly string[], guesses: readonly HostGuessRow[], checker: (text: string) => boolean, seconds: number):
  { rows: SpeedSuddenRow[]; outcome: Outcome } {
  const rows = withDistance(buildBlitzRows(contenders, guesses.filter((g) => contenders.includes(g.player_id)).map((g) => ({
    id: g.id, playerId: g.player_id, tryNo: g.try_no, elapsedMs: g.elapsed_ms, text: g.text, verdict: g.verdict,
  })), checker, seconds));
  return { rows, outcome: resolveSpeedSudden(contenders, rows) };
}

/** Count it / Reject / back to the checker on a sudden-death guess: new rows, outcome, and the guess row's new mark. */
export function suddenOverride(rows: readonly SpeedSuddenRow[], seconds: number, guessId: string, value: boolean | null):
  { rows: SpeedSuddenRow[]; outcome: Outcome; mark: { verdict: 'right' | 'wrong'; points: number } } | null {
  const res = applyBlitzOverride(rows, seconds, guessId, value);
  if (!res) return null;
  const next = withDistance(res.rows);
  const row = next.find((x) => x.playerId === res.playerId)!;
  const g = row.guesses.find((x) => x.id === guessId)!;
  const counts = g.override ?? g.checker;
  return {
    rows: next, outcome: resolveSpeedSudden(next.map((x) => x.playerId), next),
    mark: { verdict: counts ? 'right' : 'wrong', points: counts && row.rightMs === g.elapsedMs ? row.points : 0 },
  };
}
