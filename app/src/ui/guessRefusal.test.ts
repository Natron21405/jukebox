import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { guessRefusalText } from './guessBox';

describe('every reason the server can turn a guess away has its own message', () => {
  it('covers each reason in submit_guess and the fake backend', () => {
    const sql = readFileSync(new URL('../../../supabase/migrations/20261210100000_speed_games.sql', import.meta.url), 'utf8');
    const fake = readFileSync(new URL('../net/fakeBackend.ts', import.meta.url), 'utf8');
    const fn = sql.slice(sql.indexOf('function public.submit_guess'), sql.indexOf('function public.host_get_guesses'));
    const reasons = new Set([...fn.matchAll(/'reason', '([a-z-]+)'/g)].map((m) => m[1]));
    const start = fake.indexOf('async submitGuess');
    const sub = fake.slice(start, fake.indexOf('\n    async ', start + 10));
    for (const m of sub.matchAll(/reason: '([a-z-]+)'/g)) reasons.add(m[1]);
    expect(reasons.size).toBeGreaterThan(8);
    const general = guessRefusalText('something-new');
    for (const r of reasons) expect(guessRefusalText(r), r).not.toBe(general);
  });
});
