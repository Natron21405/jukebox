import { Suggester, type NameIndex, type NameTarget, type SongBank } from '../logic';

/**
 * The answer suggestions, built from a song bank at build time: names.json for the usual bank, family-names.json
 * and nathan-names.json for the Family bank and Nathan's playlist (rooms where only those songs play, see
 * logic/family.ts). Loaded once per page, on first use.
 */
const loading: Partial<Record<SongBank, Promise<{ title: Suggester; artist: Suggester }>>> = {};

export function loadSuggesters(fetcher?: () => Promise<NameIndex>, bank: SongBank = 'main'): Promise<{ title: Suggester; artist: Suggester }> {
  const fetchIt = fetcher ?? (() => fetchNames(bank === 'main' ? 'names.json' : `${bank}-names.json`));
  const p = loading[bank] ??= fetchIt().then((n) => ({ title: new Suggester(n.titles), artist: new Suggester(n.artists) }));
  p.catch(() => { if (loading[bank] === p) delete loading[bank]; }); // a failed load is tried again next time
  return p;
}

export async function suggesterFor(target: NameTarget, fetcher?: () => Promise<NameIndex>, bank: SongBank = 'main'): Promise<Suggester> {
  return (await loadSuggesters(fetcher, bank))[target];
}

async function fetchNames(file: string): Promise<NameIndex> {
  const res = await fetch(`${import.meta.env.BASE_URL}${file}`);
  if (!res.ok) throw new Error(`${file} not available`);
  return res.json() as Promise<NameIndex>;
}

/** Tests: forget the cached lists. */
export function resetSuggesters(): void { for (const k of Object.keys(loading) as SongBank[]) delete loading[k]; }
