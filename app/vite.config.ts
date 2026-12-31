import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { dailyDate } from './src/logic/daily/dates';
import { buildNameIndex } from './src/logic/suggest';
import { seedDaily, type DailySeed } from './src/dev/dailySeed';
import { fakeMatchServer } from './src/net/match/client';

/**
 * names.json: the answer suggestions phones show in Blitz and Snippet (every artist and title, no years), built from
 * public/songs.json at build time (family-names.json and nathan-names.json the same from public/family-songs.json and public/nathan-songs.json) and served on the fly in dev, so it
 * can never drift from the song banks.
 */
function namesJson(): Plugin {
  const read = (file: string) => {
    const p = fileURLToPath(new URL(`./public/${file}`, import.meta.url));
    if (!existsSync(p)) return [];
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    return Array.isArray(raw) ? raw : raw.songs;
  };
  const build = (file: string) => JSON.stringify(buildNameIndex(read(file)));
  const BANKS: Record<string, string> = { 'names.json': 'songs.json', 'family-names.json': 'family-songs.json', 'nathan-names.json': 'nathan-songs.json' };
  return {
    name: 'names-json',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split('?')[0].split('/').pop() ?? '';
        if (!BANKS[name]) return next();
        res.setHeader('Content-Type', 'application/json');
        // DEV_MATCH_FAKE: suggestions from the made-up songs, so screenshots never show real names.
        res.end(process.env.DEV_MATCH_FAKE ? JSON.stringify(buildNameIndex(fakeSongs())) : build(BANKS[name]));
      });
    },
    generateBundle() {
      for (const [name, bank] of Object.entries(BANKS)) this.emitFile({ type: 'asset', fileName: name, source: build(bank) });
    },
  };
}

/**
 * Dev only: the turn-based server (the same code the Edge Function runs) in memory, at <base>/__devmatch, over the
 * real songs.json. Open the app with ?devmatch to use it. POST {"action":"__advance","ms":...} moves its clock, so
 * deadlines can be tried without waiting a day. Never part of a build.
 */
function devMatchServer(): Plugin {
  let server: ReturnType<typeof fakeMatchServer> | null = null;
  let offset = 0;
  return {
    name: 'dev-match',
    apply: 'serve',
    configureServer(dev) {
      dev.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.split('?')[0].endsWith('/__devmatch') || req.method !== 'POST') return next();
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          void (async () => {
            if (!server) {
              // DEV_MATCH_FAKE=1: made-up songs with a short silent clip (screenshots without spoilers).
              const raw = process.env.DEV_MATCH_FAKE ? fakeSongs() : JSON.parse(readFileSync(fileURLToPath(new URL('./public/songs.json', import.meta.url)), 'utf8'));
              server = fakeMatchServer({ songs: Array.isArray(raw) ? raw : raw.songs, now: Date.now(), rng: Math.random });
            }
            // Real time plus whatever __advance added, so answer times (Blitz/Snippet tie-breaks) are real too.
            server.setNow(Date.now() + offset);
            const msg = JSON.parse(body || '{}');
            let out: unknown;
            if (msg.action === '__advance') { offset += Number(msg.ms) || 0; server.setNow(Date.now() + offset); out = { ok: true, now: server.now() }; }
            // Made-up songs only: the current song's title for a seat, so playtest scripts can answer right.
            else if (msg.action === '__answer' && process.env.DEV_MATCH_FAKE) {
              const st = server.peek(String(msg.code));
              const pl = st?.players.find((x) => x.token === msg.token);
              out = { title: st && pl ? st.songs[pl.next]?.title ?? null : null };
            }
            else out = await server.send(msg);
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(out));
          })();
        });
      });
    },
  };
}

/**
 * Dev only: the Daily server (the same code the Edge Function runs) in memory, at <base>/__devdaily, with made-up songs,
 * players and leagues (src/dev/dailySeed.ts). Open the app with ?devdaily to use it. For scripts:
 *   {"action":"__reset"}                      start over; answers the made-up players' tokens and the league codes
 *   {"action":"__play","name","half","skill"} play one Daily for one of them
 *   {"action":"__answer","half","index"}      today's song (made-up), to answer right
 *   {"action":"__advance","ms"}               move the clock
 * Never part of a build.
 */
function devDailyServer(): Plugin {
  let seed: Promise<DailySeed> | null = null;
  let offset = 0;
  const fresh = () => { offset = 0; return seedDaily({ songs: fakeSongs(), now: Date.now() }); };
  return {
    name: 'dev-daily',
    apply: 'serve',
    configureServer(dev) {
      dev.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.split('?')[0].endsWith('/__devdaily') || req.method !== 'POST') return next();
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          void (async () => {
            const msg = JSON.parse(body || '{}');
            if (!seed || msg.action === '__reset') seed = fresh();
            const s = await seed;
            if (msg.action === '__advance') offset += Number(msg.ms) || 0;
            s.server.setNow(Date.now() + offset);
            let out: unknown = { ok: true };
            if (msg.action === '__reset') out = { tokens: s.tokens, codes: s.codes };
            else if (msg.action === '__play') { await s.play(msg.name, msg.half, msg.skill); s.server.setNow(Date.now() + offset); }
            else if (msg.action === '__answer') out = s.songsOf(dailyDate(s.server.now()), msg.half)[msg.index];
            else if (msg.action !== '__advance') out = await s.server.send(msg);
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(out));
          })().catch((e) => { res.statusCode = 500; res.end(String(e)); });
        });
      });
    },
  };
}

/**
 * nathan/index.html: the /nathan version of the site (Nathan's playlist, see src/main.ts), a copy of the built page
 * with its own name in link previews. GitHub Pages serves it at /nathan. (The dev server answers /nathan by itself.)
 */
function nathanPage(): Plugin {
  return {
    name: 'nathan-page',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const index = bundle['index.html'];
      if (index?.type !== 'asset') throw new Error('nathan-page: no index.html in the build');
      const source = String(index.source)
        .replace('<title>One Track Mind</title>', '<title>One Track Mind: Nathan’s playlist</title>')
        .replace('property="og:title" content="One Track Mind"', 'property="og:title" content="One Track Mind: Nathan’s playlist"')
        .replace('content="https://onetrackmindgame.com/"', 'content="https://onetrackmindgame.com/nathan/"');
      this.emitFile({ type: 'asset', fileName: 'nathan/index.html', source });
    },
  };
}

/** Made-up songs for screenshots: invented names, and a 2-second silent WAV as the clip. */
function fakeSongs() {
  const n = 16000;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  b.fill(128, 44);
  const clip = `data:audio/wav;base64,${b.toString('base64')}`;
  const words = ['Velvet', 'Harbor', 'Neon', 'Paper', 'Silver', 'Midnight', 'Copper', 'Lantern', 'Static', 'Golden'];
  const things = ['Skyline', 'Rain', 'Avenue', 'Motel', 'Signal', 'Garden', 'Engine', 'Postcard', 'Echo', 'Satellite'];
  return Array.from({ length: 120 }, (_, i) => ({
    id: `dev-${i}`, title: `${words[i % 10]} ${things[Math.floor(i / 10) % 10]}`, artists: [`The ${things[i % 10]}s`], featuredArtists: [],
    year: 1955 + ((i * 7) % 68), previewUrl: clip, genres: ['pop'], pop: (i % 10) / 10,
  }));
}

// Served from https://onetrackmindgame.com/ (GitHub Pages with a custom domain), so the app lives at the site root.
// Relative asset paths are not used; the base must match where the site is served.
export default defineConfig({
  base: '/',
  envPrefix: 'VITE_', // only VITE_* variables reach the browser
  build: { target: 'es2020' },
  plugins: [namesJson(), devMatchServer(), devDailyServer(), nathanPage()],
  test: { include: ['src/**/*.test.ts'] },
});
