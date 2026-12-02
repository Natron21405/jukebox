import { CONFIG } from './config';

export interface Seat {
  id: string;
  name: string;
  connected: boolean;
}

export const NAME_TAKEN_MESSAGE = 'That name is already taken, please choose another.';

export type JoinDecision =
  | { kind: 'new' }
  | { kind: 'reclaim'; seatId: string }
  | { kind: 'rejected'; reason: 'empty' | 'too-long' | 'taken' | 'full' | 'closed' };

export const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Join by name (used when the phone has lost its remembered seat).
 * A name held by a currently connected player is rejected; a disconnected seat is taken back.
 */
/** `closed`: the game has started and the host turned off joining mid-game, so only existing seats may come back. */
export function decideJoin(seats: readonly Seat[], name: string, closed = false): JoinDecision {
  const key = nameKey(name);
  if (!key) return { kind: 'rejected', reason: 'empty' };
  if (key.length > CONFIG.maxNameLength) return { kind: 'rejected', reason: 'too-long' };
  const existing = seats.find((s) => nameKey(s.name) === key);
  if (existing) {
    return existing.connected ? { kind: 'rejected', reason: 'taken' } : { kind: 'reclaim', seatId: existing.id };
  }
  if (closed) return { kind: 'rejected', reason: 'closed' };
  if (seats.length >= CONFIG.maxPlayers) return { kind: 'rejected', reason: 'full' };
  return { kind: 'new' };
}

/**
 * A free-looking alternative for a taken name, as the Join screen offers it ("Sam is taken. Try Sam2?"):
 * a trailing number goes up by one, otherwise a 2 is added. Kept within the name length limit.
 */
export function suggestName(name: string, maxLength = CONFIG.maxNameLength): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  const m = /^(.*?)(\d+)$/.exec(clean);
  const base = m ? m[1] : clean;
  const n = m ? String(Number(m[2]) + 1) : '2';
  return `${base.slice(0, Math.max(0, maxLength - n.length))}${n}`;
}
