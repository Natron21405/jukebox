/** Song record as in app/public/songs.json (plan/06-song-data.md). */
export interface Song {
  id: string;
  title: string;
  /** Main artists. Any one is a correct guess. */
  artists: string[];
  /** Shown on reveal only; never accepted as a guess. */
  featuredArtists: string[];
  artistAliases?: string[];
  /** Well-known short names for the title (Blitz/Snippet title checker). Optional, filled only when needed. */
  titleAliases?: string[];
  year: number;
  itunesTrackId?: number;
  previewUrl?: string;
  artworkUrl?: string;
  /** Major genres (songMix.ts GENRES keys). A song between genres lists each. */
  genres?: string[];
  /** Popularity within its decade, 0 to 1 (1 = biggest hit). */
  pop?: number;
}
