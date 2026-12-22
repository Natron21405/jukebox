// Offline test (stubbed fetch for the probe; a local server with a made-up tone for the play check).
// Run: node --test tools/daily-clips.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { checkClips, playClips, probeClip } from './daily-clips.mjs';

const LOCAL = '/opt/pw-browsers/chromium'; // the cloud test box's browser; on the Mac Playwright finds its own

const res = (status, headers) => ({ status, headers: new Headers(headers), body: null });
const fakeFetch = (table) => async (url, opts) => {
  const r = table[url]?.[opts.method];
  if (r instanceof Error) throw r;
  return r ?? res(404, {});
};

test('probe: audio of a real size passes; missing, not audio or tiny fails', async () => {
  const f = fakeFetch({
    'https://x/good': { HEAD: res(200, { 'content-type': 'audio/x-m4a', 'content-length': '1000000' }) },
    'https://x/ranged': { HEAD: new Error('no HEAD'), GET: res(206, { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-1/950000' }) },
    'https://x/gone': { HEAD: res(404, {}), GET: res(404, {}) },
    'https://x/html': { HEAD: res(200, { 'content-type': 'text/html', 'content-length': '5000' }), GET: res(200, { 'content-type': 'text/html' }) },
    'https://x/tiny': { HEAD: res(200, { 'content-type': 'audio/mp4', 'content-length': '900' }) },
  });
  assert.equal(await probeClip('https://x/good', f), null);
  assert.equal(await probeClip('https://x/ranged', f), null);
  assert.equal(await probeClip('https://x/gone', f), 'HTTP 404');
  assert.equal(await probeClip('https://x/html', f), 'not audio');
  assert.equal(await probeClip('https://x/tiny', f), 'too short');
  assert.equal(await probeClip(null, f), 'no clip address');
});

test('checkClips: retries a failure once, then names the song id', async () => {
  let flaky = 0;
  const f = async (url) => {
    if (url.endsWith('flaky') && flaky++ === 0) throw new Error('blip');
    if (url.endsWith('gone')) return res(404, {});
    return res(200, { 'content-type': 'audio/mp4', 'content-length': '1000000' });
  };
  const plays = async (urls) => new Map(urls.filter((u) => u.endsWith('silent')).map((u) => [u, 'did not play']));
  const bad = await checkClips([
    { id: 'test-001', url: 'https://x/ok' }, { id: 'test-002', url: 'https://x/flaky' },
    { id: 'test-003', url: 'https://x/gone' }, { id: 'test-004', url: 'https://x/silent' },
  ], { fetchImpl: f, play: plays });
  assert.deepEqual(bad, [{ id: 'test-003', reason: 'HTTP 404' }, { id: 'test-004', reason: 'did not play' }]);
});

// A made-up 4 s, 8 kHz tone as WAV (no real music).
function tone() {
  const rate = 8000, n = rate * 4, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin(i / 10)), 44 + i * 2);
  return b;
}

test('playClips: a real browser plays a working clip and reports a broken one', { timeout: 90000 }, async () => {
  const wav = tone();
  const server = http.createServer((req, res) => {
    if (req.url === '/ok.wav') { res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'access-control-allow-origin': '*' }); res.end(wav); }
    else if (req.url === '/junk.wav') { res.writeHead(200, { 'content-type': 'audio/wav' }); res.end(Buffer.alloc(2000, 7)); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const failed = await playClips([`${base}/ok.wav`, `${base}/junk.wav`, `${base}/missing.wav`], { launch: () => chromium.launch(fs.existsSync(LOCAL) ? { executablePath: LOCAL } : {}) });
    assert.equal(failed.has(`${base}/ok.wav`), false);
    assert.equal(failed.has(`${base}/junk.wav`), true);
    assert.equal(failed.has(`${base}/missing.wav`), true);
  } finally {
    server.close();
  }
});
