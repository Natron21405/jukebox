import { CONFIG } from './config';
import { editDistance } from './matcher';
import { normalizeTitle } from './titleMatcher';
import type { Song } from './types';

/**
 * The names phones suggest while a player types (Blitz, Snippet): every artist and every title in the song bank, most
 * popular first. It holds no years and no link between a title and its artist, and it lists the whole bank, not the
 * songs in this game, so it gives nothing away. Built at build time into names.json (vite.config.ts).
 */
export interface NameIndex {
  /** Main artists, most songs in the bank first. */
  artists: string[];
  /** Song titles (one entry per distinct title), most popular first. */
  titles: string[];
}

const byCountThenName = (a: [string, number], b: [string, number]) => b[1] - a[1] || a[0].localeCompare(b[0]);

/** Pure: the suggestion lists for a song bank. */
export function buildNameIndex(songs: ReadonlyArray<Pick<Song, 'title' | 'artists' | 'pop'>>): NameIndex {
  const artists = new Map<string, [string, number]>();
  const titles = new Map<string, [string, number]>();
  for (const s of songs) {
    for (const a of s.artists) {
      const k = normalizeTitle(a);
      if (!k) continue;
      const cur = artists.get(k);
      artists.set(k, cur ? [cur[0], cur[1] + 1] : [a, 1]);
    }
    const k = normalizeTitle(s.title);
    if (!k) continue;
    const pop = s.pop ?? 0;
    const cur = titles.get(k);
    if (!cur || pop > cur[1]) titles.set(k, [cur?.[0] ?? s.title, pop]);
  }
  return {
    artists: [...artists.values()].sort(byCountThenName).map((x) => x[0]),
    titles: [...titles.values()].sort(byCountThenName).map((x) => x[0]),
  };
}

interface Entry { display: string; norm: string; words: string[]; compact: string }

/** A list ready for fast lookups as the player types (normalised once). */
export class Suggester {
  private readonly entries: Entry[];
  constructor(names: readonly string[]) {
    this.entries = names.map((display) => {
      const norm = normalizeTitle(display);
      return { display, norm, words: norm.split(' '), compact: norm.replace(/ /g, '') };
    });
  }

  /**
   * Up to `limit` names for what has been typed, in three groups, popularity order inside each:
   * 1. the name starts with it ("que" finds Queen), 2. a later word starts with it ("zep" finds Led Zeppelin),
   * 3. from fuzzyFromLetters letters on, the start of the name or of a later word is one letter off ("beyonse").
   * Accents, punctuation, case and a leading "The" are ignored.
   */
  /** The name that is exactly what was typed (ignoring accents, punctuation, case and a leading "The"), most popular first, or null. */
  exact(typed: string): string | null {
    const q = normalizeTitle(typed);
    if (!q) return null;
    const qc = q.replace(/ /g, '');
    const e = this.entries.find((x) => x.norm === q) ?? this.entries.find((x) => x.compact === qc);
    return e ? e.display : null;
  }

  suggest(typed: string, limit: number = CONFIG.guessing.suggestions): string[] {
    const q = normalizeTitle(typed);
    if (!q) return [];
    const qc = q.replace(/ /g, '');
    const out: string[] = [];
    const seen = new Set<number>();
    const take = (test: (e: Entry) => boolean) => {
      for (let i = 0; i < this.entries.length && out.length < limit; i++) {
        if (seen.has(i)) continue;
        if (test(this.entries[i])) { seen.add(i); out.push(this.entries[i].display); }
      }
    };
    take((e) => e.norm.startsWith(q) || e.compact.startsWith(qc));
    if (out.length < limit) take((e) => laterWordStarts(e.words, q));
    if (out.length < limit && qc.length >= CONFIG.guessing.fuzzyFromLetters) {
      take((e) => fuzzyStart(e.compact, qc) || e.words.slice(1).some((_, i) => fuzzyStart(e.words.slice(i + 1).join(''), qc)));
    }
    return out;
  }
}

function laterWordStarts(words: readonly string[], q: string): boolean {
  for (let i = 1; i < words.length; i++) {
    if (words.slice(i).join(' ').startsWith(q)) return true;
  }
  return false;
}

/** Is the start of `name` one edit away from `q`? Compares q against name prefixes one letter shorter, equal and longer. */
function fuzzyStart(name: string, q: string): boolean {
  for (const len of [q.length - 1, q.length, q.length + 1]) {
    if (len <= 0 || len > name.length) continue;
    if (editDistance(name.slice(0, len), q) <= 1) return true;
  }
  return false;
}
