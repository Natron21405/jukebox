/**
 * Clip segments for the speed games (Blitz, Snippet), on the host screen and on phones: play Apple's preview (streamed
 * from its URL, never saved) from a given offset, starting at a given time, for a given length, and report when the
 * audio really started.
 *
 * - The clip loads as soon as it is asked for, so it buffers during the "Get ready" countdown.
 * - It starts at `startAt` (local Date.now() ms; convert from server time with the clock offset). Asked late (a phone
 *   that joins or reloads mid-song), it starts at once, further into the clip, so it lines up with everyone else.
 * - The stop timer starts on the audio's "playing" event, so a clip that buffered late still plays its full length
 *   (about 50 ms accuracy). iPhones ignore volume changes on audio elements, so it is a hard cut.
 * - `started` resolves with the local time at which the segment's offset point sounded (its "zero"), measured from
 *   the playing event and the element's position. A late or slow start shows up as a later zero.
 *
 * Phones seek with a media fragment (`url#t=1.5`), which iPhones honour before the first sample; setting currentTime
 * is only a fallback for a late start.
 */
export interface SegmentRequest {
  url: string;
  /** Seconds into the preview where the segment starts (e.g. CONFIG.blitz.clipStartSeconds). */
  offsetSeconds: number;
  /** Local epoch ms (Date.now() clock) when the segment should start sounding. */
  startAt: number;
  /** How long it plays, timed from the audio's "playing" event. Null: until the preview ends or stop(). */
  lengthMs: number | null;
}

export interface SegmentHandle {
  /** Local ms at which the segment's offset point sounded. Rejects with NotAllowedError when sound is blocked. */
  started: Promise<number>;
  /** Stop and forget it (also clears its timers). */
  cancel(): void;
}

/** A segment URL: the preview with a media fragment for the offset (none below a tenth of a second). */
export const segmentUrl = (url: string, offsetSeconds: number) => (offsetSeconds >= 0.1 ? `${url}#t=${offsetSeconds.toFixed(1)}` : url);

/** Play a segment on one audio element (the element the page already uses, so a phone's earlier tap still counts). */
export function playSegmentOn(a: HTMLAudioElement, req: SegmentRequest, now: () => number = Date.now): SegmentHandle {
  let cancelled = false;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let onPlaying: (() => void) | null = null;
  const cleanup = () => { clearTimeout(startTimer); clearTimeout(stopTimer); if (onPlaying) a.removeEventListener('playing', onPlaying); onPlaying = null; };

  // Asked late (a resume after Pause, a reload mid-song): the media fragment starts it further in already, which iPhones
  // honour more reliably than a seek. go() still seeks if it got later than that while loading.
  const lateAtLoad = Math.max(0, now() - req.startAt);
  const fragAt = req.offsetSeconds + (lateAtLoad > 300 ? lateAtLoad / 1000 : 0);
  a.preload = 'auto';
  a.src = segmentUrl(req.url, fragAt);
  a.load();

  const started = new Promise<number>((resolve, reject) => {
    onPlaying = () => {
      if (cancelled) return;
      if (onPlaying) a.removeEventListener('playing', onPlaying);
      onPlaying = null;
      const t = now();
      const into = Math.max(0, (a.currentTime - req.offsetSeconds) * 1000); // how far past the offset it already is
      if (req.lengthMs !== null) stopTimer = setTimeout(() => { if (!cancelled) a.pause(); }, Math.max(0, req.lengthMs - into));
      resolve(t - into);
    };
    a.addEventListener('playing', onPlaying);
    const go = () => {
      if (cancelled) return;
      const at = req.offsetSeconds + (now() - req.startAt) / 1000;
      // Later than the fragment by more than a little: jump ahead so this device lines up with the rest.
      if (at - fragAt > 0.3) { try { a.currentTime = at; } catch { /* not seekable yet: start at the fragment */ } }
      a.play().catch((e: unknown) => { if (!cancelled) { cleanup(); reject(e); } });
    };
    startTimer = setTimeout(go, Math.max(0, req.startAt - now()));
  });
  started.catch(() => undefined); // callers that do not listen must not see an unhandled rejection

  return {
    started,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cleanup();
      a.pause();
    },
  };
}

/** The part of a clip player that a segment needs. Players without playSegment (simple test fakes) get a fallback. */
export interface SegmentCapable {
  play(url: string, atSeconds?: number): Promise<void>;
  stop(): void;
  playSegment?(req: SegmentRequest): Promise<number>;
}

/**
 * Play a segment with any clip player: its own playSegment when it has one; otherwise wait until startAt, call play()
 * and report startAt (enough for tests and simple players).
 */
export function playSegmentWith(player: SegmentCapable, req: SegmentRequest, now: () => number = Date.now): Promise<number> {
  if (player.playSegment) return player.playSegment(req);
  return new Promise((resolve, reject) => {
    setTimeout(() => { player.play(req.url, req.offsetSeconds).then(() => resolve(Math.max(req.startAt, now())), reject); }, Math.max(0, req.startAt - now()));
  });
}
