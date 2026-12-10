import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { buildNameIndex } from './src/logic/suggest';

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

// Served from https://<user>.github.io/jukebox/ on GitHub Pages.
// Relative asset paths are not used; the base must match the repo name.
export default defineConfig({
  base: '/jukebox/',
  envPrefix: 'VITE_', // only VITE_* variables reach the browser
  build: { target: 'es2020' },
  plugins: [namesJson()],
  test: { include: ['src/**/*.test.ts'] },
});
