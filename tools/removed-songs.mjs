// Internal list of songs that must never be in the game (tools/removed-songs.json).
// Prints nothing about song details. Used by finalize-songs.mjs and by a test.
import fs from 'node:fs';

const LIST = new URL('./removed-songs.json', import.meta.url);

/** Lowercase, letters and digits only, single spaces. */
export function normalizeTitle(title) {
  return String(title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function loadRemovedTitles() {
  return new Set(JSON.parse(fs.readFileSync(LIST, 'utf8')).titles.map(normalizeTitle));
}

export function isRemoved(song, removed = loadRemovedTitles()) {
  return removed.has(normalizeTitle(song.title));
}
