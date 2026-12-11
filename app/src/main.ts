import '@fontsource/nunito/latin-500.css';
import '@fontsource/nunito/latin-700.css';
import './ui/style.css';
import { browserKV, createSupabaseBackend } from './net';
import { supabase } from './supabase';
import { mountHome } from './ui/home';
import { mountHow } from './ui/howPage';
import { mountHost } from './ui/host';
import { mountPhone } from './ui/phone';
import { parseRoute } from './ui/route';
import { watchForNewVersion } from './ui/staleApp';
import { matchApi, supabaseMatchApi, type MatchApi } from './net/match/client';
import { mountMatch } from './ui/turns/match';
import { mountStart } from './ui/turns/start';

const root = document.getElementById('app')!;
const backend = createSupabaseBackend(supabase);
const kv = browserKV();
// Turn-based play talks to the Edge Function `match`. Dev only: `?devmatch` uses the dev server's in-memory copy
// (vite.config.ts), so several browser windows can play one match without touching Supabase.
const matches: MatchApi = import.meta.env.DEV && new URLSearchParams(location.search).has('devmatch')
  ? matchApi(async (req) => (await fetch(`${import.meta.env.BASE_URL}__devmatch`, { method: 'POST', body: JSON.stringify(req) })).json())
  : supabaseMatchApi(supabase);
const go = (hash: string) => { location.hash = hash; };

let current: { stop(): Promise<void>; hosting?(): boolean } | null = null;

async function route() {
  const old = current; current = null;
  if (old) await old.stop();
  // Dev only: the host screens on fake data (src/dev/hostPreview.ts). Never part of a production build.
  const dev = import.meta.env.DEV ? /^#\/dev-host\/?(\d*)/.exec(location.hash) : null;
  if (dev) {
    const { mountHostPreview } = await import('./dev/hostPreview');
    current = await mountHostPreview(root, Number(dev[1] || 20));
    return;
  }
  // Dev only: the phone screens on fake data, with the host hidden in the same page (src/dev/phonePreview.ts).
  const devPhone = import.meta.env.DEV ? /^#\/dev-phone\/?(\d*)/.exec(location.hash) : null;
  if (devPhone) {
    const { mountPhonePreview } = await import('./dev/phonePreview');
    current = await mountPhonePreview(root, Number(devPhone[1] || 11));
    return;
  }
  // Dev only: a whole game in one page for playtests (src/dev/playSandbox.ts), and its two frames.
  const devPlay = import.meta.env.DEV ? /^#\/dev-(play|frame)\/?(\w*)/.exec(location.hash) : null;
  if (devPlay) {
    const { mountPlaySandbox, mountSandboxFrame } = await import('./dev/playSandbox');
    current = devPlay[1] === 'play' ? await mountPlaySandbox(root, Number(devPlay[2] || 3)) : await mountSandboxFrame(root, devPlay[2]);
    return;
  }
  const r = parseRoute(location.hash);
  // The host page and the phone page keep separate storage keys, so one browser can try both without clashing.
  current = r.page === 'home' ? mountHome(root, kv, matches)
    : r.page === 'how' ? mountHow(root, r.tab)
    : r.page === 'turns' ? mountStart(root, { api: matches, kv, go })
    : r.page === 'match' ? await mountMatch(root, { api: matches, kv, code: r.code, seat: r.seat, pageUrl: () => location.href, go })
    : r.page === 'host' ? await mountHost(root, { backend, kv, pageUrl: () => location.href, start: r.again ? 'again' : 'pick' })
    : await mountPhone(root, { backend, kv, initialCode: r.code, confirmRejoin: !freshLoadWasReload() });
  window.scrollTo(0, 0);
}

/** Was this page load a reload? A reloaded phone goes straight back to its seat; a fresh visit asks "Welcome back?" first. */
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
watchForNewVersion({ everySeconds: 120, canReload: () => !current?.hosting?.() });
