// Genre and popularity choices for a game. Stored in the room settings as `genres` (list of keys) and `popularity`.
// Songs carry optional `genres` (several allowed: a song between two genres counts in both) and `pop`
// (0 to 1, how popular it is compared with other songs of its decade; 1 is the biggest hit).
import { CONFIG } from './config';
import { randomIndex, type Rng } from './rng';

export const GENRES = [
  { key: 'pop', label: 'Pop' },
  { key: 'rock', label: 'Rock' },
  { key: 'hiphop', label: 'Hip-hop' },
  { key: 'rnb', label: 'R&B & Soul' },
  { key: 'country', label: 'Country' },
  { key: 'dance', label: 'Dance' },
  { key: 'alternative', label: 'Alternative' },
  { key: 'other', label: 'Other' },
] as const;

export type Genre = (typeof GENRES)[number]['key'];
export const ALL_GENRES: readonly Genre[] = GENRES.map((g) => g.key);
export const genreLabel = (g: Genre): string => GENRES.find((x) => x.key === g)?.label ?? g;

export type Popularity = 'hits' | 'everything' | 'deep';
export const POPULARITY_LABELS: Record<Popularity, string> = {
  hits: 'Hits',
  everything: 'Everything',
  deep: 'Deep cuts',
};
export const POPULARITY_NOTES: Record<Popularity, string> = {
  hits: 'Only the best-known 30% of each decade’s songs in the game.',
  everything: 'Every song is equally likely.',
  deep: 'Only the least-known 30% of each decade’s songs in the game.',
};
const POPULARITY_ORDER: readonly Popularity[] = ['hits', 'everything', 'deep'];

export interface MixSong {
  year: number;
  genres?: readonly string[];
  pop?: number;
}

/** The genres chosen in a room's settings. Missing or unusable means every genre; the list is never empty. */
export function chosenGenres(settings: Record<string, unknown> | null | undefined): Genre[] {
  const raw = settings?.genres;
  if (!Array.isArray(raw)) return [...ALL_GENRES];
  const ok = ALL_GENRES.filter((g) => raw.includes(g));
  return ok.length > 0 ? ok : [...ALL_GENRES];
}

/** Turn one genre on or off. The last chosen genre cannot be turned off. */
export function toggleGenre(chosen: readonly Genre[], genre: Genre): Genre[] {
  if (!ALL_GENRES.includes(genre)) return [...chosen];
  if (!chosen.includes(genre)) return ALL_GENRES.filter((g) => g === genre || chosen.includes(g));
  if (chosen.length <= 1) return [...chosen];
  return chosen.filter((g) => g !== genre);
}

/** The chosen genres in a few characters, for the lobby: "All", "Rock", "Pop · Rock", or "4 genres". */
export function genresSummary(chosen: readonly Genre[]): string {
  if (chosen.length === 0 || chosen.length === ALL_GENRES.length) return 'All';
  if (chosen.length <= 2) return chosen.map(genreLabel).join(' · ');
  return `${chosen.length} genres`;
}

/** The popularity setting in a room's settings. Missing means Everything (every song equally likely). */
export function chosenPopularity(settings: Record<string, unknown> | null | undefined): Popularity {
  const raw = settings?.popularity;
  return POPULARITY_ORDER.includes(raw as Popularity) ? (raw as Popularity) : 'everything';
}

/**
 * Does the song pool have genre or popularity data yet? The setup screen only offers a choice when most songs
 * have it, so a game is never limited to a handful of tagged songs.
 */
export function mixDataReady(pool: readonly MixSong[]): { genres: boolean; popularity: boolean } {
  if (pool.length === 0) return { genres: false, popularity: false };
  const need = pool.length * CONFIG.songMix.minTaggedShare;
  const tagged = pool.filter((s) => (s.genres?.length ?? 0) > 0).length;
  const scored = pool.filter((s) => typeof s.pop === 'number').length;
  return { genres: tagged >= need, popularity: scored >= need };
}

/**
 * Does a song fit the chosen genres? With every genre on, every song fits (tagged or not).
 * Otherwise it must share at least one genre with the choice; an untagged song fits only "Other".
 */
export function fitsGenres(song: MixSong, chosen: readonly Genre[] | undefined): boolean {
  if (!chosen || chosen.length >= ALL_GENRES.length) return true;
  const g = song.genres && song.genres.length > 0 ? song.genres : ['other'];
  return g.some((x) => (chosen as readonly string[]).includes(x));
}

/** Does a song fit the popularity choice? Songs without a score fit Everything only. */
export function fitsPopularity(song: MixSong, p: Popularity | undefined): boolean {
  if (p === 'hits') return typeof song.pop === 'number' && song.pop >= CONFIG.songMix.hitsMinPop;
  if (p === 'deep') return typeof song.pop === 'number' && song.pop <= CONFIG.songMix.deepMaxPop;
  return true;
}

/** Pick one song: every song that fits is equally likely. */
export function pickSong<T>(songs: readonly T[], rng: Rng): T {
  return songs[randomIndex(rng, songs.length)];
}
