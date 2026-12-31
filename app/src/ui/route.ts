import { cleanRoomCode } from '../logic';
import { isDate } from '../logic/daily/dates';
import type { Half } from '../logic/daily/play';
import { cleanMatchCode } from '../logic/match/engine';
import { cleanCode } from '../net/daily/server';

export type HowTab = 'about' | 'closest-year' | 'timeline' | 'blitz' | 'snippet' | 'host';
export type Route = { page: 'home' } | { page: 'host'; silly?: true; family?: true } | { page: 'phone'; code: string } | { page: 'how'; tab: HowTab }
  | { page: 'turns'; again?: string } | { page: 'match'; code: string; seat?: string } | { page: 'legal'; doc: 'terms' | 'privacy' } | DailyRoute;

/** The Daily, leagues and profile pages. `date`: a Daily finished after midnight (default today's). */
export type DailyRoute =
  | { page: 'daily'; view: 'hub' | 'yesterday' }
  /** How the Daily works; `then`: shown before the first Daily, going on to that game. */
  | { page: 'daily'; view: 'how'; then?: Half }
  | { page: 'daily'; view: 'play'; half: Half }
  | { page: 'daily'; view: 'done'; half: Half; date?: string }
  | { page: 'daily'; view: 'results'; date?: string }
  | { page: 'league'; view: 'new' }
  | { page: 'league'; view: 'board' | 'invite' | 'settings'; code: string }
  | { page: 'me'; view: 'profile' | 'device' }
  | { page: 'me'; view: 'best'; which: BestTab }
  /** A one-time link that brings a player to this device (Add another device, or a starter's Let back in). */
  | { page: 'me'; view: 'claim'; code: string };
export type BestTab = 'day' | 'blitz' | 'closest-year';

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/**
 * Hash routing, because the site is static files on GitHub Pages (no server rewrites):
 *   (empty), #/   the home page: what the game is, and a choice between hosting and joining
 *   #/host         the host page (the shared screen everyone watches): every visit starts a brand new game at Choose a game
 *   #/host/v2      silly mode, a joke game for family night: phones pick by tilting (only the room made on this visit; never linked)
 *   #/host/family  Family songs: every game looks the same, with songs from the family's own bands (that room only; never linked)
 *   #/join         the join page (a phone), with an empty code box
 *   #/join/ABCD    the join page with the code filled in (this is what the QR code opens)
 *   #/how          How to play: what the game is and the ways to play it
 *   #/how/blitz|snippet|closest-year|timeline|host  the rules of each game, and how to host
 *   #/turns        start a turn-based game (Duel or Group) played by message
 *   #/m/K7QF29XB   a turn-based match (the link players send each other)
 *   #/m/K7QF29XB/seat/TOKEN  a player's own rejoin link: takes their seat back on another phone or browser
 *   #/daily        today's Daily: its two games; /blitz and /closest-year play them, /blitz/done shows one game's songs,
 *                  /results the day's score, /yesterday yesterday's songs, /how the rules
 *   #/league/K7QF-29XB  a Daily league: its board, or joining it (/invite, /settings); #/league/new starts one
 *   #/me           your Daily profile; /best[/blitz|closest-year] your best songs, /device a link for another device
 *   #/me/CODE, #/back/CODE  that one-time link opened on the other device (a starter's "Let back in" uses /back)
 *   #/terms, #/privacy  the Terms of use and the Privacy policy (small links on the home page)
 *   anything else  the home page
 *
 * The same pages also live under /nathan (nathan/index.html, see main.ts): rooms hosted there play only Nathan's
 * playlist, and links and QR codes keep the /nathan part.
 */
export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'host') {
    if (parts[1] === 'v2') return { page: 'host', silly: true };
    if (parts[1] === 'family') return { page: 'host', family: true };
    return { page: 'host' };
  }
  if (parts[0] === 'how') return { page: 'how', tab: HOW_TABS.find((t) => t === parts[1]) ?? HOW_TABS[0] };
  if (parts[0] === 'turns') return parts[1] === 'again' && parts[2] ? { page: 'turns', again: parts[2] } : { page: 'turns' };
  if (parts[0] === 'terms' || parts[0] === 'privacy') return { page: 'legal', doc: parts[0] };
  if (parts[0] === 'm' && parts[1]) {
    const code = cleanMatchCode(safeDecode(parts[1]));
    const seat = parts[2] === 'seat' && parts[3] ? safeDecode(parts[3]) : '';
    return /^[A-Za-z0-9_-]{16,64}$/.test(seat) ? { page: 'match', code, seat } : { page: 'match', code };
  }
  if (parts[0] === 'daily') return dailyRoute(parts.slice(1));
  if (parts[0] === 'league') {
    if (parts[1] === 'new') return { page: 'league', view: 'new' };
    if (!parts[1]) return { page: 'home' };
    const code = cleanCode(safeDecode(parts[1])); // '' for a cut-off link: the page says the league is gone
    return { page: 'league', view: parts[2] === 'invite' || parts[2] === 'settings' ? parts[2] : 'board', code };
  }
  if (parts[0] === 'back') return { page: 'me', view: 'claim', code: cleanCode(safeDecode(parts[1] ?? '')) };
  if (parts[0] === 'me') {
    if (!parts[1]) return { page: 'me', view: 'profile' };
    if (parts[1] === 'device') return { page: 'me', view: 'device' };
    if (parts[1] === 'best') return { page: 'me', view: 'best', which: parts[2] === 'blitz' || parts[2] === 'closest-year' ? parts[2] : 'day' };
    return { page: 'me', view: 'claim', code: cleanCode(safeDecode(parts[1])) };
  }
  if (parts[0] === 'join') return { page: 'phone', code: parts[1] ? cleanRoomCode(safeDecode(parts[1])) : '' };
  return { page: 'home' };
}

const halfOf = (part: string | undefined): Half | null => (part === 'blitz' ? 'blitz' : part === 'closest-year' ? 'closest_year' : null);

function dailyRoute([view, extra, date]: string[]): Route {
  const half = halfOf(view);
  if (half) return extra === 'done' ? { page: 'daily', view: 'done', half, ...(isDate(date) ? { date } : {}) } : { page: 'daily', view: 'play', half };
  if (view === 'how') { const then = halfOf(extra); return then ? { page: 'daily', view: 'how', then } : { page: 'daily', view: 'how' }; }
  if (view === 'results') return { page: 'daily', view: 'results', ...(isDate(extra) ? { date: extra } : {}) };
  return { page: 'daily', view: view === 'yesterday' ? 'yesterday' : 'hub' };
}

/** The address a phone opens to join this room (same site and path as the host page). */
export function joinUrl(pageUrl: string, code: string): string {
  const u = new URL(pageUrl);
  u.search = '';
  u.hash = `#/join/${code}`;
  return u.toString();
}

/** The same address without the code, for "go to ..." text. Shown without the scheme to be easy to read out. */
export function joinAddressText(pageUrl: string): string {
  const u = new URL(pageUrl);
  return `${u.host}${u.pathname}`.replace(/\/$/, '');
}

/** Hash links for moving between the pages. */
export const HOME_HASH = '#/';
export const HOST_HASH = '#/host';
export const JOIN_HASH = '#/join';
export const HOW_HASH = '#/how';
/** The How to play tabs that can be opened by address; a bare #/how opens the first, the introduction. */
const HOW_TABS: readonly HowTab[] = ['about', 'blitz', 'snippet', 'closest-year', 'timeline', 'host'];
export const TURNS_HASH = '#/turns';
export const TERMS_HASH = '#/terms';
export const PRIVACY_HASH = '#/privacy';

export const DAILY_HASH = '#/daily';
export const DAILY_HOW_HASH = '#/daily/how';
export const RESULTS_HASH = '#/daily/results';
export const YESTERDAY_HASH = '#/daily/yesterday';
export const NEW_LEAGUE_HASH = '#/league/new';
export const ME_HASH = '#/me';
export const halfHash = (half: Half) => (half === 'blitz' ? '#/daily/blitz' : '#/daily/closest-year');
/** Codes read as K7QF-29XB in links, like message games. */
export const dashCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);
export const leagueHash = (code: string, view = '') => `#/league/${dashCode(code)}${view ? `/${view}` : ''}`;
/** A full link to one of these pages, from any page of the site. */
export function siteUrl(pageUrl: string, hash = ''): string {
  const u = new URL(pageUrl);
  u.search = '';
  u.hash = '';
  return u.toString().replace(/#$/, '') + hash;
}
