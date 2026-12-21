import { describe, expect, it } from 'vitest';
import { normalizeMatchSettings } from './engine';
import { matchSettingsRows } from './share';

describe('matchSettingsRows (join screen settings)', () => {
  it('lists every choice, spelling out a partial song mix', () => {
    const settings = { ...normalizeMatchSettings({}), sets: 1, perSet: 7, blitzSeconds: 20, nameTarget: 'artist' as const, decades: [1990, 1980], genres: ['rock' as const, 'pop' as const], popularity: 'hits' as const };
    expect(Object.fromEntries(matchSettingsRows({ game: 'blitz', settings }))).toEqual({
      Game: 'Blitz', Length: '1 set of 7 songs', 'Time per song': '20 seconds', 'Players name the': 'Artist',
      Decades: '1980s, 1990s', Genres: 'Pop, Rock', Songs: 'Hits',
    });
  });
  it('says All when everything is on, and leaves out a timer the game does not have', () => {
    const rows = Object.fromEntries(matchSettingsRows({ game: 'snippet', settings: normalizeMatchSettings({}) }));
    expect(rows.Decades).toBe('All decades');
    expect(rows.Genres).toBe('All genres');
    expect(Object.keys(rows)).not.toContain('Time to answer');
  });
});
