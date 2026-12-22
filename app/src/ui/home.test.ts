// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSetup, rememberSetup } from '../logic';
import { memoryKV, setupStore } from '../net';
import { mountHome } from './home';
import { HOST_HASH, JOIN_HASH, parseRoute } from './route';

describe('home page', () => {
  afterEach(() => document.body.replaceChildren());

  it('introduces the game and offers one link to host and one to join', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const app = mountHome(root);
    expect(root.querySelector('[data-page=home]')).not.toBeNull();
    const host = root.querySelector<HTMLAnchorElement>('[data-action=go-host]')!;
    const join = root.querySelector<HTMLAnchorElement>('[data-action=go-join]')!;
    expect(host.getAttribute('href')).toBe(HOST_HASH);
    expect(join.getAttribute('href')).toBe(JOIN_HASH);
    expect(parseRoute(host.getAttribute('href')!)).toEqual({ page: 'host' });
    expect(parseRoute(join.getAttribute('href')!)).toEqual({ page: 'phone', code: '' });
    expect(root.querySelectorAll('.home-card').length).toBe(2);
    expect(host.textContent).toBe('Choose a game');
    expect(root.textContent).toContain('Music guessing games for everyone in the room.');
    expect(root.querySelector('[data-action=host-again]')).toBeNull();
    expect(root.textContent).not.toMatch(/\bTV\b|big screen|play on your own/i);
    await app.stop();
  });

  it('has no Host again shortcut, even after a game was hosted in this browser', async () => {
    const kv = memoryKV();
    setupStore(kv).save(rememberSetup(null, { ...defaultSetup('timeline'), targetCards: 8 }));
    const root = document.createElement('div');
    document.body.append(root);
    const app = mountHome(root, kv);
    expect(root.querySelector('[data-action=host-again]')).toBeNull();
    expect(root.textContent).not.toContain('Host again');
    const card = root.querySelector('.home-card')!;
    expect([...card.querySelectorAll('a')].map((a) => a.getAttribute('data-action'))).toEqual(['go-host']);
    // An old #/host/again bookmark just opens a new game at Choose a game.
    expect(parseRoute('#/host/again')).toEqual({ page: 'host' });
    await app.stop();
  });
});
