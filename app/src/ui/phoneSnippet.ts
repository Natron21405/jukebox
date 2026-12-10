import {
  CONFIG, NAME_TARGET_LABELS, audioOutput, blitzClock, blitzLive, clipName, finalStandings, formatSeconds, guessBoxStatus, nameTarget, normalizeSettings,
  ordinal, placeChange, rankOf, snippetBoxStatus, speedPaused, wrongSeenAt, liveSeg, snippetClock, snippetLive, tiebreakRows,
  type GuessBoxStatus, type NameTarget, type SnippetBoxStatus, type SnippetReveal, type SnippetRevealRow, type SnippetSuddenReveal, type Suggester,
} from '../logic';
import { finalShownOn, suddenDeathContenders, winnerOf, type AnyReveal } from '../game';
import { startServerClock, type GuessRow, type PublicRoomState, type RoundRow, type ServerClock } from '../net';
import { h, show, type Child } from './dom';
import { icon, wave } from './kit';
import {
  bigButton, footNote, heroMessage, phoneScreen, placeMove, resultRow, songCard, stateRow, topRow, youChip, youSaid,
} from './phoneKit';
import { hostReady } from './phoneShared';
import { createGuessBox, type GuessBox } from './guessBox';
import { suggesterFor } from './names';
import type { PhoneGame, PhoneGameDeps } from './phoneGame';

/**
 * Snippet on a phone. Like Blitz, everything comes from the public room state (the round's live timing, this player's
 * own guesses and, after the song, the reveal). The answer screen is built once per song and updated in place, so a
 * new clip never interrupts typing.
 *
 * Each clip: the box (with suggestions), Lock in and "Pass, play more". One guess or pass per clip. The host checks it
 * at once: "Got it on the 1-second clip! 1,000 points" (then this player watches the rest), or "Not it" (they try again
 * on the next clip). In sudden death the tied players get the Blitz box (2 tries, a wait after a wrong one); everyone
 * else watches.
 */
export function createPhoneSnippet(root: HTMLElement, deps: PhoneGameDeps): PhoneGame {
  const { phone, seat } = deps;
  const mode = 'snippet';
  let stopped = false;
  let pub: PublicRoomState | null = null;
  let clock: ServerClock | null = null;
  const serverNow = () => (clock ? clock.now() : (deps.now ?? Date.now)());
  let drawn = '';
  let box: GuessBox | null = null;
  let boxRound = '';
  let ticker: ReturnType<typeof setInterval> | undefined;
  let suggester: Suggester | null = null;
  let suggesterFor_: NameTarget | null = null;
  /** Guesses this phone sent this song, until the public copy arrives (so "Checking…" shows at once). */
  let sent: GuessRow[] = [];
  /** Sudden death: when this phone first saw each wrong verdict (server ms); the wait runs from there. */
  const wrongSeen = new Map<string, number>();
  let sending = false;
  let sendError = '';
  let errorStage = -1;
  let audioKey = '';
  /** Sudden death with the sound on the phones: when this phone's own audio really started (local ms), as in Blitz. */
  let audioStarted: { key: string; at: number } | null = null;
  let finalSeen = '';
  let finalWaitFor = '';
  let finalWaitOver = false;
  let finalWaitTimer: ReturnType<typeof setTimeout> | undefined;

  const me = () => pub?.players.find((p) => p.id === seat.playerId) ?? null;
  const settings = () => normalizeSettings(pub?.room.settings);
  const target = (): NameTarget => nameTarget(pub?.room.settings);
  const played = () => (typeof pub?.room.settings.roundsPlayed === 'number' ? (pub.room.settings.roundsPlayed as number) : 0);
  const contenders = () => suddenDeathContenders(pub?.room.settings ?? {});
  const amContender = () => contenders().includes(seat.playerId);
  const currentRound = (): RoundRow | null => {
    const r = pub?.round;
    return r && pub && r.game_no === pub.room.game_no && r.status !== 'skipped' ? r : null;
  };
  const sudden = (r: RoundRow | null) => r?.kind === 'sudden_death';
  const myGuesses = (r: RoundRow): GuessRow[] => {
    const theirs = (pub?.guesses ?? []).filter((g) => g.round_id === r.id && g.player_id === seat.playerId);
    const extra = sent.filter((g) => g.round_id === r.id && !theirs.some((x) => x.id === g.id));
    return [...theirs, ...extra];
  };
  const snipStatus = (r: RoundRow, stage: number): SnippetBoxStatus =>
    snippetBoxStatus(myGuesses(r).map((g) => ({ stage: g.stage, verdict: g.verdict, points: g.points })), stage);
  const sdStatus = (r: RoundRow): GuessBoxStatus => {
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
    void suggesterFor(t).then((s) => { if (suggesterFor_ === t) suggester = s; }).catch(() => { suggesterFor_ = null; });
  }

  // ------------------------------------------------------------------ updates
  function onPublic(s: PublicRoomState) {
    pub = s;
    if (s.room.mode !== mode || s.room.status === 'lobby') { reset(); return; }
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

  /** Sound on the phones: play this clip (or the sudden-death song) from 1.5 s at its start, for its length. */
  function syncAudio() {
    const s = pub;
    const r = currentRound();
    let plan: { key: string; startAt: number; endAt: number; offset: number } | null = null;
    // Paused: stop. Resume moves the timing on, so the key changes and the clip starts again (from where it stopped, or
    // in Snippet from the clip's start).
    if (s && r && r.status === 'open' && r.clip_url && audioOutput(s.room.settings) === 'phones' && !speedPaused(r)) {
      if (sudden(r)) {
        const live = blitzLive(r.live);
        if (live) plan = { key: `${r.id}|sd|${live.startAt}|${liveSeg(live)}`, startAt: live.startAt, endAt: live.endsAt, offset: CONFIG.snippet.suddenDeathClipStartSeconds };
      } else {
        const live = snippetLive(r.live);
        if (live) plan = { key: `${r.id}|${live.stage}|${live.startAt}|${liveSeg(live)}`, startAt: live.startAt, endAt: live.clipEndsAt, offset: CONFIG.snippet.clipStartSeconds };
      }
    }
    if (!plan || serverNow() >= plan.endAt) { if (audioKey) { deps.sound?.stopSegment(); audioKey = ''; } return; }
    if (plan.key === audioKey) return;
    audioKey = plan.key;
    const offset = clock ? clock.offset() : 0;
    const key = plan.key;
    deps.sound?.segment({ url: r!.clip_url!, offsetSeconds: plan.offset, startAt: plan.startAt - offset, lengthMs: plan.endAt - plan.startAt },
      (at) => { audioStarted = { key, at }; });
  }

  /**
   * Sudden death: this phone's answer time. With the sound on the phones, from when its own audio started (like Blitz:
   * a phone whose clip buffered late is not punished for it); otherwise from the song's start on the server clock.
   */
  function suddenElapsedMs(r: RoundRow): number {
    const live = blitzLive(r.live);
    if (live && audioStarted && audioStarted.key === `${r.id}|sd|${live.startAt}|${liveSeg(live)}`) return Math.max(0, Math.round(Date.now() - audioStarted.at));
    return live ? Math.max(0, Math.round(serverNow() - live.startAt)) : 0;
  }

  // ------------------------------------------------------------------ sending
  async function send(text: string, pass = false) {
    const r = currentRound();
    if (!r || sending) return;
    const sd = sudden(r);
    const live = sd ? blitzLive(r.live) : snippetLive(r.live);
    const stage = sd ? 0 : (live as ReturnType<typeof snippetLive>)?.stage ?? 0;
    sending = true; sendError = '';
    paintPlay();
    let res;
    try {
      res = await phone.guess(r.id, sd
        ? { text, elapsedMs: suddenElapsedMs(r), stage: 0, maxTries: CONFIG.blitz.maxTries, lockoutMs: CONFIG.blitz.lockoutMs, perStage: false }
        : {
          text: pass ? '' : text, pass, elapsedMs: pass || !live ? null : Math.max(0, Math.round(serverNow() - live.startAt)), stage,
          maxTries: CONFIG.snippet.clipSeconds.length, lockoutMs: 0, perStage: true,
        });
    } catch { res = null; }
    sending = false;
    if (stopped) return;
    errorStage = stage;
    if (!res) sendError = 'That did not go through. Check your connection and try again.';
    else if (res.ok) { sent.push(res.guess); if (!pass) box?.clear(); }
    else if (res.reason === 'round-closed' || res.reason === 'no-round') sendError = 'Too late: the song is over.';
    else if (res.reason === 'wrong-stage') sendError = 'Too late for that clip. Try this one.';
    else if (res.reason === 'locked-out') sendError = 'One moment, then try again.';
    else if (res.reason === 'paused') sendError = 'Paused: send it again when the song carries on.';
    else if (res.reason === 'not-started') sendError = 'Wait for the song to start, then send it.';
    draw();
    paintPlay();
  }

  // ------------------------------------------------------------------ pieces
  const chip = () => youChip(seat.name, `${(me()?.score ?? 0).toLocaleString('en-US')} pts`, { 'data-score': String(me()?.score ?? 0) });
  const songLabel = (done: boolean) => {
    if (sudden(currentRound()) || (contenders().length > 0 && pub?.room.status === 'playing')) return 'SUDDEN DEATH';
    const total = settings().snippetSongs;
    return `SONG ${Math.min(Math.max(1, played() + (done ? 0 : 1)), total)} / ${total}`;
  };
  const top = (done = false) => topRow(chip(), songLabel(done), songLabel(done) === 'SUDDEN DEATH');
  const word = () => (target() === 'artist' ? 'Name the artist' : 'Name the song');
  const what = () => NAME_TARGET_LABELS[target()].toLowerCase();
  const nameList = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
  const contenderNames = (exceptMe: boolean) => (pub?.players ?? []).filter((p) => contenders().includes(p.id) && (!exceptMe || p.id !== seat.playerId)).map((p) => p.name);

  // The answer screen's live parts, repainted every tick.
  let timerNum: HTMLElement | null = null;
  let timerFill: HTMLElement | null = null;
  let subLine: HTMLElement | null = null;
  let pointsLine: HTMLElement | null = null;
  let stepsEl: HTMLElement | null = null;
  let passBtn: HTMLButtonElement | null = null;

  function makeBox(lockLabel: string, extra?: Child) {
    box?.destroy();
    box = createGuessBox({
      label: NAME_TARGET_LABELS[target()], placeholder: target() === 'artist' ? 'Who sings it?' : 'What’s the song called?',
      suggest: (typed) => suggester?.suggest(typed) ?? [],
      onSubmit: (text) => void send(text),
      submitLabel: lockLabel, extra, keepKey: `${seat.playerId}|${currentRound()?.id ?? ''}`,
    });
    timerNum = h('span', { class: 'n', 'data-countdown': '' });
    timerFill = h('span', {});
    subLine = h('span', { class: 'ph-playing', 'data-playing': '' });
    pointsLine = h('div', { class: 'bz-points', 'data-points-now': '' });
    return box;
  }
  const timerBox = () => h('div', { class: 'timer-box', role: 'timer' }, timerNum, h('span', { class: 'u' }, 'sec'));
  const bar = () => h('div', { class: 'timer-bar', role: 'progressbar', 'aria-label': 'Time left' }, timerFill);

  function playScreen() {
    passBtn = h('button', { class: 'pbtn secondary sn-pass', type: 'button', 'data-action': 'pass', onclick: () => void send('', true) }, 'Pass, play more') as HTMLButtonElement;
    const b = makeBox('Lock in', passBtn);
    stepsEl = h('ol', { class: 'sn-steps', 'aria-label': 'Clips' },
      ...CONFIG.snippet.clipSeconds.map((secs, i) => h('li', { 'data-step': String(i) }, h('b', {}, `${secs}s`), h('span', {}, (CONFIG.snippet.points[i] ?? 0).toLocaleString('en-US')))));
    return phoneScreen('answer', {
      cls: 'bz sn',
      attrs: { 'data-snippet': '' },
      head: [top(), stateRow(word(), subLine, timerBox()), bar(), b.el],
      body: [h('div', { class: 'bz-now' }, stepsEl, pointsLine,
        h('p', { class: 'ph-hint center' }, 'One answer or pass per clip. The shorter the clip, the more points.'))],
    });
  }

  function sdPlayScreen() {
    const b = makeBox('Submit');
    stepsEl = null; passBtn = null;
    const others = contenderNames(true);
    return phoneScreen('answer', {
      cls: 'bz sn',
      attrs: { 'data-snippet': '', 'data-sudden': '' },
      head: [top(), stateRow(word(), subLine, timerBox()), bar(), b.el],
      body: [h('div', { class: 'bz-now' }, wave('phone'), pointsLine,
        h('p', { class: 'ph-hint center' }, `${others.length ? `Tied with ${nameList(others)}. ` : ''}${CONFIG.blitz.maxTries} tries, close spelling is fine.`))],
    });
  }

  /** Repaint the countdown and the box's state. Cheap; runs every tick. */
  function paintPlay() {
    const r = currentRound();
    if (!r || !box || !timerNum) return;
    if (sudden(r)) { paintSudden(r); return; }
    const live = snippetLive(r.live);
    const c = snippetClock(live, serverNow());
    const stage = c.stage;
    const last = stage >= CONFIG.snippet.clipSeconds.length - 1;
    const secs = CONFIG.snippet.clipSeconds[stage] ?? 0;
    const pts = (CONFIG.snippet.points[stage] ?? 0).toLocaleString('en-US');
    if (stepsEl) for (const li of stepsEl.querySelectorAll<HTMLElement>('[data-step]')) {
      const n = Number(li.dataset.step);
      li.classList.toggle('on', n === stage);
      li.classList.toggle('done', n < stage);
    }
    const total = live ? live.endsAt - live.startAt : 1;
    const paused = paintPaused(r);
    if (c.phase === 'ready') {
      timerNum.textContent = String(Math.max(1, Math.ceil(c.msToStart / 1000)));
      timerFill!.style.width = '100%';
      if (!paused) { subLine!.dataset.on = ''; subLine!.replaceChildren(icon('clock', 18), stage === 0 ? 'Get ready' : `Next clip: ${secs} seconds`); }
      pointsLine!.textContent = stage === 0 ? `Starts in ${Math.max(1, Math.ceil(c.msToStart / 1000))}` : `${secs}-second clip next · ${pts} points`;
    } else if (c.phase === 'clip' || c.phase === 'window') {
      const left = live!.endsAt - Math.min(serverNow(), live!.pausedAt ?? Infinity);
      timerNum.textContent = String(Math.ceil(left / 1000));
      timerFill!.style.width = `${Math.min(100, (left / total) * 100).toFixed(1)}%`;
      const on = c.phase === 'clip' ? 'clip' : 'window';
      if (!paused && subLine!.dataset.on !== on) {
        subLine!.dataset.on = on;
        subLine!.replaceChildren(...(on === 'clip' ? [wave('small'), `${secs}-second clip playing`] : [icon('clock', 18), 'Answer now']));
      }
      pointsLine!.textContent = `Worth ${pts} points`;
    } else {
      timerNum.textContent = '0';
      timerFill!.style.width = '0%';
    }

    const st = snipStatus(r, stage);
    const setPass = (on: boolean) => { if (passBtn) passBtn.disabled = !on; };
    if (sending) { box.setDisabled(true, 'Sending…'); box.setStatus('Checking…', 'muted'); setPass(false); return; }
    if (st.kind === 'checking') { box.setDisabled(true, 'Checking…'); box.setStatus('Checking…', 'muted'); setPass(false); return; }
    if (paused && st.kind === 'ready') {
      box.setDisabled(true, 'Paused'); setPass(false);
      box.setStatus(c.phase === 'clip' ? 'The host paused the game. This clip plays again when it carries on.' : 'The host paused the game.', 'muted');
      return;
    }
    if (st.kind === 'done') {
      box.setDisabled(true, last ? 'Done' : 'Wait');
      setPass(false);
      if (st.verdict === 'wrong') box.setStatus(last ? 'Not it. The answer shows when the song ends.' : 'Not it. Try again on the next clip.', 'wrong');
      else box.setStatus(last ? 'Passed. The answer shows when the song ends.' : 'Passed. The next clip is coming.', 'muted');
      return;
    }
    if (c.phase === 'over') { box.setDisabled(true, 'Time’s up'); setPass(false); return; }
    if (c.phase === 'ready') {
      box.setDisabled(true, 'Get ready'); setPass(false);
      if (st.kind === 'ready' && st.last === 'wrong') box.setStatus('Not it. Try again on this clip.', 'wrong');
      else box.setStatus('');
      return;
    }
    box.setDisabled(false);
    setPass(true);
    if (sendError && errorStage === stage) box.setStatus(sendError, 'wrong');
    else if (st.kind === 'ready' && st.last === 'wrong') box.setStatus('Not it. Try again on this clip.', 'wrong');
    else box.setStatus('');
  }

  function paintSudden(r: RoundRow) {
    const live = blitzLive(r.live);
    const c = blitzClock(live, serverNow());
    const seconds = live ? (live.endsAt - live.startAt) / 1000 : CONFIG.snippet.suddenDeathSeconds;
    const paused = paintPaused(r);
    if (c.phase === 'ready') {
      const n = Math.max(1, Math.ceil(c.msToStart / 1000));
      timerNum!.textContent = String(n);
      timerFill!.style.width = '100%';
      if (!paused) subLine!.replaceChildren(icon('clock', 18), 'Get ready');
      pointsLine!.textContent = `Starts in ${n}`;
    } else if (c.phase === 'playing') {
      timerNum!.textContent = String(Math.ceil(c.msLeft / 1000));
      timerFill!.style.width = `${Math.min(100, (c.msLeft / (seconds * 1000)) * 100).toFixed(1)}%`;
      if (!paused && !subLine!.dataset.on) { subLine!.dataset.on = '1'; subLine!.replaceChildren(wave('small'), 'Song is playing'); }
      pointsLine!.textContent = 'First to name it wins';
    } else {
      timerNum!.textContent = '0';
      timerFill!.style.width = '0%';
    }
    const st = sdStatus(r);
    const b = box!;
    if (sending) { b.setDisabled(true, 'Sending…'); b.setStatus('Checking…', 'muted'); return; }
    if (paused && st.kind !== 'checking') {
      if (b.el.dataset.lockUntil) { delete b.el.dataset.lockUntil; b.setDisabled(false); } // its countdown restarts on resume
      b.setDisabled(true, 'Paused'); b.setStatus('The host paused the game. Your time is frozen too.', 'muted');
      return;
    }
    if (st.kind === 'checking') { b.setDisabled(true, 'Checking…'); b.setStatus('Checking…', 'muted'); return; }
    if (st.kind === 'locked') {
      if (b.el.dataset.lockUntil !== String(st.until)) {
        b.el.dataset.lockUntil = String(st.until);
        b.setDisabled(false);
        b.lockout(st.until, serverNow, (s) => `Not it · try again in ${s}`, () => { delete box?.el.dataset.lockUntil; paintPlay(); });
      }
      return;
    }
    if (b.el.dataset.lockUntil) return;
    if (c.phase === 'ready') { b.setDisabled(true, 'Get ready'); b.setStatus(''); return; }
    if (c.phase === 'over') { b.setDisabled(true, 'Time’s up'); return; }
    b.setDisabled(false);
    if (sendError) b.setStatus(sendError, 'wrong');
    else if (st.kind === 'ready' && st.triesLeft < CONFIG.blitz.maxTries) b.setStatus(st.triesLeft === 1 ? 'Not it. Last try!' : `Not it. ${st.triesLeft} tries left.`, 'wrong');
    else b.setStatus('');
  }

  /** Paused by the host: the timer box, bar and status line say so (like the other games). Returns whether it is paused. */
  function paintPaused(r: RoundRow): boolean {
    const paused = speedPaused(r);
    timerNum?.parentElement?.classList.toggle('paused', paused);
    timerFill?.parentElement?.classList.toggle('paused', paused);
    if (paused) {
      if (subLine!.dataset.on !== 'paused') { subLine!.dataset.on = 'paused'; subLine!.replaceChildren(icon('pause', 18), 'Paused'); }
      subLine!.setAttribute('data-paused', '');
    } else if (subLine!.dataset.on === 'paused') { subLine!.dataset.on = ''; subLine!.removeAttribute('data-paused'); }
    return paused;
  }
  const waitLine = (text: string) => (speedPaused(currentRound()) ? 'Paused by the host' : text);
  const gotCount = () => h('p', { class: 'ph-hint center', 'data-got-count': '' });
  function paintGotCount() {
    const el = root.querySelector('[data-got-count]');
    const r = currentRound();
    if (!el || !r || !pub) return;
    const got = new Set((pub.guesses ?? []).filter((g) => g.round_id === r.id && g.verdict === 'right').map((g) => g.player_id)).size;
    const here = sudden(r) ? contenders().length : pub.players.filter((p) => p.connected).length;
    el.textContent = `${got} of ${here} got it so far`;
  }

  function gotScreen(st: Extract<SnippetBoxStatus, { kind: 'got' }>) {
    return phoneScreen('got', {
      attrs: { 'data-got': String(st.points), 'data-clip': String(st.stage) },
      head: [top(), stateRow('Got it!', waitLine('Watch the rest of the song'))],
      body: [heroMessage(icon('correct', 88, 'r-correct'), `Got it on the ${clipName(st.stage).replace('-', '\u2011')}!`, `${st.points.toLocaleString('en-US')} points`), gotCount()],
      foot: footNote('The answer shows on the host’s screen when the song ends'),
    });
  }

  function sdGotScreen(st: Extract<GuessBoxStatus, { kind: 'right' }>) {
    return phoneScreen('got', {
      attrs: { 'data-got': 'sudden', 'data-sudden': '' },
      head: [top(), stateRow('Got it!', waitLine('Wait for the song to end'))],
      body: [heroMessage(icon('correct', 88, 'r-correct'), 'Got it!', st.elapsedMs !== null ? `You named it in ${formatSeconds(st.elapsedMs)}.` : ''), gotCount()],
      foot: footNote('Who was first shows on the host’s screen when the song ends'),
    });
  }

  function outScreen() {
    return phoneScreen('out', {
      attrs: { 'data-out': '' },
      head: [top(), stateRow('Out of tries', waitLine('Wait for the song to end'))],
      body: [heroMessage(icon('miss', 88, 'r-miss'), 'Not this time', 'You used both tries. The answer shows when the song ends.'), gotCount()],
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
      body: [heroMessage(wave('phone'), 'Get ready', `The next song is coming up. It starts with a 1-second clip. ${word()} on the shortest clip you can.`)],
      foot: h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'how-to-play' }, 'How to play'),
    });
  }

  /** Before (and between) sudden-death songs: the explainer, for the tied players and for everyone else. */
  function suddenIntroScreen() {
    const names = contenderNames(false);
    if (amContender()) {
      const others = contenderNames(true);
      return phoneScreen('waiting', {
        attrs: { 'data-sudden-intro': 'play' },
        head: [top()],
        body: [heroMessage(wave('phone'), 'Sudden death!',
          `You’re tied for 1st${others.length ? ` with ${nameList(others)}` : ''}. The song just plays: first to name the ${what()} wins. ${CONFIG.blitz.maxTries} tries.`)],
        foot: footNote('Get ready: it starts when the host presses play'),
      });
    }
    return phoneScreen('watching', {
      attrs: { 'data-sudden-intro': 'watch' },
      head: [top(), speedPaused(currentRound()) ? stateRow('Paused', 'The host paused the game') : null],
      body: [heroMessage(wave('phone'), names.length === 2 ? `${names[0]} vs ${names[1]}` : 'Sudden death',
        `${names.length > 2 ? `${nameList(names)} are` : 'They’re'} tied for 1st. The song just plays and the first to name it wins. Sit back and watch the host’s screen.`)],
      foot: footNote('Final standings come after the tiebreaker'),
    });
  }

  /** Under a result when sudden death comes next: what happens, for the tied players and for everyone else. */
  function suddenNext() {
    const others = contenderNames(true);
    const names = contenderNames(false);
    return h('div', { class: 'ph-note-card', 'data-sudden-note': amContender() ? 'play' : 'watch' },
      h('b', {}, 'Sudden death next! '),
      amContender()
        ? `You’re tied for 1st${others.length ? ` with ${nameList(others)}` : ''}. The song just plays: first to name the ${what()} wins.`
        : `${nameList(names)} are tied for 1st. The song just plays and the first to name it wins. You watch this one.`);
  }

  function resultScreen(r: RoundRow) {
    const rv = r.reveal as AnyReveal;
    if (rv.kind === 'sudden_death') return suddenResultScreen(r, rv);
    const row: SnippetRevealRow | undefined = rv.rows.find((x) => x.playerId === seat.playerId);
    const lbl = NAME_TARGET_LABELS[rv.target];
    const lines: HTMLElement[] = [];
    if (!row || (row.guesses.length === 0 && row.passes.length === 0)) {
      lines.push(resultRow({ kind: 'none', label: lbl, word: 'No answer', points: '0', attrs: { 'data-mark': 'none' } }));
    } else {
      for (const g of row.guesses) {
        const ok = g.override ?? g.checker;
        const scored = ok && g.stage === row.stage;
        lines.push(resultRow({
          kind: ok ? 'correct' : 'miss', label: youSaid(lbl, g.text), word: ok ? 'Got it' : 'Not it',
          detail: `${CONFIG.snippet.clipSeconds[g.stage]}s clip`,
          points: scored ? `+${row.points}` : '0', attrs: { 'data-mark': ok ? 'right' : 'wrong', 'data-stage': String(g.stage) },
        }));
      }
      if (row.stage === null && row.guesses.length === 0) {
        lines.push(resultRow({ kind: 'none', label: lbl, word: 'Passed', points: '0', attrs: { 'data-mark': 'pass' } }));
      }
    }
    const done = pub!.room.status === 'over';
    return phoneScreen('result', {
      cls: 'bz-result',
      head: [top(true), stateRow('Song result', 'Everyone’s answers are on the host’s screen')],
      body: [songCard(rv.song), h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result' }, ...lines), standings(row?.points ?? 0, rv),
        rv.outcome.status === 'suddenDeath' ? suddenNext() : null],
      foot: done ? finalFoot(r) : hostReady(),
    });
  }

  function suddenResultScreen(r: RoundRow, rv: SnippetSuddenReveal) {
    const row = rv.rows.find((x) => x.playerId === seat.playerId);
    const lbl = NAME_TARGET_LABELS[rv.target];
    const lines: HTMLElement[] = [];
    if (row) {
      if (row.guesses.length === 0) lines.push(resultRow({ kind: 'none', label: lbl, word: 'No answer', points: '—', attrs: { 'data-mark': 'none' } }));
      const counted = row.guesses.find((g) => (g.override ?? g.checker) && g.elapsedMs === row.rightMs);
      for (const g of row.guesses) {
        const ok = g.override ?? g.checker;
        lines.push(resultRow({
          kind: ok ? 'correct' : 'miss', label: youSaid(lbl, g.text), word: ok ? 'Got it' : 'Not it',
          detail: g === counted ? `${formatSeconds(g.elapsedMs)}${row.order ? ` · ${ordinal(row.order)}` : ''}` : undefined,
          points: '—', attrs: { 'data-mark': ok ? 'right' : 'wrong' },
        }));
      }
    }
    const o = rv.outcome;
    const winner = o.status === 'winner' ? pub!.players.find((p) => p.id === o.winnerId) : null;
    const line = o.status === 'suddenDeath' ? 'Still tied: one more song.' : winner ? (winner.id === seat.playerId ? 'You won the tiebreaker!' : `${winner.name} won the tiebreaker.`) : '';
    const done = pub!.room.status === 'over';
    return phoneScreen('result', {
      cls: 'bz-result',
      attrs: { 'data-sudden': '' },
      head: [top(true), stateRow('Sudden death', line)],
      body: [songCard(rv.song), ...(lines.length ? [h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result' }, ...lines)] : []),
        o.status === 'suddenDeath' ? suddenNext() : h('p', { class: 'ph-hint center', 'data-sudden-line': '' }, line)],
      foot: done ? finalFoot(r) : hostReady(),
    });
  }

  function standings(gained: number, rv: SnippetReveal) {
    const list = pub!.players;
    const board = list.map((p) => ({ id: p.id, name: p.name, total: p.score }));
    const rank = rankOf('snippet', board, seat.playerId);
    const got = new Map(rv.rows.map((x) => [x.playerId, { total: x.points }]));
    return h('section', { class: 'ph-standings', 'aria-label': 'Standings' },
      h('div', { class: 'ph-st-left' }, h('span', { class: 'ph-st-label' }, 'This song'),
        h('span', { class: 'ph-st-gain', 'data-points': String(gained) }, `+${gained}`)),
      h('div', { class: 'ph-st-right' }, h('span', { class: 'ph-st-label' }, 'Total · place'),
        h('span', { class: 'ph-st-total', 'data-total': String(me()?.score ?? 0) }, `${me()?.score ?? 0}${rank ? ` · ${ordinal(rank)} ` : ''}`,
          rank ? h('span', { class: 'of', 'data-own-rank': String(rank) }, `of ${list.length}`) : null),
        rv.roundsPlayed > 1 ? placeMove(placeChange('snippet', board, got, seat.playerId)) : null));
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

  /** Game over: your place, points, songs named and your shortest clip, and the top 5. */
  function overScreen() {
    const s = pub!;
    const win = winnerOf(s.room.settings);
    const rows = finalStandings('snippet', s.players.map((p) => ({ id: p.id, name: p.name, total: p.score })), win?.winnerId ?? null, tiebreakRows(s.round));
    const mine = rows.find((r) => r.id === seat.playerId);
    const winner = s.players.find((p) => p.id === (win?.winnerId ?? rows[0]?.id));
    const myScore = me()?.score ?? 0;
    const won = !!winner && winner.id === seat.playerId;
    const gap = winner ? winner.score - myScore : 0;
    const line = won ? `${myScore.toLocaleString('en-US')} points · You won!` : !winner ? `${myScore.toLocaleString('en-US')} points`
      : gap > 0 ? `${myScore.toLocaleString('en-US')} points · ${gap.toLocaleString('en-US')} behind ${winner.name}` : `${myScore.toLocaleString('en-US')} points · ${winner.name} won the tiebreaker`;
    const tiles = h('section', { class: 'ph-tiles', 'aria-label': 'Your game' });
    const tile = (n: string, l: string) => h('div', { class: 'ph-tile' }, h('span', { class: 'n' }, n), h('span', { class: 'l' }, l));
    if (phone.rounds) {
      void phone.rounds(s.room.game_no).then((rounds) => {
        const rvs = rounds.filter((r) => r.status === 'revealed' && (r.reveal as AnyReveal | null)?.mode === 'snippet' && (r.reveal as AnyReveal).kind === 'normal').map((r) => r.reveal as SnippetReveal);
        const myRows = rvs.map((rv) => rv.rows.find((x) => x.playerId === seat.playerId)).filter((x): x is SnippetRevealRow => !!x && x.stage !== null);
        const best = myRows.length ? Math.min(...myRows.map((x) => x.stage!)) : null;
        tiles.replaceChildren(tile(`${myRows.length}/${rvs.length}`, 'songs named'), tile(best === null ? '–' : `${CONFIG.snippet.clipSeconds[best]}s`, 'shortest clip'));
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
        tiles, board,
      ],
      foot: [footNote('Waiting for the host to start a new game'), deps.onLeave ? bigButton('Leave game', { 'data-action': 'leave' }, 'secondary', deps.onLeave) : null],
    });
  }

  // ------------------------------------------------------------------ choose and draw
  function stageOf(): { stage: string; key: string } {
    const s = pub!;
    const r = currentRound();
    const score = me()?.score ?? 0;
    const overrides = (rv: AnyReveal | null) => {
      const mine = (rv?.rows as Array<{ playerId: string; points: number; guesses: Array<{ override: boolean | null }> }> | undefined)?.find((x) => x.playerId === seat.playerId);
      return `${mine?.points ?? ''}|${mine?.guesses.map((g) => g.override).join(',') ?? ''}|${rv?.outcome.status ?? ''}`;
    };
    if (s.room.status === 'over') {
      const last = s.round;
      const rv = last?.reveal as AnyReveal | null;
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
      // The room's outcome (sudden-death list, songs played) is a second write after the reveal: redraw when it lands.
      return { stage: 'result', key: `result|${r.id}|${score}|${s.players.length}|${overrides(r.reveal as AnyReveal | null)}|${contenders().join(',')}|${played()}` };
    }
    if (r.status === 'closed') return { stage: 'counting', key: `counting|${r.id}` };
    if (sudden(r)) {
      const p = speedPaused(r);
      if (!amContender()) return { stage: 'watching', key: `watching|${r.id}|${score}|${p}` };
      const st = sdStatus(r);
      if (st.kind === 'right') return { stage: 'sd-got', key: `sd-got|${r.id}|${p}` };
      if (st.kind === 'out') return { stage: 'out', key: `out|${r.id}|${p}` };
      if (blitzClock(blitzLive(r.live), serverNow()).phase === 'over') return { stage: 'counting', key: `counting|${r.id}` };
      return { stage: 'play', key: `sd-play|${r.id}|${score}` };
    }
    const live = snippetLive(r.live);
    const c = snippetClock(live, serverNow());
    const st = snipStatus(r, c.stage);
    if (st.kind === 'got') return { stage: 'got', key: `got|${r.id}|${st.points}|${speedPaused(r)}` };
    if (c.phase === 'over' && c.stage >= CONFIG.snippet.clipSeconds.length - 1) return { stage: 'counting', key: `counting|${r.id}` };
    return { stage: 'play', key: `play|${r.id}|${score}` };
  }

  function clearTicker() { clearInterval(ticker); ticker = undefined; }

  function draw() {
    if (stopped || !pub || pub.room.mode !== mode || pub.room.status === 'lobby') return;
    const { stage, key } = stageOf();
    if (key === drawn) {
      if (stage === 'play') paintPlay();
      paintGotCount();
      return;
    }
    const keep = stage === 'play' && box && boxRound === currentRound()?.id ? box.value() : '';
    const hadFocus = !!box && document.activeElement === box.input;
    drawn = key;
    clearTicker();
    if (stage !== 'play') { box?.destroy(); box = null; timerNum = null; }
    boxRound = stage === 'play' ? currentRound()?.id ?? '' : '';
    const r = currentRound();
    let node: Node;
    if (stage === 'play') node = sudden(r) ? sdPlayScreen() : playScreen();
    else if (stage === 'got' && r) node = gotScreen(snipStatus(r, snippetLive(r.live)?.stage ?? 0) as Extract<SnippetBoxStatus, { kind: 'got' }>);
    else if (stage === 'sd-got' && r) node = sdGotScreen(sdStatus(r) as Extract<GuessBoxStatus, { kind: 'right' }>);
    else if (stage === 'out') node = outScreen();
    else if (stage === 'counting') node = timesUpScreen();
    else if (stage === 'result') node = resultScreen(pub.round!);
    else if (stage === 'finale') node = finaleScreen();
    else if (stage === 'over') node = overScreen();
    else if (stage === 'sudden-intro' || stage === 'watching') node = suddenIntroScreen();
    else node = waitingScreen();
    show(root, node);
    if (stage === 'play' && box) {
      if (keep) { box.input.value = keep; box.input.dispatchEvent(new Event('input')); }
      if (hadFocus) box.focus();
      paintPlay();
    }
    paintGotCount();
    if (stage === 'play' || stage === 'got' || stage === 'sd-got' || stage === 'out') {
      ticker = setInterval(() => { if (stopped) return; syncAudio(); draw(); }, 100);
    }
  }

  return {
    onPublic,
    async refresh() { if (pub && !drawn.startsWith('play|') && !drawn.startsWith('sd-play|')) { drawn = ''; draw(); } else if (pub) draw(); },
    stop() {
      stopped = true; clearTicker(); clearTimeout(finalWaitTimer); box?.destroy();
      clock?.stop(); deps.sound?.stopSegment();
    },
  };
}
