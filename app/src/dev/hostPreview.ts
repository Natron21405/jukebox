import type { GameSong } from '../logic';
import { browserKV, createFakeBackend } from '../net';
import { mountHost } from '../ui/host';
import type { ClipPlayer } from '../ui/hostGame';

/**
 * DEV ONLY (npm run dev): the real host screens running on the in-memory fake backend with made-up songs and bot
 * players, so every host screen can be checked at 2, 10 or 20 players without a database or real songs.
 * Open  http://localhost:5173/jukebox/#/dev-host/20  (the number is how many bots join; 1-20).
 * A small panel (bottom-left) makes the bots answer. Nothing here is shipped: main.ts only imports it in dev.
 */

const NAMES = ['Maya', 'Jonah', 'Priya', 'Theo', 'Ruby', 'Felix', 'Ines', 'Omar', 'Lena', 'Sam', 'Ava', 'Marcus', 'Zoe', 'Kenji', 'Nora', 'Diego', 'Hana', 'Leo', 'Tess', 'Caleb'];

// Made-up songs only (CLAUDE.md spoiler rule).
export const POOL: GameSong[] = Array.from({ length: 60 }, (_, i) => ({
  id: `dev-${String(i + 1).padStart(3, '0')}`,
  title: ['Paper Lanterns', 'Neon Orchard', 'Slow Comet', 'Velvet Static', 'Harbor Lights', 'Glass Parade'][i % 6] + (i >= 6 ? ` ${Math.floor(i / 6) + 1}` : ''),
  artists: [['Sparrowfield', 'The Lanterns', 'Mina Cole', 'Dana Holloway', 'Birch & Bell', 'Cobalt Youth'][i % 6]],
  featuredArtists: [],
  year: 1955 + ((i * 7) % 70),
  previewUrl: 'https://audio.invalid/preview.m4a', // never fetched: the preview player is silent
  genres: [['pop'], ['rock'], ['hiphop', 'pop'], ['rnb'], ['country'], ['dance', 'pop']][i % 6],
  pop: (i % 10) / 9,
}));

export const silent: ClipPlayer = { async play() { /* no audio in the preview */ }, stop() { /* */ }, onError() { /* */ } };

export async function mountHostPreview(root: HTMLElement, count: number) {
  // #/dev-host/N?long : every song gets a very long made-up title and featured artists (checks the reveal never cuts a title).
  if (location.hash.includes('long')) {
    POOL.forEach((s, i) => {
      s.title = `The Unbelievably Long and Winding Story of a Paper Lantern That Floated Over the Harbor (Extended Remix ${i + 1})`;
      s.featuredArtists = ['DJ Lowtide', 'Kestrel Moon', 'The Saltwater Choir'];
    });
  }
  const backend = createFakeBackend(Date.now());
  // Keep the fake database clock on real time, so Pause holds the real time left and Resume carries on from there.
  let last = Date.now();
  const clock = setInterval(() => { const n = Date.now(); backend.advance(n - last); last = n; }, 200);
  // The setup pages remember choices in this browser like the real page (#/dev-host/N?again opens Host again).
  const app = await mountHost(root, { backend, kv: browserKV(), pageUrl: () => location.href, loadPool: async () => POOL, player: silent, start: location.hash.includes('again') ? 'again' : 'pick' });
  // The setup pages come first: the bots join once Host game has made the room.
  let code = '';
  while (!code) {
    code = document.querySelector('[data-room-code]')?.getAttribute('data-room-code') ?? '';
    if (!code) await new Promise((r) => setTimeout(r, 100));
  }
  const bots: Array<{ id: string; token: string; roomId: string; name: string }> = [];
  for (const name of NAMES.slice(0, Math.max(1, Math.min(20, count)))) {
    const r = await backend.joinRoom({ code, name, maxPlayers: 20, maxNameLength: 20 });
    if (!r.ok) continue;
    bots.push({ id: r.player_id, token: r.seat_token, roomId: r.room_id, name });
    await backend.trackPresence(code, r.player_id);
  }

  const rnd = (n: number) => Math.floor(Math.random() * n);
  const typed = (artist: string) => [artist, artist.toLowerCase(), artist.slice(0, -2), 'Somebody Else', '', ''][rnd(6)];
  async function answer(share: number, same = false) {
    const creds = backend.hostCredsFor(code);
    const hs = await backend.hostGetState(creds.roomId, creds.hostToken);
    const round = hs.round;
    if (!round || round.status !== 'open') return;
    const song = POOL.find((s) => s.id === round.song_id)!;
    const todo = bots.filter((b) => !hs.locked_player_ids.includes(b.id)).slice(0, Math.ceil(bots.length * share));
    for (const b of todo) {
      const p = hs.players.find((x) => x.id === b.id)!;
      const slot = (() => {
        const ok = p.timeline.findIndex((c) => c.year > song.year);
        const right = ok < 0 ? p.timeline.length : ok;
        return Math.random() < 0.7 ? right : rnd(p.timeline.length + 1);
      })();
      await backend.submitAnswer(b.token, round.id, same
        ? { year: song.year, slot: p.timeline.findIndex((c) => c.year > song.year) < 0 ? p.timeline.length : p.timeline.findIndex((c) => c.year > song.year), artist: '', lock: true }
        : { year: Math.random() < 0.1 ? null : song.year + [0, 1, -2, 4, -7, 12][rnd(6)], slot, artist: typed(song.artists[0]), lock: true });
    }
  }
  const btn = (label: string, fn: () => void) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'font:600 13px system-ui;padding:6px 10px;border-radius:8px;border:1px solid #555;background:#222;color:#eee;cursor:pointer';
    b.onclick = fn;
    return b;
  };
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99;display:flex;gap:6px;opacity:.85';
  panel.append(
    btn('Bots: lock 3/4', () => void answer(0.75)),
    btn('Bots: lock all', () => void answer(1)),
    btn('Bots: all exact, no artist', () => void answer(1, true)),
    btn(`One bot away`, () => void backend.seatPing(bots[bots.length - 1].token, false)),
  );
  document.body.append(panel);
  return { async stop() { clearInterval(clock); panel.remove(); await app.stop(); }, hosting: () => false };
}
