import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { blitzPoints } from '../speed';
import { blitzTurns, type BzData, type BzResult } from './blitz';
import { normalizeMatchSettings } from './engine';
import type { AnswerArgs } from './rules';
import type { MatchSong } from './types';

/** A made-up song (never a real one). */
const song: MatchSong = {
  id: 'test-001', title: 'Paper Lantern Waltz', artists: ['The Fake Band'], featuredArtists: [], year: 1984,
  previewUrl: 'https://example.invalid/clip/1.m4a',
};
const title = normalizeMatchSettings({});
const artist = normalizeMatchSettings({ nameTarget: 'artist' });
const go = (a: Partial<AnswerArgs>) => blitzTurns.answer({ input: null, prev: null, song, settings: title, data: blitzTurns.initPlayer(null), elapsedMs: 0, ...a });

describe('Blitz turn rules', () => {
  it('times a song for blitzSeconds', () => {
    expect(blitzTurns.limitMs(title)).toBe(CONFIG.blitz.seconds * 1000);
    expect(blitzTurns.limitMs({ ...title, blitzSeconds: 25 })).toBe(25_000);
  });

  it('a right first try scores by its time, closes the song and adds its time to the tie-break', () => {
    const out = go({ input: { text: 'paper lantern waltz' }, elapsedMs: 6800 });
    expect(out.final).toBe(true);
    expect(out.points).toBe(blitzPoints(6800, title.blitzSeconds));
    expect(out.r).toEqual({ tries: [{ text: 'paper lantern waltz', right: true, ms: 6800 }], rightMs: 6800 });
    expect(out.data).toEqual({ timeMs: 6800, fastMs: 6800, named: 1 });
    expect(blitzTurns.tiebreak(out.data)).toBe(6800);
  });

  it('a wrong first try is not final; a right second try scores', () => {
    const one = go({ input: { text: 'Glass Canyon' }, elapsedMs: 3000 });
    expect(one).toMatchObject({ final: false, points: 0 });
    expect(one.data).toBeUndefined();
    const two = go({ input: { text: 'Paper Lantern Waltz' }, prev: one.r, elapsedMs: 9000, data: { timeMs: 1000, fastMs: 1000, named: 1 } });
    expect(two.final).toBe(true);
    expect(two.points).toBe(blitzPoints(9000, title.blitzSeconds));
    expect((two.r as BzResult).tries.map((t) => t.right)).toEqual([false, true]);
    expect(two.data).toEqual({ timeMs: 10_000, fastMs: 1000, named: 2 });
    expect(blitzTurns.tiebreak(two.data)).toBe(1000); // the fastest right answer, not the total
  });

  it('out of tries: final with 0, tie-break unchanged', () => {
    let prev: unknown = null;
    let out = go({});
    for (let i = 0; i < CONFIG.blitz.maxTries; i++) {
      out = go({ input: { text: `Wrong ${i}` }, prev, elapsedMs: 1000 * (i + 1) });
      prev = out.r;
    }
    expect(out).toMatchObject({ final: true, points: 0 });
    expect((out.r as BzResult).tries).toHaveLength(CONFIG.blitz.maxTries);
    expect((out.r as BzResult).rightMs).toBeNull();
    expect(out.data).toBeUndefined();
  });

  it('give up and timeout close with 0 and keep the earlier tries', () => {
    const one = go({ input: { text: 'nope' }, elapsedMs: 2000 });
    const gave = go({ input: { giveUp: true }, prev: one.r, elapsedMs: 20_000 });
    expect(gave).toMatchObject({ final: true, points: 0 });
    expect((gave.r as BzResult).tries).toHaveLength(1);
    const t = blitzTurns.timeout({ prev: one.r, song, settings: title, data: { timeMs: 5, named: 1 } });
    expect(t).toMatchObject({ final: true, points: 0 });
    expect((t.r as BzResult).tries).toHaveLength(1);
    expect(blitzTurns.timeout({ prev: null, song, settings: title, data: null }).r).toEqual({ tries: [], rightMs: null });
  });

  it('junk input is no try and never throws', () => {
    for (const input of [null, 42, 'Paper Lantern Waltz', [], { text: 7 }, { text: '   ' }, { giveUp: 'yes' }]) {
      const out = go({ input });
      expect(out).toMatchObject({ final: false, points: 0, r: { tries: [], rightMs: null } });
    }
    // junk earlier results and data are read as none
    const out = go({ input: { text: 'Paper Lantern Waltz' }, prev: { tries: 'x' }, data: 'junk', elapsedMs: Number.NaN });
    expect(out.final).toBe(true);
    expect(out.data).toEqual({ timeMs: 0, fastMs: 0, named: 1 });
    expect(blitzTurns.tiebreak(null)).toBe(0);
    // a long text is cut
    const long = go({ input: { text: 'x'.repeat(500) } });
    expect((long.r as BzResult).tries[0].text.length).toBe(CONFIG.guessing.maxGuessLength);
  });

  it('title vs artist: only the asked-for name counts', () => {
    expect(go({ input: { text: 'The Fake Band' } }).final).toBe(false);
    expect(go({ input: { text: 'The Fake Band' }, settings: artist }).final).toBe(true);
    expect(go({ input: { text: 'Paper Lantern Waltz' }, settings: artist }).final).toBe(false);
  });

  it('starts players at 0 and shows the running data publicly', () => {
    const d = blitzTurns.initPlayer(null) as BzData;
    expect(d).toEqual({ timeMs: 0, fastMs: 0, named: 0 });
    expect(blitzTurns.publicInfo({ timeMs: 12, named: 2 })).toEqual({ timeMs: 12, fastMs: 12, named: 2 }); // an older match: the total stands in
  });
});
