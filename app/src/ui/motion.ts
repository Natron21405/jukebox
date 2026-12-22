import { countAt, movesFrom, scoreOf, tick, visit, type Clock } from './motionLogic';
import './motion.css';

/**
 * All the game's animations in one place. Screens know nothing about motion: they draw themselves whole (dom.ts show()),
 * and this file watches what appears and animates it by the hooks already there (data-page, data-stage, data-player...).
 *
 *  - A screen is animated when it really changes, never when the same screen is drawn again. If it is drawn again while
 *    its entrance is still running (the home page fills in as the server answers), the motion carries on from where it was.
 *  - Nothing waits for motion: every button works at once, and a song's first moments are never animated.
 *  - Nothing here changes a page's text, so screen readers and tests see the real values throughout.
 *  - With Reduce Motion on, none of it runs (motion.css covers the CSS half).
 *
 * Level (Nathan, 2026-12-21): quick and quiet everywhere, playful only for finishing the Daily and winning a game.
 * CSS does the rest (motion.css): buttons, the moving sound bars, the home logo's sway.
 */

const EASE = 'cubic-bezier(.2,.8,.3,1)';
const SPRING = 'cubic-bezier(.3,1.6,.5,1)';
const SCREEN_MS = 200;
/** On a new leaderboard, the old order shows this long before the rows move. */
const BOARD_WAIT_MS = 600;

interface Screen {
  key: string; page: string; stage: string;
  t0: number;
  dir: 1 | -1;
  from: { page: string; stage: string } | null;
}

const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const all = (root: ParentNode, sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const seen = (el: Element) => el.getClientRects().length > 0; // parts for the other screen size are not drawn

/** Animate `el`, joining in `at` ms after the start. Does nothing once that is past the end. */
function run(el: Element | null | undefined, frames: Keyframe[], ms: number, at: number, o: { delay?: number; easing?: string; composite?: CompositeOperation } = {}) {
  const delay = o.delay ?? 0;
  if (!el?.animate || at >= delay + ms) return;
  const a = el.animate(frames, { duration: ms, delay, easing: o.easing ?? EASE, fill: 'backwards', composite: o.composite ?? 'replace' });
  if (at > 0) a.currentTime = at;
}

const rise = (els: Element[], at: number, o: { gap?: number; ms?: number; px?: number; delay?: number; easing?: string } = {}) =>
  els.filter(seen).forEach((el, i) => run(el, [{ opacity: 0, translate: `0 ${o.px ?? 10}px` }, { opacity: 1, translate: '0 0' }], o.ms ?? 260, at,
    { delay: (o.delay ?? 0) + i * (o.gap ?? 50), easing: o.easing }));
const pop = (el: Element | null | undefined, at: number, o: { from?: number; ms?: number; delay?: number; easing?: string } = {}) =>
  run(el, [{ scale: o.from ?? 0.85 }, { scale: 1 }], o.ms ?? 220, at, o);
const shake = (el: Element | null | undefined, at: number, delay = 0) =>
  run(el, [0, -5, 5, -3, 0].map((x) => ({ translate: `${x}px 0` })), 240, at, { delay, easing: 'ease-out' });

/** Draw a result icon's mark (the check, the cross) as if by pen. */
function drawIcon(svg: Element, at: number, delay = 60) {
  for (const p of svg.querySelectorAll('path')) {
    p.setAttribute('pathLength', '1');
    run(p, [{ strokeDasharray: '1 1', strokeDashoffset: 1 }, { strokeDasharray: '1 1', strokeDashoffset: 0 }], 280, at, { delay, easing: 'ease-out' });
  }
}

/** Show `text` over an element without touching its real text (motion.css [data-show]). Null: the real text again. */
function cover(el: HTMLElement, text: string | null) {
  if (text === null) { delete el.dataset.show; return; }
  if (!el.dataset.show) el.style.setProperty('--show', getComputedStyle(el).color);
  el.dataset.show = text;
}
function countUp(el: HTMLElement, t0: number, ms: number) {
  const s = scoreOf(el.textContent ?? '');
  if (!s) return;
  const step = () => {
    const at = performance.now() - t0;
    if (at >= ms || !el.isConnected) { cover(el, null); return; }
    cover(el, countAt(s, at, ms));
    requestAnimationFrame(step);
  };
  step();
}

const CONFETTI = ['var(--accent)', 'var(--correct)', 'var(--close)', 'var(--text)'];
/** One short burst from behind the winner's name. Lives outside the page, so a redraw does not cut it off. */
function confetti(from: Element) {
  const r = from.getBoundingClientRect();
  const layer = document.createElement('div');
  layer.className = 'm-confetti';
  layer.setAttribute('aria-hidden', 'true');
  document.body.append(layer);
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const reach = Math.min(window.innerWidth * 0.45, 420);
  for (let i = 0; i < 44; i++) {
    const bit = document.createElement('i');
    bit.style.cssText = `left:${x}px;top:${y}px;background:${CONFETTI[i % CONFETTI.length]}`;
    layer.append(bit);
    const dx = (Math.random() - 0.5) * 2 * reach, up = 60 + Math.random() * 160;
    bit.animate([
      { translate: '0 0', rotate: '0deg', opacity: 1 },
      { translate: `${dx * 0.65}px ${-up}px`, rotate: '220deg', opacity: 1, offset: 0.35, easing: 'ease-in' },
      { translate: `${dx}px ${240 + Math.random() * 140}px`, rotate: '560deg', opacity: 0 },
    ], { duration: 1300 + Math.random() * 500, delay: 200, easing: 'ease-out', fill: 'both' });
  }
  setTimeout(() => layer.remove(), 2200);
}

/** The home logo: its bars jump like a song starting. Added on top of the sway they keep doing (motion.css). */
function hopLogo(main: ParentNode, at: number) {
  all(main, '.logo-mark g:first-child rect').forEach((bar, i) =>
    run(bar, [1, 0.25, 1.45, 0.7, 1.2, 1].map((y) => ({ scale: `1 ${y}` })), 900, at, { delay: i * 70, easing: 'ease-in-out', composite: 'add' }));
  run(main.querySelector('.logo-mark g:last-child'), [{ translate: '0 0' }, { translate: '0 -7px' }, { translate: '0 0' }], 480, at, { delay: 120 });
}

/** A song is running or about to: nothing may move under the player's thumb or cost them a moment. */
const LIVE = new Set(['answer', 'listening']);
const isLive = (main: Element, s: { page: string; stage: string }) =>
  LIVE.has(s.stage) || (s.page === 'play' && !main.querySelector('.d-result') && !main.querySelector('[data-clip-failed]'));
/** Stages of a running game: the winner is only celebrated by those who were there. */
const IN_GAME = new Set(['answer', 'listening', 'closed', 'reveal', 'between', 'result', 'set-done', 'wait', 'turn']);

/** How a screen comes in. Runs again with a later `at` when the same screen is redrawn meanwhile. */
function enter(main: HTMLElement, s: Screen, again: boolean) {
  const at = performance.now() - s.t0;
  if (isLive(main, s)) return;
  if (s.page === 'home') {
    if (at < 1300) hopLogo(main, at);
    if (!s.from) { rise(all(main, '.d-tagline, .d-homecol > *, .d-homefoot'), at, { gap: 60 }); return; }
  }
  if (s.from) run(main, [{ opacity: 0, translate: `${s.dir * 18}px 0` }, { opacity: 1, translate: '0 0' }], SCREEN_MS, at);

  if (s.page === 'play' || s.stage === 'result' || s.stage === 'got' || s.stage === 'out' || s.stage === 'reveal') result(main, s, at);
  if (s.page === 'done' || s.page === 'results') dailyScore(main, s, at);
  if (s.stage === 'over' || s.stage === 'final') winner(main, s, at, again);
}

/** After a guess: the mark draws itself, points count up, a miss gives a small shake. */
function result(main: HTMLElement, s: Screen, at: number) {
  if (at > 900) return;
  for (const svg of all(main, '.d-verdict .ic, .ph-rrow > .ic, .ph-hero > .ic, .lb-row .ic-correct, .lb-row .ic-close, .lb-row .ic-miss')) drawIcon(svg, at);
  for (const el of all(main, '.d-verdict > .d-num, .ph-st-gain, .ph-rrow-pts, .c-round')) countUp(el, s.t0, 500);
  pop(main.querySelector('.d-verdict > .d-num'), at);
  for (const el of all(main, '.d-verdict[data-verdict=miss] .d-word, .ph-rrow > .r-miss, .ph-hero > .r-miss')) shake(el, at, 120);
}

/** A Daily's score. Coming straight from the last song with both games done, it gets the playful version. */
function dailyScore(main: HTMLElement, s: Screen, at: number) {
  if (s.from?.page !== 'play') return;
  const big = main.querySelector<HTMLElement>('.d-total .d-big');
  const party = s.page === 'results';
  if (big) countUp(big, s.t0, party ? 900 : 600);
  pop(big, at, party ? { from: 0.7, ms: 420, easing: SPRING } : {});
  const tiles = party ? all(main, '.d-boxes .d-tile').filter(seen) : [];
  tiles.forEach((t, i) => run(t, [{ scale: '1 0' }, { scale: '1 1' }], 260, at, { delay: 250 + i * 90, easing: SPRING }));
  const end = party ? 250 + tiles.length * 90 + 150 : 300;
  run(main.querySelector('[data-best]'), [{ opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1 }], 320, at, { delay: end, easing: SPRING });
  const days = main.querySelector<HTMLElement>('.d-days .d-streak-n');
  if (!party || !days) return;
  run(main.querySelector('.d-days .ic'), [{ scale: 1 }, { scale: 1.6 }, { scale: 1 }], 480, at, { delay: end });
  run(days, [{ translate: '0 0', opacity: 1 }, { translate: '0 -8px', opacity: 0, offset: 0.4 }, { translate: '0 8px', opacity: 0, offset: 0.41 }, { translate: '0 0', opacity: 1 }], 420, at, { delay: end });
  // Yesterday's number until the flame flares.
  const n = Number(days.textContent);
  if (n > 1 && at < end + 168) { cover(days, String(n - 1)); setTimeout(() => cover(days, null), end + 168 - at); }
}

/** Game over: the winner springs in, 2nd and 3rd rise after them, and one burst of confetti. */
function winner(main: HTMLElement, s: Screen, at: number, again: boolean) {
  if (!s.from || !IN_GAME.has(s.from.stage) && s.from.stage !== 'finale') return;
  run(main.querySelector('.winner-name, .ph-place-n, .tb-place'), [{ opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1 }], 480, at, { delay: 120, easing: SPRING });
  all(main, '.podium-card').forEach((c, i) => run(c, [{ opacity: 0, translate: '0 60px' }, { opacity: 1, translate: '0 0' }], 420, at, { delay: 320 + i * 140, easing: SPRING }));
  const star = main.querySelector('.winner-name[data-winner], .tb-place.won');
  if (star && !again) confetti(star);
}

/** What the guess box says after a wrong guess: "Not it · ..." on phones, "“x” isn’t it · ..." in the Daily. */
const MISS = /^Not it|isn’t it/;

export function startMotion(root: HTMLElement): () => void {
  if (typeof MutationObserver === 'undefined' || typeof Element.prototype.animate !== 'function') return () => undefined;

  let stack = visit([], location.hash).stack;
  let dir: 1 | -1 = 1;
  let backAt = -Infinity;
  let hash = location.hash;
  let screen: Screen | null = null;
  let drawn: Element | null = null;
  let clock: Clock | null = null;
  let status = '';
  /** The last order of each leaderboard, the chosen option of each row of choices, and who is in the lobby since when. */
  const orders = new Map<string, string[]>();
  const picks = new Map<string, number>();
  let lobby: Map<string, number> | null = null;

  const onHash = () => { ({ stack, dir } = visit(stack, location.hash)); hash = location.hash; };
  // Inside one address (host setup, tutorials) a Back or Cancel tap says which way the next screen comes from.
  const onClick = (e: Event) => {
    const a = (e.target as Element | null)?.closest?.('[data-action]')?.getAttribute('data-action') ?? '';
    if (/^(back|pick-back|guide-back|more-done|cancel-settings|change-game)$/.test(a)) backAt = performance.now();
  };

  function look() {
    const mains = all(root, 'main:not([data-under])');
    const main = mains[mains.length - 1];
    if (!main || main === drawn) return;
    drawn = main;
    const page = main.dataset.page ?? '', stage = main.dataset.stage ?? '';
    if (main.querySelector('.d-loading') || /loading$/.test(stage)) return; // the page behind it is still to come
    const now = performance.now();
    const label = main.querySelector('[data-round-label], .d-playtop > .d-lab, .reveal-song > .label')?.textContent ?? '';
    // How to play keeps its place when its tabs change the address.
    const key = [page === 'how' ? '' : hash, page, stage, main.dataset.view ?? '', main.dataset.guideStep ?? '', label, main.querySelector('.d-result') ? 'r' : ''].join('|');
    const fresh = key !== screen?.key;
    if (fresh) {
      const from = screen && { page: screen.page, stage: screen.stage };
      screen = { key, page, stage, t0: now, dir: now - backAt < 1000 ? -1 : dir, from };
      dir = 1;
    }
    enter(main, screen!, !fresh);
    boards(main, fresh);
    choices(main, fresh);
    people(main, now);
    inStep(main);
  }

  /** Rows slide from their old places to their new ones. */
  function boards(main: HTMLElement, fresh: boolean) {
    const stage = main.dataset.stage;
    if (stage === 'lobby' || stage === 'setup') { orders.clear(); return; }
    const board = main.querySelector<HTMLElement>('.reveal [data-leaderboard], .stage.reveal [data-leaderboard], [data-board]') ?? (stage === 'reveal' ? main.querySelector<HTMLElement>('[data-leaderboard]') : null);
    if (!board) return;
    const rows = all(board, '[data-player]');
    const id = stage === 'reveal' ? 'game' : hash;
    const names = rows.map((r) => r.dataset.player!);
    const before = orders.get(id);
    orders.set(id, names);
    if (!before || (id !== 'game' && fresh)) return;
    const moves = movesFrom(before, names);
    if (!moves.some((m, i) => m !== null && m !== i)) return;
    const at = rows.map((r) => [r.offsetLeft, r.offsetTop]);
    moves.forEach((m, i) => {
      if (m === null || m === i) return;
      run(rows[i], [{ translate: `${at[m][0] - at[i][0]}px ${at[m][1] - at[i][1]}px` }, { translate: '0 0' }], 320, 0, { delay: fresh ? BOARD_WAIT_MS : 0 });
    });
  }

  /** The highlight glides from the option that was chosen to the one that is now. */
  function choices(main: HTMLElement, fresh: boolean) {
    if (fresh) picks.clear();
    for (const group of all(main, '.d-seg, .d-games-pick, .seg, .choice-row')) {
      const id = group.getAttribute('aria-label') ?? '';
      const opts = all(group, ':scope > button');
      const i = opts.findIndex((b) => b.getAttribute('aria-pressed') === 'true');
      const was = picks.get(id);
      picks.set(id, i);
      if (i < 0 || was === undefined || was < 0 || was === i || !opts[was]) continue;
      const a = opts[was], b = opts[i];
      const look = getComputedStyle(b);
      const pill = document.createElement('i');
      pill.className = 'm-pill';
      pill.setAttribute('aria-hidden', 'true');
      Object.assign(pill.style, { left: `${b.offsetLeft - group.clientLeft}px`, top: `${b.offsetTop}px`, width: `${b.offsetWidth}px`, height: `${b.offsetHeight}px`, background: look.backgroundColor, boxShadow: look.boxShadow, borderRadius: look.borderRadius, border: look.border });
      group.classList.add('m-glide');
      if (getComputedStyle(group).position === 'static') group.style.position = 'relative';
      // Measured again: the offsets above were taken from the page if the group was not positioned yet.
      pill.style.left = `${b.offsetLeft}px`; pill.style.top = `${b.offsetTop}px`;
      group.append(pill);
      const slide = pill.animate([{ left: `${a.offsetLeft}px`, width: `${a.offsetWidth}px` }, { left: `${b.offsetLeft}px`, width: `${b.offsetWidth}px` }], { duration: 200, easing: EASE });
      slide.onfinish = slide.oncancel = () => { pill.remove(); group.classList.remove('m-glide'); };
    }
  }

  /** Lobby: a player who just joined pops in. */
  function people(main: HTMLElement, now: number) {
    if (main.dataset.stage !== 'lobby' || !main.classList.contains('stage')) { lobby = null; return; }
    const rows = all(main, '.players [data-player]');
    const first = lobby === null;
    const next = new Map<string, number>();
    for (const r of rows) {
      const name = r.dataset.player!;
      const t = lobby?.get(name) ?? (first ? -Infinity : now);
      next.set(name, t);
      run(r, [{ opacity: 0, scale: 0.7 }, { opacity: 1, scale: 1 }], 260, now - t, { easing: SPRING });
    }
    lobby = next;
  }

  /** Endless motion (sound bars, the home logo) keeps its rhythm when a redraw replaces the bars. */
  function inStep(el: Element) {
    for (const a of el.getAnimations?.({ subtree: true }) ?? []) if ('animationName' in a && a.effect?.getTiming().iterations === Infinity) a.startTime = 0;
  }

  /** The last five seconds: the timer turns coral (motion.css) and gives one soft beat a second. */
  function beat(el: Element) {
    const main = el.closest('main');
    const t = tick(clock, el.textContent ?? '');
    clock = t.clock;
    main?.toggleAttribute('data-hot', t.hot);
    if (t.beat && main) for (const n of all(main, '[data-countdown], [data-secs]')) run(n, [{ scale: 1.14 }, { scale: 1 }], 300, 0);
  }

  const CLOCK = '[data-countdown], [data-secs]';
  const watcher = new MutationObserver((list) => {
    if (reduced()) { // keep up with where we are, so turning it off later starts cleanly
      screen = null; drawn = null; lobby = null; orders.clear(); picks.clear();
      root.querySelectorAll('[data-hot]').forEach((m) => m.removeAttribute('data-hot'));
      return;
    }
    let parts = false;
    const clocks = new Set<Element>();
    for (const m of list) {
      const t = m.target as Element;
      if (t.matches?.(CLOCK)) clocks.add(t);
      else if (t.matches?.('[data-guess-status]')) {
        const text = t.textContent ?? '';
        if (MISS.test(text) && !MISS.test(status)) shake(t, 0);
        status = text;
      }
      for (const n of m.addedNodes) {
        if (!(n instanceof Element) || n.classList.contains('m-pill')) continue;
        parts = true;
        if (n.matches('.wave')) inStep(n);
      }
    }
    if (parts) {
      look();
      const c = drawn?.querySelector(CLOCK);
      if (c) clocks.add(c);
    }
    const first = clocks.values().next().value; // a screen's clocks all show the same time
    if (first) beat(first);
  });
  // Before the app's own listener, so the direction is known when the new page draws.
  window.addEventListener('hashchange', onHash);
  document.addEventListener('click', onClick, true);
  // iPhones only show a button's pressed look when the page listens for touches.
  document.addEventListener('touchstart', noop, { passive: true });
  watcher.observe(root, { childList: true, subtree: true });
  return () => {
    watcher.disconnect();
    window.removeEventListener('hashchange', onHash);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('touchstart', noop);
  };
}
const noop = () => undefined;
