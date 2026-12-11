/** Song record as in app/public/songs.json (plan/06-song-data.md). */
export interface Song {
  id: string;
  title: string;
  /** Main artists. Any one is a correct guess. */
  artists: string[];
  /** Shown on reveal only; never accepted as a guess. */
  featuredArtists: string[];
  artistAliases?: string[];
  /** Well-known other names for the title (Blitz/Snippet title checker), from tools/title-aliases.json. */
  titleAliases?: string[];
  /** Other bank names that only match this title by a typo: never a typo for it (tools/title-checks.mjs). */
  titleDecoys?: string[];
  year: number;
  itunesTrackId?: number;
  previewUrl?: string;
  artworkUrl?: string;
  /** Major genres (songMix.ts GENRES keys). A song between genres lists each. */
  genres?: string[];
  /** Popularity within its decade, 0 to 1 (1 = biggest hit). */
  pop?: number;
}
