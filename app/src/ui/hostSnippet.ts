import {
  CONFIG, NAME_TARGET_LABELS, blitzClock, blitzLive, finalStandings, formatSeconds, liveSeg, nameTarget, normalizeSettings, ordinal,
  speedPaused, snippetBoard, snippetClock, snippetGameStats, snippetLive, suddenDeathBoard, tiebreakRows,
  type GameSong, type SnippetReveal, type SnippetRevealRow, type SnippetSuddenReveal, type SnippetSuddenRow,
} from '../logic';
import { SnippetGame, finalShownOn, gamePhase, suddenDeathContenders, winnerOf, type AnyReveal, type SnippetNextRound } from '../game';
import { startServerClock, type HostState, type PublicRoomState, type ServerClock } from '../net';
import { h, show, withTimeout } from './dom';
import { countdownWave, hostStage, icon, paintCountdownWave } from './kit';
import {
  audioOnPhones, artistGuess, betweenView, closedView, keepScroll, MODE_NAME, nameList, overView, pauseButton, pausedOverlay, playerChip, revealTier,
  revealTop, revealView, roomTag, stageNotice, stageTop, suddenDeathView, DECIDED_BY, type RevealEntry,
} from './hostScreens';
import { exhaustedPanel } from './songTools';
import { createHostTutorial } from './hostTutorial';
import { createAutoNext, pressNext } from './autoNext';
import type { HostGame, HostGameDeps } from './hostGame';
import { playSegmentWith } from './clipSegment';

/**
 * Snippet on the host screen. "Song 3 of 12 · Get ready" (3 s), then clip 1 (1 s) plays from 1.5 s into the preview;
 * a strip of four steps (1s · 3s · 5s · 10s with their points) shows where the song is. After each clip, a 6-second
 * answer window with a countdown; names light up with the clip they got it on. Then the next, longer clip from the same
 * start point, and so on, until everyone has it or the 10-second clip's window ends. The reveal keeps Count it / Reject.
 *
 * A tie for 1st plays sudden death: an explainer ("The song just plays. First to name it wins."), then one song on
 * Blitz rules among the tied players (the order they name it in settles their places). All state lives in the room
 * (game/snippet.ts), so a refresh carries on. Pause (top right, like the other games) freezes the clip and the answer
 * window everywhere; its card has Resume and End game. A clip cut off by Pause plays again from its start on Resume.
 */
export function createHostSnippet(root: HTMLElement, deps: HostGameDeps): HostGame {
  const { session, player } = deps;
  const mode = 'snippet' as const;
  let game: SnippetGame | null = null;
  let pool: Map<string, GameSong> = new Map();
  let clock: ServerClock | null = null;
  const serverNow = () => (clock ? clock.now() : Date.now());
  let hs: HostState | null = null;
  let pub: PublicRoomState | null = null;
  let stopped = false;
  let busy = false;
  let seq = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastKey = '';
  let guessKey = '';
  let notice = '';
  let exhausted: { resetWouldHelp: boolean } | null = null;
  /** The clip the host is playing: `round|stage` (sound on the host screen). */
  let playingKey = '';
  let ending = false;
  let needTap = false;
  let clipFailed = false;
  let tick: ReturnType<typeof setInterval> | undefined;
  let paintTimer: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  let loading: Promise<void> | null = null;
  let ackOver = false;
  /** The reveal whose "Sudden death" button was pressed: show the explainer, then play the tiebreak song. */
  let suddenIntro = '';
  let stats: ReturnType<typeof snippetGameStats> | null = null;
  let statsKey = '';
  const tutorial = createHostTutorial(mode, session);
  const auto = createAutoNext(Date.now);
  // Live parts of the listening screen, repainted many times a second.
  let bigEl: HTMLElement | null = null;
  let subEl: HTMLElement | null = null;
  let waveEl: HTMLElement | null = null;
  let progressEl: HTMLElement | null = null;
  let stripEl: HTMLElement | null = null;

  player.onError(() => { if (playingKey) { clipFailed = true; draw(); } });

  // ------------------------------------------------------------------ data
  async function ensureGame() {
    if (game) return game;
    clock ??= startServerClock(session);
    loading ??= (async () => {
      const songs = await deps.loadPool();
      pool = new Map(songs.map((s) => [s.id, s]));
      game = new SnippetGame({ session, pool: songs, rng: deps.rng ?? Math.random, now: serverNow });
    })();
    try { await loading; } finally { if (!game) loading = null; }
    return game!;
  }

  async function reload() {
    const mine = ++seq;
    const next = await session.state().catch(() => null);
    if (stopped || mine !== seq) return;
    if (!next) { retryLater(); return; }
    hs = next;
    draw();
  }

  function retryLater() {
    lastKey = '';
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (!stopped && pub) onPublic(pub); }, CONFIG.net.retrySeconds * 1000);
  }

  function onPublic(s: PublicRoomState) {
    pub = s;
    if (s.room.mode !== mode || s.room.status === 'lobby') { stopTick(); lastKey = ''; if (playingKey) { player.stop(); playingKey = ''; } return; }
    // New guesses: check them at once, so the phone hears "Got it" or "Not it" right away.
    const gk = s.guesses.map((g) => `${g.id}${g.verdict ?? '-'}`).join(',');
    if (gk !== guessKey) { guessKey = gk; void check(); paintLive(); }
    const live = s.round?.live as { startAt?: number; stage?: number } | null | undefined;
    const key = `${s.room.status}|${s.room.game_no}|${s.round?.id ?? ''}|${s.round?.status ?? ''}|${live?.stage ?? ''}|${live?.startAt ?? ''}|${speedPaused(s.round)}|${s.players.map((p) => `${p.id}${p.score}${p.connected ? 1 : 0}`).join(',')}|${JSON.stringify(s.room.settings.tutorial ?? null)}|${JSON.stringify(s.room.settings.suddenDeath ?? null)}|${String(s.room.settings.roundsPlayed ?? 0)}|${finalShownOn(s.room.settings)}`;
    if (key === lastKey) return;
    lastKey = key;
    void ensureGame().then(async () => { await reload(); startTick(); void check(); void repair(); })
      .catch(() => { notice = 'The song list could not be loaded. Trying again…'; draw(); retryLater(); });
  }

  const guarded = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    busy = true; notice = ''; exhausted = null;
    try { return await withTimeout(fn(), CONFIG.net.actionTimeoutSeconds * 1000); } catch { notice = 'That did not work. Check the connection and try again.'; return undefined; } finally { busy = false; await reload(); }
  };

  // ------------------------------------------------------------------ timers
  async function repair() {
    if (!game || stopped) return;
    try { if (await game.repairOutcome()) await reload(); } catch { retryLater(); }
  }
  /** Check new guesses, start the next clip or end the song. One at a time; a call while one runs is dropped (the next tick retries). */
  async function check() {
    if (!game || stopped || checking) return;
    checking = true;
    try { if (await game.check()) await reload(); } catch { /* the next tick tries again */ } finally { checking = false; }
  }
  function startTick() {
    if (tick) return;
    tick = setInterval(() => { void check(); const due = auto.due(); if (due && pressNext(root)) auto.done(due); }, CONFIG.host.tickMs);
    paintTimer = setInterval(paintLive, 50);
  }
  function stopTick() { clearInterval(tick); clearInterval(paintTimer); tick = undefined; paintTimer = undefined; }

  const freshLive = () => (pub?.round?.id === hs?.round?.id ? pub?.round?.live : hs?.round?.live);

  /** The big line: countdown before a clip, "Listen" while it plays, then the answer window's seconds. */
  function paintLive() {
    if (!bigEl || !hs?.round || !pub) return;
    if (hs.round.kind === 'sudden_death') { paintSudden(); return; }
    const live = snippetLive(freshLive());
    const c = snippetClock(live, serverNow());
    const pts = CONFIG.snippet.points[c.stage] ?? 0;
    if (stripEl) {
      for (const li of stripEl.querySelectorAll<HTMLElement>('[data-step]')) {
        const n = Number(li.dataset.step);
        li.classList.toggle('on', n === c.stage);
        li.classList.toggle('done', n < c.stage);
      }
      stripEl.dataset.stage = String(c.stage);
    }
    const secs = CONFIG.snippet.clipSeconds[c.stage] ?? 0;
    if (c.phase === 'ready') {
      bigEl.textContent = String(Math.max(1, Math.ceil(c.msToStart / 1000)));
      bigEl.dataset.phase = 'ready';
      subEl!.textContent = c.stage === 0 ? 'Get ready' : `Next clip: ${secs} seconds`;
      paintCountdownWave(waveEl, 1, 1);
    } else if (c.phase === 'clip') {
      bigEl.textContent = 'Listen';
      bigEl.dataset.phase = 'clip';
      subEl!.textContent = `${secs}-second clip · ${pts.toLocaleString('en-US')} points`;
      paintCountdownWave(waveEl, 1, 1);
    } else if (c.phase === 'window') {
      bigEl.textContent = String(Math.ceil(c.msLeft / 1000));
      bigEl.dataset.phase = 'window';
      subEl!.textContent = `seconds to answer · ${pts.toLocaleString('en-US')} points`;
      paintCountdownWave(waveEl, c.msLeft / 1000, CONFIG.snippet.windowSeconds);
    } else {
      bigEl.textContent = 'Time’s up';
      bigEl.dataset.phase = 'over';
      subEl!.textContent = '';
      paintCountdownWave(waveEl, 0, 1);
    }
    paintRoster(c.stage);
  }

  /** Sudden death: seconds left in the song, and the tied players lighting up in the order they get it. */
  function paintSudden() {
    const live = blitzLive(freshLive());
    const c = blitzClock(live, serverNow());
    const seconds = live ? (live.endsAt - live.startAt) / 1000 : CONFIG.snippet.suddenDeathSeconds;
    if (c.phase === 'ready') {
      bigEl!.textContent = String(Math.max(1, Math.ceil(c.msToStart / 1000)));
      bigEl!.dataset.phase = 'ready';
      subEl!.textContent = 'Get ready';
      paintCountdownWave(waveEl, seconds, seconds);
    } else if (c.phase === 'playing') {
      bigEl!.textContent = String(Math.ceil(c.msLeft / 1000));
      bigEl!.dataset.phase = 'playing';
      subEl!.textContent = 'seconds left · first to name it wins';
      paintCountdownWave(waveEl, c.msLeft / 1000, seconds);
    } else {
      bigEl!.textContent = 'Time’s up';
      bigEl!.dataset.phase = 'over';
      subEl!.textContent = '';
      paintCountdownWave(waveEl, 0, seconds);
    }
    paintRoster(0);
  }

  /** Each name lights up with the clip it got it on (sudden death: its place and time). Never the answers. */
  function paintRoster(stage: number) {
    if (!progressEl || !hs?.round || !pub) return;
    const roundId = hs.round.id;
    const sudden = hs.round.kind === 'sudden_death';
    const guesses = pub.guesses.filter((g) => g.round_id === roundId);
    const here = new Set(game ? game.expectedIds(hs) : hs.players.filter((p) => p.connected).map((p) => p.id));
    const contenders = sudden ? suddenDeathContenders(hs.room.settings) : null;
    const grid = root.querySelector('.sn-roster .pgrid');
    const shown = hs.players.filter((p) => (here.has(p.id) || guesses.some((g) => g.player_id === p.id)) && (!contenders || contenders.includes(p.id)));
    const rightTimes = guesses.filter((g) => g.verdict === 'right').map((g) => g.elapsed_ms ?? 0).sort((a, b) => a - b);
    const states = shown.map((p) => {
      const mine = guesses.filter((g) => g.player_id === p.id);
      const right = mine.find((g) => g.verdict === 'right');
      const now = mine.find((g) => g.stage === stage && g.verdict !== null);
      const out = sudden && !right && mine.filter((g) => g.verdict === 'wrong').length >= CONFIG.blitz.maxTries;
      return { p, right, now: sudden ? null : now?.verdict ?? null, out };
    });
    progressEl.textContent = `${states.filter((x) => x.right).length} of ${shown.length} got it`;
    const sig = states.map((x) => `${x.p.id}:${x.p.name}:${x.right ? `${x.right.stage}/${x.right.elapsed_ms}` : ''}:${x.now ?? ''}:${x.out}`).join('|');
    if (!grid || grid.getAttribute('data-sig') === sig) return;
    grid.setAttribute('data-sig', sig);
    grid.replaceChildren(...states.map(({ p, right, now, out }) => {
      const label = right
        ? h('span', { class: 'away-word sn-when', 'data-clip': String(right.stage) },
          sudden ? `${ordinal(rightTimes.indexOf(right.elapsed_ms ?? 0) + 1)} · ${formatSeconds(right.elapsed_ms ?? 0)}` : `${CONFIG.snippet.clipSeconds[right.stage]}s clip`)
        : out ? h('span', { class: 'away-word', 'data-out': '' }, 'Out')
          : now === 'wrong' ? h('span', { class: 'away-word', 'data-answered': 'wrong' }, 'Not it')
            : now === 'pass' ? h('span', { class: 'away-word', 'data-answered': 'pass' }, 'Pass') : null;
      const chip = playerChip(p, !!right, true, label);
      if (out) { chip.classList.add('bz-out'); chip.firstElementChild?.replaceWith(icon('miss', 28)); }
      return chip;
    }));
  }

  // ------------------------------------------------------------------ actions
  const next = () => guarded(async () => {
    const g = await ensureGame();
    const r: SnippetNextRound = await g.nextRound();
    if (r.status === 'exhausted') exhausted = { resetWouldHelp: r.resetWouldHelp };
    suddenIntro = '';
  });
  const skip = () => guarded(async () => { await game?.skipRound(); });
  const pause = (on: boolean) => guarded(async () => { await game?.setPaused(on); });
  // End game (from the paused card): close the room for everyone. Phones show "The host ended the game".
  async function endGame() {
    if (busy || ending) return;
    ending = true; busy = true; notice = '';
    try {
      await withTimeout(session.deleteRoom(true), CONFIG.net.actionTimeoutSeconds * 1000);
      stopped = true; stopTick(); player.stop();
      deps.onEnded?.();
    } catch {
      notice = 'That did not work. Check the connection and try again.';
      draw();
    } finally { busy = false; ending = false; }
  }
  const endNow = () => guarded(async () => { await game?.endRound(); });
  const override = (guessId: string, v: boolean | null) => guarded(async () => { await game?.setGuessOverride(guessId, v); });
  const resetPlayed = () => guarded(async () => { await session.resetPlayed(); });
  const finish = () => guarded(async () => {
    await (await ensureGame()).repairOutcome();
    ackOver = true;
    await session.updateRoom({ settings: { finalShown: true } }).catch(() => undefined);
  });
  const again = () => guarded(async () => { await (await ensureGame()).playAgain(); await session.updateRoom({ settings: { tutorial: null } }); ackOver = false; });

  async function start() {
    const g = await ensureGame();
    await g.playAgain();
    await session.updateRoom({ settings: { tutorial: deps.tutorial === false ? null : { step: 0 } } });
    ackOver = false;
    await reload();
  }

  // ------------------------------------------------------------------ audio (Sound: Host screen)
  /** The clip to play now: this stage's clip (or the sudden-death song) from 1.5 s, at its start, for its length. */
  function clipPlan() {
    const r = hs?.round;
    if (!r) return null;
    if (r.kind === 'sudden_death') {
      const live = blitzLive(freshLive());
      return live ? { key: `${r.id}|sd|${liveSeg(live)}`, stage: 0, startAt: live.startAt, endAt: live.endsAt } : null;
    }
    const live = snippetLive(freshLive());
    return live ? { key: `${r.id}|${live.stage}|${liveSeg(live)}`, stage: live.stage, startAt: live.startAt, endAt: live.clipEndsAt } : null;
  }

  function playClip(now = false) {
    const r = hs?.round;
    const plan = clipPlan();
    if (!r || !plan) return;
    const url = pool.get(r.song_id)?.previewUrl;
    if (!url) { clipFailed = true; draw(); return; }
    needTap = false;
    const offset = clock ? clock.offset() : 0;
    const key = plan.key;
    const startAt = now ? Date.now() : plan.startAt - offset;
    playSegmentWith(player, {
      url, offsetSeconds: r.kind === 'sudden_death' ? CONFIG.snippet.suddenDeathClipStartSeconds : CONFIG.snippet.clipStartSeconds,
      startAt, lengthMs: plan.endAt - Math.max(plan.startAt, now ? serverNow() : plan.startAt),
    }).then((startedLocal) => {
      if (stopped || playingKey !== key) return;
      clipFailed = false;
      if (needTap) { needTap = false; draw(); }
      void game?.restamp(r.id, plan.stage, startedLocal + offset);
    }).catch((e: unknown) => {
      if (playingKey !== key) return;
      // Browsers block sound until the page has been tapped once. Offer a button rather than failing.
      if (e instanceof DOMException && e.name === 'NotAllowedError') needTap = true; else if (!(e instanceof DOMException && e.name === 'AbortError')) clipFailed = true;
      draw();
    });
  }

  // ------------------------------------------------------------------ screens
  const songsPlayed = (s: HostState) => (typeof s.room.settings.roundsPlayed === 'number' ? (s.room.settings.roundsPlayed as number) : 0);
  const songTag = (s: HostState) => {
    if (s.round?.kind === 'sudden_death' && gamePhase(s) !== 'between') return 'SUDDEN DEATH';
    const total = normalizeSettings(s.room.settings).snippetSongs;
    return `SONG ${Math.min(songsPlayed(s) + (gamePhase(s) === 'reveal' ? 0 : 1), total)} / ${total}`;
  };
  const what = (s: HostState) => NAME_TARGET_LABELS[nameTarget(s.room.settings)].toLowerCase();
  const alerts = () => [
    exhausted && h('div', { class: 'stage-alert exhausted' }, exhaustedPanel(exhausted.resetWouldHelp, () => void resetPlayed())),
    notice && stageNotice(notice),
  ];

  function betweenScreen(s: HostState) {
    const contenders = suddenDeathContenders(s.room.settings);
    if (contenders.length > 0) {
      const tied = s.players.filter((p) => contenders.includes(p.id));
      const more = tied.length > 2 ? '\nThe others keep going: the order you get it in decides the next places.' : '';
      return suddenDeathView({
        auto: auto.view(`sudden:${s.round?.id ?? ''}`, normalizeSettings(s.room.settings).autoAdvance, 'Tiebreaker'),
        mode, code: deps.code, busy, onNext: () => void next(),
        contenders: tied.map((p) => ({ name: p.name, stat: `${p.score.toLocaleString('en-US')} pts` })),
        rule: `Sudden death! The song just plays. First to name the ${what(s)} wins.\nOnly ${nameList(tied.map((p) => p.name))} answer, ${CONFIG.blitz.maxTries} tries each.${more}`,
      }, ...alerts());
    }
    const first = songsPlayed(s) === 0;
    const st = normalizeSettings(s.room.settings);
    if (first) {
      const tut = tutorial.view({ settings: s.room.settings, code: deps.code, busy, onPlay: () => void next() });
      if (tut) { for (const a of alerts()) if (a) tut.append(a); return tut; }
    }
    return betweenView({
      stageTag: songTag(s), stageRest: MODE_NAME[mode], code: deps.code, players: s.players, busy, onNext: () => void next(),
      line: first ? 'Everyone ready? Phones out.' : 'Next song coming up',
      sub: first ? `${st.snippetSongs} songs · the clip grows: ${CONFIG.snippet.clipSeconds.map((x) => `${x}s`).join(', ')} · name the ${what(s)}` : '',
      buttonLabel: first ? 'Play first song' : 'Play next song',
    }, ...alerts());
  }

  /** The four steps: 1s · 3s · 5s · 10s, each with its points; the current one lit. */
  function strip() {
    return h('ol', { class: 'sn-strip', 'aria-label': 'Clip lengths and points', 'data-strip': '' },
      ...CONFIG.snippet.clipSeconds.map((secs, i) => h('li', { class: 'sn-step', 'data-step': String(i) },
        h('span', { class: 'sn-secs' }, `${secs}s`),
        h('span', { class: 'sn-pts' }, (CONFIG.snippet.points[i] ?? 0).toLocaleString('en-US')))));
  }

  /** The paused card's line. */
  function pausedText(s: HostState) {
    if (s.round?.kind === 'sudden_death') {
      const c = blitzClock(blitzLive(s.round.live), serverNow());
      return `Music and timer are stopped${c.phase === 'playing' ? ` at ${Math.ceil(c.msLeft / 1000)} sec` : ''}. Answers already in are kept.`;
    }
    const c = snippetClock(snippetLive(s.round?.live), serverNow());
    return c.phase === 'clip'
      ? 'Music and timer are stopped. This clip plays again from its start when you resume. Answers already in are kept.'
      : `Music and timer are stopped${c.phase === 'window' ? ` at ${Math.ceil(c.msLeft / 1000)} sec` : ''}. Answers already in are kept.`;
  }

  function listeningScreen(s: HostState) {
    const paused = speedPaused(s.round);
    const sudden = s.round?.kind === 'sudden_death';
    bigEl = h('div', { class: 'countdown-num bz-big sn-big', 'data-countdown': '', 'aria-live': 'off' });
    subEl = h('p', { class: 'bz-sub', 'data-points-label': '' });
    waveEl = countdownWave();
    progressEl = h('p', { class: 'locked-head', 'data-progress': '' });
    stripEl = sudden ? null : strip();
    const trouble = needTap || clipFailed;
    const rest = sudden ? `${MODE_NAME[mode]} · first to name the ${what(s)} wins` : `${MODE_NAME[mode]} · name the ${what(s)}`;
    return hostStage({ class: `listening blitz snippet${sudden ? ' sn-sudden' : ''}`, 'data-stage': 'listening', ...(sudden ? { 'data-sudden': '' } : {}) },
      stageTop(songTag(s), rest, h('div', { class: 'tools' },
        pauseButton(() => void pause(true), busy || paused),
        h('button', { class: 'hbtn quiet', 'data-action': 'skip', onclick: () => void skip() }, icon('skip', 24), 'Skip'),
        roomTag(deps.code)), sudden),
      h('div', { class: 'timer-block bz-block sn-block', role: 'timer' },
        stripEl, bigEl, subEl,
        trouble
          ? h('div', { class: 'clip-trouble' },
            needTap && h('button', { class: 'hbtn primary', 'data-action': 'play', onclick: () => { playingKey = clipPlan()?.key ?? ''; playClip(true); } }, icon('play', 26), 'Tap to play the clip'),
            clipFailed && h('span', { class: 'msg', role: 'alert', 'data-clip': 'failed' }, 'The clip would not play.'),
            clipFailed && h('button', { class: 'hbtn primary', 'data-action': 'skip-failed', onclick: () => void skip() }, icon('skip', 26), 'Skip this song'))
          : waveEl,
        audioOnPhones(s) && !trouble && h('p', { class: 'on-phones', 'data-audio': 'phones' }, icon('phone', 26), 'Playing on everyone’s phones')),
      h('div', { class: 'roster bz-roster sn-roster' }, progressEl, h('ul', { class: 'pgrid' })),
      ...alerts(), paused && pausedOverlay({
        secondsLeft: null, text: pausedText(s), busy, onResume: () => void pause(false), onEnd: () => void endGame(),
      }));
  }

  function closedScreen(s: HostState) {
    return closedView({ stageTag: songTag(s), stageRest: MODE_NAME[mode], code: deps.code, line: 'Counting up the scores…', onShow: () => void endNow() }, ...alerts());
  }

  /** The Answer cell: each typed guess with its mark and the host's one override control (Count it / Reject / Undo). */
  function answerCell(guesses: ReadonlyArray<{ id: string; text: string; checker: boolean; override: boolean | null }>, tag: (i: number) => Record<string, string>) {
    if (guesses.length === 0) {
      return h('span', { class: 'c-artist bz-answers', 'data-mark': 'answer', 'data-ok': 'none' }, h('span', { class: 'typed none' }, 'No answer'));
    }
    return h('span', { class: `bz-answers${guesses.length > 1 ? ' two' : ''}${guesses.length > 2 ? ' many' : ''}`, 'data-mark': 'answer' },
      ...guesses.map((g, i) => {
        const ok = g.override ?? g.checker;
        return artistGuess({ playerId: g.id, typed: g.text, hit: ok, override: g.override, set: override, attrs: { 'data-guess': g.id, 'data-ok': String(ok), ...tag(i) } });
      }));
  }

  function revealScreen(s: HostState) {
    const rv = s.round!.reveal as AnyReveal;
    if (rv.kind === 'sudden_death') return suddenRevealScreen(s, rv);
    const rowsById = new Map(rv.rows.map((r) => [r.playerId, r]));
    const board = snippetBoard(s.players);
    const tier = revealTier(board.length);
    const entries: RevealEntry[] = board.map((b) => {
      const r: SnippetRevealRow | undefined = rowsById.get(b.id);
      const pts = r?.points ?? 0;
      return {
        attrs: { 'data-player': b.name, 'data-rank': String(b.rank), 'data-total': String(b.total), 'data-round': String(pts) },
        rank: b.rank, name: b.name,
        guess: [r?.stage != null
          ? h('span', { class: 'c-guess bz-when sn-clip', 'data-clip': String(r.stage) }, `${CONFIG.snippet.clipSeconds[r.stage]}s clip`)
          : h('span', { class: 'c-guess bz-when none', 'data-clip': '' }, r && r.guesses.length === 0 && r.passes.length > 0 ? 'Passed' : '—')],
        artist: answerCell(r?.guesses ?? [], (i) => ({ 'data-stage': String(r!.guesses[i].stage) })),
        round: h('span', { class: `c-num c-round${pts > 0 ? '' : ' zero'}`, 'data-points': String(pts) }, pts > 0 ? `+${pts.toLocaleString('en-US')}` : '0'),
        total: h('span', { class: 'c-num c-total' }, tier === 'a' && h('span', { class: 'pc-label' }, 'Total '), b.total.toLocaleString('en-US')),
      };
    });
    const o = rv.outcome;
    const label = o.status === 'winner' ? 'Final results' : o.status === 'suddenDeath' ? 'Sudden death' : 'Next song';
    return revealView({
      code: deps.code, auto: auto.view(`reveal:${s.round!.id}`, normalizeSettings(s.room.settings).autoAdvance, label),
      stageClass: 'reveal-blitz reveal-snippet', top: revealTop(rv.song, `Song ${rv.roundsPlayed} / ${rv.roundsTotal} · ${MODE_NAME[mode]}`, tier),
      entries, tier, label, busy, cols: ['#', 'Player', 'Clip', 'Answer', 'Song', 'Total'],
      onNext: () => onRevealNext(o.status, s),
    }, ...alerts());
  }

  function onRevealNext(status: string, s: HostState) {
    if (status === 'winner') void finish();
    else if (status === 'suddenDeath') { suddenIntro = s.round!.id; draw(); } // the explainer before the tiebreak song
    else void next();
  }

  function suddenRevealScreen(s: HostState, rv: SnippetSuddenReveal) {
    const rowsById = new Map<string, SnippetSuddenRow>(rv.rows.map((r) => [r.playerId, r]));
    const people = s.players.filter((p) => rowsById.has(p.id));
    const board = suddenDeathBoard('snippet', people.map((p) => ({ id: p.id, name: p.name, total: p.score })), rv.rows.map((r) => ({ playerId: r.playerId, distance: r.distance })));
    const tier = revealTier(board.length);
    const entries: RevealEntry[] = board.map((b) => {
      const r = rowsById.get(b.id);
      return {
        attrs: { 'data-player': b.name, 'data-rank': String(b.rank), 'data-total': String(b.total), 'data-round': '0' },
        rank: b.rank, name: b.name,
        guess: [r?.rightMs != null
          ? h('span', { class: 'c-guess bz-when', 'data-time': String(r.rightMs), 'data-order': String(r.order ?? '') },
            h('span', { class: 'bz-order' }, ordinal(r.order ?? 0)), ` ${formatSeconds(r.rightMs)}`)
          : h('span', { class: 'c-guess bz-when none' }, '—')],
        artist: answerCell(r?.guesses ?? [], (i) => ({ 'data-try': String(r!.guesses[i].tryNo) })),
        round: h('span', { class: 'c-num c-round zero' }, '—'),
        total: h('span', { class: 'c-num c-total' }, tier === 'a' && h('span', { class: 'pc-label' }, 'Total '), b.total.toLocaleString('en-US')),
      };
    });
    const o = rv.outcome;
    const label = o.status === 'winner' ? 'Final results' : 'Sudden death';
    return revealView({
      code: deps.code, auto: auto.view(`reveal:${s.round!.id}`, normalizeSettings(s.room.settings).autoAdvance, label),
      stageClass: 'reveal-blitz reveal-snippet', top: revealTop(rv.song, `Sudden death · ${MODE_NAME[mode]}`, tier),
      entries, tier, label, busy, cols: ['#', 'Player', 'Time', 'Answer', 'Song', 'Total'], attrs: { 'data-sudden': '' },
      onNext: () => onRevealNext(o.status, s),
    }, ...alerts());
  }

  function overScreen(s: HostState) {
    const w = winnerOf(s.room.settings);
    const st = loadStats(s);
    // Final places: a tie for 1st settled in sudden death puts the winner alone in 1st, the others by when they got it.
    const order = finalStandings('snippet', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score })), w?.winnerId ?? null, tiebreakRows(s.round));
    const total = st?.songs ?? songsPlayed(s);
    const win = order[0] && w ? order[0] : null;
    const named = (id: string) => st?.players.get(id)?.named ?? null;
    const best = (id: string) => st?.players.get(id)?.bestStage ?? null;
    const pts = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'pt' : 'pts'}`;
    const winBest = win ? best(win.id) : null;
    return overView({
      mode, code: deps.code, topRest: `${MODE_NAME[mode]} · ${total} songs`,
      winner: win ? {
        name: win.name, score: `${win.total.toLocaleString('en-US')} ${win.total === 1 ? 'point' : 'points'}`,
        stats: named(win.id) === null ? '' : `${named(win.id)} of ${total} songs named${winBest !== null ? ` · best: the ${CONFIG.snippet.clipSeconds[winBest]}s clip` : ''}`,
        decidedBy: DECIDED_BY[w!.decidedBy] ?? '',
      } : null,
      podium: order.slice(1, 3).map((r) => ({ place: r.rank, name: r.name, score: pts(r.total) })),
      cols: ['Named', 'Total'],
      rows: order.map((r) => ({ id: r.id, name: r.name, rank: r.rank, total: r.total.toLocaleString('en-US'), a: '', b: named(r.id) === null ? '' : `${named(r.id)}/${total}` })),
      winnerId: win?.id ?? null, busy, onLobby: () => deps.onLobby(), onAgain: () => void again(),
    }, ...alerts());
  }

  function loadStats(s: HostState) {
    const key = `${s.room.game_no}|${songsPlayed(s)}|${s.round?.id ?? ''}`;
    if (statsKey === key) return stats;
    statsKey = key; stats = null;
    void session.rounds(s.room.game_no).then((rounds) => {
      if (statsKey !== key || stopped) return;
      stats = snippetGameStats(rounds.filter((r) => r.status === 'revealed').map((r) => r.reveal));
      draw();
    }).catch(() => { if (statsKey === key) statsKey = ''; });
    return null;
  }

  // ------------------------------------------------------------------ draw
  function draw() {
    if (stopped || !hs || hs.room.mode !== mode) return;
    bigEl = null; subEl = null; waveEl = null; progressEl = null; stripEl = null;
    const phase = gamePhase(hs);
    const paused = speedPaused(hs.round);
    const plan = phase === 'listening' && !paused ? clipPlan() : null;
    // Sound on Phones: the host screen plays nothing (each phone plays its own clip). Pause stops it.
    const hostSound = !!plan && !audioOnPhones(hs) && serverNow() < plan.endAt;
    if (playingKey && !(phase === 'listening' && !audioOnPhones(hs) && plan && (plan.key === playingKey || hostSound))) {
      player.stop(); playingKey = ''; needTap = false; clipFailed = false;
    }
    if (phase !== 'listening') { needTap = false; clipFailed = false; }
    let node: Node;
    switch (phase) {
      case 'over': node = !ackOver && !finalShownOn(hs.room.settings) && hs.round?.status === 'revealed' && hs.round.reveal ? revealScreen(hs) : overScreen(hs); break;
      case 'reveal': node = suddenIntro === hs.round?.id ? betweenScreen(hs) : revealScreen(hs); break;
      case 'listening': node = listeningScreen(hs); break;
      case 'closed': node = closedScreen(hs); break;
      default: node = betweenScreen(hs);
    }
    keepScroll(root, () => show(root, node));
    paintLive();
    if (hostSound && plan && playingKey !== plan.key) { playingKey = plan.key; clipFailed = false; playClip(); }
  }

  return {
    onPublic,
    start,
    stop() { stopped = true; clearTimeout(retryTimer); stopTick(); player.stop(); clock?.stop(); },
  };
}
