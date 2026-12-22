import { CONFIG, MODES } from '../logic';
import { h, show } from './dom';
import { icon, wave, type IconName } from './kit';
import { DAILY_HASH, DAILY_HOW_HASH, HOME_HASH, HOST_HASH, JOIN_HASH, TURNS_HASH, type HowTab } from './route';
import { GUIDE_NAME, guideContext, guideSteps, stepBlock, timelinePractice, type GuideId } from './tutorial';

/**
 * #/how: what the game is, then how to play each game and how to host, before a party or on a phone. A plain scrolling
 * page (not the host stage), with the same steps as the phone walkthrough and the host's rules screen, at the default
 * settings.
 */
const tabOf = (id: (typeof MODES)[number]['id']): HowTab => (id === 'closest_year' ? 'closest-year' : id);
const TABS: Array<[HowTab, GuideId | 'about', string]> = [
  ['about', 'about', 'The game'],
  // The games in the registry's order, as on Choose a game.
  ...MODES.map((m): [HowTab, GuideId, string] => [tabOf(m.id), m.id, m.name]),
  ['host', 'host', 'Hosting'],
];
const INTRO: Record<GuideId, string> = {
  closest_year: 'Hear a song, guess the year it came out and who sings it. Closer guesses score more.',
  timeline: 'Hear a song and slot it into your own timeline of years. First to fill their timeline wins.',
  blitz: 'Hear a song and type its title or artist before anyone else. Faster answers score more.',
  snippet: 'Hear a tiny clip that grows longer. Name the song on the shortest clip you can.',
  host: 'One screen everyone can see runs the game. Everyone else plays on their phone. No accounts, no app.',
};

/** The introduction: what the game is, the ways to play it, and the games themselves. */
function about(): HTMLElement[] {
  const way = (ic: IconName, title: string, text: string, href: string) => h('li', {}, h('a', { class: 'how-card', href },
    h('span', { class: 'how-card-ic' }, icon(ic, 24)), h('span', { class: 'how-card-text' }, h('b', {}, title), h('span', {}, text)), icon('chevronRight', 20)));
  const D = CONFIG.daily;
  return [
    h('p', { class: 'how-intro' }, 'One Track Mind is a music guessing game. You hear a clip of a song and show what you know: its title, who sings it, or the year it came out. It is free, and there is nothing to install.'),
    h('h2', { class: 'how-h2' }, 'Three ways to play'),
    h('ul', { class: 'how-cards', 'data-ways': '' },
      way('calendar', 'The Daily', `${D.songsPerHalf * 2} new songs every day, the same for everyone. Play on your own and compare scores in a league with family or friends.`, DAILY_HOW_HASH),
      way('play', 'Live, together', `One screen runs the game, and up to ${CONFIG.maxPlayers} people answer on their phones.`, '#/how/host'),
      way('link', 'By message', 'Play a few songs, then send the link to a friend or a group. Everyone plays when they have time.', TURNS_HASH)),
    h('h2', { class: 'how-h2' }, 'The games'),
    h('ul', { class: 'how-cards', 'data-games': '' }, ...MODES.map((m) => way(m.icon, m.name, INTRO[m.id], `#/how/${tabOf(m.id)}`))),
  ];
}

export function mountHow(root: HTMLElement, tab: HowTab): { stop(): Promise<void> } {
  const id = TABS.find((t) => t[0] === tab)?.[1] ?? 'about';
  show(root, h('main', { class: 'how-page', 'data-page': 'how', 'data-guide': id },
    h('header', { class: 'how-top' },
      h('a', { class: 'how-brand', href: HOME_HASH, 'data-action': 'home' }, wave('small'), 'One Track Mind'),
      h('a', { class: 'hbtn quiet how-home', href: HOME_HASH }, icon('home', 22), 'Home')),
    h('h1', { class: 'how-title' }, id === 'about' ? 'How to play' : id === 'host' ? 'How to host' : `How to play ${GUIDE_NAME[id]}`),
    h('nav', { class: 'how-tabs', 'aria-label': 'Guides' }, ...TABS.map(([t, , label]) => h('a', {
      class: `how-tab${t === tab ? ' on' : ''}`, href: `#/how/${t}`, 'aria-current': t === tab ? 'page' : null,
    }, label))),
    ...(id === 'about' ? about() : [
      h('p', { class: 'how-intro' }, INTRO[id]),
      h('ol', { class: 'how-steps' }, ...guideSteps(id, guideContext(null)).map((s, i) => h('li', {},
        stepBlock(s.practice ? { ...s, art: timelinePractice } : s, i + 1, 'page')))),
    ]),
    h('footer', { class: 'how-foot' },
      id === 'about' ? h('a', { class: 'hbtn primary', href: DAILY_HASH }, icon('play', 26), 'Play today’s Daily')
        : id === 'host' ? h('a', { class: 'hbtn primary', href: HOST_HASH }, icon('play', 26), 'Host a game')
          : h('a', { class: 'hbtn primary', href: JOIN_HASH }, icon('enter', 26), 'Join a game'),
      h('a', { class: 'hbtn raised', href: HOME_HASH }, 'Back to home'))));
  window.scrollTo(0, 0);
  return { async stop() { /* nothing to clean up */ } };
}
