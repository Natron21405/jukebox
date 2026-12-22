// Checks that Daily clips exist and really play, before a day is uploaded and again shortly before it goes live.
// Nathan (2026-12-21): Daily songs must be tested ahead of time, so a song never fails to play for a player.
// Audio is never downloaded or saved: the probe is a HEAD / 2-byte ranged GET, and the play check streams the clip in a
// muted headless browser, the same way a phone streams it, for a couple of seconds. Results name song ids only.
import { chromium } from 'playwright';

export const CLIP_CHECK = {
  timeoutMs: 20000,   // per clip, for the probe and for the play check
  minBytes: 100_000,  // a 30 s preview is ~1 MB; anything this small is a stub or an error page
  playSeconds: 2,     // the clip must actually advance this far while playing
  tries: 2,           // a clip fails only if it fails this many times in a row (not one network blip)
};

const isAudio = (res) => res && (res.status === 200 || res.status === 206) && /^audio\//i.test(res.headers.get('content-type') || '');

/** Size from Content-Length (HEAD) or the total in Content-Range (ranged GET); null when the server gives neither. */
function sizeOf(res) {
  const range = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
  if (range) return Number(range[1]);
  const len = Number(res.headers.get('content-length'));
  return res.status === 200 && len > 2 ? len : null;
}

/** Does the clip answer with audio of a real size? -> null when fine, else a short reason. */
export async function probeClip(url, fetchImpl = fetch) {
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return 'no clip address';
  const signal = () => AbortSignal.timeout(CLIP_CHECK.timeoutMs);
  let res = null;
  try { res = await fetchImpl(url, { method: 'HEAD', signal: signal() }); } catch { /* try a ranged GET */ }
  if (!isAudio(res) || sizeOf(res) === null) {
    try {
      res = await fetchImpl(url, { method: 'GET', headers: { Range: 'bytes=0-1' }, signal: signal() });
      try { await res.body?.cancel(); } catch { /* ignore */ }
    } catch { return 'no answer'; }
  }
  if (!res || (res.status !== 200 && res.status !== 206)) return `HTTP ${res ? res.status : '?'}`;
  if (!isAudio(res)) return 'not audio';
  const size = sizeOf(res);
  if (size !== null && size < CLIP_CHECK.minBytes) return 'too short';
  return null;
}

/** Plays each clip (muted) in headless Chromium until it has advanced playSeconds. -> Map url -> reason for failures. */
export async function playClips(urls, { launch = () => chromium.launch() } = {}) {
  const failed = new Map();
  if (!urls.length) return failed;
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<audio id="a" muted preload="auto"></audio>');
    for (const url of urls) {
      const reason = await page.evaluate(({ url, secs, ms }) => new Promise((resolve) => {
        const a = document.getElementById('a');
        const done = (r) => { clearTimeout(t); a.onerror = a.ontimeupdate = null; a.pause(); a.removeAttribute('src'); a.load(); resolve(r); };
        const t = setTimeout(() => done('did not play'), ms);
        a.onerror = () => done('will not play');
        a.ontimeupdate = () => { if (a.currentTime >= secs) done(null); };
        a.muted = true;
        a.src = url;
        a.play().catch(() => done('will not play'));
      }), { url, secs: CLIP_CHECK.playSeconds, ms: CLIP_CHECK.timeoutMs });
      if (reason) failed.set(url, reason);
    }
  } finally {
    await browser.close();
  }
  return failed;
}

/**
 * Checks every clip: probe, then a real play. Each failing clip gets CLIP_CHECK.tries chances.
 * clips: [{ id, url }] -> [{ id, reason }] for the ones that fail (empty when all play).
 */
export async function checkClips(clips, { fetchImpl = fetch, play = playClips } = {}) {
  let bad = new Map();
  let todo = clips;
  for (let attempt = 0; attempt < CLIP_CHECK.tries && todo.length; attempt++) {
    bad = new Map();
    const probed = [];
    for (const c of todo) {
      const reason = await probeClip(c.url, fetchImpl);
      if (reason) bad.set(c.id, reason); else probed.push(c);
    }
    const notPlaying = await play(probed.map((c) => c.url));
    for (const c of probed) if (notPlaying.has(c.url)) bad.set(c.id, notPlaying.get(c.url));
    todo = todo.filter((c) => bad.has(c.id));
  }
  return [...bad].map(([id, reason]) => ({ id, reason }));
}
