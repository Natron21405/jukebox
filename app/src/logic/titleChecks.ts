import { CONFIG } from './config';
import { mainPartOf, matchTitleDetail, normalizeTitle } from './titleMatcher';
import type { Song } from './types';

/**
 * The two song-bank fields the title checker reads, worked out for the whole bank (pure; tools/title-checks.mjs writes
 * them into songs.json, and a test fails when they are out of date):
 * - titleAliases: other names a song is known by, from tools/title-aliases.json ({ id: [names] }). An alias that is
 *   exactly another song's title (or its main part) is left out, so it can never name the wrong song.
 * - titleDecoys: every other name in the bank (titles, their main parts, aliases) that would match this song only by a
 *   typo or a left-out word. Typing one of those names that other song, so the checker refuses it.
 */

type TitleSong = Pick<Song, 'id' | 'title' | 'titleAliases' | 'titleDecoys'>;

const compact = (s: string) => normalizeTitle(s).replace(/ /g, '');

/** Every name a player could type for some song: titles, their main parts, and the given aliases. */
function bankNames(songs: readonly TitleSong[], aliases: Readonly<Record<string, readonly string[]>>): Map<string, string> {
  const out = new Map<string, string>(); // compact -> one display form
  const add = (n: string) => { const c = compact(n); if (c && !out.has(c)) out.set(c, n); };
  for (const s of songs) {
    add(s.title);
    const main = mainPartOf(s.title);
    if (main) add(main);
    for (const a of aliases[s.id] ?? []) add(a);
  }
  return out;
}

/** Could `a` be within the title typo allowance of `b`? (Banded edit distance with an early exit; a screen only.) */
function near(a: string, b: string): boolean {
  const k = Math.max(...CONFIG.matcher.titleEditsByLength.map((r) => r.maxEdits));
  if (Math.abs(a.length - b.length) > k) return false;
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > k + 1) return false; // +1: an adjacent swap counts 1 in the real check, 2 here
    [prev, cur] = [cur, prev];
  }
  return prev[b.length] <= k + 1;
}

export interface TitleChecksResult<T> {
  songs: T[];
  /** Aliases left out because they are exactly another song's title. */
  droppedAliases: number;
}

export function withTitleChecks<T extends TitleSong>(songs: readonly T[], aliases: Readonly<Record<string, readonly string[]>>): TitleChecksResult<T> {
  // Exact names of each song (title, main part): an alias equal to another song's exact name is dropped.
  const exactOwner = new Map<string, Set<string>>();
  for (const s of songs) {
    for (const n of [s.title, mainPartOf(s.title)]) {
      if (!n) continue;
      const c = compact(n);
      if (!exactOwner.has(c)) exactOwner.set(c, new Set());
      exactOwner.get(c)!.add(s.id);
    }
  }
  let droppedAliases = 0;
  const kept: Record<string, string[]> = {};
  for (const s of songs) {
    const list = (aliases[s.id] ?? []).filter((a) => {
      const owners = exactOwner.get(compact(a));
      const clash = !!owners && [...owners].some((id) => id !== s.id);
      if (clash) droppedAliases++;
      return !clash && compact(a) !== '';
    });
    if (list.length) kept[s.id] = list;
  }

  const names = [...bankNames(songs, kept).entries()];
  const byLen = new Map<number, Array<[string, string]>>();
  for (const e of names) {
    const l = e[0].length;
    if (!byLen.has(l)) byLen.set(l, []);
    byLen.get(l)!.push(e);
  }

  const mainOf = new Map(names.map(([c, display]) => {
    const m = mainPartOf(display);
    return [c, m ? compact(m) : c] as const;
  }));
  // Names with a bracket part, by the length of their main part (a guess's main part is compared too).
  const byMainLen = new Map<number, Array<[string, string]>>();
  for (const [c, display] of names) {
    const m = mainOf.get(c)!;
    if (m === c) continue;
    if (!byMainLen.has(m.length)) byMainLen.set(m.length, []);
    byMainLen.get(m.length)!.push([c, display]);
  }
  const out = songs.map((s) => {
    const info = { title: s.title, titleAliases: kept[s.id] };
    const ownNames = [s.title, mainPartOf(s.title), ...(kept[s.id] ?? [])].filter((x): x is string => !!x);
    const own = new Set(ownNames.map(compact));
    // Quick screen: the forms a guess is compared with (each name, and each with one small word left out).
    const forms = ownNames.flatMap((n) => {
      const w = normalizeTitle(n).split(' ');
      const drops = w.length >= 3 ? w.map((x, i) => (CONFIG.matcher.titleFillerWords.includes(x) ? w.filter((_, j) => j !== i).join('') : '')).filter(Boolean) : [];
      return [w.join(''), ...drops];
    });
    const k = Math.max(...CONFIG.matcher.titleEditsByLength.map((r) => r.maxEdits));
    const maybe = new Map<string, string>();
    for (const f of forms) {
      for (let l = Math.max(1, f.length - k); l <= f.length + k; l++) {
        for (const [c, display] of byLen.get(l) ?? []) if (!maybe.has(c) && !own.has(c) && near(c, f)) maybe.set(c, display);
        for (const [c, display] of byMainLen.get(l) ?? []) if (!maybe.has(c) && !own.has(c) && near(mainOf.get(c)!, f)) maybe.set(c, display);
      }
    }
    const decoys: string[] = [];
    for (const [c, display] of maybe) {
      const d = matchTitleDetail(display, info);
      if (d.matched && d.fuzzy) decoys.push(c);
    }
    const next: T = { ...s };
    delete next.titleAliases;
    delete next.titleDecoys;
    if (kept[s.id]) next.titleAliases = kept[s.id];
    if (decoys.length) next.titleDecoys = decoys.sort();
    return next;
  });
  return { songs: out, droppedAliases };
}
