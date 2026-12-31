// Is an Apple track the recording people know, for one song of the bank? Pure functions, no network.
// Used by tools/check-recordings.mjs (every song must pass before it can be in songs.json) and by tests.
//
// Three things must agree: the artist (whole credited names, so "Drake" is not "Pete Drake"), the version named after the
// title (every bracket or dash part must be known to be harmless; "(Low Sunday Radio)" is not), and the length, against
// the best-known releases on a second music service (a remix or re-recording is almost never the same length).

export const LIMITS = {
  lengthGapS: 6,      // same recording on another album: fades and remasters differ by a few seconds
  knownShare: 0.15,   // a reference counts when it is at least this popular next to the most popular one
};

const fold = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\$/g, 's').replace(/[’'`‘"“”]/g, '').replace(/&/g, ' and ');
export const plain = (s) => fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const noThe = (s) => plain(s).replace(/^the /, '');

/** Credited names in an artist line, whole and split ("A, B & C" -> the line, A, B, C). */
export function credits(line) {
  const parts = fold(line).split(/\s*(?:,|;|\/|\+|\band\b|\bwith\b|\bfeat\b\.?|\bfeaturing\b|\bft\b\.?|\bx\b|\bvs\b\.?|\bduet\b)\s*/);
  return [line, ...parts].map(noThe).filter(Boolean);
}
const names = (song) => new Set([...song.artists, ...(song.artistAliases ?? []), ...(song.featuredArtists ?? [])].flatMap(credits));
export const sameArtist = (song, artistName) => { const mine = names(song); return credits(artistName).some((n) => mine.has(n)); };

/** The title without brackets, and without a " - Something" ending. */
export const coreTitle = (t) => plain(String(t).replace(/[([][^)\]]*[)\]]?/g, ' ').replace(/\s[-–—]\s.*$/, '')) || plain(t);

export const looseTitle = (t) => loose(coreTitle(t));
const loose = (t) => t.replace(/\b(the|a|and)\b/g, '').replace(/ /g, '');
/** The same song name: brackets, small words and spacing do not count. */
export const sameTitle = (a, b) => loose(coreTitle(a)) === loose(coreTitle(b)) || loose(plain(a)) === loose(plain(b))
  || loose(coreTitle(a)) === loose(plain(b)) || loose(plain(a)) === loose(coreTitle(b));

/** The parts named after a title: every bracket, and what follows " - ". */
export function titleParts(t) {
  const s = String(t);
  const out = [...s.matchAll(/[([]([^()[\]]*(?:\([^()]*\)[^()[\]]*)*)[)\]]/g)].map((m) => m[1]);
  const dash = s.replace(/[([][^)\]]*[)\]]/g, ' ').match(/\s[-–—]\s(.*)$/);
  if (dash) out.push(dash[1]);
  return out.flatMap((p) => p.split(/\s*[/;]\s*|\)\s*\(/)).map((p) => p.trim()).filter(Boolean);
}

// Words that make another recording, wherever they stand.
const OTHER = /\b(refix|(?!re)\w+mix|remix|remixed|rmx|mix|mixes|club|dub|extended|live|unplugged|acoustic|karaoke|tribute|cover|instrumental|a ?cappella|demo|rehearsal|medley|mashup|megamix|bootleg|re ?record(ed|ing)?|rerecorded|taylors version|sped|slowed|nightcore|reverb|orchestral|symphonic|lullaby|reimagined|revisited|stripped|session|sessions|commentary|originally performed|made famous|in the style of|cypher|greatest hits version|workout|12|spanish|english|french|italian|german|spanglish|version francaise|interlude|reprise|skit)\b/;
// Harmless parts, word by word: the same recording, trimmed, cleaned or remastered.
const SAFE = /^(the|original|main|standard|regular|single|singles|album|lp|ep|45|7|7 inch|inch|mono|stereo|radio|edit|edited|edition|version|versions|mix|mixed|remaster|remastered|re mastered|digital|digitally|clean|explicit|amended|censored|dirty|uk|us|usa|short|long|full|length|bonus|track|deluxe|expanded|anniversary|remasterise|master|recording|pt|part|1|i|audio|\d{4}|\d{1,2}(st|nd|rd|th)|from|in|a)$/;

/** Why a named version is not the known recording, or null when it is harmless. */
export function badVersion(songTitle, trackName) {
  const own = plain(songTitle);
  for (const part of titleParts(trackName)) {
    const p = plain(part);
    if (!p || ` ${own} `.includes(` ${p} `)) continue;                       // part of the song's own name
    if (/^(feat|ft|featuring|with|duet with|prod|produced by)\b/.test(p)) continue;
    if (/^(theme |love theme |music |main title )?(from|inspired by|as heard)\b/.test(p) && !OTHER.test(p)) continue; // from a film or show
    const ws = p.split(' ');
    const safe = ws.every((w) => SAFE.test(w));
    if (safe && !/\b(mix|mixed)\b/.test(p)) continue;
    if (safe && /^(the )?(original )?(single|album|lp|7|7 inch|radio|mono|stereo|main|original|\d{4}|us|uk)( \w+)* mix( \d{4})?$/.test(p)) continue; // the 7" or radio mix is the hit
    if (OTHER.test(p) || /\b(version|edit|radio|mix|vocal)\b/.test(p)) return p;    // "Low Sunday Up On It Radio"
  }
  return null;
}
/** A bracket the best-known releases do not have ("Glamour Jump Cut", "en Espanol"): perhaps harmless, but not proven. */
export function oddPart(song, trackName, refTitles) {
  const seen = ` ${[song.title, ...refTitles].map(plain).join(' | ')} `;
  for (const part of titleParts(trackName)) {
    const p = plain(part);
    if (!p || seen.includes(` ${p} `) || /^(feat|ft|featuring|with|duet with|prod|produced by)\b/.test(p) || /(^| )(from|inspired by|as heard)\b/.test(p)) continue;
    if (!p.split(' ').every((w) => SAFE.test(w))) return p;
  }
  return null;
}
const trimmed = (trackName) => titleParts(trackName).some((p) => /\b(edit|edited|radio|single|short|7|45|version|mix|amended)\b/.test(plain(p)));
const badAlbum = (album) => /\b(karaoke|tribute|re ?recorded|rerecorded|made famous|in the style of|live (at|from|in|on)|unplugged|lullaby|workout|remixes|drews famous|party hits|hit crew)\b/.exec(plain(album))?.[0] ?? null;

/** References worth trusting, most popular first: the right artist, title and version, and not far less known than the top one. */
function known(song, refs) {
  const ok = (refs ?? []).filter((r) => r.seconds > 0 && sameTitle(song.title, r.title) && sameArtist(song, r.artist)
    && !badVersion(song.title, `${r.title} ${r.version && !r.title.includes(r.version) ? r.version : ''}`) && !badAlbum(r.album));
  const top = Math.max(0, ...ok.map((r) => r.rank ?? 0));
  return ok.filter((r) => (r.rank ?? 0) >= top * LIMITS.knownShare).sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0));
}
export const knownLengths = (song, refs) => known(song, refs).map((r) => r.seconds);

/**
 * What is wrong with this Apple track for this song: [] when nothing is.
 * track: { name, artist, album, seconds }; refs: [{ title, version, artist, album, seconds, rank }]
 * 'unknown length' is a note, not a failure on its own: the second service does not have the song.
 */
export function problems(song, track, refs) {
  const out = [];
  if (!sameArtist(song, track.artist)) out.push('artist');
  if (!sameTitle(song.title, track.name)) out.push('title');
  const v = badVersion(song.title, track.name);
  if (v) out.push(`version: ${v}`);
  const odd = v ? null : oddPart(song, track.name, known(song, refs).filter((r, i, all) => (r.rank ?? 0) >= (all[0].rank ?? 0) * 0.6).map((r) => r.title));
  if (odd) out.push(`name: ${odd}`);
  // A bank title that names its own mix ("... (Bayside Boys Mix)") needs that mix.
  const wanted = titleParts(song.title).map(plain).find((p) => /\b(mix|remix|version|edit)\b/.test(p));
  if (wanted && !plain(track.name).includes(wanted)) out.push(`not the ${wanted}`);
  const a = badAlbum(track.album);
  if (a && !plain(song.title).includes(a)) out.push(`album: ${a}`);
  const lengths = knownLengths(song, refs);
  if (!lengths.length) out.push('unknown length');
  else if (!lengths.some((s) => Math.abs(s - track.seconds) <= LIMITS.lengthGapS)
    && !(trimmed(track.name) && track.seconds < Math.max(...lengths))) out.push(`length: ${Math.round(track.seconds)} not ${[...new Set(lengths)].slice(0, 3).join('/')}`);
  return out;
}
export const isOriginal = (list) => list.every((p) => p === 'unknown length');
