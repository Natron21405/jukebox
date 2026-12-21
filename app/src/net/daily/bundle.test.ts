import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs tool without types
import { buildDailyEngine, OUT } from '../../../../tools/build-daily-function.mjs';

describe('the daily Edge Function bundle', () => {
  it('is up to date with the rules in app/src (run node tools/build-daily-function.mjs)', async () => {
    const fresh = (await buildDailyEngine()) as string;
    expect(fs.readFileSync(OUT as string, 'utf8') === fresh).toBe(true);
  });
});
