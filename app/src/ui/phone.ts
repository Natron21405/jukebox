import { keepScreenAwake } from './wakeLock';
import { CONFIG, MODE_LABELS, cleanRoomCode, gameFactsLine, nameKey, normalizeSettings, suggestName, type GameMode } from '../logic';
import {
  JOIN_MESSAGES, SEAT_KEY, joinGame, leaveSeat, renameSeat, findSeat, startPhoneSession, watchRoom, ROOM_NOT_FOUND,
  type Backend, type KV, type PhoneSession, type PublicRoomState, type StoredSeat,
} from '../net';
import { h, show } from './dom';
import { HOME_HASH } from './route';
import { icon, logoMark, wave } from './kit';
import { bigButton, brandMark, errorLine, heroMessage, phoneScreen, topRow, youChip } from './phoneKit';
import type { PhoneGame } from './phoneGame';
import { PHONE_SCREENS, makeAll } from './modeScreens';
import { createPhoneAudio, type PhoneClipPlayer } from './phoneAudio';
import { openPhoneGuide, openSyncedGuide, type PhoneGuide, type SyncedGuide } from './phoneGuide';
import { guideContext, tutorialStep } from './tutorial';

export interface PhoneDeps {
  backend: Backend;
  kv: KV;
  /** Code from the join link (`#/join/ABCD`), if any. */
  initialCode: string;
  /**
   * A fresh visit (Join game, a link): always the join form, with a small "Go back in" card when this phone was in a
   * game a short while ago. Off for a page reload, so a phone that reloads itself mid-game (or that a player refreshes)
   * goes straight back in.
   */
  confirmRejoin?: boolean;
  /** Reload the page ("Reload and rejoin" on the Reconnecting screen). */
  reload?: () => void;
  /** Plays the clip on this phone when the room's sound is set to Phones (injectable for tests). */
  audio?: PhoneClipPlayer;
}
export interface PhoneApp { stop(): Promise<void> }

const MODE_NAME: Record<GameMode, string> = MODE_LABELS;

/**
 * The phone outside a round: Join (D-PhoneJoin, F-PhoneJoinError), the lobby wait (E-PhoneLobby), the host ended or
 * removed you (F-PhoneHostEnded) and the Reconnecting cover (F-PhoneReconnecting). In a game, the mode's own screens
 * (phoneGame.ts, phoneTimeline.ts) draw. A refresh restores the seat from the remembered token.
 */
export async function mountPhone(root: HTMLElement, deps: PhoneDeps): Promise<PhoneApp> {
  const { backend, kv } = deps;
  let session: PhoneSession | null = null;
  let unwatch: (() => unknown) | null = null;
  let unconn: (() => void) | null = null;
  let state: PublicRoomState | null = null;
  let seat: StoredSeat | null = null;
  let stopped = false;
  // One screen set per mode; each draws only while the room is in its own mode and not in the lobby.
  let games: Partial<Record<GameMode, PhoneGame>> | null = null;
  const eachGame = (fn: (g: PhoneGame) => void) => { for (const g of Object.values(games ?? {})) if (g) fn(g); };
  const inGame = (s: PublicRoomState | null) => !!s && s.room.status !== 'lobby';
  // The Change name form is open (lobby only). Room updates leave it alone, so typing is never interrupted.
  let renaming = false;
  // Sound on the phones: follows every room update, silent unless the host chose Phones on the setup screen.
  const sound = createPhoneAudio({ player: deps.audio });
  const awake = keepScreenAwake();
  // The lobby's sound card turns from "Turn on sound" to "Test sound" once any tap has let this phone play.
  sound.onSoundReady(() => setTimeout(() => { if (!stopped && seat && !renaming && state && !inGame(state) && sound.onPhones()) renderSeat(); }, 0));
  // How to play on your own: only from the Get ready screen's button (for someone who joined after the shared tutorial).
  let guide: PhoneGuide | null = null;
  // A player who joins a game already under way gets the walkthrough straight away (Skip tutorial at the top), and it
  // stays open through a song until they finish or skip it: they chose to read it, and they missed the shared one.
  let offerGuide = false;
  let guideStays = false;
  const openGuide = (stays = false) => {
    if (!state || guide || stopped) return;
    guideStays = stays;
    guide = openPhoneGuide(document.body, state.room.mode as GameMode, guideContext(state.room.settings), () => { guide = null; guideStays = false; });
  };
  // The shared tutorial after lobby Start: the same step as the host's screen, until the host finishes or skips it.
  let synced: SyncedGuide | null = null;
  const syncTutorial = (s: PublicRoomState | null) => {
    const step = s && inGame(s) && !s.round ? tutorialStep(s.room.settings) : null;
    if (step === null || (synced && synced.mode !== s!.room.mode)) { synced?.close(); synced = null; }
    if (step === null || !s) return;
    guide?.close(); guide = null;
    synced ??= openSyncedGuide(document.body, s.room.mode as GameMode, guideContext(s.room.settings));
    synced.show(step);
  };
  const howToClick = (e: Event) => {
    if ((e.target as Element | null)?.closest?.('[data-action=how-to-play]')) openGuide();
  };
  root.addEventListener('click', howToClick);

  // The Reconnecting cover lives beside the root, so the game screens can keep drawing underneath it.
  const cover = h('div', { class: 'ph-cover', 'data-reconnecting': '' });
  cover.hidden = true;
  root.after(cover);
  let downTimer: ReturnType<typeof setTimeout> | undefined;
  // The host screen left (closed, reloaded or cut off): a second cover, "Waiting for the host…", then "has closed".
  const hostCover = h('div', { class: 'ph-cover', 'data-host-away': '' });
  hostCover.hidden = true;
  cover.after(hostCover);
  let unhost: (() => void) | null = null;
  let hostHere: boolean | null = null;
  let hostTimers: Array<ReturnType<typeof setTimeout>> = [];

  const endSession = async () => {
    awake.set(false);
    const s = session, u = unwatch;
    eachGame((g) => g.stop()); games = null;
    guide?.close(); guide = null;
    synced?.close(); synced = null;
    unconn?.(); unconn = null;
    unhost?.(); unhost = null;
    clearTimeout(downTimer); cover.hidden = true;
    clearHostTimers(); hostCover.hidden = true; hostHere = null;
    session = null; unwatch = null; state = null; seat = null;
    sound.update(null);
    if (u) await Promise.resolve(u()).catch(() => undefined);
    if (s) await s.stop().catch(() => undefined);
  };

  // ------------------------------------------------------------------ join form
  const brandTop = () => h('div', { class: 'ph-logo' }, logoMark(84), h('div', { class: 'ph-logo-name' }, 'One Track Mind'), h('div', { class: 'ph-logo-tag' }, 'Name the song. Guess the year. Beat your friends.'));

  /** The way back into the game this phone was just in: a card on the join form, never in its place. */
  const backCard = (last: StoredSeat) => h('section', { class: 'ph-back', 'aria-label': 'Your last game', 'data-back': last.code },
    h('div', { class: 'ph-back-text' }, h('div', { class: 'ph-back-label' }, `Still playing in ${last.code}?`), h('div', { class: 'ph-back-name' }, `You were ${last.name}`)),
    h('button', { class: 'pbtn secondary small', type: 'button', 'data-action': 'rejoin', onclick: () => void enter(last) }, 'Go back in'));

  /** Built once per visit, so typing is never interrupted by a re-render. */
  function renderJoin(opts: { codeError?: string; nameError?: string; prefill?: { code?: string; name?: string }; back?: StoredSeat } = {}) {
    const len = CONFIG.lobby.roomCodeLength;
    const code = h('input', {
      class: 'code-input', id: 'code', name: 'code', type: 'text', inputmode: 'text', autocomplete: 'off',
      autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', maxlength: len,
      value: cleanRoomCode(opts.prefill?.code ?? deps.initialCode), 'aria-describedby': 'code-msg',
    });
    const boxes = Array.from({ length: len }, () => h('div', { class: 'code-box' }));
    const name = h('input', {
      class: 'ph-input name-input', id: 'name', name: 'name', type: 'text', autocomplete: 'off', autocapitalize: 'words', autocorrect: 'off',
      spellcheck: 'false', maxlength: CONFIG.maxNameLength, placeholder: 'Nickname, e.g. Sam', value: opts.prefill?.name ?? '', 'aria-describedby': 'name-msg',
    });
    const codeHint = h('div', { class: 'ph-field-hint' }, 'It’s on the host’s screen.');
    const codeMsg = h('div', { class: 'ph-msg', id: 'code-msg', 'data-message': 'code' });
    const nameMsg = h('div', { class: 'ph-msg name-msg', id: 'name-msg', 'data-message': 'name' });
    const btn = bigButton('Join game', { type: 'submit', 'data-action': 'join' });

    // An error stays until the field it is about changes.
    let codeBad: string | null = null; // the code that failed
    let nameBad: string | null = null; // the name that was taken
    let busy = false;

    const paint = () => {
      const c = code.value;
      const err = codeBad !== null && c === codeBad;
      boxes.forEach((b, i) => {
        b.textContent = c.charAt(i);
        b.classList.toggle('next', document.activeElement === code && !err && i === Math.min(c.length, len - 1));
        b.classList.toggle('bad', err);
      });
      code.setAttribute('aria-invalid', String(err));
      codeHint.hidden = !codeMsg.hidden;
      if (busy) return;
      const nm = name.value.trim();
      const reason = c.length < len ? 'Enter the room code'
        : err ? 'Fix the room code'
        : nm === '' ? 'Add your name'
        : nameBad !== null && nameKey(nm) === nameKey(nameBad) ? 'Pick another name'
        : '';
      btn.disabled = reason !== '';
      btn.textContent = reason || 'Join game';
    };
    const sayCode = (msg: string | Array<string | Node> | null) => {
      codeMsg.replaceChildren();
      codeMsg.hidden = !msg;
      if (msg) codeMsg.append(errorLine(Array.isArray(msg) ? h('span', {}, ...msg) : msg));
    };
    const sayName = (msg: string | null, suggestion?: string) => {
      nameMsg.replaceChildren();
      nameMsg.hidden = !msg;
      if (!msg) return;
      nameMsg.append(errorLine(msg, {}, suggestion ? h('button', {
        class: 'ph-suggest', type: 'button', 'data-action': 'use-suggestion',
        onclick: () => { name.value = suggestion; sayName(null); paint(); name.focus(); },
      }, `Use ${suggestion}`) : null));
    };

    code.addEventListener('input', () => {
      const c = cleanRoomCode(code.value).slice(0, len);
      if (c !== code.value) code.value = c;
      if (codeBad !== null && c !== codeBad) { codeBad = null; sayCode(null); }
      paint();
      if (c.length === len && !name.value) name.focus();
    });
    for (const ev of ['focus', 'blur']) code.addEventListener(ev, paint);
    name.addEventListener('input', () => {
      if (nameBad !== null && nameKey(name.value) !== nameKey(nameBad)) { nameBad = null; sayName(null); }
      paint();
    });

    const form = h('form', { class: 'ph-join', novalidate: true },
      h('div', { class: 'ph-join-fields' },
        opts.back && backCard(opts.back),
        h('label', { class: 'ph-field-label', for: 'code' }, 'Room code'),
        h('div', { class: 'code-boxes' }, h('div', { class: 'code-box-row', 'aria-hidden': 'true' }, ...boxes), code),
        codeHint, codeMsg,
        h('label', { class: 'ph-field-label name-label', for: 'name' }, 'Your name'),
        name, nameMsg),
      h('div', { class: 'ph-foot' }, btn));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void (async () => {
        const c = cleanRoomCode(code.value);
        if (c.length < len || !name.value.trim() || busy) { paint(); return; }
        busy = true; btn.disabled = true; btn.textContent = 'Joining…';
        try {
          const r = await joinGame(backend, kv, { code: c, name: name.value });
          if (stopped) return;
          busy = false;
          // The walkthrough is for someone new to this game; a player taking their own seat back (same name) skips it.
          if (r.ok) { await enter(r.seat, r.kind === 'new'); return; }
          if (r.reason === 'no-room') { codeBad = c; sayCode(['No game uses ', h('b', {}, c), '. Check the code on the host’s screen.']); }
          else if (r.reason === 'full') { codeBad = c; sayCode(JOIN_MESSAGES.full); }
          else if (r.reason === 'closed') { codeBad = c; sayCode(JOIN_MESSAGES.closed); }
          else if (r.reason === 'taken') {
            nameBad = name.value;
            const clean = name.value.trim().replace(/\s+/g, ' ');
            const next = suggestName(clean);
            sayName(`${clean} is taken. Try ${next}?`, next);
          } else sayName(r.message || JOIN_MESSAGES[r.reason]);
          paint();
        } catch {
          busy = false;
          sayName('Could not reach the game. Check your connection and try again.');
          paint();
        }
      })();
    });

    show(root, h('main', { class: 'screen phone ph join', 'data-page': 'join' },
      h('a', { class: 'pbtn quiet small ph-home', href: HOME_HASH, 'data-action': 'home' }, icon('home', 20), 'Home'), brandTop(), form));
    sayCode(opts.codeError ?? null);
    if (opts.codeError) codeBad = code.value;
    sayName(opts.nameError ?? null);
    paint();
  }

  // ------------------------------------------------------------------ in the room (lobby)
  /** The lobby header, the "You're in" hero and the Game card (shared by the waiting screen and the Change name form). */
  function seatTop(s: PublicRoomState | null, me: StoredSeat) {
    const mode = (s?.room.mode ?? 'closest_year') as GameMode;
    // The same facts as the host's lobby line, from the mode registry ("Song title · 15 songs · 20 s per song").
    const detail = s && gameFactsLine(mode, s.room.settings);
    return {
      head: [topRow(brandMark(), `ROOM ${me.code}`)],
      hero: heroMessage(icon('joined', 72), `You’re in, ${me.name}`, 'Keep an eye on the host’s screen. The game starts soon.', { 'data-you': me.name }),
      game: s && h('section', { class: 'ph-card ph-game', 'aria-label': 'Game settings' },
        h('div', { class: 'ph-card-label muted' }, 'Game'),
        h('div', { class: 'ph-game-mode', 'data-mode': mode }, MODE_NAME[mode]),
        h('div', { class: 'ph-card-note plain' }, detail)),
    };
  }

  /**
   * Sound on the phones: say so in the lobby, with a beep to check the volume (the tap also lets the songs play). A phone
   * that has not been tapped yet (it came back by itself after a refresh) gets a clear "Turn on sound" button, because an
   * iPhone stays silent until it is tapped once.
   */
  function soundCard() {
    const ready = sound.soundReady();
    const note = h('div', { class: 'ph-card-note plain' }, ready ? 'The songs play on this phone. Turn your volume up.' : 'The songs play on this phone. Tap Turn on sound, then turn your volume up.');
    const test = h('button', { class: `pbtn ${ready ? 'secondary' : 'primary'} small`, type: 'button', 'data-action': 'test-sound' }, icon('speaker', 20), ready ? 'Test sound' : 'Turn on sound');
    test.addEventListener('click', () => {
      void sound.test().then((ok) => {
        note.textContent = ok ? 'Heard a beep? You are set. No beep: turn the volume up.' : 'This phone would not play sound. Try tapping again.';
      });
    });
    return h('section', { class: 'ph-card ph-sound', 'aria-label': 'Sound', 'data-sound': 'phones' },
      h('div', { class: 'ph-card-head' }, h('span', { class: 'ph-card-label muted' }, 'Sound'), test),
      note);
  }

  function renderSeat() {
    if (!seat) return;
    const s = state;
    if (renaming) {
      if (!s || s.room.status === 'lobby') return; // the form stays as it is
      renaming = false;
    }
    const me = seat;
    // Everyone with a seat is listed; someone who dropped is dimmed and marked away, never missing.
    const isHere = (p: { id: string; connected: boolean }) => p.connected || p.id === me.playerId;
    const all = s ? s.players : [];
    const here = all.filter(isHere);
    const away = all.length - here.length;
    const top = seatTop(s, me);
    const lobby = s?.room.status === 'lobby';
    show(root, phoneScreen('lobby', {
      attrs: { 'data-state': 'waiting' },
      head: top.head,
      body: [
        top.hero,
        top.game,
        s && sound.onPhones() && soundCard(),
        s && h('section', { class: 'ph-card ph-players', 'aria-label': 'Players' },
          h('div', { class: 'ph-card-head' }, h('span', { class: 'ph-card-label muted' }, 'Players'), h('span', { class: 'ph-card-note plain', 'data-count': String(here.length) }, `${here.length} here${away ? ` · ${away} away` : ''}`)),
          h('div', { class: 'ph-name-chips' }, ...all.map((p) => h('span', { class: `ph-name-chip${p.id === me.playerId ? ' you' : ''}${isHere(p) ? '' : ' away'}`, 'data-player': p.name },
            p.id === me.playerId ? `${p.name} (you)` : isHere(p) ? p.name : `${p.name} · away`)))),
      ],
      foot: [
        // Feature F: names can change only while the room is in the lobby.
        lobby && bigButton('Change name', { 'data-action': 'change-name' }, 'secondary', () => { renaming = true; renderRename(); }),
        h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'leave', onclick: () => void leave() }, 'Leave room'),
      ],
    }));
  }

  /**
   * Change name (feature F, E-PhoneLobby): the Players card makes way for a "New name" field with the Join screen's
   * look and errors ("Sam is taken. Try Sam2?" + Use Sam2). Save is pinned at the bottom, Cancel under it.
   */
  function renderRename() {
    if (!seat) return;
    const me = seat;
    const top = seatTop(state, me);
    const input = h('input', {
      class: 'ph-input name-input', id: 'new-name', name: 'new-name', type: 'text', autocomplete: 'off', autocapitalize: 'words',
      autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'done', maxlength: CONFIG.maxNameLength, value: me.name, 'aria-describedby': 'rename-msg',
    });
    const msg = h('div', { class: 'ph-msg name-msg', id: 'rename-msg', 'data-message': 'rename' });
    msg.hidden = true;
    const save = bigButton('Save', { 'data-action': 'save-name' });
    const cancel = bigButton('Cancel', { 'data-action': 'cancel-rename' }, 'secondary', () => { renaming = false; renderSeat(); });
    let bad: string | null = null; // the name that was taken
    let busy = false;

    const paint = () => {
      if (busy) return;
      const nm = input.value.trim();
      const reason = nm === '' ? 'Add your name' : bad !== null && nameKey(nm) === nameKey(bad) ? 'Pick another name' : '';
      save.disabled = reason !== '';
      save.textContent = reason || 'Save';
    };
    const say = (text: string | null, suggestion?: string) => {
      msg.replaceChildren();
      msg.hidden = !text;
      if (!text) return;
      msg.append(errorLine(text, {}, suggestion ? h('button', {
        class: 'ph-suggest', type: 'button', 'data-action': 'use-suggestion',
        onclick: () => { input.value = suggestion; bad = null; say(null); paint(); input.focus(); },
      }, `Use ${suggestion}`) : null));
    };
    input.addEventListener('input', () => {
      if (bad !== null && nameKey(input.value) !== nameKey(bad)) { bad = null; say(null); }
      paint();
    });

    const submit = async () => {
      if (busy || save.disabled || !seat) return;
      busy = true; save.disabled = true; save.textContent = 'Saving…';
      try {
        const r = await renameSeat(backend, kv, seat, input.value);
        if (stopped || !renaming) return;
        busy = false;
        if (r.ok) { renaming = false; renderSeat(); return; }
        if (r.reason === 'no-seat') { renaming = false; void gone('check'); return; }
        if (r.reason === 'not-lobby') { renaming = false; renderSeat(); return; } // the game started meanwhile
        if (r.reason === 'taken') {
          bad = input.value;
          const clean = input.value.trim().replace(/\s+/g, ' ');
          const next = suggestName(clean);
          say(`${clean} is taken. Try ${next}?`, next);
        } else say(r.message);
      } catch {
        busy = false;
        say('Could not reach the game. Check your connection and try again.');
      }
      paint();
    };
    save.addEventListener('click', () => void submit());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } });

    show(root, phoneScreen('lobby', {
      attrs: { 'data-state': 'renaming' },
      head: top.head,
      body: [
        top.hero,
        top.game,
        h('section', { class: 'ph-rename', 'aria-label': 'Change name' },
          h('label', { class: 'ph-field-label', for: 'new-name' }, 'New name'),
          input, msg),
      ],
      foot: [save, cancel],
    }));
    paint();
    input.focus();
  }

  // ------------------------------------------------------------------ the room is gone, or you were removed
  function renderEnded(kind: 'ended' | 'kicked', code: string, name: string) {
    show(root, phoneScreen('ended', {
      attrs: { 'data-page': 'ended', 'data-ended': kind },
      head: [topRow(brandMark(), '')],
      body: [kind === 'ended'
        ? heroMessage(icon('ended', 88, 'ic-muted'), 'The host ended the game', `Room ${code} is closed. Thanks for playing!`)
        : heroMessage(icon('ended', 88, 'ic-muted'), 'The host removed you from the room', 'You can join again with a different name.')],
      foot: bigButton('Join another game', { 'data-action': 'join-another' }, 'primary',
        () => renderJoin(kind === 'kicked' ? { prefill: { code, name: '' } } : {})),
    }));
  }

  async function gone(kind: 'ended' | 'kicked' | 'check') {
    if (!seat) return;
    const { code, name, roomId } = seat;
    let k = kind;
    if (k === 'check') k = (await backend.getRoom(roomId).catch(() => undefined)) === null ? 'ended' : 'kicked';
    await endSession();
    leaveSeat(kv);
    if (!stopped) renderEnded(k, code, name);
  }

  async function leave() {
    const keep = seat ? { code: seat.code } : undefined;
    await endSession();
    leaveSeat(kv);
    if (!stopped) renderJoin({ prefill: keep });
  }

  // ------------------------------------------------------------------ reconnecting
  function coverHead() {
    const me = state?.players.find((p) => p.id === seat!.playerId);
    const stat = !me ? '' : state!.room.mode === 'timeline' ? `${me.timeline.length}/${normalizeSettings(state!.room.settings).targetCards} cards` : `${me.score.toLocaleString('en-US')} pts`;
    return [topRow(youChip(seat!.name, stat), `ROOM ${seat!.code}`)];
  }
  function paintCover() {
    if (!seat) return;
    cover.replaceChildren(phoneScreen('reconnecting', {
      head: coverHead(),
      body: [heroMessage(wave('phone', 'idle'), 'Reconnecting…', 'Your seat and score are saved. Keep this page open and it will catch up on its own.')],
      foot: [
        h('div', { class: 'ph-field-hint center' }, 'Still stuck after a few seconds?'),
        bigButton('Reload and rejoin', { 'data-action': 'reload' }, 'secondary', () => (deps.reload ?? (() => location.reload()))()),
      ],
    }));
  }
  function onConnection(ok: boolean) {
    clearTimeout(downTimer);
    if (ok) {
      if (!cover.hidden) {
        cover.hidden = true;
        if (inGame(state)) void games?.[state!.room.mode as GameMode]?.refresh();
        // This phone was the one cut off: give presence a fresh chance to find the host before blaming it.
        if (hostHere !== true) armHostTimers();
      }
      return;
    }
    downTimer = setTimeout(() => {
      if (!stopped && seat) { paintCover(); cover.hidden = false; hostCover.hidden = true; }
    }, CONFIG.net.reconnectingAfterSeconds * 1000);
  }

  // ------------------------------------------------------------------ the host screen left
  // Presence tells us within seconds when the host tab closes or reloads (a reload ends the game: the host's key lives
  // only in that page), and within about a minute when its connection silently dies. A short wait first, so a blip or
  // End game (which deletes the room a moment after the host leaves) never flashes this; then "Waiting for the host…";
  // later "has closed" with a way out. If the host comes back at any point, the cover simply goes away.
  function clearHostTimers() { hostTimers.forEach(clearTimeout); hostTimers = []; }
  function armHostTimers() {
    clearHostTimers();
    hostCover.hidden = true;
    hostTimers = [
      setTimeout(() => paintHostCover('away'), CONFIG.net.hostAwaySeconds * 1000),
      setTimeout(() => paintHostCover('gone'), CONFIG.net.hostGoneSeconds * 1000),
    ];
  }
  function paintHostCover(stage: 'away' | 'gone') {
    if (stopped || !seat || hostHere === true) return;
    if (!cover.hidden) return; // this phone is the one cut off: "Reconnecting…" says so
    // The game is finished and the host's screen has left (closed, gone home, or another game): this old game can never
    // carry on, so leave it ("The host ended the game") rather than keep the phone on its final standings for good.
    if (state?.room.status === 'over') { void gone('ended'); return; }
    const { name } = seat;
    hostCover.replaceChildren(phoneScreen('host-away', {
      attrs: { 'data-host-stage': stage },
      head: coverHead(),
      body: [stage === 'away'
        ? heroMessage(wave('phone', 'idle'), 'Waiting for the host…', 'The host’s screen lost its connection. Your seat and score are saved, and the game picks up as soon as it’s back.')
        : heroMessage(icon('ended', 88, 'ic-muted'), 'The host’s screen has closed', 'This game can’t go on without it. If the host starts a new game, join with the new code.')],
      foot: stage === 'away' ? undefined : [
        h('div', { class: 'ph-field-hint center' }, 'If the host’s screen comes back, this page picks up on its own.'),
        bigButton('Join another game', { 'data-action': 'join-another' }, 'primary', () => void (async () => {
          await endSession();
          leaveSeat(kv);
          if (!stopped) renderJoin({ prefill: { code: '', name } }); // the old code is dead: a new game has a new one
        })()),
      ],
    }));
    hostCover.hidden = false;
  }
  function onHost(here: boolean) {
    hostHere = here;
    if (!here) { armHostTimers(); return; }
    clearHostTimers();
    if (!hostCover.hidden) {
      hostCover.hidden = true;
      if (inGame(state)) void games?.[state!.room.mode as GameMode]?.refresh();
    }
  }

  // ------------------------------------------------------------------ room updates
  function onState(next: PublicRoomState) {
    if (stopped || !seat) return;
    // This seat is gone: the host removed the player, or ended the game (then the room is gone too).
    if (state && state.players.some((p) => p.id === seat!.playerId) && !next.players.some((p) => p.id === seat!.playerId)) {
      void gone('check');
      return;
    }
    state = next;
    sound.update(next);
    awake.set(next.room.status === 'playing'); // the screen stays on from Start to the final results
    if (inGame(next)) renaming = false; // a started game closes the Change name form
    // A song started (the answer screen must not be hidden), or the host switched games: close How to play.
    if (guide && ((next.round?.status === 'open' && !guideStays) || next.room.mode !== guide.mode)) { guide.close(); guide = null; }
    if (offerGuide) {
      offerGuide = false;
      if (inGame(next) && tutorialStep(next.room.settings) === null) openGuide(true);
    }
    syncTutorial(next);
    eachGame((g) => g.onPublic(next));
    if (!inGame(next) || !games) renderSeat(); // in a game, the game's own screens draw themselves
  }

  async function enter(found: StoredSeat, fresh = false) {
    await endSession();
    seat = found;
    offerGuide = fresh;
    // Keep the address in step with the game this phone is in. A phone that joined game B from a page opened for game
    // A's code (#/join/A) would otherwise, on any reload (iPhones reload a tab that sat in the background), read that A
    // as "join A" and drop its seat in B, landing on the join form with the old code filled in.
    try {
      if (/^#\/join(\/|$)/.test(location.hash) && location.hash !== `#/join/${found.code}`) history.replaceState(history.state, '', `#/join/${found.code}`);
    } catch { /* no history (tests): nothing to keep in step */ }
    renderSeat();
    const mine = await startPhoneSession(backend, found);
    if (stopped || seat !== found) { await mine.stop().catch(() => undefined); return; } // left while it was connecting
    session = mine;
    unconn = session.onConnection?.(onConnection) ?? null;
    // Until presence first reports, the host counts as not seen yet (a room whose host page is already gone).
    armHostTimers();
    unhost = session.onHost?.(onHost) ?? null;
    const onLeave = () => void leave();
    games = makeAll(PHONE_SCREENS, root, { phone: session, seat: found, onLeave, sound });
    await watch(found);
  }

  /** Follow the room. A shaky connection at this moment must never cost the player their seat: only a missing room ends it. */
  async function watch(found: StoredSeat) {
    const current = () => !stopped && seat === found;
    try {
      const un = await watchRoom(backend, found.roomId, (s) => { if (seat === found) onState(s); }, { onGone: () => { if (current()) void gone('ended'); } });
      if (current()) unwatch = un; else await un();
    } catch (e) {
      if (!current()) return;
      if (e instanceof Error && e.message === ROOM_NOT_FOUND) { await gone('ended'); return; }
      setTimeout(() => { if (current()) void watch(found); }, CONFIG.net.retrySeconds * 1000);
    }
  }

  const onVisible = () => {
    if (document.visibilityState !== 'visible' || !seat) return;
    // Back from the lock screen: presence may be stale, so give it a fresh moment before showing the host cover.
    if (hostHere !== true) armHostTimers();
    if (inGame(state)) void games?.[state!.room.mode as GameMode]?.refresh();
    void backend.getMyState(seat.seatToken).then((m) => {
      if (!m && seat && !stopped) void gone('check');
    }).catch(() => undefined);
  };
  document.addEventListener('visibilitychange', onVisible);

  // Start: a reload puts a remembered seat straight back; a fresh visit gets the join form (see confirmRejoin).
  show(root, h('main', { class: 'screen phone ph center' }, h('p', { class: 'ph-text' }, 'Loading…')));
  try {
    const remembered = kv.getItem(SEAT_KEY);
    const link = cleanRoomCode(deps.initialCode);
    const found = await findSeat(backend, kv, link);
    if (stopped) { /* left while it was looking */ }
    else if (found?.recent && !deps.confirmRejoin) {
      await backend.seatPing(found.seat.seatToken, true);
      await enter(found.seat);
    } else if (found) {
      // The link names this very room: the code and name are filled in, so Join game takes the same seat back.
      renderJoin({ prefill: link ? { code: link, name: found.seat.name } : {}, back: found.recent ? found.seat : undefined });
    } else if (remembered && !kv.getItem(SEAT_KEY) && (link || !deps.confirmRejoin)) {
      // The seat this phone remembered is gone: that game has ended.
      let old: { code?: string; name?: string } = {};
      try { old = JSON.parse(remembered) as typeof old; } catch { /* ignore */ }
      if (!deps.initialCode || cleanRoomCode(deps.initialCode) === old.code) renderJoin({ codeError: 'That game has ended. Check the code on the host’s screen.', prefill: { code: old.code, name: old.name } });
      else renderJoin();
    } else renderJoin();
  } catch {
    renderJoin({ nameError: 'Could not reach the game. Check your connection and try again.' });
  }

  return {
    async stop() {
      stopped = true;
      awake.stop();
      document.removeEventListener('visibilitychange', onVisible);
      await endSession();
      sound.stop();
      cover.remove();
      hostCover.remove();
      root.removeEventListener('click', howToClick);
    },
  };
}
