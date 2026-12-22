import { describe, expect, it } from 'vitest';
import { applyOverride, buildReveal, everyoneLocked, isPaused, isUsableYear, timeLeftMs, timerExpired, artistResult, type GameSong } from './closestYearRound';

const song: GameSong = { id: 'x-001', title: 'Made Up Tune', artists: ['Zorblat Quartet'], featuredArtists: ['Guest Person'], year: 1990 };

describe('isUsableYear', () => {
  it('accepts whole years in range only', () => {
    expect(isUsableYear(1990)).toBe(true);
    expect(isUsableYear(1899)).toBe(false);
    expect(isUsableYear(2101)).toBe(false);
    expect(isUsableYear(1990.5)).toBe(false);
    expect(isUsableYear(null)).toBe(false);
    expect(isUsableYear('1990')).toBe(false);
  });
});

describe('artistResult', () => {
  it('lets the host override beat the matcher, but never for an empty guess', () => {
    expect(artistResult('Zorblat Quartet', song, null).hit).toBe(true);
    expect(artistResult('Zorblat Quartet', song, false).hit).toBe(false);
    expect(artistResult('totally off', song, true)).toMatchObject({ autoMatched: false, hit: true });
    expect(artistResult('  ', song, true).hit).toBe(false);
  });
  it('never accepts a featured artist', () => {
    expect(artistResult('Guest Person', song, null).hit).toBe(false);
  });
  it('words a wrong artist plainly, and names only the extra name when the right artist is there too', () => {
    expect(artistResult('Somebody Else', song, null).note).toBe('Wrong artist');
    expect(artistResult('Zorblat Quartet, Bob', song, null).note).toBe('“bob” isn’t on this song');
    expect(artistResult('Guest Person', song, null).note).toBe('Only a featured artist');
  });
});

describe('buildReveal', () => {
  it('gives every player a row and scores by the table', () => {
    const r = buildReveal(song, 'normal', ['a', 'b', 'c', 'd'], [
      { playerId: 'a', year: 1990, artist: 'Zorblat Quartet' }, // 750 + 250
      { playerId: 'b', year: 1991, artist: '' },               // 600
      { playerId: 'c', year: 1985, artist: 'nope' },           // 150
      // d: no answer
    ]);
    expect(r.rows.map((x) => x.total)).toEqual([1000, 600, 150, 0]);
    expect(r.rows[3].year).toBeNull();
  });
  it('treats junk years as no answer', () => {
    const r = buildReveal(song, 'normal', ['a'], [{ playerId: 'a', year: 12, artist: '' }]);
    expect(r.rows[0]).toMatchObject({ year: null, total: 0 });
  });
  it('scores nothing in sudden death', () => {
    const r = buildReveal(song, 'sudden_death', ['a'], [{ playerId: 'a', year: 1990, artist: 'Zorblat Quartet' }]);
    expect(r.rows[0].total).toBe(0);
    expect(r.rows[0].distance).toBe(0);
  });
});

describe('applyOverride', () => {
  const base = buildReveal(song, 'normal', ['a', 'b'], [
    { playerId: 'a', year: 1990, artist: 'Zorblat Trio' },
    { playerId: 'b', year: 1990, artist: 'Zorblat Quartet' },
  ]);
  it('adds the bonus when accepted and takes it back when rejected', () => {
    const on = applyOverride(base, song, 'a', true);
    expect(on.scoreDelta).toBe(250);
    expect(on.hitDelta).toBe(1);
    const off = applyOverride(base, song, 'b', false);
    expect(off.scoreDelta).toBe(-250);
    expect(off.hitDelta).toBe(-1);
    const back = applyOverride(on.reveal, song, 'a', null);
    expect(back.scoreDelta).toBe(-250);
  });
  it('does not touch other rows', () => {
    const on = applyOverride(base, song, 'a', true);
    expect(on.reveal.rows[1]).toEqual(base.rows[1]);
  });
});

describe('everyoneLocked', () => {
  const ps = [{ id: 'a', connected: true }, { id: 'b', connected: true }, { id: 'c', connected: false }];
  it('ignores disconnected players', () => {
    expect(everyoneLocked(ps, ['a'])).toBe(false);
    expect(everyoneLocked(ps, ['a', 'b'])).toBe(true);
  });
  it('narrows to the contenders and never fires with nobody expected', () => {
    expect(everyoneLocked(ps, ['a'], ['a'])).toBe(true);
    expect(everyoneLocked(ps, [], ['c'])).toBe(false);
    expect(everyoneLocked([], [])).toBe(false);
  });
});

describe('timeLeftMs / isPaused', () => {
  const end = new Date(10_000).toISOString();
  it('counts down to ends_at and never goes below zero', () => {
    expect(timeLeftMs({ ends_at: end }, 4_000)).toBe(6_000);
    expect(timeLeftMs({ ends_at: end }, 12_000)).toBe(0);
    expect(isPaused({ ends_at: end })).toBe(false);
  });
  it('is frozen at the stored time while paused, whatever the clock says', () => {
    const r = { ends_at: null, paused_remaining_ms: 12_000 };
    expect(isPaused(r)).toBe(true);
    expect(timeLeftMs(r, 0)).toBe(12_000);
    expect(timeLeftMs(r, 99_999)).toBe(12_000);
    expect(timerExpired(r.ends_at, 99_999)).toBe(false);
  });
  it('has no time without a round or a timer', () => {
    expect(timeLeftMs(null, 0)).toBeNull();
    expect(timeLeftMs({ ends_at: null }, 0)).toBeNull();
  });
});

describe('timerExpired', () => {
  it('compares against ends_at', () => {
    const end = new Date(1000).toISOString();
    expect(timerExpired(end, 999)).toBe(false);
    expect(timerExpired(end, 1000)).toBe(true);
    expect(timerExpired(null, 1e15)).toBe(false);
  });
});
