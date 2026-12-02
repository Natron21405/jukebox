import {
  ALL_DECADES, CONFIG, MODE_LABELS, checkCanStart, chosenDecades, decadeLabel, normalizeSettings, stepSetting, toggleDecade,
  type GameMode, type LobbySettings,
} from '../logic';
import {
  HostSession, clearOldHostStorage, createHostRoom, loadPublicState, watchRoom,
  type Backend, type KV, type PlayerRow, type PublicRoomState,
} from '../net';
import type { GameSong } from '../logic';
import { h, show } from './dom';
import { hostStage, icon, wave } from './kit';
import { createHostGame, htmlClipPlayer, type ClipPlayer, type HostGame } from './hostGame';
import { createHostTimeline } from './hostTimeline';
import { openSongsScreen } from './hostSongs';
import { qrElement } from './qr';
import { HOME_HASH, joinAddressText, joinUrl } from './route';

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

/**
 * The host side of the lobby: create a room, show the code and QR, list players, choose the mode and
 * settings, remove players, start. Everything it shows is rebuilt from the database, so a refresh restores it.
 */
export async function mountHost(root: HTMLElement, deps: HostDeps): Promise<HostApp> {
  const { backend, kv } = deps;
  let session: HostSession | null = null;
  let state: PublicRoomState | null = null;
  let stops: Array<() => unknown> = [];
  let error = '';
  let kickArmed: string | null = null;
  let kickMode = false; // "Kick a player" shows a remove button on every chip
  let kickTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let songs: { close(): void } | null = null; // the Songs screen, while it is open
  // One controller per mode; each draws only while the room is in its own mode and not in the lobby.
  let games: Record<GameMode, HostGame> | null = null;
  const inGame = (s: PublicRoomState) => s.room.status !== 'lobby';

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
  const changeSetting = (key: keyof LobbySettings, direction: 1 | -1) => {
    if (!state || !session) return;
    const cur = normalizeSettings(state.room.settings)[key];
    return act(() => session!.updateRoom({ settings: { [key]: stepSetting(key, cur, direction) } }));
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

  /** A setting in the bar: label, then − value + in one pill. */
  function stepper(label: string, key: keyof LobbySettings, value: number, suffix = '') {
    const range = CONFIG.lobby[key];
    return h('div', { class: 'setting', 'data-setting': key },
      h('span', { class: 'setting-label' }, label),
      h('span', { class: 'pill' },
        h('button', { class: 'pill-btn', 'aria-label': `Less: ${label}`, disabled: value <= range.min ? true : null, onclick: () => void changeSetting(key, -1) }, '−'),
        h('span', { class: 'pill-value stepper-value' }, `${value}${suffix}`),
        h('button', { class: 'pill-btn', 'aria-label': `More: ${label}`, disabled: value >= range.max ? true : null, onclick: () => void changeSetting(key, 1) }, '+')));
  }

  function decadesSetting(settings: Record<string, unknown>) {
    const chosen = chosenDecades(settings);
    return h('div', { class: 'setting', 'data-setting': 'decades' },
      h('span', { class: 'setting-label' }, 'Decades'),
      h('div', { class: 'decade-row', role: 'group', 'aria-label': 'Decades to include' },
        ...ALL_DECADES.map((d) => {
          const on = chosen.includes(d);
          const onlyOne = on && chosen.length === 1;
          return h('button', {
            class: `decade-btn${on ? ' on' : ''}`, 'data-decade': String(d), 'aria-pressed': String(on),
            'aria-label': `${decadeLabel(d)}${onlyOne ? ', at least one decade must stay on' : ''}`,
            onclick: () => { if (!onlyOne) void act(() => session!.updateRoom({ settings: { decades: toggleDecade(chosen, d) } })); },
          }, `${String(d).slice(2)}s`);
        })));
  }

  function lobbyView(s: PublicRoomState) {
    const mode = s.room.mode as GameMode;
    const settings = normalizeSettings(s.room.settings);
    const check = checkCanStart(s.players);
    const players = [...s.players].sort((a, b) => a.joined_at.localeCompare(b.joined_at));
    const away = players.filter((p) => !p.connected).length;
    const address = joinAddressText(deps.pageUrl());
    const modeButton = (m: GameMode) => h('button', {
      class: `mode-btn${m === mode ? ' on' : ''}`, 'data-mode': m, 'aria-pressed': String(m === mode),
      onclick: () => { if (m !== mode) void act(() => session!.updateRoom({ mode: m })); },
    }, m === mode && icon('tick', 24, 'ic-accent'), MODE_LABELS[m]);
    if (players.length === 0 && kickMode) kickMode = false;

    return hostStage({ class: 'lobby', 'data-page': 'host', 'data-stage': 'lobby' },
      h('div', { class: 'lobby-top' },
        h('div', { class: 'code-block' },
          h('div', { class: 'code-label' }, 'Room code'),
          h('div', { class: `room-code-big${(s.room.code.match(/[MW]/g) ?? []).length >= 2 ? ' wide' : ''}`, role: 'text', 'data-room-code': s.room.code, 'aria-label': `Room code ${s.room.code.split('').join(' ')}` }, s.room.code),
          h('div', { class: `join-at${address.length > 22 ? ' long' : ''}` }, 'Join at ', h('b', {}, address))),
        h('div', { class: 'qr-block' }, qrElement(joinUrl(deps.pageUrl(), s.room.code)), h('span', {}, 'or scan')),
        h('div', { class: 'lobby-actions' },
          h('div', { class: 'mode-switch', role: 'group', 'aria-label': 'Game mode' }, modeButton('closest_year'), modeButton('timeline')),
          h('button', {
            class: 'hbtn primary start', 'data-action': 'start', disabled: check.ok ? null : true,
            onclick: () => void act(() => games![mode].start()),
          }, check.ok ? icon('play', 32) : null, check.ok ? 'Start game' : check.reason))),
      h('div', { class: 'settings-bar' },
        stepper('Timer', 'roundSeconds', settings.roundSeconds, ' s'),
        mode === 'timeline'
          ? stepper('Cards to win', 'targetCards', settings.targetCards)
          : stepper('Rounds', 'rounds', settings.rounds),
        decadesSetting(s.room.settings)),
      h('div', { class: 'players-head' },
        h('div', { class: 'title' },
          h('h2', {}, 'Players'),
          h('span', { class: 'count', 'data-count': String(players.length) }, `${players.length} joined · ${away} away`)),
        h('div', { class: 'tools' },
          h('button', { class: 'hbtn quiet', 'data-action': 'open-songs', onclick: openSongs }, 'Song settings'),
          players.length > 0 && h('button', {
            class: 'hbtn quiet', 'data-action': 'kick-mode', 'aria-pressed': String(kickMode),
            onclick: () => { kickMode = !kickMode; kickArmed = null; render(); },
          }, icon('kick', 26), kickMode ? 'Done' : 'Kick a player'),
          homeLink())),
      players.length === 0
        ? h('p', { class: 'pempty' }, 'Waiting for players. Scan the code or type it in at the address above.')
        : h('ul', { class: 'pgrid players' }, ...players.map(playerItem)),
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
    if (!state) return;
    games?.closest_year.onPublic(state); // each also resets itself when the room goes back to the lobby
    games?.timeline.onPublic(state);
    if (songs && !inGame(state)) return; // the Songs screen draws itself
    if (songs) { songs.close(); songs = null; }
    if (!inGame(state)) show(root, lobbyView(state)); // in a game, the game's own screens draw themselves
  }

  // ------------------------------------------------------------------ lifecycle
  async function open(creds: { code: string; roomId: string; hostToken: string }) {
    session = new HostSession(backend, creds);
    if (games) { games.closest_year.stop(); games.timeline.stop(); }
    const gameDeps = {
      session, player: deps.player ?? htmlClipPlayer(), now: deps.now, rng: deps.rng,
      loadPool: deps.loadPool ?? defaultLoadPool,
      code: creds.code,
      onLobby: () => void act(() => session!.newGame()), // a clean lobby: the finished game's rounds, scores and results are gone
      onEnded: () => void ended(),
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
    renderStarting();
    try {
      const creds = await createHostRoom(backend, 'closest_year', normalizeSettings({}) as unknown as Record<string, unknown>);
      if (stopped) return; // the host left before the room was ready; it expires on its own
      await open(creds);
    } catch {
      if (!stopped) renderStarting('Could not create a room. Check the connection.', true);
    }
  }

  const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
  document.addEventListener('visibilitychange', onVisible);

  // Nothing is remembered between visits: opening this page always starts a brand new game.
  clearOldHostStorage(kv);
  void create();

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
