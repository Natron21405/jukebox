import {
  ALL_DECADES, AUDIO_LABELS, CONFIG, MODE_LABELS, decadesSummary, audioOutput, autoAdvanceLabel, checkCanStart, lateJoinAllowed, chosenDecades, decadeLabel, normalizeSettings, stepSetting, toggleDecade,
  GENRES, POPULARITY_LABELS, POPULARITY_NOTES, chosenGenres, chosenPopularity, genresSummary, mixDataReady, toggleGenre,
  type AudioOutput, type GameMode, type Genre, type LobbySettings, type Popularity,
} from '../logic';
import {
  HostSession, clearOldHostStorage, createHostRoom, loadPublicState, watchRoom,
  type Backend, type KV, type PlayerRow, type PublicRoomState,
} from '../net';
import type { GameSong } from '../logic';
import { h, show } from './dom';
import { bindSpace, hostStage, icon, wave } from './kit';
import { stageTop } from './hostScreens';
import { createHostGame, htmlClipPlayer, type ClipPlayer, type HostGame } from './hostGame';
import { createHostTimeline } from './hostTimeline';
import { openSongsScreen } from './hostSongs';
import { qrElement } from './qr';
import { HOME_HASH, joinAddressText, joinUrl } from './route';
import { guideContext, guideSteps, stepBlock } from './tutorial';

export interface HostDeps {
  backend: Backend;
  kv: KV;
  /** The address of this page, used to build the join link and QR code. */
  pageUrl: () => string;
  /** Loads the song list for Closest Year. Defaults to fetching songs.json next to the app. */
  loadPool?: () => Promise<GameSong[]>;
  /** Plays the clip on this device (injectable for tests). */
  player?: ClipPlayer;
  now?: () => number;
  rng?: () => number;
  /** After End game (the room is gone). Defaults to the home page. */
  onEnded?: () => void;
  /** Lobby Start runs the shared How to play first (default on; tests of other flows turn it off). */
  tutorial?: boolean;
}
export interface HostApp {
  stop(): Promise<void>;
  /** True while a game is open on this page (a game lives only in its tab, so the app must not reload it). */
  hosting(): boolean;
}

/** songs.json is built by the song pipeline and shipped next to the app (a list of songs, or an object holding one). */
async function defaultLoadPool(): Promise<GameSong[]> {
  const res = await fetch(`${import.meta.env.BASE_URL}songs.json`);
  if (!res.ok) throw new Error('songs.json not available');
  const data = await res.json() as GameSong[] | { songs: GameSong[] };
  return Array.isArray(data) ? data : data.songs;
}

/** Everything the setup screen decides before the room exists (and can change again from the lobby). */
export interface GameSetup extends LobbySettings {
  mode: GameMode;
  decades: number[];
  /** Genres in play (every genre unless the host narrows it). */
  genres: Genre[];
  /** Hits / Everything / Deep cuts. */
  popularity: Popularity;
  audio: AudioOutput;
  /** New players may join once the game has started (at the next song). */
  lateJoin: boolean;
}

/** The defaults on a fresh setup screen: Closest Year, every decade, sound on the host screen. */
export function defaultSetup(): GameSetup {
  return { mode: 'closest_year', ...normalizeSettings({}), decades: [...ALL_DECADES], genres: GENRES.map((g) => g.key), popularity: 'everything', audio: CONFIG.lobby.audioDefault, lateJoin: CONFIG.lobby.lateJoinDefault };
}

/** A room's mode and settings as a setup (to edit them from the lobby). */
function setupOf(room: { mode: string; settings: Record<string, unknown> }): GameSetup {
  return {
    mode: room.mode as GameMode, ...normalizeSettings(room.settings), decades: chosenDecades(room.settings),
    genres: chosenGenres(room.settings), popularity: chosenPopularity(room.settings),
    audio: audioOutput(room.settings), lateJoin: lateJoinAllowed(room.settings),
  };
}

/**
 * The host side before the game: the setup screen (mode, timer, rounds or cards, decades, sound), then the lobby with
 * the code and QR, the players, the chosen settings and Start. Everything the lobby shows is rebuilt from the database,
 * so a refresh restores it.
 */
export async function mountHost(root: HTMLElement, deps: HostDeps): Promise<HostApp> {
  const { backend, kv } = deps;
  let session: HostSession | null = null;
  let state: PublicRoomState | null = null;
  let stops: Array<() => unknown> = [];
  let error = '';
  let kickArmed: string | null = null;
  let kickMode = false; // "Kick a player" shows a remove button on every chip
  let invite: 'idle' | 'copied' | 'failed' = 'idle'; // "Copy invite link" feedback, shown for a few seconds
  let inviteTimer: ReturnType<typeof setTimeout> | undefined;
  let kickTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let songs: { close(): void } | null = null; // the Songs screen, while it is open
  // One controller per mode; each draws only while the room is in its own mode and not in the lobby.
  let games: Record<GameMode, HostGame> | null = null;
  const inGame = (s: PublicRoomState) => s.room.status !== 'lobby';
  // The setup screen: shown first (no room yet), and again from the lobby's "Change settings" (editing the room).
  let setup: { draft: GameSetup; editing: boolean } | null = { draft: defaultSetup(), editing: false };
  // Genre and popularity choices show only once the song list has that data (see mixDataReady).
  let mixReady = { genres: false, popularity: false };
  void (deps.loadPool ?? defaultLoadPool)()
    .then((pool) => { mixReady = mixDataReady(pool); if (setup) renderSetup(); })
    .catch(() => undefined);

  const teardown = async () => {
    const list = stops; stops = [];
    for (const s of list) await Promise.resolve(s()).catch(() => undefined);
  };

  // ------------------------------------------------------------------ actions
  const refresh = async () => {
    if (!session || stopped) return;
    const s = await loadPublicState(backend, session.creds.roomId).catch(() => null);
    if (s && !stopped) { state = s; render(); }
  };
  const act = async (fn: () => Promise<unknown>) => {
    if (!session) return;
    error = '';
    try { await fn(); } catch { error = 'That did not work. Check the connection and try again.'; }
    await refresh();
    if (error) render();
  };
  const kick = (p: PlayerRow) => {
    if (kickArmed !== p.id) {
      kickArmed = p.id; clearTimeout(kickTimer);
      kickTimer = setTimeout(() => { kickArmed = null; render(); }, 4000);
      render();
      return;
    }
    kickArmed = null; clearTimeout(kickTimer);
    void act(() => session!.kickPlayer(p.id));
  };

  // ------------------------------------------------------------------ screens
  // Shown while the room is being made, and again only if that fails (so there is always a way to retry or leave).
  function renderStarting(message = '', retry = false) {
    show(root, hostStage({ class: 'starting', 'data-page': 'host' },
      h('div', { class: 'stage-top' }, h('span', {}, h('span', { class: 'tag' }, 'JUKEBOX'), ' · Host a game'), homeLink()),
      h('section', { class: 'stage-center' },
        wave('hero', message ? 'idle' : ''),
        message
          ? h('p', { class: 'big-line', role: 'alert' }, message)
          : h('p', { class: 'big-line' }, 'Setting up your game…'),
        retry && h('button', { class: 'hbtn primary', 'data-action': 'create', onclick: () => void create() }, 'Try again'))));
  }
  const homeLink = () => h('a', { class: 'hbtn quiet', href: HOME_HASH, 'data-action': 'home' }, icon('home', 24), 'Home');

  // "Hosting instructions": the hosting steps over the setup screen (a panel, not a page, so nothing chosen is lost).
  let hostGuide = false;
  const guideButton = () => h('button', { class: 'hbtn quiet', 'data-action': 'host-guide', onclick: () => { hostGuide = true; renderSetup(); } }, icon('help', 24), 'Hosting instructions');
  function hostGuideCover() {
    const close = h('button', { class: 'hbtn primary', 'data-action': 'close-guide', 'aria-keyshortcuts': 'Space', onclick: () => { hostGuide = false; renderSetup(); } }, 'Got it');
    bindSpace(() => close);
    return h('div', { class: 'host-guide-cover', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Hosting instructions', 'data-host-guide': '' },
      h('div', { class: 'host-guide-head' }, h('h2', {}, 'Hosting instructions'), close),
      h('div', { class: 'host-guide-steps' }, ...guideSteps('host', guideContext(null)).map((st, i) => stepBlock(st, i + 1, 'stage'))));
  }

  function playerItem(p: PlayerRow) {
    const armed = kickArmed === p.id;
    return h('li', { class: `pchip${p.connected ? '' : ' dim'}`, 'data-player': p.name },
      icon(p.connected ? 'joined' : 'waiting', 28),
      h('span', { class: 'pname player-name', title: p.name }, p.name),
      !p.connected && !kickMode && h('span', { class: 'away-word' }, 'away'),
      kickMode && h('button', {
        class: `kick-x${armed ? ' armed' : ''}`, 'data-action': 'kick',
        'aria-label': armed ? `Tap again to remove ${p.name}` : `Remove ${p.name}`,
        onclick: () => kick(p),
      }, armed ? 'Remove?' : icon('x', 20)),
    );
  }

  // ------------------------------------------------------------------ setup screen
  /** Change one thing on the setup screen (nothing is saved until Host game / Save). */
  const setDraft = (patch: Partial<GameSetup>) => { if (setup) { setup.draft = { ...setup.draft, ...patch }; error = ''; renderSetup(); } };

  /** A setting: label, then − value + in one pill. */
  function stepper(label: string, key: keyof LobbySettings, value: number, suffix = '', show = (v: number) => `${v}${suffix}`) {
    const range = CONFIG.lobby[key];
    const step = (dir: 1 | -1) => setDraft({ [key]: stepSetting(key, value, dir) });
    return h('div', { class: 'setting', 'data-setting': key },
      h('span', { class: 'setting-label' }, label),
      h('span', { class: 'pill' },
        h('button', { class: 'pill-btn', 'aria-label': `Less: ${label}`, disabled: value <= range.min ? true : null, onclick: () => step(-1) }, '−'),
        h('span', { class: 'pill-value stepper-value' }, show(value)),
        h('button', { class: 'pill-btn', 'aria-label': `More: ${label}`, disabled: value >= range.max ? true : null, onclick: () => step(1) }, '+')));
  }

  /**
   * A multi-select row (Decades, Genres). Chosen chips have a pink outline, plum fill and a tick badge on the corner
   * (the look of the chosen Game and Sound cards); off chips are grey outlines. The label shows "All 8" or "3 of 8 · All",
   * where All turns everything back on. The last chip left on cannot be turned off: tapping it says why in the footer.
   */
  function chipSetting<T extends string | number>(o: {
    key: string; attr: string; label: string; noun: string; items: Array<{ value: T; text: string; aria: string }>; chosen: T[];
    toggle: (v: T) => void; setAll: () => void;
  }) {
    const n = o.chosen.length;
    const total = o.items.length;
    return h('div', { class: 'setting chips', 'data-setting': o.key },
      h('span', { class: 'setting-label' }, o.label,
        h('span', { class: 'setting-count', 'data-count': `${n}/${total}` }, n >= total ? `All ${total}` : `${n} of ${total}`,
          n < total && ' · ',
          n < total && h('button', {
            class: 'chip-all', type: 'button', 'data-action': `all-${o.key}`, 'aria-label': `Turn on all ${o.label.toLowerCase()}`, onclick: o.setAll,
          }, 'All'))),
      h('div', { class: 'chip-row', role: 'group', 'aria-label': `${o.label} to include` },
        ...o.items.map((it) => {
          const on = o.chosen.includes(it.value);
          const last = on && n === 1;
          return h('button', {
            class: `opt-chip${on ? ' on' : ''}`, type: 'button', [`data-${o.attr}`]: String(it.value), 'aria-pressed': String(on),
            'aria-disabled': last ? 'true' : null, title: last ? `At least one ${o.noun} has to stay on` : null,
            'aria-label': `${it.aria}${last ? `, at least one ${o.noun} must stay on` : ''}`,
            onclick: () => {
              if (!last) { o.toggle(it.value); return; }
              error = `At least one ${o.noun} has to stay on.`; renderSetup();
            },
          }, h('span', { class: 'chip-mark', 'aria-hidden': 'true' }, icon('tick', 16)), it.text);
        })));
  }

  const decadesSetting = (chosen: number[]) => chipSetting({
    key: 'decades', attr: 'decade', label: 'Decades', noun: 'decade', chosen,
    items: ALL_DECADES.map((d) => ({ value: d, text: `${String(d).slice(2)}s`, aria: decadeLabel(d) })),
    toggle: (d) => setDraft({ decades: toggleDecade(chosen, d) }), setAll: () => setDraft({ decades: [...ALL_DECADES] }),
  });

  const genresSetting = (chosen: Genre[]) => chipSetting({
    key: 'genres', attr: 'genre', label: 'Genres', noun: 'genre', chosen,
    items: GENRES.map((g) => ({ value: g.key, text: g.label, aria: g.label })),
    toggle: (g) => setDraft({ genres: toggleGenre(chosen, g) }), setAll: () => setDraft({ genres: GENRES.map((g) => g.key) }),
  });

  /** Hits / Everything / Deep cuts: one segmented control, one lit segment (what the chosen one does is in the summary line). */
  function popularitySetting(value: Popularity) {
    return h('div', { class: 'setting', 'data-setting': 'popularity' },
      h('span', { class: 'setting-label' }, 'Songs'),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Which songs' },
        ...(['hits', 'everything', 'deep'] as const).map((p) => h('button', {
          class: `seg-btn${p === value ? ' on' : ''}`, type: 'button', 'data-popularity': p, 'aria-pressed': String(p === value),
          title: POPULARITY_NOTES[p],
          onclick: () => { if (p !== value) setDraft({ popularity: p }); },
        }, POPULARITY_LABELS[p]))));
  }

  /** Two (or more) big choices side by side, each with a one-line explanation. */
  function choice<T extends string>(attr: string, label: string, value: T, options: Array<{ value: T; title: string; note: string; icon?: Parameters<typeof icon>[0] }>, pick: (v: T) => void) {
    return h('div', { class: 'setup-row', 'data-setting': attr },
      h('span', { class: 'setting-label' }, label),
      h('div', { class: 'choice-row', role: 'group', 'aria-label': label },
        ...options.map((o) => h('button', {
          class: `choice${o.value === value ? ' on' : ''}`, [`data-${attr}`]: o.value, 'aria-pressed': String(o.value === value),
          onclick: () => { if (o.value !== value) pick(o.value); },
        },
          h('span', { class: 'choice-title' }, o.icon && icon(o.icon, 28), o.title, o.value === value && icon('tick', 26, 'ic-accent')),
          h('span', { class: 'choice-note' }, o.note)))));
  }

  /** On / Off as a two-part segmented control. */
  function onOff(attr: string, label: string, on: boolean, set: (on: boolean) => void) {
    const btn = (v: boolean) => h('button', {
      class: `seg-btn${v === on ? ' on' : ''}`, type: 'button', [`data-${attr}`]: v ? 'on' : 'off', 'aria-pressed': String(v === on),
      onclick: () => { if (v !== on) set(v); },
    }, v ? 'On' : 'Off');
    return h('div', { class: 'setting', 'data-setting': attr },
      h('span', { class: 'setting-label' }, label),
      h('div', { class: 'seg', role: 'group', 'aria-label': label }, btn(true), btn(false)));
  }

  /** One plain line under the choices: what the less obvious settings will do. */
  function setupSummary(d: GameSetup): string {
    return [
      ...(mixReady.popularity && d.popularity !== 'everything' ? [POPULARITY_NOTES[d.popularity].replace(/\.$/, '')] : []),
      d.autoAdvance > 0 ? `The next song starts ${d.autoAdvance} s after each answer` : 'You press Next after each answer',
      d.lateJoin ? 'latecomers join at the next song' : 'no new players once it starts',
    ].join(' · ');
  }

  function setupView(d: GameSetup, editing: boolean) {
    const tl = d.mode === 'timeline';
    const save = h('button', {
      class: 'hbtn primary', 'data-action': editing ? 'save-settings' : 'create', 'aria-keyshortcuts': 'Space',
      onclick: () => void (editing ? saveSetup() : create()),
    }, editing ? icon('tick', 28) : icon('play', 28), editing ? 'Save settings' : 'Host game');
    bindSpace(() => save);
    return hostStage({ class: 'setup', 'data-page': 'host', 'data-stage': 'setup' },
      stageTop(editing ? 'CHANGE SETTINGS' : 'HOST A GAME', '', editing
        ? h('button', { class: 'hbtn quiet', 'data-action': 'cancel-settings', onclick: () => { setup = null; error = ''; render(); } }, 'Cancel')
        : h('div', { class: 'tools' }, guideButton(), homeLink())),
      h('div', { class: `setup-body${mixReady.genres ? ' roomy-less' : ''}` },
        choice('mode', 'Game', d.mode, [
          { value: 'closest_year', title: MODE_LABELS.closest_year, note: 'Guess each song’s year. Closer scores more.' },
          { value: 'timeline', title: MODE_LABELS.timeline, note: 'Build a timeline. First to the target wins.' },
        ], (mode) => setDraft({ mode })),
        mixReady.popularity && h('div', { class: 'settings-bar' }, popularitySetting(d.popularity)),
        h('div', { class: 'settings-bar chips-bar' }, decadesSetting(d.decades)),
        mixReady.genres && h('div', { class: 'settings-bar chips-bar' }, genresSetting(d.genres)),
        choice('audio', 'Sound', d.audio, [
          { value: 'host', title: AUDIO_LABELS.host, icon: 'screen', note: 'Songs play from this screen, for one room.' },
          { value: 'phones', title: AUDIO_LABELS.phones, icon: 'phone', note: 'Songs play on every phone. Play from anywhere.' },
        ], (audio) => setDraft({ audio })),
        h('div', { class: 'settings-bar' },
          stepper('Timer', 'roundSeconds', d.roundSeconds, ' s'),
          tl ? stepper('Cards to win', 'targetCards', d.targetCards) : stepper('Rounds', 'rounds', d.rounds),
          stepper('Auto-advance', 'autoAdvance', d.autoAdvance, '', autoAdvanceLabel),
          onOff('late-join', 'Late joiners', d.lateJoin, (lateJoin) => setDraft({ lateJoin })))),
      h('div', { class: 'stage-foot' },
        error
          ? h('p', { class: 'setup-note bad', role: 'alert' }, error)
          : h('p', { class: 'setup-note', 'data-summary': '' }, setupSummary(d)),
        h('div', { class: 'right' }, save)),
      hostGuide && hostGuideCover());
  }

  function renderSetup() {
    if (stopped || !setup) return;
    show(root, setupView(setup.draft, setup.editing));
  }

  /** What goes into the room's settings (the mode is a column of its own). */
  const settingsOf = (d: GameSetup): Record<string, unknown> => ({
    roundSeconds: d.roundSeconds, rounds: d.rounds, targetCards: d.targetCards, decades: d.decades, genres: d.genres, popularity: d.popularity, audio: d.audio,
    autoAdvance: d.autoAdvance, lateJoin: d.lateJoin,
  });

  async function saveSetup() {
    if (!setup || !session) return;
    const d = setup.draft;
    error = '';
    try {
      await session.updateRoom({ mode: d.mode, settings: settingsOf(d) });
      setup = null;
    } catch { error = 'That did not work. Check the connection and try again.'; }
    await refresh();
    if (setup) renderSetup();
  }

  /** The lobby shows the chosen settings; they change on the setup screen ("Change settings"). */
  function settingsSummary(mode: GameMode, raw: Record<string, unknown>) {
    const st = normalizeSettings(raw);
    const chosen = chosenDecades(raw);
    const fact = (key: string, label: string, value: string) => h('div', { class: 'setting fact', 'data-setting': key },
      h('span', { class: 'setting-label' }, label), h('span', { class: 'fact-value stepper-value' }, value));
    return h('div', { class: 'settings-bar summary' },
      fact('roundSeconds', 'Timer', `${st.roundSeconds} s`),
      mode === 'timeline' ? fact('targetCards', 'Cards to win', String(st.targetCards)) : fact('rounds', 'Rounds', String(st.rounds)),
      fact('decades', 'Decades', decadesSummary(chosen)),
      // Genres and popularity show only when narrowed, so the bar stays short.
      chosenGenres(raw).length < GENRES.length && fact('genres', 'Genres', genresSummary(chosenGenres(raw))),
      chosenPopularity(raw) !== 'everything' && fact('popularity', 'Songs', POPULARITY_LABELS[chosenPopularity(raw)]),
      fact('audio', 'Sound', AUDIO_LABELS[audioOutput(raw)]),
      // The two newer settings show only when changed from the default, so the bar stays one line.
      st.autoAdvance > 0 && fact('autoAdvance', 'Auto-advance', autoAdvanceLabel(st.autoAdvance)),
      !lateJoinAllowed(raw) && fact('late-join', 'Late joiners', 'Off'));
  }
  // Remote play: the host copies the join link and pastes it into a group chat or video call. The link is built from
  // this page's own address, so it follows the site to a new domain without a code change.
  const copyInvite = async (code: string) => {
    const ok = await copyText(joinUrl(deps.pageUrl(), code));
    invite = ok ? 'copied' : 'failed';
    clearTimeout(inviteTimer);
    inviteTimer = setTimeout(() => { invite = 'idle'; render(); }, ok ? 2500 : 8000);
    render();
  };
  const changeSettings = () => { if (state) { setup = { draft: setupOf(state.room), editing: true }; error = ''; renderSetup(); } };

  function lobbyView(s: PublicRoomState) {
    const mode = s.room.mode as GameMode;
    const check = checkCanStart(s.players);
    const players = [...s.players].sort((a, b) => a.joined_at.localeCompare(b.joined_at));
    const away = players.filter((p) => !p.connected).length;
    const address = joinAddressText(deps.pageUrl());
    if (players.length === 0 && kickMode) kickMode = false;

    return hostStage({ class: 'lobby', 'data-page': 'host', 'data-stage': 'lobby' },
      h('div', { class: 'lobby-top' },
        h('div', { class: 'code-block' },
          h('div', { class: 'code-label' }, 'Room code'),
          h('div', { class: `room-code-big${(s.room.code.match(/[MW]/g) ?? []).length >= 2 ? ' wide' : ''}`, role: 'text', 'data-room-code': s.room.code, 'aria-label': `Room code ${s.room.code.split('').join(' ')}` }, s.room.code),
          h('div', { class: `join-at${address.length > 22 ? ' long' : ''}` }, 'Join at ', h('b', {}, address))),
        h('div', { class: 'qr-block' }, qrElement(joinUrl(deps.pageUrl(), s.room.code)), h('span', {}, 'or scan')),
        h('div', { class: 'lobby-actions' },
          h('div', { class: 'mode-name', 'data-mode-name': mode }, MODE_LABELS[mode]),
          h('button', {
            class: 'hbtn primary start', 'data-action': 'start', disabled: check.ok ? null : true,
            onclick: () => void act(() => games![mode].start()),
          }, check.ok ? icon('play', 32) : null, check.ok ? 'Start game' : check.reason))),
      settingsSummary(mode, s.room.settings),
      h('div', { class: 'players-head' },
        h('div', { class: 'title' },
          h('h2', {}, 'Players'),
          h('span', { class: 'count', 'data-count': String(players.length) }, `${players.length} joined · ${away} away`)),
        h('div', { class: 'tools' },
          h('button', {
            class: 'hbtn quiet', 'data-action': 'copy-invite', onclick: () => void copyInvite(s.room.code),
          }, icon(invite === 'copied' ? 'tick' : 'link', 26), invite === 'copied' ? 'Link copied' : 'Copy invite link'),
          h('button', { class: 'hbtn quiet', 'data-action': 'change-settings', onclick: changeSettings }, 'Change settings'),
          h('button', { class: 'hbtn quiet', 'data-action': 'open-songs', onclick: openSongs }, 'Song settings'),
          players.length > 0 && h('button', {
            class: 'hbtn quiet', 'data-action': 'kick-mode', 'aria-pressed': String(kickMode),
            onclick: () => { kickMode = !kickMode; kickArmed = null; render(); },
          }, icon('kick', 26), kickMode ? 'Done' : 'Kick a player'),
          homeLink())),
      players.length === 0
        ? h('p', { class: 'pempty' }, 'Waiting for players. Scan the code, type it in at the address above, or send friends who are somewhere else the invite link.')
        : h('ul', { class: 'pgrid players' }, ...players.map(playerItem)),
      invite === 'failed' && h('p', { class: 'stage-alert', role: 'alert', 'data-invite-link': '' },
        'Could not copy. Send this link: ', h('b', {}, joinUrl(deps.pageUrl(), s.room.code))),
      error && h('p', { class: 'stage-alert', role: 'alert' }, error),
    );
  }

  function openSongs() {
    if (!session) return;
    songs?.close();
    songs = openSongsScreen(root, {
      session, loadPool: deps.loadPool ?? defaultLoadPool,
      onBack: () => { songs?.close(); songs = null; render(); },
    });
  }

  function render() {
    if (stopped) return;
    if (!state) { renderSetup(); return; }
    games?.closest_year.onPublic(state); // each also resets itself when the room goes back to the lobby
    games?.timeline.onPublic(state);
    if (inGame(state)) { setup = null; if (songs) { songs.close(); songs = null; } return; } // the game's own screens draw themselves
    if (setup) { renderSetup(); return; }
    if (songs) return; // the Songs screen draws itself
    show(root, lobbyView(state));
  }

  // ------------------------------------------------------------------ lifecycle
  async function open(creds: { code: string; roomId: string; hostToken: string }) {
    session = new HostSession(backend, creds);
    if (games) { games.closest_year.stop(); games.timeline.stop(); }
    const gameDeps = {
      session, player: deps.player ?? htmlClipPlayer(), now: deps.now, rng: deps.rng,
      loadPool: deps.loadPool ?? defaultLoadPool,
      code: creds.code,
      // "Change settings" on the game-over screen: a clean lobby (the finished game's rounds, scores and results are gone),
      // with the setup screen open over it.
      onLobby: () => void act(async () => {
        await session!.newGame();
        if (state) setup = { draft: setupOf(state.room), editing: true };
      }),
      onEnded: () => void ended(),
      tutorial: deps.tutorial ?? true,
    };
    games = { closest_year: createHostGame(root, gameDeps), timeline: createHostTimeline(root, gameDeps) };
    try {
      stops.push(await session.mirrorPresence());
      stops.push(await watchRoom(backend, creds.roomId, (s) => { if (!stopped) { state = s; render(); } }));
    } catch (e) {
      await teardown();
      session = null; state = null;
      if (e instanceof Error && e.message === 'room not found') {
        renderStarting('That room has ended. Start a new one.', true);
      } else {
        renderStarting('Could not reach the game server.', true);
      }
    }
  }

  /** End game from the paused card: the room is already deleted, so let go of it and go home. */
  async function ended() {
    games?.closest_year.stop(); games?.timeline.stop(); games = null;
    await teardown();
    session = null; state = null;
    if (stopped) return;
    if (deps.onEnded) deps.onEnded(); else location.hash = HOME_HASH;
  }

  async function create() {
    const d = setup?.draft ?? defaultSetup();
    setup = null; error = '';
    renderStarting();
    try {
      const creds = await createHostRoom(backend, d.mode, settingsOf(d));
      if (stopped) return; // the host left before the room was ready; it expires on its own
      await open(creds);
    } catch {
      if (stopped) return;
      setup = { draft: d, editing: false };
      error = 'Could not create a room. Check the connection and try again.';
      renderSetup();
    }
  }

  const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
  document.addEventListener('visibilitychange', onVisible);

  // Nothing is remembered between visits: opening this page always starts at the setup screen for a brand new game.
  clearOldHostStorage(kv);
  renderSetup();

  return {
    hosting: () => session !== null,
    async stop() {
      stopped = true;
      songs?.close();
      games?.closest_year.stop(); games?.timeline.stop();
      clearTimeout(kickTimer);
      document.removeEventListener('visibilitychange', onVisible);
      await teardown();
    },
  };
}

/** Copies `text` to the clipboard. Falls back to a hidden text box for browsers without the Clipboard API. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const t = document.createElement('textarea');
    t.value = text;
    t.setAttribute('readonly', '');
    t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.append(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  } catch { return false; }
}
