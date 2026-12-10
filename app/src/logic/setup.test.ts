import { describe, expect, it } from 'vitest';
import { CONFIG } from './config';
import { ALL_DECADES } from './decades';
import { MODE_LABELS, MODES } from './modes';
import {
  defaultSetup, gameFacts, gameFactsLine, hostAgainLabel, moreChanged, moreSummary, recallSetup, rememberSetup, resetMore,
  settingsOf, setupOf, switchGame,
} from './setup';

const ALL_MIX = { genres: true, popularity: true };
const NO_MIX = { genres: false, popularity: false };
const text = (parts: Array<{ text: string }>) => parts.map((p) => p.text).join(' · ');

describe('game setup (pure)', () => {
  it('display names come from the registry', () => {
    expect(MODE_LABELS).toEqual({ closest_year: 'Closest Year', timeline: 'Timeline', blitz: 'Blitz', snippet: 'Snippet' });
    for (const m of MODES) expect(m.blurb.length).toBeGreaterThan(20);
  });

  it('each game starts from its own defaults; the shared choices are the standard game', () => {
    const cy = defaultSetup();
    expect(cy.mode).toBe('closest_year');
    expect([cy.rounds, cy.roundSeconds, cy.audio, cy.decades.length]).toEqual([15, 40, 'host', ALL_DECADES.length]);
    const blitz = defaultSetup('blitz');
    expect([blitz.blitzSongs, blitz.blitzSeconds, blitz.nameTarget]).toEqual([15, 20, 'title']);
    expect(defaultSetup('snippet').snippetSongs).toBe(12);
    expect(defaultSetup('timeline').targetCards).toBe(12);
  });

  it('the room settings read back as the same setup', () => {
    const d = { ...defaultSetup('blitz'), blitzSongs: 9, blitzSeconds: 25, nameTarget: 'artist' as const, decades: [1980, 1990], lateJoin: false, audio: 'phones' as const };
    expect(setupOf({ mode: 'blitz', settings: settingsOf(d) })).toEqual(d);
    expect(setupOf({ mode: 'nonsense', settings: {} }).mode).toBe('closest_year');
  });

  it('More options summary: the song mix, the game’s timer, and auto-advance / late joiners only when changed', () => {
    expect(text(moreSummary(defaultSetup(), ALL_MIX))).toBe('All songs · All decades · All genres · 40 s to answer');
    expect(text(moreSummary(defaultSetup('timeline'), NO_MIX))).toBe('All decades · 40 s to answer');
    expect(text(moreSummary(defaultSetup('blitz'), ALL_MIX))).toBe('All songs · All decades · All genres · 20 s per song');
    expect(text(moreSummary(defaultSetup('snippet'), ALL_MIX))).toBe('All songs · All decades · All genres'); // no timer
    const changed = moreSummary({ ...defaultSetup('blitz'), blitzSeconds: 30, autoAdvance: 10, lateJoin: false, decades: [1980] }, NO_MIX);
    expect(text(changed)).toBe('80s only · 30 s per song · Next song after 10 s · No late joiners');
    expect(changed.every((p) => p.changed)).toBe(true);
    // A Closest Year timer of 20 is a change; Blitz's 20 is its default.
    expect(moreSummary({ ...defaultSetup(), roundSeconds: 20 }, NO_MIX).find((p) => p.key === 'roundSeconds')!.changed).toBe(true);
  });

  it('Reset to defaults puts back the song mix and this game’s pacing; game, sound, length and names stay', () => {
    const d = { ...defaultSetup('blitz'), blitzSongs: 7, nameTarget: 'artist' as const, audio: 'phones' as const, blitzSeconds: 30, autoAdvance: 10, decades: [1990], roundSeconds: 60 };
    expect(moreChanged(d)).toBe(true);
    const r = resetMore(d);
    expect(moreChanged(r)).toBe(false);
    expect([r.blitzSongs, r.nameTarget, r.audio, r.blitzSeconds, r.autoAdvance, r.decades.length]).toEqual([7, 'artist', 'phones', 20, 0, ALL_DECADES.length]);
    expect(r.roundSeconds).toBe(60); // another game's timer is not this game's to reset
  });

  it('lobby facts come from the registry', () => {
    expect(gameFactsLine('blitz', {})).toBe('Song title · 15 songs · 20 s per song');
    expect(gameFactsLine('snippet', { nameTarget: 'artist' })).toBe('Artist · 12 songs');
    expect(gameFactsLine('closest_year', { rounds: 10 })).toBe('10 rounds · 40 s to answer');
    expect(gameFactsLine('timeline', {})).toBe('12 cards to win · 40 s to answer');
    expect(gameFacts('timeline', {}).map((f) => f.key)).toEqual(['targetCards', 'roundSeconds']);
  });

  it('remembers each game’s own length and pacing; sound and song mix are shared', () => {
    let mem: unknown = null;
    mem = rememberSetup(mem, { ...defaultSetup('closest_year'), rounds: 20, roundSeconds: 30, audio: 'phones', decades: [1970, 1980] });
    mem = rememberSetup(mem, { ...defaultSetup('blitz'), blitzSongs: 8, blitzSeconds: 25, nameTarget: 'artist', autoAdvance: 10, audio: 'host', decades: [1990] });
    const stored = JSON.parse(JSON.stringify(mem)); // as it comes back from storage
    expect(stored.last).toBe('blitz');
    const blitz = recallSetup(stored);
    expect([blitz.mode, blitz.blitzSongs, blitz.blitzSeconds, blitz.nameTarget, blitz.autoAdvance, blitz.audio, blitz.decades]).toEqual(['blitz', 8, 25, 'artist', 10, 'host', [1990]]);
    const cy = recallSetup(stored, 'closest_year');
    expect([cy.rounds, cy.roundSeconds, cy.autoAdvance]).toEqual([20, 30, 0]); // its own pacing…
    expect([cy.audio, cy.decades]).toEqual(['host', [1990]]); // …and the shared choices as last set
    const tl = recallSetup(stored, 'timeline'); // never set up here: its defaults
    expect([tl.targetCards, tl.roundSeconds]).toEqual([CONFIG.timeline.targetCards, CONFIG.roundSeconds]);
    // Leaving a game on Choose a game remembers it without making it the last game hosted.
    expect((rememberSetup(stored, defaultSetup('snippet'), false) as { last?: string }).last).toBe('blitz');
  });

  it('switching games keeps the shared choices and brings the new game’s own settings', () => {
    const mem = rememberSetup(null, { ...defaultSetup('timeline'), targetCards: 6, roundSeconds: 70, lateJoin: false });
    const d = { ...defaultSetup('closest_year'), rounds: 22, audio: 'phones' as const, genres: ['rock' as const] };
    const tl = switchGame(d, 'timeline', mem);
    expect([tl.mode, tl.targetCards, tl.roundSeconds, tl.lateJoin, tl.audio, tl.genres]).toEqual(['timeline', 6, 70, false, 'phones', ['rock']]);
    expect(switchGame(d, 'closest_year', mem)).toBe(d);
  });

  it('Host again names the last game hosted, and bad or missing data never breaks the page', () => {
    expect(hostAgainLabel(null)).toBeNull();
    expect(hostAgainLabel({ games: {} })).toBeNull();
    expect(hostAgainLabel(rememberSetup(null, defaultSetup()))).toEqual({ mode: 'closest_year', text: 'Closest Year · 15 rounds' });
    expect(hostAgainLabel(rememberSetup(null, { ...defaultSetup('blitz'), blitzSongs: 9 }))!.text).toBe('Blitz · 9 songs');
    const junk = { last: 'blitz', shared: { audio: 7, decades: 'x', genres: [1] }, games: { blitz: { length: 999, timer: 'fast', lateJoin: 'no', nameTarget: 3 } } };
    const d = recallSetup(junk);
    expect([d.blitzSongs, d.blitzSeconds, d.lateJoin, d.nameTarget, d.audio, d.decades.length]).toEqual([CONFIG.lobby.blitzSongs.max, 20, true, 'title', 'host', ALL_DECADES.length]);
    expect(recallSetup('garbage').mode).toBe('closest_year');
    expect(recallSetup([1, 2]).mode).toBe('closest_year');
  });
});
