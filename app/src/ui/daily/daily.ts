import { CONFIG, blitzPoints } from '../../logic';
import { weekStart } from '../../logic/daily/dates';
import { HALF_NAME, byName, halfNote, leaguePlace, longDay, otherHalf, points, ranOut, soFar, streakWeek } from '../../logic/daily/view';
import type { Half, HalfView } from '../../logic/daily/play';
import type { LeagueSummary, PastDayView, ProfileView, TodayView } from '../../net/daily/protocol';
import { h, show, type Child } from '../dom';
import { icon } from '../kit';
import { DAILY_HASH, DAILY_HOW_HASH, HOME_HASH, RESULTS_HASH, YESTERDAY_HASH, halfHash, leagueHash } from '../route';
import {
  arm, button, cantReach, col, dots, flame, label, loading, markHow, myToken, notice, num, page, playLink, rememberName, row, shell, tiles, toBeat, wide,
  needToken, warmUp, type DailyCtx, type DailyPage,
} from './kit';

/** #/daily: today's two games, how far you are, and yesterday. And How the Daily works. */

const D = CONFIG.daily;
const HOME = { label: 'Home', href: HOME_HASH };
const DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

export function mountHub(root: HTMLElement, c: DailyCtx): DailyPage {
  let alive = true;
  let today: TodayView | null = null;
  let yesterday: PastDayView | null = null;
  let profile: ProfileView | null = null;
  let leagues: LeagueSummary[] = [];
  const token = myToken(c);

  const none: HalfView = { started: false, done: false, played: 0, score: null, songs: [] };

  function gameCard(t: TodayView, half: Half): HTMLElement {
    const v = (half === 'blitz' ? t.me?.blitz : t.me?.closest_year) ?? none;
    const other = (half === 'blitz' ? t.me?.closest_year : t.me?.blitz) ?? none;
    const going = v.started && !v.done;
    const out = going ? ranOut(half, v) : null;
    const what = half === 'blitz' ? `${D.songsPerHalf} songs · name the title · ${D.blitzSeconds} s each` : `${D.songsPerHalf} songs · year and artist · ${D.roundSeconds} s each`;
    return h('section', { class: `d-card d-game${v.done ? '' : ' d-hot'}`, 'data-game': half, 'data-state': v.done ? 'done' : going ? 'going' : 'new' },
      h('div', { class: 'd-stack' }, row('', h('b', { class: 'd-sp d-gname' }, HALF_NAME[half]), h('span', { class: 'd-of' }, going ? `${v.played} of ${D.songsPerHalf} used` : `up to ${points(D.halfMax)}`)),
        going ? null : h('p', { class: 'd-mut d-15' }, what)),
      going ? dots(half, v, null) : null,
      out ? h('p', { class: 'd-mut d-15' }, `Song ${out} ran out while you were away.`) : null,
      going ? row('', h('span', { class: 'd-mut d-sp' }, 'So far'), num(soFar(v))) : null,
      v.done ? row('', icon('correct', 22, 'd-k-right'), h('b', { class: 'd-sp' }, halfNote(half, v)), h('b', { class: 'd-num', style: 'font-size:24px' }, points(v.score ?? 0)))
        : going ? null : toBeat(half === 'blitz' ? t.toBeat.blitz : t.toBeat.closestYear),
      v.done ? button('See your answers', { look: 'ghost', size: 'sm', href: `${halfHash(half)}/done`, action: `answers-${half}` })
        // Coming back mid-game, the one to finish is the pink one.
        : playLink(c, half, going ? 'Keep going' : `Play ${HALF_NAME[half]}`, { look: other.started && !other.done && !going ? 'plain' : 'pri' }));
  }

  function yesterdayCard(y: PastDayView): Child[] {
    if (!y.me || y.number === null) return [];
    const part = (text: string, half: Half, v: HalfView, score: number | null) => h('span', {}, row('', label(text), num(score ?? '–')), tiles(half, v, 24));
    const { blitz, closest_year: cy, summary } = y.me;
    return [
      h('a', { class: 'd-card d-c2 d-yday d-ph', href: YESTERDAY_HASH, 'data-action': 'yesterday' },
        h('span', { class: 'd-sp d-stack', style: 'gap:6px' }, label(`Yesterday · #${y.number}`), h('span', { class: 'd-tilesrow' }, tiles('blitz', blitz, 16), tiles('closest_year', cy, 16))),
        num(summary.total), icon('chevronRight', 18)),
      h('a', { class: 'd-card d-c2 d-pc', href: YESTERDAY_HASH },
        row('', label(`Yesterday’s Daily · #${y.number}`), h('span', { class: 'd-sp' }), h('span', { class: 'd-more-songs' }, 'See the songs', icon('chevronRight', 16))),
        h('div', { class: 'd-ydaywide' },
          h('span', { class: 'd-stack' }, num(summary.total), h('span', { class: 'd-mut' }, `out of ${points(D.halfMax * 2)}`)),
          h('span', { class: 'd-ydayhalves' }, part('Blitz', 'blitz', blitz, summary.blitz), part('Closest Year', 'closest_year', cy, summary.closestYear)))),
    ];
  }

  function paint() {
    if (!alive || !today) return;
    const t = today;
    const me = t.me;
    const some = !!me && (me.blitz.done || me.closest_year.done);
    const both = !!me && me.blitz.done && me.closest_year.done;
    show(root, shell(c, { name: 'daily', back: HOME },
      h('div', { class: 'd-cols' }, col('d-main',
        h('div', { class: 'd-stack d-title' }, label(`Daily #${t.number} · ${longDay(t.date)}`, 'd-pink'), h('h1', { class: 'd-h1' }, 'Today’s Daily')),
        h('div', { class: 'd-games' }, gameCard(t, 'blitz'), gameCard(t, 'closest_year')),
        some ? h('section', { class: 'd-card d-c2' }, row('', h('b', { class: 'd-sp' }, 'Today’s score'), h('b', { class: 'd-num', style: 'font-size:22px' }, points(me!.summary.total)), h('span', { class: 'd-mut d-15' }, `/ ${points(D.halfMax * 2)}`)),
          both ? button('Results', { look: 'pri', size: 'sm', href: RESULTS_HASH, action: 'results' }) : null) : null,
        ...(yesterday ? yesterdayCard(yesterday) : []),
        h('p', { class: 'd-howfoot' }, h('a', { class: 'd-pillbtn', href: DAILY_HOW_HASH, 'data-action': 'how' }, icon('help', 18), 'How to play'))),
      profile || leagues.length ? h('aside', { class: 'd-col d-rail d-pc' },
        profile ? h('section', { class: 'd-card d-c2 d-railcard d-railstreak', style: 'gap:10px' }, label('Streak'), row('', flame(profile.streak, 24), h('span', { class: 'd-mut d-15' }, `${profile.streak === 1 ? 'day' : 'days'} in a row`)),
          h('div', { class: 'd-weekbars' }, ...streakWeek(profile.recent, weekStart(t.date), t.date).map((s, i) => h('span', { class: s }, h('i', {}), DAYS[i])))) : null,
        leagues.length ? railLeagues(leagues, both, me?.blitz.done ? 'Blitz only' : 'Closest Year only') : null) : null)));
  }

  function load() {
    show(root, loading(c, { name: 'daily', back: HOME }));
    void c.api.today(token).then((r) => {
      if (!alive) return;
      if (!r.ok) { show(root, cantReach(c, load)); return; }
      today = c.lastToday = r.today;
      rememberName(c, r.today.name);
      if (r.today.number === null) {
        show(root, notice(c, { name: 'daily', back: HOME }, { ic: 'calendar', title: 'No Daily today', text: 'New songs at midnight Central.' }, button('Home', { href: HOME_HASH })));
        return;
      }
      paint();
    });
    if (!token) return;
    void c.api.pastDay(token).then((r) => { if (r.ok) { yesterday = r.day; paint(); } });
    if (wide()) {
      void c.api.profile(token).then((r) => { if (r.ok) { profile = r.profile; paint(); } });
      void c.api.myLeagues(token).then((r) => { if (r.ok) { leagues = byName(r.leagues); paint(); } });
    }
  }
  load();
  warmUp();
  return page(() => { alive = false; });
}

/** The side card "Your leagues today" on computers. */
export function railLeagues(leagues: LeagueSummary[], both: boolean, only: string, title = 'Your leagues today'): HTMLElement {
  const list = h('section', { class: 'd-card d-c2 d-railcard' });
  const paint = (all: boolean) => {
    const shown = all ? leagues : leagues.slice(0, D.leaguesShown);
    const more = leagues.length - shown.length;
    list.replaceChildren(label(title), ...shown.map((l) => h('a', { class: 'd-railrow', href: leagueHash(l.code) },
      h('span', { class: 'd-sp d-stack' }, h('b', { class: 'd-name' }, l.name), l.today && !both ? h('span', { class: 'd-sub' }, only) : null),
      ...(l.today ? [num(`#${l.today.rank}`), h('span', { class: 'd-of' }, `of ${l.today.of}`)] : [h('span', { class: 'd-mut d-14' }, leaguePlace(l, both))]))),
    ...(more > 0 ? [h('button', { class: 'd-more', type: 'button', onclick: () => paint(true) }, `Show ${more} more ${more === 1 ? 'league' : 'leagues'}`)] : []));
  };
  paint(false);
  return list;
}

// ------------------------------------------------------------------ how it works

/** `then`: opened by the very first Play; its button goes on to that game. */
export function mountDailyHow(root: HTMLElement, c: DailyCtx, then?: Half): DailyPage {
  if (then) { warmUp(); void needToken(c); } // Play was tapped already: be ready for "Got it"
  const step = (n: number, title: string, phone: string, wideText: string) => h('section', { class: 'd-card d-step' }, h('span', { class: 'd-tag' }, n),
    h('div', { class: 'd-sp d-stack' }, h('b', {}, title), h('p', { class: 'd-ph' }, phone), h('p', { class: 'd-pc' }, wideText)));
  const bar = (what: string, pts: number, of: number, kind: string, plus = '') => row('', h('span', { class: 'd-what' }, what),
    h('span', { class: 'd-meter' }, h('i', { class: `d-t-${kind}`, style: `width:${(pts / of) * 100}%` })), num(`${plus}${points(pts)}`));
  const blitzAt = (s: number) => blitzPoints(s * 1000, D.blitzSeconds);
  const top = CONFIG.blitz.maxPoints;
  const year = D.cyYearPoints;
  const songMax = D.halfMax / D.songsPerHalf;
  const go = () => {
    markHow(c);
    if (then) { arm(c, then); c.go(halfHash(then)); } else if (history.length > 1) history.back(); else c.go(DAILY_HASH);
  };
  show(root, shell(c, { name: 'how', back: then ? HOME : { label: 'Back', onClick: go } },
    h('div', { class: 'd-cols' },
      col('d-main',
        h('div', { class: 'd-stack d-title' }, then ? label('Before your first Daily', 'd-pink') : null, h('h1', { class: 'd-h1' }, 'How the Daily works')),
        then ? null : h('p', { class: 'd-mut' }, 'Same 10 songs for everyone, new each day at midnight Central.'),
        step(1, `Blitz · ${D.songsPerHalf} songs`, `Name the title. ${D.blitzSeconds} seconds, ${CONFIG.blitz.maxTries} tries. Faster is better.`,
          `Name the song title before ${D.blitzSeconds} seconds run out. You get ${CONFIG.blitz.maxTries} tries. A right answer scores 1,000 down to 500, faster is better.`),
        step(2, `Closest Year · ${D.songsPerHalf} songs`, `Guess the year, type the artist. ${D.roundSeconds} seconds.`,
          `Guess the year it came out and type the artist. ${D.roundSeconds} seconds a song. Closer years score more, and the right artist adds ${D.cyArtistPoints}.`),
        step(3, `One score out of ${points(D.halfMax * 2)}`, `Each song is worth up to ${points(songMax)} points. Play both games once each, in any order.`,
          `Each song is worth up to ${points(songMax)} points, so each game is worth up to ${points(D.halfMax)}. Play both games once each, in any order.`),
        then ? null : step(4, 'Leagues and streaks', 'Your score shows in all your leagues. Play both games every day to keep your streak.',
          'Start a league or join one from a friend’s link. Your score shows in all your leagues. Play both games every day to keep your streak.'),
        h('div', { class: 'd-pc d-got' }, button(then ? 'Got it, let’s play' : 'Got it', { look: 'pri', onClick: go }))),
      h('aside', { class: 'd-col d-rail' }, h('section', { class: 'd-card d-c2 d-glance' }, label('Points at a glance'),
        h('b', {}, 'Blitz'), ...[1, 10, 25, D.blitzSeconds].map((s) => bar(`${s} sec`, blitzAt(s), top, 'right')), bar('Miss', 0, top, 'miss'),
        h('b', { style: 'margin-top:8px' }, 'Closest Year'), ...year.map((p, i) => bar(i ? `${i} off` : 'Exact', p, year[0], i ? 'close' : 'right')), bar(`${year.length}+ off`, 0, top, 'miss'),
        bar('Artist', D.cyArtistPoints, year[0], 'right', '+')))),
    h('div', { class: 'd-ph d-foot' }, button(then ? 'Got it, let’s play' : 'Got it', { look: 'pri', action: 'got-it', onClick: go }))));
  return page();
}
