import { CONFIG, createHold, decadeChips, stepYear, yearRangeOf, type Suggester } from '../../logic';
import { HALF_NAME, points, songKind, soFar, yearScale } from '../../logic/daily/view';
import type { AnswerOutcome, DailyStartedSong, Half, HalfView } from '../../logic/daily/play';
import { bzResultOf } from '../../logic/match/blitz';
import type { CyResult } from '../../logic/match/closestYear';
import type { TodayView } from '../../net/daily/protocol';
import { dailyPlayer } from '../../net/daily/client';
import { artistBox } from '../artistSuggest';
import { h, show, withTimeout, type Child } from '../dom';
import { createGuessBox } from '../guessBox';
import { appleCredit } from '../hostScreens';
import { countdownWave, icon, paintCountdownWave, wave } from '../kit';
import { suggesterFor } from '../names';
import { DAILY_HASH, HOME_HASH, RESULTS_HASH, halfHash } from '../route';
import {
  button, cantReach, dots, label, loading, myName, needToken, notice, num, page, playLink, rememberName, shell, toBeat,
  type DailyCtx, type DailyPage,
} from './kit';

/**
 * Playing one Daily: five songs, one at a time, each with its result and a Next song button (nothing moves on by
 * itself). The server hands out one clip at a time and times it from then (logic/daily/play.ts), so:
 *  - the clock on screen starts when the sound does, but never runs past what the server still accepts;
 *  - until the sound starts there is only "Get ready", never a clock that stands still;
 *  - a clip that is slow to load pauses the server's clock by itself, and the sound starts it again;
 *  - a clip that does not start at all keeps it paused until "Start the song again";
 *  - an answer the network loses is sent again until it goes through.
 */

const D = CONFIG.daily;
const EMPTY: HalfView = { started: false, done: false, played: 0, score: null, songs: [] };

interface Flow {
  c: DailyCtx;
  half: Half;
  token: string;
  date: string;
  today: TodayView;
  /** The songs finished so far. */
  view: HalfView;
}

export function mountPlay(root: HTMLElement, c: DailyCtx, half: Half): DailyPage {
  let alive = true;
  let stopSong: () => void = () => undefined;
  const swap = (el: HTMLElement) => { show(root, el); window.scrollTo?.(0, 0); };

  if (c.armed !== half) { // no tap to start the sound from: Play is on the Daily page
    queueMicrotask(() => { if (alive) c.go(DAILY_HASH); });
    show(root, loading(c, { name: 'play' }));
    return page(() => { alive = false; });
  }
  c.armed = null;

  async function begin() {
    stopSong();
    swap(firstWait(c, half));
    const p = await needToken(c);
    if (!alive) return;
    if (!p.ok) { swap(cantReach(c, () => void begin())); return; }
    // Together, not one after the other: this is the wait before the first song.
    const asked = c.now();
    const [today, first] = await Promise.all([c.api.today(p.token).then((r) => (r.ok ? r : c.api.today(p.token))), c.api.start(p.token, half)]);
    if (!alive) return;
    if (!today.ok) { swap(cantReach(c, () => void begin())); return; }
    if (!today.today.me) { // the server does not know this player any more: start as a new one
      dailyPlayer(c.kv).clear();
      if (today.today.number !== null) { void begin(); return; }
      c.go(DAILY_HASH);
      return;
    }
    rememberName(c, today.today.name);
    const me = today.today.me;
    const f: Flow = { c, half, token: p.token, date: today.today.date, today: today.today, view: half === 'blitz' ? me.blitz : me.closest_year };
    if (f.view.done) { swap(alreadyPlayed(f)); return; }
    started(f, first, asked);
  }

  /** Get the next song (or the one still running) and show it. `button`: what was tapped, to turn off meanwhile. */
  async function nextSong(f: Flow, tapped?: HTMLElement) {
    if (tapped instanceof HTMLButtonElement) tapped.disabled = true;
    const asked = c.now();
    const r = await c.api.start(f.token, half, f.date);
    if (alive) started(f, r, asked);
  }

  function started(f: Flow, r: Awaited<ReturnType<DailyCtx['api']['start']>>, asked: number) {
    if (r.ok) { f.date = r.date; song(f, r.song, asked); return; }
    if (r.reason === 'done') { finish(f); return; }
    if (r.reason === 'network' || r.reason === 'busy') {
      swap(cantReach(c, () => { void c.sound.unlock().catch(() => undefined); void nextSong(f); }));
      return;
    }
    c.go(DAILY_HASH); // the day is over, or there is no Daily
  }

  function finish(f: Flow) {
    const other = half === 'blitz' ? f.today.me!.closest_year.done : f.today.me!.blitz.done;
    c.go(`${other ? RESULTS_HASH : `${halfHash(half)}/done`}/${f.date}`);
  }

  function song(f: Flow, s: DailyStartedSong, asked: number) {
    stopSong();
    let over = false;
    /** After a pause: the server's clock running again. False: the page moved on. */
    let resumed: Promise<boolean> | null = null;
    /** Say the connection is gone, and wait a little before trying again. False: the page moved on. */
    const offline = async () => {
      root.querySelector('[data-offline]')?.removeAttribute('hidden');
      await new Promise((done) => setTimeout(done, D.resendMs));
      if (!alive) return false;
      root.querySelector('[data-offline]')?.setAttribute('hidden', '');
      return true;
    };
    const deps: SongDeps = {
      f, s, asked, swap,
      alive: () => alive,
      async pause() { return (await c.api.clipFailed(f.token, f.date, half, s.index, s.elapsedMs)).ok; },
      resume() {
        deps.asked = c.now();
        resumed = (async () => {
          for (;;) {
            const r = await c.api.start(f.token, half, f.date);
            if (!alive || over) return false;
            if (r.ok && r.song.index === s.index) return true;
            if (r.ok || (r.reason !== 'network' && r.reason !== 'busy')) { void nextSong(f); return false; }
            if (!await offline()) return false;
          }
        })();
      },
      async answer(input, ms) {
        if (resumed && !await resumed) return null;
        for (;;) {
          const r = await c.api.answer(f.token, f.date, half, s.index, input, Math.round(ms));
          if (!alive) return null;
          if (r.ok) { f.view = r.half; return r.outcome; }
          if (r.reason !== 'network' && r.reason !== 'busy') { void nextSong(f); return null; }
          if (!await offline()) return null;
        }
      },
      failed: () => void clipFailed(f, s),
      result(outcome, verdict) {
        c.sound.stop();
        const next = button(outcome.halfDone ? 'See your score' : 'Next song', {
          look: 'pri', size: 'lg', action: 'next',
          onClick: (b) => { void c.sound.unlock().catch(() => undefined); if (outcome.halfDone) finish(f); else void nextSong(f, b); },
        });
        swap(playShell(f, s.index, outcome, h('div', { class: 'd-playcol d-result' }, playTop(f, s.index), dots(half, f.view, null), beat(f), ...verdict, h('span', { class: 'd-push' }), h('div', { class: 'd-foot' }, next))));
        // Enter goes on, but not the same press that sent the answer.
        setTimeout(() => { if (next.isConnected) next.focus({ preventScroll: true }); }, 400);
      },
    };
    const stop = half === 'blitz' ? blitzSong(deps) : yearSong(deps);
    stopSong = () => { over = true; stop(); };
  }

  /** The clip did not start (or the phone blocked it): stop the server's clock and offer to start it again. */
  async function clipFailed(f: Flow, s: DailyStartedSong) {
    stopSong();
    c.sound.stop();
    const r = await c.api.clipFailed(f.token, f.date, half, s.index, s.elapsedMs);
    if (!alive) return;
    const again = button('Start the song again', { look: 'pri', action: 'start-again', onClick: (b) => { void c.sound.unlock().catch(() => undefined); void nextSong(f, b); } });
    swap(playShell(f, s.index, null, h('div', { class: 'd-playcol', 'data-clip-failed': String(r.ok) }, playTop(f, s.index), dots(half, f.view, s.index),
      h('div', { class: 'd-flat', 'aria-hidden': 'true' }, ...Array.from({ length: 30 }, () => h('i', {}))),
      h('section', { class: 'd-card d-center' }, h('b', { style: 'font-size:22px' }, 'Song didn’t start'),
        // The server allows one pause per game. After that its clock really does keep going, so the line goes too.
        r.ok ? h('p', { class: 'd-mut' }, 'The clock is paused.') : null, again))));
  }

  void begin();
  return page(() => { alive = false; stopSong(); c.sound.stop(); });
}

function alreadyPlayed(f: Flow): HTMLElement {
  const other: Half = f.half === 'blitz' ? 'closest_year' : 'blitz';
  const otherDone = (other === 'blitz' ? f.today.me!.blitz : f.today.me!.closest_year).done;
  return notice(f.c, { name: 'already', back: { label: 'Home', href: HOME_HASH } },
    { ic: 'correct', tone: 'ok', title: `You played ${HALF_NAME[f.half]} today`, text: 'New songs at midnight Central.' },
    h('section', { class: 'd-card d-c2 d-center', style: 'gap:4px' }, label(`Your ${HALF_NAME[f.half]}`), h('b', { class: 'd-num', style: 'font-size:36px' }, points(f.view.score ?? 0))),
    otherDone ? button('Results', { look: 'pri', size: 'lg', href: RESULTS_HASH }) : playLink(f.c, other, `Play ${HALF_NAME[other]}`, { size: 'lg' }),
    button('See the songs', { look: 'ghost', href: `${halfHash(f.half)}/done` }));
}

// ------------------------------------------------------------------ around a song

const beatOf = (f: Flow) => (f.half === 'blitz' ? f.today.toBeat.blitz : f.today.toBeat.closestYear);
const beat = (f: Flow) => toBeat(beatOf(f), 'd-ph');

function playTop(f: Flow, index: number): HTMLElement {
  const name = myName(f.c);
  const total = points(soFar(f.view));
  return h('div', { class: 'd-playtop' },
    h('span', { class: 'd-chip', 'data-total': total }, name ? h('span', { class: 'd-ell' }, name) : null, name ? h('span', { class: 'd-mut' }, `· ${total}`) : total),
    h('span', { class: 'd-lab' }, f.half === 'closest_year' ? h('span', { class: 'd-pc' }, 'Daily ') : 'Daily ', `${HALF_NAME[f.half]} ${index + 1} / ${D.songsPerHalf}`));
}

/** The song on the left; on computers a scorecard on the right. */
function playShell(f: Flow, index: number, outcome: AnswerOutcome | null, body: HTMLElement): HTMLElement {
  const slots = Array.from({ length: D.songsPerHalf }, (_, i) => {
    const s = (f.view.songs ?? EMPTY.songs).find((x) => x.index === i);
    const state = s ? songKind(f.half, s) : i === index ? 'playing' : 'later';
    const now = i === index;
    return h('div', { class: `d-slot d-slot-${state}${now ? ' d-slot-now' : ''}` }, h('span', { class: 'd-slot-n' }, i + 1),
      h('b', { class: 'd-sp d-ell' }, s ? `${s.song.title}${f.half === 'closest_year' ? ` · ${s.song.year}` : ''}` : now && !outcome ? 'Up now' : `Song ${i + 1}`),
      s ? num(now && s.points > 0 ? `+${points(s.points)}` : s.points) : now ? h('b', { class: 'd-k-now' }, '…') : null);
  });
  const best = beatOf(f);
  return shell(f.c, { name: 'play' }, h('div', { class: 'd-cols d-playcols' }, body,
    h('aside', { class: 'd-col d-rail d-pc' }, h('section', { class: 'd-card d-c2 d-railcard' }, label(`Daily ${HALF_NAME[f.half]}`), ...slots,
      h('div', { class: 'd-railsum' }, h('b', { class: 'd-sp' }, 'So far'), num(soFar(f.view))),
      best ? h('p', { class: 'd-railbeat' }, icon('trophy', 18), h('span', {}, `Best ${HALF_NAME[f.half]} today in your leagues: `, h('b', {}, `${best.name} · ${points(best.score)}`))) : null))));
}

interface SongDeps {
  f: Flow;
  s: DailyStartedSong;
  /** Local time the song was asked for: the server's clock started no later than its answer. */
  asked: number;
  /** Stop the server's clock while the clip loads (once per game). False: it keeps running. */
  pause(): Promise<boolean>;
  /** The sound is on: start the clock again. Answers wait for it. */
  resume(): void;
  alive(): boolean;
  swap(el: HTMLElement): void;
  /** Sends one answer, again and again while the network is down. Null: the page moved on. */
  answer(input: unknown, ms: number): Promise<AnswerOutcome | null>;
  failed(): void;
  result(o: AnswerOutcome, verdict: Child[]): void;
}

/**
 * The clock of one song. It stands still until the sound starts. Time runs out at the song's own limit, or a little
 * before the server stops taking answers if the clip was slow to start.
 */
function songClock(d: SongDeps, onTick: (leftMs: number) => void, onUp: () => void) {
  const { s, f } = d;
  let startedAt: number | null = null;
  let up = false;
  const last = () => d.asked - s.elapsedMs + s.limitMs + D.loadGraceMs - D.sendMarginMs; // `asked` moves with a pause
  const left = () => (startedAt === null ? Math.max(0, s.limitMs - s.elapsedMs) : Math.max(0, Math.min(startedAt + s.limitMs - s.elapsedMs, last()) - f.c.now()));
  const paint = () => {
    const ms = left();
    onTick(ms);
    if (startedAt !== null && ms <= 0 && !up) { up = true; onUp(); }
  };
  const timer = setInterval(paint, 100);
  return {
    left, paint,
    start(at: number) { startedAt = at; paint(); },
    running: () => startedAt !== null && !up,
    /** The answer time from the song's start. */
    elapsed: () => Math.min(s.limitMs, s.elapsedMs + (startedAt === null ? 0 : Math.max(0, f.c.now() - startedAt))),
    stop: () => clearInterval(timer),
  };
}

const secondsBox = () => h('div', { class: 'd-chip d-secs' }, h('span', { 'data-secs': '' }), h('small', {}, 'sec'));
const timeBar = () => h('div', { class: 'd-time' }, h('i', { 'data-time-bar': '' }));
const playingLine = () => h('p', { class: 'd-playing', 'data-playing': '', role: 'status' });
const offlineBar = () => h('div', { class: 'd-banner', role: 'status', 'data-offline': '', hidden: true }, icon('offline', 20), h('span', { class: 'd-sp' }, 'Connection lost. Trying again…'));

function paintTime(el: HTMLElement, leftMs: number, limitMs: number) {
  const secs = String(Math.ceil(leftMs / 1000));
  el.querySelectorAll('[data-secs]').forEach((n) => { if (n.textContent !== secs) n.textContent = secs; });
  el.querySelectorAll<HTMLElement>('[data-time-bar]').forEach((n) => { n.style.width = `${(leftMs / limitMs) * 100}%`; });
  el.querySelectorAll('.countdown-wave').forEach((n) => paintCountdownWave(n, leftMs / 1000, limitMs / 1000));
}
function paintPlaying(el: HTMLElement, on: boolean) {
  el.querySelector('[data-playing]')?.replaceChildren(...(on ? [wave('small'), 'Song is playing'] : ['Get ready']));
}

/**
 * Play the clip from where the song has got to; resolves with the time the sound started. A slow one pauses the server's
 * clock meanwhile. Rejects when it will not start (blocked, gone, or far too slow).
 */
async function playClip(d: SongDeps, body: HTMLElement): Promise<number> {
  const sound = d.f.c.sound.play(d.s.clipUrl, d.s.elapsedMs / 1000);
  sound.catch(() => undefined); // it may fail while the pause below is on its way
  const soon = Math.max(0, D.clipPauseMs - (d.f.c.now() - d.asked));
  const slow = await Promise.race([sound.then(() => false), new Promise<true>((r) => setTimeout(() => r(true), soon))]);
  if (!slow || !d.alive()) return sound;
  const say = (text: string) => body.querySelector('[data-ready-note]')?.replaceChildren(text);
  say('Still loading…');
  const paused = await d.pause();
  if (paused) say('Still loading. Your clock hasn’t started.');
  const at = await withTimeout(sound, paused ? D.clipPausedWaitMs : D.clipWaitMs - D.clipPauseMs);
  if (paused && d.alive()) d.resume();
  return at;
}

/** What shows from the tap on Play (or Next song) until the sound starts. */
const readyCard = (half: Half, index: number) => h('div', { class: 'd-ready', role: 'status', 'data-ready': '' },
  h('div', { class: 'd-ready-bars', 'aria-hidden': 'true' }, ...Array.from({ length: 7 }, () => h('i', {}))),
  h('b', {}, 'Get ready'), h('p', { 'data-ready-song': '' }, `Song ${index + 1} is about to play`),
  h('p', { class: 'd-mut d-15', 'data-ready-note': '' }, half === 'blitz' ? 'Name the title. The clock starts with the music.' : 'Guess the year and artist. The clock starts with the music.'));
const goLive = (body: HTMLElement) => { body.classList.remove('d-waiting'); body.querySelector('[data-ready]')?.remove(); };

/** "Get ready" before the server has answered, drawn from what the Daily page knew, so nothing jumps when it does. */
function firstWait(c: DailyCtx, half: Half): HTMLElement {
  const t = c.lastToday;
  const view = (half === 'blitz' ? t?.me?.blitz : t?.me?.closest_year) ?? EMPTY;
  const f = { c, half, today: { toBeat: t?.toBeat ?? { blitz: null, closestYear: null } }, view } as Flow;
  const index = Math.min(view.played, D.songsPerHalf - 1);
  return playShell(f, index, null, h('div', { class: 'd-playcol d-waiting' }, playTop(f, index), dots(half, view, index), beat(f), readyCard(half, index)));
}

// ------------------------------------------------------------------ Blitz

function blitzSong(d: SongDeps): () => void {
  const { f, s } = d;
  const now = f.c.now;
  let stopped = false, busy = false, over = false, autoSent = false;
  let tries = bzResultOf(s.partial).tries;
  let names: Suggester | null = null;
  void suggesterFor('title').then((x) => { names = x; }, () => undefined);

  const box = createGuessBox({
    label: 'Song title', placeholder: '', suggest: (typed) => names?.suggest(typed) ?? [], onSubmit: (text) => void send(text),
    keepKey: `daily|${f.date}|${s.index}`,
  });
  const triesLine = () => {
    const left = CONFIG.blitz.maxTries - tries.length;
    const n = `${left} ${left === 1 ? 'try' : 'tries'} left`;
    if (tries.length) { box.input.placeholder = 'Try again'; box.setStatus(`“${tries[tries.length - 1].text}” isn’t it · ${n}`, 'wrong'); } else box.setStatus(n, 'info');
  };
  const body = h('div', { class: 'd-playcol d-waiting' }, playTop(f, s.index), offlineBar(), dots('blitz', f.view, s.index), beat(f), readyCard('blitz', s.index),
    h('div', { class: 'd-ask d-ph' }, h('div', { class: 'd-sp d-stack' }, h('h2', {}, 'Name the song'), playingLine()), secondsBox()),
    h('div', { class: 'd-ph' }, timeBar()),
    h('div', { class: 'd-blitz-big d-pc', 'aria-hidden': 'true' }, h('h2', {}, 'Name the song'), h('b', { class: 'd-num', 'data-secs': '' }), countdownWave()),
    box.el, h('span', { class: 'd-push' }), h('div', { class: 'd-bars d-ph' }, countdownWave()));
  body.dataset.song = String(s.index);
  d.swap(playShell(f, s.index, null, body));
  box.setDisabled(true, 'Get ready');
  triesLine();
  paintPlaying(body, false);

  const clock = songClock(d, (ms) => {
    paintTime(body, ms, s.limitMs);
    // Just before time runs out, send what is typed, once, so a half-sent answer still counts.
    if (!autoSent && clock?.running() && !busy && !over && ms <= CONFIG.guessing.autoSendMs) { autoSent = true; box.autoSend(); }
  }, () => { over = true; box.setDisabled(true, 'Time’s up'); if (!busy) void giveUp(); });
  clock.paint();

  playClip(d, body).then((at) => {
    if (stopped) return;
    clock.start(at);
    goLive(body);
    paintPlaying(body, true);
    box.setDisabled(false);
    triesLine();
    box.focus();
  }, () => { if (!stopped) d.failed(); });

  async function send(text: string) {
    if (busy || over || stopped || !clock.running()) return;
    busy = true;
    const ms = clock.elapsed();
    box.setDisabled(true, 'Checking…');
    const r = await d.answer({ text }, ms);
    busy = false;
    if (!r || stopped) return;
    if (r.final) { done(r); return; }
    tries = bzResultOf(r.r).tries;
    if (over) { void giveUp(); return; }
    box.clear();
    box.setDisabled(false);
    box.lockout(now() + CONFIG.blitz.lockoutMs, now, () => `“${text}” isn’t it · ${CONFIG.blitz.maxTries - tries.length} ${CONFIG.blitz.maxTries - tries.length === 1 ? 'try' : 'tries'} left`, triesLine);
  }

  async function giveUp() {
    busy = true;
    const r = await d.answer({ giveUp: true }, s.limitMs);
    if (r && !stopped) done(r);
  }

  function done(o: AnswerOutcome) {
    stop();
    const r = bzResultOf(o.r);
    const right = r.rightMs !== null;
    const typed = r.tries.map((t) => `“${t.text}”`).join(' and ');
    d.result(o, [
      h('div', { class: 'd-verdict', role: 'status', 'data-verdict': right ? 'right' : 'miss' },
        h('span', { class: `d-word d-k-${right ? 'right' : 'miss'}` }, icon(right ? 'correct' : 'miss', 28), right ? 'Got it' : r.tries.length >= CONFIG.blitz.maxTries ? 'Out of tries' : 'Out of time'),
        num(right ? `+${points(o.points)}` : 0),
        right ? h('p', { class: 'd-mut' }, `in ${(r.rightMs! / 1000).toFixed(1)} seconds · ${r.tries.length > 1 ? '2nd' : '1st'} try`) : typed ? h('p', { class: 'd-mut' }, `You tried ${typed}`) : null),
      songCard(o, right ? 'The song' : 'It was'),
    ]);
  }
  function stop() { stopped = true; clock.stop(); box.destroy(); }
  return stop;
}

function songCard(o: AnswerOutcome, title: string, pickYear = false, extra?: Child): HTMLElement {
  const s = o.song!;
  return h('section', { class: 'd-card d-song', 'data-song-card': '' }, label(title), h('b', { class: 'd-title-text' }, s.title),
    h('p', { class: 'd-mut d-artist-text' }, `${s.artists.join(', ')} · `, pickYear ? h('span', { class: 'd-ok' }, s.year) : String(s.year)), extra ?? null, appleCredit(s.title, s.artists));
}

// ------------------------------------------------------------------ Closest Year

function yearSong(d: SongDeps): () => void {
  const { f, s } = d;
  let stopped = false, sent = false;
  const range = yearRangeOf({});
  // Always blank at the start (Nathan, 2026-12-21): no year is sent unless the player picks one.
  let year: number | null = null;

  const out = h('output', { class: 'd-blank', 'data-year': '', 'aria-live': 'polite' }, '– – – –');
  const hint = h('span', { class: 'd-mut d-14' }, 'Pick a decade');
  const step = (by: number, text: string, name: string) => {
    const b = h('button', { class: 'd-btn', type: 'button', disabled: true, 'aria-label': name, 'data-step': by }, text);
    // Press and hold runs through the years, as in the party game. A keyboard or screen reader sends a plain click.
    const hold = createHold(() => { if (year === null || sent) return false; const y = stepYear(year, by, range); if (y === year) return false; set(y); return true; });
    b.addEventListener('pointerdown', (e) => { if (e.button === 0) { hold.start(); } });
    for (const e of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(e, () => hold.stop());
    b.addEventListener('click', (e) => { if (e.detail === 0 && year !== null) set(stepYear(year, by, range)); });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    holds.push(hold);
    return b;
  };
  const holds: Array<{ stop(): void }> = [];
  const down = step(-1, '−1', 'One year earlier'), up = step(1, '+1', 'One year later');
  const chips = decadeChips(range).map((x) => h('button', { type: 'button', 'aria-pressed': 'false', 'data-decade': x.decade, 'aria-label': `The ${x.decade}s`, onclick: () => { if (!sent) set(x.year); } }, x.label));
  const artist = h('input', { class: 'd-inp', type: 'text', id: 'daily-artist', 'aria-label': 'Artist', placeholder: 'Type the artist', autocomplete: 'off', autocapitalize: 'words', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'done', maxlength: CONFIG.guessing.maxGuessLength, 'data-role': 'artist' });
  const lock = button('Lock in', { look: 'pri', size: 'lg', action: 'lock', onClick: () => { if (year !== null) void send('Locking in…'); } }) as HTMLButtonElement;
  const foot = h('div', { class: 'd-foot' }, lock);
  artist.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (year !== null) void send('Locking in…'); else artist.blur(); } });

  function set(y: number) {
    year = y;
    out.textContent = String(y);
    out.dataset.year = String(y);
    out.classList.remove('d-blank');
    hint.hidden = true;
    down.disabled = up.disabled = false;
    for (const chip of chips) chip.setAttribute('aria-pressed', String(Number(chip.dataset.decade) === Math.floor(y / 10) * 10));
    paintLock();
  }
  function paintLock() {
    lock.disabled = year === null || !clock.running();
    lock.querySelector('span')!.textContent = year === null ? 'Lock in' : `Lock in ${year}`;
  }

  const body = h('div', { class: 'd-playcol d-waiting' }, playTop(f, s.index), offlineBar(), dots('closest_year', f.view, s.index), beat(f), readyCard('closest_year', s.index),
    h('div', { class: 'd-ask' }, h('div', { class: 'd-sp d-stack' }, h('h2', {}, 'Year + artist'), playingLine()), secondsBox()), timeBar(),
    h('section', { class: 'd-card d-c2 d-year', 'aria-label': 'Year' }, h('div', { class: 'd-row' }, h('b', { class: 'd-sp' }, 'Year'), hint), h('div', { class: 'd-year-row' }, down, out, up), h('div', { class: 'd-decades' }, ...chips)),
    h('section', { class: 'd-card d-c2 d-artist', 'aria-label': 'Artist' }, h('div', { class: 'd-row' }, h('b', { class: 'd-sp' }, 'Artist'), h('span', { class: 'd-mut d-14' }, `+${D.cyArtistPoints}`)), artistBox(artist)),
    h('span', { class: 'd-push' }), foot);
  body.dataset.song = String(s.index);
  const clock = songClock(d, (ms) => paintTime(body, ms, s.limitMs), () => void send('Time’s up'));
  d.swap(playShell(f, s.index, null, body));
  paintPlaying(body, false);
  clock.paint();
  paintLock();
  const unpin = keepAboveKeyboard(foot);

  playClip(d, body).then((at) => {
    if (stopped) return;
    clock.start(at);
    goLive(body);
    paintPlaying(body, true);
    paintLock();
  }, () => { if (!stopped) d.failed(); });

  async function send(text: string) {
    if (sent || stopped) return;
    sent = true;
    const ms = clock.elapsed();
    for (const x of holds) x.stop();
    artist.readOnly = true;
    artist.blur();
    lock.disabled = down.disabled = up.disabled = true;
    lock.querySelector('span')!.textContent = text;
    const o = await d.answer({ year, artist: artist.value }, ms);
    if (!o || stopped) return;
    stop();
    d.result(o, verdict(o));
  }

  function verdict(o: AnswerOutcome): Child[] {
    const r = (o.r ?? {}) as Partial<CyResult>;
    const real = o.song!.year;
    const mine = r.year ?? null;
    const off = mine === null ? null : Math.abs(mine - real);
    const kind = off === 0 ? 'right' : o.points > 0 ? 'close' : 'miss';
    const word = off === null ? 'No year' : off === 0 ? 'Exact year' : `${off} ${off === 1 ? 'year' : 'years'} off`;
    const artistPts = r.artistHit ? D.cyArtistPoints : 0;
    return [
      h('div', { class: 'd-verdict', role: 'status', 'data-verdict': kind, 'data-off': off ?? '' },
        h('span', { class: `d-word d-k-${kind}` }, icon(kind === 'right' ? 'correct' : kind === 'close' ? 'diamond' : 'miss', 26), word),
        num(o.points > 0 ? `+${points(o.points)}` : 0),
        o.points > 0 ? h('p', { class: 'd-mut' }, `Year ${points(o.points - artistPts)} + artist ${artistPts}`) : null),
      songCard(o, 'The song', true, mine !== null && off! > 0 ? ruler(real, mine) : null),
    ];
  }
  function stop() { stopped = true; clock.stop(); unpin(); for (const x of holds) x.stop(); }
  return stop;
}

/** The real year and yours on a line of decades, each where it belongs. */
function ruler(real: number, mine: number): HTMLElement {
  const { from, to, ticks } = yearScale(real, mine, yearRangeOf({}).max);
  const at = (y: number) => ((y - from) / (to - from)) * 100;
  const left = Math.min(at(real), at(mine));
  return h('div', { class: 'd-ruler', 'aria-hidden': 'true', 'data-from': from, 'data-to': to }, h('b', { class: 'd-ruler-line' }),
    ...ticks.flatMap((y) => [h('b', { class: 'd-ruler-tick', style: `left:${at(y)}%` }), h('span', { class: 'd-ruler-year', style: `left:${at(y)}%` }, y)]),
    h('b', { class: 'd-ruler-gap', style: `left:${left}%;width:${Math.abs(at(real) - at(mine))}%` }),
    h('span', { class: 'd-ok d-ruler-real', style: `left:${at(real)}%` }, real), h('i', { class: 'd-real', style: `left:${at(real)}%` }),
    h('i', { class: 'd-mine', style: `left:${at(mine)}%` }), h('span', { class: 'd-ruler-you', style: `left:${at(mine)}%` }, `you · ${mine}`));
}

/** iPhones lay the keyboard over the page: lift Lock in by whatever it covers. */
function keepAboveKeyboard(foot: HTMLElement): () => void {
  const vv = typeof window === 'undefined' ? null : window.visualViewport;
  if (!vv) return () => undefined;
  const fit = () => {
    const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    foot.style.transform = covered > 80 ? `translateY(-${Math.round(covered)}px)` : '';
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); };
}
