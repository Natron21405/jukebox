import { describe, expect, it } from 'vitest';
import { withTitleChecks } from './titleChecks';
import { isTitleMatch } from './titleMatcher';

// Made-up songs only.
const bank: Array<{ id: string; title: string; titleAliases?: string[]; titleDecoys?: string[] }> = [
  { id: 't-1', title: 'Glimmer Moth' },
  { id: 't-2', title: 'Glimmer Mote' },
  { id: 't-3', title: 'Plux' },
  { id: 't-4', title: 'Flux' },
  { id: 't-5', title: 'Zorp' },
  { id: 't-6', title: 'Lantern Rain (Wobble Song)' },
  { id: 't-7', title: 'Wobble Song' },
  { id: 't-8', title: 'Copper Tide (Hum Along)' },
];

describe('withTitleChecks', () => {
  const { songs, droppedAliases } = withTitleChecks(bank, { 't-6': ['Wobble Song', 'Rainy Wobble'], 't-8': ['Hum Along'] });
  const by = (id: string) => songs.find((s) => s.id === id)!;

  it('keeps aliases, but never one that is exactly another song\'s title', () => {
    expect(by('t-6').titleAliases).toEqual(['Rainy Wobble']);
    expect(by('t-8').titleAliases).toEqual(['Hum Along']);
    expect(droppedAliases).toBe(1);
    expect(isTitleMatch('hum along', by('t-8'))).toBe(true);
    expect(isTitleMatch('rainy wobble', by('t-6'))).toBe(true);
  });

  it('lists the other bank names that would only match by a typo, and the checker refuses them', () => {
    expect(by('t-3').titleDecoys).toEqual(['flux']);
    expect(by('t-1').titleDecoys).toEqual(['glimmermote']);
    expect(by('t-5').titleDecoys).toBeUndefined();
    // A real typo still counts; the other song's exact name does not.
    expect(isTitleMatch('Pulx', by('t-3'))).toBe(true);
    expect(isTitleMatch('Flux', by('t-3'))).toBe(false);
    expect(isTitleMatch('Flux', by('t-4'))).toBe(true);
    expect(isTitleMatch('glimmer moht', by('t-1'))).toBe(true);
    expect(isTitleMatch('Glimmer Mote', by('t-1'))).toBe(false);
  });

  it('is stable: running it again changes nothing', () => {
    expect(withTitleChecks(songs, { 't-6': ['Wobble Song', 'Rainy Wobble'], 't-8': ['Hum Along'] }).songs).toEqual(songs);
  });
});
