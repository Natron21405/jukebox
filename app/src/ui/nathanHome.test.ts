// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mountNathanHome } from './nathanHome';
import { joinAddressText, joinUrl } from './route';

describe('the /nathan version', () => {
  it('its home page offers only live games', () => {
    const root = document.createElement('div');
    mountNathanHome(root);
    expect([...root.querySelectorAll('[data-action]')].map((e) => e.getAttribute('data-action'))).toEqual(['go-host', 'go-join', 'go-how', 'terms', 'privacy']);
  });
  it('join links and the typed address keep /nathan', () => {
    expect(joinUrl('https://game.example/nathan/#/host', 'ABCD')).toBe('https://game.example/nathan/#/join/ABCD');
    expect(joinAddressText('https://game.example/nathan/#/host')).toBe('game.example/nathan');
  });
});
