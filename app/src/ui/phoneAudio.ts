import { audioOutput, isPaused, modeInfo, normalizeSettings, timeLeftMs } from '../logic';
import type { PublicRoomState } from '../net';
import { h } from './dom';
import { icon } from './kit';
import { playSegmentOn, playSegmentWith, type SegmentHandle, type SegmentRequest } from './clipSegment';

/**
 * Sound on the phones (setup screen "Sound: Phones"). Each phone streams the round's clip from Apple's URL (never a
 * copy), starting where the song has got to, so a phone that joins or reloads mid-song lines up with the others.
 * It pauses with the host's Pause and stops when the round closes.
 *
 * Phones only allow sound after a tap. Any tap on the page (Join, the lobby's "Turn on sound", picking a year) unlocks
 * it; if a clip is blocked anyway, a "Tap to hear the song" button floats at the top of the screen (clear of Lock In) until it plays.
 */
export interface PhoneClipPlayer {
  /** Load `url` and play it from `atSeconds`. Rejects with NotAllowedError when the phone has not been tapped yet. */
  play(url: string, atSeconds: number): Promise<void>;
  pause(): void;
  resume(): Promise<void>;
  stop(): void;
  /** Called inside a tap: plays a tiny silent sound so later clips may start without a tap. */
  unlock(): Promise<void>;
  /** A short soft beep, so a player can check their volume in the lobby (also unlocks). */
  beep(): Promise<void>;
  onError(fn: () => void): void;
  /** Speed games: play a segment (see clipSegment.ts); resolves with the local time the audio really started. */
  playSegment?(req: SegmentRequest): Promise<number>;
}

/** A WAV file of `seconds` of a sine tone (`hz` 0 = silence), as a data URL. Tiny, so it is built on the spot. */
function toneUrl(seconds: number, hz: number, volume = 0.2): string {
  const rate = 8000;
  const n = Math.max(1, Math.round(rate * seconds));
  const bytes = new Uint8Array(44 + n * 2);
  const v = new DataView(bytes.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const fade = Math.min(1, i / 200, (n - i) / 200); // no clicks at either end
    v.setInt16(44 + i * 2, hz ? Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 32767 * volume * fade) : 0, true);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `data:audio/wav;base64,${btoa(bin)}`;
}

export function htmlPhoneClipPlayer(): PhoneClipPlayer {
  // One element for everything: on iPhones the element that was started by a tap is the one allowed to play later.
  const a = new Audio();
  a.preload = 'auto';
  a.setAttribute('playsinline', '');
  let fail: () => void = () => undefined;
  let clip = false; // the element holds a clip (errors on the silent or beep sound are not the clip's)
  a.addEventListener('error', () => { if (clip) fail(); });
  let silent = '', bell = '';
  let seg: SegmentHandle | null = null;
  const short = async (url: string) => {
    seg?.cancel(); seg = null;
    clip = false;
    a.src = url;
    await a.play();
  };
  return {
    async play(url, at) {
      seg?.cancel(); seg = null;
      clip = true;
      // A media fragment seeks before the first sample plays, which setting currentTime cannot do reliably on iPhones.
      a.src = at >= 1 ? `${url}#t=${at.toFixed(1)}` : url;
      await a.play();
    },
    pause() { a.pause(); },
    async resume() { if (clip && a.src) await a.play(); },
    playSegment(req) { seg?.cancel(); clip = true; seg = playSegmentOn(a, req); return seg.started; },
    stop() { seg?.cancel(); seg = null; a.pause(); if (clip) { a.removeAttribute('src'); a.load(); clip = false; } },
    async unlock() { if (!clip) await short(silent ||= toneUrl(0.05, 0)); },
    async beep() { if (!clip) await short(bell ||= toneUrl(0.25, 660)); },
    onError(fn) { fail = fn; },
  };
}

export interface PhoneAudio {
  /** Feed every room update. */
  update(s: PublicRoomState | null): void;
  /** True when this room's sound plays on the phones. */
  onPhones(): boolean;
  /** Lobby button: a beep to check the volume (and the tap unlocks sound for the game). */
  test(): Promise<boolean>;
  /**
   * Speed games (Blitz, Snippet): play one clip segment on this phone. `onStarted` gets the local time the audio
   * really started. If the phone blocks sound, the "Tap to hear the song" button shows, and a tap starts it (late, so
   * further in). A new segment or stopSegment() replaces it. The round-following playback above stays off in these games.
   */
  segment(req: SegmentRequest, onStarted?: (startedAt: number) => void): void;
  stopSegment(): void;
  /** True once a tap on this page has let it play sound (iPhones need one before the first song). */
  soundReady(): boolean;
  /** Called when soundReady() changes. */
  onSoundReady(fn: () => void): void;
  stop(): void;
}

/** Seconds into the song: the round length minus the time left (frozen while paused). Under a second counts as the start. */
export function clipOffsetSeconds(s: PublicRoomState, nowMs: number): number {
  const left = timeLeftMs(s.round, nowMs);
  if (left === null) return 0;
  const at = normalizeSettings(s.room.settings).roundSeconds - left / 1000;
  return at < 1 ? 0 : at;
}

export function createPhoneAudio(o: { player?: PhoneClipPlayer; now?: () => number; doc?: Document } = {}): PhoneAudio {
  const doc = o.doc ?? document;
  const now = o.now ?? Date.now;
  let player: PhoneClipPlayer | null = o.player ?? null;
  const get = () => (player ??= htmlPhoneClipPlayer());
  let state: PublicRoomState | null = null;
  let roundId = ''; // the round whose clip is loaded
  let playing = false;
  let blocked = false; // the phone refused to play without a tap
  let failed = false;
  let unlocked = false;
  let stopped = false;
  let attempt = 0;

  const btn = h('button', { class: 'ph-sound-btn', type: 'button', 'data-action': 'play-sound' });
  btn.hidden = true; // a tap on it is handled by onTap below, like any other tap on the page
  doc.body.append(btn);

  const paint = () => {
    const segTrouble = (segBlocked || segFailed) && !!seg;
    btn.hidden = stopped || !(((blocked || failed) && want()) || segTrouble);
    btn.classList.toggle('mid', segTrouble); // the speed games' answer box sits at the top: keep clear of it
    btn.replaceChildren(icon('speaker', 22), failed || (segFailed && !!seg) ? 'Song won’t play · tap to retry' : 'Tap to hear the song');
  };

  const onPhones = () => !!state && audioOutput(state.room.settings) === 'phones';
  /** The clip should be sounding (or paused) right now. */
  const want = () => {
    const s = state;
    return !!s && onPhones() && !modeInfo(s.room.mode).speed && s.room.status === 'playing' && !!s.round && s.round.game_no === s.room.game_no
      && s.round.status === 'open' && !!s.round.clip_url;
  };

  // Speed games: one segment at a time, asked for by the game's screen.
  let seg: { req: SegmentRequest; onStarted?: (t: number) => void } | null = null;
  let segBlocked = false;
  let segFailed = false; // the clip would not load or play (a tap retries, further in)
  function startSegment() {
    if (stopped || !seg) return;
    const mine = seg;
    segBlocked = false; segFailed = false; paint();
    playSegmentWith(get(), mine.req).then((t) => {
      if (seg !== mine) return;
      unlocked = true; mine.onStarted?.(t); paint();
    }).catch((e: unknown) => {
      if (seg !== mine) return;
      if (e instanceof DOMException && e.name === 'NotAllowedError') { segBlocked = true; paint(); }
      else if (!(e instanceof DOMException && e.name === 'AbortError')) { segFailed = true; paint(); }
    });
  }

  function start() {
    if (stopped || !want() || isPaused(state!.round)) return;
    const s = state!;
    const mine = ++attempt;
    roundId = s.round!.id;
    playing = true; blocked = false; failed = false; // one tap fires touchend and click: the second must not restart it
    get().play(s.round!.clip_url!, clipOffsetSeconds(s, now())).then(() => {
      if (mine !== attempt) return;
      blocked = false; failed = false; unlocked = true; paint();
    }).catch((e: unknown) => {
      if (mine !== attempt) return;
      playing = false;
      if (e instanceof DOMException && e.name === 'NotAllowedError') blocked = true;
      else if (!(e instanceof DOMException && e.name === 'AbortError')) failed = true; // Abort: a newer clip replaced it
      paint();
    });
  }

  function silence() {
    attempt++;
    if (roundId || playing) get().stop();
    roundId = ''; playing = false; blocked = false; failed = false;
    paint();
  }

  function sync() {
    if (stopped) return;
    if (!want()) { silence(); return; }
    const r = state!.round!;
    if (r.id !== roundId) { start(); return; }
    if (isPaused(r)) { if (playing) { attempt++; playing = false; get().pause(); } paint(); return; }
    if (!playing && !blocked && !failed) {
      playing = true;
      get().resume().catch(() => { playing = false; blocked = true; paint(); });
    }
    paint();
  }

  // Any tap counts: start a blocked clip at once, or unlock sound for the songs to come. The unlock does not wait to
  // know the room plays on the phones: the first taps (Join, or Go on the keyboard) come before the phone knows, and
  // a player who then just waits in the lobby would get a silent first song on an iPhone. A silent blip is harmless
  // in a room whose sound is on the host.
  const onTap = () => {
    if (stopped) return;
    if ((segBlocked || segFailed) && seg) { startSegment(); return; }
    if ((blocked || failed) && want()) { start(); return; }
    if (!unlocked && !playing && !seg) { unlocked = true; void get().unlock().catch(() => { unlocked = false; onUnlock(); }); onUnlock(); }
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Enter') onTap(); };
  let unlockWatchers: Array<() => void> = [];
  const onUnlock = () => { for (const f of unlockWatchers) f(); };
  doc.addEventListener('click', onTap, true);
  doc.addEventListener('touchend', onTap, true);
  doc.addEventListener('keydown', onKey, true);
  get().onError(() => {
    if (stopped) return;
    if (seg) { segFailed = true; paint(); return; } // speed games: offer a retry, like the other games
    if (want()) { failed = true; playing = false; paint(); }
  });

  return {
    update(s) { state = s; sync(); },
    onPhones,
    segment(req, onStarted) {
      seg = { req, onStarted };
      startSegment();
    },
    stopSegment() {
      if (!seg && !segBlocked) return;
      seg = null; segBlocked = false; segFailed = false;
      get().stop();
      paint();
    },
    async test() {
      try { await get().beep(); unlocked = true; onUnlock(); return true; } catch { return false; }
    },
    soundReady: () => unlocked,
    onSoundReady(fn) { unlockWatchers.push(fn); },
    stop() {
      stopped = true;
      if (seg) { seg = null; get().stop(); }
      silence();
      doc.removeEventListener('click', onTap, true);
      doc.removeEventListener('touchend', onTap, true);
      doc.removeEventListener('keydown', onKey, true);
      unlockWatchers = [];
      btn.remove();
    },
  };
}
