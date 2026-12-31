import type { Outcome } from '../logic';
import type { HostSession, HostState } from '../net';
import { gamePhase, outcomeSettings, suddenDeathContenders } from './closestYear';

/**
 * Taking a player out of a game that is under way (all four games). Their seat, score and answers go; everyone else
 * carries on. Run inside the game's own queue, so it never lands in the middle of a round being scored.
 */
export async function removeFromGame(session: HostSession, playerId: string): Promise<void> {
  await session.kickPlayer(playerId);
  await dropMissingContenders(session);
}

/**
 * Sudden death waits for the tied players by id, so one who is gone has to leave that list. With one tied player left
 * there is nothing to play for: they win. Reads everything from the room, so it also finishes a removal whose second
 * step never landed (each game's repairOutcome calls it). Does nothing when every tied player is still here.
 */
export async function dropMissingContenders(session: HostSession, state?: HostState): Promise<boolean> {
  const s = state ?? await session.state();
  if (s.room.status !== 'playing') return false;
  const tied = suddenDeathContenders(s.room.settings);
  const left = tied.filter((id) => s.players.some((p) => p.id === id));
  if (left.length === tied.length) return false;
  const outcome: Outcome = left.length > 1 ? { status: 'suddenDeath', contenders: left }
    // 'score': won on the game itself, so no "won in sudden death" line.
    : left.length === 1 ? { status: 'winner', winnerId: left[0], decidedBy: 'score' } : { status: 'continue' };

  const r = s.round;
  const phase = gamePhase(s);
  const over = outcome.status === 'winner';
  if (phase === 'reveal' && r) {
    // The answer on screen says who is tied: keep it in step (a later Count it / Reject re-reads its rows).
    const old = r.reveal as { rows?: Array<{ playerId: string }> };
    const here = new Set(s.players.map((p) => p.id));
    await session.reveal(r.id, { ...old, rows: (old.rows ?? []).filter((x) => here.has(x.playerId)), outcome }, []);
  } else if (over && r && (phase === 'listening' || phase === 'closed')) {
    await session.closeRound(r.id, 'skipped'); // the tiebreak song has nobody left to beat
  }
  const played = typeof s.room.settings.roundsPlayed === 'number' ? s.room.settings.roundsPlayed : 0;
  await session.updateRoom({
    status: over ? 'over' : 'playing',
    // Off the answer screen the host goes straight to the final results, so the phones may too.
    settings: { ...outcomeSettings(played, outcome), ...(over && phase !== 'reveal' ? { finalShown: true } : {}) },
  });
  return true;
}
