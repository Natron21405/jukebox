import { h, show } from './dom';
import { hostStage, icon, logoMark } from './kit';
import { HOST_HASH, HOW_HASH, JOIN_HASH } from './route';

export interface HomeApp { stop(): Promise<void> }

/** The front page (mockup E-HostHome): logo and tagline, then two equal cards, Host a game and Join a game. No state. */
export function mountHome(root: HTMLElement): HomeApp {
  const card = (title: string, text: string, link: HTMLElement) =>
    h('section', { class: 'home-card', 'aria-label': title }, h('h2', {}, title), h('p', {}, text), link);
  show(root, h('div', { class: 'home-wrap' }, hostStage({ class: 'home-stage', 'data-page': 'home' },
    h('div', { class: 'home-brand' },
      logoMark(100),
      h('h1', { class: 'home-title' }, 'Jukebox'),
      h('p', { class: 'home-tag' }, 'Hear the song. Guess the year. Name the artist.')),
    h('div', { class: 'home-cards' },
      card('Host a game', 'Open this on the screen everyone can see. Pick the game, then everyone joins on their phone.',
        h('a', { class: 'hbtn primary', href: HOST_HASH, 'data-action': 'go-host' }, icon('play', 30), 'Create a room')),
      card('Join a game', 'Someone else is hosting. Enter their room code and your name, then answer from this device.',
        h('a', { class: 'hbtn raised', href: JOIN_HASH, 'data-action': 'go-join' }, icon('enter', 30), 'Join a game'))),
    h('p', { class: 'home-foot' },
      h('a', { class: 'home-how', href: HOW_HASH, 'data-action': 'go-how' }, icon('help', 26), 'New here? How to play and host'),
      h('span', { class: 'home-foot-note' }, 'Music plays from the host screen or from every phone · up to 20 players')),
    h('p', { class: 'home-legal', 'data-legal': '' }, 'Ages 13+ because of children\'s online privacy rules, not the game\'s content.'))));
  return { async stop() { /* nothing to clean up */ } };
}
