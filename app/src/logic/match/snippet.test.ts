import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { normalizeMatchSettings } from './engine';
import { snippetTurns as R, snipResultOf, snippetTurnLimitMs, type SnipResult } from './snippet';
import type { MatchSong } from './types';

const song: MatchSong = {
  id: 'test-001', title: 'Velvet Harbour Lights', artists: ['The Moss Parade'], featuredArtists: [], year: 1984,
  previewUrl: 'https://example.invalid/clip/1.m4a',
};
const title = normalizeMatchSettings({});
const artist = normalizeMatchSettings({ nameTarget: 'artist' });

function go(input: unknown, prev: unknown = null, settings = title, data: unknown = R.initPlayer(null)) {
  return R.answer({ input, prev, song, settings, data, elapsedMs: 1000 });
}

describe('Snippet turn rules', () => {
  it('scores a right guess by the clip it came on', () => {
    CONFIG.snippet.points.forEach((pts, stage) => {
      const a = go({ stage, text: 'velvet harbour lights' });
      expect(a).toMatchObject({ final: true, points: pts, data: { stages: stage } });
      expect((a.r as SnipResult).got).toBe(stage);
    });
    expect(CONFIG.snippet.points).toEqual([1000, 700, 450, 250]);
  });

  it('a pass or a wrong guess goes on to the next clip, then right later scores that clip', () => {
    const p = go({ stage: 0, pass: true });
    expect(p).toMatchObject({ final: false, points: 0 });
    const w = go({ stage: 1, text: 'Something Else' }, p.r);
    expect(w.final).toBe(false);
    expect((w.r as SnipResult).tries.map((t) => [t.stage, t.pass, t.right])).toEqual([[0, true, false], [1, false, false]]);
    expect(w.data).toBeUndefined(); // the tie-break only moves when the song closes
    const r = go({ stage: 3, text: 'Velvet Harbour Lights' }, w.r, title, { stages: 2 });
    expect(r).toMatchObject({ final: true, points: 250, data: { stages: 5 } });
  });

  it('the last clip closes the song with 0 on a wrong guess or a pass', () => {
    const last = CONFIG.snippet.clipSeconds.length - 1;
    const miss = { stages: CONFIG.snippet.clipSeconds.length };
    expect(go({ stage: last, text: 'nope' })).toMatchObject({ final: true, points: 0, data: miss });
    expect(go({ stage: last, pass: true })).toMatchObject({ final: true, points: 0, data: miss });
  });

  it('refuses to go backwards or reuse a clip', () => {
    const p = go({ stage: 1, pass: true });
    for (const stage of [0, 1]) {
      const again = go({ stage, text: 'Velvet Harbour Lights' }, p.r);
      expect(again).toMatchObject({ final: false, points: 0 });
      expect(again.r).toEqual(p.r);
    }
    expect(go({ stage: 2, text: 'Velvet Harbour Lights' }, p.r).points).toBe(450);
  });

  it('junk input never throws and changes nothing', () => {
    const junk = [null, undefined, 5, 'x', [], {}, { stage: 'a' }, { stage: -1, text: 'a' }, { stage: 9, text: 'a' }, { stage: 1.5, text: 'a' },
      { stage: 0 }, { stage: 0, text: '   ' }, { stage: 0, text: 42 }, { stage: 0, pass: 'yes' }];
    for (const input of junk) expect(go(input)).toMatchObject({ final: false, points: 0, r: { tries: [], got: null } });
    expect(go({ stage: 0, pass: true }, 'garbage').final).toBe(false);
    expect(snipResultOf({ tries: [null, { stage: 'x' }, { stage: 1, pass: true }], got: 'x' })).toEqual({ tries: [{ stage: 1, text: '', pass: true, right: false }], got: null });
  });

  it('checks the title or the artist as the match asks', () => {
    expect(go({ stage: 0, text: 'The Moss Parade' }, null, title).final).toBe(false);
    expect(go({ stage: 0, text: 'Velvet Harbour Lights' }, null, artist).final).toBe(false);
    expect(go({ stage: 0, text: 'moss parade' }, null, artist)).toMatchObject({ final: true, points: 1000 });
  });

  it('give up and timeout close the song with 0 and keep the tries', () => {
    const p = go({ stage: 0, pass: true });
    const g = go({ giveUp: true }, p.r, title, { stages: 1 });
    expect(g).toMatchObject({ final: true, points: 0, data: { stages: 1 + CONFIG.snippet.clipSeconds.length } });
    expect((g.r as SnipResult).tries).toHaveLength(1);
    const t = R.timeout({ prev: null, song, settings: title, data: null });
    expect(t).toMatchObject({ final: true, points: 0, r: { tries: [], got: null }, data: { stages: CONFIG.snippet.clipSeconds.length } });
  });

  it('time limit covers every clip, window and pause; tie-break reads the total answer time', () => {
    const c = CONFIG.snippet;
    expect(R.limitMs(title)).toBe(snippetTurnLimitMs());
    expect(snippetTurnLimitMs()).toBe(c.countdownMs + 19_000 + (4 * c.windowSeconds + 2) * 1000 + 3 * c.nextClipMs); // 2 extra seconds after the 1-second clip
    expect(R.tiebreak({ stages: 7, timeMs: 12_345 })).toBe(12_345);
    expect(R.tiebreak({ stages: 7 })).toBe(0); // a match started before the time was recorded
    expect(R.tiebreak('junk')).toBe(0);
    expect(R.publicInfo({ stages: 3, timeMs: 900 })).toEqual({ stages: 3, timeMs: 900 });
  });

  it('a right answer adds its answer time; a miss adds none', () => {
    const at = (input: unknown, data: unknown, elapsedMs: number) => R.answer({ input, prev: null, song, settings: title, data, elapsedMs });
    expect(at({ stage: 0, text: 'Velvet Harbour Lights' }, { stages: 0, timeMs: 4_000 }, 2_500).data).toEqual({ stages: 0, timeMs: 6_500 });
    const last = CONFIG.snippet.clipSeconds.length - 1;
    expect(at({ stage: last, text: 'nope' }, { stages: 0, timeMs: 4_000 }, 30_000).data).toEqual({ stages: last + 1, timeMs: 4_000 });
    expect(R.timeout({ prev: null, song, settings: title, data: { stages: 0, timeMs: 4_000 } }).data).toEqual({ stages: last + 1, timeMs: 4_000 });
  });
});
