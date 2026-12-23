import { seedDaily, type DailySeed } from '../../dev/dailySeed';
import { memoryKV, type KV } from '../../net';
import { dailyPlayer, fakeDailyServer, type DailyApi } from '../../net/daily/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { mountHome } from '../home';
import { parseRoute } from '../route';
import { silentTurnSound, type TurnSound } from '../turns/kit';
import { mountDailyPage, type DailyCtx } from './index';

/** Tests only: what the Daily pages need, over an in-memory server with no Daily and nobody in it. */
export function testCtx(kv: KV = memoryKV(), api: DailyApi = fakeDailyServer({ songs: [] }).api): DailyCtx {
  return { api, kv, go: () => undefined, sound: silentTurnSound(), now: Date.now, share: async () => 'shared', pageUrl: () => 'https://game.test/' };
}

/** Tests only: one browser on the Daily pages, with links and taps that move between them, on the seeded server's clock. */
export interface TestPhone {
  root: HTMLElement; c: DailyCtx; hash: string; shared: string[]; log: string[]; sound: TurnSound;
  open(hash: string): Promise<void>;
  /** Click (following links), then let the answers arrive. */
  tap(sel: string): Promise<void>;
  type(sel: string, text: string): void;
  q<T extends HTMLElement = HTMLElement>(sel: string): T;
  text(): string;
  close(): Promise<void>;
}

export const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Noon in US Central on a Wednesday. */
export const NOON = Date.UTC(2027, 0, 13, 18, 0, 0);
export const seeded = () => seedDaily({ songs: fakeTurnSongs(140), now: NOON });

export function testPhone(seed: DailySeed, player?: string): TestPhone {
  const root = document.createElement('div');
  document.body.append(root);
  const kv = memoryKV();
  if (player) { dailyPlayer(kv).set({ token: seed.tokens[player], playerId: 'x', lastName: player }); kv.setItem('jukebox.daily.how', '1'); }
  const log: string[] = [], shared: string[] = [];
  let page: { stop(): Promise<void> } | null = null;
  const p: TestPhone = {
    root, hash: '', shared, log, sound: silentTurnSound(() => seed.server.now(), log),
    c: {
      api: seed.server.api, kv, now: () => seed.server.now(), pageUrl: () => 'https://game.test/',
      go: (h) => { void p.open(h); }, share: async (d) => { shared.push(d.text + d.url); return 'shared'; }, sound: undefined as never, leadMs: 0,
    },
    async open(hash) {
      p.hash = hash;
      await page?.stop();
      const r = parseRoute(hash);
      page = r.page === 'daily' || r.page === 'league' || r.page === 'me' ? mountDailyPage(root, p.c, r) : mountHome(root, p.c);
      await settle();
    },
    async tap(sel) {
      const el = p.q(sel);
      el.click();
      const href = el.getAttribute('href');
      if (href) await p.open(href); else await settle();
    },
    type(sel, text) { const i = p.q<HTMLInputElement>(sel); i.value = text; i.dispatchEvent(new Event('input', { bubbles: true })); },
    q(sel) { const el = root.querySelector(sel); if (!el) throw new Error(`no ${sel} on ${p.hash}: ${root.textContent}`); return el as never; },
    text: () => root.textContent ?? '',
    async close() { await page?.stop(); root.remove(); },
  };
  p.c.sound = p.sound;
  return p;
}
