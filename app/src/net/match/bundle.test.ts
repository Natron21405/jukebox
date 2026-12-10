import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs tool without types
import { buildMatchEngine, OUT } from '../../../../tools/build-match-function.mjs';

describe('the match Edge Function bundle', () => {
  it('is up to date with the rules in app/src (run node tools/build-match-function.mjs)', async () => {
    const fresh = (await buildMatchEngine()) as string;
    expect(fs.readFileSync(OUT as string, 'utf8') === fresh).toBe(true);
  });
});
