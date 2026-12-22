import { h, show } from './dom';
import { icon, wave } from './kit';
import { HOME_HASH, PRIVACY_HASH, TERMS_HASH } from './route';
import './legal.css';

/**
 * #/terms and #/privacy: the Terms of use and the Privacy policy, as plain scrolling pages like How to play. Reached
 * only from two small links on the home page's age line (Nathan: legal notices stay minimal and out of the way).
 * Never name other games here; the not-affiliated line stays generic.
 */
export type LegalDoc = 'terms' | 'privacy';

/** Shown on both pages. Change it whenever either text changes. */
export const LEGAL_UPDATED = 'December 22, 2026';
/** The contact form (a Google Form owned by Nathan). No email address is shown anywhere. */
export const CONTACT_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSe3F8NzvtGo-d7wnpR-fQOQ53JRe2KbZn0P5ayuR4Q2ren8nQ/viewform';

const contact = (text = 'contact form') => h('a', { href: CONTACT_URL, target: '_blank', rel: 'noopener' }, text);
const item = (title: string, ...body: Array<string | HTMLElement>) => h('li', {}, h('b', {}, `${title}. `), ...body);
const para = (title: string, ...body: Array<string | HTMLElement>) => h('p', {}, h('b', {}, `${title}. `), ...body);

function terms(): HTMLElement[] {
  return [
    h('p', {}, 'By playing One Track Mind you agree to these terms.'),
    h('ol', { class: 'legal-list' },
      item('Free and as is', 'The game is free, with no ads, and is provided as is, with no warranty. It may change or stop at any time.'),
      item('Kids', 'Players under 13 must play with a parent or guardian, who agrees to these terms for them.'),
      item('Be decent', 'Don\'t use offensive, hateful or impersonating names. The host, or we, may remove any player.'),
      item('Music', 'Song clips are 30-second previews streamed from Apple and belong to their rights holders. The game doesn\'t sell or distribute music. Clips may be removed at a rights holder\'s request.'),
      item('No affiliation', 'One Track Mind is an independent game. It is not affiliated with or endorsed by Apple or any other game or company. All trademarks belong to their owners.'),
      item('Liability', 'To the extent the law allows, we aren\'t liable for any damages from using the game.'),
      item('Law', 'These terms are governed by the laws of Wisconsin, USA.'),
      item('Changes', 'We\'ll update the date above when these terms change.'),
      item('Contact', 'Use our ', contact(), '.')),
  ];
}

function privacy(): HTMLElement[] {
  return [
    h('p', {}, 'One Track Mind is a free party game run by an independent developer in Wisconsin, USA. Questions or requests: use our ', contact(), '.'),
    para('What we collect', 'When you play: the nickname you type and your answers (years, artists and song titles). Your browser keeps a few things on your own device so you can rejoin a game and skip setup next time: a random seat code, your nickname, your last game settings, which songs your games have played and your list of message games. If you play the Daily, your browser keeps a random player code (our server keeps only a scrambled copy), and we keep the nickname you use in each league and your Daily answers and scores. We don\'t ask for your real name, email, location or contacts. We use no cookies, ads, tracking or analytics.'),
    para('Who can see it', 'Nicknames and scores show on the host screen and on the phones of everyone in the same game. Anyone with the link to a message game can see its players\' nicknames and scores. In a Daily league, nicknames and Daily scores can be seen by its members and by anyone who opens the league\'s link, including today\'s board before they join.'),
    para('Who handles it', 'Game data is stored by Supabase, our database host. The site is hosted on GitHub Pages. Song previews stream straight from Apple. Our contact form is a Google Form, so anything you send through it is handled by Google. Each of these services sees your IP address and browser details when your device connects, under their own privacy policies.'),
    para('How long we keep it', 'Rooms, nicknames and answers are deleted automatically about 3 days after the game. Message games are deleted 14 days after their last turn, except a Duel still waiting on a turn, which is kept up to a year so it can be finished. A Daily league is deleted after 60 days with no plays or joins. Your Daily scores are kept so your streaks and best scores carry on. Our providers keep their own server logs on their own schedules.'),
    para('Children', 'Kids under 13 can play with a parent or guardian. Players should use a first name or nickname, never a full name. We don\'t knowingly collect personal information from children. If you think a child\'s personal information (such as a full name) ended up in a game, tell us through the contact form and we\'ll delete it.'),
    para('Your rights', 'You can ask to see or delete your data through the contact form. Since games delete themselves, there\'s often nothing left to remove. If you\'re in the EU or UK, our legal basis is legitimate interest in running the game you asked to play.'),
    para('Changes', 'We\'ll update the date above when this policy changes.'),
  ];
}

export function mountLegal(root: HTMLElement, doc: LegalDoc): { stop(): Promise<void> } {
  const title = doc === 'terms' ? 'Terms of use' : 'Privacy policy';
  const before = document.title;
  document.title = `${title} · One Track Mind`;
  show(root, h('main', { class: 'how-page legal-page', 'data-page': doc },
    h('header', { class: 'how-top' },
      h('a', { class: 'how-brand', href: HOME_HASH, 'data-action': 'home' }, wave('small'), 'One Track Mind'),
      h('a', { class: 'hbtn quiet how-home', href: HOME_HASH }, icon('home', 22), 'Home')),
    h('h1', { class: 'how-title' }, title),
    h('p', { class: 'legal-date' }, `Last updated ${LEGAL_UPDATED}`),
    ...(doc === 'terms' ? terms() : privacy()),
    h('p', { class: 'legal-other' }, doc === 'terms'
      ? h('a', { href: PRIVACY_HASH }, 'Privacy policy')
      : h('a', { href: TERMS_HASH }, 'Terms of use'))));
  window.scrollTo(0, 0);
  return { async stop() { document.title = before; } };
}

/** The two small links that end the home page's age line. */
export function legalLinks(): Array<string | HTMLElement> {
  return [' ', h('a', { href: TERMS_HASH, 'data-action': 'terms' }, 'Terms'), ' · ', h('a', { href: PRIVACY_HASH, 'data-action': 'privacy' }, 'Privacy')];
}
