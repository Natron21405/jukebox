import {
  CONFIG, gameSongList, finalStandings, gameStats, isPaused, normalizeSettings, timeLeftMs, rankBoard, slotRange, statsFor, suddenDeathBoard, tiebreakRows, type GameSong, type PlayedSongInfo, type GameStats, type TimelineRevealRow,
} from '../logic';
import { TimelineGame, finalShownOn, gamePhase, suddenDeathContenders, winnerKey, winnerOf, type NextRound, type TimelineReveal } from '../game';
import type { HostState, PlayerRow, PublicRoomState } from '../net';
import { h, show, withTimeout } from './dom';
import { icon, paintCountdownWave, resultMark, yearResult } from './kit';
import {
  audioOnPhones, DECIDED_BY, MODE_NAME, betweenView, artistGuess, revealTier, type RevealEntry, closedView, keepScroll, listeningParts, listeningView, nameList, overView, revealTop, revealView,
  pauseButton, pausedOverlay, roundSeconds, stageNotice, suddenDeathView, tableHead,
} from './hostScreens';
import { exhaustedPanel } from './songTools';
import { createHostTutorial } from './hostTutorial';
import { tutorialStep } from './tutorial';
import { createAutoNext, pressNext } from './autoNext';
import { createRemovePlayer } from './hostRemove';
import { noteAttrs } from './answerBlock';
import type { HostGame, HostGameDeps } from './hostGame';

/**
 * Timeline on the host screen: plays the clip, runs the countdown, ends the round when everyone has locked in or time
 * is up, then shows the reveal (who placed it right, who hit the artist) and every player's card count. Like the
 * Closest Year screen, all state lives in the room, so a refresh picks up where it was.
 */
export function createHostTimeline(root: HTMLElement, deps: HostGameDeps): HostGame {
  const { session, player } = deps;
  const now = deps.now ?? Date.now;
  let game: TimelineGame | null = null;
  let pool: Map<string, GameSong> = new Map();
  let hs: HostState | null = null;
  let stopped = false;
  let busy = false;
  let seq = 0;
  let pub: PublicRoomState | null = null;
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
  const tutorial = createHostTutorial('timeline', session); // the shared How to play after lobby Start
  const auto = createAutoNext(now); // auto-advance countdown on the reveal and the tie screen (off unless set up)
  const remover = createRemovePlayer(root, {
    remove: (id) => guarded(async () => { await (await ensureGame()).removePlayer(id); }),
    onOpen: () => auto.hold(), redraw: () => draw(),
  });
  let statsKey = '';
  let songList: PlayedSongInfo[] | null = null; // the finished game's songs, for \"Songs played\"
  let loading: Promise<void> | null = null;
  let ackOver = false;

  player.onError(() => { clipFailed = true; draw(); });

  // ------------------------------------------------------------------ data
  async function ensureGame() {
    if (game) return game;
    loading ??= (async () => {
      const songs = await deps.loadPool();
      pool = new Map(songs.map((s) => [s.id, s]));
      game = new TimelineGame({ session, pool: songs, rng: deps.rng ?? Math.random, now });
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
    if (s.room.mode !== 'timeline' || s.room.status === 'lobby') { stopTick(); lastKey = ''; return; }
    const key = `${s.room.status}|${s.room.game_no}|${s.round?.id ?? ''}|${s.round?.status ?? ''}|${s.round?.ends_at ?? ''}|${s.round?.paused_remaining_ms ?? ''}|${s.locked.length}|${s.players.map((p) => `${p.timeline.length}${p.artist_hits}${p.connected ? 1 : 0}`).join(',')}|${tutorialStep(s.room.settings) ?? ''}`;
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
    if (progressEl && hs) { const p = game ? game.progress(hs) : TimelineGame.progress(hs); progressEl.textContent = `${p.locked} of ${p.expected} locked in`; }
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
      if (e instanceof DOMException && e.name === 'NotAllowedError') needTap = true; else clipFailed = true;
      draw();
    });
  }

  // ------------------------------------------------------------------ pieces
  const mode = 'timeline' as const;
  const closeWithin = Math.max(...CONFIG.closestYear.pointsTable.map((r) => r.maxDistance));
  const target = (s: HostState) => normalizeSettings(s.room.settings).targetCards;
  const roundsPlayed = (s: HostState) => (typeof s.room.settings.roundsPlayed === 'number' ? (s.room.settings.roundsPlayed as number) : 0);
  /** "ROUND 8": the round in progress, or the one just played on the reveal. */
  const roundTag = (s: HostState) => `ROUND ${Math.max(1, roundsPlayed(s) + (gamePhase(s) === 'reveal' ? 0 : 1))}`;
  const alerts = () => [
    exhausted && h('div', { class: 'stage-alert exhausted' }, exhaustedPanel(exhausted.resetWouldHelp, () => void resetPlayed())),
    notice && stageNotice(notice),
  ];
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

  function betweenScreen(s: HostState) {
    const contenders = suddenDeathContenders(s.room.settings);
    if (contenders.length > 0) {
      const tied = s.players.filter((p) => contenders.includes(p.id));
      const cards = tied[0]?.timeline.length ?? 0;
      const hits = tied[0]?.artist_hits ?? 0;
      return suddenDeathView({
      auto: auto.view(`sudden:${s.round?.id ?? ''}`, normalizeSettings(s.room.settings).autoAdvance, 'Tiebreaker'),
        mode, code: deps.code, busy, onNext: () => void next(),
        contenders: tied.map((p) => ({ name: p.name, stat: `${plural(p.timeline.length, 'card')} · ${plural(p.artist_hits, 'artist')}` })),
        rule: `Tied at ${plural(cards, 'card')} and ${plural(hits, 'artist')}. One more song: only ${nameList(tied.map((p) => p.name))} answer, and the closest year wins.\nSame guess? Another song. Still level after ${CONFIG.suddenDeathMaxSongs} songs: it’s a tie.`,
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
      sub: first ? `First to ${st.targetCards} cards · ${st.roundSeconds} seconds a song · place each song in your timeline` : '',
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
    return closedView({ stageTag: roundTag(s), stageRest: MODE_NAME[mode], code: deps.code, line: 'Counting up the cards…', onShow: () => void endNow() }, ...alerts());
  }

  /** The artist cell (Timeline: no points, it is the tiebreak): pass / no pass, and the host's one override control. */
  function artistCell(row: TimelineRevealRow | undefined, sudden: boolean) {
    if (sudden) return h('span', { class: 'c-artist tl', 'data-mark': 'artist', 'data-ok': 'none' }, h('span', { class: 'typed none' }, '—'));
    if (!row || row.typed === '') {
      return h('span', { class: 'c-artist tl', 'data-mark': 'artist', 'data-ok': 'none', 'data-artist-hit': 'false' }, h('span', { class: 'typed none' }, 'No artist'));
    }
    return artistGuess({
      playerId: row.playerId, typed: row.typed, hit: row.artistHit, override: row.override, tl: true, set: override,
      attrs: { 'data-mark': 'artist', 'data-ok': String(row.artistHit), 'data-artist-hit': String(row.artistHit), ...noteAttrs(row.artistNote, row.artistHit) },
    });
  }

  function revealScreen(s: HostState) {
    const rv = s.round!.reveal as TimelineReveal;
    const sudden = rv.kind === 'sudden_death';
    const rowsById = new Map(rv.rows.map((r) => [r.playerId, r]));
    const goal = rv.targetCards;
    const people = sudden ? s.players.filter((p) => rowsById.has(p.id)) : s.players;
    const boardIn = people.map((p) => ({ id: p.id, name: p.name, total: p.timeline.length, hits: p.artist_hits }));
    // Sudden death: everyone here was level, so place them by this song's answer (the losers are not #1).
    const board = sudden ? suddenDeathBoard('timeline', boardIn, rv.rows.map((r) => ({ playerId: r.playerId, distance: r.distance ?? null }))) : rankBoard('timeline', boardIn);
    const tier = revealTier(board.length);
    const byId = new Map(s.players.map((p) => [p.id, p]));
    const entries: RevealEntry[] = board.map((b) => {
      const r = rowsById.get(b.id);
      const p = byId.get(b.id)!;
      // The timeline as it was when the player placed the card: today's, minus this song's card if it was added.
      const before = r?.correct ? (() => { const i = p.timeline.findIndex((c) => c.songId === rv.song.id); return i < 0 ? p.timeline : [...p.timeline.slice(0, i), ...p.timeline.slice(i + 1)]; })() : p.timeline;
      let placed: HTMLElement;
      let result: HTMLElement;
      if (sudden) {
        const kind = yearResult(r?.year == null ? null : r.distance, closeWithin);
        placed = h('span', { class: `c-placed${r?.year == null ? ' none' : ''}` }, r?.year == null ? 'No answer' : String(r.year));
        result = h('span', { class: 'c-tlresult', 'data-mark': 'year', 'data-ok': kind }, kind !== 'none' && resultMark(kind, 24, kind === 'correct' ? 'Exact' : `Off by ${r!.distance}`));
      } else {
        const none = !r || r.slot === null;
        placed = h('span', { class: `c-placed${none ? ' none' : ''}` }, none ? 'No answer' : slotRange(before, r!.slot!));
        result = h('span', { class: 'c-tlresult', 'data-mark': 'placement', 'data-ok': String(!!r?.correct) }, !none && resultMark(r!.correct ? 'correct' : 'miss', 24));
      }
      const pct = Math.min(100, Math.round((b.total / goal) * 100));
      return {
        attrs: {
          'data-player': b.name, 'data-rank': String(b.rank), 'data-total': String(b.total), 'data-hits': String(b.hits),
          'data-cards': String(b.total), 'data-correct': String(!!r?.correct),
        },
        rank: b.rank, name: b.name,
        guess: [placed, result],
        artist: artistCell(r, sudden),
        total: h('span', { class: 'c-cards' },
          h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: r?.correct ? 'gained' : '', style: `width:${pct}%` })),
          h('span', { class: 'c-num', 'data-lb-hits': String(b.hits), title: `${plural(b.hits, 'artist')} named` }, `${b.total}/${goal}`)),
      };
    });
    const gained = rv.rows.filter((r) => r.correct).length;
    const o = rv.outcome;
    const label = o.status === 'continue' ? 'Next song' : o.status === 'suddenDeath' ? 'Sudden death' : 'Final results';
    const roundLabel = sudden ? `Sudden death · ${MODE_NAME[mode]}` : `Round ${rv.roundsPlayed} · ${MODE_NAME[mode]}`;
    return revealView({
      code: deps.code, auto: auto.view(`reveal:${s.round!.id}`, normalizeSettings(s.room.settings).autoAdvance, label),
      stageClass: 'reveal-tl', top: revealTop(rv.song, roundLabel, tier), entries, tier, label, busy,
      cols: ['#', 'Player', sudden ? 'Year guess' : 'Placed it', 'Artist', 'Cards'],
      attrs: { 'data-placed-count': String(gained) },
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
    const goal = target(s);
    // Final places: a settled tie for first puts the winner alone in 1st, the others by their sudden-death answer.
    const order = finalStandings('timeline', s.players.map((p) => ({ id: p.id, name: p.name, total: p.timeline.length, hits: p.artist_hits })), winnerKey(w), tiebreakRows(s.round));
    const rankOfRow = (r: (typeof order)[number]) => r.rank;
    const st = (id: string) => (stats ? statsFor(stats, id) : null);
    const total = stats?.rounds ?? roundsPlayed(s);
    const win = order[0] && w ? order[0] : null;
    const ws = win ? st(win.id) : null;
    return overView({
      mode, code: deps.code, topRest: `${MODE_NAME[mode]} · first to ${goal} cards`,
      winner: win ? {
        name: w!.decidedBy === 'tie' ? nameList(order.filter((r) => r.rank === 1).map((r) => r.name)) : win.name, score: plural(win.total, 'card'),
        stats: ws ? `Finished in round ${total} · ${win.hits} of ${total} artists` : '',
        decidedBy: DECIDED_BY[w!.decidedBy] ?? '',
      } : null,
      podium: order.slice(1, 3).map((r) => ({ place: rankOfRow(r), name: r.name, score: plural(r.total, 'card') })),
      cols: ['Placed', 'Artists', 'Cards'],
      rows: order.map((r) => ({ id: r.id, name: r.name, rank: rankOfRow(r), total: String(r.total), a: st(r.id) ? `${st(r.id)!.placed}/${total}` : '', b: `${r.hits}/${total}` })),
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
    if (stopped || !hs) return;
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
