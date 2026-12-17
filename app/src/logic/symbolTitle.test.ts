import { describe, expect, it } from 'vitest';
import { isTitleMatch, normalizeTitle, titleKey } from './titleMatcher';
import { buildNameIndex, Suggester } from './suggest';

// Made-up titles: a song whose name has no letters or digits at all.
const sym = { title: '?!?!' };

describe('symbols-only titles', () => {
  it('normalise to nothing, so they need their own check', () => {
    expect(normalizeTitle(sym.title)).toBe('');
  });
  it('count when the same symbols are typed (spaces ignored)', () => {
    expect(isTitleMatch('?!?!', sym)).toBe(true);
    expect(isTitleMatch(' ?! ?! ', sym)).toBe(true);
  });
  it('do not count for other symbols, a part, or nothing', () => {
    expect(isTitleMatch('?!?', sym)).toBe(false);
    expect(isTitleMatch('!?!?', sym)).toBe(false);
    expect(isTitleMatch('', sym)).toBe(false);
    expect(isTitleMatch('   ', sym)).toBe(false);
  });
  it('do not let symbols match a normal title', () => {
    expect(isTitleMatch('?!?!', { title: 'Paper Lanterns' })).toBe(false);
    expect(isTitleMatch('Paper Lanterns!', { title: 'Paper Lanterns' })).toBe(true);
  });
  it('curly and straight quotes are the same', () => {
    expect(isTitleMatch('\'\'', { title: '’’' })).toBe(true);
  });
  it('show up in the title suggestions when symbols are typed', () => {
    const idx = buildNameIndex([
      { title: '?!?!', artists: ['Glass Owls'], pop: 1 },
      { title: 'Paper Lanterns', artists: ['Glass Owls'], pop: 2 },
    ]);
    expect(idx.titles).toContain('?!?!');
    const s = new Suggester(idx.titles);
    expect(s.suggest('?!')).toEqual(['?!?!']);
    expect(s.suggest('pap')).toEqual(['Paper Lanterns']);
    expect(titleKey('Paper Lanterns')).toBe(normalizeTitle('Paper Lanterns'));
  });
});
