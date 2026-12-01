import fs from 'node:fs';
// Finds duplicate songs in a songs array. Pure; prints nothing. Used by a test and by a one-off cleanup.
// tools/not-duplicates.json lists reviewed pairs ("id+id") that look alike but are different songs.
// Two songs are duplicates when they
//  1. stream the same preview clip (same recording), or
//  2. have the same title (ignoring bracketed text such as "(Remix)"), the same year, and share a word of
//     an artist credit (so "A" and "A & B" count, two unrelated songs that share a title do not).
const norm = (t) =>
  String(t).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const baseTitle = (t) => norm(String(t).replace(/\s*[(\[][^)\]]*[)\]]/g, ''));
const clipKey = (u) => String(u).split('?')[0].split('/').slice(-3).join('/');
const words = (s) =>
  new Set(s.artists.flatMap((a) => norm(a).split(' ')).filter((w) => w.length > 2 && w !== 'the' && w !== 'and'));
const sharesArtist = (x, y) => {
  const b = words(y);
  return [...words(x)].some((w) => b.has(w));
};
const ALLOWED = new Set(JSON.parse(fs.readFileSync(new URL('./not-duplicates.json', import.meta.url), 'utf8')).pairs);
const isAllowed = (x, y) => ALLOWED.has(`${x.id}+${y.id}`) || ALLOWED.has(`${y.id}+${x.id}`);
const idNum = (id) => +String(id).split('-').pop();

/** Returns groups (arrays of songs, best one to keep first: earliest year, then lowest id). Each song is in at most one group. */
export function findDuplicateGroups(songs) {
  const parent = new Map(songs.map((s) => [s.id, s.id]));
  const find = (i) => (parent.get(i) === i ? i : (parent.set(i, find(parent.get(i))), parent.get(i)));
  const join = (x, y) => parent.set(find(x.id), find(y.id));
  const byClip = new Map();
  const byTitleYear = new Map();
  for (const s of songs) {
    const c = clipKey(s.previewUrl);
    if (byClip.has(c)) join(byClip.get(c), s);
    else byClip.set(c, s);
    const k = baseTitle(s.title) + '#' + s.year;
    if (!byTitleYear.has(k)) byTitleYear.set(k, []);
    const bucket = byTitleYear.get(k);
    for (const o of bucket) if (sharesArtist(o, s) && !isAllowed(o, s)) join(o, s);
    bucket.push(s);
  }
  const groups = new Map();
  for (const s of songs) {
    const r = find(s.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(s);
  }
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => a.year - b.year || idNum(a.id) - idNum(b.id)));
}
