import { cleanRoomCode } from '../logic';
import { cleanMatchCode } from '../logic/match/engine';

export type HowTab = 'closest-year' | 'timeline' | 'blitz' | 'snippet' | 'host';
export type Route = { page: 'home' } | { page: 'host'; again?: true; silly?: true; family?: true } | { page: 'phone'; code: string } | { page: 'how'; tab: HowTab }
  | { page: 'turns' } | { page: 'match'; code: string; seat?: string } | { page: 'legal'; doc: 'terms' | 'privacy' };

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/**
 * Hash routing, because the site is static files on GitHub Pages (no server rewrites):
 *   (empty), #/   the home page: what the game is, and a choice between hosting and joining
 *   #/host         the host page (the shared screen everyone watches): every visit starts a brand new game at Choose a game
 *   #/host/again   the same, opening on the Setup page of the game last hosted in this browser (Host again on the home page)
 *   #/host/v2      silly mode, a joke game for family night: phones pick by tilting (only the room made on this visit; never linked)
 *   #/host/family  Family songs: every game looks the same, with songs from the family's own bands (that room only; never linked)
 *   #/join         the join page (a phone), with an empty code box
 *   #/join/ABCD    the join page with the code filled in (this is what the QR code opens)
 *   #/how[/blitz|snippet|closest-year|timeline|host]  How to play: the rules of each game and how to host
 *   #/turns        start a turn-based game (Duel or Group) played by message
 *   #/m/K7QF29XB   a turn-based match (the link players send each other)
 *   #/m/K7QF29XB/seat/TOKEN  a player's own rejoin link: takes their seat back on another phone or browser
 *   #/terms, #/privacy  the Terms of use and the Privacy policy (small links on the home page)
 *   anything else  the home page
 */
export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'host') {
    if (parts[1] === 'again') return { page: 'host', again: true };
    if (parts[1] === 'v2') return { page: 'host', silly: true };
    if (parts[1] === 'family') return { page: 'host', family: true };
    return { page: 'host' };
  }
  if (parts[0] === 'how') return { page: 'how', tab: HOW_TABS.find((t) => t === parts[1]) ?? HOW_TABS[0] };
  if (parts[0] === 'turns') return { page: 'turns' };
  if (parts[0] === 'terms' || parts[0] === 'privacy') return { page: 'legal', doc: parts[0] };
  if (parts[0] === 'm' && parts[1]) {
    const code = cleanMatchCode(safeDecode(parts[1]));
    const seat = parts[2] === 'seat' && parts[3] ? safeDecode(parts[3]) : '';
    return /^[A-Za-z0-9_-]{16,64}$/.test(seat) ? { page: 'match', code, seat } : { page: 'match', code };
  }
  if (parts[0] === 'join') return { page: 'phone', code: parts[1] ? cleanRoomCode(safeDecode(parts[1])) : '' };
  return { page: 'home' };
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
export const HOST_AGAIN_HASH = '#/host/again';
export const JOIN_HASH = '#/join';
export const HOW_HASH = '#/how';
/** The How to play tabs that can be opened by address; a bare #/how opens the first. */
const HOW_TABS: readonly HowTab[] = ['blitz', 'snippet', 'closest-year', 'timeline', 'host'];
export const TURNS_HASH = '#/turns';
export const TERMS_HASH = '#/terms';
export const PRIVACY_HASH = '#/privacy';
