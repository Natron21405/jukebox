/**
 * Family songs: a hidden way to play every game with a small bank of the bands Nathan's family listens to
 * (app/public/family-songs.json, built by tools/family/build.mjs) in place of the usual song bank.
 *
 * Off unless the host opened #/host/family: that writes `songs: 'family'` into that one room's settings, which then
 * stay with the room (Play again, Change settings). Every screen looks the same as a normal game; only the songs differ.
 */
export function familyOf(settings: Record<string, unknown> | null | undefined): boolean {
  return settings?.songs === 'family';
}

export const FAMILY_SETTINGS = { songs: 'family' } as const;
