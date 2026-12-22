import { CONFIG } from '../../logic';
import { nameKey } from '../../logic/names';
import { boardRows, byName, leaguePlace, points, weekLabel, weekday, type BoardGame, type BoardRow, type BoardTab } from '../../logic/daily/view';
import { addDays } from '../../logic/daily/dates';
import type { LeagueBoardView, LeaguePeek, LeagueSummary, TodayView } from '../../net/daily/protocol';
import { h, show, type Child } from '../dom';
import { icon } from '../kit';
import { DAILY_HASH, HOME_HASH, NEW_LEAGUE_HASH, RESULTS_HASH, leagueHash } from '../route';
import {
  avatar, button, cantReach, closeButton, copyText, errorSlot, failText, field, flame, flash, label, linkCard, loading, myName, myToken, nameField, needToken, notice, num,
  openSheet, overPage, page, rememberName, row, setBusy, shareButton, shell, siteLink, wide, type DailyCtx, type DailyPage,
} from './kit';

/** #/league/CODE: a league's board (or joining it), inviting people, its settings, and starting a new one. */

const HOME = { label: 'Home', href: HOME_HASH };
const players = (n: number) => `${n} ${n === 1 ? 'player' : 'players'}`;
const TABS: Array<[BoardTab, string]> = [['today', 'Today'], ['week', 'This week'], ['all', 'All time']];
const GAMES: Array<[BoardGame, string]> = [['overall', 'Overall'], ['blitz', 'Blitz'], ['closest_year', 'Closest Year']];

/** What a league page needs besides its board: the list of your leagues and today's Daily (the side column on computers). */
interface Side { leagues: LeagueSummary[]; today: TodayView | null }

const playedBoth = (t: TodayView | null) => !!t?.me && t.me.blitz.done && t.me.closest_year.done;

function sideColumn(s: Side, code: string | null): HTMLElement {
  const me = s.today?.me;
  const some = !!me && (me.blitz.done || me.closest_year.done);
  const chip = (text: string, done: boolean) => h('span', { class: 'd-chip' }, done ? icon('correct', 14) : h('i', { class: 'd-ring', 'aria-hidden': 'true' }), text);
  return h('aside', { class: 'd-side d-pc' },
    row('d-side-head', h('span', { class: 'd-lab d-sp' }, 'Your leagues'), s.leagues.length ? h('a', { class: 'd-new-link', href: NEW_LEAGUE_HASH }, '+ New') : null),
    ...byName(s.leagues).map((l) => h('a', { class: `d-side-row${l.code === code ? ' on' : ''}`, href: leagueHash(l.code), 'aria-current': l.code === code ? 'page' : undefined },
      h('b', { class: 'd-sp d-ell' }, l.name), h('span', { class: 'd-place' }, leaguePlace(l, playedBoth(s.today))))),
    ...(s.leagues.length ? [] : [h('p', { class: 'd-mut d-side-row' }, 'None yet'), h('a', { class: 'd-side-row d-new-link', href: NEW_LEAGUE_HASH }, '+ Start a league')]),
    s.today && s.today.number !== null ? h('a', { class: 'd-card d-c2 d-sidedaily', href: some ? RESULTS_HASH : DAILY_HASH }, label('Today’s Daily'),
      some ? row('', num(me!.summary.total), h('span', { class: 'd-sp' }), me!.streak ? flame(me!.streak) : null) : null,
      h('div', { class: 'd-status' }, chip('Blitz', !!me?.blitz.done), chip('Closest Year', !!me?.closest_year.done)),
      h('span', { class: 'd-more-songs' }, some ? 'See results' : 'Play', icon('chevronRight', 16))) : null);
}

async function loadSide(c: DailyCtx, token: string | null): Promise<Side> {
  if (!wide()) return { leagues: [], today: null };
  const [l, t] = await Promise.all([token ? c.api.myLeagues(token) : null, c.api.today(token)]);
  return { leagues: l?.ok ? l.leagues : [], today: t.ok ? t.today : null };
}

// ------------------------------------------------------------------ the board

/** Which board is open. Every visit to a league starts on Today, Overall (Nathan, 2026-12-22). */
const view: { tab: BoardTab; game: BoardGame } = { tab: 'today', game: 'overall' };

function boardPage(root: HTMLElement, c: DailyCtx, b: LeagueBoardView, side: Side, repaint: () => void, token: string): HTMLElement {
  const alone = b.members.length === 1;
  const rows = boardRows(b.boards, b.members, b.me, view.tab, view.game);
  const empty = !rows.some((r) => r.rank !== null);
  const mine = b.boards.today.find((r) => r.playerId === b.me);
  const played = !!mine && mine.blitz !== null && mine.closestYear !== null;
  const invite = leagueHash(b.code, 'invite');

  const menu = () => {
    const link = siteLink(c, leagueHash(b.code));
    const copy: HTMLElement = button('Copy league link', { ic: 'link', action: 'copy-link', onClick: () => void copyText(link).then((ok) => flash(copy, ok ? 'Copied' : 'Could not copy')) });
    openSheet(root, b.name, copy, button('Leave this league', { look: 'danger-ghost', action: 'leave', onClick: leave }));
  };
  const leave = () => {
    const err = errorSlot();
    const close = openSheet(root, `Leave ${b.name}?`, h('p', { class: 'd-mut' }, `Your scores leave the ${b.name} board. You can join again with the link.`), err.el,
      button('Leave league', { look: 'danger', action: 'leave-yes', onClick: (x) => {
        setBusy(x, true);
        void c.api.leaveLeague(token, b.code).then((r) => { if (r.ok) { close(); c.go(HOME_HASH); } else { setBusy(x, false); err.say(failText(r.reason)); } });
      } }), button('Cancel', { look: 'ghost', onClick: () => close() }));
  };
  const corner = (cls: string) => (b.starter
    ? h('a', { class: `d-iconbtn ${cls}`, href: leagueHash(b.code, 'settings'), 'aria-label': 'League settings', 'data-action': 'settings' }, icon('gear', 20))
    : h('button', { class: `d-iconbtn ${cls}`, type: 'button', 'aria-label': 'More', 'data-action': 'league-menu', onclick: menu }, '⋯'));

  const pick = <T extends string>(cls: string, name: string, list: Array<[T, string]>, now: T, set: (v: T) => void, lead: Child = null) => h('div', { class: cls, role: 'group', 'aria-label': name }, lead,
    ...list.map(([v, text]) => h('button', { type: 'button', 'aria-pressed': String(v === now), 'data-pick': v, onclick: () => {
      set(v); repaint(); root.querySelector<HTMLElement>(`main:not([data-under]) [data-pick="${v}"]`)?.focus({ preventScroll: true });
    } }, text)));

  const remind = () => {
    const text = `Have you played today’s Daily? ${b.name} is waiting.`;
    return shareButton(c, { text, url: siteLink(c) }, { look: 'plain', size: 'sm', action: 'remind' });
  };
  const remindButton = remind();
  remindButton.querySelector('span')!.textContent = 'Remind the league';

  return shell(c, { name: 'league', back: HOME, right: row('', h('a', { class: 'd-invite', href: invite, 'data-action': 'invite' }, icon('link', 18), 'Invite'), corner('')) },
    h('div', { class: 'd-cols' }, sideColumn(side, b.code), h('div', { class: 'd-boardcol' },
      h('div', { class: 'd-leaguebar' }, h('div', { class: 'd-stack d-leaguetitle d-sp' }, h('h1', { class: 'd-h1' }, b.name), h('p', { class: 'd-mut' }, players(b.members.length))),
        button('Invite', { ic: 'link', size: 'sm', href: invite, cls: 'd-pc' }), corner('d-pc')),
      h('div', { class: 'd-pickers d-col' }, pick('d-seg', 'Board', TABS, view.tab, (v) => { view.tab = v; }),
        alone ? null : pick('d-games-pick', 'Rank by', GAMES, view.game, (v) => { view.game = v; }, h('span', { class: 'd-mut d-14 d-pc' }, 'Rank by'))),
      view.tab === 'week' ? h('p', { class: 'd-mut d-15' }, `${weekLabel(b.boards.weekStart)} · added up`) : null,
      empty && !alone ? h('p', { class: 'd-boardhint', 'data-empty': '' }, view.tab === 'today' ? 'Nobody has played today yet.' : view.tab === 'week' ? 'Nobody has played this week yet.' : 'Nobody has played yet.') : null,
      boardTable(b, rows),
      alone ? h('p', { class: 'd-boardhint' }, 'Just you so far.') : null,
      alone ? button('Invite people', { look: 'pri', ic: 'link', href: invite, action: 'invite-people' }) : null,
      !played && (alone || empty || !mine) ? button('Play today’s Daily', { look: alone ? 'plain' : 'pri', ic: 'play', href: DAILY_HASH, action: 'play-daily' })
        : alone || view.tab !== 'today' ? null : remindButton)));
}

/** Phones show the one number the board ranks by; computers every column. */
function boardTable(b: LeagueBoardView, rows: BoardRow[]): HTMLElement {
  const { tab, game } = view;
  const dash = (n: number | null) => (n === null ? '–' : points(n));
  const cell = (cls: string, v: string, key = false, only = '') => h('span', { class: `d-cell d-w-${cls}${key ? ' d-key' : ''} ${only}`.trim() }, v);
  const head = (cls: string, text: string, key = false, only = 'd-pc') => h('span', { class: `d-cell d-w-${cls}${key ? ' d-hot-col' : ''} ${only}`.trim() }, text);
  const total = (r: BoardRow) => (r.blitz === null && r.closestYear === null ? null : (r.blitz ?? 0) + (r.closestYear ?? 0));

  const heads = tab === 'today' ? [head('blitz', 'Blitz', game === 'blitz'), head('cy', 'Closest Year', game === 'closest_year'), head('total', 'Total', game === 'overall')]
    : tab === 'week' ? [...Array.from({ length: 7 }, (_, i) => head('day', weekday(addDays(b.boards.weekStart, i)))), head('sum', 'Total', true)]
      : [head('dailies', 'Dailies'), head('avg', 'Average', true, ''), head('best', 'Best', false, '')];
  const cells = (r: BoardRow): Child[] => (tab === 'today' ? [
    r.streak ? flame(r.streak) : null,
    cell('key', dash(r.score), true, 'd-ph'),
    cell('blitz', dash(r.blitz), game === 'blitz', 'd-pc'), cell('cy', dash(r.closestYear), game === 'closest_year', 'd-pc'), cell('total', dash(total(r)), game === 'overall', 'd-pc'),
  ] : tab === 'week' ? [
    h('span', { class: 'd-week d-ph', 'aria-hidden': 'true' }, ...r.days.map((d) => h('i', { class: d === null ? '' : 'on' }))),
    ...r.days.map((d) => cell('day', dash(d), false, 'd-pc')), cell('sum', dash(r.score), true),
  ] : [cell('dailies', r.dailies ? String(r.dailies) : '–', false, 'd-pc'), cell('avg', dash(r.score), true), cell('best', dash(r.best))]);

  return h('div', { class: 'd-boardwrap' },
    h('div', { class: `d-boardhead${tab === 'all' ? '' : ' d-pc'}`, 'aria-hidden': 'true' }, h('span', { class: 'd-rank' }), h('span', { class: 'd-sp' }, h('span', { class: 'd-pc' }, 'Player')), ...heads),
    h('div', { class: 'd-list', 'data-board': `${tab}-${game}` }, ...rows.map((r) => h('div', { class: `d-line${r.you ? ' d-you' : ''}`, 'data-player': r.name, 'data-rank': r.rank ?? '' },
      h('span', { class: 'd-rank' }, r.rank ?? '–'),
      h('span', { class: 'd-sp d-stack' }, h('span', { class: 'd-name' }, r.name, r.you ? h('span', { class: 'd-youtag' }, ' · you') : null), r.note ? h('span', { class: 'd-sub' }, r.note) : null),
      ...cells(r)))));
}

// ------------------------------------------------------------------ #/league/CODE

export function mountLeague(root: HTMLElement, c: DailyCtx, code: string, which: 'board' | 'invite' | 'settings'): DailyPage {
  let alive = true;
  view.tab = 'today'; view.game = 'overall';
  async function load() {
    if (!code) { show(root, gone(c)); return; } // not a code at all: a cut-off or mistyped link
    const token = myToken(c);
    show(root, loading(c, { name: 'league', back: HOME }));
    if (!token) { joinPage(); return; }
    const [r, side] = await Promise.all([c.api.board(token, code), loadSide(c, token)]);
    if (!alive) return;
    if (!r.ok) {
      if (r.reason === 'no-league') show(root, gone(c));
      else if (r.reason === 'not-member' || r.reason === 'no-player') joinPage();
      else show(root, cantReach(c, () => void load()));
      return;
    }
    const b = r.board;
    const paint = () => {
      const board = boardPage(root, c, b, side, paint, token);
      if (which === 'board' || (which === 'settings' && !b.starter)) show(root, board);
      else show(root, ...overPage(board, which === 'invite' ? invitePage(c, b) : settingsPage(root, c, b, token, () => void load(), paint)));
    };
    paint();
  }
  function joinPage() {
    void c.api.peekLeague(code).then((r) => {
      if (!alive) return;
      if (!r.ok) { show(root, r.reason === 'no-league' ? gone(c) : cantReach(c, () => void load())); return; }
      if (r.members >= CONFIG.daily.maxLeagueMembers) { show(root, full(c, r.name)); return; }
      join(root, c, code, r, () => alive, () => {
        // Joined: the same address now shows the board.
        if (location.hash === leagueHash(code)) void load(); else c.go(leagueHash(code));
      });
    });
  }
  void load();
  return page(() => { alive = false; });
}

const gone = (c: DailyCtx) => notice(c, { name: 'league-gone', brand: true }, { ic: 'link', title: 'This league is gone', text: `Its starter closed it, or nobody played for ${CONFIG.daily.leagueIdleDays} days.` },
  button('Start a new league', { look: 'pri', href: NEW_LEAGUE_HASH }), button('Play today’s Daily', { look: 'ghost', href: DAILY_HASH }));
const full = (c: DailyCtx, name: string) => notice(c, { name: 'league-full', brand: true }, { ic: 'user', title: `${name} is full`, text: `Leagues hold up to ${CONFIG.daily.maxLeagueMembers} players.` },
  button('Start my own league', { look: 'pri', href: NEW_LEAGUE_HASH }), button('Play today’s Daily', { look: 'ghost', href: DAILY_HASH }));

/** Joining from a link: with your main name if you have one, or another for this league if it is taken here. */
function join(root: HTMLElement, c: DailyCtx, code: string, l: LeaguePeek, alive: () => boolean, done: () => void) {
  const main = myName(c);
  /** The name to join with; null is the main name. */
  let taken: { name: string; suggestions: string[] } | null = null;
  let changing = !main;
  let picked = main ?? '';
  let typing = false;

  const lost = () => {
    const close = openSheet(root, 'Lost your device?', h('p', { class: 'd-mut' }, `Ask ${l.starterName ?? 'the starter'}, who started ${l.name}, to let you back in. Or open “Add another device” on your old one.`),
      button('Got it', { look: 'pri', onClick: () => close() }));
  };

  function paint() {
    const err = errorSlot();
    const f = nameField(changing || typing ? picked : '');
    const go = button(taken && !typing ? `Join as ${picked}` : `Join ${l.name}`, { look: 'pri', size: 'lg', action: 'join', onClick: () => void send() });
    f.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } });

    async function send() {
      const typed = changing || typing;
      const name = typed ? f.input.value.trim() : picked;
      if (!nameKey(name)) { err.say(failText('empty')); f.input.focus(); return; }
      setBusy(go, true);
      const p = await needToken(c);
      // The main name goes along only when it is new, so that joining never renames anyone elsewhere.
      const r = p.ok ? await c.api.joinLeague(p.token, code, name === main ? undefined : name) : p;
      if (!alive()) return;
      if (r.ok) { if (!main) rememberName(c, name); done(); return; }
      if (r.reason === 'taken') {
        const more = [r.suggestion].filter((x): x is string => !!x);
        taken = { name, suggestions: more };
        picked = more[0] ?? '';
        changing = false;
        typing = !more.length;
        paint();
        return;
      }
      if (r.reason === 'no-league') { show(root, gone(c)); return; }
      if (r.reason === 'full') { show(root, full(c, l.name)); return; }
      setBusy(go, false);
      err.say(failText(r.reason));
    }

    const who: Child[] = taken ? [
      h('p', { 'data-taken': '' }, `There’s already a ${taken.name} here. Pick a name${main ? ' for this league only' : ''}.`),
      h('div', { class: 'd-names', role: 'group', 'aria-label': 'Names' },
        ...taken.suggestions.map((s) => h('button', { type: 'button', 'aria-pressed': String(!typing && picked === s), onclick: () => { picked = s; typing = false; paint(); } }, s)),
        h('button', { type: 'button', 'aria-pressed': String(typing), 'data-action': 'type-name', onclick: () => { typing = true; picked = ''; paint(); root.querySelector('input')?.focus(); } }, 'Type one…')),
      typing ? f.el : null,
      main ? h('p', { class: 'd-mut d-15' }, `You stay ${main} in your other leagues.`) : null,
      h('button', { class: 'd-textbtn', type: 'button', 'data-action': 'thats-me', onclick: lost }, 'That’s me, I lost my device ›'),
    ] : changing ? [f.el] : [
      h('section', { class: 'd-card d-joinas' }, avatar(picked), h('span', { class: 'd-sp d-stack' }, h('span', { class: 'd-mut d-14' }, 'Joining as'), h('b', { class: 'd-ell' }, picked)),
        h('button', { class: 'd-textbtn', type: 'button', 'data-action': 'change-name', onclick: () => { changing = true; paint(); root.querySelector('input')?.focus(); } }, 'Change')),
    ];

    show(root, shell(c, { name: 'join-league', brand: true }, h('div', { class: 'd-joinwrap d-col' },
      h('div', { class: 'd-joinmain d-col' },
        h('section', { class: 'd-card d-hot d-joincard' }, label('Join the league', 'd-pink'), h('h1', { class: 'd-h1' }, l.name), h('p', { class: 'd-mut' }, `${players(l.members)}${l.starterName ? ` · started by ${l.starterName}` : ''}`)),
        ...who, err.el, h('span', { class: 'd-push' }), go),
      h('section', { class: 'd-card d-c2 d-joinpeek d-pc' }, label(`Today in ${l.name}`),
        l.today.length ? h('div', { class: 'd-list' }, ...l.today.slice(0, 6).map((r) => h('div', { class: 'd-line' }, h('span', { class: 'd-rank' }, r.rank), h('span', { class: 'd-sp d-name' }, r.name), r.streak ? flame(r.streak) : null, num(r.total))))
          : h('p', { class: 'd-mut d-15' }, 'Nobody has played today yet.'),
        row('d-thenplay', icon('play', 22), h('span', { class: 'd-stack' }, h('b', {}, 'Then play today’s Daily'), h('span', { class: 'd-mut d-14' }, `${CONFIG.daily.songsPerHalf} Blitz + ${CONFIG.daily.songsPerHalf} Closest Year songs`)))))));
  }
  paint();
}

// ------------------------------------------------------------------ invite, settings, start (boxes over the board on computers)

const panelTitle = (c: DailyCtx, text: string, back: string) => row('', h('h1', { class: 'd-h1 d-sp' }, text), closeButton(() => c.go(back), 'd-pc'));

function invitePage(c: DailyCtx, b: LeagueBoardView): HTMLElement {
  const back = leagueHash(b.code);
  return shell(c, { name: 'invite', back: { label: b.name, href: back } },
    closeButton(() => c.go(back), 'd-pc'),
    h('div', { class: 'd-notice' }, h('span', { class: 'd-disc d-disc-ok' }, icon('tick', 40)), h('h1', { class: 'd-h2' }, `${b.name} is ready`)),
    ...linkCard(c, { label: 'League link', hash: back, text: `Join ${b.name} on One Track Mind:` }),
    button('Go to the board', { look: 'text', href: back, action: 'go-board' }));
}

function settingsPage(root: HTMLElement, c: DailyCtx, b: LeagueBoardView, token: string, reload: () => void, repaint: () => void): HTMLElement {
  const back = leagueHash(b.code);
  const err = errorSlot();
  const f = field('Name', { id: 'league-name', value: b.name, max: CONFIG.daily.leagueNameMax });
  const save = button('Save', { size: 'sm', action: 'save-name', onClick: () => void rename() });
  f.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void rename(); } });
  async function rename() {
    const name = f.input.value.trim();
    if (!name) { err.say(failText('empty-league-name')); return; }
    err.say('');
    setBusy(save, true);
    const r = await c.api.renameLeague(token, b.code, name);
    setBusy(save, false);
    if (!r.ok) { err.say(failText(r.reason)); return; }
    b.name = name;
    repaint();
    const again = root.querySelector<HTMLElement>('[data-action=save-name]');
    if (again) flash(again, 'Saved');
  }

  /** A question first, then the server; on success `then`. */
  const ask = (title: string, text: string, yes: string, look: 'danger' | 'pri', run: () => Promise<{ ok: boolean; reason?: string }>, then: () => void) => {
    const slot = errorSlot();
    const close = openSheet(root, title, h('p', { class: 'd-mut' }, text), slot.el,
      button(yes, { look, action: 'confirm', onClick: (x) => {
        setBusy(x, true);
        void run().then((r) => { if (r.ok) { close(); then(); } else { setBusy(x, false); slot.say(failText(r.reason ?? '')); } });
      } }), button('Cancel', { look: 'ghost', onClick: () => close() }));
  };
  const remove = (p: { playerId: string; name: string }) => ask(`Remove ${p.name}?`, `${p.name}’s scores leave the ${b.name} board. ${p.name} can join again with the link.`, `Remove ${p.name}`, 'danger',
    () => c.api.removeMember(token, b.code, p.playerId), reload);
  const letBack = (p: { playerId: string; name: string }) => {
    let code = '';
    ask(`Did ${p.name} lose their device?`, `You’ll get a one-time link that brings ${p.name} back, with all their leagues and streak.`, 'Make the link', 'pri',
      async () => { const r = await c.api.letBack(token, b.code, p.playerId); if (r.ok) code = r.code; return r; },
      () => {
        const link = shell(c, { name: 'let-back', back: { label: 'League settings', onClick: repaint } },
          row('', h('h1', { class: 'd-h1 d-sp' }, `Let ${p.name} back in`), closeButton(repaint, 'd-pc')),
          h('p', { class: 'd-mut' }, `Brings ${p.name} back with all their leagues. Send it to their new phone or computer.`),
          ...linkCard(c, { label: 'One-time link', hash: `#/back/${code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code}`, text: `Get back into One Track Mind as ${p.name}:`, note: 'Works once, for 24 hours' }));
        root.querySelector('main:not([data-under])')?.replaceWith(link);
        link.classList.add('d-panel');
        window.scrollTo?.(0, 0);
      });
  };
  const close = () => ask(`Close ${b.name}?`, `The board and its link stop working for ${b.members.length === 1 ? 'good' : `all ${players(b.members.length)}`}. Everyone keeps their own scores.`, 'Close league', 'danger',
    () => c.api.closeLeague(token, b.code), () => c.go(HOME_HASH));

  const others = byName(b.members.filter((m) => m.playerId !== b.me));
  const mine = b.members.find((m) => m.playerId === b.me);
  return shell(c, { name: 'settings', back: { label: b.name, href: back } }, panelTitle(c, 'League settings', back),
    h('div', { class: 'd-col d-field' }, h('label', { for: 'league-name' }, 'Name'), h('div', { class: 'd-pair d-saverow' }, f.input, save)), err.el,
    label('Players'),
    h('div', { class: 'd-list' },
      mine ? h('div', { class: 'd-line' }, h('span', { class: 'd-sp d-name' }, mine.name, h('span', { class: 'd-mut d-14' }, ' · you, starter'))) : null,
      ...others.map((p) => h('div', { class: 'd-line', 'data-member': p.name }, h('b', { class: 'd-sp d-name' }, p.name),
        h('button', { class: 'd-small', type: 'button', 'aria-label': `Let ${p.name} back in`, 'data-action': 'let-back', onclick: () => letBack(p) }, 'Let back in'),
        h('button', { class: 'd-small d-rm', type: 'button', 'aria-label': `Remove ${p.name}`, 'data-action': 'remove', onclick: () => remove(p) }, 'Remove')))),
    h('span', { class: 'd-push' }),
    button('Close this league', { look: 'danger-ghost', action: 'close-league', onClick: close }));
}

/** #/league/new */
export function mountNewLeague(root: HTMLElement, c: DailyCtx): DailyPage {
  let alive = true;
  const main = myName(c);
  const err = errorSlot();
  const league = field('League name', { id: 'league-name', max: CONFIG.daily.leagueNameMax });
  const name = nameField();
  const make = button('Make league link', { look: 'pri', size: 'lg', action: 'make-league', onClick: () => void send() });
  for (const i of [league.input, name.input]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (i === league.input && !main && !name.input.value) name.input.focus(); else void send(); } });
  async function send() {
    const l = league.input.value.trim();
    const n = main ? undefined : name.input.value.trim();
    if (!l) { err.say(failText('empty-league-name')); league.input.focus(); return; }
    if (n !== undefined && !nameKey(n)) { err.say(failText('empty')); name.input.focus(); return; }
    err.say('');
    setBusy(make, true);
    const p = await needToken(c);
    const r = p.ok ? await c.api.createLeague(p.token, l, n) : p;
    if (!alive) return;
    setBusy(make, false);
    if (!r.ok) { err.say(failText(r.reason === 'empty' ? 'empty-league-name' : r.reason)); return; }
    rememberName(c, n);
    c.go(leagueHash(r.code, 'invite'));
  }
  const back = () => (history.length > 1 ? history.back() : c.go(HOME_HASH));
  const form = shell(c, { name: 'new-league', back: HOME }, row('', h('h1', { class: 'd-h1 d-sp' }, 'Start a league'), closeButton(back, 'd-pc')),
    league.el, main ? null : name.el, err.el, h('span', { class: 'd-push' }), make);
  const behind = (side: Side) => shell(c, { name: 'league', back: HOME }, h('div', { class: 'd-cols' }, sideColumn(side, null), h('div', { class: 'd-emptyboard' },
    h('span', { class: 'd-disc' }, icon('trophy', 40)), h('h2', { class: 'd-h2' }, 'Your own Daily board'),
    h('p', { class: 'd-mut' }, 'Start a league and send the link to family or friends. Everyone’s Daily score shows up there.'))));
  show(root, ...overPage(behind({ leagues: [], today: null }), form));
  if (wide()) league.input.focus();
  void loadSide(c, myToken(c)).then((s) => { // only what is behind the box: the form keeps what is typed
    const under = root.querySelector('[data-under]');
    if (alive && under && s.leagues.length) under.replaceWith(overPage(behind(s), form)[0]);
  });
  return page(() => { alive = false; });
}
