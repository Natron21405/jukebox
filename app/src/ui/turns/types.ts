import type { MatchView, PlayedSong } from '../../logic/match';

/** What an answer call returns to a song screen. */
export type AnswerRes =
  | { ok: true; final: boolean; points: number; r: unknown; played: PlayedSong | null; view: MatchView }
  | { ok: false; reason: string };
