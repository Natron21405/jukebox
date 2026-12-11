/**
 * Words that count for other words in typed names (Nathan, 2026-12-11: "allow some words to count for other words").
 * Both the guess and the real name go through the same mapping, so "Mr", "Mr." and "Mister" all read as one word, and
 * "24/7", "twenty four seven" and "twenty-four seven" all read as "24 7". Pure; used by the artist and title matchers.
 * Input words are already lowercased, without accents or punctuation (normalizeName).
 */

/** Short forms in names and titles: every word on the left reads as the word on the right. */
const NAME_FORMS: Readonly<Record<string, string>> = {
  mister: 'mr', missus: 'mrs', doctor: 'dr', saint: 'st', okay: 'ok', versus: 'vs', junior: 'jr', senior: 'sr',
  part: 'pt', mount: 'mt', volume: 'vol', featuring: 'feat', ft: 'feat',
};

/** Extra spoken forms in song titles (they may stand for two words). */
const TITLE_FORMS: Readonly<Record<string, string>> = {
  wanna: 'want to', gonna: 'going to', gotta: 'got to', gimme: 'give me', lemme: 'let me', kinda: 'kind of', outta: 'out of',
  u: 'you', ya: 'you', ur: 'your', til: 'till', em: 'them', tho: 'though', thru: 'through', nite: 'night', n: 'and',
};

const SMALL: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

const has = (o: object, k: string | undefined): k is string => k !== undefined && Object.prototype.hasOwnProperty.call(o, k);
const isNumWord = (w: string | undefined) => has(SMALL, w) || has(TENS, w);
const unit = (w: string | undefined) => (has(SMALL, w) && SMALL[w] >= 1 && SMALL[w] <= 9 ? SMALL[w] : null);

/** One number written as words from words[i]: "twenty four", "three hundred and five", "two thousand". */
function readNumber(words: readonly string[], i: number): { value: number; next: number } {
  const w = words[i];
  let value: number;
  if (has(TENS, w)) {
    value = TENS[w]; i++;
    const u = unit(words[i]);
    if (u !== null) { value += u; i++; }
  } else { value = SMALL[w]; i++; }
  if (words[i] === 'hundred') {
    value *= 100; i++;
    const j = words[i] === 'and' && isNumWord(words[i + 1]) ? i + 1 : i;
    if (isNumWord(words[j])) { const r = readNumber(words, j); if (r.value < 100) { value += r.value; i = r.next; } }
  }
  if (words[i] === 'thousand') {
    value *= 1000; i++;
    const j = words[i] === 'and' && isNumWord(words[i + 1]) ? i + 1 : i;
    if (isNumWord(words[j])) { const r = readNumber(words, j); if (r.value < 1000) { value += r.value; i = r.next; } }
  }
  return { value, next: i };
}

/**
 * Numbers written as words become digits, so a guess may use either: "one hundred" = "100", "twenty four seven" = "24 7".
 * Two two-digit numbers in a row read as a year: "nineteen eighty four" = "1984"; "nineteen oh five" = "1905".
 */
export function numbersAsDigits(words: readonly string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    if (!isNumWord(words[i])) { out.push(words[i]); i++; continue; }
    const nums: Array<{ v: number; plain: boolean; oh: boolean }> = [];
    while (i < words.length) {
      if (words[i] === 'oh' && nums.length > 0 && unit(words[i + 1]) !== null) { nums.push({ v: unit(words[i + 1])!, plain: true, oh: true }); i += 2; continue; }
      if (!isNumWord(words[i])) break;
      const start = i;
      const r = readNumber(words, i);
      nums.push({ v: r.value, plain: r.next - start <= 2 && r.value < 100, oh: false });
      i = r.next;
    }
    for (let k = 0; k < nums.length; k++) {
      const a = nums[k], b = nums[k + 1];
      if (b && a.plain && b.plain && !a.oh && a.v >= 10 && a.v <= 99 && (b.oh || b.v >= 10)) { out.push(String(a.v * 100 + b.v)); k++; continue; }
      out.push(String(a.v));
    }
  }
  return out;
}

/** Same reading for artist names: short forms, and numbers as digits. */
export function nameWordForms(words: readonly string[]): string[] {
  return numbersAsDigits(words.map((w) => (has(NAME_FORMS, w) ? NAME_FORMS[w] : w)));
}

/** Same reading for song titles: the name forms plus spoken ones ("wanna" = "want to", "u" = "you"). */
export function titleWordForms(words: readonly string[]): string[] {
  return nameWordForms(words.flatMap((w) => (has(TITLE_FORMS, w) ? TITLE_FORMS[w].split(' ') : [w])));
}
