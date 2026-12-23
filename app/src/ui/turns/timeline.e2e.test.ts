// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { memoryKV, type KV } from '../../net';
import { fakeMatchServer, matchStore, type FakeMatchServer } from '../../net/match/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { timelineScreens } from './timeline';
import { silentTurnSound } from './kit';
import { mountMatch } from './match';

/**
 * A Timeline Duel of 2 sets of 3 through the phone screens: Nathan plays set 1, Sam joins and plays sets 1 and 2,
 * Nathan plays set 2, and both see everyone's timelines on the final. Nathan always picks the first gap, Sam the last.
 */
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until<T>(f: () => T | null | undefined | false, what: string, tries = 200): Promise<T> {
  for (let i = 0; i < tries; i++) { const v = f(); if (v) return v; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel);

interface Phone { root: HTMLElement; kv: KV; hash: string; stop?: () => Promise<void> }
function phone(): Phone {
  const root = document.createElement('div');
  document.body.append(root);
  return { root, kv: memoryKV(), hash: '#/' };
}

async function open(p: Phone, f: FakeMatchServer, code: string) {
  await p.stop?.();
  const page = await mountMatch(p.root, {
    api: f.api, kv: p.kv, code, pageUrl: () => 'https://example.invalid/game/', go: (h) => { p.hash = h; },
    sound: silentTurnSound(), share: async () => 'shared',
  });
  p.stop = () => page.stop();
}

const myScore = (p: Phone) => { const t = q(p.root, '.ph-head')!.textContent ?? ''; const m = /(\d+) pts?/.exec(t); if (!m) throw new Error('head: ' + t); return Number(m[1]); };

/** Play the open set: tap a gap (first or last), Lock in, check the result, Next. Returns the starting pair seen. */
async function playSet(p: Phone, pick: 'first' | 'last', others: string[] = []) {
  (await until(() => q<HTMLButtonElement>(p.root, '[data-action=play-set]'), 'Play')).click();
  await until(() => q(p.root, '[data-stage=answer]'), 'the first song');
  const pairs: string[] = [];
  for (;;) {
    await until(() => q(p.root, '[data-stage=answer]') || q(p.root, '[data-turns=set-done]'), 'a song or the set end');
    if (q(p.root, '[data-turns=set-done]')) return pairs;
    expect(q(p.root, '[data-turn=timeline]')).not.toBeNull();
    const lock = q<HTMLButtonElement>(p.root, '[data-action=lock]')!;
    expect(lock.disabled).toBe(true); // nothing picked yet
    const starters = [...p.root.querySelectorAll('.tl-card')].filter((li) => li.textContent?.includes('Start card')).map((li) => li.getAttribute('data-card-year'));
    pairs.push(starters.join('-'));
    const gaps = [...p.root.querySelectorAll<HTMLButtonElement>('.tl-slot')];
    (pick === 'first' ? gaps[0] : gaps[gaps.length - 1]).click();
    expect(lock.disabled).toBe(false);
    expect(lock.textContent).toMatch(/^Lock in (Before|After) \d{4}$/);
    lock.click();
    await until(() => q(p.root, '[data-stage=result]'), 'the result');
    const verdict = q(p.root, '.ph-verdict')!;
    expect(['true', 'false']).toContain(verdict.getAttribute('data-correct'));
    expect(verdict.textContent).toMatch(/Right|Wrong/);
    // The timeline holds the starting pair plus one card per point.
    expect(Number(q(p.root, '[data-component=card-row]')!.getAttribute('data-cards'))).toBe(2 + myScore(p));
    expect(q(p.root, '[data-answer-year]')).not.toBeNull();
    for (const name of others) expect(q(p.root, `[data-other=${name}]`)).not.toBeNull();
    q<HTMLButtonElement>(p.root, '[data-stage=result] [data-action=next]')!.click();
  }
}

describe('Timeline Duel through the phone screens', () => {
  afterEach(() => document.body.replaceChildren());

  it('plays 2 sets of 3 on the same starting pair and ends with both timelines side by side', async () => {
    const f = fakeMatchServer({ songs: fakeTurnSongs() });
    const nathan = phone();
    const sam = phone();
    // An old match with 2 sets of 3 (new games are one set): these screens still have to play them through.
    const c = await f.api.create({ game: 'timeline', kind: 'duel', settings: { songs: 6 }, name: 'Nathan' });
    if (c.ok) f.edit(c.code, (m) => { m.settings.sets = 2; m.settings.perSet = 3; });
    if (!c.ok) throw new Error(c.reason);
    matchStore(nathan.kv).put({ code: c.code, token: c.token, name: 'Nathan', game: 'timeline', kind: 'duel', savedAt: 0 });
    expect(c.view.players[0].info).toEqual({ cards: 2 });

    await open(nathan, f, c.code);
    const nPairs = await playSet(nathan, 'first');
    expect(new Set(nPairs).size).toBe(1);
    expect(q(nathan.root, '[data-turns=set-done]')!.textContent).toContain('Set 1 done');

    await open(sam, f, c.code);
    const sn = q<HTMLInputElement>(sam.root, '#turn-name')!;
    sn.value = 'Sam'; sn.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>(sam.root, '[data-action=join-match]')!.click();
    await until(() => q(sam.root, '[data-turns=turn]'), 'Sam’s turn');
    const sPairs = await playSet(sam, 'last', ['Nathan']);
    expect(sPairs[0]).toBe(nPairs[0]); // the same starting pair for both
    await playSet(sam, 'last');
    expect(q(sam.root, '[data-turns=set-done]')!.getAttribute('data-set')).toBe('2');

    await open(nathan, f, c.code);
    await playSet(nathan, 'first', ['Sam']);
    (await until(() => q<HTMLButtonElement>(nathan.root, '[data-action=see-final]'), 'See the final')).click();
    const final = q(nathan.root, '[data-turns=final]')!;
    expect(final.getAttribute('data-end')).toBe('done');
    for (const name of ['Nathan', 'Sam']) {
      const col = q(final, `[data-timeline-of=${name}]`)!;
      const score = Number(q(final, `.tb-row[data-player=${name}] .tb-pts`)!.textContent);
      expect(col.querySelectorAll('.tlt-years li')).toHaveLength(2 + score);
      expect(col.querySelectorAll('.tlt-years li.start')).toHaveLength(2);
    }
    expect(final.querySelectorAll('.tb-song')).toHaveLength(6);
    expect(final.querySelector('.tb-songs')!.textContent).toMatch(/Nathan (right|wrong) · \+[01]/);
  });

  it('short words never throw on junk', () => {
    expect(timelineScreens.short!(null, 0)).toBe('no answer · +0');
    expect(timelineScreens.short!({ slot: 1, correct: true }, 1)).toBe('right · +1');
  });
});
