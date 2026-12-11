import { describe, expect, it } from 'vitest';
import { matchArtist } from './matcher';
import { matchTitle } from './titleMatcher';
import { numbersAsDigits } from './wordForms';

// Made-up names only.
const title = (t: string, g: string) => matchTitle(g, { title: t }).matched;
const artist = (a: string, g: string) => matchArtist(g, { artists: [a], featuredArtists: [] }).matched;

describe('words that count for other words', () => {
  it('reads numbers written as words as digits', () => {
    expect(numbersAsDigits('twenty four seven'.split(' '))).toEqual(['24', '7']);
    expect(numbersAsDigits('one hundred biscuits'.split(' '))).toEqual(['100', 'biscuits']);
    expect(numbersAsDigits('nineteen eighty four'.split(' '))).toEqual(['1984']);
    expect(numbersAsDigits('nineteen oh five'.split(' '))).toEqual(['1905']);
    expect(numbersAsDigits('two thousand and one'.split(' '))).toEqual(['2001']);
    expect(numbersAsDigits('oh no'.split(' '))).toEqual(['oh', 'no']);
  });
  it('accepts short forms, spoken forms and numbers in titles', () => {
    expect(title('Mister Velvet Spoon', 'Mr Velvet Spoon')).toBe(true);
    expect(title('Mr. Velvet Spoon', 'mister velvet spoon')).toBe(true);
    expect(title('Saint Pickle Avenue', 'st pickle avenue')).toBe(true);
    expect(title('Ok Biscuit', 'okay biscuit')).toBe(true);
    expect(title('Twenty-Four Seven Lemon', '24/7 lemon')).toBe(true);
    expect(title('100 Biscuits', 'one hundred biscuits')).toBe(true);
    expect(title('1999 Biscuits', 'nineteen ninety nine biscuits')).toBe(true);
    expect(title('Wanna Be Your Biscuit', 'want to be your biscuit')).toBe(true);
    expect(title('Gonna Fly Biscuit', 'going to fly biscuit')).toBe(true);
    expect(title('Thinking of U Biscuit', 'thinking of you biscuit')).toBe(true);
    expect(title('Rock n Roll Waffle', 'rock and roll waffle')).toBe(true);
    expect(title('Constructor Song', 'constructor song')).toBe(true);
    expect(title('Biscuit Song', 'pancake song')).toBe(false);
  });
  it('accepts short forms and numbers in artists, and the leader of "Someone & the Somethings"', () => {
    expect(artist('Biscuit Jr.', 'biscuit junior')).toBe(true);
    expect(artist('Doctor Biscuit', 'dr biscuit')).toBe(true);
    expect(artist('Twenty One Biscuits', '21 biscuits')).toBe(true);
    expect(artist('Velvet Spoon & The Forks', 'velvet spoon')).toBe(true);
    expect(artist('Velvet Spoon & The Forks', 'spoon')).toBe(true);
    expect(artist('Velvet Spoon and the Forks', 'velvet spoon & the forks')).toBe(true);
    expect(artist('Me & the Gang', 'me')).toBe(false); // too short to stand alone
  });
});
