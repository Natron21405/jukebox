// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { countdownWave, icon, paintCountdownWave, resultMark, yearDial, yearResult } from './kit';

describe('design kit', () => {
  it('year results: exact is Correct, within 5 is Close, further is Miss, none is No answer', () => {
    expect([0, 1, 5, 6].map((d) => yearResult(d, 5))).toEqual(['correct', 'close', 'close', 'miss']);
    expect(yearResult(null, 5)).toBe('none');
  });
  it('a result is always an icon plus a word, never colour alone', () => {
    const el = resultMark('close');
    expect(el.querySelector('svg')).not.toBeNull();
    expect(el.textContent).toBe('Close');
  });
  it('icons are real SVG elements', () => {
    expect(icon('correct').namespaceURI).toBe('http://www.w3.org/2000/svg');
  });
  it('the countdown waveform drains with the time left', () => {
    const w = countdownWave();
    const lit = () => w.querySelectorAll('.lit').length;
    paintCountdownWave(w, 40, 40); expect(lit()).toBe(30);
    paintCountdownWave(w, 20, 40); expect(lit()).toBe(15);
    paintCountdownWave(w, 0, 40); expect(lit()).toBe(0);
  });
  it('the year dial puts the needle between the ends of the 1950-2026 ruler', () => {
    const left = (y: number) => parseFloat((yearDial(y).querySelector('.dial-needle') as HTMLElement).style.left);
    expect(left(1950)).toBeLessThan(left(1991));
    expect(left(1991)).toBeLessThan(left(2026));
    expect(left(1900)).toBe(left(1950)); // clamped
  });
});
