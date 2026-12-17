import { CONFIG } from './config';
import { allowedEdits, editDistance, normalizeName } from './matcher';
import { titleWordForms } from './wordForms';

/** What the title checker needs from a song. */
export interface TitleInfo {
  title: string;
  /** Well-known other names the song also goes by (optional song-bank field, from tools/title-aliases.json). */
  titleAliases?: readonly string[];
  /**
   * Other names in the song bank that would only match this title by a typo or a left-out word (spaceless,
   * normalised; written by tools/title-checks.mjs). A guess that is exactly one of them names that other song, so it
   * does not count: "Kids" never counts for a song called "Kiss" when both are in the bank.
   */
  titleDecoys?: readonly string[];
}

export type TitleMatchKind = 'exact' | 'typo' | 'alias' | 'main-part';
export interface TitleMatch { matched: boolean; kind: TitleMatchKind | null }

/** normalizeName, plus the spoken forms of titles ("wanna" = "want to", "u" = "you", "n" = "and"; see wordForms.ts). */
export function normalizeTitle(input: string): string {
  const n = normalizeName(input);
  return n ? titleWordForms(n.split(' ')).join(' ') : n;
}

/**
 * A title made only of symbols (letters and digits none) normalises to nothing, so it is compared by its own characters:
 * spaces dropped, curly quotes made straight, full-width forms folded (NFKC).
 */
export function symbolKey(input: string): string {
  return input.normalize('NFKC').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, '');
}

/** normalizeTitle, or symbolKey for a name with no letters or digits (suggestion lists use it). */
export function titleKey(input: string): string {
  return normalizeTitle(input) || symbolKey(input);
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

const titleEdits = (len: number) => allowedEdits(len, CONFIG.matcher.titleEditsByLength);

function compareTitles(guess: string, target: string): 'exact' | 'typo' | null {
  const g = guess.replace(/ /g, '');
  const t = target.replace(/ /g, '');
  if (!g || !t) return null;
  if (g === t) return 'exact';
  const gw = guess.split(' ');
  const tw = target.split(' ');
  // One small word left out of a title of 3+ words ("Rock Around Clock"), with the usual typo room on what is left.
  if (tw.length >= 3 && gw.length === tw.length - 1) {
    for (let i = 0; i < tw.length; i++) {
      if (!CONFIG.matcher.titleFillerWords.includes(tw[i])) continue;
      const t2 = tw.filter((_, j) => j !== i).join('');
      if (g === t2 || (Math.abs(g.length - t2.length) <= titleEdits(t2.length) && editDistance(g, t2) <= titleEdits(t2.length))) return 'typo';
    }
  }
  // Only part of a multi-word title is not a typo ("Sweet Child" for a longer title).
  if (gw.length < tw.length && gw.every((w) => tw.includes(w))) return null;
  const max = titleEdits(t.length);
  if (max > 0 && Math.abs(g.length - t.length) <= max && editDistance(g, t) <= max) return 'typo';
  return null;
}

/** A title match before the decoy check, and whether it needed a typo or a left-out word (`fuzzy`). */
export interface TitleMatchDetail extends TitleMatch { fuzzy: boolean }

/** matchTitle without the decoy check (tools/title-checks.mjs uses it to find the decoys). */
export function matchTitleDetail(guess: string, info: Pick<TitleInfo, 'title' | 'titleAliases'>): TitleMatchDetail {
  const no: TitleMatchDetail = { matched: false, kind: null, fuzzy: false };
  // A symbols-only title: the guess must be the same symbols (no typo room, as one wrong symbol is a different name).
  const sym = symbolKey(guess);
  if (sym && !normalizeTitle(info.title) && sym === symbolKey(info.title)) return { matched: true, kind: 'exact', fuzzy: false };
  const g = normalizeTitle(guess);
  if (!g) return no;
  const whole = compareTitles(g, normalizeTitle(info.title));
  if (whole) return { matched: true, kind: whole, fuzzy: whole === 'typo' };
  // The bracket part dropped from both sides ("Song (Live)" typed for "Song (Remastered)" still names the song).
  const main = mainPartOf(info.title);
  if (main) {
    const gMain = mainPartOf(guess);
    const r = compareTitles(gMain ? normalizeTitle(gMain) : g, normalizeTitle(main));
    if (r) return { matched: true, kind: 'main-part', fuzzy: r === 'typo' };
  }
  for (const a of info.titleAliases ?? []) {
    const r = compareTitles(g, normalizeTitle(a));
    if (r) return { matched: true, kind: 'alias', fuzzy: r === 'typo' };
  }
  return no;
}

/**
 * Does the typed guess name this song's title? Forgiving like the artist matcher: case, accents, punctuation, a
 * leading "The", "&"/"and", "2"/"two" and small typos (scaled to length, one from 4 letters) are ignored, and one
 * small word (CONFIG.matcher.titleFillerWords) may be left out. A bracketed part or a " - ..." tail is optional: the
 * main part alone counts, and so does the whole title, and so does any of the song's titleAliases. A guess that only
 * matches by a typo or a left-out word but is exactly another name in the bank (titleDecoys) does not count.
 */
export function matchTitle(guess: string, info: TitleInfo): TitleMatch {
  const d = matchTitleDetail(guess, info);
  if (!d.matched) return { matched: false, kind: null };
  if (d.fuzzy && info.titleDecoys?.includes(normalizeTitle(guess).replace(/ /g, ''))) return { matched: false, kind: null };
  return { matched: true, kind: d.kind };
}

export function isTitleMatch(guess: string, info: TitleInfo): boolean {
  return matchTitle(guess, info).matched;
}
