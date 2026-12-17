#!/usr/bin/env node
// Writes the title checker's two song fields into app/public/songs.json (prints counts only, never names):
//   titleAliases  from tools/title-aliases.json ({ "song id": ["other name", ...] }), minus any that is another song's title
//   titleDecoys   other bank names that would match a song only by a typo or a left-out word (refused as guesses)
// The rules live in app/src/logic/titleChecks.ts (bundled here with esbuild). Rerun after every song batch, after
// editing title-aliases.json, or after changing the title matcher; app/src/titleChecks.test.ts fails while stale.
// Then rerun tools/upload-songs.mjs so Duel games get the new fields.
//   node tools/title-checks.mjs          write songs.json
//   node tools/title-checks.mjs --check  exit 1 if songs.json is out of date
//   --songs FILE --aliases FILE           another bank (the Family songs: app/public/family-songs.json, tools/family/title-aliases.json)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'app', 'package.json'));
const esbuild = require('esbuild');
const arg = (name) => { const i = process.argv.indexOf(name); return i > -1 ? path.resolve(process.argv[i + 1]) : null; };
const SONGS = arg('--songs') ?? path.join(ROOT, 'app', 'public', 'songs.json');
const ALIASES = arg('--aliases') ?? path.join(ROOT, 'tools', 'title-aliases.json');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'title-checks-'));
const out = path.join(tmp, 'titleChecks.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'app', 'src', 'logic', 'titleChecks.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
});
const { withTitleChecks } = await import(pathToFileURL(out).href);
fs.rmSync(tmp, { recursive: true, force: true });

const raw = fs.readFileSync(SONGS, 'utf8');
const songs = JSON.parse(raw);
const aliases = JSON.parse(fs.readFileSync(ALIASES, 'utf8'));
const missing = Object.keys(aliases).filter((id) => !songs.some((s) => s.id === id));
const res = withTitleChecks(songs, aliases);
const text = JSON.stringify(res.songs);
const withAliases = res.songs.filter((s) => s.titleAliases).length;
const withDecoys = res.songs.filter((s) => s.titleDecoys).length;
console.log(`Songs: ${res.songs.length}. With aliases: ${withAliases} (${res.droppedAliases} aliases left out: another song's title; ${missing.length} ids not in the bank). With decoys: ${withDecoys}.`);
if (process.argv.includes('--check')) {
  if (text !== raw) { console.log('songs.json is out of date: run node tools/title-checks.mjs'); process.exit(1); }
  console.log('songs.json is up to date.');
} else if (text !== raw) {
  fs.writeFileSync(SONGS, text);
  console.log('Wrote songs.json.');
} else console.log('No change.');
