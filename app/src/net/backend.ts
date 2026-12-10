import type {
  AnswerInput, AnswerRow, GuessInput, GuessRaw, GuessRow, HostGuessRow, GuessVerdict, Change, CreatedRoom, HostState, JoinRaw, LockRow, Mode, MyState,
  PlayerResult, PlayerRow, RenameRaw, RoomRow, RoomStatus, RoundRow, SubmitRaw, UnlockRaw, Unsubscribe,
} from './types';

/**
 * The thin seam between game code and Supabase. `supabaseBackend.ts` implements it over RPC + Realtime;
 * `fakeBackend.ts` implements it in memory for tests. Nothing else in `net/` imports supabase-js.
 */
export interface Backend {
  // ---- rooms
  createRoom(mode: Mode, settings: Record<string, unknown>): Promise<CreatedRoom>;

  // ---- public reads (rooms, players, rounds, round_locks are world-readable by design)
  getRoomByCode(code: string): Promise<RoomRow | null>;
  getRoom(roomId: string): Promise<RoomRow | null>;
  getPlayers(roomId: string): Promise<PlayerRow[]>;
  getLatestRound(roomId: string): Promise<RoundRow | null>;
  /** Every round of one game, oldest first (reveals are public once a round is revealed). Used for end-of-game stats. */
  getRounds(roomId: string, gameNo: number): Promise<RoundRow[]>;
  getLocks(roundId: string): Promise<LockRow[]>;
  /** Blitz/Snippet: every guess of one round, without the typed text (public). Oldest first. */
  getGuesses(roundId: string): Promise<GuessRow[]>;
  /** The server's clock in epoch ms (clock sync for the speed games). */
  serverNow(): Promise<number>;
  /** Row changes for one room. Resolves once the subscription is live. */
  subscribe(roomId: string, onChange: (c: Change) => void): Promise<Unsubscribe>;

  // ---- presence (who has a page open right now)
  /**
   * Phones call this with their player id; leaving or closing the page removes them. `onHost` is told whether the
   * host screen is present too (it joins the same presence as the host, so a closed host tab shows up within seconds).
   */
  trackPresence(code: string, playerId: string, onHost?: (hostHere: boolean) => void): Promise<Unsubscribe>;
  /** The host listens (and is itself present, so phones can see it): called with the player ids currently present. */
  watchPresence(code: string, onPresent: (playerIds: string[]) => void): Promise<Unsubscribe>;

  // ---- phones (seat token)
  joinRoom(a: { code: string; name: string; seatToken?: string | null; maxPlayers: number; maxNameLength: number }): Promise<JoinRaw>;
  seatPing(seatToken: string, connected: boolean): Promise<boolean>;
  getMyState(seatToken: string): Promise<MyState | null>;
  submitAnswer(seatToken: string, roundId: string, a: AnswerInput): Promise<SubmitRaw>;
  /** Change answer: unlock this seat's answer while the round is open (the answer itself stays saved). */
  unlockAnswer(seatToken: string, roundId: string): Promise<UnlockRaw>;
  /** Blitz/Snippet: send one typed guess (or a Snippet pass). The server enforces tries, lockout and clip. */
  submitGuess(seatToken: string, roundId: string, g: GuessInput): Promise<GuessRaw>;
  /** Change name, only while the room is in the lobby. */
  renamePlayer(seatToken: string, name: string, maxNameLength: number): Promise<RenameRaw>;

  // ---- host (host token)
  hostGetState(roomId: string, token: string): Promise<HostState>;
  hostGetAnswers(roomId: string, token: string, roundId: string): Promise<AnswerRow[]>;
  hostUpdateRoom(roomId: string, token: string, patch: { mode?: Mode; status?: RoomStatus; settings?: Record<string, unknown> }): Promise<RoomRow>;
  /** `clipUrl`: the preview address phones play when the room's sound is on the phones (null otherwise). */
  hostStartRound(roomId: string, token: string, a: { songId: string; kind?: 'normal' | 'sudden_death'; seconds?: number; clipUrl?: string | null }): Promise<RoundRow & { song_id: string }>;
  /** Pause (store the time left, clear ends_at) or resume (ends_at = now + time left) an open round. Null if not open. */
  hostPauseRound(roomId: string, token: string, roundId: string, paused: boolean): Promise<RoundRow | null>;
  hostCloseRound(roomId: string, token: string, roundId: string, status?: 'closed' | 'skipped'): Promise<RoundRow | null>;
  hostRevealRound(roomId: string, token: string, roundId: string, reveal: unknown, players?: PlayerResult[]): Promise<RoundRow>;
  hostUpdatePlayers(roomId: string, token: string, players: PlayerResult[]): Promise<void>;
  /** Blitz/Snippet: every guess of a round with its typed text. */
  hostGetGuesses(roomId: string, token: string, roundId: string): Promise<HostGuessRow[]>;
  /** Blitz/Snippet: the host's verdict on a guess (also later, as the reveal's Count it / Reject). Null if no such guess. */
  hostMarkGuess(roomId: string, token: string, guessId: string, verdict: GuessVerdict | null, points: number): Promise<GuessRow | null>;
  /** Blitz/Snippet: write the round's public live timing (see RoundRow.live). Null if no such round. */
  hostSetLive(roomId: string, token: string, roundId: string, live: Record<string, unknown>): Promise<RoundRow | null>;
  hostSetOverride(roomId: string, token: string, roundId: string, playerId: string, value: boolean | null): Promise<boolean>;
  hostSetConnected(roomId: string, token: string, connectedIds: string[]): Promise<void>;
  hostKickPlayer(roomId: string, token: string, playerId: string): Promise<void>;
  hostResetPlayed(roomId: string, token: string): Promise<number>;
  hostNewGame(roomId: string, token: string): Promise<RoomRow>;
  hostDeleteRoom(roomId: string, token: string, keepHistory?: boolean): Promise<void>;
}
