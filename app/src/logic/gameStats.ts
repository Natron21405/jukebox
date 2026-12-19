/**
 * End-of-game numbers for the winner screen, worked out from the stored round reveals. Pure: no UI, no network.
 * Only normal rounds count (sudden death decides the winner but is not part of anyone's stats).
 */

/** The parts of a reveal row (either mode) that the stats read. */
interface StatsRow {
  playerId: string;
  /** Closest Year: how far off the year guess was (null = no year). */
  distance?: number | null;
  /** Timeline: was the placement right? */
  correct?: boolean;
  artistHit?: boolean;
}

export interface PlayerGameStats {
  /** Closest Year: exact years. */
  exact: number;
  /** Timeline: correct placements. */
  placed: number;
  /** Artists named right. */
  artists: number;
}

export interface GameStats {
  /** Normal rounds that were revealed (the "of 15" in "13 of 15 artists"). */
  rounds: number;
  /** Per player; players with no row in any round are missing (read with statsFor). */
  players: Map<string, PlayerGameStats>;
}

const isRow = (r: unknown): r is StatsRow => !!r && typeof r === 'object' && typeof (r as StatsRow).playerId === 'string';

/** Add up the given reveals (any order). Anything that is not a reveal payload is ignored. */
export function gameStats(reveals: readonly unknown[]): GameStats {
  const players = new Map<string, PlayerGameStats>();
  let rounds = 0;
  for (const rv of reveals) {
    if (!rv || typeof rv !== 'object') continue;
    const { kind, rows } = rv as { kind?: unknown; rows?: unknown };
    if (kind !== 'normal' || !Array.isArray(rows)) continue;
    rounds++;
    for (const r of rows) {
      if (!isRow(r)) continue;
      const s = players.get(r.playerId) ?? { exact: 0, placed: 0, artists: 0 };
      if (r.distance === 0) s.exact++;
      if (r.correct === true) s.placed++;
      if (r.artistHit === true) s.artists++;
      players.set(r.playerId, s);
    }
  }
  return { rounds, players };
}

export function statsFor(stats: GameStats, playerId: string): PlayerGameStats {
  return stats.players.get(playerId) ?? { exact: 0, placed: 0, artists: 0 };
}

/** One player's best Closest Year round, for the phone's game-over screen. */
export interface BestRound {
  /** The round number as shown during the game ("Round 4"). */
  round: number;
  points: number;
  /** Why it scored (only the parts that scored), e.g. "exact year + artist", "year off by 1 + artist", "artist". */
  reason: string;
  song: { title: string; artists: string[]; year: number };
}

interface BestRow { playerId: string; distance?: number | null; yearPoints?: number; artistHit?: boolean; total?: number }
interface BestReveal { kind?: unknown; roundsPlayed?: unknown; song?: { title?: unknown; artists?: unknown; year?: unknown }; rows?: unknown }

/**
 * The normal round that gave this player the most points (the earliest one on a tie), from the stored reveals in
 * play order. Null when they never scored. Sudden-death rounds never count (they score nothing).
 */
export function bestRound(reveals: readonly unknown[], playerId: string): BestRound | null {
  let best: BestRound | null = null;
  reveals.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return;
    const rv = raw as BestReveal;
    if (rv.kind !== 'normal' || !Array.isArray(rv.rows) || !rv.song) return;
    const row = (rv.rows as unknown[]).find((r): r is BestRow => isRow(r) && r.playerId === playerId);
    const points = typeof row?.total === 'number' ? row.total : 0;
    if (!row || points <= 0 || (best && points <= best.points)) return;
    const parts: string[] = [];
    if (row.distance === 0) parts.push('exact year');
    else if (typeof row.distance === 'number' && (row.yearPoints ?? 0) > 0) parts.push(`year off by ${row.distance}`); // only what scored
    if (row.artistHit) parts.push('artist');
    const { title, artists, year } = rv.song;
    best = {
      round: typeof rv.roundsPlayed === 'number' ? rv.roundsPlayed : i + 1,
      points,
      reason: parts.join(' + '),
      song: { title: String(title ?? ''), artists: Array.isArray(artists) ? artists.map(String) : [], year: Number(year) },
    };
  });
  return best;
}

/** One song from a finished game, for the "Songs in this game" list after the final results. */
export interface PlayedSongInfo {
  /** Play order, 1 = the first song. */
  n: number;
  title: string;
  artists: string[];
  year: number;
  /** A sudden-death tiebreak song (played after the last normal round). */
  sudden: boolean;
}

/** Every song that was revealed in a game, in play order (rounds come in round order), tiebreak songs included. */
export function gameSongList(reveals: readonly unknown[]): PlayedSongInfo[] {
  const out: PlayedSongInfo[] = [];
  for (const raw of reveals) {
    if (!raw || typeof raw !== 'object') continue;
    const rv = raw as { kind?: unknown; song?: { title?: unknown; artists?: unknown; year?: unknown } };
    const song = rv.song;
    if (!song || typeof song !== 'object' || typeof song.title !== 'string' || !song.title) continue;
    out.push({
      n: out.length + 1,
      title: song.title,
      artists: Array.isArray(song.artists) ? song.artists.map(String) : [],
      year: Number(song.year),
      sudden: rv.kind === 'sudden_death',
    });
  }
  return out;
}
