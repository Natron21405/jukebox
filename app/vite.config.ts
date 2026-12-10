import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { buildNameIndex } from './src/logic/suggest';
import { fakeMatchServer } from './src/net/match/client';

/**
 * names.json: the answer suggestions phones show in Blitz and Snippet (every artist and title, no years), built from
 * public/songs.json at build time and served on the fly in dev, so it can never drift from the song bank.
 */
function namesJson(): Plugin {
  const songsPath = fileURLToPath(new URL('./public/songs.json', import.meta.url));
  const build = () => {
    const raw = JSON.parse(readFileSync(songsPath, 'utf8'));
    return JSON.stringify(buildNameIndex(Array.isArray(raw) ? raw : raw.songs));
  };
  return {
    name: 'jukebox-names-json',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.split('?')[0].endsWith('/names.json')) return next();
        res.setHeader('Content-Type', 'application/json');
        res.end(build());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'names.json', source: build() });
    },
  };
}

/**
 * Dev only: the turn-based server (the same code the Edge Function runs) in memory, at /jukebox/__devmatch, over the
 * real songs.json. Open the app with ?devmatch to use it. POST {"action":"__advance","ms":...} moves its clock, so
 * deadlines can be tried without waiting a day. Never part of a build.
 */
function devMatchServer(): Plugin {
  let server: ReturnType<typeof fakeMatchServer> | null = null;
  return {
    name: 'jukebox-dev-match',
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
            const msg = JSON.parse(body || '{}');
            let out: unknown;
            if (msg.action === '__advance') { server.advance(Number(msg.ms) || 0); out = { ok: true, now: server.now() }; }
            else out = await server.send(msg);
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(out));
          })();
        });
      });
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

// Served from https://<user>.github.io/jukebox/ on GitHub Pages.
// Relative asset paths are not used; the base must match the repo name.
export default defineConfig({
  base: '/jukebox/',
  envPrefix: 'VITE_', // only VITE_* variables reach the browser
  build: { target: 'es2020' },
  plugins: [namesJson(), devMatchServer()],
  test: { include: ['src/**/*.test.ts'] },
});
