import { CONFIG } from './config';
import { nameWordForms } from './wordForms';

/** What the matcher needs from a song. Featured artists are neutral: naming one never helps or hurts. */
export interface ArtistInfo {
  artists: readonly string[];
  artistAliases?: readonly string[];
  /** Main artists that are bands/duos (surname rule off). "The ..." names and names containing "and" are always treated as groups. */
  groupArtists?: readonly string[];
  featuredArtists?: readonly string[];
}

export type MatchKind = 'exact' | 'typo' | 'alias' | 'surname';
/** Why a guess failed: it named something not on the song, only named featured artists, or named nothing recognisable. */
export type MatchReason = 'wrong-name' | 'featured-only' | 'no-match';
export interface MatchResult {
  matched: boolean;
  kind: MatchKind | null;
  reason: MatchReason | null;
  /** Parts of the guess that are not on the song at all (normalised text). Any of these fails the guess. */
  wrong: string[];
}

const NO: MatchResult = { matched: false, kind: null, reason: 'no-match', wrong: [] };

/** Lowercase, strip accents and punctuation, "&" = "and", drop a leading "the", collapse spaces. */
export function normalizeName(input: string): string {
  const s = input
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  // Words that count for others ("Mr" = "Mister", "twenty one" = "21"): see wordForms.ts.
  return (s ? nameWordForms(s.split(' ')).join(' ') : s).replace(/^the (?=.)/, '');
}

const compact = (s: string) => s.replace(/ /g, '');

/** Optimal string alignment distance (insert, delete, substitute, adjacent swap each cost 1). */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

export function allowedEdits(
  targetCompactLength: number, table: ReadonlyArray<{ minLength: number; maxEdits: number }> = CONFIG.matcher.editsByLength,
): number {
  let edits = 0;
  for (const row of table) {
    if (targetCompactLength >= row.minLength) edits = row.maxEdits;
  }
  return edits;
}

/** Compare two normalised names. Spaces are ignored, so "jay z" equals "jayz". */
function compareNames(guess: string, target: string): 'exact' | 'typo' | null {
  const g = compact(guess);
  const t = compact(target);
  if (!g || !t) return null;
  if (g === t) return 'exact';
  // Giving only part of a multi-word name ("lil nas" for "Lil Nas X") is not a typo.
  const gw = guess.split(' ');
  const tw = target.split(' ');
  if (gw.length < tw.length && gw.every((w) => tw.includes(w))) return null;
  const max = allowedEdits(t.length);
  if (max > 0 && Math.abs(g.length - t.length) <= max && editDistance(g, t) <= max) return 'typo';
  return null;
}

function isGroup(rawName: string, info: ArtistInfo): boolean {
  if (/^\s*the\s/i.test(rawName)) return true;
  const norm = normalizeName(rawName);
  if (norm.split(' ').includes('and')) return true;
  return (info.groupArtists ?? []).some((g) => normalizeName(g) === norm);
}

function surnameOf(rawName: string, info: ArtistInfo): string | null {
  if (isGroup(rawName, info)) return null;
  const words = normalizeName(rawName).split(' ');
  if (words.length < 2) return null;
  const last = words[words.length - 1];
  return last.length >= CONFIG.matcher.minSurnameLength ? last : null;
}

/** Words that join names in a guess ("A and B", "A feat. B", "A x B"). Known credits are claimed first, so a name that contains one still works. */
const JOINER_WORDS = new Set(['and', 'feat', 'featuring', 'ft', 'with', 'vs', 'versus', 'x']);
const BREAK = ',';

/** Split a guess into lowercase words, with "," standing for any of , / + ; (which separate names). */
function tokenize(raw: string): string[] {
  const s = raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[,/+;]/g, ' , ')
    .replace(/[^\p{L}\p{N},]+/gu, ' ')
    .trim();
  return s ? nameWordForms(s.split(' ')) : [];
}

/** The short names CONFIG.matcher.knownAs lists for this artist ("Kanye West" is also "Kanye"). */
const shortNames = (rawName: string): KnownName[] => Object.entries(CONFIG.matcher.knownAs)
  .filter(([full]) => normalizeName(full) === normalizeName(rawName))
  .flatMap(([, names]) => names.map((n) => ({ name: normalizeName(n), alias: true })));

interface KnownName { name: string; alias: boolean }
interface Hit { role: 'main' | 'featured'; kind: MatchKind }

/**
 * Does the typed guess count? The guess may name several artists ("A, B", "A & B", "A feat. C").
 * Rule: at least one main artist is named AND nothing is named that is not on the song.
 * Featured artists are neutral: they never help and never hurt. Credited names are claimed first
 * (longest first), so names that contain "&", "and", "," or "/" stay in one piece.
 */
export function matchArtist(guess: string, info: ArtistInfo): MatchResult {
  const words = tokenize(guess);
  if (!words.some((w) => w !== BREAK)) return NO;

  const mains: KnownName[] = [];
  for (const a of info.artists) {
    const n = normalizeName(a);
    if (n) mains.push({ name: n, alias: false }, ...shortNames(a));
  }
  if (info.artists.length > 1) mains.push({ name: normalizeName(info.artists.join(' and ')), alias: false });
  for (const a of info.artistAliases ?? []) {
    const n = normalizeName(a);
    if (n) mains.push({ name: n, alias: true });
  }
  // "Someone & the Somethings": the band leader's name alone counts too ("Someone"), and so does their surname.
  const leaderSurnames: string[] = [];
  for (const a of info.artists) {
    const m = /^(.+?) and the .+$/.exec(normalizeName(a));
    if (!m || compact(m[1]).length < 4) continue;
    mains.push({ name: m[1], alias: true });
    const words = m[1].split(' ');
    const last = words[words.length - 1];
    if (words.length >= 2 && last.length >= CONFIG.matcher.minSurnameLength) leaderSurnames.push(last);
  }
  const featured: KnownName[] = [];
  for (const a of info.featuredArtists ?? []) {
    const n = normalizeName(a);
    if (n) featured.push({ name: n, alias: false }, ...shortNames(a));
  }
  const mainSurnames = [...info.artists.map((a) => surnameOf(a, info)).filter((x): x is string => !!x), ...leaderSurnames];
  const featuredSurnames = (info.featuredArtists ?? []).map((a) => surnameOf(a, info)).filter((x): x is string => !!x);

  const find = (names: KnownName[], text: string): MatchKind | null => {
    for (const k of names) {
      const r = compareNames(text, k.name);
      if (r) return k.alias ? 'alias' : r;
    }
    return null;
  };

  const classify = (span: string[]): Hit | null => {
    if (span[span.length - 1] === BREAK) return null;
    const text = span.filter((w) => w !== BREAK).join(' ').replace(/^the (?=.)/, '');
    if (!text) return null;
    const m = find(mains, text);
    if (m) return { role: 'main', kind: m };
    const f = find(featured, text);
    if (f) return { role: 'featured', kind: f };
    if (!text.includes(' ')) {
      if (mainSurnames.some((s) => compareNames(text, s))) return { role: 'main', kind: 'surname' };
      if (featuredSurnames.some((s) => compareNames(text, s))) return { role: 'featured', kind: 'surname' };
    }
    return null;
  };

  const hits: Hit[] = [];
  const wrong: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) wrong.push(run.join(' '));
    run = [];
  };
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (w === BREAK) { flush(); i++; continue; }
    let claimed = false;
    for (let j = words.length; j > i; j--) {
      const hit = classify(words.slice(i, j));
      if (hit) { flush(); hits.push(hit); i = j; claimed = true; break; }
    }
    if (claimed) continue;
    if (JOINER_WORDS.has(w) || (w === 'the' && run.length === 0)) { flush(); i++; continue; }
    run.push(w);
    i++;
  }
  flush();

  const main = hits.find((h) => h.role === 'main');
  if (main && wrong.length === 0) return { matched: true, kind: main.kind, reason: null, wrong };
  const reason: MatchReason = wrong.length ? 'wrong-name' : hits.length ? 'featured-only' : 'no-match';
  return { matched: false, kind: null, reason, wrong };
}

export function isArtistMatch(guess: string, info: ArtistInfo): boolean {
  return matchArtist(guess, info).matched;
}
