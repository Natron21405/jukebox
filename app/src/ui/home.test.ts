// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSetup, rememberSetup } from '../logic';
import { memoryKV, setupStore } from '../net';
import { mountHome } from './home';
import { HOST_AGAIN_HASH, HOST_HASH, JOIN_HASH, parseRoute } from './route';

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
    expect(root.querySelector('[data-action=host-again]')).toBeNull(); // nothing hosted in this browser yet
    expect(root.textContent).not.toMatch(/\bTV\b|big screen|play on your own/i);
    await app.stop();
  });

  it('offers Host again (game and length) once a game has been hosted in this browser', async () => {
    const kv = memoryKV();
    setupStore(kv).save(rememberSetup(null, { ...defaultSetup('timeline'), targetCards: 8 }));
    const root = document.createElement('div');
    document.body.append(root);
    const app = mountHome(root, kv);
    const again = root.querySelector<HTMLAnchorElement>('[data-action=host-again]')!;
    expect(again.textContent).toBe('Host again· Timeline · 8 cards');
    expect(again.getAttribute('href')).toBe(HOST_AGAIN_HASH);
    expect(parseRoute(HOST_AGAIN_HASH)).toEqual({ page: 'host', again: true });
    // It sits in the Host card, above Choose a game.
    const card = again.closest('.home-card')!;
    expect([...card.querySelectorAll('a')].map((a) => a.getAttribute('data-action'))).toEqual(['host-again', 'go-host']);
    await app.stop();
  });
});
