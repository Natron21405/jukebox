/**
 * Joke "tilt" pickers (silly mode, one family game only): a marble rolls along the picker as the phone tilts, and
 * wherever it sits is the guess. Pure physics here, no DOM; ui/tilt.ts reads the motion sensor and draws the marble.
 *
 * Silly mode is off unless the host opened #/host/silly: that writes `silly: 'tilt'` into that one room's settings.
 */

export type SillyKind = 'tilt';

/** The joke UI a room asked for, or null for a normal game (every room made the usual way). */
export function sillyOf(settings: Record<string, unknown> | null | undefined): SillyKind | null {
  return settings?.silly === 'tilt' ? 'tilt' : null;
}

export interface Marble {
  /** Where the marble is along the picker, 0 (start) to 1 (end). */
  pos: number;
  /** Speed in picker-lengths per second (positive rolls toward the end). */
  vel: number;
}

export const TILT = {
  /** Tilt past this many degrees counts as this much (phones rotate the screen around 45-60 degrees). */
  maxDeg: 30,
  /** Picker-lengths per second squared at full tilt: about 1 s to roll end to end from rest. */
  accel: 2.2,
  /** Rolling friction: speed left after one second (lower is stickier). */
  keepPerSecond: 0.35,
  /** How much speed survives hitting an end (it bounces back). */
  bounce: 0.45,
  /** Tilt smaller than this is ignored, so a phone held still does settle eventually (but only just). */
  deadDeg: 1.5,
} as const;

/** Advance the marble by `dt` seconds with the phone tilted `deg` degrees toward the end (negative toward the start). */
export function rollMarble(m: Marble, deg: number, dt: number, cfg: typeof TILT = TILT): Marble {
  const step = Math.min(Math.max(dt, 0), 0.1); // a hidden tab can return with a huge dt: never jump
  const d = Math.abs(deg) < cfg.deadDeg ? 0 : Math.max(-cfg.maxDeg, Math.min(cfg.maxDeg, deg));
  let vel = (m.vel + (d / cfg.maxDeg) * cfg.accel * step) * Math.pow(cfg.keepPerSecond, step);
  let pos = m.pos + vel * step;
  if (pos < 0) { pos = -pos * cfg.bounce; vel = -vel * cfg.bounce; }
  if (pos > 1) { pos = 1 - (pos - 1) * cfg.bounce; vel = -vel * cfg.bounce; }
  return { pos: Math.max(0, Math.min(1, pos)), vel };
}

/** Which of `count` stops (0 .. count-1, evenly spread) the marble is on. */
export function stopAt(pos: number, count: number): number {
  if (count <= 1) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(pos * (count - 1))));
}

/** The marble position of stop `i` of `count`. */
export function posOf(i: number, count: number): number {
  return count <= 1 ? 0.5 : Math.max(0, Math.min(1, i / (count - 1)));
}
