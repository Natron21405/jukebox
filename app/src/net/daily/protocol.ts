import type { Boards, NewBest } from '../../logic/daily/boards';
import type { FunStats } from '../../logic/daily/fun';
import type { AnswerOutcome, DailyStartedSong, DaySummary, Half, HalfView } from '../../logic/daily/play';

/**
 * What phones send to the `daily` Edge Function (one JSON body per call), and what comes back.
 * `token` is the player's secret code, saved in the browser (no accounts). The server keeps only its hash.
 */
export type DailyRequest =
  | { action: 'time' }
  | { action: 'hello' }
  | { action: 'today'; token?: string | null }
  | { action: 'start'; token: string; half: Half; date?: string }
  | { action: 'answer'; token: string; date: string; half: Half; index: number; input: unknown; elapsedMs: number | null }
  | { action: 'retry'; token: string; date: string; half: Half; index: number }
  /** The clip did not start: the clock stops until `start` (same allowance and limits as retry, which it uses up). elapsedMs: time the phone had used. */
  | { action: 'clip-failed'; token: string; date: string; half: Half; index: number; elapsedMs: number }
  /** Whose a phone link is, without using it up. */
  | { action: 'link-peek'; code: string }
  | { action: 'profile'; token: string }
  | { action: 'past-day'; token: string; date?: string }
  | { action: 'my-leagues'; token: string }
  | { action: 'league-rename'; token: string; code: string; name: string }
  | { action: 'rename-me'; token: string; name: string }
  /** playerName: needed only before the player has a main name, or as a league-only name when the main one is taken there. */
  | { action: 'league-create'; token: string; name: string; playerName?: string }
  | { action: 'league-peek'; code: string }
  | { action: 'league-join'; token: string; code: string; playerName?: string }
  | { action: 'league-board'; token: string; code: string }
  | { action: 'league-leave'; token: string; code: string }
  /** Starter only: deletes the league for everyone (a starter cannot leave one with other players in it). */
  | { action: 'league-close'; token: string; code: string }
  | { action: 'league-remove'; token: string; code: string; playerId: string }
  | { action: 'phone-link'; token: string }
  | { action: 'league-let-back'; token: string; code: string; playerId: string }
  | { action: 'phone-claim'; code: string };

/** A refusal. `suggestion`: a free name to offer when the name is taken in a league. */
export type DailyFail = { ok: false; reason: string; suggestion?: string };

/** Today's Daily as one player sees it. `number` is null when no Daily is set for today. */
export interface TodayView {
  date: string;
  /** The player's main name (null until they start or join a league). */
  name: string | null;
  /** Daily number; 0 is the test day. */
  number: number | null;
  /** False on a test day: scores show on today's boards but never count (weeks, All time, bests, streaks). */
  counts: boolean;
  /** This player's halves, or null without a (known) token. `newBest`: today's score beat every earlier day. */
  me: { blitz: HalfView; closest_year: HalfView; summary: DaySummary; newBest: NewBest; /** Current streak (today only). */ streak?: number } | null;
  /**
   * The score to beat while playing: today's highest score for each game among everyone in all of this player's
   * leagues, not counting the player. Null for a game nobody else has finished today (and without a token).
   */
  toBeat: { blitz: ScoreToBeat | null; closestYear: ScoreToBeat | null };
}

export interface ScoreToBeat { name: string; score: number }

/** A league where a new name was taken: it keeps `myName` there. */
export interface RenameTaken { code: string; name: string; myName: string }

/** A phone link before it is used: whose profile it brings, and the starter who made it when it is a let-back-in link. */
export interface LinkPeek { name: string | null; streak: number; leagues: string[]; letBackBy: { name: string; league: string } | null }

/** A best day: its date, Daily number, day total, and both Dailies with your answers. */
export interface BestDayView { date: string; number: number; score: number; blitz: HalfView; closestYear: HalfView }
/** A best single Daily: its date, Daily number, score, and its songs with your answers. */
export interface BestHalfView { date: string; number: number; score: number; half: HalfView }

export interface ProfileView {
  playerId: string;
  /** Main name (null until they start or join a league). League-only names are in my-leagues (myName). */
  name: string | null;
  /** Days with at least one Daily finished, and the average day score over them (0 with no days). */
  days: number;
  average: number;
  /** Averages: day total over all days played; each Daily over the days that Daily was played. 0 with none. */
  averages: { day: number; blitz: number; closestYear: number };
  /** Days each Daily was played. */
  played: { blitz: number; closestYear: number };
  /** Days in a row still standing today (0 once a day is missed), and the longest ever. */
  streak: number;
  bestStreak: number;
  best: { day: BestDayView | null; blitz: BestHalfView | null; closestYear: BestHalfView | null };
  /** The last 7 days, oldest first, ending today: your scores, or null for a day you did not play. */
  recent: Array<{ date: string; blitz: number | null; closestYear: number | null; total: number | null }>;
  /** Fastest guess, exact years, best decade. Missing only from an Edge Function older than 2026-12-23. */
  fun?: FunStats;
}

/**
 * A Daily (default: yesterday; today works too, for the results screen) as one player played it so far: both Dailies with every song answered, the day's scores,
 * and the player's place that day in each of their leagues (among members who played that day). `number` is null when
 * there was no Daily that day; `me` is null when the player did not play it.
 */
export interface PastDayView {
  date: string;
  number: number | null;
  me: { blitz: HalfView; closest_year: HalfView; summary: DaySummary; newBest: NewBest } | null;
  leagues: LeaguePlace[];
}

/**
 * Your place in one league on one day, among the members who played that day (overall: both Dailies added up).
 * `leader` is whoever is first when that is not you ("Mom 7,410 is ahead").
 */
export interface LeaguePlace { code: string; name: string; rank: number; of: number; leader: { name: string; total: number } | null }

/**
 * What anyone with a league's link sees before joining (Nathan, 2026-12-21: showing today's full board is fine):
 * the league's name, player count and today's boards (overall, Blitz, Closest Year) with nicknames and scores.
 */
export interface LeaguePeek {
  name: string;
  /** The starter's name in the league ("started by Sam"). */
  starterName: string | null;
  members: number;
  today: Boards['today'];
  todayBlitz: Boards['todayBlitz'];
  todayClosestYear: Boards['todayClosestYear'];
  /** How many members have not played today yet. */
  notYet: number;
}

export interface LeagueSummary {
  code: string; name: string; members: number; starter: boolean; myName: string;
  /** Your place in it today so far (null until you finish a Daily today). */
  today: { rank: number; of: number } | null;
  /** Today's highest total in the league so far (null before anyone has played). */
  top: number | null;
}

export interface LeagueBoardView {
  code: string;
  name: string;
  /** The asking player's id (to mark "you" on the board) and whether they started the league. */
  me: string;
  starter: boolean;
  members: Array<{ playerId: string; name: string; starter: boolean }>;
  boards: Boards;
}

export type DailyResponse =
  | DailyFail
  | { ok: true; now: number }
  | { ok: true; token: string; playerId: string }
  | { ok: true; today: TodayView }
  | { ok: true; date: string; song: DailyStartedSong }
  | { ok: true; outcome: AnswerOutcome; half: HalfView; summary: DaySummary; newBest: NewBest }
  | { ok: true; profile: ProfileView }
  | { ok: true; day: PastDayView }
  | { ok: true; leagues: LeagueSummary[] }
  | { ok: true; code: string }
  | ({ ok: true } & LeaguePeek)
  | { ok: true; kind: 'joined' | 'already' }
  | { ok: true; name: string; renamed: string[]; taken: RenameTaken[] }
  | { ok: true; retriesLeft: number }
  | ({ ok: true } & LinkPeek)
  | { ok: true; board: LeagueBoardView }
  | { ok: true; code: string; expiresAt: number }
  | { ok: true };
