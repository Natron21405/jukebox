/** What the host sees about the song pool on the Songs screen. Counts only. */
export interface PoolSummary {
  /** Songs in the pool. */
  total: number;
  /** Pool songs that an earlier game or this game already played. */
  played: number;
  /** Pool songs that can still be picked right now. */
  available: number;
}

export function summarizePool(
  pool: readonly { id: string }[],
  f: { played: Iterable<string> },
): PoolSummary {
  const played = new Set(f.played);
  let p = 0, a = 0;
  for (const s of pool) {
    if (played.has(s.id)) p++;
    else a++;
  }
  return { total: pool.length, played: p, available: a };
}

/** Words for the host when no song can be picked. */
export function exhaustedMessage(resetWouldHelp: boolean): string {
  return resetWouldHelp
    ? 'Every song left has already been played in an earlier game. Make them all available again to keep going.'
    : 'There are no songs left to play.';
}
