// Day files for the Daily: reading and checking them (used by tools/upload-days.mjs and its test).
// Format: /mnt/project-files/daily/FORMAT.md and the Daily spec ("Day file format"). Messages name dates, song ids and
// what is wrong, never a song's title, artist or year.
import fs from 'node:fs';
import path from 'node:path';

export const SONGS_PER_HALF = 5;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The check text the day files carry for each song: "Title — Main artist (year)". */
export const checkText = (s) => `${s.title} — ${s.artists[0]} (${s.year})`;

const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Every YYYY-MM-DD.json file in a folder, sorted by date: [{ file, date, day | error }]. */
export function readDayFiles(dir) {
  return fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().map((file) => {
    const date = file.slice(0, 10);
    try { return { file, date, day: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) }; }
    catch (e) { return { file, date, error: `not valid JSON (${e.message})` }; }
  });
}

/**
 * Check one day against the song bank (a Map of id -> song). Returns a list of problems (empty = fine).
 */
export function checkDay(file, day, songsById) {
  const out = [];
  const date = file.slice(0, 10);
  if (!day || typeof day !== 'object') return ['not a JSON object'];
  if (day.v !== 1) out.push(`v must be 1 (got ${JSON.stringify(day.v)})`);
  if (day.date !== date || !DATE.test(day.date)) out.push(`date ${JSON.stringify(day.date)} does not match the file name`);
  if (!Number.isInteger(day.number) || day.number < 0) out.push('number must be a whole number from 0 (0 is the test day)');
  const seen = new Set();
  for (const half of ['blitz', 'closestYear']) {
    const list = day[half];
    if (!Array.isArray(list) || list.length !== SONGS_PER_HALF) { out.push(`${half} must have exactly ${SONGS_PER_HALF} songs`); continue; }
    list.forEach((item, i) => {
      const id = item && typeof item.id === 'string' ? item.id : null;
      if (!id) { out.push(`${half}[${i}]: missing id`); return; }
      if (seen.has(id)) out.push(`${half}[${i}]: ${id} is used twice in this day`);
      seen.add(id);
      const s = songsById.get(id);
      if (!s) { out.push(`${half}[${i}]: ${id} is not in songs.json`); return; }
      if (!s.previewUrl) out.push(`${half}[${i}]: ${id} has no clip`);
      if (item.check !== checkText(s)) out.push(`${half}[${i}]: ${id} check text no longer matches the song (fixed or changed since the day was made)`);
    });
  }
  return out;
}

/**
 * Check a run of days together: each file by itself, plus numbers going up by 1 a day with no gaps, and no song used in
 * two days. `known` is days already uploaded ([{ date, number, ids }]) so new days line up with them.
 */
export function checkDays(files, songsById, known = []) {
  const problems = [];
  for (const f of files) {
    if (f.error) problems.push(`${f.file}: ${f.error}`);
    else for (const p of checkDay(f.file, f.day, songsById)) problems.push(`${f.file}: ${p}`);
  }
  const byDate = new Map(known.map((k) => [k.date, k]));
  for (const f of files) if (!f.error) byDate.set(f.date, { date: f.date, number: f.day.number, ids: [...(f.day.blitz ?? []), ...(f.day.closestYear ?? [])].map((x) => x?.id) });
  const all = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (let i = 1; i < all.length; i++) {
    const a = all[i - 1], b = all[i];
    if (addDays(a.date, 1) !== b.date) problems.push(`gap: no day between ${a.date} and ${b.date}`);
    else if (b.number !== a.number + 1) problems.push(`${b.date}: number ${b.number} should be ${a.number + 1} (one more than ${a.date})`);
  }
  const usedOn = new Map();
  for (const d of all) for (const id of d.ids) {
    if (usedOn.has(id) && usedOn.get(id) !== d.date) problems.push(`${id} is used on both ${usedOn.get(id)} and ${d.date}`);
    else usedOn.set(id, d.date);
  }
  return problems;
}
