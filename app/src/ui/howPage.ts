import { MODES } from '../logic';
import { h, show } from './dom';
import { icon, wave } from './kit';
import { HOME_HASH, type HowTab } from './route';
import { GUIDE_NAME, guideContext, guideSteps, stepBlock, timelinePractice, type GuideId } from './tutorial';

/**
 * #/how: How to play each game and how to host, before a party or on a phone. A plain scrolling page (not the host
 * stage), with the same steps as the phone walkthrough and the host's rules screen, at the default settings.
 */
const TABS: Array<[HowTab, GuideId, string]> = [
  // The games in the registry's order, as on Choose a game.
  ...MODES.map((m): [HowTab, GuideId, string] => [m.id === 'closest_year' ? 'closest-year' : m.id, m.id, m.name]),
  ['host', 'host', 'Hosting'],
];
const INTRO: Record<GuideId, string> = {
  closest_year: 'Hear a song, guess the year it came out and who sings it. Closer guesses score more.',
  timeline: 'Hear a song and slot it into your own timeline of years. First to fill their timeline wins.',
  blitz: 'Hear a song and type its title or artist before anyone else. Faster answers score more.',
  snippet: 'Hear a tiny clip that grows longer. Name the song on the shortest clip you can.',
  host: 'One screen everyone can see runs the game. Everyone else plays on their phone. No accounts, no app.',
};

export function mountHow(root: HTMLElement, tab: HowTab): { stop(): Promise<void> } {
  const id = TABS.find((t) => t[0] === tab)?.[1] ?? MODES[0].id;
  const steps = guideSteps(id, guideContext(null));
  show(root, h('main', { class: 'how-page', 'data-page': 'how', 'data-guide': id },
    h('header', { class: 'how-top' },
      h('a', { class: 'how-brand', href: HOME_HASH, 'data-action': 'home' }, wave('small'), 'One Track Mind'),
      h('a', { class: 'hbtn quiet how-home', href: HOME_HASH }, icon('home', 22), 'Home')),
    h('h1', { class: 'how-title' }, id === 'host' ? 'How to host' : `How to play ${GUIDE_NAME[id]}`),
    h('nav', { class: 'how-tabs', 'aria-label': 'Guides' }, ...TABS.map(([t, , label]) => h('a', {
      class: `how-tab${t === tab ? ' on' : ''}`, href: `#/how/${t}`, 'aria-current': t === tab ? 'page' : null,
    }, label))),
    h('p', { class: 'how-intro' }, INTRO[id]),
    h('ol', { class: 'how-steps' }, ...steps.map((s, i) => h('li', {},
      stepBlock(s.practice ? { ...s, art: timelinePractice } : s, i + 1, 'page')))),
    h('footer', { class: 'how-foot' },
      id === 'host'
        ? h('a', { class: 'hbtn primary', href: '#/host' }, icon('play', 26), 'Host a game')
        : h('a', { class: 'hbtn primary', href: '#/join' }, icon('enter', 26), 'Join a game'),
      h('a', { class: 'hbtn raised', href: HOME_HASH }, 'Back to home'))));
  window.scrollTo(0, 0);
  return { async stop() { /* nothing to clean up */ } };
}
