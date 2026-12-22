import { CONFIG } from '../../logic';
import { dailyDate } from '../../logic/daily/dates';
import { HALF_NAME, byName, halfNote, longDay, newBestLabel, otherHalf, points, shareLines, shortDay, weekday } from '../../logic/daily/view';
import type { Half, HalfView } from '../../logic/daily/play';
import type { LeaguePlace, LeagueSummary, PastDayView, ProfileView, TodayView } from '../../net/daily/protocol';
import { h, show, type Child } from '../dom';
import { icon } from '../kit';
import { DAILY_HASH, HOME_HASH, NEW_LEAGUE_HASH, leagueHash } from '../route';
import { railLeagues } from './daily';
import {
  button, cantReach, col, copyText, daysWord, flash, label, loading, myToken, notice, num, openSheet, page, playLink, row, shareButton, shell, siteLink, siteName,
  songList, tiles, toBeat, wide, type DailyCtx, type DailyPage,
} from './kit';

/** The score pages: one Daily done, the whole day's results, yesterday's songs, and Share. */

const D = CONFIG.daily;
const HOME = { label: 'Home', href: HOME_HASH };
const HUB = { label: 'Today’s Daily', href: DAILY_HASH };
const DAY_MAX = `out of ${points(D.halfMax * 2)}`;

type Played = NonNullable<PastDayView['me']>;
interface ShareScore { number: number; me: Played; streak: number }

/** What the chat gets, to look at before it goes. Phones open their share sheet; computers mostly copy. */
export function openShare(root: HTMLElement, c: DailyCtx, s: ShareScore): void {
  const lines = shareLines({ number: s.number, summary: s.me.summary, streak: s.streak, blitz: s.me.blitz, closestYear: s.me.closest_year, site: siteName(c) });
  const url = siteLink(c);
  const share = { text: `${lines.slice(0, -1).join('\n')}\n`, url };
  const copy = (look: 'pri' | 'ghost', cls: string) => {
    const b: HTMLElement = button('Copy', { look, cls, action: 'copy-score', onClick: () => void copyText(share.text + url).then((ok) => flash(b, ok ? 'Copied' : 'Could not copy')) });
    return b;
  };
  openSheet(root, 'Share your score',
    h('section', { class: 'd-card d-chat', 'data-share-text': '' }, ...lines.map((l) => h('p', {}, l))),
    h('div', { class: 'd-actions d-ph' }, shareButton(c, share), copy('ghost', '')),
    h('div', { class: 'd-pair d-pc' }, copy('pri', ''), shareButton(c, share, { look: 'ghost' })));
}

const streakOf = (t: TodayView | null) => t?.me?.streak ?? 0;

/** The last 7 days as bars (computers). */
export function sevenDays(recent: ProfileView['recent']): HTMLElement {
  const top = Math.max(1, ...recent.map((r) => r.total ?? 0));
  return h('section', { class: 'd-card d-c2 d-pc', 'data-seven': '' }, label('Last 7 days'), h('div', { class: 'd-bars7' },
    ...recent.map((r, i) => h('span', { class: r.total === null ? 'd-none' : i === recent.length - 1 ? 'd-today' : '' },
      r.total === null ? '–' : points(r.total), h('span', { class: 'd-col7' }, h('i', { style: `height:${((r.total ?? 0) / top) * 100}%` })), h('b', {}, weekday(r.date))))));
}

const box = (text: string, half: Half, v: HalfView, score: number | null) => h('div', { class: 'd-card' }, num(score ?? '–'), h('span', { class: 'd-mut d-14' }, text), tiles(half, v, 18));
export const songsOf = (half: Half, v: HalfView, head: string, why = true) => col('', label(head), songList(half, v, why));

/** One Daily finished: its score and songs, and the other one next. */
export function mountHalfDone(root: HTMLElement, c: DailyCtx, half: Half, date?: string): DailyPage {
  let alive = true;
  async function load() {
    const token = myToken(c);
    if (!token) { queueMicrotask(() => { if (alive) c.go(DAILY_HASH); }); return; }
    show(root, loading(c, { name: 'done', back: HUB }));
    const [d, t] = await Promise.all([c.api.pastDay(token, date ?? dailyDate(c.now())), c.api.today(token)]);
    if (!alive) return;
    if (!d.ok || !t.ok) { show(root, cantReach(c, () => void load())); return; }
    const day = d.day, me = day.me, today = t.today;
    const v = me && (half === 'blitz' ? me.blitz : me.closest_year);
    if (!me || !v?.done || day.number === null) { c.go(DAILY_HASH); return; }
    const other = otherHalf(half);
    const otherDone = (other === 'blitz' ? me.blitz : me.closest_year).done;
    const isToday = day.date === today.date;
    const best = isToday ? (half === 'blitz' ? me.newBest.blitz : me.newBest.closestYear) : false;
    let leagues: LeagueSummary[] = [];
    const paint = () => {
      const beat = isToday ? toBeat(half === 'blitz' ? today.toBeat.blitz : today.toBeat.closestYear) : null;
      show(root, shell(c, { name: 'done', back: HUB, right: label(`Daily ${HALF_NAME[half]} done`) }, h('div', { class: 'd-cols' },
        h('div', { class: 'd-scorecol d-col' },
          h('div', { class: 'd-total' }, label(`Daily ${HALF_NAME[half]} done`, 'd-pc'), label(HALF_NAME[half], 'd-ph'),
            h('p', { class: 'd-num d-big', 'data-score': '' }, points(v.score ?? 0)), h('p', { class: 'd-mut' }, `out of ${points(D.halfMax)} · ${halfNote(half, v)}`),
            best ? h('span', { class: 'd-tag', 'data-best': '' }, '★ New best!') : null),
          h('div', { class: 'd-ph' }, songList(half, v)),
          h('span', { class: 'd-push' }),
          isToday && !otherDone ? playLink(c, other, `Play ${HALF_NAME[other]} next`, { size: 'lg' }) : null,
          h('div', { class: 'd-pair' },
            button('Share', { size: 'sm', ic: 'share', action: 'open-share', onClick: () => openShare(root, c, { number: day.number!, me, streak: streakOf(today) }) }),
            button('Back to Daily', { size: 'sm', href: DAILY_HASH, action: 'back-daily' })),
          leagues.length ? h('div', { class: 'd-pc' }, railLeagues(leagues, otherDone, `${HALF_NAME[half]} only`)) : null),
        h('div', { class: 'd-col d-main d-pc' }, label('Your songs'), songList(half, v),
          beat ? h('section', { class: 'd-card d-c2' }, beat, h('p', { class: 'd-mut d-15' }, `Best ${HALF_NAME[half]} today in your leagues`)) : null))));
    };
    paint();
    if (isToday && wide()) void c.api.myLeagues(token).then((r) => { if (alive && r.ok && !root.querySelector('[data-sheet]')) { leagues = byName(r.leagues); paint(); } });
  }
  void load();
  return page(() => { alive = false; });
}

/** The day's results. `date`: a Daily finished after midnight. */
export function mountResults(root: HTMLElement, c: DailyCtx, date?: string): DailyPage {
  let alive = true;
  let timer: ReturnType<typeof setInterval> | null = null;
  async function load() {
    const token = myToken(c);
    if (!token) { queueMicrotask(() => { if (alive) c.go(DAILY_HASH); }); return; }
    show(root, loading(c, { name: 'results', back: HOME }));
    const [d, t] = await Promise.all([c.api.pastDay(token, date ?? dailyDate(c.now())), c.api.today(token)]);
    if (!alive) return;
    if (!d.ok || !t.ok) { show(root, cantReach(c, () => void load())); return; }
    const day = d.day, me = day.me;
    let today = t.today;
    let recent: ProfileView['recent'] = [];
    let hasLeague = day.leagues.length > 0;
    if (!me || day.number === null || !(me.blitz.done || me.closest_year.done)) { c.go(DAILY_HASH); return; }
    const both = me.blitz.done && me.closest_year.done;
    const paint = () => {
      const over = today.date !== day.date;
      const streak = streakOf(today);
      const best = over ? null : newBestLabel(me.newBest);
      show(root, shell(c, { name: 'results', back: HOME, right: label(`Daily #${day.number}${both ? ' done' : ''}`) },
        over && today.number !== null ? h('a', { class: 'd-banner d-new', href: DAILY_HASH, 'data-new-daily': '' }, icon('calendar', 20), h('span', { class: 'd-sp' }, `Daily #${today.number} is out`), h('span', { class: 'd-go' }, 'Play', icon('chevronRight', 18))) : null,
        h('div', { class: 'd-cols' },
          h('div', { class: 'd-scorecol d-col' },
            h('div', { class: 'd-total' }, label(`Daily #${day.number}${both ? ' done' : ''}`, 'd-pc'), label(over ? `Your score · ${shortDay(day.date)}` : 'Today’s score', 'd-ph'),
              h('p', { class: 'd-num d-big', 'data-score': '' }, points(me.summary.total)), h('p', { class: 'd-mut' }, DAY_MAX),
              best ? h('span', { class: 'd-tag', 'data-best': '' }, `★ ${best}`) : null),
            h('div', { class: 'd-boxes' }, box('Blitz', 'blitz', me.blitz, me.summary.blitz), box('Closest Year', 'closest_year', me.closest_year, me.summary.closestYear),
              streak > 0 ? h('div', { class: 'd-card d-days' }, h('b', { class: 'd-streak' }, icon('flame', 22), h('span', { class: 'd-streak-n' }, streak)), h('span', { class: 'd-mut d-14' }, daysWord(streak))) : null),
            !both && !over ? playLink(c, me.blitz.done ? 'closest_year' : 'blitz', `Play ${HALF_NAME[me.blitz.done ? 'closest_year' : 'blitz']}`, { size: 'lg' }) : null,
            button('Share', { look: both || over ? 'pri' : 'plain', size: 'lg', ic: 'share', action: 'open-share', onClick: () => openShare(root, c, { number: day.number!, me, streak }) }),
            ...(hasLeague ? leagueList(day.leagues, over ? `Your leagues · Daily #${day.number} final` : 'Your leagues so far today', over) : [firstLeague()])),
          h('div', { class: 'd-col d-main' },
            h('div', { class: 'd-songcols d-col' },
              me.blitz.done ? songsOf('blitz', me.blitz, 'Blitz songs') : null,
              me.closest_year.done ? songsOf('closest_year', me.closest_year, 'Closest Year songs') : null),
            recent.length ? sevenDays(recent) : null,
            over ? null : h('p', { class: 'd-nextup' }, icon('calendar', 18), 'Next Daily at midnight Central')))));
    };
    paint();
    const quiet = () => alive && !root.querySelector('[data-sheet]');
    if (wide()) void c.api.profile(token).then((r) => { if (quiet() && r.ok) { recent = r.profile.recent; paint(); } });
    if (!hasLeague) void c.api.myLeagues(token).then((r) => { if (quiet() && r.ok && r.leagues.length) { hasLeague = true; paint(); } });
    // Left open past midnight: say that the next one is out.
    timer = setInterval(() => {
      if (dailyDate(c.now()) === today.date) return;
      void c.api.today(token).then((r) => { if (quiet() && r.ok && r.today.date !== today.date) { today = r.today; paint(); } });
    }, D.dayCheckMs);
  }
  void load();
  return page(() => { alive = false; if (timer) clearInterval(timer); });
}

function leagueList(list: LeaguePlace[], title: string, over: boolean): Child[] {
  return [label(title), h('div', { class: 'd-list', 'data-leagues': over ? 'final' : 'today' }, ...byName(list).map((l) => h('a', { class: 'd-line d-place-row', href: leagueHash(l.code) },
    h('span', { class: 'd-sp d-stack' }, h('b', { class: 'd-name' }, l.name), l.leader ? h('span', { class: 'd-sub' }, `${l.leader.name} ${points(l.leader.total)} ${over ? 'won' : 'is ahead'}`) : null),
    num(`#${l.rank}`), h('span', { class: 'd-of' }, `of ${l.of}`), icon('chevronRight', 18))))];
}

const firstLeague = () => h('section', { class: 'd-card d-c2 d-first' }, h('b', { style: 'font-size:19px' }, 'Play against your family'),
  h('p', { class: 'd-mut d-15' }, 'Start a league and send the link to the group chat.'), button('Start a family league', { size: 'sm', href: NEW_LEAGUE_HASH, action: 'new-league' }));

/** Yesterday's Daily with its ten songs. */
export function mountYesterday(root: HTMLElement, c: DailyCtx): DailyPage {
  let alive = true;
  const none = () => show(root, notice(c, { name: 'yesterday', back: HOME }, { ic: 'calendar', title: 'You did not play yesterday', text: 'Today’s Daily is still open.' },
    button('Today’s Daily', { look: 'pri', href: DAILY_HASH })));
  function load() {
    const token = myToken(c);
    if (!token) { none(); return; }
    show(root, loading(c, { name: 'yesterday', back: HOME }));
    void c.api.pastDay(token).then((r) => {
      if (!alive) return;
      if (!r.ok) { show(root, cantReach(c, load)); return; }
      const { me, number, date } = r.day;
      if (!me || number === null) { none(); return; }
      const card = (text: string, half: Half, v: HalfView) => h('div', { class: 'd-card' }, h('span', { class: 'd-mut d-14' }, text), tiles(half, v, 24));
      const songs = (half: Half, v: HalfView, score: number | null) => (v.songs.length ? songsOf(half, v, `${HALF_NAME[half]} · ${score === null ? 'not finished' : points(score)}`, false) : null);
      show(root, shell(c, { name: 'yesterday', back: HOME },
        h('div', { class: 'd-ydayhead' }, h('div', { class: 'd-stack d-sp' },
          h('span', { class: 'd-lab d-pink' }, `Yesterday’s Daily · #${number} · `, h('span', { class: 'd-ph' }, shortDay(date)), h('span', { class: 'd-pc' }, longDay(date))),
          h('p', { class: 'd-num d-ydaytotal', 'data-score': '' }, points(me.summary.total)), h('p', { class: 'd-mut' }, DAY_MAX)),
        button('Play today’s Daily', { look: 'pri', ic: 'play', href: DAILY_HASH, cls: 'd-pc' })),
        h('div', { class: 'd-boxes d-ph' }, card('Blitz', 'blitz', me.blitz), card('Closest Year', 'closest_year', me.closest_year)),
        h('div', { class: 'd-songcols d-col' }, songs('blitz', me.blitz, me.summary.blitz), songs('closest_year', me.closest_year, me.summary.closestYear))));
    });
  }
  load();
  return page(() => { alive = false; });
}
