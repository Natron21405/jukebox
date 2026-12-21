import { CONFIG } from '../config';

/**
 * Daily dates are plain 'YYYY-MM-DD' strings in US Central time (CONFIG.daily.timeZone): a new Daily starts at
 * midnight there for everyone, so a Daily number means the same songs wherever you are.
 */

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: CONFIG.daily.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

/** The Daily date at a moment (server ms). */
export function dailyDate(nowMs: number): string {
  const parts = fmt.formatToParts(new Date(nowMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** Calendar arithmetic on date strings (no time zone involved). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (b later: positive). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The Monday that starts the week holding `date` (weeks run Monday to Sunday). */
export function weekStart(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}
