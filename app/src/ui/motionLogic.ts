/** The decisions behind the animations (motion.ts), kept free of the DOM so they can be tested on their own. */

/** Addresses visited, oldest first. Going to one already in the list is going back, and so is going Home. */
export function visit(stack: string[], hash: string): { stack: string[]; dir: 1 | -1 } {
  const to = hash === '' || hash === '#' ? '#/' : hash;
  const at = stack.lastIndexOf(to);
  if (at >= 0) return { stack: stack.slice(0, at + 1), dir: -1 };
  if (to === '#/') return { stack: [to], dir: -1 };
  return { stack: [...stack, to], dir: 1 };
}

/**
 * Leaderboard moves. For each row of the new order: the row whose place it held before (its index in the new list), or
 * null for a player who was not there. Only players in both lists count, so someone leaving moves nobody by itself.
 */
export function movesFrom(before: readonly string[], after: readonly string[]): Array<number | null> {
  const was = before.filter((n) => after.includes(n));
  const slots = after.flatMap((n, i) => (was.includes(n) ? [i] : [])); // the places those players fill now
  return after.map((n) => { const i = was.indexOf(n); return i < 0 ? null : slots[i]; });
}

/** "+1,250" as the number it counts up to; null for anything that is not a plain score above zero. */
export function scoreOf(text: string): { sign: string; value: number } | null {
  const m = /^(\+?)(\d[\d,]*)$/.exec(text.trim());
  const value = m ? Number(m[2].replace(/,/g, '')) : 0;
  return m && value > 0 ? { sign: m[1], value } : null;
}
/** What a counting score reads `at` ms into `ms`: fast at first, then settling. */
export function countAt(s: { sign: string; value: number }, at: number, ms: number): string {
  const k = Math.min(1, Math.max(0, at / ms));
  return `${s.sign}${Math.round(s.value * (1 - (1 - k) ** 3)).toLocaleString('en-US')}`;
}

export const HOT_SECONDS = 5;
export interface Clock { last: number; top: number }
/**
 * Follow a countdown. `beat` is true once for each of its last five seconds. A short "get ready, 3, 2, 1" never counts:
 * the clock has to have been above five first.
 */
export function tick(c: Clock | null, text: string): { clock: Clock | null; hot: boolean; beat: boolean } {
  if (!/^\d+$/.test(text)) return { clock: null, hot: false, beat: false };
  const n = Number(text);
  const top = c && n <= c.last ? c.top : n;
  const hot = top > HOT_SECONDS && n <= HOT_SECONDS;
  return { clock: { last: n, top }, hot, beat: hot && n > 0 && n !== c?.last };
}
