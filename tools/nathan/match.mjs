// Nathan's playlist: which Apple track is the same recording as a playlist row. The same recording has the same length
// on every album it is on, so a match needs the title, the artist, the kind of version (remix, acoustic, live...) and
// the length to agree. Pure functions.
export const nm = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\$/g, 's').replace(/&/g, ' and ')
  .replace(/[’'`‘]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const FEAT = /[([]\s*(feat|ft|featuring|with)\b[^)\]]*[)\]]/gi;
/** The title without anything in brackets. */
export const core = (t) => nm(String(t).replace(/[([].*?[)\]]/g, '')) || nm(t) || String(t).trim();
const VERSION = /\b(remix|mix|live|acoustic|unplugged|instrumental|demo|karaoke|sped up|slowed|a cappella|acapella|cover|tribute|edit|version|reprise|mono|stereo|commentary|re ?recorded|taylors version|radio|extended|clean|dub|spanish|english|spanglish)\b/g;
export const versionWords = (t) => [...new Set(nm(String(t).replace(FEAT, '')).match(VERSION) ?? [])].sort().join(' ');
const words = (a) => new Set(nm(a).split(' ').filter((w) => w && !['the', 'and', 'feat', 'x'].includes(w)));
export const firstArtist = (a) => (/^earth, wind/i.test(a) ? 'Earth, Wind & Fire' : /^macklemore & ryan/i.test(a) ? 'Macklemore & Ryan Lewis' : a.split(/,| & | and (?=Kanye)| x |\(/)[0].trim());

export const sameArtist = (row, name) => {
  const all = words(row.artist), first = words(firstArtist(row.artist)), b = words(name);
  if (nm(name) === nm(row.artist) || [...first].every((w) => b.has(w))) return true;
  const both = [...all].filter((w) => b.has(w)).length;
  return both > 0 && both >= Math.min(all.size, b.size) * 0.5;
};

export function compare(row, r) {
  return {
    gap: Math.round(Math.abs((r.trackTimeMillis ?? 0) / 1000 - row.seconds) * 10) / 10,
    album: nm(r.collectionName) === nm(row.album),
    title: nm(String(r.trackName).replace(FEAT, '')) === nm(row.name.replace(FEAT, '')),
    version: versionWords(r.trackName) === versionWords(row.name),
  };
}
export const isClean = (r) => r.trackExplicitness === 'cleaned';
export const MAX_GAP_S = 2.5;
export const isSame = (c) => c.gap <= MAX_GAP_S && c.version;

/** The rows' Apple candidates, best first. `byCore`: every known track by core title. */
export function candidates(row, byCore) {
  const list = (byCore.get(core(row.name)) ?? []).filter((r) => sameArtist(row, r.artistName)).map((r) => ({ r, ...compare(row, r) }));
  const rank = (c) => [!isSame(c), c.gap > MAX_GAP_S, !c.version, !c.r.previewUrl, isClean(c.r) !== /clean/i.test(row.album), !c.album, !c.title, c.gap, c.r.releaseDate ?? '9'];
  return list.sort((a, b) => {
    const x = rank(a), y = rank(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return 0;
  });
}
export const byCoreTitle = (tracks) => {
  const m = new Map();
  for (const r of tracks) { const k = core(r.trackName); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
};
/** The right version too: the clean edit only counts when the playlist has the clean one. */
export const final = (row, list) => settled(list) && isClean(list[0].r) === /clean/i.test(row.album);
export const settled = (list) => list.length > 0 && isSame(list[0]) && !!list[0].r.previewUrl;
