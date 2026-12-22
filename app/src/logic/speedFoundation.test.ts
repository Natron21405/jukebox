import { describe, expect, it } from 'vitest';
import { buildNameIndex, Suggester } from './suggest';
import { mainPartOf, matchTitle, normalizeTitle } from './titleMatcher';
import { blitzPoints, isGuessRight, snippetPoints } from './speed';
import { DEFAULT_MODE, MODES, lengthLabel, modeInfo } from './modes';
import { nameTarget, normalizeSettings } from './lobby';

// Made-up songs only (spoiler rule).
describe('matchTitle', () => {
  const t = (guess: string, title: string, titleAliases?: string[]) => matchTitle(guess, { title, titleAliases }).matched;
  it('ignores case, accents, punctuation, a leading The and & vs and', () => {
    expect(t('glass  orchard', 'The Glass Orchard!')).toBe(true);
    expect(t('cafe & moon', 'Café and Moon')).toBe(true);
    expect(t("dont stop zorbing", "Don't Stop Zorbing")).toBe(true);
  });
  it('treats small numbers and words the same', () => {
    expect(t('two hearts zim', '2 Hearts Zim')).toBe(true);
    expect(t('99 zebras', '99 Zebras')).toBe(true);
    expect(normalizeTitle('Rock n Roll Zim')).toBe('rock and roll zim');
  });
  it('allows small typos scaled to length, but not part of the title', () => {
    expect(t('glass orchrd', 'Glass Orchard')).toBe(true);
    expect(t('glass', 'Glass Orchard')).toBe(false);
    expect(t('zap', 'Zip')).toBe(false);
  });
  it('makes a bracket part or a dash tail optional', () => {
    expect(mainPartOf('Moon Zebra (Remastered 2011)')).toBe('Moon Zebra');
    expect(mainPartOf('Moon Zebra - Live')).toBe('Moon Zebra');
    expect(mainPartOf('Moon Zebra')).toBeNull();
    expect(t('moon zebra', 'Moon Zebra (Remastered 2011)')).toBe(true);
    expect(t('moon zebra remastered 2011', 'Moon Zebra (Remastered 2011)')).toBe(true);
    expect(t('moon zebra', 'Moon Zebra - Live')).toBe(true);
    expect(t('remastered 2011', 'Moon Zebra (Remastered 2011)')).toBe(false);
  });
  it('allows one typo from 4 letters, none below', () => {
    expect(t('zorb', 'Zorp')).toBe(true);
    expect(t('zrop', 'Zorp')).toBe(true);
    expect(t('zorps', 'Zorp')).toBe(true);
    expect(t('zorbs', 'Zorp')).toBe(false);
    expect(t('zip', 'Zap')).toBe(false);
    expect(t('zaps', 'Zip')).toBe(false);
  });
  it('allows one small word left out of a title of 3+ words, typo room included', () => {
    expect(t('rumble around clock', 'Rumble Around the Clock')).toBe(true);
    expect(t('rumble arond clock', 'Rumble Around the Clock')).toBe(true);
    expect(t('sweet zebra mine', "Sweet Zebra O' Mine")).toBe(true);
    expect(t('rumble clock', 'Rumble Around the Clock')).toBe(false); // two words left out
    expect(t('rumble around the', 'Rumble Around the Clock')).toBe(false); // "clock" is not a small word
    expect(t('moon of zebras', 'Moon of the Zebras')).toBe(true);
  });
  it('refuses a near guess that is exactly another song in the bank (titleDecoys)', () => {
    expect(matchTitle('Flux', { title: 'Plux', titleDecoys: ['flux'] }).matched).toBe(false);
    expect(matchTitle('Plxu', { title: 'Plux', titleDecoys: ['flux'] }).matched).toBe(true);
    expect(matchTitle('Plux', { title: 'Plux', titleDecoys: ['flux'] }).matched).toBe(true);
  });
  it('accepts title aliases', () => {
    expect(t('zim song', 'A Very Long Official Zim Title', ['Zim Song'])).toBe(true);
  });
  it('rejects empty guesses', () => expect(t('  ', 'Anything')).toBe(false));
});

describe('suggestions', () => {
  const songs = [
    { title: 'Quorble Dance', artists: ['Quorble'], pop: 0.4 },
    { title: 'Quorble Again', artists: ['Quorble'], pop: 0.9 },
    { title: 'Night of Zeppo', artists: ['Led Zeppo'], pop: 0.5 },
    { title: 'Beyondo Lights', artists: ['Beyondo'], pop: 0.7 },
    { title: 'The Quiet One', artists: ['The Quails'], pop: 0.2 },
    { title: 'quorble dance', artists: ['Other Band'], pop: 0.1 },
  ];
  const idx = buildNameIndex(songs);
  it('orders artists by number of songs and titles by popularity, one entry per title', () => {
    expect(idx.artists[0]).toBe('Quorble');
    expect(idx.titles[0]).toBe('Quorble Again');
    expect(idx.titles.filter((x) => x.toLowerCase() === 'quorble dance')).toHaveLength(1);
  });
  it('suggests names that start with the text, then later words, then near spellings from 4 letters', () => {
    const a = new Suggester(idx.artists);
    expect(a.suggest('quo')).toEqual(['Quorble']);
    expect(a.suggest('zep')).toEqual(['Led Zeppo']);
    expect(a.suggest('qua')).toEqual(['The Quails']); // leading The ignored
    expect(a.suggest('beyo')).toEqual(['Beyondo']);
    expect(a.suggest('beyindo')).toEqual(['Beyondo']); // one letter off
    expect(a.suggest('bey')).toEqual(['Beyondo']);
    expect(a.suggest('xyz')).toEqual([]);
    expect(a.suggest('')).toEqual([]);
  });
  it('shows at most 4, starts-with first', () => {
    const s = new Suggester(['Zab One', 'Zab Two', 'Old Zab', 'Zab Three', 'Zab Four', 'Zab Five']);
    expect(s.suggest('zab')).toEqual(['Zab One', 'Zab Two', 'Zab Three', 'Zab Four']);
  });
});

describe('speed scoring', () => {
  it('Blitz slides smoothly from 1000 to 500 over the song time', () => {
    expect(blitzPoints(0, 20)).toBe(1000);
    expect(blitzPoints(4000, 20)).toBe(900);
    expect(blitzPoints(20000, 20)).toBe(500);
    expect(blitzPoints(99999, 20)).toBe(500);
    expect(blitzPoints(-5, 20)).toBe(1000);
  });
  it('Snippet scores one step per clip', () => {
    expect([0, 1, 2, 3, 4].map(snippetPoints)).toEqual([1000, 700, 450, 250, 0]);
  });
  it('checks title or artist as the game asks', () => {
    const song = { title: 'Zorp Avenue', artists: ['Mimi Quark'] };
    expect(isGuessRight('zorp avenue', song, 'title')).toBe(true);
    expect(isGuessRight('zorp avenue', song, 'artist')).toBe(false);
    expect(isGuessRight('quark', song, 'artist')).toBe(true);
  });
});

describe('mode registry', () => {
  it('lists the four games, Blitz first; an unknown mode still falls back to Closest Year', () => {
    expect(MODES.map((m) => m.id)).toEqual(['blitz', 'snippet', 'closest_year', 'timeline']);
    expect(DEFAULT_MODE).toBe('closest_year');
    expect(modeInfo('nonsense').id).toBe('closest_year');
  });
  it('gives each game its own length setting and defaults', () => {
    const s = normalizeSettings({});
    expect(lengthLabel('blitz', s)).toBe('15 songs');
    expect(lengthLabel('snippet', s)).toBe('12 songs');
    expect(lengthLabel('closest_year', s)).toBe('15 rounds');
    expect(s.blitzSeconds).toBe(20);
    expect(modeInfo('snippet').timer).toBeNull();
  });
  it('reads Players name the, title by default', () => {
    expect(nameTarget({})).toBe('title');
    expect(nameTarget({ nameTarget: 'artist' })).toBe('artist');
  });
});
