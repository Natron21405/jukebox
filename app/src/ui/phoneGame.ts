import { artistBox, roomArtists } from './artistSuggest';
import { CONFIG, isPaused, normalizeSettings, ordinal, placeChange, rankOf, sillyOf, timeLeftMs, yearRangeOf } from '../logic';
import { ClosestYearGame, finalShownOn, phoneView, sendAnswer, type ClosestYearReveal, type PhoneView } from '../game';
import type { MyState, PhoneSession, PlayerRow, PublicRoomState, StoredSeat } from '../net';
import { h, show } from './dom';
import { yearResult } from './kit';
import {
  artistInput, bigButton, card, errorLine, paintLockProgress, phoneScreen, placeMove, resultRow, songCard, youSaid,
  type PhoneTimer,
} from './phoneKit';
import {
  changeAnswerFoot, closeWithin, countingScreen, gameOverScreen, hostReady, liveHead, lockedScreen, quietHead, roundTimer, suddenNote, syncTiming,
  finaleNote, finaleScreen, watchingSudden, timesUpScreen, waitingScreen, watchScreen, type Ctx,
} from './phoneShared';
import { createYearPicker, type YearPicker } from './yearPicker';
import { tiltYears, type Tilt } from './tilt';
import type { PhoneAudio } from './phoneAudio';

export interface PhoneGameDeps {
  phone: PhoneSession;
  seat: StoredSeat;
  /** Wall clock in ms (injected so tests control the countdown). */
  now?: () => number;
  /** "Leave game" on the game-over screen. */
  onLeave?: () => void;
  /** The phone's sound (Sound: Phones). The speed games play their clip segments through it. */
  sound?: PhoneAudio;
}
export interface PhoneGame {
  /** Feed every public room update here; the phone re-reads its own state only when the round or room changes. */
  onPublic(s: PublicRoomState): void;
  /** Re-read now (page became visible again). */
  refresh(): Promise<void>;
  stop(): void;
}

/**
 * The Closest Year screens on a phone (mockups D-PhoneYear, E-PhoneLockedYear, E-PhoneResultYear,
 * F-PhoneResultArtistOnly, F-PhoneTimesUp, F-PhoneSuddenDeathPlay/Watch, E-PhoneGameOver). It redraws only when the
 * stage or round changes, so typing and dragging are never interrupted.
 */
export function createPhoneGame(root: HTMLElement, deps: PhoneGameDeps): PhoneGame {
  const { phone, seat } = deps;
  const now = deps.now ?? Date.now;
  let stopped = false;
  let my: MyState | null = null;
  let pub: PublicRoomState | null = null;
  let seq = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastKey = '';
  let drawn = '';
  let lastYear: number | null = null; // this player's last guess, so the next round starts where they left off
  let picker: YearPicker | null = null;
  let tilt: Tilt | null = null; // silly mode only
  let timer: PhoneTimer | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let cutoffTimer: ReturnType<typeof setTimeout> | undefined;
  let draft: { roundId: string; year: number | null; artist: string } | null = null;
  // The game just ended: the last round's result shows first, until "See final standings" is tapped.
  let finalSeen = '';
  // Game over: how long this phone has waited for the host to show the final results (see finalReady).
  let finalWaitFor = '';
  let finalWaitOver = false;
  let finalWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let localLock: { roundId: string; year: number | null; artist: string } | null = null;
  // Re-arms the answer screen's time-up cut-off after a pause or resume moved the end of the round.
  let rearm: (() => void) | null = null;

  const clearTimers = () => {
    clearTimeout(saveTimer); clearTimeout(cutoffTimer); rearm = null;
    timer?.stop(); timer = null;
    picker?.destroy(); picker = null;
    tilt?.stop(); tilt = null;
  };
  const ctx = (state: MyState): Ctx => ({ mode: 'closest_year', seat, my: state, pub, now, liveRound: () => my?.round });

  // ------------------------------------------------------------------ data
  async function refresh() {
    const mine = ++seq;
    const next = await phone.state().catch(() => null);
    if (stopped || mine !== seq) return;
    if (!next) { retryLater(); return; } // never stay on an old screen because one read failed
    my = next;
    draw();
    rearm?.(); // the fresh read may carry a new end time (a pause or resume whose event was missed)
  }

  /** A read failed: forget what we last drew so the same room state is handled again shortly. */
  function retryLater() {
    lastKey = '';
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (!stopped && pub) onPublic(pub); }, CONFIG.net.retrySeconds * 1000);
  }

  function onPublic(s: PublicRoomState) {
    pub = s;
    if (s.room.mode !== 'closest_year' || s.room.status === 'lobby') { lastKey = ''; drawn = ''; my = null; clearTimers(); return; }
    const key = `${s.room.status}|${finalShownOn(s.room.settings)}|${s.room.game_no}|${s.room.mode}|${s.round?.id ?? ''}|${s.round?.status ?? ''}|${s.players.find((p) => p.id === seat.playerId)?.score ?? ''}`; // my score changes when the host overrides an artist
    if (key !== lastKey) { lastKey = key; void refresh(); }
    if (syncTiming(my?.round, s.round)) rearm?.(); // the host paused or resumed: the timer follows on its own
    paintProgress();
  }

  /** The "N of M locked in" line on the locked screen follows every lock-in. */
  function paintProgress() {
    if (!pub || !root.querySelector('[data-lock-progress]')) return;
    const p = ClosestYearGame.progress({ room: pub.room, players: pub.players, locked_player_ids: pub.locked ?? [] });
    paintLockProgress(root, p.locked, p.expected);
  }

  // ------------------------------------------------------------------ sending
  function save(lock: boolean) {
    if (!draft) return Promise.resolve(null);
    clearTimeout(saveTimer);
    return sendAnswer(phone, draft.roundId, { year: draft.year, artist: draft.artist, lock });
  }
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void save(false).catch(() => undefined); }, CONFIG.yearPicker.saveDebounceMs);
  };

  // ------------------------------------------------------------------ screens
  function lockedScreenFor(state: MyState, year: number | null, artist: string) {
    const c = ctx(state);
    timer = roundTimer(c);
    const sudden = state.round?.kind === 'sudden_death';
    const roundId = state.round!.id;
    const node = lockedScreen(c, timer, [
      { label: 'Year', value: year === null ? '' : String(year), big: true, attrs: { 'data-locked-year': String(year ?? '') } },
      ...(sudden ? [] : [{ label: 'Artist', value: artist.trim() }]),
    ], changeAnswerFoot(() => changeAnswer(roundId, year, sudden ? '' : artist)));
    return node;
  }

  /**
   * Change answer (feature A): take the lock back and reopen the answer screen with the same year and artist, the
   * timer still running. If the round closed meanwhile, the normal locked / results flow carries on.
   */
  async function changeAnswer(roundId: string, year: number | null, artist: string): Promise<'ok' | 'closed' | 'failed'> {
    let r;
    try { r = await phone.unlock(roundId); } catch { return 'failed'; }
    if (stopped) return 'ok';
    if (!r.ok) {
      if (r.reason !== 'round-closed') return 'failed';
      void refresh();
      return 'closed';
    }
    localLock = null;
    if (my && my.round?.id === roundId) {
      const base = my.answer ?? { round_id: roundId, player_id: seat.playerId, slot: null, artist_override: null };
      my = { ...my, answer: { ...base, year, artist_guess: artist, locked: false } };
    }
    drawn = ''; draw();
    void refresh();
    return 'ok';
  }

  /** D-PhoneYear (and F-PhoneSuddenDeathPlay): the year card, the artist card, and Lock in pinned at the bottom. */
  function answerScreen(state: MyState) {
    const c = ctx(state);
    const round = state.round!;
    const sudden = round.kind === 'sudden_death';
    const range = yearRangeOf(state.room.settings);
    const roundId = round.id;
    const saved = state.answer;
    const savedYear = saved?.year ?? null;
    const startArtist = sudden ? '' : saved?.artist_guess ?? '';
    draft = { roundId, year: savedYear ?? lastYear, artist: startArtist };

    const lockBtn = bigButton('', { 'data-action': 'lock' });
    const artist = sudden ? null : artistInput(startArtist);
    const paintLock = () => {
      if (lockBtn.dataset.busy) return;
      const ready = !!picker?.touched();
      lockBtn.disabled = !ready;
      lockBtn.textContent = !ready ? 'Pick a year to lock in'
        : sudden ? `Lock in ${picker!.value()}`
        : `Lock in ${picker!.value()} · ${artist!.value.trim() || 'no artist'}`;
    };

    picker = createYearPicker({
      range, initial: savedYear ?? lastYear, touched: savedYear !== null || lastYear !== null, // a year carried over from the last guess is an answer
      onChange: (y) => { draft!.year = y; lastYear = y; paintLock(); scheduleSave(); },
    });
    artist?.addEventListener('input', () => { draft!.artist = artist.value; paintLock(); scheduleSave(); });
    // Silly mode (#/host/v2): the year rolls with the phone's tilt, and wherever it stops is the guess.
    if (sillyOf(state.room.settings) === 'tilt') { tilt?.stop(); tilt = tiltYears(picker, range); }

    const message = errorLine('', { 'data-message': 'answer' });
    message.hidden = true;
    paintLock();

    lockBtn.addEventListener('click', () => {
      if (!draft || !picker?.touched()) return;
      tilt?.stop();
      const d = { ...draft, year: picker.value(), artist: artist?.value ?? '' };
      draft = d;
      lockBtn.disabled = true; lockBtn.dataset.busy = '1'; lockBtn.textContent = 'Locking in…';
      message.hidden = true;
      void (async () => {
        let r;
        try { r = await save(true); } catch { r = null; }
        if (stopped) return;
        if (r && (r.ok || r.reason === 'already-locked')) {
          lastYear = d.year;
          localLock = { roundId, year: d.year, artist: d.artist };
          drawn = ''; draw(); // show the locked-in confirmation right away
          void refresh();
        } else if (r && !r.ok && r.reason === 'round-closed') {
          void refresh();
        } else {
          message.querySelector('.ph-error-text')!.textContent = 'That did not go through. Check your connection and tap Lock in again.';
          message.hidden = false;
          delete lockBtn.dataset.busy;
          paintLock();
        }
      })();
    });

    // Time is up: freeze the screen and send the latest pick at once (no waiting for the save pause), so a change in the
    // last moments still reaches the host before it closes the round (the host waits CONFIG.host.closeGraceMs).
    // The shown year counts, including one carried over from the last round; only the neutral first-round start does not.
    const cutoff = () => {
      if (stopped || !draft || draft.roundId !== roundId || !picker) return;
      tilt?.stop();
      picker.disable();
      if (artist) { artist.readOnly = true; artist.blur(); }
      lockBtn.disabled = true; lockBtn.dataset.busy = '1'; lockBtn.textContent = 'Time is up';
      draft = { ...draft, year: picker.touched() ? picker.value() : null, artist: artist?.value ?? '' };
      if (draft.year !== null) lastYear = draft.year;
      if (draft.year !== null || draft.artist.trim() !== '') void save(false).catch(() => undefined);
    };
    // Paused: no cut-off until the host resumes (rearm runs again then, with the new end time).
    rearm = () => {
      clearTimeout(cutoffTimer);
      const live = my?.round?.id === roundId ? my.round : round;
      const left = timeLeftMs(live, now());
      if (left !== null && !isPaused(live)) cutoffTimer = setTimeout(cutoff, left);
    };
    rearm();

    timer = roundTimer(c);
    return phoneScreen('answer', {
      head: liveHead(c, sudden ? 'Closest year wins' : 'Year + artist', timer),
      body: [
        card('Year', sudden ? 'closest wins' : `up to ${CONFIG.closestYear.pointsTable[0].points} pts`, picker.el),
        artist
          ? card('Artist', `+${CONFIG.artistBonus} pts`, artistBox(artist, roomArtists(state.room.settings)))
          : suddenNote(c),
        message,
      ],
      foot: lockBtn,
    });
  }

  /** E-PhoneResultYear / F-PhoneResultArtistOnly. */
  function resultScreen(view: PhoneView, state: MyState) {
    const c = ctx(state);
    const reveal = state.round?.reveal as ClosestYearReveal | null;
    const row = view.mine;
    const sudden = state.round?.kind === 'sudden_death';
    const played = reveal?.roundsPlayed ?? 0;
    // Not in the tiebreaker: no "time's up" for a song they were never asked to answer, just the watch screen.
    if (watchingSudden(c, state.round)) return watchScreen(c);
    if (!row || (row.year === null && !row.typed.trim())) return timesUpScreen(c, played);

    const yr = yearResult(row.year === null ? null : row.distance, closeWithin());
    const yearRow = row.year === null
      ? resultRow({ kind: 'none', label: 'Year', word: 'No year in time', points: '0', attrs: { 'data-mark': 'year' } })
      : resultRow({
        kind: yr, label: youSaid('Year', String(row.year)), word: yr === 'correct' ? 'Correct' : yr === 'close' ? 'Close' : 'Miss',
        detail: row.distance === 0 ? 'exact year' : `off by ${row.distance}`,
        points: sudden ? '' : row.yearPoints > 0 ? `+${row.yearPoints}` : '0', attrs: { 'data-mark': 'year', 'data-year-guess': String(row.year) },
      });
    const artistRow = sudden ? null : row.typed.trim()
      ? resultRow({
        kind: row.artistHit ? 'correct' : 'miss', label: youSaid('Artist', row.typed), word: row.artistHit ? 'Correct' : 'Miss',
        detail: !row.artistHit && row.artistNote ? row.artistNote : undefined,
        points: row.artistPoints > 0 ? `+${row.artistPoints}` : '0',
        attrs: { 'data-artist-hit': String(row.artistHit), ...(row.artistNote && !row.artistHit ? { 'data-artist-note': row.artistNote } : {}) },
      })
      : resultRow({ kind: 'none', label: 'Artist', word: 'No artist', points: '0', attrs: { 'data-artist-hit': 'false' } });

    return phoneScreen('result', {
      head: quietHead(c, sudden ? 'Tiebreaker result' : 'Round result', 'Everyone’s answers are on the host’s screen', true, played),
      body: [
        songCard(reveal?.song),
        h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result' }, yearRow, artistRow),
        sudden ? h('div', { class: 'ph-note-card' }, 'Sudden death scores no points. Closest year wins.') : standings(state, row.total, reveal),
      ],
      foot: finalFoot(state) ?? hostReady(),
    });
  }

  /** "This round +5" and "Total · place 32 · 2nd of 20, Up 2 places". */
  function standings(state: MyState, gained: number, reveal: ClosestYearReveal | null) {
    const list: PlayerRow[] = pub?.players ?? [state.player];
    const board = list.map((p) => ({ id: p.id, name: p.name, total: p.score }));
    const rank = rankOf('closestYear', board, state.player.id);
    const got = new Map((reveal?.rows ?? []).map((r) => [r.playerId, { total: r.total }]));
    return h('section', { class: 'ph-standings', 'aria-label': 'Standings' },
      h('div', { class: 'ph-st-left' }, h('span', { class: 'ph-st-label' }, 'This round'),
        h('span', { class: 'ph-st-gain', 'data-points': String(gained) }, `+${gained.toLocaleString('en-US')}`)),
      h('div', { class: 'ph-st-right' }, h('span', { class: 'ph-st-label' }, 'Total · place'),
        h('span', { class: 'ph-st-total' }, `${state.player.score.toLocaleString('en-US')}${rank ? ` · ${ordinal(rank)} ` : ''}`,
          rank ? h('span', { class: 'of', 'data-own-rank': String(rank) }, `of ${list.length}`) : null),
        // After the first round everyone started level, so "up / down N places" says nothing yet.
        (reveal?.roundsPlayed ?? 0) > 1 ? placeMove(placeChange('closestYear', board, got, state.player.id)) : null));
  }

  /** The game ended on this round: "See final standings" instead of "Next song starts when the host is ready". */
  function finalFoot(state: MyState) {
    const id = state.round?.id;
    if (state.room.status !== 'over' || !id) return null;
    if (!finalReady(state)) return finaleNote(); // the winner is the host's to reveal first
    return bigButton('See final standings', { 'data-action': 'final' }, 'primary', () => { finalSeen = id; draw(); });
  }

  /**
   * May this phone show the final standings? Only once the host has put them up (settings.finalShown), or, if that never
   * comes (the host screen closed), CONFIG.net.finalWaitSeconds after this phone saw the game end.
   */
  function finalReady(state: MyState) {
    if (finalShownOn(state.room.settings)) return true;
    const id = state.round?.id ?? '';
    if (finalWaitFor !== id) {
      finalWaitFor = id; finalWaitOver = false;
      clearTimeout(finalWaitTimer);
      finalWaitTimer = setTimeout(() => { finalWaitOver = true; drawn = ''; draw(); }, CONFIG.net.finalWaitSeconds * 1000);
    }
    return finalWaitOver;
  }

  // ------------------------------------------------------------------ choose and draw
  function draw() {
    // Back in the lobby (or the room just went there): the lobby screen is phone.ts's, so a late read must not draw over it.
    if (stopped || !my || my.room.mode !== 'closest_year' || my.room.status === 'lobby' || pub?.room.status === 'lobby') return;
    const view = phoneView(my);
    const round = my.round;
    // Forget a local lock from an older round.
    if (localLock && localLock.roundId !== round?.id) localLock = null;

    let stage: string = view.stage;
    const locallyLocked = localLock && round && localLock.roundId === round.id && stage === 'answer';
    const finalResult = view.over && view.stage === 'result' && round?.status === 'revealed' && finalSeen !== round.id && !!view.mine && !watchingSudden(ctx(my), round) && (view.mine.year !== null || view.mine.typed.trim() !== '');
    if (view.over) stage = finalResult ? 'result' : finalReady(my) ? 'over' : 'finale';
    else if (locallyLocked) stage = 'locked';
    if (stage === 'locked' && round?.status === 'closed') stage = 'counting';
    const key = `${stage}|${view.over}|${view.over && finalReady(my)}|${round?.id ?? ''}|${view.score}|${view.mine ? view.mine.total : ''}|${normalizeSettings(my.room.settings).rounds}`;
    if (key === drawn) return;
    drawn = key;
    clearTimers();

    const c = ctx(my);
    let node: Node;
    if (stage === 'finale') node = finaleScreen(c);
    else if (stage === 'over') node = gameOverScreen(c, deps.onLeave, phone.rounds ? () => phone.rounds!(my!.room.game_no) : null);
    else if (stage === 'result') node = resultScreen(view, my);
    else if (stage === 'watching') node = watchScreen(c);
    else if (stage === 'counting') node = countingScreen(c);
    else if (stage === 'locked') {
      const a = my.answer;
      const l = localLock;
      node = lockedScreenFor(my, a?.locked ? a.year : l?.year ?? a?.year ?? null, a?.locked ? a.artist_guess : l?.artist ?? a?.artist_guess ?? '');
    } else if (stage === 'answer' && round) node = answerScreen(my);
    else node = waitingScreen(c);
    show(root, node);
    paintProgress();
  }

  return {
    onPublic,
    refresh,
    stop() { stopped = true; clearTimeout(retryTimer); clearTimeout(finalWaitTimer); clearTimers(); },
  };
}
