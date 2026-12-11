/**
 * The one full list shown after each answer (everyone, scrolling). Pure: no UI, no network.
 * Closest Year ranks by points. Timeline ranks by cards, then by total artists guessed right (the game's tiebreak).
 * Blitz and Snippet rank by points only (a tie for 1st at the end plays sudden death).
 * Players equal on every ranking key share a rank, and the next rank skips (1, 1, 3).
 */
export type BoardMode = 'closestYear' | 'timeline' | 'blitz' | 'snippet';

export interface BoardInput {
  id: string;
  name: string;
  /** Closest Year: points. Timeline: cards held. */
  total: number;
  /**
   * Timeline: artists guessed right over the whole game (more is better). Ignored in the other games.
   */
  hits?: number;
}

export interface BoardRow extends BoardInput {
  hits: number;
  rank: number;
}

/** The tiebreak as a "higher is better" key: Timeline artists; the other games have none (straight to sudden death). */
const hitsKey = (mode: BoardMode, p: BoardInput) => (mode === 'timeline' ? p.hits ?? 0 : 0);

/** Everyone, best first, with shared ranks. Equal entries are ordered by name so the list never jumps around. */
export function rankBoard(mode: BoardMode, players: readonly BoardInput[]): BoardRow[] {
  const sorted = [...players]
    .map((p) => ({ ...p, hits: mode === 'timeline' ? p.hits ?? 0 : 0, key: hitsKey(mode, p) }))
    .sort((a, b) => b.total - a.total || b.key - a.key || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return sorted.map(({ key: _key, ...p }, i) => {
    const prev = sorted[i - 1];
    const same = prev && prev.total === p.total && prev.key === sorted[i].key;
    return { ...p, rank: i === 0 ? 1 : same ? 0 : i + 1 };
  }).reduce<BoardRow[]>((acc, p) => {
    // A tie takes the rank of the entry before it.
    acc.push(p.rank === 0 ? { ...p, rank: acc[acc.length - 1].rank } : p);
    return acc;
  }, []);
}

/** One player's rank (ties share), or null if they are not in the list. */
export function rankOf(mode: BoardMode, players: readonly BoardInput[], id: string): number | null {
  return rankBoard(mode, players).find((p) => p.id === id)?.rank ?? null;
}

export function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`;
}

/** One tied player's answer in the last sudden-death song: how far off their year was (null = no answer). */
export interface TiebreakRow { playerId: string; distance: number | null }

/**
 * Final places once the game is decided. Same order as rankBoard, except for a tie for first that was settled
 * (sudden death, or the Timeline tiebreak): the winner is alone in 1st, and the others they tied with follow.
 * With the last sudden-death song's answers (`tiebreak`), those others are placed by how close they were there
 * (2nd, 3rd…; equal distances share a place; no answer, or out of that song, comes last). Without it they share 2nd.
 */
export function finalStandings(
  mode: BoardMode, players: readonly BoardInput[], winner: string | readonly string[] | null, tiebreak: readonly TiebreakRow[] = [],
): BoardRow[] {
  const rows = rankBoard(mode, players);
  // A game that ended in a tie (sudden death still level after CONFIG.suddenDeathMaxSongs songs): they all share 1st,
  // and the others from the tie follow, placed by the last sudden-death song.
  if (Array.isArray(winner) && winner.length > 1) {
    const co = rows.filter((r) => winner.includes(r.id));
    const tiedTop = rows.filter((r) => r.rank === 1 && !winner.includes(r.id));
    const far = (id: string) => {
      const t = tiebreak.find((x) => x.playerId === id);
      return !t ? Number.POSITIVE_INFINITY : t.distance ?? Number.MAX_SAFE_INTEGER;
    };
    const others = tiedTop.sort((a, b) => far(a.id) - far(b.id));
    const placed: BoardRow[] = co.map((r) => ({ ...r, rank: 1 }));
    others.forEach((r, i) => {
      const prev = others[i - 1];
      placed.push({ ...r, rank: prev && far(prev.id) === far(r.id) ? placed[placed.length - 1].rank : co.length + i + 1 });
    });
    return [...placed, ...rows.filter((r) => r.rank !== 1)];
  }
  const winnerId = Array.isArray(winner) ? winner[0] ?? null : (winner as string | null);
  if (!winnerId || !rows.some((r) => r.id === winnerId)) return rows;
  const w = rows.find((r) => r.id === winnerId)!;
  const tiedTop = rows.filter((r) => r.rank === 1);
  if (w.rank !== 1 || tiedTop.length === 1) return rows;
  const far = (id: string) => {
    const t = tiebreak.find((x) => x.playerId === id);
    return !t ? Number.POSITIVE_INFINITY : t.distance ?? Number.MAX_SAFE_INTEGER;
  };
  const others = tiedTop.filter((r) => r.id !== winnerId).sort((a, b) => far(a.id) - far(b.id)); // stable: keeps rankBoard's name order
  const placed: BoardRow[] = [{ ...w, rank: 1 }];
  others.forEach((r, i) => {
    const prev = others[i - 1];
    placed.push({ ...r, rank: prev && far(prev.id) === far(r.id) ? placed[placed.length - 1].rank : i + 2 });
  });
  return [...placed, ...rows.filter((r) => r.rank !== 1)];
}

/**
 * The table for one sudden-death song: only the tied players, ranked by how close their year was (closest first;
 * equal distances share a place, 1, 1, 3; no answer comes last). Everyone in it is level on the game's own ranking,
 * so rankBoard alone would put all of them at #1, including the ones who just lost.
 */
export function suddenDeathBoard(mode: BoardMode, players: readonly BoardInput[], tiebreak: readonly TiebreakRow[]): BoardRow[] {
  const far = (id: string) => {
    const t = tiebreak.find((x) => x.playerId === id);
    return !t ? Number.POSITIVE_INFINITY : t.distance ?? Number.MAX_SAFE_INTEGER;
  };
  const sorted = [...rankBoard(mode, players)].sort((a, b) => far(a.id) - far(b.id)); // stable: keeps rankBoard's name order
  const out: BoardRow[] = [];
  sorted.forEach((r, i) => {
    const prev = sorted[i - 1];
    out.push({ ...r, rank: prev && far(prev.id) === far(r.id) ? out[i - 1].rank : i + 1 });
  });
  return out;
}

/**
 * How one player's place moved in the last round (positive = up). `gained` is what each player got this round
 * (Closest Year points; Timeline cards and artist hits), so the earlier standings are the current ones minus that.
 * Null when the player is not on the board.
 */
export function placeChange(
  mode: BoardMode, players: readonly BoardInput[], gained: ReadonlyMap<string, { total: number; hits?: number }>, id: string,
): number | null {
  const now = rankOf(mode, players, id);
  const before = rankOf(mode, players.map((p) => {
    const g = gained.get(p.id);
    return g ? { ...p, total: p.total - g.total, hits: (p.hits ?? 0) - (g.hits ?? 0) } : p;
  }), id);
  return now === null || before === null ? null : before - now;
}

/** The tied players' answers from a round, if it is a revealed sudden-death song (both modes store playerId + distance). */
export function tiebreakRows(round: { kind?: string; status?: string; reveal?: unknown } | null | undefined): TiebreakRow[] {
  if (!round || round.kind !== 'sudden_death' || round.status !== 'revealed') return [];
  const rows = (round.reveal as { rows?: Array<{ playerId: string; distance: number | null }> } | null)?.rows ?? [];
  return rows.map((r) => ({ playerId: r.playerId, distance: r.distance ?? null }));
}
