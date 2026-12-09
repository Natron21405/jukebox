import { Suggester, type NameIndex, type NameTarget } from '../logic';

/** The answer suggestions (names.json, built from the song bank at build time). Loaded once per page, on first use. */
let loading: Promise<{ title: Suggester; artist: Suggester }> | null = null;

export function loadSuggesters(fetcher: () => Promise<NameIndex> = fetchNames): Promise<{ title: Suggester; artist: Suggester }> {
  loading ??= fetcher().then((n) => ({ title: new Suggester(n.titles), artist: new Suggester(n.artists) }));
  loading.catch(() => { loading = null; }); // a failed load is tried again next time
  return loading;
}

export async function suggesterFor(target: NameTarget, fetcher?: () => Promise<NameIndex>): Promise<Suggester> {
  return (await loadSuggesters(fetcher))[target];
}

async function fetchNames(): Promise<NameIndex> {
  const res = await fetch(`${import.meta.env.BASE_URL}names.json`);
  if (!res.ok) throw new Error('names.json not available');
  return res.json() as Promise<NameIndex>;
}

/** Tests: forget the cached lists. */
export function resetSuggesters(): void { loading = null; }
