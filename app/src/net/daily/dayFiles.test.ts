import { describe, expect, it } from 'vitest';
import { fakeTurnSongs } from '../match/testSongs';
// @ts-expect-error a plain .mjs tool without types
import { checkDay, checkDays, checkText } from '../../../../tools/daily-days.mjs';

// Made-up songs only.
const SONGS = fakeTurnSongs(30);
const byId = new Map(SONGS.map((s) => [s.id, s]));
const item = (i: number) => ({ id: SONGS[i].id, check: checkText(SONGS[i]) as string });
const day = (date: string, number: number, from: number) => ({
  v: 1, date, number, blitz: [0, 1, 2, 3, 4].map((i) => item(from + i)), closestYear: [5, 6, 7, 8, 9].map((i) => item(from + i)),
});
const file = (d: ReturnType<typeof day>) => ({ file: `${d.date}.json`, date: d.date, day: d });

describe('Daily day files (tools/daily-days.mjs)', () => {
  it('accepts good days', () => {
    expect(checkDays([file(day('2027-01-04', 1, 0)), file(day('2027-01-05', 2, 10))], byId)).toEqual([]);
  });

  it('catches a stale check text, a missing song, a wrong count and a wrong date, naming ids only', () => {
    const d = day('2027-01-04', 1, 0);
    d.blitz[0].check = 'something else';
    d.closestYear[1] = { id: 'gone', check: '' };
    d.closestYear.pop();
    const problems = checkDay('2027-01-05.json', d, byId) as string[];
    expect(problems.join('\n')).toMatch(/does not match the file name/);
    expect(problems.join('\n')).toMatch(/closestYear must have exactly 5/);
    expect(problems.join('\n')).toMatch(/test-000 check text no longer matches/);
    expect(problems.join('\n')).not.toMatch(/Paper Lantern|Fake Band/);
  });

  it('catches number gaps, missing days and a song used on two days, also against days already uploaded', () => {
    const known = [{ date: '2027-01-04', number: 1, ids: [SONGS[0].id] }];
    expect(checkDays([file(day('2027-01-05', 3, 10))], byId, known)).toEqual(['2027-01-05: number 3 should be 2 (one more than 2027-01-04)']);
    expect(checkDays([file(day('2027-01-06', 2, 10))], byId, known)).toEqual(['gap: no day between 2027-01-04 and 2027-01-06']);
    expect(checkDays([file(day('2027-01-05', 2, 0))], byId, known)).toEqual([`${SONGS[0].id} is used on both 2027-01-04 and 2027-01-05`]);
  });
});
