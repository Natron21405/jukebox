#!/usr/bin/env node
// Asks Apple's audio server for every clip of the Nathan bank (headers only, never the audio). Prints counts and ids.
import fs from 'node:fs';
import { createClient } from '../resolve-previews.mjs';
const songs = JSON.parse(fs.readFileSync(new URL('../../app/public/nathan-songs.json', import.meta.url), 'utf8'));
const client = createClient();
const bad = [];
const queue = [...songs];
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let s; (s = queue.shift());) if (!(await client.verifyAudio(s.previewUrl)) && !(await client.verifyAudio(s.previewUrl))) bad.push(s.id);
}));
console.log(`clips: ${songs.length}, not answering: ${bad.length}`, bad.join(' '));
