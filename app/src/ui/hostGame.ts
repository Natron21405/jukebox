import {
  CONFIG, gameSongList, finalStandings, gameStats, isPaused, normalizeSettings, timeLeftMs, rankBoard, statsFor, suddenDeathBoard, tiebreakRows, type GameSong, type PlayedSongInfo, type GameStats, type RevealRow,
} from '../logic';
import {
  ClosestYearGame, finalShownOn, gamePhase, suddenDeathContenders, winnerKey, winnerOf, type ClosestYearReveal, type NextRound,
} from '../game';
import type { HostSession, HostState, PlayerRow, PublicRoomState } from '../net';
import { h, show, withTimeout } from './dom';
import { icon, paintCountdownWave, resultMark, yearResult } from './kit';
import {
  audioOnPhones, MODE_NAME, betweenView, artistGuess, revealTier, type RevealEntry, closedView, keepScroll, listeningParts, listeningView, nameList, overView, revealTop, revealView,
  pauseButton, pausedOverlay, roundSeconds, stageNotice, suddenDeathView, tableHead, DECIDED_BY,
} from './hostScreens';
import { exhaustedPanel } from './songTools';
import { createHostTutorial } from './hostTutorial';
import { tutorialStep } from './tutorial';
import { createAutoNext, pressNext } from './autoNext';
import { createRemovePlayer } from './hostRemove';
import { noteAttrs } from './answerBlock';
import { playSegmentOn, type SegmentHandle, type SegmentRequest } from './clipSegment';

/** The bit of an audio element the host needs, so tests can swap in a fake. Clips are streamed, never saved. */
export interface ClipPlayer {
  play(url: string): Promise<void>;
  stop(): void;
  /** Pause where it is (host Pause); `resume` plays on from the same spot. Optional so simple test players still fit. */
  pause?(): void;
  resume?(): Promise<void>;
  /** Called when the clip cannot be loaded or played. */
  onError(fn: () => void): void;
  /**
   * Speed games: play a segment of the clip (offset, start time, length; see clipSegment.ts). Resolves with the local
   * time the audio really started. Optional: without it, playSegmentWith falls back to play().
   */
  playSegment?(req: SegmentRequest): Promise<number>;
}
export function htmlClipPlayer(): ClipPlayer {
  const a = new Audio();
  a.preload = 'auto';
  let fail: () => void = () => undefined;
  let seg: SegmentHandle | null = null;
  a.addEventListener('error', () => fail());
  return {
    async play(url) { seg?.cancel(); seg = null; if (a.src !== url) a.src = url; a.currentTime = 0; await a.play(); },
    playSegment(req) { seg?.cancel(); seg = playSegmentOn(a, req); return seg.started; },
    stop() { seg?.cancel(); seg = null; a.pause(); },
    pause() { a.pause(); },
    async resume() { await a.play(); },
    onError(fn) { fail = fn; },
  };
}

export interface HostGameDeps {
  session: HostSession;
  /** Loads the song pool (songs.json). Called once, when the game starts. */
  loadPool: () => Promise<GameSong[]>;
  player: ClipPlayer;
  rng?: () => number;
  now?: () => number;
  /** The room code, shown on the game screens ("Room KQRT"). */
  code: string;
  /** Back to the lobby. */
  onLobby: () => void;
  /** The host ended the game from the paused card (the room is gone). */
  onEnded?: () => void;
  /** Lobby Start runs the shared How to play first (off: straight to "Everyone ready?"). */
  tutorial?: boolean;
}
export interface HostGame {
  /** Feed every public room update. */
  onPublic(s: PublicRoomState): void;
  /** Start a game in this room (from the lobby Start button). */
  start(): Promise<void>;
  stop(): void;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * Closest Year on the host screen: plays the clip, runs the countdown, ends the round when everyone has locked in or
 * time is up, then shows the reveal and the scoreboard. All state lives in the room, so a refresh picks up where it was.
 */
export function createHostGame(root: HTMLElement, deps: HostGameDeps): HostGame {
  const { session, player } = deps;
  const now = deps.now ?? Date.now;
  let game: ClosestYearGame | null = null;
  let pool: Map<string, GameSong> = new Map();
  let hs: HostState | null = null;
  let pub: PublicRoomState | null = null;
  let stopped = false;
  let busy = false;
  let seq = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastKey = '';
  let notice = '';
  let exhausted: { resetWouldHelp: boolean } | null = null;
  let playingRound = '';
  let needTap = false;
  let clipFailed = false;
  let clipPaused = false; // the host paused this round's clip; Resume carries on from the same spot
  let ending = false;
  let tick: ReturnType<typeof setInterval> | undefined;
  let countdownEl: HTMLElement | null = null;
  let progressEl: HTMLElement | null = null;
  let waveEl: HTMLElement | null = null;
  let stats: GameStats | null = null;
  let suddenIntro = ''; // the reveal whose "Sudden death" button was pressed: show the tie screen, then play the tiebreak
  const tutorial = createHostTutorial('closest_year', session); // the shared How to play after lobby Start
  const auto = createAutoNext(now); // auto-advance countdown on the reveal and the tie screen (off unless set up)
  const remover = createRemovePlayer(root, {
    remove: (id) => guarded(async () => { await (await ensureGame()).removePlayer(id); }),
    onOpen: () => auto.hold(), redraw: () => draw(),
  });
  let statsKey = '';
  let songList: PlayedSongInfo[] | null = null; // the finished game's songs, for \"Songs played\"
  let loading: Promise<void> | null = null;
  let ackOver = false; // the host has looked at the last round's answer and moved on to the final results

  player.onError(() => { clipFailed = true; draw(); });

  // ------------------------------------------------------------------ data
  async function ensureGame() {
    if (game) return game;
    loading ??= (async () => {
      const songs = await deps.loadPool();
      pool = new Map(songs.map((s) => [s.id, s]));
      game = new ClosestYearGame({ session, pool: songs, rng: deps.rng ?? Math.random, now });
    })();
    try { await loading; } finally { if (!game) loading = null; }
    return game!;
  }

  async function reload() {
    const mine = ++seq;
    const next = await session.state().catch(() => null);
    if (stopped || mine !== seq) return;
    if (!next) { retryLater(); return; } // never stay on an old screen because one read failed
    hs = next;
    draw();
  }

  /** A read failed: forget what we last drew so the same room state is handled again shortly. */
  function retryLater() {
    lastKey = '';
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (!stopped && pub) onPublic(pub); }, CONFIG.net.retrySeconds * 1000);
  }

  function onPublic(s: PublicRoomState) {
    pub = s;
    if (s.room.mode !== 'closest_year' || s.room.status === 'lobby') { stopTick(); lastKey = ''; return; }
    const key = `${s.room.status}|${s.room.game_no}|${s.round?.id ?? ''}|${s.round?.status ?? ''}|${s.round?.ends_at ?? ''}|${s.round?.paused_remaining_ms ?? ''}|${s.locked.length}|${s.players.map((p) => `${p.score}${p.connected ? 1 : 0}`).join(',')}|${tutorialStep(s.room.settings) ?? ''}`;
    if (key === lastKey) return;
    lastKey = key;
    void ensureGame().then(async () => { await reload(); startTick(); void autoEnd(); void repair(); }).catch(() => { notice = 'The song list could not be loaded. Trying again…'; draw(); retryLater(); });
  }

  const guarded = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    busy = true; notice = ''; exhausted = null;
    try { return await withTimeout(fn(), CONFIG.net.actionTimeoutSeconds * 1000); } catch { notice = 'That did not work. Check the connection and try again.'; return undefined; } finally { busy = false; await reload(); }
  };

  // ------------------------------------------------------------------ timers
  /** The reveal says winner (or sudden death) but the room never got the matching outcome: write it so the game can finish. */
  async function repair() {
    if (!game || stopped) return;
    try { if (await game.repairOutcome()) await reload(); } catch { retryLater(); }
  }
  async function autoEnd() {
    if (!game || stopped) return;
    try { if (await game.checkAutoEnd(fresher)) await reload(); } catch { /* try again on the next tick */ }
  }
  /**
   * Every tick reads the room anyway (checkAutoEnd). If that read shows a different set of locks for the round on
   * screen (a player took theirs back with Change answer, and the event never arrived), draw from it.
   */
  function fresher(s: HostState) {
    if (stopped || !hs || !s.round || s.round.id !== hs.round?.id || gamePhase(s) !== 'listening') return;
    const ids = (x: HostState) => [...x.locked_player_ids].sort().join(',');
    if (ids(s) === ids(hs) && isPaused(s.round) === isPaused(hs.round)) return;
    seq++; // a reload already in flight is older than this read
    hs = s;
    draw();
  }
  function startTick() {
    if (tick) return;
    tick = setInterval(() => { paintTimers(); void autoEnd(); const due = auto.due(); if (due && pressNext(root)) auto.done(due); }, CONFIG.host.tickMs);
  }
  function stopTick() { clearInterval(tick); tick = undefined; }

  function secondsLeft(): number | null {
    const ms = timeLeftMs(hs?.round, now());
    return ms === null ? null : Math.ceil(ms / 1000);
  }
  function paintTimers() {
    const left = secondsLeft();
    if (countdownEl) {
      countdownEl.textContent = left === null ? '' : String(left);
      countdownEl.setAttribute('aria-label', left === null ? '' : `${left} seconds left`);
    }
    paintCountdownWave(waveEl, left, roundSeconds(hs));
    if (progressEl && hs) { const p = game ? game.progress(hs) : ClosestYearGame.progress(hs); progressEl.textContent = `${p.locked} of ${p.expected} locked in`; }
  }

  // ------------------------------------------------------------------ actions
  const next = () => guarded(async () => {
    const g = await ensureGame();
    const r: NextRound = await g.nextRound();
    if (r.status === 'exhausted') exhausted = { resetWouldHelp: r.resetWouldHelp };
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
  const override = (playerId: string, v: boolean | null) => guarded(async () => { await game?.setArtistOverride(playerId, v); });
  const resetPlayed = () => guarded(async () => { await session.resetPlayed(); });
  // "Final results": make sure the room really is over (repairing a missing outcome), show the winner screen, and tell
  // the phones (settings.finalShown), which hold the winner back until now. A failed write never blocks the host.
  const finish = () => guarded(async () => {
    await (await ensureGame()).repairOutcome();
    ackOver = true;
    await session.updateRoom({ settings: { finalShown: true } }).catch(() => undefined);
  });
  const again = () => guarded(async () => { await (await ensureGame()).playAgain(); await session.updateRoom({ settings: { tutorial: null } }); ackOver = false; }); // same group: no tutorial again. Only after it worked, so a failed try stays on the winner screen

  // Start always means a brand-new game: clear the old rounds, scores and results first, so a finished game can never come back.
  async function start() {
    const g = await ensureGame();
    await g.playAgain();
    await session.updateRoom({ settings: { tutorial: deps.tutorial === false ? null : { step: 0 } } }); // lobby Start: everyone goes through How to play together
    ackOver = false;
    await reload();
  }

  // ------------------------------------------------------------------ audio
  function playClip() {
    const r = hs?.round;
    if (!r) return;
    const url = pool.get(r.song_id)?.previewUrl;
    if (!url) { clipFailed = true; draw(); return; }
    needTap = false;
    player.play(url).then(() => { clipFailed = false; if (needTap) { needTap = false; draw(); } }).catch((e: unknown) => {
      // Browsers block sound until the page has been tapped once. Offer a button rather than failing.
      if (e instanceof DOMException && e.name === 'NotAllowedError') needTap = true; else clipFailed = true;
      draw();
    });
  }

  // ------------------------------------------------------------------ pieces
  const mode = 'closest_year' as const;
  const closeWithin = Math.max(...CONFIG.closestYear.pointsTable.map((r) => r.maxDistance));
  /** Best possible round (exact year + artist): the reveal celebrates it with a PERFECT tag. */
  const maxRound = Math.max(...CONFIG.closestYear.pointsTable.map((r) => r.points)) + CONFIG.artistBonus;
  const roundsPlayed = (s: HostState) => (typeof s.room.settings.roundsPlayed === 'number' ? (s.room.settings.roundsPlayed as number) : 0);
  /** "ROUND 4 / 15" while playing (the round in progress), the round just played on the reveal. */
  const roundTag = (s: HostState) => {
    const total = normalizeSettings(s.room.settings).rounds;
    return `ROUND ${Math.min(roundsPlayed(s) + (gamePhase(s) === 'reveal' ? 0 : 1), total)} / ${total}`;
  };
  const alerts = () => [
    exhausted && h('div', { class: 'stage-alert exhausted' }, exhaustedPanel(exhausted.resetWouldHelp, () => void resetPlayed())),
    notice && stageNotice(notice),
  ];

  function betweenScreen(s: HostState) {
    const contenders = suddenDeathContenders(s.room.settings);
    if (contenders.length > 0) {
      const tied = s.players.filter((p) => contenders.includes(p.id));
      return suddenDeathView({
      auto: auto.view(`sudden:${s.round?.id ?? ''}`, normalizeSettings(s.room.settings).autoAdvance, 'Tiebreaker'),
        mode, code: deps.code, busy, onNext: () => void next(),
        contenders: tied.map((p) => ({ name: p.name, stat: `${p.score.toLocaleString('en-US')} pts` })),
        rule: `One more song. Only ${nameList(tied.map((p) => p.name))} answer, and the closest year wins.\nSame guess? Another song. Still level after ${CONFIG.suddenDeathMaxSongs} songs: it’s a tie.`,
      }, ...alerts());
    }
    const first = roundsPlayed(s) === 0;
    const st = normalizeSettings(s.room.settings);
    if (first) {
      const tut = tutorial.view({ settings: s.room.settings, code: deps.code, busy, onPlay: () => void next() });
      if (tut) { for (const a of alerts()) if (a) tut.append(a); return tut; }
    }
    return betweenView({
      stageTag: roundTag(s), stageRest: MODE_NAME[mode], code: deps.code, players: s.players, busy, onNext: () => void next(),
      line: first ? 'Everyone ready? Phones out.' : 'Next song coming up',
      sub: first ? `${st.rounds} rounds · ${st.roundSeconds} seconds a song · guess the year and the artist` : '',
      buttonLabel: first ? 'Play first song' : 'Play next song',
    }, ...alerts());
  }

  function listeningScreen(s: HostState) {
    const parts = listeningParts();
    countdownEl = parts.countdownEl; waveEl = parts.waveEl; progressEl = parts.progressEl;
    const sudden = s.round?.kind === 'sudden_death';
    const contenders = suddenDeathContenders(s.room.settings);
    return listeningView({
      code: deps.code, onPhones: audioOnPhones(s),
      stageTag: sudden ? 'SUDDEN DEATH' : roundTag(s), stageRest: MODE_NAME[mode], sudden,
      players: s.players, expectedIds: sudden && contenders.length ? contenders : s.players.map((p) => p.id),
      lockedIds: new Set(s.locked_player_ids), ...parts,
      needTap, clipFailed, onPlay: playClip, onSkip: () => void skip(),
      tools: [pauseButton(() => void pause(true), busy || isPaused(s.round))], // stays in place under the paused card, as drawn
    }, ...alerts(), isPaused(s.round) && pausedOverlay({
      secondsLeft: secondsLeft(), busy, onResume: () => void pause(false), onEnd: () => void endGame(),
    }));
  }

  function closedScreen(s: HostState) {
    return closedView({ stageTag: roundTag(s), stageRest: MODE_NAME[mode], code: deps.code, line: 'Counting up the scores…', onShow: () => void endNow() }, ...alerts());
  }

  /** The artist cell: the typed guess with the matcher's pass / no pass, and the host's one override control. */
  function artistCell(row: RevealRow | undefined, sudden: boolean) {
    if (sudden) return h('span', { class: 'c-artist', 'data-mark': 'artist', 'data-ok': 'none' }, h('span', { class: 'typed none' }, '—'));
    if (!row || row.typed === '') {
      return h('span', { class: 'c-artist', 'data-mark': 'artist', 'data-ok': 'none', 'data-artist-hit': 'false' }, h('span', { class: 'typed none' }, 'No artist'));
    }
    return artistGuess({
      playerId: row.playerId, typed: row.typed, hit: row.artistHit, override: row.override, set: override,
      attrs: { 'data-mark': 'artist', 'data-ok': String(row.artistHit), 'data-artist-hit': String(row.artistHit), ...noteAttrs(row.artistNote, row.artistHit) },
    });
  }

  function revealScreen(s: HostState) {
    const rv = s.round!.reveal as ClosestYearReveal;
    const sudden = rv.kind === 'sudden_death';
    const rowsById = new Map(rv.rows.map((r) => [r.playerId, r]));
    const people = sudden ? s.players.filter((p) => rowsById.has(p.id)) : s.players;
    const boardIn = people.map((p) => ({ id: p.id, name: p.name, total: p.score }));
    // Sudden death: everyone here was level, so place them by this song's answer (the losers are not #1).
    const board = sudden ? suddenDeathBoard('closestYear', boardIn, rv.rows.map((r) => ({ playerId: r.playerId, distance: r.distance ?? null }))) : rankBoard('closestYear', boardIn);
    const tier = revealTier(board.length);
    const entries: RevealEntry[] = board.map((b) => {
      const r = rowsById.get(b.id);
      const kind = yearResult(r?.year == null ? null : r.distance, closeWithin);
      const pts = r?.total ?? 0;
      return {
        attrs: { 'data-player': b.name, 'data-rank': String(b.rank), 'data-total': String(b.total), 'data-round': String(pts) },
        rank: b.rank, name: b.name,
        guess: [
          h('span', { class: 'c-guess', 'data-year-guess': r?.year == null ? '' : String(r.year) }, r?.year == null ? '—' : String(r.year)),
          h('span', { class: 'c-result', 'data-mark': 'year', 'data-ok': kind },
            resultMark(kind, 24, kind === 'none' ? undefined : r!.distance === 0 ? 'Exact' : `Off by ${r!.distance}`)),
        ],
        artist: artistCell(r, sudden),
        round: !sudden && pts >= maxRound
          ? h('span', { class: 'c-num c-round perfect', 'data-points': String(pts), 'data-perfect': 'true' },
            h('span', { class: 'pts' }, h('i', { class: 'spark', 'aria-hidden': 'true' }), `+${pts.toLocaleString('en-US')}`), h('span', { class: 'perfect-tag' }, 'Perfect'))
          : h('span', { class: `c-num c-round${pts > 0 ? '' : ' zero'}`, 'data-points': String(pts) }, sudden ? '—' : pts > 0 ? `+${pts.toLocaleString('en-US')}` : '0'),
        total: h('span', { class: 'c-num c-total' }, tier === 'a' && h('span', { class: 'pc-label' }, 'Total '), b.total.toLocaleString('en-US')),
      };
    });
    const o = rv.outcome;
    const label = o.status === 'continue' ? 'Next song' : o.status === 'suddenDeath' ? 'Sudden death' : 'Final results';
    const roundLabel = sudden ? `Sudden death · ${MODE_NAME[mode]}` : `Round ${rv.roundsPlayed} / ${rv.roundsTotal} · ${MODE_NAME[mode]}`;
    return revealView({
      code: deps.code, auto: auto.view(`reveal:${s.round!.id}`, normalizeSettings(s.room.settings).autoAdvance, label),
      stageClass: 'reveal-cy', top: revealTop(rv.song, roundLabel, tier), entries, tier, label, busy,
      cols: ['#', 'Player', 'Year guess', 'Artist guess', 'Round', 'Total'],
      onNext: () => {
        if (o.status === 'winner') void finish();
        else if (o.status === 'suddenDeath') { suddenIntro = s.round!.id; draw(); } // show who is tied before the tiebreak song
        else void next();
      },
    }, ...alerts());
  }

  function overScreen(s: HostState) {
    const w = winnerOf(s.room.settings);
    const stats = loadStats(s);
    // Final places: a settled tie for first puts the winner alone in 1st, the others by their sudden-death answer.
    const order = finalStandings('closestYear', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score })), winnerKey(w), tiebreakRows(s.round));
    const rankOfRow = (r: (typeof order)[number]) => r.rank;
    const st = (id: string) => (stats ? statsFor(stats, id) : null);
    const total = stats?.rounds ?? roundsPlayed(s);
    const win = order[0] && w ? order[0] : null;
    const ws = win ? st(win.id) : null;
    const pts = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'pt' : 'pts'}`;
    return overView({
      mode, code: deps.code, topRest: `${MODE_NAME[mode]} · ${total} rounds`,
      winner: win ? {
        name: w!.decidedBy === 'tie' ? nameList(order.filter((r) => r.rank === 1).map((r) => r.name)) : win.name, score: `${win.total.toLocaleString('en-US')} ${win.total === 1 ? 'point' : 'points'}`,
        stats: ws ? `${ws.artists} of ${total} artists` : '',
        decidedBy: DECIDED_BY[w!.decidedBy] ?? '',
      } : null,
      podium: order.slice(1, 3).map((r) => ({ place: rankOfRow(r), name: r.name, score: pts(r.total) })),
      // No exact-years column: it read like a tiebreak, and there is none. Equal points share a place; a tie for first plays sudden death.
      cols: ['Artists', 'Total'],
      rows: order.map((r) => ({ id: r.id, name: r.name, rank: rankOfRow(r), total: r.total.toLocaleString('en-US'), a: '', b: st(r.id) ? `${st(r.id)!.artists}/${total}` : '' })),
      winnerId: win?.id ?? null, busy, onLobby: () => deps.onLobby(), onAgain: () => void again(),
      songs: songList, gameKey: `${deps.code}|${s.room.game_no}`,
    }, ...alerts());
  }

  /** End-of-game stats come from the stored reveals of this game; read once per finished game, then redraw. */
  function loadStats(s: HostState): GameStats | null {
    const key = `${s.room.game_no}|${roundsPlayed(s)}|${s.round?.id ?? ''}`;
    if (statsKey === key) return stats;
    statsKey = key; stats = null; songList = null;
    void session.rounds(s.room.game_no).then((rounds) => {
      if (statsKey !== key || stopped) return;
      songList = gameSongList(rounds.filter((r) => r.status === 'revealed').map((r) => r.reveal));
      stats = gameStats(rounds.filter((r) => r.status === 'revealed').map((r) => r.reveal));
      draw();
    }).catch(() => { if (statsKey === key) statsKey = ''; });
    return null;
  }

  // ------------------------------------------------------------------ draw
  function draw() {
    if (stopped || !hs || hs.room.mode !== 'closest_year') return;
    countdownEl = null; progressEl = null; waveEl = null;
    const phase = gamePhase(hs);
    // Sound set to Phones: the host screen plays nothing (each phone plays the clip itself, see phoneAudio.ts).
    const hostSound = phase === 'listening' && !audioOnPhones(hs);
    if (!hostSound) { player.stop(); playingRound = ''; needTap = false; clipFailed = false; clipPaused = false; }
    let node: Node;
    switch (phase) {
      case 'over': node = !ackOver && !finalShownOn(hs.room.settings) && hs.round?.status === 'revealed' && hs.round.reveal ? revealScreen(hs) : overScreen(hs); break;
      case 'reveal': node = suddenIntro === hs.round?.id ? betweenScreen(hs) : revealScreen(hs); break;
      case 'listening': node = listeningScreen(hs); break;
      case 'closed': node = closedScreen(hs); break;
      default: node = betweenScreen(hs);
    }
    keepScroll(root, () => show(root, node));
    remover.mount({ players: hs.players, allowed: phase === 'between' || phase === 'reveal' || (phase === 'listening' && isPaused(hs.round)), busy, error: notice });
    paintTimers();
    if (hostSound && hs.round && playingRound !== hs.round.id) { playingRound = hs.round.id; clipPaused = false; playClip(); }
    // Pause stops the clip where it is; Resume plays on from there.
    if (hostSound && hs.round && playingRound === hs.round.id) {
      const paused = isPaused(hs.round);
      if (paused && !clipPaused) { clipPaused = true; if (player.pause) player.pause(); else player.stop(); }
      else if (!paused && clipPaused) { clipPaused = false; if (player.resume) void player.resume().catch(() => undefined); else playClip(); }
    }
  }

  return {
    onPublic,
    start,
    stop() { stopped = true; remover.stop(); clearTimeout(retryTimer); stopTick(); player.stop(); },
  };
}
