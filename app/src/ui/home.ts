import { dailyDate } from '../logic/daily/dates';
import { HALF_NAME, byName, leaguePlace, shortDay } from '../logic/daily/view';
import { CONFIG } from '../logic';
import type { Half } from '../logic/daily/play';
import type { LeagueSummary, PastDayView, TodayView } from '../net/daily/protocol';
import type { MatchApi } from '../net/match/client';
import { h, show, type Child } from './dom';
import { icon, logoMark, type IconName } from './kit';
import { button, flame, label, myName, myToken, num, page, playLink, profilePill, rememberName, row, tiles, wide, type DailyCtx, type DailyPage } from './daily/kit';
import { DAILY_HASH, HOST_HASH, HOW_HASH, JOIN_HASH, ME_HASH, NEW_LEAGUE_HASH, RESULTS_HASH, TURNS_HASH, YESTERDAY_HASH, leagueHash } from './route';
import { legalLinks } from './legalPage';
import { yourGames } from './turns/yourGames';

/**
 * The front page: today's Daily with its big button, your leagues, and the three ways into a live game. It draws at
 * once from what this browser knows and fills in scores and leagues when the server answers; if the server cannot be
 * reached, everything else on the page still works.
 */

/** The last answers, so coming back from another page does not blink. */
let last: { token: string | null; today: TodayView | null; leagues: LeagueSummary[] | null; yesterday: PastDayView | null } | null = null;
export function forgetHome(): void { last = null; }

/** Whether the leagues list is opened ("Show N more leagues"), remembered on this device. */
const OPEN_KEY = 'jukebox.daily.leaguesOpen';
export const leaguesOpen = (c: DailyCtx) => { try { return c.kv.getItem(OPEN_KEY) === '1'; } catch { return false; } };
export const setLeaguesOpen = (c: DailyCtx, open: boolean) => { try { c.kv.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* blocked */ } };

/** One of the big ways into a game, on the front page. */
export const door = (ic: IconName, title: string, sub: string, href: string, action: string) => h('a', { class: 'd-card d-door', href, 'data-action': action },
  h('span', { class: 'd-door-ic' }, icon(ic, 22)), h('span', { class: 'd-sp d-stack' }, h('b', {}, title), h('span', { class: 'd-mut d-14 d-pc' }, sub)), icon('chevronRight', 20));

export function mountHome(root: HTMLElement, c: DailyCtx, matches?: MatchApi): DailyPage {
  let alive = true;
  const token = myToken(c);
  if (last?.token !== token) last = null;
  // The server names today's Daily; until it answers, the date comes from this device's clock.
  let today = last?.today?.date === dailyDate(c.now()) ? last.today : null;
  let leagues = last?.leagues ?? null;
  let yesterday = last?.yesterday ?? null;
  let failed = false;
  const games = yourGames(c.kv, matches, 3);

  const half = (id: Half) => (id === 'blitz' ? today?.me?.blitz : today?.me?.closest_year);
  const done = (id: Half) => half(id)?.done === true;

  function dailyCard(): HTMLElement {
    const date = today?.date ?? dailyDate(c.now());
    const both = done('blitz') && done('closest_year');
    const streak = today?.me?.streak ?? 0;
    const none = today !== null && today.number === null;
    const status = (id: Half) => h('span', { class: 'd-chip', 'data-half': id, 'data-done': String(done(id)) },
      done(id) ? icon('correct', 14) : h('i', { class: 'd-ring', 'aria-hidden': 'true' }), HALF_NAME[id], done(id) ? num(half(id)!.score ?? 0) : null);
    const main = none
      ? h('p', { class: 'd-mut', 'data-no-daily': '' }, 'No Daily today. New songs at midnight Central.')
      : both
        ? h('a', { class: 'd-btn d-pri d-score', href: RESULTS_HASH, 'data-action': 'results' },
          h('span', { class: 'd-stack' }, 'Your score today', num(today!.me!.summary.total)), h('span', { class: 'd-go' }, 'Results', icon('chevronRight', 20)))
        : done('blitz') || done('closest_year')
          ? playLink(c, done('blitz') ? 'closest_year' : 'blitz', `Play ${HALF_NAME[done('blitz') ? 'closest_year' : 'blitz']}`)
          : button('Play today’s Daily', { look: 'pri', ic: 'play', href: DAILY_HASH, action: 'play-daily' });
    return h('section', { class: 'd-card d-hot d-daily', 'aria-label': 'Today’s Daily' },
      row('', label('Today’s Daily', 'd-pink'), streak > 0 ? flame(streak) : null, h('span', { class: 'd-sp' }),
        h('span', { class: 'd-mut d-14 d-num' }, `${today && today.number !== null ? `#${today.number} · ` : ''}${shortDay(date)}`)),
      main, none ? null : h('div', { class: 'd-status' }, status('blitz'), status('closest_year')));
  }

  function leaguesCard(): HTMLElement {
    if (token && leagues === null && !failed) {
      return h('section', { class: 'd-card d-c2 d-leagues', 'aria-label': 'Your leagues' }, row('d-leagues-head', h('b', {}, 'Your leagues')), h('p', { class: 'd-mut d-15' }, 'Loading…'));
    }
    if (token && leagues === null) {
      return h('section', { class: 'd-card d-c2 d-leagues', 'aria-label': 'Your leagues' }, row('d-leagues-head', h('b', {}, 'Your leagues')), h('p', { class: 'd-mut d-15' }, 'Can’t load them right now.'));
    }
    const list = byName(leagues ?? []);
    if (!list.length) {
      return h('section', { class: 'd-card d-c2 d-none-yet d-leagues', 'aria-label': 'Leagues', style: 'gap:8px;padding-bottom:18px' },
        h('b', { class: 'd-leagues-head' }, 'Leagues'), h('p', { class: 'd-mut d-15' }, 'Compare Daily scores with family or friends.'),
        button('Start a league', { size: 'sm', href: NEW_LEAGUE_HASH, action: 'new-league' }));
    }
    const both = done('blitz') && done('closest_year');
    const open = leaguesOpen(c) || list.length <= CONFIG.daily.leaguesShown;
    const rows = (open ? list : list.slice(0, CONFIG.daily.leaguesShown)).map((l) => h('a', { class: 'd-league-row', href: leagueHash(l.code), 'data-league': l.code },
      h('span', { class: 'd-sp d-stack' }, h('span', { class: 'd-name' }, l.name),
        l.today && !both ? h('span', { class: 'd-sub d-ph' }, `${done('blitz') ? 'Blitz' : 'Closest Year'} only`) : null),
      h('span', { class: 'd-place' }, leaguePlace(l, both)), icon('chevronRight', 18)));
    const more = list.length - CONFIG.daily.leaguesShown;
    return h('section', { class: 'd-card d-c2 d-leagues', 'aria-label': 'Your leagues' },
      row('d-leagues-head', h('b', { class: 'd-sp' }, 'Your leagues'), h('a', { class: 'd-new-link', href: NEW_LEAGUE_HASH, 'data-action': 'new-league' }, '+ New')),
      ...rows,
      more > 0 ? h('button', { class: 'd-more', type: 'button', 'data-action': 'more-leagues', 'aria-expanded': String(open), onclick: () => { setLeaguesOpen(c, !open); paint(); } },
        open ? 'Show fewer' : `Show ${more} more ${more === 1 ? 'league' : 'leagues'}`, icon(open ? 'chevronUp' : 'chevronDown', 18)) : null);
  }

  function yesterdayCard(): Child {
    const y = yesterday;
    if (!y?.me || y.number === null) return null;
    const part = (text: string, id: Half) => h('span', { class: 'd-stack' }, text, tiles(id, id === 'blitz' ? y.me!.blitz : y.me!.closest_year, 24));
    return h('a', { class: 'd-card d-c2 d-homeyday d-pc', href: YESTERDAY_HASH, 'data-action': 'yesterday' },
      row('', label(`Yesterday’s Daily · #${y.number}`), h('span', { class: 'd-sp' }), icon('chevronRight', 18, 'd-mut')),
      row('', num(y.me.summary.total), h('span', { class: 'd-mut' }, 'points')),
      h('div', { class: 'd-halves' }, part('BLITZ', 'blitz'), part('CLOSEST YEAR', 'closest_year')),
      h('p', { class: 'd-mut d-15' }, 'See the 10 songs'));
  }

  function paint() {
    if (!alive) return;
    const name = myName(c);
    show(root, h('main', { class: 'dl dl-home', 'data-page': 'home' },
      name ? h('span', { class: 'd-pc' }, profilePill(name)) : null,
      h('div', {},
        h('div', { class: 'd-lockup' }, logoMark(52), h('h1', {}, 'One Track Mind')),
        h('p', { class: 'd-tagline d-pc' }, 'Name the song. Guess the year. Beat your friends.')),
      h('div', { class: 'd-homegrid' },
        h('div', { class: 'd-homecol' }, dailyCard(), leaguesCard()),
        h('div', { class: 'd-homecol' },
          label('Live games', 'd-ph'),
          door('play', 'Host a game', 'Start a room on this screen', HOST_HASH, 'go-host'),
          door('enter', 'Join a game', 'Enter a room code', JOIN_HASH, 'go-join'),
          door('link', 'Play by message', 'Take turns, send the link on', TURNS_HASH, 'go-turns'),
          games, yesterdayCard())),
      h('div', { class: 'd-homefoot' },
        name ? h('a', { class: 'd-pillbtn d-ph', href: ME_HASH, 'data-action': 'profile' }, icon('user', 18), h('span', { class: 'd-ell' }, name)) : null,
        h('a', { class: 'd-pillbtn d-ph', href: HOW_HASH, 'data-action': 'go-how' }, icon('help', 18), 'How to play'),
        h('a', { class: 'd-how-small d-pc', href: HOW_HASH }, icon('help', 18), 'How to play'),
        h('p', { class: 'd-legal', 'data-legal': '' }, 'Under 13? Play with a parent or guardian.', ...legalLinks()))));
  }

  paint();
  void c.api.today(token).then((r) => {
    if (!alive) return;
    if (r.ok) { today = c.lastToday = r.today; rememberName(c, r.today.name); } else failed = true;
    keep(); paint();
  });
  if (token) {
    void c.api.myLeagues(token).then((r) => { if (!alive) return; if (r.ok) leagues = r.leagues; else failed = true; keep(); paint(); });
    if (wide()) void c.api.pastDay(token).then((r) => { if (alive && r.ok) { yesterday = r.day; keep(); paint(); } });
  }
  const keep = () => { last = { token, today, leagues, yesterday }; };
  return page(() => { alive = false; });
}
