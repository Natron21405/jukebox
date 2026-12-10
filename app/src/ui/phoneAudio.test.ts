// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createPhoneAudio, type PhoneClipPlayer } from './phoneAudio';

/** A clip player whose segments fail (or not) on request. */
function fakeClips() {
  let onErr: () => void = () => undefined;
  const calls: string[] = [];
  let fail: Error | null = null;
  const p: PhoneClipPlayer = {
    play: async () => undefined, pause: () => undefined, resume: async () => undefined, stop: () => { calls.push('stop'); },
    unlock: async () => undefined, beep: async () => undefined, onError: (fn) => { onErr = fn; },
    playSegment: async (req) => { calls.push(`seg ${req.offsetSeconds}`); if (fail) throw fail; return Date.now(); },
  };
  return { p, calls, error: () => onErr(), failWith: (e: Error | null) => { fail = e; } };
}

describe('phone sound in the speed games: a clip that will not play', () => {
  afterEach(() => document.body.replaceChildren());

  it('shows "Song won’t play · tap to retry", and a tap starts it again', async () => {
    const f = fakeClips();
    const audio = createPhoneAudio({ player: f.p });
    const btn = () => document.querySelector<HTMLButtonElement>('[data-action=play-sound]')!;
    f.failWith(new Error('network'));
    audio.segment({ url: 'https://audio.invalid/x.m4a', offsetSeconds: 1.5, startAt: Date.now(), lengthMs: 1000 });
    await new Promise((r) => setTimeout(r, 0));
    expect(btn().hidden).toBe(false);
    expect(btn().textContent).toContain('Song won’t play');
    f.failWith(null);
    btn().click();
    await new Promise((r) => setTimeout(r, 0));
    expect(f.calls.filter((c) => c.startsWith('seg'))).toHaveLength(2);
    expect(btn().hidden).toBe(true);
    // A load error reported later (the element's error event) also offers the retry.
    f.error();
    expect(btn().hidden).toBe(false);
    audio.stopSegment();
    expect(btn().hidden).toBe(true);
    audio.stop();
  });
});
