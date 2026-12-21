// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { ALL_DECADES, ALL_GENRES } from '../../logic';
import { memoryKV } from '../../net';
import { fakeMatchServer } from '../../net/match/client';
import { fakeTurnSongs } from '../../net/match/testSongs';
import { mountStart } from './start';

const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel)!;
const pressed = (root: ParentNode, sel: string) => [...root.querySelectorAll(sel)].filter((b) => b.getAttribute('aria-pressed') === 'true').length;

function mount() {
  const root = document.createElement('div');
  document.body.append(root);
  const f = fakeMatchServer({ songs: fakeTurnSongs() });
  mountStart(root, { api: f.api, kv: memoryKV(), go: () => undefined });
  const name = q<HTMLInputElement>(root, '#turn-name');
  name.value = 'Sam'; name.dispatchEvent(new Event('input'));
  return root;
}

describe('Play by message setup page', () => {
  afterEach(() => document.body.replaceChildren());

  it('Uncheck all / Check all on decades and genres; Start waits until each has one', () => {
    const root = mount();
    const start = () => q<HTMLButtonElement>(root, '[data-action=start-match]');
    expect(q(root, '[data-all=decades]').textContent).toBe('Uncheck all');
    q(root, '[data-all=decades]').click();
    expect(pressed(root, '[data-decade]')).toBe(0);
    expect(q(root, '[data-all=decades]').textContent).toBe('Check all');
    expect(q(root, '[data-pick-one=decade]')).not.toBeNull();
    expect(start().disabled).toBe(true);
    q(root, '[data-decade="1980"]').click();
    expect(pressed(root, '[data-decade]')).toBe(1);
    expect(root.querySelector('[data-pick-one]')).toBeNull();
    expect(start().disabled).toBe(false);
    q(root, '[data-all=decades]').click();
    expect(pressed(root, '[data-decade]')).toBe(ALL_DECADES.length);

    q(root, '[data-all=genres]').click();
    expect(pressed(root, '[data-genre]')).toBe(0);
    expect(start().disabled).toBe(true);
    q(root, '[data-all=genres]').click();
    expect(pressed(root, '[data-genre]')).toBe(ALL_GENRES.length);
    expect(start().disabled).toBe(false);
  });

  it('keeps the scroll spot when a chip tap redraws the page', () => {
    const root = mount();
    q(root, '.ph-body').scrollTop = 300;
    const before = q(root, '.ph-body').scrollTop;
    q(root, '[data-genre]').click();
    expect(q(root, '.ph-body').scrollTop).toBe(before);
  });
});
