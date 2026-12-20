import {
  CONFIG, familyOf, NAME_TARGET_LABELS, sillyOf, audioOutput, blitzClock, blitzLive, formatSeconds, guessBoxStatus, nameTarget, normalizeSettings, ordinal,
  placeChange, rankOf, finalStandings, speedPaused, tiebreakRows, wrongSeenAt, type BlitzReveal, type BlitzRevealRow, type GuessBoxStatus, type NameTarget,
} from '../logic';
import { finalShownOn, winnerKey, winnerOf, type AnyBlitzReveal } from '../game';
import { startServerClock, type GuessRow, type PublicRoomState, type RoundRow, type ServerClock } from '../net';
import { h, show, type Child } from './dom';
import { icon, wave } from './kit';
import {
  bigButton, footNote, heroMessage, phoneScreen, placeMove, resultRow, songCard, stateRow, topRow, youChip, youSaid,
} from './phoneKit';
import { hostReady, songsCard } from './phoneShared';
import {
  suddenContenders, suddenGotScreen, suddenIntroScreen, suddenNext, suddenPlayHint, suddenResultScreen, type SuddenPhoneCtx,
} from './phoneSpeedSudden';
import { createGuessBox, guessRefusalText, type GuessBox } from './guessBox';
import { bankOf, suggesterFor } from './names';
import type { PhoneGame, PhoneGameDeps } from './phoneGame';
import type { Suggester } from '../logic';

/**
 * Blitz on a phone. Everything it shows comes from the public room state (the round's live timing, this player's own
 * guesses and, after the song, the reveal), so it needs no private reads. The answer screen is built once per song and
 * updated in place, so typing is never interrupted.
 *
 * Timing: answer times are measured on this phone. With the sound on the host's screen, from the song's start on the
 * server clock (live.startAt via net/clock.ts). With the sound on the phones, from when this phone's own audio started
 * playing (clipSegment.ts); the server keeps that time if it fits the arrival time (within 3 s), so a phone whose
 * clip buffered late is not punished for it.
 *
 * Sudden death (a full tie for 1st after the last song, as in Snippet; screens shared in phoneSpeedSudden.ts): the tied
 * players get the same answer box for the sudden-death song; everyone else watches.
 */
export function createPhoneBlitz(root: HTMLElement, deps: PhoneGameDeps): PhoneGame {
  const { phone, seat } = deps;
  let stopped = false;
  let pub: PublicRoomState | null = null;
  let clock: ServerClock | null = null;
  const serverNow = () => (clock ? clock.now() : (deps.now ?? Date.now)());
  let drawn = '';
  let box: GuessBox | null = null;
  /** The song the answer box was built for: a rebuild for the same song keeps what was typed. */
  let boxRound = '';
  let ticker: ReturnType<typeof setInterval> | undefined;
  /** The round whose typed answer was already sent when time ran out. */
  let autoSent = '';
  let suggester: Suggester | null = null;
  let suggesterFor_: NameTarget | null = null;
  /** Guesses this phone sent this song, until the public copy arrives (so "Checking…" shows at once). */
  let sent: GuessRow[] = [];
  /** When this phone first saw each wrong verdict (server ms): the 3 s wait runs from there. */
  const wrongSeen = new Map<string, number>();
  let sending = false;
  let sendError = '';
  /** Sound on the phones: the segment asked for (round|startAt) and when this phone's audio really started (local ms). */
  let audioKey = '';
  let audioStarted: { key: string; at: number } | null = null;
  let finalSeen = '';
  let finalWaitFor = '';
  let finalWaitOver = false;
  let finalWaitTimer: ReturnType<typeof setTimeout> | undefined;

  const me = () => pub?.players.find((p) => p.id === seat.playerId) ?? null;
  const settings = () => normalizeSettings(pub?.room.settings);
  const target = (): NameTarget => nameTarget(pub?.room.settings);
  const played = () => (typeof pub?.room.settings.roundsPlayed === 'number' ? (pub.room.settings.roundsPlayed as number) : 0);
  const contenders = () => suddenContenders(pub);
  const amContender = () => contenders().includes(seat.playerId);
  const sudden = (r: RoundRow | null) => r?.kind === 'sudden_death';
  const currentRound = (): RoundRow | null => {
    const r = pub?.round;
    return r && pub && r.game_no === pub.room.game_no && r.status !== 'skipped' ? r : null;
  };
  const myGuesses = (r: RoundRow): GuessRow[] => {
    const theirs = (pub?.guesses ?? []).filter((g) => g.round_id === r.id && g.player_id === seat.playerId);
    const extra = sent.filter((g) => g.round_id === r.id && !theirs.some((x) => x.id === g.id));
    return [...theirs, ...extra];
  };
  const status = (r: RoundRow): GuessBoxStatus => {
    const mine = myGuesses(r).map((g) => ({ tryNo: g.try_no, verdict: g.verdict, points: g.points, elapsed_ms: g.elapsed_ms, created_at: g.created_at }));
    const last = [...myGuesses(r)].sort((a, b) => b.try_no - a.try_no)[0];
    return guessBoxStatus(mine, serverNow(), last ? wrongSeen.get(last.id) ?? null : null);
  };

  function ensureClock() {
    if (clock || !phone.serverNow) return;
    clock = startServerClock({ serverNow: () => phone.serverNow!() });
  }
  function ensureSuggester() {
    const t = target();
    if (suggesterFor_ === t) return;
    suggesterFor_ = t; suggester = null;
    void suggesterFor(t, undefined, bankOf(familyOf(pub?.room.settings))).then((s) => { if (suggesterFor_ === t) suggester = s; }).catch(() => { suggesterFor_ = null; });
  }

  // ------------------------------------------------------------------ updates
  function onPublic(s: PublicRoomState) {
    pub = s;
    if (s.room.mode !== 'blitz' || s.room.status === 'lobby') { reset(); return; }
    ensureClock();
    ensureSuggester();
    const r = currentRound();
    if (r) {
      for (const g of myGuesses(r)) if (g.verdict === 'wrong' && !wrongSeen.has(g.id)) wrongSeen.set(g.id, wrongSeenAt(g.created_at, serverNow()));
      sent = sent.filter((g) => g.round_id === r.id);
    }
    syncAudio();
    draw();
  }

  function reset() {
    drawn = ''; sent = []; clearTicker(); box?.destroy(); box = null;
    // The phone's sound is shared by every game's screens: stop only a clip this game started (another game may be playing).
    if (audioKey) deps.sound?.stopSegment();
    audioKey = ''; audioStarted = null;
  }

  /** Sound on the phones: play this song's clip from 1.5 s at the song's start; stop when the song is over. */
  function syncAudio() {
    const s = pub;
    const r = currentRound();
    const live = blitzLive(r?.live);
    // Paused: stop; on Resume the timing has moved on, so the key changes and the clip starts again from where it stopped.
    const want = !!s && !!r && !!live && audioOutput(s.room.settings) === 'phones' && r.status === 'open' && !!r.clip_url && !speedPaused(r)
      && serverNow() < live.endsAt;
    if (!want) { if (audioKey) { deps.sound?.stopSegment(); audioKey = ''; } return; }
    const key = `${r!.id}|${live!.startAt}`;
    if (key === audioKey) return;
    audioKey = key;
    const offset = clock ? clock.offset() : 0;
    deps.sound?.segment({
      url: r!.clip_url!, offsetSeconds: sudden(r) ? CONFIG.speedSuddenDeath.clipStartSeconds : CONFIG.blitz.clipStartSeconds,
      startAt: live!.startAt - offset, lengthMs: live!.endsAt - live!.startAt,
    }, (at) => { audioStarted = { key, at }; });
  }

  /** This phone's answer time: from its own audio when it plays the song itself, else from the song's start on the server clock. */
  function elapsedMs(r: RoundRow): number {
    const live = blitzLive(r.live);
    if (audioStarted && audioStarted.key === `${r.id}|${live?.startAt}`) return Math.max(0, Math.round(Date.now() - audioStarted.at));
    return live ? Math.max(0, Math.round(serverNow() - live.startAt)) : 0;
  }

  // ------------------------------------------------------------------ sending
  async function send(text: string) {
    const r = currentRound();
    if (!r || sending) return;
    sending = true; sendError = '';
    paintPlay();
    let res;
    try {
      res = await phone.guess(r.id, {
        text, elapsedMs: elapsedMs(r), stage: 0, maxTries: CONFIG.blitz.maxTries, lockoutMs: CONFIG.blitz.lockoutMs, perStage: false,
      });
    } catch { res = null; }
    sending = false;
    if (stopped) return;
    if (!res) sendError = 'That did not go through. Check your connection and try again.';
    else if (res.ok) { sent.push(res.guess); box?.clear(); } // a miss starts the next try from an empty box
    else sendError = guessRefusalText(res.reason);
    draw();
    paintPlay();
  }

  // ------------------------------------------------------------------ pieces
  const chip = () => youChip(seat.name, `${(me()?.score ?? 0).toLocaleString('en-US')} pts`, { 'data-score': String(me()?.score ?? 0) });
  const songLabel = (done: boolean) => {
    if (sudden(currentRound()) || (contenders().length > 0 && pub?.room.status === 'playing')) return 'SUDDEN DEATH';
    const total = settings().blitzSongs;
    return `SONG ${Math.min(Math.max(1, played() + (done ? 0 : 1)), total)} / ${total}`;
  };
  const top = (done = false) => topRow(chip(), songLabel(done), songLabel(done) === 'SUDDEN DEATH');
  /** The shared sudden-death screens need the room, this player and this game's top row. */
  const sctx = (): SuddenPhoneCtx => ({ pub: pub!, playerId: seat.playerId, top, finalFoot });
  const word = () => (target() === 'artist' ? 'Name the artist' : 'Name the song');

  // The answer screen's live parts, repainted every tick.
  let timerNum: HTMLElement | null = null;
  let timerFill: HTMLElement | null = null;
  let subLine: HTMLElement | null = null;
  let pointsLine: HTMLElement | null = null;

  function playScreen() {
    box?.destroy();
    const label = NAME_TARGET_LABELS[target()];
    box = createGuessBox({
      label, placeholder: target() === 'artist' ? 'Who sings it?' : 'Song name?',
      suggest: (typed) => suggester?.suggest(typed) ?? [],
      onSubmit: (text) => void send(text),
      keepKey: `${seat.playerId}|${currentRound()?.id ?? ''}`,
      pile: sillyOf(pub?.room.settings) !== null, // silly mode (#/host/v2): drag letters out of a pile
    });
    timerNum = h('span', { class: 'n', 'data-countdown': '' });
    const timerBox = h('div', { class: 'timer-box', role: 'timer' }, timerNum, h('span', { class: 'u' }, 'sec'));
    timerFill = h('span', {});
    const bar = h('div', { class: 'timer-bar', role: 'progressbar', 'aria-label': 'Time left' }, timerFill);
    subLine = h('span', { class: 'ph-playing', 'data-playing': '' });
    pointsLine = h('div', { class: 'bz-points', 'data-points-now': '' });
    const sd = sudden(currentRound());
    const node = phoneScreen('answer', {
      cls: 'bz',
      attrs: { 'data-blitz': '', ...(sd ? { 'data-sudden': '' } : {}) },
      head: [top(), stateRow(word(), subLine, timerBox), bar, box.el],
      body: [h('div', { class: 'bz-now' }, wave('phone'), pointsLine,
        h('p', { class: 'ph-hint center' }, sd ? suddenPlayHint({ pub: pub!, playerId: seat.playerId }) : `Faster answers score more. ${CONFIG.blitz.maxTries} tries, close spelling is fine.`))],
    });
    return node;
  }

  /** Repaint the countdown, the points on offer and the box's state. Cheap; runs every tick. */
  function paintPlay() {
    const r = currentRound();
    if (!r || !box || !timerNum) return;
    const live = blitzLive(r.live);
    const c = blitzClock(live, serverNow());
    const seconds = live ? (live.endsAt - live.startAt) / 1000 : settings().blitzSeconds;
    const paused = speedPaused(r);
    timerNum.parentElement?.classList.toggle('paused', paused);
    timerFill!.parentElement?.classList.toggle('paused', paused);
    if (paused) {
      if (subLine!.dataset.on !== 'paused') { subLine!.dataset.on = 'paused'; subLine!.replaceChildren(icon('pause', 18), 'Paused'); }
      subLine!.setAttribute('data-paused', '');
    } else if (subLine!.dataset.on === 'paused') { subLine!.dataset.on = ''; subLine!.removeAttribute('data-paused'); }
    if (c.phase === 'ready') {
      const n = Math.max(1, Math.ceil(c.msToStart / 1000));
      timerNum.textContent = String(n);
      timerFill!.style.width = '100%';
      if (!paused) subLine!.replaceChildren(icon('clock', 18), 'Get ready');
      pointsLine!.textContent = `Starts in ${n}`;
    } else if (c.phase === 'playing') {
      timerNum.textContent = String(Math.ceil(c.msLeft / 1000));
      timerFill!.style.width = `${Math.min(100, (c.msLeft / (seconds * 1000)) * 100).toFixed(1)}%`;
      if (!paused && !subLine!.dataset.on) { subLine!.dataset.on = '1'; subLine!.replaceChildren(wave('small'), 'Song is playing'); }
      const now = Math.round(CONFIG.blitz.maxPoints - (CONFIG.blitz.maxPoints - CONFIG.blitz.minPoints) * Math.min(1, c.elapsedMs / (seconds * 1000)));
      pointsLine!.textContent = sudden(r) ? 'First to name it wins' : `Up to ${now} points`;
    } else {
      timerNum.textContent = '0';
      timerFill!.style.width = '0%';
    }

    const st = status(r);
    if (sending) { box.setDisabled(true, 'Sending…'); box.setStatus('Checking…', 'muted'); return; }
    if (paused && st.kind !== 'checking') {
      // Typing goes on (the box keeps what is typed); sending waits for the host to resume.
      if (box.el.dataset.lockUntil) { delete box.el.dataset.lockUntil; box.setDisabled(false); } // its countdown restarts on resume
      box.setDisabled(true, 'Paused'); box.setStatus('The host paused the game. Your time is frozen too.', 'muted');
      return;
    }
    if (st.kind === 'checking') { box.setDisabled(true, 'Checking…'); box.setStatus('Checking…', 'muted'); return; }
    if (st.kind === 'locked') {
      if (box.el.dataset.lockUntil !== String(st.until)) {
        box.el.dataset.lockUntil = String(st.until);
        box.setDisabled(false);
        box.lockout(st.until, serverNow, (s) => `Not it · try again in ${s}`, () => { delete box?.el.dataset.lockUntil; paintPlay(); });
      }
      return;
    }
    if (box.el.dataset.lockUntil) return; // the lockout is still counting down on its own
    if (c.phase === 'ready') { box.setDisabled(true, 'Get ready'); box.setStatus(''); return; }
    if (c.phase === 'over') { box.setDisabled(true, 'Time’s up'); return; }
    box.setDisabled(false);
    // Time is nearly up: send what is typed, once per song, so a half-sent answer still counts.
    if (c.phase === 'playing' && c.msLeft <= CONFIG.guessing.autoSendMs && st.kind === 'ready' && autoSent !== r.id) {
      autoSent = r.id;
      if (box.autoSend()) return;
    }
    if (sendError) box.setStatus(sendError, 'wrong');
    else if (st.kind === 'ready' && st.triesLeft < CONFIG.blitz.maxTries) box.setStatus(st.triesLeft === 1 ? 'Not it. Last try!' : `Not it. ${st.triesLeft} tries left.`, 'wrong');
    else box.setStatus('');
  }

  function gotScreen(st: Extract<GuessBoxStatus, { kind: 'right' }>) {
    return phoneScreen('got', {
      attrs: { 'data-got': String(st.points) },
      head: [top(), stateRow('Got it!', waitLine())],
      body: [heroMessage(icon('correct', 88, 'r-correct'), `Got it! ${st.points} points`,
        st.elapsedMs !== null ? `You named it in ${formatSeconds(st.elapsedMs)}.` : ''), gotCount()],
      foot: footNote('The answer shows on the host’s screen when the song ends'),
    });
  }
  const waitLine = () => (speedPaused(currentRound()) ? 'Paused by the host' : 'Wait for the song to end');
  const gotCount = () => h('p', { class: 'ph-hint center', 'data-got-count': '' });
  function paintGotCount() {
    const el = root.querySelector('[data-got-count]');
    const r = currentRound();
    if (!el || !r || !pub) return;
    const got = new Set((pub.guesses ?? []).filter((g) => g.round_id === r.id && g.verdict === 'right').map((g) => g.player_id)).size;
    const here = sudden(r) ? contenders().length : pub.players.filter((p) => p.connected).length;
    el.textContent = `${got} of ${here} got it so far`;
  }

  function outScreen() {
    return phoneScreen('out', {
      attrs: { 'data-out': '' },
      head: [top(), stateRow('Out of tries', waitLine())],
      body: [heroMessage(icon('miss', 88, 'r-miss'), 'Not this time', `You used both tries. The answer shows when the song ends.`), gotCount()],
      foot: footNote('The answer shows on the host’s screen when the song ends'),
    });
  }

  function timesUpScreen() {
    return phoneScreen('counting', {
      head: [top(), stateRow('Time’s up', 'The answer is coming up on the host’s screen')],
      body: [heroMessage(icon('clock', 88, 'ic-muted'), 'Time’s up', 'The answer is coming up on the host’s screen.')],
    });
  }

  function waitingScreen() {
    return phoneScreen('waiting', {
      head: [top()],
      body: [heroMessage(wave('phone'), 'Get ready', `The next song is coming up. ${word()} as fast as you can.`)],
      foot: h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'how-to-play' }, 'How to play'),
    });
  }

  function resultScreen(r: RoundRow) {
    const any = r.reveal as AnyBlitzReveal;
    if (any.kind === 'sudden_death') return suddenResultScreen(sctx(), r, any);
    const rv = any;
    const row: BlitzRevealRow | undefined = rv.rows.find((x) => x.playerId === seat.playerId);
    const lbl = NAME_TARGET_LABELS[rv.target];
    const lines: HTMLElement[] = [];
    if (!row || row.guesses.length === 0) {
      lines.push(resultRow({ kind: 'none', label: lbl, word: 'No answer', points: '0', attrs: { 'data-mark': 'none' } }));
    } else {
      const counted = row.guesses.find((g) => (g.override ?? g.checker) && g.elapsedMs === row.rightMs);
      for (const g of row.guesses) {
        const ok = g.override ?? g.checker;
        const scored = g === counted;
        lines.push(resultRow({
          kind: ok ? 'correct' : 'miss', label: youSaid(lbl, g.text), word: ok ? 'Got it' : 'Not it',
          detail: scored ? `${formatSeconds(g.elapsedMs)}${row.order ? ` · ${ordinal(row.order)} fastest` : ''}` : undefined,
          points: scored ? `+${row.points}` : '0', attrs: { 'data-mark': ok ? 'right' : 'wrong' },
        }));
      }
    }
    const done = pub!.room.status === 'over';
    return phoneScreen('result', {
      cls: 'bz-result',
      head: [top(true), stateRow('Song result', 'Everyone’s answers are on the host’s screen')],
      body: [songCard(rv.song), h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result' }, ...lines), standings(row?.points ?? 0, rv),
        rv.outcome.status === 'suddenDeath' ? suddenNext(sctx()) : null],
      foot: done ? finalFoot(r) : hostReady(),
    });
  }

  function standings(gained: number, rv: BlitzReveal) {
    const list = pub!.players;
    const board = list.map((p) => ({ id: p.id, name: p.name, total: p.score, hits: p.artist_hits }));
    const rank = rankOf('blitz', board, seat.playerId);
    const got = new Map(rv.rows.map((x) => [x.playerId, { total: x.points, hits: x.rightMs ?? 0 }]));
    return h('section', { class: 'ph-standings', 'aria-label': 'Standings' },
      h('div', { class: 'ph-st-left' }, h('span', { class: 'ph-st-label' }, 'This song'),
        h('span', { class: 'ph-st-gain', 'data-points': String(gained) }, `+${gained}`)),
      h('div', { class: 'ph-st-right' }, h('span', { class: 'ph-st-label' }, 'Total · place'),
        h('span', { class: 'ph-st-total', 'data-total': String(me()?.score ?? 0) }, `${me()?.score ?? 0}${rank ? ` · ${ordinal(rank)} ` : ''}`,
          rank ? h('span', { class: 'of', 'data-own-rank': String(rank) }, `of ${list.length}`) : null),
        rv.roundsPlayed > 1 ? placeMove(placeChange('blitz', board, got, seat.playerId)) : null));
  }

  function finalFoot(r: RoundRow): Child {
    if (!finalReady()) return footNote('The winner is coming up on the host’s screen');
    return bigButton('See final standings', { 'data-action': 'final' }, 'primary', () => { finalSeen = r.id; drawn = ''; draw(); });
  }
  function finalReady() {
    if (!pub) return false;
    if (finalShownOn(pub.room.settings)) return true;
    const id = pub.round?.id ?? '';
    if (finalWaitFor !== id) {
      finalWaitFor = id; finalWaitOver = false;
      clearTimeout(finalWaitTimer);
      finalWaitTimer = setTimeout(() => { finalWaitOver = true; drawn = ''; draw(); }, CONFIG.net.finalWaitSeconds * 1000);
    }
    return finalWaitOver;
  }

  function finaleScreen() {
    return phoneScreen('finale', {
      head: [topRow(chip(), 'GAME OVER')],
      body: [heroMessage(wave('phone'), 'That’s the last song', 'The winner is coming up on the host’s screen. Your final place shows here right after.')],
      foot: footNote('Watch the host’s screen'),
    });
  }

  /** Game over: your place, points, your fastest and average answer and songs named, and the top 5. */
  function overScreen() {
    const s = pub!;
    const win = winnerOf(s.room.settings);
    const rows = finalStandings('blitz', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score, hits: p.artist_hits })), winnerKey(win), tiebreakRows(s.round));
    const mine = rows.find((r) => r.id === seat.playerId);
    const winner = s.players.find((p) => p.id === (win?.winnerId ?? rows[0]?.id));
    const myScore = me()?.score ?? 0;
    const won = !!winner && winner.id === seat.playerId;
    const gap = winner ? winner.score - myScore : 0;
    const pts = `${myScore.toLocaleString('en-US')} points`;
    const co = win?.decidedBy === 'tie' ? s.players.filter((p) => win.coWinners.includes(p.id)) : [];
    const line = co.length > 1 ? (co.some((p) => p.id === seat.playerId) ? `${pts} · You tied for 1st!` : `${pts} · ${co.map((p) => p.name).join(' and ')} tied for 1st`)
      : won ? `${pts} · You won!` : !winner ? pts
      : gap > 0 ? `${pts} · ${gap.toLocaleString('en-US')} behind ${winner.name}`
        : `${pts} · ${winner.name} won the tiebreaker`;
    const tiles = h('section', { class: 'ph-tiles three', 'aria-label': 'Your game' });
    const tile = (n: string, l: string) => h('div', { class: 'ph-tile' }, h('span', { class: 'n' }, n), h('span', { class: 'l' }, l));
    const songs = songsCard();
    if (phone.rounds) {
      void phone.rounds(s.room.game_no).then((rounds) => {
        songs.fill(rounds);
        const rvs = rounds.filter((r) => r.status === 'revealed' && (r.reveal as AnyBlitzReveal | null)?.mode === 'blitz' && (r.reveal as AnyBlitzReveal).kind !== 'sudden_death')
          .map((r) => r.reveal as BlitzReveal);
        const myRows = rvs.map((rv) => rv.rows.find((x) => x.playerId === seat.playerId)).filter((x): x is BlitzRevealRow => !!x && x.rightMs !== null);
        const fastest = myRows.length ? Math.min(...myRows.map((x) => x.rightMs!)) : null;
        // Average over the songs you named (a miss has no answer time).
        const avg = myRows.length ? Math.round(myRows.reduce((t, x) => t + x.rightMs!, 0) / myRows.length) : null;
        tiles.replaceChildren(tile(`${myRows.length}/${rvs.length}`, 'songs named'), tile(fastest === null ? '–' : formatSeconds(fastest), 'fastest answer'),
          tile(avg === null ? '–' : formatSeconds(avg), 'average answer'));
      }, () => undefined);
    }
    const board = h('section', { class: 'ph-card ph-top5', 'aria-label': 'Top of the leaderboard' },
      ...rows.slice(0, 5).map((r) => {
        const you = r.id === seat.playerId;
        return h('div', { class: `ph-top5-row${you ? ' you' : ''}`, 'data-player': r.name },
          h('span', { class: `rk${r.rank === 1 ? ' first' : ''}` }, String(r.rank)),
          h('span', { class: 'nm' }, you ? `${r.name} (you)` : r.name),
          h('span', { class: 'pt' }, r.total.toLocaleString('en-US')));
      }));
    return phoneScreen('over', {
      attrs: winner ? { 'data-winner': winner.name } : {},
      head: [topRow(chip(), 'GAME OVER')],
      body: [
        h('div', { class: 'ph-place' },
          h('span', { class: 'ph-place-label' }, 'You finished'),
          h('span', { class: 'ph-place-n', 'data-own-rank': String(mine?.rank ?? '') }, mine ? ordinal(mine.rank) : '–'),
          h('span', { class: 'ph-place-line', 'data-final': '' }, line)),
        tiles, board, songs.el,
      ],
      foot: [footNote('Waiting for the host to start a new game'), deps.onLeave ? bigButton('Leave game', { 'data-action': 'leave' }, 'secondary', deps.onLeave) : null],
    });
  }

  // ------------------------------------------------------------------ choose and draw
  function stageOf(): { stage: string; key: string } {
    const s = pub!;
    const r = currentRound();
    const score = me()?.score ?? 0;
    const overrides = (rv: AnyBlitzReveal | null) => {
      const mine = rv?.rows?.find((x) => x.playerId === seat.playerId);
      return `${mine?.points ?? ''}|${mine?.guesses.map((g) => g.override).join(',') ?? ''}|${rv?.outcome.status ?? ''}`;
    };
    if (s.room.status === 'over') {
      const last = s.round;
      const rv = last?.reveal as AnyBlitzReveal | null;
      const mine = rv?.rows?.find((x) => x.playerId === seat.playerId);
      // A sudden-death result shows to everyone, tied or not (the others watched it), before the final standings.
      if (last?.status === 'revealed' && rv && finalSeen !== last.id && (rv.kind === 'sudden_death' || (mine && mine.guesses.length > 0))) {
        return { stage: 'result', key: `result|${last.id}|${score}|${finalReady()}|${overrides(rv)}` };
      }
      return finalReady() ? { stage: 'over', key: `over|${s.room.game_no}|${score}` } : { stage: 'finale', key: 'finale' };
    }
    if (!r) {
      return contenders().length > 0 ? { stage: 'sudden-intro', key: `sudden-intro|${contenders().join(',')}|${score}` } : { stage: 'waiting', key: `waiting|${played()}|${score}` };
    }
    if (r.status === 'revealed') {
      // The host's Count it / Reject changes the reveal and the score in two events, and the room's outcome (sudden-death
      // list, songs played) is a second write after the reveal: redraw on any of them.
      return { stage: 'result', key: `result|${r.id}|${score}|${s.players.length}|${overrides(r.reveal as AnyBlitzReveal | null)}|${contenders().join(',')}|${played()}` };
    }
    if (r.status === 'closed') return { stage: 'counting', key: `counting|${r.id}` };
    if (sudden(r) && !amContender()) return { stage: 'watching', key: `watching|${r.id}|${score}|${speedPaused(r)}` };
    const st = status(r);
    if (st.kind === 'right') return { stage: sudden(r) ? 'sd-got' : 'got', key: `got|${r.id}|${st.points}|${speedPaused(r)}` };
    if (st.kind === 'out') return { stage: 'out', key: `out|${r.id}|${speedPaused(r)}` };
    if (blitzClock(blitzLive(r.live), serverNow()).phase === 'over') return { stage: 'counting', key: `counting|${r.id}` };
    return { stage: 'play', key: `play|${r.id}|${score}` };
  }

  function clearTicker() { clearInterval(ticker); ticker = undefined; }

  function draw() {
    if (stopped || !pub || pub.room.mode !== 'blitz' || pub.room.status === 'lobby') return;
    const { stage, key } = stageOf();
    if (key === drawn) {
      if (stage === 'play') paintPlay();
      paintGotCount();
      return;
    }
    // Keep what was typed when the screen is rebuilt for the same song (a score change redraws the header).
    const keep = stage === 'play' && box && boxRound === currentRound()?.id ? box.value() : '';
    const hadFocus = !!box && document.activeElement === box.input;
    drawn = key;
    clearTicker();
    if (stage !== 'play') { box?.destroy(); box = null; timerNum = null; }
    boxRound = stage === 'play' ? currentRound()?.id ?? '' : '';
    const r = currentRound();
    let node: Node;
    if (stage === 'play') node = playScreen();
    else if (stage === 'got' && r) node = gotScreen(status(r) as Extract<GuessBoxStatus, { kind: 'right' }>);
    else if (stage === 'sd-got' && r) node = suddenGotScreen(sctx(), status(r) as Extract<GuessBoxStatus, { kind: 'right' }>, waitLine(), gotCount());
    else if (stage === 'sudden-intro' || stage === 'watching') node = suddenIntroScreen(sctx(), r);
    else if (stage === 'out') node = outScreen();
    else if (stage === 'counting') node = timesUpScreen();
    else if (stage === 'result') node = resultScreen(pub.round!);
    else if (stage === 'finale') node = finaleScreen();
    else if (stage === 'over') node = overScreen();
    else node = waitingScreen();
    show(root, node);
    if (stage === 'play' && box) {
      if (keep) { box.input.value = keep; box.input.dispatchEvent(new Event('input')); }
      if (hadFocus) box.focus();
      paintPlay();
    }
    paintGotCount();
    if (stage === 'play' || stage === 'got' || stage === 'sd-got' || stage === 'out') {
      // Ticks: the countdown and points on offer, the lockout, and the switch to "Time's up" when the song runs out.
      ticker = setInterval(() => { if (stopped) return; syncAudio(); draw(); }, 100);
    }
  }

  return {
    onPublic,
    // Back from the lock screen or a reconnect: redraw, but never throw away an answer box being typed in.
    async refresh() { if (pub && !drawn.startsWith('play|')) { drawn = ''; draw(); } else if (pub) draw(); },
    stop() {
      stopped = true; clearTicker(); clearTimeout(finalWaitTimer); box?.destroy();
      clock?.stop(); deps.sound?.stopSegment();
    },
  };
}
