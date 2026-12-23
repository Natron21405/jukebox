import type { GameMode } from '../../logic/lobby';
import type { MatchKind, MatchView, PlayedSong, StartedSong } from '../../logic/match/types';

/** What phones send to the `match` Edge Function (one JSON body per call), and what comes back. */
export type MatchRequest =
  | { action: 'time' }
  | { action: 'create'; game: GameMode; kind: MatchKind; settings: Record<string, unknown>; name: string }
  | { action: 'join'; code: string; name: string; tokens: string[]; reclaim?: boolean }
  | { action: 'view'; code: string; token?: string | null }
  | { action: 'start'; code: string; token: string }
  | { action: 'answer'; code: string; token: string; index: number; input: unknown; elapsedMs: number | null }
  | { action: 'skip'; code: string; token: string; index: number }
  | { action: 'give-up'; code: string; token: string }
  /** `game` + `settings`: Rematch with new settings (left out: the same game and settings). */
  | { action: 'rematch'; code: string; token: string; game?: GameMode; settings?: Record<string, unknown> }
  /** An open Group's starter ends it early, once everyone who joined has played. */
  | { action: 'end'; code: string; token: string }
  | { action: 'list'; items: Array<{ code: string; token: string }> };

export type MatchFail = { ok: false; reason: string };

export type MatchResponse =
  | MatchFail
  | { ok: true; now: number }
  | { ok: true; code: string; token: string; view: MatchView }
  | { ok: true; token: string; kind: 'new' | 'resumed'; view: MatchView }
  | { ok: true; view: MatchView }
  | { ok: true; song: StartedSong }
  | { ok: true; kind: 'swapped'; song: StartedSong }
  | { ok: true; kind: 'missed'; final: boolean; points: number; r: unknown; played: PlayedSong | null; view: MatchView }
  | { ok: true; final: boolean; points: number; r: unknown; played: PlayedSong | null; view: MatchView }
  | { ok: true; code: string }
  | { ok: true; views: MatchView[]; gone: string[] };
