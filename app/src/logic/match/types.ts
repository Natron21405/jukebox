import type { GameMode, NameTarget } from '../lobby';
import type { Genre, Popularity } from '../songMix';

/**
 * Turn-based play ("Duel" for two, "Group" for more): the match as the server keeps it, and what one seat may see.
 * Pure data, no DOM and no network, so the same files run in the browser (tests, the fake backend) and in the
 * Supabase Edge Function (bundled by tools/build-match-function.mjs).
 */

export type MatchKind = 'duel' | 'group';
export type MatchStatus = 'open' | 'over';
/**
 * How a match ended: `done` every set was played; `expired` a set's time ran out (a Duel, or a Group with fewer than 2
 * players left); `nobody` the time ran out before a second player took a seat; `gave-up` a player gave up and fewer
 * than 2 were left playing; `ended` the starter ended an open Group once everyone who had joined had played.
 */
export type MatchEnd = 'done' | 'expired' | 'nobody' | 'gave-up' | 'ended';

/**
 * What the starter chose. Everything else is the party game's default.
 * A game is `perSet` songs in one set (`sets` 1). Matches made before 2026-12-23 can have several sets; the engine
 * still plays those the old way (set k+1 opens once everyone has finished set k).
 */
export interface MatchSettings {
  sets: number;
  perSet: number;
  /** Closest Year and Timeline: seconds to answer each song. */
  roundSeconds: number;
  /** Blitz: seconds each song plays. */
  blitzSeconds: number;
  /** Blitz and Snippet: players name the title or the artist. */
  nameTarget: NameTarget;
  decades: number[];
  genres: Genre[];
  popularity: Popularity;
  /**
   * Closest Year's points scale, set when the match is made (createMatch). 2 = up to 1,000 a song. Missing = a match
   * from before 2026-12-21, which finishes on the old 5/3/2/1 + 2 so its scores stay comparable.
   */
  cyScale?: 2;
  /**
   * Group, set when the match is made (from 2026-12-23): it stays open for CONFIG.turns.turnHours so late friends can
   * still join, instead of ending as soon as everyone who joined has played. The starter can end it early.
   */
  openDay?: true;
}

/** A song inside a match (server only until a player has answered it). */
export interface MatchSong {
  id: string;
  title: string;
  artists: string[];
  featuredArtists: string[];
  artistAliases?: string[];
  titleAliases?: string[];
  titleDecoys?: string[];
  year: number;
  previewUrl: string;
  artworkUrl?: string;
}

/** One player's go at one song. `r` is the game's own result (see each game's rules); `final` once it is settled. */
export interface SongResult {
  startedAt: number;
  answeredAt: number | null;
  final: boolean;
  points: number;
  r: unknown;
}

export interface MatchPlayer {
  id: string;
  name: string;
  /** The seat's secret (the phone keeps it). Never leaves the server except to its own phone. */
  token: string;
  joinedAt: number;
  score: number;
  /** One entry per song started, by song index. */
  results: SongResult[];
  /** Songs finished (the next song to play is songs[next]). */
  next: number;
  /** Group: the set this player missed (they were removed when its time ran out). Null while in. */
  outAt: number | null;
  /** They gave up (outAt is then the set they gave up in). */
  gaveUp?: boolean;
  /** The game's own running data (Closest Year: years off; Timeline: the cards). */
  data: unknown;
  lastPlayedAt: number | null;
}

/** A running score across rematches, keyed by seat token (the same phones play every match of a series). */
export interface SeriesState {
  /** Matches finished before this one. */
  played: number;
  wins: Record<string, number>;
  /** Points scored in the earlier matches, by seat token (games scored in cards, Timeline, add none). Missing before 2026-12-23. */
  points?: Record<string, number>;
  /** Earlier matches that were scored in points (not Timeline cards). */
  pointGames?: number;
  /** Songs used earlier in the series, so a rematch never repeats one. */
  usedSongs: string[];
}

export interface MatchState {
  v: 1;
  code: string;
  game: GameMode;
  kind: MatchKind;
  settings: MatchSettings;
  createdAt: number;
  updatedAt: number;
  songs: MatchSong[];
  /** Data the game draws once for everybody (Timeline: the shared starting pair). */
  shared: unknown;
  players: MatchPlayer[];
  /** When each set opened (index 0 = set 1). Sets not open yet are missing. */
  openedAt: number[];
  status: MatchStatus;
  end: MatchEnd | null;
  endedAt: number | null;
  /** Player ids with the best result (several on a tie). */
  winners: string[];
  series: SeriesState;
  /** The rematch's code, once someone asked for one. */
  rematch: string | null;
  /** Songs swapped for a spare because their clip would not play (capped by CONFIG.turns.maxSwaps). */
  swaps?: number;
}

// ------------------------------------------------------------------ what a phone sees

/** The song as shown once you have answered it. */
export interface RevealedSong {
  id: string;
  title: string;
  artists: string[];
  featuredArtists: string[];
  year: number;
  artworkUrl?: string;
}

/** A song this seat has finished: the song, and the results of everyone who has also finished it. */
export interface PlayedSong {
  index: number;
  /** 1-based set number. */
  set: number;
  song: RevealedSong;
  results: Record<string, { points: number; r: unknown }>;
}

export interface PlayerView {
  id: string;
  name: string;
  score: number;
  /** Songs finished. */
  done: number;
  /** Set this player missed and was removed at (Group), or null. */
  outAt: number | null;
  /** They gave up. */
  gaveUp?: boolean;
  /** The game's public summary of the player (Timeline: card count). */
  info: unknown;
  lastPlayedAt: number | null;
  me: boolean;
  /** Once the match is over: the game's full running data (Timeline: everyone's cards, side by side). */
  data?: unknown;
}

export interface SetView {
  no: number;
  openedAt: number | null;
  /** When its time runs out (openedAt + turnHours), or null while not open. */
  deadline: number | null;
}

export interface MyView {
  id: string;
  name: string;
  /** Next song to play (index into the match's songs; equal to the total when all are played). */
  next: number;
  /** Can play songs[next] now (its set is open and the match is on). */
  canPlay: boolean;
  /** A song handed out but not finished (reload mid-song): it resumes on the same clock. */
  current: { index: number; startedAt: number; elapsedMs: number } | null;
  /** The game's private data for this seat (Timeline: my cards). */
  data: unknown;
  outAt: number | null;
}

export interface SeriesView {
  /** Matches in the series including this one once it is over. */
  played: number;
  /** Total points across the series, or null when no match of it was scored in points (Timeline). */
  rows: Array<{ playerId: string; name: string; wins: number; points: number | null }>;
}

export interface MatchView {
  code: string;
  game: GameMode;
  kind: MatchKind;
  settings: MatchSettings;
  status: MatchStatus;
  end: MatchEnd | null;
  createdAt: number;
  /** Server clock when this view was made. */
  now: number;
  total: number;
  sets: SetView[];
  /** Highest set open (0 before any). */
  openSet: number;
  players: PlayerView[];
  me: MyView | null;
  /** Songs this seat has finished, oldest first (empty without a seat). */
  songs: PlayedSong[];
  winners: string[];
  series: SeriesView | null;
  rematch: string | null;
  /** Without a seat: can a new player take one now? */
  canJoin: boolean;
  /** Open Group: when it ends by itself (null otherwise). */
  closesAt: number | null;
  /** Open Group, my seat: I started it and everyone who joined has played, so I may end it now. */
  canEnd: boolean;
  /** The game's shared public data (Timeline: the starting pair). */
  shared: unknown;
}

/** What Play hands the phone for one song. */
export interface StartedSong {
  index: number;
  set: number;
  clipUrl: string;
  /** Time already gone on the server clock (0 on a first start, more when a reload resumes it). */
  elapsedMs: number;
  /** The song's time limit (the game's own, without the server's grace). */
  limitMs: number;
  /** This seat's result so far (the speed games' earlier tries), or null. */
  partial: unknown;
}

export interface AnswerOutcome {
  final: boolean;
  points: number;
  r: unknown;
  /** Once final: the song and everyone's results so far. */
  played: PlayedSong | null;
  view: MatchView;
}
