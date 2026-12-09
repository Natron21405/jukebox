import { allowedEdits, editDistance, normalizeName } from './matcher';

/** What the title checker needs from a song. */
export interface TitleInfo {
  title: string;
  /** Well-known short names the song also goes by (optional song-bank field, filled only when needed). */
  titleAliases?: readonly string[];
}

export type TitleMatchKind = 'exact' | 'typo' | 'alias' | 'main-part';
export interface TitleMatch { matched: boolean; kind: TitleMatchKind | null }

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
];

/** normalizeName, plus small numbers written as words ("2" and "two" are the same) and "n" for "and" ("Rock n Roll"). */
export function normalizeTitle(input: string): string {
  return normalizeName(input)
    .split(' ')
    .map((w) => {
      if (/^\d+$/.test(w) && Number(w) <= 20) return NUMBER_WORDS[Number(w)];
      if (w === 'n') return 'and';
      return w;
    })
    .join(' ');
}

/**
 * The main part of a title, without a bracketed part or a " - ..." tail ("Song (Remastered)", "Song - Live").
 * Returns null when there is nothing to drop.
 */
export function mainPartOf(title: string): string | null {
  const main = title
    .replace(/\s*[([{][^)\]}]*[)\]}]\s*/g, ' ')
    .replace(/\s+[-–—]\s+.*$/, '')
    .trim();
  return main && main !== title.trim() ? main : null;
}

function compareTitles(guess: string, target: string): 'exact' | 'typo' | null {
  const g = guess.replace(/ /g, '');
  const t = target.replace(/ /g, '');
  if (!g || !t) return null;
  if (g === t) return 'exact';
  // Only part of a multi-word title is not a typo ("Sweet Child" for a longer title).
  const gw = guess.split(' ');
  const tw = target.split(' ');
  if (gw.length < tw.length && gw.every((w) => tw.includes(w))) return null;
  const max = allowedEdits(t.length);
  if (max > 0 && Math.abs(g.length - t.length) <= max && editDistance(g, t) <= max) return 'typo';
  return null;
}

/**
 * Does the typed guess name this song's title? Forgiving like the artist matcher: case, accents, punctuation, a
 * leading "The", "&"/"and", "2"/"two" and small typos (scaled to length) are ignored. A bracketed part or a " - ..."
 * tail is optional: the main part alone counts, and so does the whole title.
 */
export function matchTitle(guess: string, info: TitleInfo): TitleMatch {
  const g = normalizeTitle(guess);
  if (!g) return { matched: false, kind: null };
  const whole = compareTitles(g, normalizeTitle(info.title));
  if (whole) return { matched: true, kind: whole };
  // The bracket part dropped from both sides ("Song (Live)" typed for "Song (Remastered)" still names the song).
  const main = mainPartOf(info.title);
  if (main) {
    const gMain = mainPartOf(guess);
    if (compareTitles(gMain ? normalizeTitle(gMain) : g, normalizeTitle(main))) return { matched: true, kind: 'main-part' };
  }
  for (const a of info.titleAliases ?? []) {
    if (compareTitles(g, normalizeTitle(a))) return { matched: true, kind: 'alias' };
  }
  return { matched: false, kind: null };
}

export function isTitleMatch(guess: string, info: TitleInfo): boolean {
  return matchTitle(guess, info).matched;
}
