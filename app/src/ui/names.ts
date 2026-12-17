import { Suggester, type NameIndex, type NameTarget } from '../logic';

/**
 * The answer suggestions, built from a song bank at build time: names.json for the usual bank, family-names.json for
 * the Family bank (rooms made from #/host/family, where only those songs play). Loaded once per page, on first use.
 */
export type NameBank = 'main' | 'family';
const loading: Partial<Record<NameBank, Promise<{ title: Suggester; artist: Suggester }>>> = {};

export function loadSuggesters(fetcher?: () => Promise<NameIndex>, bank: NameBank = 'main'): Promise<{ title: Suggester; artist: Suggester }> {
  const fetchIt = fetcher ?? (() => fetchNames(bank === 'family' ? 'family-names.json' : 'names.json'));
  const p = loading[bank] ??= fetchIt().then((n) => ({ title: new Suggester(n.titles), artist: new Suggester(n.artists) }));
  p.catch(() => { if (loading[bank] === p) delete loading[bank]; }); // a failed load is tried again next time
  return p;
}

export async function suggesterFor(target: NameTarget, fetcher?: () => Promise<NameIndex>, bank: NameBank = 'main'): Promise<Suggester> {
  return (await loadSuggesters(fetcher, bank))[target];
}

/** The suggestions for a room: the Family bank's names in a Family room, else the usual ones. */
export const bankOf = (family: boolean): NameBank => (family ? 'family' : 'main');

async function fetchNames(file: string): Promise<NameIndex> {
  const res = await fetch(`${import.meta.env.BASE_URL}${file}`);
  if (!res.ok) throw new Error(`${file} not available`);
  return res.json() as Promise<NameIndex>;
}

/** Tests: forget the cached lists. */
export function resetSuggesters(): void { delete loading.main; delete loading.family; }
