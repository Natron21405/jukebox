import { artistBox, roomArtists } from './artistSuggest';
import { CONFIG, isPaused, normalizeSettings, rightSlotLabel, sillyOf, slotLabel, slotRange, timeLeftMs, yearRangeOf, type Card } from '../logic';
import { TimelineGame, finalShownOn, sendTimelineAnswer, timelinePhoneView, type TimelinePhoneView, type TimelineReveal } from '../game';
import type { MyState, PublicRoomState } from '../net';
import { h, show } from './dom';
import { icon, yearResult } from './kit';
import {
  artistInput, bigButton, card, errorLine, paintLockProgress, phoneScreen, resultRow, songCard, youSaid, type PhoneTimer,
} from './phoneKit';
import type { PhoneGame, PhoneGameDeps } from './phoneGame';
import {
  changeAnswerFoot, closeWithin, countingScreen, gameOverScreen, hostReady, liveHead, lockedScreen, quietHead, roundTimer, roundsPlayed, syncTiming,
  finaleNote, finaleScreen, watchingSudden, suddenNote, timesUpScreen, waitingScreen, watchScreen, type Ctx,
} from './phoneShared';
import { cardRow, createTimelinePicker, defaultTitle, type TimelinePicker, type TitleOf } from './timelinePicker';
import { createYearPicker, type YearPicker } from './yearPicker';
import { tiltTimeline, tiltYears, type Tilt } from './tilt';

/**
 * The Timeline screens on a phone (mockups D-PhoneTimeline, E-PhoneLockedTimeline, E-PhoneResultTimeline,
 * F-PhoneSuddenDeathPlay/Watch, E-PhoneGameOver with cards). Sudden death asks for a year with the year picker. It
 * redraws only when the stage or round changes, so typing is never interrupted. A pick is saved as you go.
 */
export function createPhoneTimeline(root: HTMLElement, deps: PhoneGameDeps): PhoneGame {
  const { phone, seat } = deps;
  const now = deps.now ?? Date.now;
  let stopped = false;
  let my: MyState | null = null;
  let pub: PublicRoomState | null = null;
  let seq = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastKey = '';
  let drawn = '';
  let slotPicker: TimelinePicker | null = null;
  let yearPick: YearPicker | null = null;
  let tilt: Tilt | null = null; // silly mode only
  let timer: PhoneTimer | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let cutoffTimer: ReturnType<typeof setTimeout> | undefined;
  let draft: { roundId: string; slot: number | null; year: number | null; artist: string } | null = null;
  // The game just ended: the last round's result shows first, until "See final standings" is tapped.
  let finalSeen = '';
  // Game over: how long this phone has waited for the host to show the final results (see finalReady).
  let finalWaitFor = '';
  let finalWaitOver = false;
  let finalWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let localLock: { roundId: string; slot: number | null; year: number | null; artist: string } | null = null;
  let lastYear: number | null = null;
  // Re-arms the answer screen's time-up cut-off after a pause or resume moved the end of the round.
  let rearm: (() => void) | null = null;
  // Titles of the songs already revealed this game (public), so earned cards read "1983  Glass Tides".
  let titles = new Map<string, string>();
  let titlesKey = '';

  const clearTimers = () => {
    clearTimeout(saveTimer); clearTimeout(cutoffTimer); rearm = null;
    timer?.stop(); timer = null;
    yearPick?.destroy(); yearPick = null; slotPicker = null;
    tilt?.stop(); tilt = null;
  };
  const ctx = (state: MyState): Ctx => ({ mode: 'timeline', seat, my: state, pub, now, liveRound: () => my?.round });
  const titleOf: TitleOf = (c) => (c.songId && titles.get(c.songId)) || defaultTitle(c);

  // ------------------------------------------------------------------ data
  async function refresh() {
    const mine = ++seq;
    const next = await phone.state().catch(() => null);
    if (stopped || mine !== seq) return;
    if (!next) { retryLater(); return; } // never stay on an old screen because one read failed
    my = next;
    draw();
    rearm?.(); // the fresh read may carry a new end time (a pause or resume whose event was missed)
    void loadTitles(next);
  }

  /** Read the revealed songs of this game once per round; fill the titles into whatever is on screen. */
  async function loadTitles(state: MyState) {
    const key = `${state.room.game_no}|${roundsPlayed(state.room.settings)}|${state.round?.status ?? ''}`;
    if (!phone.rounds || key === titlesKey) return;
    titlesKey = key;
    const rounds = await phone.rounds(state.room.game_no).catch(() => null);
    if (stopped || !rounds) return;
    const next = new Map<string, string>();
    for (const r of rounds) {
      const song = (r.reveal as TimelineReveal | null)?.song;
      if (song?.id && song.title) next.set(song.id, song.title);
    }
    if (next.size === titles.size && [...next].every(([k, v]) => titles.get(k) === v)) return;
    titles = next;
    if (slotPicker) slotPicker.retitle(titleOf); // the answer screen keeps its typing
    else if (my && root.querySelector('[data-component=card-row]')) { drawn = ''; draw(); }
  }

  /** A read failed: forget what we last drew so the same room state is handled again shortly. */
  function retryLater() {
    lastKey = '';
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (!stopped && pub) onPublic(pub); }, CONFIG.net.retrySeconds * 1000);
  }

  function onPublic(s: PublicRoomState) {
    pub = s;
    if (s.room.mode !== 'timeline' || s.room.status === 'lobby') { lastKey = ''; drawn = ''; my = null; clearTimers(); return; }
    const me = s.players.find((p) => p.id === seat.playerId);
    const key = `${s.room.status}|${finalShownOn(s.room.settings)}|${s.room.game_no}|${s.round?.id ?? ''}|${s.round?.status ?? ''}|${me?.timeline.length ?? ''}|${me?.artist_hits ?? ''}`; // artist hits change when the host overrides
    if (key !== lastKey) { lastKey = key; void refresh(); }
    if (syncTiming(my?.round, s.round)) rearm?.(); // the host paused or resumed: the timer follows on its own
    paintProgress();
  }

  function paintProgress() {
    if (!pub || !root.querySelector('[data-lock-progress]')) return;
    const p = TimelineGame.progress({ room: pub.room, players: pub.players, locked_player_ids: pub.locked ?? [] });
    paintLockProgress(root, p.locked, p.expected);
  }

  // ------------------------------------------------------------------ sending
  function save(lock: boolean) {
    if (!draft) return Promise.resolve(null);
    clearTimeout(saveTimer);
    return sendTimelineAnswer(phone, draft.roundId, { slot: draft.slot, year: draft.year, artist: draft.artist, lock });
  }
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void save(false).catch(() => undefined); }, CONFIG.yearPicker.saveDebounceMs);
  };

  // ------------------------------------------------------------------ screens
  const spaced = (range: string) => range.replace('–', ' – ');

  function lockedScreenFor(view: TimelinePhoneView, state: MyState, a: { slot: number | null; year: number | null; artist: string }) {
    const c = ctx(state);
    timer = roundTimer(c);
    const sudden = view.input === 'year';
    const attrs = { 'data-locked-slot': String(a.slot ?? ''), 'data-locked-year': String(a.year ?? '') };
    const roundId = state.round!.id;
    return lockedScreen(c, timer, sudden
      ? [{ label: 'Year', value: a.year === null ? '' : String(a.year), big: true, attrs }]
      : [
        { label: 'Goes between', value: a.slot === null ? '' : spaced(slotRange(view.timeline, a.slot)), attrs },
        { label: 'Artist', value: a.artist.trim() },
      ], changeAnswerFoot(() => changeAnswer(roundId, sudden ? { ...a, artist: '' } : a)));
  }

  /**
   * Change answer (feature A): take the lock back and reopen the answer screen with the same spot (or year) and artist,
   * the timer still running. If the round closed meanwhile, the normal locked / results flow carries on.
   */
  async function changeAnswer(roundId: string, a: { slot: number | null; year: number | null; artist: string }): Promise<'ok' | 'closed' | 'failed'> {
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
      const base = my.answer ?? { round_id: roundId, player_id: seat.playerId, artist_override: null };
      my = { ...my, answer: { ...base, slot: a.slot, year: a.year, artist_guess: a.artist, locked: false } };
    }
    drawn = ''; draw();
    void refresh();
    return 'ok';
  }

  /** D-PhoneTimeline: your timeline as a scrolling list of gaps; the artist card and Lock in pinned underneath. */
  function answerScreen(view: TimelinePhoneView, state: MyState) {
    const c = ctx(state);
    const round = state.round!;
    const roundId = round.id;
    const sudden = view.input === 'year';
    const saved = state.answer;
    const startArtist = sudden ? '' : saved?.artist_guess ?? '';
    draft = { roundId, slot: null, year: null, artist: startArtist };

    const lockBtn = bigButton('', { 'data-action': 'lock' });
    const artist = sudden ? null : artistInput(startArtist);
    const ready = () => (sudden ? !!yearPick?.touched() : slotPicker?.value() !== null && slotPicker?.value() !== undefined);
    const paintLock = () => {
      if (lockBtn.dataset.busy) return;
      lockBtn.disabled = !ready();
      lockBtn.textContent = !ready() ? (sudden ? 'Pick a year to lock in' : 'Pick a spot to lock in')
        : sudden ? `Lock in ${yearPick!.value()}`
        : `Lock in ${slotRange(view.timeline, slotPicker!.value()!)} · ${artist!.value.trim() || 'no artist'}`;
    };

    let picker: HTMLElement;
    if (sudden) {
      const savedYear = saved?.year ?? null;
      yearPick = createYearPicker({
        range: yearRangeOf(state.room.settings), initial: savedYear ?? lastYear, touched: savedYear !== null || lastYear !== null, // a year carried over from the last guess is an answer
        onChange: (y) => { draft!.year = y; lastYear = y; paintLock(); scheduleSave(); },
      });
      draft.year = savedYear ?? lastYear;
      picker = yearPick.el;
    } else {
      slotPicker = createTimelinePicker({
        timeline: view.timeline, initial: saved?.slot ?? null, titleOf,
        onChange: (s) => { draft!.slot = s; paintLock(); scheduleSave(); },
      });
      draft.slot = slotPicker.value();
      picker = slotPicker.el;
    }
    artist?.addEventListener('input', () => { draft!.artist = artist.value; paintLock(); scheduleSave(); });
    // Silly mode (#/host/v2): the pick rolls with the phone's tilt, and wherever it stops is the guess.
    if (sillyOf(state.room.settings) === 'tilt') {
      tilt?.stop();
      tilt = yearPick ? tiltYears(yearPick, yearRangeOf(state.room.settings)) : slotPicker ? tiltTimeline(slotPicker) : null;
      if (tilt && slotPicker) picker = h('div', { class: 'tilt-wrap' }, tilt.bar, picker);
    }

    const message = errorLine('', { 'data-message': 'answer' });
    message.hidden = true;
    paintLock();

    lockBtn.addEventListener('click', () => {
      if (!draft || !ready()) return;
      tilt?.stop();
      const d = { ...draft, slot: slotPicker ? slotPicker.value() : null, year: yearPick ? yearPick.value() : null, artist: artist?.value ?? '' };
      draft = d;
      lockBtn.disabled = true; lockBtn.dataset.busy = '1'; lockBtn.textContent = 'Locking in…';
      message.hidden = true;
      void (async () => {
        let r;
        try { r = await save(true); } catch { r = null; }
        if (stopped) return;
        if (r && (r.ok || r.reason === 'already-locked')) {
          localLock = { roundId, slot: d.slot, year: d.year, artist: d.artist };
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

    // Time is up: freeze the screen and send the latest pick at once, so a last-moment change still reaches the host
    // before it closes the round (the host waits CONFIG.host.closeGraceMs).
    const cutoff = () => {
      if (stopped || !draft || draft.roundId !== roundId) return;
      tilt?.stop();
      yearPick?.disable(); slotPicker?.disable();
      if (artist) { artist.readOnly = true; artist.blur(); }
      lockBtn.disabled = true; lockBtn.dataset.busy = '1'; lockBtn.textContent = 'Time is up';
      draft = { ...draft, slot: slotPicker ? slotPicker.value() : null, year: yearPick?.touched() ? yearPick.value() : null, artist: artist?.value ?? '' };
      if (draft.slot !== null || draft.year !== null || draft.artist.trim() !== '') void save(false).catch(() => undefined);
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
    if (sudden) {
      return phoneScreen('answer', {
        head: liveHead(c, 'Closest year wins', timer),
        body: [card('Year', 'closest wins', picker), suddenNote(c), message],
        foot: lockBtn,
      });
    }
    const node = phoneScreen('answer', {
      cls: 'list',
      head: liveHead(c, 'Place it', timer),
      body: [picker, message],
      foot: [
        card('Artist', 'Tiebreaker', artistBox(artist!, roomArtists(state.room.settings))),
        lockBtn,
      ],
    });
    // Bring a saved choice into view once the screen is on the page.
    requestAnimationFrame(() => node.querySelector('.tl-slot.chosen')?.scrollIntoView?.({ block: 'center' }));
    return node;
  }

  /** E-PhoneResultTimeline: Correct / Miss, the song, your timeline with the new card, the artist. */
  function resultScreen(view: TimelinePhoneView, state: MyState) {
    const c = ctx(state);
    const reveal = state.round?.reveal as TimelineReveal | null;
    const row = view.mine;
    const sudden = state.round?.kind === 'sudden_death';
    const played = reveal?.roundsPlayed ?? roundsPlayed(state.room.settings);
    // Joined while this song was playing: they had no timeline yet, so this song was never theirs (not "time's up").
    if (!sudden && view.timeline.length === 0) return waitingScreen(c);
    // Not in the tiebreaker: no "time's up" for a song they were never asked to answer, just the watch screen.
    if (watchingSudden(c, state.round)) return watchScreen(c);
    if (!row || (sudden ? row.year === null : row.slot === null && !row.typed.trim())) return timesUpScreen(c, played);
    const head = quietHead(c, sudden ? 'Tiebreaker result' : 'Round result', 'Everyone’s answers are on the host’s screen', true, played);

    if (sudden) {
      const yr = yearResult(row.year === null ? null : row.distance, closeWithin());
      return phoneScreen('result', {
        head,
        body: [
          songCard(reveal?.song),
          h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result' }, resultRow({
            kind: yr, label: youSaid('Year', String(row.year)), word: yr === 'correct' ? 'Correct' : yr === 'close' ? 'Close' : 'Miss',
            detail: row.distance === 0 ? 'exact year' : `off by ${row.distance}`, points: '', attrs: { 'data-mark': 'year' },
          })),
          h('div', { class: 'ph-note-card' }, 'Closest year wins the tiebreaker.'),
        ],
        foot: finalFoot(state) ?? hostReady(),
      });
    }

    const isNew = (cd: Card) => !!reveal && row.correct && cd.songId === reveal.song.id;
    // Where the player put it, read on the timeline as it was before this round's card went in.
    const before = view.timeline.filter((cd) => !isNew(cd));
    const where = row.slot === null ? null : slotLabel(before, row.slot);
    const verdict = row.slot === null
      ? { kind: 'none' as const, word: 'No placement', line: 'Time ran out before you picked a spot' }
      : row.correct
        ? { kind: 'correct' as const, word: 'Correct', line: `You placed it ${lowerFirst(where!)}` }
        : { kind: 'miss' as const, word: 'Miss', line: `You placed it ${lowerFirst(where!)}.${reveal ? ` It goes ${lowerFirst(rightSlotLabel(before, reveal.song.year))}.` : ''}` };
    const target = normalizeSettings(state.room.settings).targetCards;
    const toGo = target - view.timeline.length;
    const artistLine = row.typed.trim()
      ? h('section', { class: 'ph-card ph-artist-row', 'aria-label': 'Artist', 'data-artist-hit': String(row.artistHit), ...(row.artistNote && !row.artistHit ? { 'data-artist-note': row.artistNote } : {}) },
        icon(row.artistHit ? 'correct' : 'miss', 28, row.artistHit ? 'r-correct' : 'r-miss'),
        h('span', { class: 'ph-artist-said' }, ...youSaid('Artist', row.typed), !row.artistHit && row.artistNote ? h('span', { class: 'ph-artist-note' }, ` · ${row.artistNote}`) : null),
        h('span', { class: `ph-artist-word ${row.artistHit ? 'r-correct' : 'r-miss'}` }, row.artistHit ? 'Correct' : 'Miss'))
      : h('section', { class: 'ph-card ph-artist-row', 'aria-label': 'Artist', 'data-artist-hit': 'false' },
        icon('clock', 28, 'r-none'), h('span', { class: 'ph-artist-said' }, 'Artist'), h('span', { class: 'ph-artist-word r-none' }, 'No artist'));

    return phoneScreen('result', {
      cls: 'fill',
      head,
      body: [
        h('section', { class: 'ph-card ph-verdict', 'aria-label': 'Your result', 'data-correct': String(row.correct) },
          icon(verdict.kind === 'none' ? 'clock' : verdict.kind, 40, `r-${verdict.kind}`),
          h('div', { class: 'ph-verdict-text' }, h('span', { class: `ph-verdict-word r-${verdict.kind}` }, verdict.word), h('span', { class: 'ph-verdict-line' }, verdict.line))),
        songCard(reveal?.song),
        h('section', { class: 'ph-card ph-mytl', 'aria-label': 'Your timeline' },
          h('div', { class: 'ph-mytl-head' }, h('span', { class: 'ph-card-label muted' }, 'Your timeline'),
            h('span', { class: 'ph-card-note' }, toGo > 0 ? `${toGo} card${toGo === 1 ? '' : 's'} to go` : 'Target reached')),
          h('div', { class: 'ph-mytl-list' }, cardRow(view.timeline, isNew, titleOf))),
        artistLine,
      ],
      foot: finalFoot(state) ?? hostReady(),
    });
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
    if (stopped || !my || my.room.mode !== 'timeline' || my.room.status === 'lobby' || pub?.room.status === 'lobby') return;
    const view = timelinePhoneView(my);
    const round = my.round;
    if (localLock && localLock.roundId !== round?.id) localLock = null;

    let stage: string = view.stage;
    const finalResult = view.over && view.stage === 'result' && round?.status === 'revealed' && finalSeen !== round.id && !!view.mine && !watchingSudden(ctx(my), round) && (view.input === 'year' ? view.mine.year !== null : view.mine.slot !== null || view.mine.typed.trim() !== '');
    if (view.over) stage = finalResult ? 'result' : finalReady(my) ? 'over' : 'finale';
    else if (localLock && round && localLock.roundId === round.id && stage === 'answer') stage = 'locked';
    if (stage === 'locked' && round?.status === 'closed') stage = 'counting';
    const key = `${stage}|${view.over}|${view.over && finalReady(my)}|${round?.id ?? ''}|${view.timeline.length}|${view.artistHits}|${view.mine ? `${view.mine.correct}${view.mine.artistHit}` : ''}`;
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
      const from = a?.locked ? { slot: a.slot, year: a.year, artist: a.artist_guess } : l ?? { slot: a?.slot ?? null, year: a?.year ?? null, artist: a?.artist_guess ?? '' };
      node = lockedScreenFor(view, my, { slot: from.slot ?? null, year: from.year ?? null, artist: from.artist ?? '' });
    } else if (stage === 'answer' && round) node = answerScreen(view, my);
    else node = waitingScreen(c, view.timeline.length > 0 && h('section', { class: 'ph-card ph-mytl static', 'aria-label': 'Your timeline' },
      h('div', { class: 'ph-mytl-head' }, h('span', { class: 'ph-card-label muted' }, 'Your timeline'),
        h('span', { class: 'ph-card-note' }, `${view.timeline.length} of ${normalizeSettings(my.room.settings).targetCards} cards`)),
      cardRow(view.timeline, undefined, titleOf)));
    show(root, node);
    paintProgress();
  }

  return { onPublic, refresh, stop() { stopped = true; clearTimeout(retryTimer); clearTimeout(finalWaitTimer); clearTimers(); } };
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
