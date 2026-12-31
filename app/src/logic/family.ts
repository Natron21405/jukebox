/**
 * The song banks a room can play from, besides the usual one (app/public/songs.json):
 *
 * - Family: a hidden small bank of the bands Nathan's family listens to (family-songs.json, built by
 *   tools/family/build.mjs). Off unless the host opened #/host/family.
 * - Nathan: Nathan's whole playlist (nathan-songs.json, built by tools/nathan/build.mjs), for games hosted from the
 *   /nathan version of the site.
 *
 * The page writes `songs: 'family' | 'nathan'` into that one room's settings, which then stay with the room (Play again,
 * Change settings), so phones know the bank whichever address they joined from. Every screen looks the same as a normal
 * game; only the songs differ.
 */
export type SongBank = 'main' | 'family' | 'nathan';

export function songBankOf(settings: Record<string, unknown> | null | undefined): SongBank {
  return settings?.songs === 'family' ? 'family' : settings?.songs === 'nathan' ? 'nathan' : 'main';
}

/** The settings that make a room play a bank (nothing for the usual one). */
export const bankSettings = (bank: SongBank): { songs?: SongBank } => (bank === 'main' ? {} : { songs: bank });
