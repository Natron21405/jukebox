import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { seededRng } from '../rng';
import { normalizeMatchSettings } from './engine';
import { timelineOf, timelineTurns as T, type TlResult } from './timeline';
import type { MatchSong } from './types';

const settings = normalizeMatchSettings({});
const song = (year: number, id = `test-${year}`): MatchSong => ({
  id, title: 'Paper Lantern', artists: ['The Fake Band'], featuredArtists: [], year, previewUrl: 'https://example.invalid/a.m4a',
});
const start = { timeline: [{ year: 1980, starter: true }, { year: 2000, starter: true }] };
const answer = (input: unknown, data: unknown = start, s = song(1990)) =>
  T.answer({ input, prev: null, song: s, settings, data, elapsedMs: 1000 });

describe('Timeline turn rules', () => {
  it('draws one starting pair for the match and gives every player a copy of it', () => {
    const shared = T.initShared(seededRng(7));
    const cards = shared as Array<{ year: number; starter?: boolean }>;
    expect(cards).toHaveLength(2);
    expect(cards[0].year).toBeLessThan(cards[1].year);
    expect(cards[0].year).toBeGreaterThanOrEqual(CONFIG.timeline.startYearMin);
    expect(cards[1].year).toBeLessThanOrEqual(CONFIG.timeline.startYearMax);
    const a = T.initPlayer(shared);
    const b = T.initPlayer(shared);
    expect(timelineOf(a)).toEqual(cards);
    expect(timelineOf(b)).toEqual(cards);
    timelineOf(a)[0].year = 1; // copies, not the shared array
    expect(timelineOf(a)).toEqual(cards);
    expect((a as { timeline: unknown[] }).timeline).not.toBe(cards);
  });

  it('a right placement adds the card and scores 1', () => {
    const out = answer({ slot: 1 });
    expect(out.final).toBe(true);
    expect(out.points).toBe(1);
    expect(out.r).toEqual({ slot: 1, correct: true, before: 1980, after: 2000, cards: 3 } satisfies TlResult);
    expect(timelineOf(out.data).map((c) => c.year)).toEqual([1980, 1990, 2000]);
    expect(timelineOf(out.data)[1].songId).toBe('test-1990');
  });

  it('a wrong placement adds nothing and scores 0', () => {
    const out = answer({ slot: 0 });
    expect(out.points).toBe(0);
    expect(out.r).toEqual({ slot: 0, correct: false, before: null, after: 1980, cards: 2 });
    expect(timelineOf(out.data)).toHaveLength(2);
  });

  it('equal years fit either side', () => {
    expect(answer({ slot: 0 }, start, song(1980)).points).toBe(1);
    expect(answer({ slot: 1 }, start, song(1980)).points).toBe(1);
    expect(answer({ slot: 2 }, start, song(2000)).points).toBe(1);
  });

  it('junk input is no answer and never throws', () => {
    for (const input of [null, undefined, 'x', 3, [], {}, { slot: null }, { slot: -1 }, { slot: 3 }, { slot: 1.5 }, { slot: '1' }, { slot: NaN }]) {
      const out = answer(input);
      expect(out.points).toBe(0);
      expect(out.final).toBe(true);
      expect((out.r as TlResult).slot).toBeNull();
      expect((out.r as TlResult).cards).toBe(2);
    }
  });

  it('junk running data reads as an empty timeline (any slot 0 then fits)', () => {
    expect(timelineOf(null)).toEqual([]);
    expect(timelineOf({ timeline: [{ year: 'x' }, 5, { year: 1990 }] })).toEqual([{ year: 1990 }]);
    expect(answer({ slot: 0 }, 'junk').points).toBe(1);
  });

  it('time-up closes the song with no points and the timeline unchanged', () => {
    const out = T.timeout({ prev: null, song: song(1990), settings, data: start });
    expect(out).toMatchObject({ points: 0, final: true, r: { slot: null, correct: false, cards: 2 } });
    expect(out.data).toBeUndefined();
  });

  it('time limit, public card count and a shared place on a tie', () => {
    expect(T.limitMs(settings)).toBe(settings.roundSeconds * 1000);
    expect(T.publicInfo(start)).toEqual({ cards: 2 });
    expect(T.publicInfo(null)).toEqual({ cards: 0 });
    expect(T.tiebreak(start)).toBe(T.tiebreak({ timeline: [] }));
  });
});
