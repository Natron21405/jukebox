import {
  CONFIG, gameSongList, NAME_TARGET_LABELS, blitzBoard, blitzClock, blitzGameStats, blitzLive, finalStandings, formatSeconds, liveSeg, nameTarget, normalizeSettings,
  ordinal, speedPaused, tiebreakRows, type BlitzReveal, type BlitzSuddenReveal, type GameSong, type PlayedSongInfo,
} from '../logic';
import { BlitzGame, finalShownOn, gamePhase, standing, suddenDeathContenders, winnerKey, winnerOf, type AnyBlitzReveal, type BlitzNextRound } from '../game';
import { startServerClock, type HostState, type PlayerRow, type PublicRoomState, type ServerClock } from '../net';
import { h, show, withTimeout } from './dom';
import { countdownWave, hostStage, icon, paintCountdownWave } from './kit';
import {
  audioOnPhones, artistGuess, betweenView, closedView, keepScroll, MODE_NAME, overView, pauseButton, pausedOverlay, playerChip, revealTier, revealTop,
  revealView, roomTag, stageNotice, stageTop, DECIDED_BY, nameList, type RevealEntry,
} from './hostScreens';
import { exhaustedPanel } from './songTools';
import { createHostTutorial } from './hostTutorial';
import { createAutoNext, pressNext } from './autoNext';
import { createRemovePlayer } from './hostRemove';
import type { HostGame, HostGameDeps } from './hostGame';
import { playSegmentWith } from './clipSegment';
import { paintSuddenClock, suddenExplainer, suddenPausedText, suddenRevealScreen as suddenRevealView } from './speedSudden';

/**
 * Blitz on the host screen: "Song 3 of 15 · Get ready" with a 3-second countdown while the clip loads everywhere, then
 * the clip plays from 1.5 s and a big points number slides from 1,000 to 500; each player's name lights up with their
 * time as they get it. No answers show until the reveal, which keeps Count it / Reject per guess. All state lives in
 * the room (game/blitz.ts), so a refresh carries on. Pause (top right, like the other games) freezes the song, the points
 * and the time left everywhere; its card has Resume and End game.
 *
 * Players level on points for 1st after the last song play sudden death, as in Snippet (ui/speedSudden.ts):
 * an explainer ("The song just plays. First to name it wins."), then one song among the tied players only.
 */
export function createHostBlitz(root: HTMLElement, deps: HostGameDeps): HostGame {
  const { session, player } = deps;
  const mode = 'blitz' as const;
  let game: BlitzGame | null = null;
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
  /** The clip the host is playing: `round|resume count` (a resume after Pause starts it again from where it stopped). */
  let playingRound = '';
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
  let stats: ReturnType<typeof blitzGameStats> | null = null;
  let statsKey = '';
  let songList: PlayedSongInfo[] | null = null; // the finished game's songs, for \"Songs played\"
  const tutorial = createHostTutorial(mode, session);
  const auto = createAutoNext(Date.now);
  const remover = createRemovePlayer(root, {
    remove: (id) => guarded(async () => { await (await ensureGame()).removePlayer(id); }),
    onOpen: () => auto.hold(), redraw: () => draw(),
  });
  // Live parts of the listening screen, repainted many times a second.
  let bigEl: HTMLElement | null = null;
  let subEl: HTMLElement | null = null;
  let waveEl: HTMLElement | null = null;
  let progressEl: HTMLElement | null = null;

  player.onError(() => { if (playingRound) { clipFailed = true; draw(); } });

  // ------------------------------------------------------------------ data
  async function ensureGame() {
    if (game) return game;
    clock ??= startServerClock(session);
    loading ??= (async () => {
      const songs = await deps.loadPool();
      pool = new Map(songs.map((s) => [s.id, s]));
      game = new BlitzGame({ session, pool: songs, rng: deps.rng ?? Math.random, now: serverNow });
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
    if (s.room.mode !== mode || s.room.status === 'lobby') { stopTick(); lastKey = ''; if (playingRound) { player.stop(); playingRound = ''; } return; }
    // New guesses: check them at once, so the phone hears "Got it" or "Not it" right away.
    const gk = s.guesses.map((g) => `${g.id}${g.verdict ?? '-'}`).join(',');
    if (gk !== guessKey) { guessKey = gk; void check(); paintLive(); }
    const live = blitzLive(s.round?.live);
    const key = `${s.room.status}|${s.room.game_no}|${s.round?.id ?? ''}|${s.round?.status ?? ''}|${live?.startAt ?? ''}|${speedPaused(s.round)}|${s.players.map((p) => `${p.id}${p.score}${p.connected ? 1 : 0}`).join(',')}|${JSON.stringify(s.room.settings.tutorial ?? null)}|${JSON.stringify(s.room.settings.suddenDeath ?? null)}|${String(s.room.settings.roundsPlayed ?? 0)}|${finalShownOn(s.room.settings)}`;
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
  /** Check new guesses and end the song when it is over. One at a time; a call while one runs is dropped (the next tick retries). */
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

  /** The big number: the countdown while getting ready, then the points on offer sliding from 1,000 to 500. */
  function paintLive() {
    if (!bigEl || !hs?.round || !pub) return;
    if (hs.round.kind === 'sudden_death') {
      paintSuddenClock({ big: bigEl, sub: subEl!, wave: waveEl }, pub.round?.id === hs.round.id ? pub.round.live : hs.round.live, serverNow());
      paintRoster();
      return;
    }
    const live = blitzLive(pub.round?.id === hs.round.id ? pub.round.live : hs.round.live);
    const c = blitzClock(live, serverNow());
    const seconds = live ? (live.endsAt - live.startAt) / 1000 : normalizeSettings(hs.room.settings).blitzSeconds;
    if (c.phase === 'ready') {
      bigEl.textContent = String(Math.max(1, Math.ceil(c.msToStart / 1000)));
      bigEl.dataset.phase = 'ready';
      subEl!.textContent = 'Get ready';
      paintCountdownWave(waveEl, seconds, seconds);
    } else if (c.phase === 'playing') {
      const pts = Math.round(CONFIG.blitz.maxPoints - (CONFIG.blitz.maxPoints - CONFIG.blitz.minPoints) * Math.min(1, c.elapsedMs / (seconds * 1000)));
      bigEl.textContent = pts.toLocaleString('en-US');
      bigEl.dataset.phase = 'playing';
      subEl!.textContent = `points for a right answer · ${Math.ceil(c.msLeft / 1000)} sec left`;
      paintCountdownWave(waveEl, c.msLeft / 1000, seconds);
    } else {
      bigEl.textContent = 'Time’s up';
      bigEl.dataset.phase = 'over';
      subEl!.textContent = '';
      paintCountdownWave(waveEl, 0, seconds);
    }
    paintRoster();
  }

  /** Each name lights up with its time (sudden death: place and time) as the player gets it; out of tries goes dim with "out". Never the answers. */
  function paintRoster() {
    if (!progressEl || !hs?.round || !pub) return;
    const roundId = hs.round.id;
    const contenders = hs.round.kind === 'sudden_death' ? suddenDeathContenders(hs.room.settings) : null;
    const guesses = pub.guesses.filter((g) => g.round_id === roundId);
    const players = hs.players;
    const here = game ? new Set(game.expectedIds(hs)) : new Set(players.filter((p) => p.connected).map((p) => p.id));
    const grid = root.querySelector('.bz-roster .pgrid');
    // Everyone stays on the list; the count is only of those playing (someone away is listed as away, never dropped).
    const shown = players.filter((p) => !contenders || contenders.includes(p.id));
    const playing = (p: { id: string }) => here.has(p.id) || guesses.some((g) => g.player_id === p.id);
    const rightTimes = guesses.filter((g) => g.verdict === 'right').map((g) => g.elapsed_ms ?? 0).sort((a, b) => a - b);
    const states = shown.map((p) => {
      const mine = guesses.filter((g) => g.player_id === p.id);
      const right = mine.find((g) => g.verdict === 'right');
      return { p, right, out: !right && mine.filter((g) => g.verdict === 'wrong').length >= CONFIG.blitz.maxTries };
    });
    progressEl.textContent = `${states.filter((x) => x.right).length} of ${shown.filter(playing).length} got it`;
    const sig = states.map((x) => `${x.p.id}:${x.p.name}:${x.right?.elapsed_ms ?? (x.out ? 'out' : playing(x.p) ? '' : 'away')}`).join('|');
    if (!grid || grid.getAttribute('data-sig') === sig) return;
    grid.setAttribute('data-sig', sig);
    grid.replaceChildren(...states.map(({ p, right, out }) => {
      const chip = playerChip(p, !!right, true, right
        ? h('span', { class: 'away-word bz-time', 'data-time': String(right.elapsed_ms ?? '') },
          contenders ? `${ordinal(rightTimes.indexOf(right.elapsed_ms ?? 0) + 1)} · ${formatSeconds(right.elapsed_ms ?? 0)}` : formatSeconds(right.elapsed_ms ?? 0))
        : out ? h('span', { class: 'away-word', 'data-out': '' }, 'Out') : playing(p) ? null : h('span', { class: 'away-word', 'data-away': '' }, 'away'));
      if (out) { chip.classList.add('bz-out'); chip.firstElementChild?.replaceWith(icon('miss', 28)); }
      return chip;
    }));
  }

  // ------------------------------------------------------------------ actions
  const next = () => guarded(async () => {
    const g = await ensureGame();
    const r: BlitzNextRound = await g.nextRound();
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
  /** Play this song's clip from 1.5 s at the song's start; when it really starts, tell the game (it re-stamps a late start). */
  function playClip(now = false) {
    const r = hs?.round;
    const live = blitzLive(r?.live);
    if (!r || !live) return;
    const url = pool.get(r.song_id)?.previewUrl;
    if (!url) { clipFailed = true; draw(); return; }
    needTap = false;
    const offset = clock ? clock.offset() : 0;
    const roundId = r.id;
    const key = playingRound;
    // Asked late (a reload or a resume mid-song), the segment starts further in and still stops at the song's end.
    playSegmentWith(player, {
      url, offsetSeconds: r.kind === 'sudden_death' ? CONFIG.speedSuddenDeath.clipStartSeconds : CONFIG.blitz.clipStartSeconds, startAt: now ? Date.now() : live.startAt - offset,
      lengthMs: now ? live.endsAt - Math.max(live.startAt, serverNow()) : live.endsAt - live.startAt,
    }).then((startedLocal) => {
      if (stopped || playingRound !== key) return;
      clipFailed = false;
      if (needTap) { needTap = false; draw(); }
      void game?.restamp(roundId, startedLocal + offset);
    }).catch((e: unknown) => {
      if (playingRound !== key) return;
      // Browsers block sound until the page has been tapped once. Offer a button rather than failing.
      if (e instanceof DOMException && e.name === 'NotAllowedError') needTap = true; else if (!(e instanceof DOMException && e.name === 'AbortError')) clipFailed = true;
      draw();
    });
  }

  // ------------------------------------------------------------------ screens
  const songsPlayed = (s: HostState) => (typeof s.room.settings.roundsPlayed === 'number' ? (s.room.settings.roundsPlayed as number) : 0);
  const songTag = (s: HostState) => {
    if (s.round?.kind === 'sudden_death' && gamePhase(s) !== 'between') return 'SUDDEN DEATH';
    const total = normalizeSettings(s.room.settings).blitzSongs;
    return `SONG ${Math.min(songsPlayed(s) + (gamePhase(s) === 'reveal' ? 0 : 1), total)} / ${total}`;
  };
  const alerts = () => [
    exhausted && h('div', { class: 'stage-alert exhausted' }, exhaustedPanel(exhausted.resetWouldHelp, () => void resetPlayed())),
    notice && stageNotice(notice),
  ];

  const what = (s: HostState) => NAME_TARGET_LABELS[nameTarget(s.room.settings)].toLowerCase();

  function betweenScreen(s: HostState) {
    if (suddenDeathContenders(s.room.settings).length > 0) {
      return suddenExplainer({
        s, mode, code: deps.code, what: what(s), busy, onNext: () => void next(),
        auto: auto.view(`sudden:${s.round?.id ?? ''}`, normalizeSettings(s.room.settings).autoAdvance, 'Tiebreaker'),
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
      sub: first ? `${st.blitzSongs} songs · ${st.blitzSeconds} seconds a song · name the ${what(s)}, fast` : '',
      buttonLabel: first ? 'Play first song' : 'Play next song',
    }, ...alerts());
  }

  /** The paused card's line: where the song stopped. */
  function pausedText(s: HostState) {
    if (s.round?.kind === 'sudden_death') return suddenPausedText(s.round.live, serverNow());
    const c = blitzClock(blitzLive(s.round?.live), serverNow());
    const at = c.phase === 'playing' ? ` at ${Math.ceil(c.msLeft / 1000)} sec` : '';
    return `Music, points and timer are stopped${at}. Answers already in are kept.`;
  }

  function listeningScreen(s: HostState) {
    const paused = speedPaused(s.round);
    const sudden = s.round?.kind === 'sudden_death';
    bigEl = h('div', { class: 'countdown-num bz-big', 'data-countdown': '', 'aria-live': 'off' });
    subEl = h('p', { class: 'bz-sub', 'data-points-label': '' });
    waveEl = countdownWave();
    progressEl = h('p', { class: 'locked-head', 'data-progress': '' });
    const trouble = needTap || clipFailed;
    const rest = sudden ? `${MODE_NAME[mode]} · first to name the ${what(s)} wins` : `${MODE_NAME[mode]} · name the ${what(s)}`;
    return hostStage({ class: 'listening blitz', 'data-stage': 'listening', ...(sudden ? { 'data-sudden': '' } : {}) },
      stageTop(songTag(s), rest, h('div', { class: 'tools' },
        pauseButton(() => void pause(true), busy || paused),
        h('button', { class: 'hbtn quiet', 'data-action': 'skip', onclick: () => void skip() }, icon('skip', 24), 'Skip'),
        roomTag(deps.code)), sudden),
      h('div', { class: 'timer-block bz-block', role: 'timer' },
        bigEl, subEl,
        trouble
          ? h('div', { class: 'clip-trouble' },
            needTap && h('button', { class: 'hbtn primary', 'data-action': 'play', onclick: () => { playingRound = clipKey(s); playClip(true); } }, icon('play', 26), 'Tap to play the song'),
            clipFailed && h('span', { class: 'msg', role: 'alert', 'data-clip': 'failed' }, 'The clip would not play.'),
            clipFailed && h('button', { class: 'hbtn primary', 'data-action': 'skip-failed', onclick: () => void skip() }, icon('skip', 26), 'Skip this song'))
          : waveEl,
        audioOnPhones(s) && !trouble && h('p', { class: 'on-phones', 'data-audio': 'phones' }, icon('phone', 26), 'Playing on everyone’s phones')),
      h('div', { class: 'roster bz-roster' }, progressEl, h('ul', { class: 'pgrid' })),
      ...alerts(), paused && pausedOverlay({
        secondsLeft: null, text: pausedText(s), busy, onResume: () => void pause(false), onEnd: () => void endGame(),
      }));
  }

  function closedScreen(s: HostState) {
    return closedView({ stageTag: songTag(s), stageRest: MODE_NAME[mode], code: deps.code, line: 'Counting up the scores…', onShow: () => void endNow() }, ...alerts());
  }

  /** The Answer cell: each typed guess with its mark and the host's one override control (Count it / Reject / Undo). */
  function answerCell(row: { guesses: BlitzReveal['rows'][number]['guesses'] } | undefined) {
    if (!row || row.guesses.length === 0) {
      return h('span', { class: 'c-artist bz-answers', 'data-mark': 'answer', 'data-ok': 'none' }, h('span', { class: 'typed none' }, 'No answer'));
    }
    return h('span', { class: `bz-answers${row.guesses.length > 1 ? ' two' : ''}`, 'data-mark': 'answer' },
      ...row.guesses.map((g) => {
        const ok = g.override ?? g.checker;
        return artistGuess({
          playerId: g.id, typed: g.text, hit: ok, override: g.override, set: override,
          attrs: { 'data-guess': g.id, 'data-ok': String(ok), 'data-try': String(g.tryNo) },
        });
      }));
  }

  function revealScreen(s: HostState) {
    const any = s.round!.reveal as AnyBlitzReveal;
    if (any.kind === 'sudden_death') return suddenRevealScreen(s, any);
    const rv = any;
    const rowsById = new Map(rv.rows.map((r) => [r.playerId, r]));
    const board = blitzBoard(s.players.map(standing));
    const tier = revealTier(board.length);
    const entries: RevealEntry[] = board.map((b) => {
      const r = rowsById.get(b.id);
      const pts = r?.points ?? 0;
      return {
        attrs: { 'data-player': b.name, 'data-rank': String(b.rank), 'data-total': String(b.total), 'data-round': String(pts) },
        rank: b.rank, name: b.name,
        guess: [r?.rightMs != null
          ? h('span', { class: 'c-guess bz-when', 'data-time': String(r.rightMs), 'data-order': String(r.order ?? '') },
            h('span', { class: 'bz-order' }, ordinal(r.order ?? 0)), ` ${formatSeconds(r.rightMs)}`)
          : h('span', { class: 'c-guess bz-when none' }, '—')],
        artist: answerCell(r),
        round: h('span', { class: `c-num c-round${pts > 0 ? '' : ' zero'}`, 'data-points': String(pts) }, pts > 0 ? `+${pts.toLocaleString('en-US')}` : '0'),
        total: h('span', { class: 'c-num c-total' }, tier === 'a' && h('span', { class: 'pc-label' }, 'Total '), b.total.toLocaleString('en-US')),
      };
    });
    const o = rv.outcome;
    const label = o.status === 'winner' ? 'Final results' : o.status === 'suddenDeath' ? 'Sudden death' : 'Next song';
    return revealView({
      code: deps.code, auto: auto.view(`reveal:${s.round!.id}`, normalizeSettings(s.room.settings).autoAdvance, label),
      stageClass: 'reveal-blitz', top: revealTop(rv.song, `Song ${rv.roundsPlayed} / ${rv.roundsTotal} · ${MODE_NAME[mode]}`, tier),
      entries, tier, label, busy, cols: ['#', 'Player', 'Time', 'Answer', 'Song', 'Total'],
      onNext: () => onRevealNext(o.status, s),
    }, ...alerts());
  }

  function onRevealNext(status: string, s: HostState) {
    if (status === 'winner') void finish();
    else if (status === 'suddenDeath') { suddenIntro = s.round!.id; draw(); } // the explainer before the tiebreak song
    else void next();
  }

  function suddenRevealScreen(s: HostState, rv: BlitzSuddenReveal) {
    return suddenRevealView({
      s, rv, mode, code: deps.code, busy, stageClass: 'reveal-blitz',
      auto: (label) => auto.view(`reveal:${s.round!.id}`, normalizeSettings(s.room.settings).autoAdvance, label),
      answerCell, onNext: () => onRevealNext(rv.outcome.status, s),
    }, ...alerts());
  }

  function overScreen(s: HostState) {
    const w = winnerOf(s.room.settings);
    const st = loadStats(s);
    // Final places: a full tie for 1st settled in sudden death puts the winner alone in 1st, the others by when they got it.
    const order = finalStandings('blitz', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score, hits: p.artist_hits })), winnerKey(w), tiebreakRows(s.round));
    const total = st?.songs ?? songsPlayed(s);
    const win = order[0] && w ? order[0] : null;
    const named = (id: string) => st?.players.get(id)?.named ?? null;
    const pts = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'pt' : 'pts'}`;
    // Each player's fastest right answer (a total would grow with every song named, so it says little).
    const fastOf = (id: string) => { const f = st?.players.get(id)?.fastestMs; return f === undefined || f === null ? '–' : formatSeconds(f); };
    // Average time over the songs they named (misses have no time, so they are left out).
    const avgOf = (id: string) => { const a = st?.players.get(id)?.avgMs; return a === undefined || a === null ? '–' : formatSeconds(a); };
    return overView({
      mode, code: deps.code, topRest: `${MODE_NAME[mode]} · ${total} songs`,
      winner: win ? {
        name: w!.decidedBy === 'tie' ? nameList(order.filter((r) => r.rank === 1).map((r) => r.name)) : win.name, score: `${win.total.toLocaleString('en-US')} ${win.total === 1 ? 'point' : 'points'}`,
        stats: named(win.id) === null ? '' : `${named(win.id)} of ${total} songs named`,
        decidedBy: DECIDED_BY[w!.decidedBy] ?? '',
      } : null,
      podium: order.slice(1, 3).map((r) => ({ place: r.rank, name: r.name, score: pts(r.total) })),
      cols: ['Fastest', 'Average', 'Total'],
      rows: order.map((r) => ({ id: r.id, name: r.name, rank: r.rank, total: r.total.toLocaleString('en-US'), a: st ? fastOf(r.id) : '', b: st ? avgOf(r.id) : '' })),
      winnerId: win?.id ?? null, busy, onLobby: () => deps.onLobby(), onAgain: () => void again(),
      songs: songList, gameKey: `${deps.code}|${s.room.game_no}`,
    }, ...alerts());
  }

  function loadStats(s: HostState) {
    const key = `${s.room.game_no}|${songsPlayed(s)}|${s.round?.id ?? ''}`;
    if (statsKey === key) return stats;
    statsKey = key; stats = null; songList = null;
    void session.rounds(s.room.game_no).then((rounds) => {
      if (statsKey !== key || stopped) return;
      songList = gameSongList(rounds.filter((r) => r.status === 'revealed').map((r) => r.reveal));
      stats = blitzGameStats(rounds.filter((r) => r.status === 'revealed').map((r) => r.reveal));
      draw();
    }).catch(() => { if (statsKey === key) statsKey = ''; });
    return null;
  }

  // ------------------------------------------------------------------ draw
  /** Which clip should sound: the round, and how often it was resumed (a re-stamp keeps the count, so it plays on). */
  const clipKey = (s: HostState) => `${s.round?.id ?? ''}|${liveSeg(s.round?.live)}`;

  function draw() {
    if (stopped || !hs || hs.room.mode !== mode) return;
    bigEl = null; subEl = null; waveEl = null; progressEl = null;
    const phase = gamePhase(hs);
    const live = blitzLive(hs.round?.live);
    const paused = speedPaused(hs.round);
    const key = clipKey(hs);
    // Sound on Phones: the host screen plays nothing (each phone plays its own clip). Pause stops it; Resume plays on.
    const hostSound = phase === 'listening' && !audioOnPhones(hs) && !!live && !paused && serverNow() < live.endsAt;
    if (playingRound && !(phase === 'listening' && !audioOnPhones(hs) && !paused && playingRound === key)) {
      player.stop(); playingRound = ''; needTap = false; clipFailed = false;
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
    remover.mount({ players: hs.players, allowed: phase === 'between' || phase === 'reveal' || (phase === 'listening' && speedPaused(hs.round)), busy, error: notice });
    paintLive();
    if (hostSound && hs.round && playingRound !== key) { playingRound = key; clipFailed = false; playClip(); }
  }

  return {
    onPublic,
    start,
    stop() { stopped = true; remover.stop(); clearTimeout(retryTimer); stopTick(); player.stop(); clock?.stop(); },
  };
}
