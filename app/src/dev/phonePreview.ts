import type { Backend } from '../net';
import { createFakeBackend, memoryKV } from '../net';
import { mountHost } from '../ui/host';
import { mountPhone } from '../ui/phone';
import { POOL, silent } from './hostPreview';

/**
 * DEV ONLY (npm run dev): the real phone screens on the in-memory fake backend, with the host running hidden in the same
 * page and bot players, so every phone screen can be checked without a database or real songs (made-up songs only).
 * Open  http://localhost:5173/jukebox/#/dev-phone/12  (the number is how many bots join; 0-19). It joins as "Priya" at once;
 * end the address with /join (…/dev-phone/12/join) to stay on the Join screen.
 * The panel on the right drives the hidden host and the bots. Nothing here is shipped: main.ts only imports it in dev.
 */

const NAMES = ['Maya', 'Jonah', 'Theo', 'Ruby', 'Felix', 'Ines', 'Omar', 'Lena', 'Sam', 'Ava', 'Marcus', 'Zoe', 'Kenji', 'Nora', 'Diego', 'Hana', 'Leo', 'Tess', 'Caleb'];

export async function mountPhonePreview(root: HTMLElement, count: number) {
  const fake = createFakeBackend(Date.now());
  // Keep the fake database clock on real time, so Pause holds the real time left and Resume carries on from there.
  let last = Date.now();
  const clock = setInterval(() => { const n = Date.now(); fake.advance(n - last); last = n; }, 200);
  // "Go offline" makes the phone's heartbeat fail, as a dropped connection would.
  let offline = false;
  const backend: Backend = { ...fake, seatPing: (t, c) => (offline ? Promise.reject(new Error('offline')) : fake.seatPing(t, c)) };

  const hostBox = document.createElement('div');
  hostBox.style.display = 'none';
  document.body.append(hostBox);
  const host = await mountHost(hostBox, { backend: fake, kv: memoryKV(), pageUrl: () => location.href, loadPool: async () => POOL, player: silent, onEnded: () => undefined });
  hostBox.querySelector<HTMLElement>('[data-action=create]')?.click(); // skip the setup screen: defaults
  let code = '';
  for (let i = 0; i < 50 && !code; i++) {
    code = hostBox.querySelector('[data-room-code]')?.getAttribute('data-room-code') ?? '';
    if (!code) await new Promise((r) => setTimeout(r, 50));
  }
  const bots: Array<{ id: string; token: string; name: string }> = [];
  for (const name of NAMES.slice(0, Math.max(0, Math.min(19, count)))) {
    const r = await fake.joinRoom({ code, name, maxPlayers: 20, maxNameLength: 20 });
    if (!r.ok) continue;
    bots.push({ id: r.player_id, token: r.seat_token, name });
    await fake.trackPresence(code, r.player_id);
  }

  const style = document.createElement('style');
  style.textContent = '.screen.phone{max-width:390px;height:min(100dvh,844px);outline:1px solid #3a3344}';
  document.head.append(style);
  const phone = await mountPhone(root, { backend, kv: memoryKV(), initialCode: code });
  // Join as "Priya" straight away, unless the address ends in /join (to look at the Join screen).
  if (!/\/join$/.test(location.hash)) {
    const name = root.querySelector<HTMLInputElement>('#name');
    if (name) { name.value = 'Priya'; name.dispatchEvent(new Event('input')); root.querySelector('form')?.requestSubmit(); }
  }

  const rnd = (n: number) => Math.floor(Math.random() * n);
  async function botsAnswer(share: number) {
    const creds = fake.hostCredsFor(code);
    const hs = await fake.hostGetState(creds.roomId, creds.hostToken);
    const round = hs.round;
    if (!round || round.status !== 'open') return;
    const song = POOL.find((s) => s.id === round.song_id)!;
    const todo = bots.filter((b) => !hs.locked_player_ids.includes(b.id)).slice(0, Math.ceil(bots.length * share));
    for (const b of todo) {
      const p = hs.players.find((x) => x.id === b.id)!;
      const right = p.timeline.findIndex((c) => c.year > song.year);
      const slot = Math.random() < 0.7 ? (right < 0 ? p.timeline.length : right) : rnd(p.timeline.length + 1);
      await fake.submitAnswer(b.token, round.id, {
        year: song.year + [0, 1, -2, 4, -7, 12][rnd(6)], slot, artist: [song.artists[0], 'Somebody Else', ''][rnd(3)], lock: true,
      });
    }
  }
  const click = (sel: string) => (hostBox.querySelector(sel) as HTMLElement | null)?.click();
  async function kickMe() {
    const creds = fake.hostCredsFor(code);
    const hs = await fake.hostGetState(creds.roomId, creds.hostToken);
    const me = hs.players.find((p) => !bots.some((b) => b.id === p.id));
    if (me) await fake.hostKickPlayer(creds.roomId, creds.hostToken, me.id);
  }
  async function endRoom() {
    const creds = fake.hostCredsFor(code);
    await fake.hostDeleteRoom(creds.roomId, creds.hostToken);
  }

  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:8px;top:8px;z-index:99;display:flex;flex-direction:column;gap:4px;width:170px;opacity:.9';
  const btn = (label: string, fn: () => unknown) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'font:600 12px system-ui;padding:5px 8px;border-radius:6px;border:1px solid #555;background:#222;color:#eee;cursor:pointer;text-align:left';
    b.onclick = () => void fn();
    panel.append(b);
  };
  const setting = (sel: string) => { click('[data-action=change-settings]'); click(sel); click('[data-action=save-settings]'); };
  const game = (mode: string) => {
    click('[data-action=change-settings]'); click('[data-action=change-game]'); click(`[data-mode=${mode}]`); click('[data-action=use-game]'); click('[data-action=save-settings]');
  };
  btn('Host: Closest Year mode', () => game('closest_year'));
  btn('Host: Timeline mode', () => game('timeline'));
  btn('Host: Blitz mode', () => game('blitz'));
  btn('Host: Sound on phones', () => setting('[data-audio=phones]'));
  btn('Host: Sound on host', () => setting('[data-audio=host]'));
  btn('Host: Start', () => click('[data-action=start]'));
  btn('Host: Next / Final', () => { if (hostBox.querySelector('[data-sudden]')) click('[data-sudden] [data-action=next]'); else click('[data-action=next]'); });
  btn('Host: Show answer now', () => click('[data-action=end-now]'));
  btn('Host: Pause', () => click('[data-action=pause]'));
  btn('Host: Resume', () => click('[data-action=resume]'));
  btn('Host: Play again', () => click('[data-action=play-again]'));
  btn('Bots: lock 3/4', () => botsAnswer(0.75));
  btn('Bots: lock all', () => botsAnswer(1));
  btn('Phone: go offline', () => { offline = true; window.dispatchEvent(new Event('offline')); });
  btn('Phone: back online', () => { offline = false; window.dispatchEvent(new Event('online')); });
  btn('Host: kick me', kickMe);
  btn('Host: end the room', endRoom);
  document.body.append(panel);

  return {
    async stop() { clearInterval(clock); panel.remove(); style.remove(); await phone.stop(); await host.stop(); hostBox.remove(); },
    hosting: () => false,
  };
}
