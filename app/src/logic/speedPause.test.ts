import { describe, expect, it } from 'vitest';
import {
  CONFIG, blitzClock, blitzLive, liveNow, livePausedAt, liveSeg, makeBlitzLive, makeSnippetLive, pauseLive, resumeLive, resumeSnippetLive,
  shiftLive, snippetClock, snippetLive, snippetStep, speedPaused, suddenSettled,
} from '.';

describe('Pause in the speed games (live timing)', () => {
  const t0 = 1_000_000;

  it('pausedAt freezes the Blitz clock: points on offer and time left stand still', () => {
    const live = pauseLive(makeBlitzLive(t0, 20), t0 + 5000);
    expect(livePausedAt(live)).toBe(t0 + 5000);
    const a = blitzClock(blitzLive(live), t0 + 5000);
    const b = blitzClock(blitzLive(live), t0 + 60_000);
    expect(a).toEqual({ phase: 'playing', elapsedMs: 5000, msLeft: 15_000 });
    expect(b).toEqual(a);
    expect(pauseLive(live, t0 + 9000).pausedAt).toBe(t0 + 5000); // a second Pause keeps the first time
  });

  it('resume moves every time on by the length of the pause and counts the resume', () => {
    const paused = pauseLive(makeBlitzLive(t0, 20), t0 + 5000);
    const back = blitzLive(resumeLive(paused, t0 + 65_000))!;
    expect(back.pausedAt).toBeUndefined();
    expect(back.startAt).toBe(t0 + 60_000);
    expect(back.endsAt).toBe(t0 + 80_000);
    expect(liveSeg(back)).toBe(1);
    expect(blitzClock(back, t0 + 65_000)).toEqual({ phase: 'playing', elapsedMs: 5000, msLeft: 15_000 });
    expect(resumeLive(back, t0 + 70_000)).toEqual(back); // not paused: unchanged
    expect(makeBlitzLive(back.startAt + 200, 20, liveSeg(back)).seg).toBe(1); // a re-stamp keeps the count
  });

  it('a pause in the "Get ready" countdown keeps the seconds to go', () => {
    const live = pauseLive(makeBlitzLive(t0 + 3000, 20), t0 + 1000);
    expect(blitzClock(blitzLive(live), t0 + 50_000)).toEqual({ phase: 'ready', msToStart: 2000 });
    expect(blitzClock(blitzLive(resumeLive(live, t0 + 50_000)), t0 + 50_000)).toEqual({ phase: 'ready', msToStart: 2000 });
  });

  it('Snippet: paused in a clip, Resume plays that clip again from its start; in the window it carries on', () => {
    const live = makeSnippetLive(1, t0);
    const inClip = snippetLive(pauseLive(live, t0 + 1000))!;
    expect(snippetClock(inClip, t0 + 99_000)).toMatchObject({ phase: 'clip', stage: 1, elapsedMs: 1000 });
    const again = resumeSnippetLive(inClip, t0 + 100_000);
    expect(again).toMatchObject({ stage: 1, startAt: t0 + 100_000 + CONFIG.snippet.nextClipMs, seg: 1 });
    expect(again.pausedAt).toBeUndefined();
    const inWindow = snippetLive(pauseLive(live, t0 + 5000))!; // 3 s clip, so 2 s into the window
    const on = resumeSnippetLive(inWindow, t0 + 100_000);
    expect(snippetClock(on, t0 + 100_000)).toMatchObject({ phase: 'window', msLeft: CONFIG.snippet.windowSeconds * 1000 - 2000 });
    expect(snippetStep(inWindow, t0 + 999_999, ['a'], [])).toBe('wait'); // nothing moves on while paused
  });

  it('shiftLive moves only the times; speedPaused reads the row or the live timing', () => {
    expect(shiftLive({ stage: 2, startAt: 10, clipEndsAt: 20, endsAt: 30, pausedAt: 15 }, 5)).toEqual({ stage: 2, startAt: 15, clipEndsAt: 25, endsAt: 35, seg: 1 });
    expect(liveNow({ pausedAt: 5 }, 9)).toBe(5);
    expect(liveNow({}, 9)).toBe(9);
    expect(speedPaused({ paused_remaining_ms: 100, live: {} })).toBe(true);
    expect(speedPaused({ paused_remaining_ms: null, live: { pausedAt: 1 } })).toBe(true);
    expect(speedPaused({ paused_remaining_ms: null, live: { startAt: 1 } })).toBe(false);
    expect(speedPaused(null)).toBe(false);
  });
});

describe('suddenSettled (Snippet sudden death ends early once the places are decided)', () => {
  const right = (playerId: string) => ({ playerId, verdict: 'right' as const });
  const wrong = (playerId: string) => ({ playerId, verdict: 'wrong' as const });
  const pending = (playerId: string) => ({ playerId, verdict: null });

  it('three tied: two have it, the third is 3rd whatever happens', () => {
    expect(suddenSettled(['a', 'b', 'c'], [right('a'), right('b')], 2)).toBe(true);
  });
  it('three tied, one has it: the other two still race for 2nd', () => {
    expect(suddenSettled(['a', 'b', 'c'], [right('a')], 2)).toBe(false);
    expect(suddenSettled(['a', 'b', 'c'], [right('a'), wrong('b'), wrong('b')], 2)).toBe(true); // b is out: c can only be 2nd
  });
  it('two tied, one has it: settled', () => {
    expect(suddenSettled(['a', 'b'], [right('b')], 2)).toBe(true);
  });
  it('nobody has it yet: wait, even with one player left (they may still win it)', () => {
    expect(suddenSettled(['a', 'b'], [wrong('a'), wrong('a')], 2)).toBe(false);
    expect(suddenSettled(['a', 'b'], [wrong('a'), wrong('a'), wrong('b'), wrong('b')], 2)).toBe(true); // everyone is out
  });
  it('a guess not checked yet counts as still trying', () => {
    expect(suddenSettled(['a', 'b', 'c'], [right('a'), wrong('b'), pending('b')], 2)).toBe(false);
  });
  it('nobody expected: not settled', () => {
    expect(suddenSettled([], [], 2)).toBe(false);
  });
});
