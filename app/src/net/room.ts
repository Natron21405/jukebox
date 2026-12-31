import { CONFIG, NAME_TAKEN_MESSAGE, nameKey } from '../logic';
import type { Backend } from './backend';
import type { KV, StoredSeat } from './storage';
import { seatStore } from './storage';
import type { AnswerInput, GuessInput, GuessRaw, GuessRow, JoinFailReason, JoinKind, MyState, RenameFailReason, RoundRow, SubmitRaw, UnlockRaw, Unsubscribe } from './types';

export const JOIN_MESSAGES: Record<JoinFailReason, string> = {
  'no-room': "We can't find that room. Check the code on the host's screen.",
  empty: 'Please type a name.',
  'too-long': `That name is too long (max ${CONFIG.maxNameLength} letters).`,
  taken: NAME_TAKEN_MESSAGE,
  full: `This room is full (${CONFIG.maxPlayers}/${CONFIG.maxPlayers}).`,
  closed: 'This game has already started, and the host is not letting new players in.',
};

/** Change name messages; "taken" gets its own line with a suggestion on the phone. */
export const RENAME_MESSAGES: Record<RenameFailReason, string> = {
  'no-seat': 'You are no longer in this room.',
  'not-lobby': 'The game has started, so names are fixed for now.',
  empty: JOIN_MESSAGES.empty,
  'too-long': JOIN_MESSAGES['too-long'],
  taken: NAME_TAKEN_MESSAGE,
};
export type RenameResult = { ok: true; name: string } | { ok: false; reason: RenameFailReason; message: string };

export type JoinResult =
  | { ok: true; kind: JoinKind; seat: StoredSeat }
  | { ok: false; reason: JoinFailReason; message: string };

/**
 * Join a room from a phone. If this browser remembers a seat for the same room code and name it is offered first (so a
 * player who left gets their own seat back; another name on the same phone is another player). Otherwise it joins by name: a name held by a connected player is rejected, a name
 * whose player has dropped is taken over. The seat is saved to storage on success.
 */
export async function joinGame(backend: Backend, kv: KV, a: { code: string; name: string }): Promise<JoinResult> {
  const store = seatStore(kv);
  const code = a.code.trim().toUpperCase();
  const remembered = store.load();
  const seatToken = remembered && remembered.code === code && nameKey(remembered.name ?? '') === nameKey(a.name) ? remembered.seatToken : null;
  const r = await backend.joinRoom({
    code, name: a.name, seatToken, maxPlayers: CONFIG.maxPlayers, maxNameLength: CONFIG.maxNameLength,
  });
  if (!r.ok) return { ok: false, reason: r.reason, message: JOIN_MESSAGES[r.reason] };
  const seat: StoredSeat = { code, roomId: r.room_id, playerId: r.player_id, seatToken: r.seat_token, name: r.name };
  store.save(seat);
  return { ok: true, kind: r.kind, seat };
}

/**
 * On page load: the remembered seat plus fresh state, or null (and the stale seat is forgotten) if it is gone. Only looks:
 * the seat is not marked as here. `recent`: the room did something lately. A room whose host screen was closed without
 * End game stays in the database for days, so "it exists" does not mean "it is still going".
 */
export async function findSeat(backend: Backend, kv: KV, onlyCode = ''): Promise<{ seat: StoredSeat; state: MyState; recent: boolean } | null> {
  const store = seatStore(kv);
  const seat = store.load();
  if (!seat) return null;
  // An address that names a different room (a new QR code) means "join that one", not "go back to the old seat".
  if (onlyCode && seat.code !== onlyCode) return null;
  const [state, now] = await Promise.all([backend.getMyState(seat.seatToken), backend.serverNow()]);
  if (!state) { store.clear(); return null; }
  // A rotated token (seat reclaimed elsewhere) fails the lookup above, so reaching here means the seat is still ours.
  return { seat, state, recent: now - Date.parse(state.room.updated_at) < CONFIG.net.recentRoomMinutes * 60_000 };
}

/** findSeat, and take the seat: the player is here again. */
export async function resumeSeat(backend: Backend, kv: KV, onlyCode = ''): Promise<{ seat: StoredSeat; state: MyState } | null> {
  const found = await findSeat(backend, kv, onlyCode);
  if (found) await backend.seatPing(found.seat.seatToken, true);
  return found;
}

export function leaveSeat(kv: KV): void { seatStore(kv).clear(); }

/**
 * Change this seat's name (lobby only). On success the remembered seat gets the new name too, so a refresh shows it,
 * and `seat.name` is updated in place for every screen that holds the same seat object.
 */
export async function renameSeat(backend: Backend, kv: KV, seat: StoredSeat, name: string): Promise<RenameResult> {
  const r = await backend.renamePlayer(seat.seatToken, name, CONFIG.maxNameLength);
  if (!r.ok) return { ok: false, reason: r.reason, message: RENAME_MESSAGES[r.reason] };
  seat.name = r.name;
  const store = seatStore(kv);
  const saved = store.load();
  if (saved && saved.seatToken === seat.seatToken) store.save({ ...saved, name: r.name });
  return { ok: true, name: r.name };
}

export interface PhoneSession {
  seat: StoredSeat;
  submit(roundId: string, a: AnswerInput): Promise<SubmitRaw>;
  /** Change answer: take back the lock while the round is open. */
  unlock(roundId: string): Promise<UnlockRaw>;
  state(): Promise<MyState | null>;
  /** Blitz/Snippet: send a typed guess or a pass. */
  guess(roundId: string, g: GuessInput): Promise<GuessRaw>;
  /** Blitz/Snippet: every guess of a round (public, no text). */
  guesses(roundId: string): Promise<GuessRow[]>;
  /** The server's clock (epoch ms), for clock sync (net/clock.ts startServerClock). Optional so simple test sessions fit. */
  serverNow?(): Promise<number>;
  /** Every round of one game in this room, oldest first (public; reveals hold the songs already played). */
  rounds?(gameNo: number): Promise<RoundRow[]>;
  /** Told when the connection drops (offline, or a heartbeat failed) and when it is back. Returns a stop function. */
  onConnection?(cb: (ok: boolean) => void): () => void;
  /** Told whether the host screen is present (now, and on every change). Returns a stop function. */
  onHost?(cb: (here: boolean) => void): () => void;
  /** Stop presence and heartbeat, and tell the database this seat is away. */
  stop(): Promise<void>;
}

/** Keep a seat alive: presence (instant) plus a heartbeat (works even if the host screen is not open). */
export async function startPhoneSession(backend: Backend, seat: StoredSeat): Promise<PhoneSession> {
  let stopped = false;
  // Host presence: unknown (null) until the presence channel first reports.
  let hostHere: boolean | null = null;
  const hostListeners = new Set<(here: boolean) => void>();
  // Connection watch: a failed heartbeat or the browser going offline counts as cut off; while cut off we ping
  // every offlineProbeSeconds so the "Reconnecting…" screen goes away as soon as the line is back.
  let ok = true;
  const listeners = new Set<(ok: boolean) => void>();
  let probe: ReturnType<typeof setTimeout> | undefined;
  const setOk = (next: boolean) => {
    if (stopped) return;
    if (!next) { clearTimeout(probe); probe = setTimeout(beat, CONFIG.net.offlineProbeSeconds * 1000); }
    if (next === ok) return;
    ok = next;
    for (const l of listeners) l(ok);
  };
  const beat = () => {
    void backend.seatPing(seat.seatToken, true).then(() => setOk(true), () => setOk(false));
  };
  const onOffline = () => setOk(false);
  const onOnline = () => beat();
  if (typeof window !== 'undefined') { window.addEventListener('offline', onOffline); window.addEventListener('online', onOnline); }
  // Back from the lock screen or another app (timers were frozen): say "still here" now, not at the next tick.
  const onVisible = () => { if (document.visibilityState === 'visible') beat(); };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  // The heartbeat starts before presence: on a slow line presence can take many seconds, and the seat must not lapse.
  beat();
  const timer = setInterval(beat, CONFIG.net.heartbeatSeconds * 1000);
  const untrack = await backend.trackPresence(seat.code, seat.playerId, (here) => {
    if (stopped || here === hostHere) return;
    hostHere = here;
    for (const l of hostListeners) l(here);
  });
  return {
    seat,
    submit: (roundId, a) => backend.submitAnswer(seat.seatToken, roundId, a),
    unlock: (roundId) => backend.unlockAnswer(seat.seatToken, roundId),
    state: () => backend.getMyState(seat.seatToken),
    guess: (roundId, g) => backend.submitGuess(seat.seatToken, roundId, g),
    guesses: (roundId) => backend.getGuesses(roundId),
    rounds: (gameNo) => backend.getRounds(seat.roomId, gameNo),
    serverNow: () => backend.serverNow(),
    onConnection(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    onHost(cb) {
      hostListeners.add(cb);
      if (hostHere !== null) cb(hostHere);
      return () => { hostListeners.delete(cb); };
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearTimeout(probe);
      listeners.clear();
      hostListeners.clear();
      if (typeof window !== 'undefined') { window.removeEventListener('offline', onOffline); window.removeEventListener('online', onOnline); }
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      await (untrack as () => Promise<void> | void)();
      await backend.seatPing(seat.seatToken, false).catch(() => undefined);
    },
  };
}

export type { Unsubscribe };
