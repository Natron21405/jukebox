import '@fontsource/nunito/latin-500.css';
import '@fontsource/nunito/latin-700.css';
import '@fontsource/nunito/latin-800.css'; // the wordmark only (ExtraBold)
import './ui/style.css';
import { browserKV, createSupabaseBackend } from './net';
import { supabase } from './supabase';
import { mountHome } from './ui/home';
import { mountNathanHome } from './ui/nathanHome';
import { mountHow } from './ui/howPage';
import { mountLegal } from './ui/legalPage';
import { startMotion } from './ui/motion';
import { mountHost } from './ui/host';
import { mountPhone } from './ui/phone';
import { parseRoute } from './ui/route';
import { watchForNewVersion } from './ui/staleApp';
import { dailyApi, supabaseDailyApi, type DailyApi } from './net/daily/client';
import { matchApi, supabaseMatchApi, type MatchApi } from './net/match/client';
import { mountDailyPage, type DailyCtx } from './ui/daily';
import { htmlTurnSound } from './ui/turns/kit';
import { shareLink } from './ui/turns/share';
import { mountMatch } from './ui/turns/match';
import { mountStart } from './ui/turns/start';
import { makeRouter, type Page } from './ui/router';

const root = document.getElementById('app')!;
const backend = createSupabaseBackend(supabase);
const kv = browserKV();
// Turn-based play talks to the Edge Function `match`. Dev only: `?devmatch` uses the dev server's in-memory copy
// (vite.config.ts), so several browser windows can play one match without touching Supabase.
const matches: MatchApi = import.meta.env.DEV && new URLSearchParams(location.search).has('devmatch')
  ? matchApi(async (req) => (await fetch(`${import.meta.env.BASE_URL}__devmatch`, { method: 'POST', body: JSON.stringify(req) })).json())
  : supabaseMatchApi(supabase);
// The /nathan version of the site: live games with only Nathan's playlist (nathan/index.html is a copy of this page,
// see vite.config.ts). The Daily, leagues and games by message have the usual songs, so they open on the main site.
const nathan = /^\/nathan(\/|$)/.test(location.pathname);
const MAIN_SITE_PAGES: readonly string[] = ['daily', 'league', 'me', 'turns', 'match'];
const go = (hash: string) => { location.hash = hash; };
// The Daily and leagues talk to the Edge Function `daily`. Dev only: `?devdaily` uses the dev server's in-memory copy.
const dailies: DailyApi = import.meta.env.DEV && new URLSearchParams(location.search).has('devdaily')
  ? dailyApi(async (req) => (await fetch(`${import.meta.env.BASE_URL}__devdaily`, { method: 'POST', body: JSON.stringify(req) })).json())
  : supabaseDailyApi(supabase);
// One sound for all Daily pages: the tap on Play unlocks it, and the play page that opens next uses it.
const daily: DailyCtx = { api: dailies, kv, go, sound: htmlTurnSound(), now: () => Date.now(), share: shareLink, pageUrl: () => location.href };

startMotion(root); // before the router, so it sees the first page and hears an address change first
const router = makeRouter(mountRoute, { after: () => window.scrollTo(0, 0) });
const route = router.route;

/** Only the first page after a load can be a reload; Join game tapped later in the same visit is a fresh one. */
let firstPage = true;

async function mountRoute(): Promise<Page> {
  const first = firstPage;
  firstPage = false;
  // Dev only: the host screens on fake data (src/dev/hostPreview.ts). Never part of a production build.
  const dev = import.meta.env.DEV ? /^#\/dev-host\/?(\d*)/.exec(location.hash) : null;
  if (dev) {
    const { mountHostPreview } = await import('./dev/hostPreview');
    return mountHostPreview(root, Number(dev[1] || 20));
  }
  // Dev only: the phone screens on fake data, with the host hidden in the same page (src/dev/phonePreview.ts).
  const devPhone = import.meta.env.DEV ? /^#\/dev-phone\/?(\d*)/.exec(location.hash) : null;
  if (devPhone) {
    const { mountPhonePreview } = await import('./dev/phonePreview');
    return mountPhonePreview(root, Number(devPhone[1] || 11));
  }
  // Dev only: a whole game in one page for playtests (src/dev/playSandbox.ts), and its two frames.
  const devPlay = import.meta.env.DEV ? /^#\/dev-(play|frame)\/?(\w*)/.exec(location.hash) : null;
  if (devPlay) {
    const { mountPlaySandbox, mountSandboxFrame } = await import('./dev/playSandbox');
    return devPlay[1] === 'play' ? mountPlaySandbox(root, parseInt(devPlay[2], 10) || (devPlay[2]?.startsWith('0') ? 0 : 3), devPlay[2]?.endsWith('silly')) : mountSandboxFrame(root, devPlay[2]);
  }
  const r = parseRoute(location.hash);
  if (nathan && MAIN_SITE_PAGES.includes(r.page)) { location.replace(`/${location.hash}`); return { stop: async () => undefined }; }
  // The host page and the phone page keep separate storage keys, so one browser can try both without clashing.
  return r.page === 'home' ? (nathan ? mountNathanHome(root) : mountHome(root, daily, matches))
    : r.page === 'how' ? mountHow(root, r.tab)
    : r.page === 'legal' ? mountLegal(root, r.doc)
    : r.page === 'daily' || r.page === 'league' || r.page === 'me' ? mountDailyPage(root, daily, r)
    : r.page === 'turns' ? mountStart(root, { api: matches, kv, go, again: r.again })
    : r.page === 'match' ? await mountMatch(root, { api: matches, kv, code: r.code, seat: r.seat, pageUrl: () => location.href, go })
    : r.page === 'host' ? await mountHost(root, { backend, kv, pageUrl: () => location.href, silly: r.silly, family: r.family, nathan })
    : await mountPhone(root, { backend, kv, initialCode: r.code, confirmRejoin: !first || !freshLoadWasReload() });
}

/** Was this page load a reload? A reloaded phone goes straight back to its seat; a fresh visit gets the join form. */
function freshLoadWasReload(): boolean {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    return nav?.type === 'reload' || nav?.type === 'back_forward';
  } catch {
    return true;
  }
}

window.addEventListener('hashchange', () => { void route(); });
void route();

// A tab left open keeps old code; pick up a new deploy on its own.
// (A host page mid-game is never reloaded: a game lives only in that tab. Phones restore themselves after a reload.)
watchForNewVersion({ everySeconds: 120, canReload: () => !router.current()?.hosting?.() });
