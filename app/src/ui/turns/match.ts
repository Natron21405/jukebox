import { CONFIG, MODE_LABELS, ordinal, suggestName } from '../../logic';
import {
  formatMatchCode, hasSets, matchFacts, matchSettingsRows, matchUrl, nameList, seatUrl, phaseOf, sendText, standings, timeLeftText, waitingOn,
  type MatchView, type PlayedSong, type StartedSong,
} from '../../logic/match';
import { matchStore, type MatchApi } from '../../net/match/client';
import type { KV } from '../../net';
import { h, type Child } from '../dom';
import { icon, logoMark } from '../kit';
import { bigButton, brandMark, card, errorLine, footNote, heroMessage, phoneScreen, topRow, youChip } from '../phoneKit';
import { htmlTurnSound, ptsText, scoreText, type TurnSound } from './kit';
import { TURN_SCREENS } from './screens';
import { shareLink, type ShareFn } from './share';
import './turns.css';

/**
 * The page a match link opens (#/m/K7QF29XB): take a seat, play your turn set by set, Send it on, see the final and
 * ask for a rematch. Everything comes from one call to the server, which only ever shows this seat what it may see.
 */
export interface MatchPageDeps {
  api: MatchApi;
  kv: KV;
  code: string;
  pageUrl: () => string;
  /** Move to another page (a hash such as #/m/CODE or #/). */
  go: (hash: string) => void;
  sound?: TurnSound;
  now?: () => number;
  share?: ShareFn;
  /** From a rejoin link (#/m/CODE/seat/TOKEN): take this seat back in this browser. */
  seat?: string;
  /** Takes the seat out of the address bar once it is remembered (tests leave it out). */
  replaceUrl?: (url: string) => void;
}

export interface MatchPage { stop(): Promise<void> }

export const NAME_KEY = 'jukebox.turnName';
/** Games this phone has sent (or chose to play before sending), so the share-first screen shows once: one code per line. */
export const SENT_KEY = 'jukebox.turnSent';
const WAIT_REFRESH_MS = 30_000;
/** How long a new screen's bottom buttons ignore taps (a double tap's second tap comes well within this). */
const FRESH_MS = 600;

export async function mountMatch(root: HTMLElement, deps: MatchPageDeps): Promise<MatchPage> {
  const { api, kv, code } = deps;
  const store = matchStore(kv);
  const sound = deps.sound ?? htmlTurnSound();
  const now = deps.now ?? Date.now;
  const share = deps.share ?? shareLink;
  let stopped = false;
  let token: string | null = store.get(code)?.token ?? null;
  let view: MatchView | null = null;
  let songScreen: { stop(): void } | null = null;
  let poll: ReturnType<typeof setInterval> | undefined;
  /** Set results already shown this visit, so coming back to the page goes straight to the turn. */
  let playing = false;

  const link = () => matchUrl(deps.pageUrl(), code);
  const remember = (v: MatchView, t: string) => {
    token = t;
    store.put({ code, token: t, name: v.me?.name ?? '', game: v.game, kind: v.kind, savedAt: now() });
  };
  const clearPoll = () => { clearInterval(poll); poll = undefined; };

  const onVisible = () => { if (document.visibilityState === 'visible' && !playing) void load(); };
  document.addEventListener('visibilitychange', onVisible);

  // ------------------------------------------------------------------ loading
  let seatFromLink = deps.seat ?? null;
  const replaceUrl = deps.replaceUrl ?? ((url: string) => { try { history.replaceState(null, '', url); } catch { /* not in a browser */ } });

  async function load() {
    if (stopped) return;
    if (!view) show(loadingScreen());
    // A rejoin link: this browser takes the seat back, and the seat leaves the address bar (it is a key to the seat).
    if (seatFromLink) {
      const seat = seatFromLink;
      seatFromLink = null;
      const r = await api.join({ code, name: '', tokens: [seat] });
      if (stopped) return;
      replaceUrl(link());
      if (r.ok && r.kind === 'resumed') { remember(r.view, r.token); view = r.view; hub(); return; }
      if (!r.ok && r.reason === 'no-match') { gone(); return; }
    }
    if (token) {
      const r = await api.view(code, token);
      if (stopped) return;
      if (r.ok && r.view.me) { view = r.view; hub(); return; }
      if (!r.ok && r.reason === 'no-match') { gone(); return; }
      if (!r.ok) { failed(); return; }
    }
    // A phone that has played before may already hold a seat here (a rematch keeps the same seats).
    const tokens = store.tokens();
    if (tokens.length) {
      const r = await api.join({ code, name: '', tokens });
      if (stopped) return;
      if (r.ok) { remember(r.view, r.token); view = r.view; hub(); return; }
      if (r.reason === 'no-match') { gone(); return; }
    }
    const r = await api.view(code, null);
    if (stopped) return;
    if (!r.ok) { if (r.reason === 'no-match') gone(); else failed(); return; }
    view = r.view;
    claim(r.view);
  }

  function show(el: HTMLElement) {
    if (stopped) return;
    // A double tap on the previous screen's button must not press a button of this one.
    el.classList.add('tb-fresh');
    setTimeout(() => el.classList.remove('tb-fresh'), FRESH_MS);
    root.replaceChildren(el);
  }

  // ------------------------------------------------------------------ simple screens
  const loadingScreen = () => phoneScreen('loading', { head: [topRow(brandMark(), '')], body: [heroMessage(logoMark(64), 'Opening the game…', '')] });

  function gone() {
    store.remove(code);
    show(phoneScreen('gone', {
      head: [topRow(brandMark(), '')],
      body: [heroMessage(icon('ended', 56, 'ic-muted'), 'This game is gone', [
        `No game uses ${formatMatchCode(code)}. Games are cleared ${CONFIG.turns.keepDays} days after the last turn. Ask for a new link, or start your own.`,
      ])],
      foot: [homeButton('primary')],
      attrs: { 'data-turns': 'gone' },
    }));
  }

  function failed() {
    show(phoneScreen('failed', {
      head: [topRow(brandMark(), '')],
      body: [heroMessage(icon('alert', 56, 'ic-miss'), 'Could not reach the game', 'Check your connection and try again.')],
      foot: [bigButton('Try again', { 'data-action': 'retry' }, 'primary', () => void load())],
      attrs: { 'data-turns': 'failed' },
    }));
  }

  const homeButton = (kind: 'primary' | 'secondary' | 'quiet' = 'secondary') => kind === 'quiet'
    ? h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'home', onclick: () => deps.go('#/') }, 'Your games')
    : bigButton('Your games', { 'data-action': 'home' }, kind, () => deps.go('#/'));

  // ------------------------------------------------------------------ taking a seat
  function claim(v: MatchView) {
    const first = v.players[0];
    const over = v.status === 'over';
    const name = h('input', {
      class: 'ph-input', id: 'turn-name', type: 'text', maxlength: CONFIG.maxNameLength, autocomplete: 'nickname',
      autocapitalize: 'words', enterkeyhint: 'go', placeholder: 'Nickname, e.g. Sam', 'aria-label': 'Your name', value: kv.getItem(NAME_KEY) ?? '',
    });
    const msg = errorLine('', { 'data-message': 'join' });
    msg.hidden = true;
    const say = (t: string) => { msg.querySelector('.ph-error-text')!.textContent = t; msg.hidden = !t; };
    const btn = bigButton(v.kind === 'duel' ? 'Take the challenge' : 'Join the game', { 'data-action': 'join-match', type: 'submit' });
    const paint = () => { btn.disabled = !name.value.trim(); };
    name.addEventListener('input', () => { say(''); root.querySelector('[data-action=reclaim]')?.remove(); paint(); });
    paint();
    const join = async (reclaim = false) => {
      if (!name.value.trim()) return;
      btn.disabled = true; btn.textContent = 'Joining…';
      const r = await api.join({ code, name: name.value, tokens: store.tokens(), ...(reclaim ? { reclaim: true } : {}) });
      if (stopped) return;
      if (r.ok) {
        try { kv.setItem(NAME_KEY, name.value.trim()); } catch { /* not remembered */ }
        remember(r.view, r.token); view = r.view; hub(); return;
      }
      btn.textContent = v.kind === 'duel' ? 'Take the challenge' : 'Join the game';
      paint();
      if (r.reason === 'taken') {
        say(`${name.value.trim()} is taken here. Try ${suggestName(name.value.trim())}, or if that's you on another phone, take your seat back.`);
        msg.after(meButton(name.value.trim(), () => void join(true)));
      }
      else if (r.reason === 'too-long') say(`Names can be up to ${CONFIG.maxNameLength} letters.`);
      else if (r.reason === 'full' || r.reason === 'closed' || r.reason === 'over') void load();
      else say('That did not go through. Check your connection and try again.');
    };
    const form = h('form', { class: 'tb-claim', novalidate: true },
      h('label', { class: 'ph-field-label', for: 'turn-name' }, 'Your name'), name, msg);
    form.addEventListener('submit', (e) => { e.preventDefault(); void join(); });
    btn.addEventListener('click', (e) => { e.preventDefault(); void join(); });

    const closed = over && v.end === 'gave-up' && v.players.length < 2;
    const joinShut = !over && !v.canJoin && v.closesAt !== null; // an open Group past its joining time
    const title = closed ? `${first?.name ?? 'Someone'} closed this duel` : over ? 'This game is over' : joinShut ? 'Joining has closed' : !v.canJoin
      ? (v.kind === 'duel' ? 'This duel is full' : 'This game is full')
      : v.kind === 'duel' ? `${first?.name ?? 'Someone'} challenged you` : `${first?.name ?? 'Someone'} started a ${v.series ? 'rematch' : 'game'}`;
    const text = closed ? 'It ended before anyone took the challenge. Start a duel of your own instead.' : over ? 'Here is how it ended.'
      : joinShut ? `This game was open to join for ${CONFIG.turns.turnHours} hours. You can follow the scores here, or start your own game.` : !v.canJoin
      ? (v.kind === 'duel' ? 'Two people are already playing it. You can follow the scores here, or start a duel of your own.' : `This game is full (${CONFIG.maxPlayers} players). You can follow the scores here, or start your own game.`)
      : v.kind === 'duel' ? `${matchFacts(v)}. Play your turn now, then send it back. No time limit, so play whenever you like.`
      : !hasSets(v) ? `${matchFacts(v)}. Play the same songs as everyone else${timeLeftText(v) ? `, any time in the next ${timeLeftText(v)!.replace(' left', '')}` : ''}.`
      : v.openSet > 1 ? `${matchFacts(v)}. The others are on set ${v.openSet}: you start from set 1 and catch up. You have ${CONFIG.turns.turnHours} hours from now.`
      : `${matchFacts(v)}. Play your turn now, then send it back. You have ${CONFIG.turns.turnHours} hours for each set.`;
    show(phoneScreen('claim', {
      head: [topRow(brandMark(), v.kind === 'duel' ? 'DUEL' : 'GROUP')],
      body: [
        heroMessage(icon(v.kind === 'duel' ? 'bolt' : 'note', 48, 'ic-accent'), title, text),
        v.players.length && !closed ? scoreCard(v, over ? 'Final scores' : v.canJoin ? 'Players' : 'Scores') : null,
        !over && v.canJoin ? settingsCard(v) : null,
        !over && v.canJoin ? form : null,
        !over && !v.canJoin ? lostSeat(v) : null,
      ],
      foot: !over && v.canJoin ? [btn] : [startOwn()],
      attrs: { 'data-turns': 'claim' },
    }));
    if (!over && v.canJoin && !name.value) name.focus();
  }

  /** The starter's choices (game, length, timer, decades, genres, song mix), shown once on the join screen. */
  const settingsCard = (v: MatchView) => card('Game settings', null, h('dl', { class: 'tb-settings', 'data-settings': '' },
    ...matchSettingsRows(v).flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val)])));

  /** On a game nobody new can join: a player who opened the link on another phone or browser taps their name. */
  function lostSeat(v: MatchView) {
    const seats = v.players.filter((p) => p.outAt === null);
    if (!seats.length) return null;
    return h('div', { class: 'tb-lost', 'data-lost-seat': '' },
      h('p', { class: 'tb-lost-text' }, 'Playing in this game on another phone or browser? Tap your name to carry on here.'),
      h('div', { class: 'tb-me-row' }, ...seats.map((p) => meButton(p.name, async () => {
        const r = await api.join({ code, name: p.name, tokens: store.tokens(), reclaim: true });
        if (stopped) return;
        if (r.ok) { remember(r.view, r.token); view = r.view; hub(); } else void load();
      }))));
  }

  const meButton = (who: string, onTap: () => void) => h('button', {
    type: 'button', class: 'pbtn secondary tb-me', 'data-action': 'reclaim', 'data-name': who, onclick: onTap,
  }, `I'm ${who}`);

  /** The quiet extras (Your games, Rejoin link, Give up) at the end of the page, not pinned: on a small phone the
   *  pinned bar keeps only the main buttons, so the scores stay in sight. */
  const extras = (...kids: Child[]) => h('div', { class: 'tb-extras' }, ...kids);

  const startOwn = () => bigButton('Start your own', { 'data-action': 'start-own' }, 'primary', () => deps.go('#/turns'));

  // ------------------------------------------------------------------ the hub
  function hub() {
    clearPoll();
    playing = false;
    notice = null;
    const v = view!;
    const phase = phaseOf(v);
    if (phase === 'play') return show(shareFirst(v) ? sendFirstScreen(v) : turnScreen(v));
    if (phase === 'wait') {
      poll = setInterval(() => { if (!playing) void refreshQuiet(); }, WAIT_REFRESH_MS);
      return show(waitScreen(v));
    }
    if (phase === 'out') return show(outScreen(v));
    return show(finalScreen(v));
  }

  async function refreshQuiet() {
    if (!token) return;
    const r = await api.view(code, token);
    if (stopped || playing || !r.ok || !r.view.me) return;
    const changed = JSON.stringify([r.view.players, r.view.status, r.view.openSet, r.view.rematch]) !== JSON.stringify([view?.players, view?.status, view?.openSet, view?.rematch]);
    view = r.view;
    if (changed) hub();
  }

  const meOf = (v: MatchView) => v.players.find((p) => p.me)!;
  const chip = (v: MatchView) => youChip(meOf(v).name, ptsText(meOf(v).score));
  const setNoOf = (v: MatchView, index: number) => Math.floor(index / v.settings.perSet) + 1;

  const sentCodes = () => (kv.getItem(SENT_KEY) ?? '').split('\n').filter(Boolean);
  function markSent() {
    if (sentCodes().includes(code)) return;
    try { kv.setItem(SENT_KEY, [...sentCodes(), code].slice(-50).join('\n')); } catch { /* shown again next time */ }
  }

  /**
   * The starter of a game nobody has played yet sends the link before playing, so friends can start right away
   * (everyone plays the same songs in any order). Shown once per game on this phone; "Play first" skips it.
   */
  function shareFirst(v: MatchView): boolean {
    const me = v.me!;
    if (!v.players[0]?.me || me.next > 0 || me.current || hasSets(v)) return false;
    if (v.players.some((p) => !p.me && p.done > 0)) return false;
    if (v.kind === 'duel' && v.players.length >= 2 && !v.series) return false; // the friend is already in
    return !sentCodes().includes(code);
  }

  function sendFirstScreen(v: MatchView) {
    const others = v.players.filter((p) => !p.me).map((p) => p.name);
    const duel = v.kind === 'duel';
    const title = others.length ? 'Send the rematch' : duel ? 'Send it to a friend' : 'Send it to your friends';
    const text = others.length
      ? `Send the link so ${nameList(others)} ${others.length === 1 ? 'knows' : 'know'} it's ready, then play your turn.`
      : duel
        ? 'Send the link first, so your friend can play right away. Then play your turn.'
        : `Send the link to your group chat first, so everyone can start right away. Then play your turn.`;
    const send = sendButton(v, 'primary', 'Send the link', () => { markSent(); hub(); });
    const playFirst = h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'play-first', onclick: () => { markSent(); hub(); } }, 'Play first, send later');
    return phoneScreen('turn', {
      head: [topRow(chip(v), 'STEP 1 OF 2')],
      body: [
        heroMessage(icon('link', 48, 'ic-accent'), title, text),
        codeLine(),
        extras(playFirst),
      ],
      foot: [send],
      attrs: { 'data-turns': 'send-first' },
    });
  }

  function turnScreen(v: MatchView) {
    const me = v.me!;
    const set = setNoOf(v, me.next);
    const mid = me.next % v.settings.perSet !== 0;
    const left = timeLeftText(v);
    const multi = hasSets(v);
    const label = mid ? `Carry on · song ${(me.next % v.settings.perSet) + 1} of ${v.settings.perSet}` : multi ? `Play set ${set}` : 'Play';
    const btn = bigButton(label, { 'data-action': 'play-set' }, 'primary', () => {
      sound.unlock().catch(() => undefined); // inside the tap, so the songs may play
      void playNext();
    });
    btn.prepend(icon('play', 26));
    const lastSet = set - 1;
    return phoneScreen('turn', {
      head: [topRow(chip(v), multi ? `SET ${set} OF ${v.settings.sets}` : `${v.total} SONGS`)],
      body: [
        heroMessage(icon('note', 48, 'ic-accent'), mid ? 'Carry on' : 'Your turn', [
          multi
            ? `${MODE_LABELS[v.game]} · set ${set} of ${v.settings.sets} · ${v.settings.perSet} songs`
            : `${MODE_LABELS[v.game]} · ${v.total} songs`,
          left ? h('span', { class: 'tb-left' }, ` · ${left}`) : null,
        ]),
        me.current ? h('p', { class: 'tb-running', 'data-running': '' }, icon('clock', 20),
          `Song ${(me.current.index % v.settings.perSet) + 1} was already started, and its clock kept running. Carry on now to answer it.`) : null,
        v.series ? seriesCard(v) : null,
        lastSet >= 1 ? setTable(v, lastSet) : scoreCard(v, 'Players'),
        footNote('Turn your sound up or put in headphones.'),
        extras(rejoinButton(), giveUpButton(v)),
      ],
      foot: [btn],
      attrs: { 'data-turns': 'turn', 'data-set': String(set) },
    });
  }

  function waitScreen(v: MatchView) {
    if (!hasSets(v)) return waitOne(v);
    const others = waitingOn(v).filter((p) => !p.me);
    const alone = v.players.length < 2;
    const title = alone ? (v.kind === 'duel' ? 'Send it to a friend' : 'Send it to your friends') : others.length ? `Waiting on ${nameList(others.map((p) => p.name))}` : 'Waiting';
    const left = timeLeftText(v);
    const text = alone
      ? `Your set is in. Send the link: ${v.kind === 'duel' ? 'whoever opens it first' : 'everyone who opens it'} plays the same songs.`
      : v.kind === 'duel'
        ? `${others[0]?.name ?? 'They'} plays next, whenever they like. Not sure they got the link? Send it again, it's the same game.`
        : `The next set opens once everyone has played, or when the time runs out${left ? ` (${left})` : ''}. Not sure they got the link? Send it again.`;
    const last = Math.floor(v.me!.next / v.settings.perSet);
    return phoneScreen('wait', {
      head: [topRow(chip(v), `SET ${Math.max(1, last)} OF ${v.settings.sets}`)],
      body: [
        heroMessage(icon('waiting', 48, 'ic-accent'), title, text),
        v.series ? seriesCard(v) : null,
        last >= 1 ? setTable(v, last) : scoreCard(v, 'Players'),
        codeLine(),
        extras(homeButton('quiet'), rejoinButton(), giveUpButton(v)),
      ],
      foot: [sendButton(v, 'primary')],
      attrs: { 'data-turns': 'wait' },
    });
  }

  /** A one-set game, my songs played: who we wait on (Duel), or the scores so far while an open Group takes friends. */
  function waitOne(v: MatchView) {
    const others = waitingOn(v).filter((p) => !p.me);
    const alone = v.players.length < 2;
    const left = timeLeftText(v);
    const open = v.closesAt !== null;
    const title = alone ? (v.kind === 'duel' ? 'Send it to a friend' : 'Send it to your friends')
      : others.length ? `Waiting on ${nameList(others.map((p) => p.name))}` : open ? 'Scores so far' : 'Waiting';
    const starter = v.players[0];
    const text = v.kind === 'duel'
      ? (alone ? 'You’ve played. Send the link: whoever opens it first plays the same songs.'
        : `${others[0]?.name ?? 'They'} plays next, whenever they like. Not sure they got the link? Send it again, it's the same game.`)
      : `Anyone with the link can join and play the same songs${left ? ` for ${left.replace(' left', '')} more` : ''}. ${
        v.canEnd ? 'Everyone who joined has played: end it now, or wait for more friends.'
        : others.length ? 'Not sure they got the link? Send it again.'
        : `It ends then${starter && !starter.me ? `, or when ${starter.name} ends it` : ''}.`}`;
    const end = v.canEnd ? endButton() : null;
    return phoneScreen('wait', {
      head: [topRow(chip(v), open ? 'SO FAR' : 'WAITING')],
      body: [
        heroMessage(icon('waiting', 48, 'ic-accent'), title, text),
        v.series ? seriesCard(v) : null,
        setTable(v, 1),
        codeLine(),
        extras(homeButton('quiet'), rejoinButton(), v.canEnd ? null : giveUpButton(v)),
      ],
      foot: end ? [end, sendButton(v, 'secondary')] : [sendButton(v, 'primary')],
      attrs: { 'data-turns': 'wait' },
    });
  }

  /** An open Group's starter, once everyone who joined has played: end it now (results and rematch for everyone). */
  function endButton() {
    const b = bigButton('End the game now', { 'data-action': 'end-match' }, 'primary', () => {
      if (!token) return;
      b.disabled = true; b.textContent = 'Ending it…';
      void api.end(code, token).then((r) => {
        if (stopped) return;
        if (r.ok) { view = r.view; hub(); return; }
        void load();
      });
    });
    return b;
  }

  function outScreen(v: MatchView) {
    const out = v.me!.outAt!;
    const gaveUp = meOf(v).gaveUp === true;
    return phoneScreen('out', {
      head: [topRow(chip(v), 'OUT')],
      body: [
        heroMessage(icon(gaveUp ? 'ended' : 'clock', 48, 'ic-muted'), gaveUp ? 'You gave up' : 'You’re out of this one',
          gaveUp ? 'The others play on without you. This page keeps the scores.' : !hasSets(v) ? 'Time ran out before you finished, so the game went on without you.' : (v.me!.next > (out - 1) * v.settings.perSet
            ? `Set ${out} ran out of time before you finished it, so the game went on without you.`
            : `You didn’t play set ${out} in time, so the game went on without you.`)),
        scoreCard(v, 'Scores'),
      ],
      foot: [startOwn(), homeButton()],
      attrs: { 'data-turns': 'out' },
    });
  }

  function finalScreen(v: MatchView) {
    const me = meOf(v);
    const won = v.winners.includes(me.id);
    const top = v.players.filter((p) => v.winners.includes(p.id));
    const quitters = v.players.filter((p) => p.gaveUp);
    const alone = v.players.length < 2;
    const title = v.end === 'nobody' ? 'Nobody joined in time'
      : v.end === 'gave-up' && (me.gaveUp || alone) ? 'You gave up'
      : won ? (v.winners.length > 1 ? 'You tied for first' : 'You win!')
      : top.length > 1 ? `${nameList(top.map((p) => p.name))} tie` : top.length ? `${top[0].name} wins` : 'Game over';
    const why = v.end === 'nobody' ? `Nobody else joined within ${CONFIG.turns.turnHours} hours.`
      : v.end === 'gave-up' ? (alone ? 'Nobody else had joined, so the game ended there.'
        : me.gaveUp ? (top.length ? `${nameList(top.map((p) => p.name))} ${top.length > 1 ? 'share' : 'gets'} the win.` : 'The game ended there.')
        : `${nameList(quitters.map((p) => p.name))} gave up, so the ${v.kind === 'duel' ? 'duel' : 'game'} ended there${won ? ' and you win it' : ''}.`)
      : v.end === 'ended' ? `${v.players[0]?.me ? 'You' : v.players[0]?.name ?? 'The starter'} ended it once everyone had played.`
      : v.end === 'expired' && !hasSets(v) ? (v.kind === 'duel' ? 'The time ran out, so the duel ended there.' : 'The time ran out, so the game ended there.')
      : v.end === 'expired' ? (v.kind === 'duel'
        ? `A set ran out of time, so the duel ended there${won ? ' and you win it' : ''}.`
        : 'Not enough players finished the last set in time, so the game ended there.')
      : `${matchFacts(v)}.`;
    const extra = TURN_SCREENS[v.game]?.finalExtra?.(v) ?? null;
    // Rematch: the same game and settings, or the setup page filled in with them to change (the running total carries on).
    const rematch = bigButton(v.rematch ? 'Go to the rematch' : 'Rematch', { 'data-action': 'rematch' }, 'primary', () => void doRematch(rematch));
    const changed = v.rematch ? null : bigButton('Rematch with new settings', { 'data-action': 'rematch-new' }, 'secondary', () => deps.go(`#/turns/again/${code}`));
    const solo = v.end === 'nobody' || alone;
    return phoneScreen('final', {
      head: [topRow(chip(v), 'FINAL')],
      body: [
        heroMessage(finalArt(v, me, won), title, why),
        scoreCard(v, v.series ? 'This game' : 'Final scores'),
        v.series ? seriesCard(v) : null,
        extra,
        songsList(v),
        solo ? null : extras(sendButton(v, 'quiet', 'Send the results'), homeButton('quiet')),
      ],
      foot: solo ? [startOwn(), homeButton()] : changed ? [rematch, changed] : [rematch, sendButton(v, 'secondary')],
      attrs: { 'data-turns': 'final', 'data-end': v.end ?? '' },
    });
  }

  /** The top of the final: my place ("1st", "2nd") in big type; a cross if I gave up or was out, a clock if nobody joined. */
  function finalArt(v: MatchView, me: MatchView['players'][number], won: boolean): HTMLElement | SVGElement {
    if (v.end === 'nobody') return icon('clock', 48, 'ic-muted');
    if (me.gaveUp || me.outAt !== null || v.players.length < 2) return icon('x', 48, 'ic-muted');
    const ahead = v.players.filter((p) => p.id !== me.id && p.outAt === null && !p.gaveUp && (v.winners.includes(p.id) || p.score > me.score)).length;
    const place = won ? 1 : Math.max(2, ahead + 1);
    return h('div', { class: `tb-place${won ? ' won' : ''}`, 'data-place': String(place) }, ordinal(place));
  }

  async function doRematch(btn: HTMLButtonElement) {
    if (!token || !view) return;
    btn.disabled = true; btn.textContent = 'Setting it up…';
    const r = await api.rematch(code, token);
    if (stopped) return;
    if (!r.ok) { btn.disabled = false; btn.textContent = r.reason === 'few-songs' ? 'Not enough new songs left' : 'Rematch · try again'; return; }
    store.put({ code: r.code, token, name: view.me?.name ?? '', game: view.game, kind: view.kind, savedAt: now() });
    deps.go(`#/m/${r.code}`);
  }

  // ------------------------------------------------------------------ playing
  async function playNext() {
    if (!token || !view || stopped) return;
    playing = true;
    clearPoll();
    const r = await api.start(code, token);
    if (stopped) return;
    if (!r.ok) { playing = false; await load(); return; }
    mountSong(r.song);
  }

  function mountSong(s: StartedSong) {
    if (!token || !view || stopped) return;
    const screens = TURN_SCREENS[view.game];
    if (!screens) { playing = false; failed(); return; }
    const per = view.settings.perSet;
    const multi = hasSets(view);
    const endsSet = multi && ((s.index + 1) % per === 0 || s.index + 1 >= view.total);
    const last = s.index + 1 >= view.total;
    songScreen?.stop();
    const before = view;
    const next = (after: MatchView) => {
      songScreen?.stop(); songScreen = null;
      view = after;
      if (endsSet) setDone(after, setNoOf(after, s.index));
      else if (after.me?.canPlay) void playNext();
      else hub();
    };
    let skipping = false;
    songScreen = screens.song({
      root, view: before, song: s, sound, now,
      answer: async (input, elapsedMs) => {
        const r = await api.answer(code, token!, s.index, input, elapsedMs);
        // Refused, not a lost connection: the game has moved on under this song (the other player gave up, or the
        // song was closed elsewhere). Leave the song and show where the game stands, e.g. the final.
        if (!r.ok && r.reason !== 'network' && !stopped) {
          songScreen?.stop(); songScreen = null; playing = false; sound.stop();
          void load();
        }
        return r;
      },
      nextLabel: endsSet ? 'See set results' : last ? 'See the scores' : 'Next song',
      next,
      // The clip will not play: a spare song in its place, or (it played for someone else) a miss, and on.
      skip: async () => {
        if (skipping) return;
        skipping = true;
        const r = await api.skip(code, token!, s.index);
        if (stopped) return;
        skipping = false;
        if (!r.ok) { songScreen?.stop(); songScreen = null; playing = false; await load(); return; }
        if (r.kind === 'swapped') { sound.stop(); mountSong(r.song); putNotice('A new song: the last one wouldn’t play, so it was swapped out.'); return; }
        notice = 'Skipped: that song played for someone else, so it counts as a miss.';
        next(r.view);
      },
    });
    putNotice();
  }

  /** A one-line note at the top of the screen that comes next (what happened to a skipped song). */
  let notice: string | null = null;
  function putNotice(text: string | null = notice) {
    notice = null;
    if (!text) return;
    root.querySelector('.ph-center')?.prepend(h('p', { class: 'tb-notice', 'data-notice': '' }, icon('alert', 20), text));
  }

  function setDone(v: MatchView, set: number) {
    playing = false;
    sound.stop();
    const phase = phaseOf(v);
    const go = phase === 'play'
      ? bigButton(`Play set ${set + 1}`, { 'data-action': 'play-set' }, 'primary', () => { sound.unlock().catch(() => undefined); void playNext(); })
      : null;
    if (go) go.prepend(icon('play', 26));
    const after = phase === 'over' ? bigButton('See the final', { 'data-action': 'see-final' }, 'primary', () => hub()) : null;
    const others = waitingOn(v).filter((p) => !p.me);
    const sub = phase === 'play'
      ? `Set ${set + 1} is new to everyone. Play it now, then send it on.`
      : phase === 'over' ? 'That was the last set.'
      : others.length ? `Now send it on. ${nameList(others.map((p) => p.name))} play${others.length === 1 ? 's' : ''} next.` : 'Now send it on.';
    // Waiting on the others: keep checking, like the wait screen, so the final (or the next set) shows by itself.
    if (phase === 'wait') poll = setInterval(() => { if (!playing) void refreshQuiet(); }, WAIT_REFRESH_MS);
    show(phoneScreen('set-done', {
      head: [topRow(chip(v), `SET ${set} OF ${v.settings.sets}`)],
      body: [heroMessage(null, `Set ${set} done`, sub), setTable(v, set)],
      foot: go ? [go, sendButton(v, 'secondary', 'Send it on first')] : after ? [after] : [sendButton(v, 'primary'), homeButton()],
      attrs: { 'data-turns': 'set-done', 'data-set': String(set) },
    }));
    putNotice();
  }

  // ------------------------------------------------------------------ pieces
  function sendButton(v: MatchView, kind: 'primary' | 'secondary' | 'quiet', label = 'Send', after?: () => void) {
    const b = kind === 'quiet' ? h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'send' }, label) : bigButton(label, { 'data-action': 'send' }, kind);
    if (kind !== 'quiet') b.prepend(icon('link', 24));
    b.addEventListener('click', () => {
      void share({ text: sendText(view ?? v), url: link() }).then((how) => {
        if (stopped) return;
        if (after && (how === 'shared' || how === 'copied')) { after(); if (how === 'copied') putNotice('Link copied · paste it in your chat, then play.'); return; }
        if (how === 'copied') { b.textContent = 'Link copied · paste it in your chat'; }
        else if (how === 'failed') {
          b.textContent = 'Copy the link below';
          root.querySelector('[data-code-line]')?.classList.add('show');
          const skip = root.querySelector('[data-action=play-first]');
          if (skip) skip.textContent = 'I’ve sent it · play now';
        }
      });
    });
    return b;
  }

  /**
   * "Playing on another phone?": the player's own rejoin link (their seat lives only in this browser otherwise). Shared
   * or copied like Send; the words say to keep it private, because whoever opens it plays as them.
   */
  function rejoinButton() {
    const b = h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'rejoin-link' }, 'Rejoin link for another phone');
    b.addEventListener('click', () => {
      if (!token) return;
      const url = seatUrl(deps.pageUrl(), code, token);
      void share({ text: 'My seat in our One Track Mind game. Keep this link to yourself: whoever opens it plays as me.', url }).then((how) => {
        if (stopped) return;
        if (how === 'copied' || how === 'shared') b.textContent = 'Rejoin link ready · open it on your other phone';
        else if (how === 'failed') { b.replaceWith(h('div', { class: 'tb-code show', 'data-rejoin-line': '' }, h('span', {}, 'Your rejoin link (keep it to yourself)'),
          h('input', { class: 'ph-input tb-link', readonly: true, value: url, 'aria-label': 'Your rejoin link', onfocus: (e: Event) => (e.target as HTMLInputElement).select() }))); }
      });
    });
    return b;
  }

  /**
   * "Give up": a quiet button that first asks (in the page, no pop-up) and says what happens: in a Duel the other
   * player wins; in a Group the others play on.
   */
  function giveUpButton(v: MatchView) {
    const b = h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'give-up' }, 'Give up this game');
    b.addEventListener('click', () => {
      const opp = v.players.find((p) => !p.me && p.outAt === null);
      const others = v.players.filter((p) => !p.me && p.outAt === null).length;
      const what = v.kind === 'duel'
        ? (opp ? `${opp.name} wins the duel.` : 'The duel ends here.')
        : others >= 2 ? 'You’re out, and the others play on.' : others === 1 ? `The game ends and ${v.players.find((p) => !p.me && p.outAt === null)!.name} wins.` : 'The game ends here.';
      const yes = bigButton('Yes, give up', { 'data-action': 'confirm-give-up' }, 'secondary', () => {
        if (!token) return;
        yes.disabled = true; no.disabled = true;
        void api.giveUp(code, token).then((r) => {
          if (stopped) return;
          if (r.ok) { view = r.view; hub(); return; }
          yes.disabled = false; no.disabled = false;
          box.querySelector('[data-message=give-up]')?.remove();
          box.append(errorLine(r.reason === 'network' ? 'That did not go through. Check your connection and try again.' : 'This game has already moved on.', { 'data-message': 'give-up' }));
          if (r.reason !== 'network') void load();
        });
      });
      const no = bigButton('Keep playing', { 'data-action': 'cancel-give-up' }, 'secondary', () => box.replaceWith(b));
      const box = h('div', { class: 'tb-giveup', 'data-give-up': '' }, h('p', {}, `Give up? ${what}`), yes, no);
      b.replaceWith(box);
    });
    return b;
  }

  function codeLine() {
    const input = h('input', { class: 'ph-input tb-link', readonly: true, value: link(), 'aria-label': 'Game link', onfocus: (e: Event) => (e.target as HTMLInputElement).select() });
    return h('div', { class: 'tb-code', 'data-code-line': '' }, h('span', {}, `Game ${formatMatchCode(code)}`), input);
  }

  /** Everyone's total, best first; the removed at the bottom. */
  function scoreCard(v: MatchView, label: string) {
    const rows = standings(v).map((p) => h('div', { class: `tb-row${p.me ? ' me' : ''}${p.outAt !== null ? ' out' : ''}`, 'data-player': p.name },
      h('span', { class: 'tb-name' }, p.name, v.winners.includes(p.id) ? h('span', { class: 'tb-crown' }, ' · winner') : null),
      h('span', { class: 'tb-sub' }, p.gaveUp ? 'Gave up' : p.outAt !== null ? (hasSets(v) ? `Out · missed set ${p.outAt}` : 'Out of time') : progress(v, p.done)),
      h('span', { class: 'tb-pts' }, scoreText(p.score))));
    return card(label, null, ...rows);
  }

  const progress = (v: MatchView, done: number) => !hasSets(v)
    ? (done >= v.total ? 'played' : done === 0 ? 'not played yet' : `${done} of ${v.total} songs`)
    : done >= v.total ? 'all sets played' : done === 0 ? 'not played yet' : `${Math.floor(done / v.settings.perSet)} of ${v.settings.sets} sets`;

  /** One set, everyone's points in it (only from songs this seat has played) and the running totals. */
  function setTable(v: MatchView, set: number) {
    const songs = v.songs.filter((s) => s.set === set);
    // Totals up to the end of this set only: a set someone has played ahead of me doesn't count here yet.
    const upTo = v.songs.filter((s) => s.set <= set);
    const rows = standings(v).map((p) => ({
      p,
      done: songs.length > 0 && songs.every((s) => s.results[p.id]),
      pts: songs.reduce((a, s) => a + (s.results[p.id]?.points ?? 0), 0),
      total: upTo.reduce((a, s) => a + (s.results[p.id]?.points ?? 0), 0),
    }))
      // Players still in first, then who has played this set, then the total.
      .sort((a, b) => (a.p.outAt === null ? 0 : 1) - (b.p.outAt === null ? 0 : 1) || Number(b.done) - Number(a.done) || b.total - a.total)
      .map(({ p, done, pts, total }) => h('div', { class: `tb-row${p.me ? ' me' : ''}${p.outAt !== null ? ' out' : ''}`, 'data-player': p.name },
        h('span', { class: 'tb-name' }, p.name),
        h('span', { class: 'tb-sub' }, p.gaveUp ? 'Gave up' : p.outAt !== null ? 'Out' : !hasSets(v) ? (done ? 'played' : progress(v, p.done)) : done ? `+${scoreText(pts)} this set` : 'not played it yet'),
        h('span', { class: 'tb-pts' }, scoreText(total))));
    if (!hasSets(v)) return card('Scores', null, ...rows);
    return card(`Set ${set}`, set > 1 ? `total after set ${set}` : 'total', ...rows);
  }

  /**
   * The running total across rematches: games won and total points (Timeline counts cards, so a series of only Timeline
   * shows wins alone). Once this game is over it is counted in; before that, the games played so far.
   */
  function seriesCard(v: MatchView) {
    const s = v.series!;
    const over = v.status === 'over';
    const wins = (n: number) => `${n} win${n === 1 ? '' : 's'}`;
    const rows = [...s.rows].sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || b.wins - a.wins);
    const anyWins = rows.some((r) => r.wins > 0); // ties all round: no "0 wins" on every row
    return card('Running total', `${over ? '' : 'after '}${s.played} game${s.played === 1 ? '' : 's'}`,
      ...rows.map((r) => h('div', { class: `tb-row${r.playerId === v.me?.id ? ' me' : ''}`, 'data-series-player': r.name },
        h('span', { class: 'tb-name' }, r.name),
        h('span', { class: 'tb-sub' }, r.points === null || !anyWins ? '' : wins(r.wins)),
        h('span', { class: 'tb-pts' }, r.points === null ? wins(r.wins) : scoreText(r.points)))));
  }

  /** The songs of the match, set by set, with each player's points (only songs this seat played). */
  function songsList(v: MatchView): HTMLElement | null {
    if (!v.songs.length) return null;
    const short = TURN_SCREENS[v.game]?.short;
    const sets: Child[] = [];
    if (!hasSets(v)) sets.push(...v.songs.map((s) => songRow(v, s, short)));
    else for (let set = 1; set <= v.settings.sets; set++) {
      const songs = v.songs.filter((s) => s.set === set);
      if (!songs.length) continue;
      sets.push(h('div', { class: 'tb-set-label' }, `Set ${set}`), ...songs.map((s) => songRow(v, s, short)));
    }
    return h('details', { class: 'ph-card tb-songs' }, h('summary', { class: 'ph-card-label' }, 'The songs'), ...sets);
  }

  function songRow(v: MatchView, s: PlayedSong, short?: (r: unknown, points: number) => string) {
    const who = v.players.filter((p) => s.results[p.id]).map((p) => `${p.name} ${short ? short(s.results[p.id].r, s.results[p.id].points) : `+${s.results[p.id].points}`}`);
    return h('div', { class: 'tb-song' },
      h('span', { class: 'tb-song-year' }, String(s.song.year)),
      h('span', { class: 'tb-song-text' }, h('b', {}, s.song.title), ` · ${s.song.artists.join(', ')}`, h('span', { class: 'tb-song-who' }, who.join(' · '))));
  }

  await load();
  return {
    async stop() {
      stopped = true;
      clearPoll();
      songScreen?.stop();
      sound.stop();
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}

