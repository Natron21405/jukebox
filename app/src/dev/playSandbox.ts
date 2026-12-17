import { createFakeBackend, memoryKV, type FakeBackend } from '../net';
import { mountHost } from '../ui/host';
import { mountPhone } from '../ui/phone';
import { POOL, silent } from './hostPreview';

/**
 * DEV ONLY (npm run dev): a whole game in one page, for playtests. The real host screen and one real phone sit side
 * by side in two frames that share one in-memory fake backend, plus a few bot players who join and answer on their own.
 * Made-up songs only, and the clips are silent.
 *   http://localhost:5173/jukebox/#/dev-play/3   (the number is how many bots; 0-8)
 *   http://localhost:5173/jukebox/#/dev-play/3silly   the same in silly mode (tilt to guess)
 * Nothing here is shipped: main.ts only imports it in dev.
 */

const BOT_NAMES = ['Maya', 'Jonah', 'Theo', 'Ruby', 'Felix', 'Ines', 'Omar', 'Lena'];

interface SandboxShared { backend: FakeBackend }
type SandboxWindow = Window & { __jbSandbox?: SandboxShared };

export async function mountPlaySandbox(root: HTMLElement, count: number, silly = false) {
  const fake = createFakeBackend(Date.now());
  let last = Date.now();
  const clock = setInterval(() => { const n = Date.now(); fake.advance(n - last); last = n; }, 200);
  (window as SandboxWindow).__jbSandbox = { backend: fake };

  const style = document.createElement('style');
  style.textContent = `
    body { margin: 0; }
    .sbx { display: flex; gap: 16px; padding: 12px; align-items: flex-start; }
    .sbx iframe { border: 1px solid #3a3344; background: #19161C; }
    .sbx .host { width: 1120px; height: 630px; }
    .sbx .phone { width: 390px; height: 760px; }`;
  document.head.append(style);
  const base = location.href.split('#')[0];
  const frame = (cls: string, hash: string) => {
    const f = document.createElement('iframe');
    f.className = cls; f.setAttribute('data-frame', cls); f.src = `${base}#/dev-frame/${hash}`;
    return f;
  };
  const wrap = document.createElement('div');
  wrap.className = 'sbx';
  const hostFrame = frame('host', silly ? 'hostsilly' : 'host');
  wrap.append(hostFrame, frame('phone', 'phone'));
  root.replaceChildren(wrap);

  // Bots join one by one once the room exists, then answer every open round after a few seconds.
  const bots: Array<{ id: string; token: string; name: string; answerAt?: Record<string, number> }> = [];
  let code = '';
  let joining = false;
  const tick = setInterval(() => { void botTick(); }, 1000);
  async function botTick() {
    if (!code) {
      code = hostFrame.contentDocument?.querySelector('[data-room-code]')?.getAttribute('data-room-code') ?? '';
      if (!code) return;
    }
    if (bots.length < Math.min(8, count) && !joining) {
      joining = true;
      const name = BOT_NAMES[bots.length];
      const r = await fake.joinRoom({ code, name, maxPlayers: 20, maxNameLength: 20 }).catch(() => null);
      if (r?.ok) { bots.push({ id: r.player_id, token: r.seat_token, name, answerAt: {} }); await fake.trackPresence(code, r.player_id); }
      joining = false;
      return;
    }
    let hs;
    try { const creds = fake.hostCredsFor(code); hs = await fake.hostGetState(creds.roomId, creds.hostToken); } catch { return; }
    const round = hs.round;
    if (!round || round.status !== 'open') return;
    const song = POOL.find((s) => s.id === round.song_id);
    if (!song) return;
    const now = Date.now();
    for (const b of bots) {
      if (hs.locked_player_ids.includes(b.id)) continue;
      const at = (b.answerAt![round.id] ??= now + 6000 + Math.random() * 14000);
      if (now < at) continue;
      const p = hs.players.find((x) => x.id === b.id);
      if (!p) continue;
      const right = p.timeline.findIndex((c) => c.year > song.year);
      const slot = Math.random() < 0.6 ? (right < 0 ? p.timeline.length : right) : Math.floor(Math.random() * (p.timeline.length + 1));
      await fake.submitAnswer(b.token, round.id, {
        year: song.year + [0, 1, -2, 4, -7, 12][Math.floor(Math.random() * 6)], slot,
        artist: [song.artists[0], 'Somebody Else', ''][Math.floor(Math.random() * 3)], lock: true,
      }).catch(() => undefined);
    }
  }

  return {
    async stop() { clearInterval(clock); clearInterval(tick); style.remove(); wrap.remove(); delete (window as SandboxWindow).__jbSandbox; },
    hosting: () => false,
  };
}

/** Inside a sandbox frame: the real host or phone app on the parent page's shared fake backend. */
export async function mountSandboxFrame(root: HTMLElement, which: string) {
  const shared = (window.parent as SandboxWindow).__jbSandbox;
  if (!shared) { root.textContent = 'Open #/dev-play instead.'; return { async stop() { /* */ }, hosting: () => false }; }
  const backend = shared.backend;
  if (which === 'host' || which === 'hostsilly') {
    return mountHost(root, { silly: which === 'hostsilly', backend, kv: memoryKV(), pageUrl: () => 'https://jukebox.example/#/host', loadPool: async () => POOL, player: silent, onEnded: () => undefined });
  }
  return mountPhone(root, { backend, kv: memoryKV(), initialCode: '' });
}
