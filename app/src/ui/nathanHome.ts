import { h, show } from './dom';
import { icon, logoMark } from './kit';
import { label, page, type DailyPage } from './daily/kit';
import { door } from './home';
import { legalLinks } from './legalPage';
import { HOST_HASH, HOW_HASH, JOIN_HASH } from './route';

/** The front page of the /nathan version: live games only, all played with Nathan's playlist. */
export function mountNathanHome(root: HTMLElement): DailyPage {
  show(root, h('main', { class: 'dl dl-home', 'data-page': 'home', 'data-version': 'nathan' },
    h('div', {},
      h('div', { class: 'd-lockup' }, logoMark(52), h('h1', {}, 'One Track Mind')),
      h('p', { class: 'd-tagline', 'data-nathan': '' }, 'Nathan’s playlist')),
    h('div', { class: 'd-homegrid' },
      h('div', { class: 'd-homecol' },
        label('Live games', 'd-ph'),
        door('play', 'Host a game', 'Start a room on this screen', HOST_HASH, 'go-host'),
        door('enter', 'Join a game', 'Enter a room code', JOIN_HASH, 'go-join'))),
    h('div', { class: 'd-homefoot' },
      h('a', { class: 'd-pillbtn d-ph', href: HOW_HASH, 'data-action': 'go-how' }, icon('help', 18), 'How to play'),
      h('a', { class: 'd-how-small d-pc', href: HOW_HASH }, icon('help', 18), 'How to play'),
      h('p', { class: 'd-legal', 'data-legal': '' }, 'Under 13? Play with a parent or guardian.', ...legalLinks()))));
  return page(() => undefined);
}
