import type { Song } from '../../logic/types';

/** Made-up songs for turn-based tests (never real ones). Years run 1960 to 2019, one per year. */
export function fakeTurnSongs(n = 60): Song[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `test-${String(i).padStart(3, '0')}`,
    title: `Paper Lantern ${i}`,
    artists: [`The Fake Band ${i}`],
    featuredArtists: [],
    year: 1960 + (i % 60),
    previewUrl: `https://example.invalid/clip/${i}.m4a`,
    genres: ['pop'],
    pop: (i % 10) / 10,
  }));
}
