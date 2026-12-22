import { describe, expect, it } from 'vitest';
import { joinAddressText, joinUrl, parseRoute } from './route';

describe('routes', () => {
  it('finds the Daily, league and profile pages', () => {
    expect(parseRoute('#/daily')).toEqual({ page: 'daily', view: 'hub' });
    expect(parseRoute('#/daily/blitz')).toEqual({ page: 'daily', view: 'play', half: 'blitz' });
    expect(parseRoute('#/daily/closest-year/done/2026-12-21')).toEqual({ page: 'daily', view: 'done', half: 'closest_year', date: '2026-12-21' });
    expect(parseRoute('#/daily/results/nope')).toEqual({ page: 'daily', view: 'results' });
    expect(parseRoute('#/daily/how/blitz')).toEqual({ page: 'daily', view: 'how', then: 'blitz' });
    expect(parseRoute('#/league/new')).toEqual({ page: 'league', view: 'new' });
    expect(parseRoute('#/league/k7qf-39xb/settings')).toEqual({ page: 'league', view: 'settings', code: 'K7QF39XB' });
    expect(parseRoute('#/league/k7')).toEqual({ page: 'league', view: 'board', code: '' });
    expect(parseRoute('#/me')).toEqual({ page: 'me', view: 'profile' });
    expect(parseRoute('#/me/best/blitz')).toEqual({ page: 'me', view: 'best', which: 'blitz' });
    expect(parseRoute('#/back/K7QF-39XB')).toEqual({ page: 'me', view: 'claim', code: 'K7QF39XB' });
  });

  it('finds the home page, the host page, the join page and a join link', () => {
    expect(parseRoute('#/host')).toEqual({ page: 'host' });
    expect(parseRoute('#/host/again')).toEqual({ page: 'host' }); // the old Host again link: a new game
    expect(parseRoute('#/host/v2')).toEqual({ page: 'host', silly: true });
    expect(parseRoute('#/host/family')).toEqual({ page: 'host', family: true });
    expect(parseRoute('#/host/silly')).toEqual({ page: 'host' }); // the old name is just a normal game
    expect(parseRoute('#/join/abcd')).toEqual({ page: 'phone', code: 'ABCD' });
    expect(parseRoute('#/join/ab%20cd')).toEqual({ page: 'phone', code: 'ABCD' });
    expect(parseRoute('#/join')).toEqual({ page: 'phone', code: '' });
    expect(parseRoute('#/join/%E0%A4%A')).toEqual({ page: 'phone', code: expect.any(String) }); // a bad escape never throws
    expect(parseRoute('')).toEqual({ page: 'home' });
    expect(parseRoute('#/')).toEqual({ page: 'home' });
    expect(parseRoute('#/whatever')).toEqual({ page: 'home' });
    expect(parseRoute('#/how')).toEqual({ page: 'how', tab: 'about' }); // the introduction
    expect(parseRoute('#/how/blitz')).toEqual({ page: 'how', tab: 'blitz' });
    expect(parseRoute('#/how/closest-year')).toEqual({ page: 'how', tab: 'closest-year' });
    expect(parseRoute('#/how/timeline')).toEqual({ page: 'how', tab: 'timeline' });
    expect(parseRoute('#/how/host')).toEqual({ page: 'how', tab: 'host' });
    expect(parseRoute('#/turns')).toEqual({ page: 'turns' });
    expect(parseRoute('#/terms')).toEqual({ page: 'legal', doc: 'terms' });
    expect(parseRoute('#/privacy')).toEqual({ page: 'legal', doc: 'privacy' });
    expect(parseRoute('#/m/k7qf-39xb')).toEqual({ page: 'match', code: 'K7QF39XB' });
    expect(parseRoute('#/m')).toEqual({ page: 'home' });
    const token = '0b6f1c9e-2d4a-4c1b-9f3e-7a8b9c0d1e2f';
    expect(parseRoute(`#/m/k7qf39xb/seat/${token}`)).toEqual({ page: 'match', code: 'K7QF39XB', seat: token });
    expect(parseRoute('#/m/K7QF39XB/seat/short')).toEqual({ page: 'match', code: 'K7QF39XB' }); // a broken token is dropped
  });
  it('builds the join link on the same site and path, dropping any old query or hash', () => {
    expect(joinUrl('https://example.github.io/game/?x=1#/host', 'ABCD')).toBe('https://example.github.io/game/#/join/ABCD');
    expect(joinAddressText('https://example.github.io/game/#/host')).toBe('example.github.io/game');
  });
});
