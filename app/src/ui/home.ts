import { hostAgainLabel } from '../logic';
import { memoryKV, setupStore, type KV } from '../net';
import { h, show } from './dom';
import { hostStage, icon, logoMark } from './kit';
import { HOST_AGAIN_HASH, HOST_HASH, HOW_HASH, JOIN_HASH, TURNS_HASH } from './route';
import type { MatchApi } from '../net/match/client';
import { yourGames } from './turns/yourGames';
import { legalLinks } from './legalPage';

export interface HomeApp { stop(): Promise<void> }

/**
 * The front page: logo and tagline, then two equal cards, Host a game and Join a game. Host a game's main button opens
 * Choose a game; once a game has been hosted in this browser, a quieter "Host again" above it opens that game's Setup
 * page as it was last set up (`kv` holds that memory, see logic/setup.ts).
 */
export function mountHome(root: HTMLElement, kv: KV = memoryKV(), matches?: MatchApi): HomeApp {
  const last = hostAgainLabel(setupStore(kv).load());
  const card = (title: string, text: string, ...links: Array<HTMLElement | null>) =>
    h('section', { class: 'home-card', 'aria-label': title }, h('h2', {}, title), h('p', {}, text), ...links);
  show(root, h('div', { class: 'home-wrap' }, hostStage({ class: 'home-stage', 'data-page': 'home' },
    h('div', { class: 'home-brand' },
      // The wordmark lockup: mark beside the name on wide screens, stacked on phones (see style.css).
      h('div', { class: 'home-lockup' }, logoMark(120), h('h1', { class: 'home-title' }, 'One Track Mind')),
      h('p', { class: 'home-tag' }, 'Music guessing games for everyone in the room.')),
    h('div', { class: 'home-cards' },
      card('Host a game', 'Pick a game and start a room on this screen. Everyone joins on their phone.',
        last && h('a', { class: 'home-again', href: HOST_AGAIN_HASH, 'data-action': 'host-again', 'data-mode': last.mode },
          icon('again', 26), h('b', {}, 'Host again'), h('span', { class: 'home-again-sub' }, `· ${last.text}`), icon('chevronRight', 24, 'chev')),
        h('a', { class: 'hbtn primary', href: HOST_HASH, 'data-action': 'go-host' }, icon('play', 30), 'Choose a game')),
      card('Join a game', 'Someone else is hosting. Enter their room code and your name, then answer from this device.',
        h('a', { class: 'hbtn raised', href: JOIN_HASH, 'data-action': 'go-join' }, icon('enter', 30), 'Join a game'))),
    // Turn-based play: under the two room cards, since it needs no room and no host screen.
    h('section', { class: 'home-turns', 'aria-label': 'Play by message' },
      h('div', { class: 'home-turns-text' },
        h('h2', {}, 'Play by message'),
        h('p', {}, 'Take turns on your own time and send the link on. One friend or a group chat.')),
      h('a', { class: 'hbtn raised', href: TURNS_HASH, 'data-action': 'go-turns' }, icon('link', 28), 'Start one'),
      yourGames(kv, matches, 3)),
    h('p', { class: 'home-foot' },
      h('a', { class: 'home-how', href: HOW_HASH, 'data-action': 'go-how' }, icon('help', 26), 'New here? How to play and host'),
      h('span', { class: 'home-foot-note' }, 'Music plays from the host screen or from every phone · up to 20 players')),
    h('p', { class: 'home-legal', 'data-legal': '' }, 'Under 13? Play with a parent or guardian.', ...legalLinks()))));
  return { async stop() { /* nothing to clean up */ } };
}
