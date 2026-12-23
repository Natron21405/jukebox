import { nameKey } from '../../logic/names';
import { byName, halfNote, points, seconds, shortDay } from '../../logic/daily/view';
import { dailyPlayer } from '../../net/daily/client';
import type { LeagueSummary, LinkPeek, ProfileView } from '../../net/daily/protocol';
import { h, show, type Child } from '../dom';
import { icon } from '../kit';
import { DAILY_HASH, HOME_HASH, ME_HASH, dashCode, type BestTab } from '../route';
import { forgetHome } from '../home';
import { railLeagues } from './daily';
import { sevenDays, songsOf } from './scores';
import {
  avatar, button, cantReach, col, daysWord, errorSlot, failText, field, label, linkCard, loading, myName, myToken, notice, num, openSheet, page, rememberName, row, setBusy, shell,
  wide, type DailyCtx, type DailyPage,
} from './kit';
import { CONFIG, decadeLabel } from '../../logic';

/** #/me: your scores, streak and best songs; changing your name; and moving to another device. */

const HOME = { label: 'Home', href: HOME_HASH };
const PROFILE = { label: 'Profile', href: ME_HASH };
const bestHash = (t: BestTab) => `${ME_HASH}/best${t === 'day' ? '' : `/${t}`}`;

/** Load the profile, or say what is in the way. */
function withProfile(root: HTMLElement, c: DailyCtx, name: string, alive: () => boolean, then: (p: ProfileView, token: string) => void) {
  const token = myToken(c);
  const nobody = () => show(root, notice(c, { name, back: HOME }, { ic: 'user', title: 'No scores yet', text: 'Play a Daily and your scores show up here.' }, button('Today’s Daily', { look: 'pri', href: DAILY_HASH })));
  if (!token) { nobody(); return; }
  show(root, loading(c, { name, back: HOME }));
  void c.api.profile(token).then((r) => {
    if (!alive()) return;
    if (r.ok) { rememberName(c, r.profile.name); then(r.profile, token); } else if (r.reason === 'no-player') nobody(); else show(root, cantReach(c, () => withProfile(root, c, name, alive, then)));
  });
}

export function mountProfile(root: HTMLElement, c: DailyCtx): DailyPage {
  let alive = true;
  withProfile(root, c, 'me', () => alive, (p, token) => {
    let leagues: LeagueSummary[] | null = null;
    let bothToday = false;
    const paint = () => {
      const other = (leagues ?? []).filter((l) => p.name && l.myName !== p.name);
      const line = leagues === null ? '' : leagues.length === 0 ? 'No leagues yet'
        : [`In ${leagues.length} ${leagues.length === 1 ? 'league' : 'leagues'}`, ...other.map((l) => `“${l.myName}” in ${l.name}`)].join(' · ');
      const { day, blitz, closestYear } = p.best;
      const stat = (n: number, text: string) => h('span', { class: 'd-stack' }, num(n), h('span', { class: 'd-mut' }, text));
      const best = (title: string, tab: BestTab, half: 'blitz' | 'closest_year', b: ProfileView['best']['blitz']) => (b ? h('a', { class: 'd-line', href: bestHash(tab), 'data-action': `best-${tab}` },
        h('span', { class: 'd-sp d-stack' }, h('b', {}, title), h('span', { class: 'd-sub' }, `Daily #${b.number} · ${halfNote(half, b.half).replace(' named', '')}`)), num(b.score), h('span', { class: 'd-more-songs' }, 'Songs', icon('chevronRight', 16))) : null);
      show(root, shell(c, { name: 'me', back: HOME }, h('div', { class: 'd-cols' },
        h('div', { class: 'd-profcol d-col' },
          h('div', { class: 'd-who' }, avatar(p.name ?? '?', 'd-av-56'), h('div', { class: 'd-sp d-stack' },
            h('h1', { class: 'd-h2' }, h('span', {}, p.name ?? 'Your scores'), p.name ? h('button', { class: 'd-iconbtn', type: 'button', 'aria-label': 'Change your name', 'data-action': 'rename', onclick: () => changeName(root, c, p, token, (renamed) => { for (const l of leagues ?? []) if (renamed.includes(l.code)) l.myName = p.name!; paint(); }) }, icon('pencil', 18)) : null),
            h('p', { class: 'd-mut d-15' }, line), h('p', { class: 'd-mut d-15', 'data-daily-only': '' }, 'Only Daily games count here'))),
          day ? h('a', { class: 'd-card d-c2 d-best', href: bestHash('day'), 'data-action': 'best-day' }, label('Best score'), num(day.score), h('span', { class: 'd-more-songs' }, `Daily #${day.number} · ${shortDay(day.date)} · see the songs`, icon('chevronRight', 16)))
            : h('section', { class: 'd-card d-c2 d-best' }, label('Best score'), h('p', { class: 'd-mut', style: 'margin:8px 0' }, 'Finish a Daily to set one.')),
          h('div', { class: 'd-two' }, h('div', { class: 'd-card' }, h('b', { class: 'd-streak' }, icon('flame', 24), p.streak), h('span', { class: 'd-mut' }, `${daysWord(p.streak)} in a row`)),
            h('div', { class: 'd-card' }, num(p.bestStreak), h('span', { class: 'd-mut' }, 'best streak'))),
          leagues?.length ? h('div', { class: 'd-pc' }, railLeagues(byName(leagues), bothToday, 'So far', 'Your leagues')) : null),
        col('d-main',
          h('section', { class: 'd-card d-c2' }, label('Average score'), h('div', { class: 'd-avgs' }, stat(p.averages.day, 'Overall'), stat(p.averages.blitz, 'Blitz'), stat(p.averages.closestYear, 'Closest Year'))),
          blitz || closestYear ? h('div', { class: 'd-list d-best2' }, best('Best Blitz', 'blitz', 'blitz', blitz), best('Best Closest Year', 'closest-year', 'closest_year', closestYear)) : null,
          funCard(p),
          sevenDays(p.recent),
          h('section', { class: 'd-card d-c2 d-device' }, icon('link', 20), h('span', { class: 'd-sp d-stack' }, h('b', {}, 'Add another device'), h('span', { class: 'd-sub' }, 'Play with this account on another phone or computer')),
            button('Make a link', { size: 'sm', href: `${ME_HASH}/device`, action: 'add-device' }))))));
    };
    paint();
    void c.api.myLeagues(token).then((r) => {
      if (!alive || !r.ok) return;
      leagues = r.leagues;
      const now = p.recent[p.recent.length - 1];
      bothToday = !!now && now.blitz !== null && now.closestYear !== null;
      if (!root.querySelector('[data-sheet]')) paint();
    });
  });
  return page(() => { alive = false; });
}

/** Fastest guess, exact years and best decade; each only once there is something to say. */
function funCard(p: ProfileView): HTMLElement | null {
  const f = p.fun;
  if (!f || (!f.fastest && !p.played.closestYear)) return null;
  const line = (key: string, title: string, sub: string, value: string | number) => h('div', { class: 'd-line', 'data-fun': key },
    h('span', { class: 'd-sp d-stack' }, h('b', {}, title), h('span', { class: 'd-sub' }, sub)), num(value));
  const best = f.bestDecade;
  return h('div', { class: 'd-list d-best2' },
    f.fastest ? line('fastest', 'Fastest guess', `${f.fastest.title} · Daily #${f.fastest.number}`, seconds(f.fastest.ms)) : null,
    p.played.closestYear ? line('exact', 'Exact years', 'Right on the year in Closest Year', f.exact) : null,
    best ? line('decade', 'Best decade', `${best.off.toFixed(1)} years off on average`, decadeLabel(best.decade))
      : p.played.closestYear && f.decadeIn ? line('decade', 'Best decade', `Play Closest Year ${f.decadeIn} more ${daysWord(f.decadeIn)} to find out`, '–') : null);
}

function changeName(root: HTMLElement, c: DailyCtx, p: ProfileView, token: string, repaint: (renamed: string[]) => void) {
  const f = field('Name', { id: 'player-name', value: p.name ?? '', max: CONFIG.maxNameLength, name: true });
  const err = errorSlot();
  const save = button('Save', { look: 'pri', action: 'save-name', onClick: () => void send() });
  f.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } });
  async function send() {
    const name = f.input.value.trim();
    if (!nameKey(name)) { err.say(failText('empty')); return; }
    if (name === p.name) { close(); return; }
    setBusy(save, true);
    const r = await c.api.renameMe(token, name);
    setBusy(save, false);
    if (!r.ok) { err.say(failText(r.reason)); return; }
    p.name = r.name;
    rememberName(c, r.name);
    forgetHome();
    close();
    repaint(r.renamed);
    if (!r.taken.length) return;
    // Names are one per league: where somebody already has it, the old one stays (the server says where).
    const done = openSheet(root, `You’re ${r.name} now`,
      ...r.taken.map((t) => h('p', {}, `“${r.name}” is taken in ${t.name}, so you stay ${t.myName} there.`)), h('p', { class: 'd-mut' }, `Everywhere else you’re ${r.name}.`),
      button('Done', { look: 'pri', onClick: () => done() }));
  }
  const close = openSheet(root, 'Change your name', f.el, h('p', { class: 'd-mut' }, 'Changes in all your leagues.'), err.el, save);
}

/** #/me/best: the songs of your best Daily, best Blitz or best Closest Year. */
export function mountBest(root: HTMLElement, c: DailyCtx, which: BestTab): DailyPage {
  let alive = true;
  const TABS: Array<[BestTab, string]> = [['day', 'Best Daily'], ['blitz', 'Best Blitz'], ['closest-year', 'Best Closest Year']];
  withProfile(root, c, 'best', () => alive, ({ best }) => {
    const b = which === 'day' ? best.day : which === 'blitz' ? best.blitz : best.closestYear;
    const what = which === 'day' ? 'Daily' : which === 'blitz' ? 'Blitz' : 'Closest Year';
    const chips = h('nav', { class: 'd-games-pick', 'aria-label': 'Which best' }, ...TABS.map(([t, text]) => h('a', { href: bestHash(t), 'aria-current': t === which ? 'page' : undefined }, text)));
    const lists: Child[] = !b ? [h('p', { class: 'd-mut' }, 'Finish one to see its songs here.')]
      : 'half' in b ? [songsOf(which === 'blitz' ? 'blitz' : 'closest_year', b.half, `${what} songs`)]
        : [songsOf('blitz', b.blitz, `Blitz songs${b.blitz.score === null ? '' : ` · ${points(b.blitz.score)}`}`), songsOf('closest_year', b.closestYear, `Closest Year songs${b.closestYear.score === null ? '' : ` · ${points(b.closestYear.score)}`}`)];
    show(root, shell(c, { name: 'best', back: PROFILE }, h('div', { class: 'd-besthead' }, chips,
      h('div', { class: 'd-stack d-sp' }, label(b ? `Your best ${what} · #${b.number} · ${shortDay(b.date)}` : `Your best ${what}`, 'd-pink'), b ? h('p', { class: 'd-num d-ydaytotal', 'data-score': '' }, points(b.score)) : null)),
    h('div', { class: 'd-songcols d-col' }, ...lists)));
  });
  return page(() => { alive = false; });
}

/** #/me/device */
export function mountDevice(root: HTMLElement, c: DailyCtx): DailyPage {
  let alive = true;
  const token = myToken(c);
  async function load() {
    if (!token) { queueMicrotask(() => { if (alive) c.go(ME_HASH); }); return; }
    show(root, loading(c, { name: 'device', back: PROFILE }));
    const r = await c.api.phoneLink(token);
    if (!alive) return;
    if (!r.ok) { show(root, cantReach(c, () => void load())); return; }
    show(root, shell(c, { name: 'device', back: PROFILE }, h('h1', { class: 'd-h1' }, 'Add another device'), h('p', { class: 'd-mut' }, 'Open this link on your other phone or computer to play there with this same account.'),
      ...linkCard(c, { label: 'One-time link', hash: `${ME_HASH}/${dashCode(r.code)}`, text: 'My One Track Mind link:', note: 'Works once, for 24 hours' }),
      h('p', { class: 'd-mut d-14 d-center' }, 'Lost a device? A league starter can “Let back in”.')));
  }
  void load();
  return page(() => { alive = false; });
}

/** #/me/CODE and #/back/CODE: that link opened on the other device. */
export function mountClaim(root: HTMLElement, c: DailyCtx, code: string): DailyPage {
  let alive = true;
  const dead = () => show(root, notice(c, { name: 'claim', brand: true }, { ic: 'link', title: 'This link doesn’t work anymore', text: 'It was already used or is over 24 hours old.' },
    h('section', { class: 'd-card d-c2 d-center', style: 'gap:4px' }, h('b', {}, 'Lost your phone?'), h('p', { class: 'd-mut d-15' }, 'Ask a league starter to let you back in.')), button('Go to home', { look: 'pri', href: HOME_HASH })));

  function ask(l: LinkPeek) {
    const name = l.name ?? 'this player';
    const back = l.letBackBy;
    const err = errorSlot();
    const here = myName(c);
    const other = here ? `${here} plays on this device. Switching signs ${here} out here.` : myToken(c) ? 'Scores already played on this device stay behind.' : null;
    const yes = button(back ? `Continue as ${name}` : l.name ? `Yes, I’m ${name}` : 'Yes, use it here', { look: 'pri', size: 'lg', action: 'claim', onClick: () => void claim() });
    async function claim() {
      setBusy(yes, true);
      const r = await c.api.claimPhone(code);
      if (!alive) return;
      if (r.ok) {
        dailyPlayer(c.kv).set({ token: r.token, playerId: r.playerId, lastName: l.name ?? '' });
        forgetHome();
        c.go(ME_HASH);
      } else if (r.reason === 'network' || r.reason === 'busy') { setBusy(yes, false); err.say(failText(r.reason)); } else dead();
    }
    const facts = back ? h('section', { class: 'd-card d-c2' },
      row('', h('span', { class: 'd-mut d-sp' }, 'Streak'), h('b', { class: 'd-streak' }, icon('flame', 15), l.streak)),
      l.leagues.length ? h('div', { class: 'd-row', style: 'align-items:flex-start' }, h('span', { class: 'd-mut d-sp' }, l.leagues.length === 1 ? 'League' : 'Leagues'), h('span', { class: 'd-stack', style: 'text-align:right;font-weight:700' }, ...l.leagues.map((x) => h('span', {}, x)))) : null) : null;
    show(root, shell(c, { name: 'claim', brand: true },
      h('div', { class: 'd-notice' }, back ? h('span', { class: 'd-disc d-disc-ok' }, icon('key', 40)) : avatar(name, 'd-av-56'),
        h('h1', { class: 'd-h2' }, back ? `Welcome back, ${name}` : l.name ? `Use this ${wide() ? 'computer' : 'device'} as ${name}?` : 'Bring your Daily scores here?'),
        h('p', { class: 'd-mut' }, back ? `${back.name} let you back in.` : 'Same name, leagues and streak.')),
      facts, other ? h('p', { class: 'd-mut d-15 d-center', 'data-switch': '' }, other) : null, err.el, h('span', { class: 'd-push' }),
      h('div', { class: 'd-actions' }, yes, button(back ? 'Not now' : 'Not me', { look: 'ghost', href: HOME_HASH }))));
  }

  function load() {
    show(root, loading(c, { name: 'claim', brand: true }));
    void c.api.peekLink(code).then((r) => {
      if (!alive) return;
      if (r.ok) ask(r); else if (r.reason === 'network' || r.reason === 'busy') show(root, cantReach(c, load)); else dead();
    });
  }
  if (code) load(); else dead();
  return page(() => { alive = false; });
}
