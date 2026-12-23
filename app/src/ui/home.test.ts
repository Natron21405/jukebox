// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSetup, rememberSetup } from '../logic';
import { memoryKV, setupStore } from '../net';
import { testCtx } from './daily/testCtx';
import { mountHome } from './home';
import { HOST_HASH, JOIN_HASH, parseRoute } from './route';

describe('home page', () => {
  afterEach(() => document.body.replaceChildren());

  it('offers the Daily, and one link each to host, join and play by message', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const app = mountHome(root, testCtx());
    expect(root.querySelector('[data-page=home]')).not.toBeNull();
    const host = root.querySelector<HTMLAnchorElement>('[data-action=go-host]')!;
    const join = root.querySelector<HTMLAnchorElement>('[data-action=go-join]')!;
    expect(host.getAttribute('href')).toBe(HOST_HASH);
    expect(join.getAttribute('href')).toBe(JOIN_HASH);
    expect(parseRoute(host.getAttribute('href')!)).toEqual({ page: 'host' });
    expect(parseRoute(join.getAttribute('href')!)).toEqual({ page: 'phone', code: '' });
    expect(root.querySelector('[data-action=go-turns]')!.getAttribute('href')).toBe('#/turns');
    expect(root.querySelector('[data-action=play-daily]')!.getAttribute('href')).toBe('#/daily');
    expect(host.textContent).toContain('Host a game');
    expect(root.textContent).toContain('Name the song. Guess the year. Beat your friends.');
    expect(root.querySelector('[data-action=host-again]')).toBeNull();
    expect(root.textContent).not.toMatch(/\bTV\b|big screen|play on your own/i);
    await app.stop();
  });

  it('has no Host again shortcut, even after a game was hosted in this browser', async () => {
    const kv = memoryKV();
    setupStore(kv).save(rememberSetup(null, { ...defaultSetup('timeline'), targetCards: 8 }));
    const root = document.createElement('div');
    document.body.append(root);
    const app = mountHome(root, testCtx(kv));
    expect(root.querySelector('[data-action=host-again]')).toBeNull();
    expect(root.textContent).not.toContain('Host again');
    expect(root.querySelectorAll('a[href^="#/host"]').length).toBe(1);
    // An old #/host/again bookmark just opens a new game at Choose a game.
    expect(parseRoute('#/host/again')).toEqual({ page: 'host' });
    await app.stop();
  });
});
