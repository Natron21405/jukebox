import { keepScreenAwake } from './wakeLock';
import {
  CONFIG, MODE_LABELS, checkCanStart, sillyOf, songBankOf, bankSettings, gameFacts, mixDataReady, recallSetup, rememberSetup, resetMore, settingsOf, setupOf, switchGame, DEFAULT_MODE,
  type GameMode, type GameSetup, type GameSong, type SongBank,
} from '../logic';
import {
  HostSession, clearOldHostStorage, createHostRoom, loadPublicState, playedStore, setupStore, watchRoom, ROOM_NOT_FOUND,
  type Backend, type KV, type PlayerRow, type PublicRoomState,
} from '../net';
import { h, show, withTimeout } from './dom';
import { hostStage, icon, wave } from './kit';
import { htmlClipPlayer, type ClipPlayer, type HostGame } from './hostGame';
import { HOST_SCREENS, makeAll } from './modeScreens';
import { openSongsScreen } from './hostSongs';
import { pickByArrow, setupView, type SetupActions, type SetupPage } from './hostSetup';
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
  /** Lobby Start runs the shared How to play first (default on; tests of other flows turn it off). */
  tutorial?: boolean;
  /** Silly mode (#/host/v2): the room this page makes has phones pick by tilting. Never remembered for the next game. */
  silly?: boolean;
  /** Family songs (#/host/family): the room this page makes plays the Family bank. Never remembered for the next game. */
  family?: boolean;
  /** Loads the Family bank (default: family-songs.json next to the app). Used by rooms made with `family`. */
  loadFamilyPool?: () => Promise<GameSong[]>;
  /** The /nathan version of the site: the room this page makes plays Nathan's playlist. */
  nathan?: boolean;
  /** Loads Nathan's playlist (default: nathan-songs.json next to the app). Used by rooms made with `nathan`. */
  loadNathanPool?: () => Promise<GameSong[]>;
}
export interface HostApp {
  stop(): Promise<void>;
  /** True while a game is open on this page (a game lives only in its tab, so the app must not reload it). */
  hosting(): boolean;
}

/** songs.json is built by the song pipeline and shipped next to the app (a list of songs, or an object holding one). */
async function defaultLoadPool(file = 'songs.json'): Promise<GameSong[]> {
  const res = await fetch(`${import.meta.env.BASE_URL}${file}`);
  if (!res.ok) throw new Error(`${file} not available`);
  const data = await res.json() as GameSong[] | { songs: GameSong[] };
  return Array.isArray(data) ? data : data.songs;
}

/**
 * The host side before the game: the setup pages (Choose a game, the game's Setup page and More options, see
 * hostSetup.ts), then the lobby with the code and QR, the players, the chosen settings and Start. Everything the lobby shows is rebuilt from the database,
 * so a refresh restores it.
 */
export async function mountHost(root: HTMLElement, deps: HostDeps): Promise<HostApp> {
  const { backend, kv } = deps;
  let session: HostSession | null = null;
  let state: PublicRoomState | null = null;
  let stops: Array<() => unknown> = [];
  let error = '';
  let kickArmed: string | null = null;
  let menuOpen = false; // the lobby's Host menu popover
  let kickMode = false; // "Kick a player" shows a remove button on every chip
  let invite: 'idle' | 'copied' | 'failed' = 'idle'; // "Copy invite link" feedback, shown for a few seconds
  let inviteTimer: ReturnType<typeof setTimeout> | undefined;
  let kickTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let songs: { close(): void } | null = null; // the Songs screen, while it is open
  // One controller per mode; each draws only while the room is in its own mode and not in the lobby.
  let games: Partial<Record<GameMode, HostGame>> | null = null;
  const eachGame = (fn: (g: HostGame) => void) => { for (const g of Object.values(games ?? {})) if (g) fn(g); };
  const inGame = (s: PublicRoomState) => s.room.status !== 'lobby';
  // What this browser remembers of earlier setups (logic/setup.ts); updated as games are switched and hosted.
  let memory: unknown = setupStore(kv).load();
  // The setup pages: shown first (no room yet), and again from the lobby's "Change settings" (editing the room).
  let setup: { draft: GameSetup; editing: boolean; page: SetupPage; picked: GameMode | null; pickBack: boolean } | null =
    { draft: recallSetup(memory), editing: false, page: 'pick', picked: null, pickBack: false }; // Nathan: nothing preselected
  // Genre and popularity choices show only once the song list has that data (see mixDataReady).
  let mixReady = { genres: false, popularity: false };
  const loadMain = deps.loadPool ?? (() => defaultLoadPool());
  const loadFamily = deps.loadFamilyPool ?? (() => defaultLoadPool('family-songs.json'));
  const loadNathan = deps.loadNathanPool ?? (() => defaultLoadPool('nathan-songs.json'));
  // The games' songs: the room's own bank (chosen per call, from the room itself).
  const loadPool = () => ({ family: loadFamily, nathan: loadNathan, main: loadMain })[songBankOf(state?.room.settings)]();
  // The bank a room made on this page plays.
  const pageBank: SongBank = deps.family ? 'family' : deps.nathan ? 'nathan' : 'main';
  void (pageBank === 'nathan' ? loadNathan() : loadMain()) // Family's setup looks like a normal game's, so it is ready from the usual bank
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
      h('div', { class: 'stage-top' }, h('span', {}, h('span', { class: 'tag' }, 'ONE TRACK MIND'), ' · Host a game'), homeLink()),
      h('section', { class: 'stage-center' },
        wave('hero', message ? 'idle' : ''),
        message
          ? h('p', { class: 'big-line', role: 'alert' }, message)
          : h('p', { class: 'big-line' }, 'Setting up your game…'),
        retry && h('button', { class: 'hbtn primary', 'data-action': 'create', onclick: () => void create() }, 'Try again'))));
  }
  /**
   * Home from the host page: this room can never be hosted again (its key lives only in this page), so close it and
   * every phone shows "The host ended the game" instead of waiting on it. Best effort; the link goes home either way.
   */
  const closeRoomOnLeave = () => { if (session) void withTimeout(session.deleteRoom(true), CONFIG.net.actionTimeoutSeconds * 1000).catch(() => undefined); };
  const homeLink = () => h('a', { class: 'hbtn quiet', href: HOME_HASH, 'data-action': 'home', onclick: closeRoomOnLeave }, icon('home', 24), 'Home');

  function playerItem(p: PlayerRow) {
    const armed = kickArmed === p.id;
    return h('li', { class: `pchip${p.connected ? '' : ' dim'}${armed ? ' armed' : ''}`, 'data-player': p.name },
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

  // ------------------------------------------------------------------ setup pages (Choose a game, Setup, More options)
  const setAct = (fn: (st: NonNullable<typeof setup>) => void) => { if (setup) { fn(setup); renderSetup(); } };
  const focus = (sel: string) => root.querySelector<HTMLElement>(sel)?.focus();
  const setupActions: SetupActions = {
    set: (patch) => setAct((st) => { st.draft = { ...st.draft, ...patch }; error = ''; }),
    fail: (message) => { error = message; renderSetup(); },
    pick: (mode) => setAct((st) => { st.picked = mode; error = ''; }),
    usePicked: () => setAct((st) => {
      if (!st.picked) return;
      // The game left behind keeps its own length and pacing for this visit (saved for good only when a game is hosted).
      memory = rememberSetup(memory, st.draft, false);
      st.draft = switchGame(st.draft, st.picked!, memory);
      st.page = 'main'; error = '';
    }),
    backFromPick: () => setAct((st) => { st.page = 'main'; st.picked = st.draft.mode; error = ''; }),
    changeGame: () => { setAct((st) => { st.page = 'pick'; st.picked = st.draft.mode; st.pickBack = true; error = ''; }); focus('.game-card.on'); },
    openMore: (open) => {
      setAct((st) => { st.page = open ? 'more' : 'main'; error = ''; });
      focus(open ? '[data-popularity].on, [data-decade]' : '[data-action=more-options]');
    },
    resetMore: () => setAct((st) => { st.draft = resetMore(st.draft); error = ''; }),
    go: () => void (setup?.editing ? saveSetup() : create()),
    cancel: () => { setup = null; error = ''; render(); },
    guide: (open) => { hostGuide = open; renderSetup(); },
  };
  // "Hosting instructions": the hosting steps over the setup pages.
  let hostGuide = false;

  /** Change settings (from the lobby, or after a game): the Setup page for the room's game, filled in from the room. */
  const openEdit = (room: { mode: string; settings: Record<string, unknown> }) => {
    const draft = setupOf(room);
    setup = { draft, editing: true, page: 'main', picked: draft.mode, pickBack: true };
    error = '';
  };

  const onKey = (e: KeyboardEvent) => {
    if (setup && !hostGuide) {
      if (e.key === 'Escape') {
        if (setup.page === 'more') setupActions.openMore(false);
        else if (setup.page === 'pick' && (setup.pickBack || setup.editing)) setupActions.backFromPick();
        return;
      }
      if (setup.page === 'pick') {
        const t = e.target as HTMLElement | null;
        // Space carries on (Next) even while a game card has the focus.
        if ((e.key === ' ' || e.code === 'Space') && t?.classList?.contains('game-card')) {
          e.preventDefault();
          if (!setup.picked) setupActions.pick(t.dataset.mode as GameMode); else setupActions.usePicked();
          return;
        }
        const next = pickByArrow(setup.picked, e.key);
        if (next) { e.preventDefault(); setupActions.pick(next); focus('.game-card.on'); }
      }
      return;
    }
    if (e.key !== 'Escape') return;
    if (menuOpen) { menuOpen = false; render(); root.querySelector<HTMLElement>('[data-action=host-menu]')?.focus(); return; }
    if (kickMode) { kickMode = false; kickArmed = null; render(); }
  };
  window.addEventListener('keydown', onKey);

  function renderSetup() {
    if (stopped || !setup) return;
    show(root, setupView({ ...setup, mixReady, error, hostGuide }, setupActions));
  }

  /** Remember this setup in the browser (each game its own length and pacing; sound and song mix shared). */
  const rememberHosted = (d: GameSetup) => { memory = rememberSetup(memory, d, true); setupStore(kv).save(memory); };

  async function saveSetup() {
    if (!setup || !session) return;
    const d = setup.draft;
    error = '';
    try {
      await session.updateRoom({ mode: d.mode, settings: settingsOf(d) });
      setup = null;
      rememberHosted(d);
    } catch { error = 'That did not work. Check the connection and try again.'; }
    await refresh();
    if (setup) renderSetup();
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
  const changeSettings = () => { if (state) { openEdit(state.room); renderSetup(); } };

  /** The lobby's top line after the game's name, from the registry: "Song title · 15 songs · 20 s per song". */
  function lobbyFacts(mode: GameMode, raw: Record<string, unknown>) {
    return h('span', { class: 'facts', 'data-facts': '' },
      ...gameFacts(mode, raw).flatMap((f, i) => [i > 0 ? ' ' : null,
        h('span', { 'data-setting': f.key }, '· ', h('span', { class: 'stepper-value' }, f.value), f.text ? ` ${f.text}` : '')]));
  }

  /** The one Host menu: the host's housekeeping, out of the room's way. */
  function hostMenu(hasPlayers: boolean) {
    const close = () => { menuOpen = false; };
    const item = (action: string, ic: Parameters<typeof icon>[0], label: string, fn: () => void) => h('button', {
      class: 'menu-item', role: 'menuitem', type: 'button', 'data-action': action, onclick: () => { close(); fn(); },
    }, icon(ic, 28), label);
    return h('div', { class: 'host-menu', role: 'menu', 'aria-label': 'Host menu', 'data-host-menu': '' },
      item('open-songs', 'note', 'Song settings', openSongs),
      hasPlayers && item('kick-mode', 'kick', 'Remove a player', () => { kickMode = true; kickArmed = null; render(); }),
      h('hr', {}),
      h('a', { class: 'menu-item', role: 'menuitem', href: HOME_HASH, 'data-action': 'home', onclick: () => { closeRoomOnLeave(); close(); } }, icon('home', 28), 'Home'));
  }

  function lobbyView(s: PublicRoomState) {
    const mode = s.room.mode as GameMode;
    // A game whose screens are not built yet (HOST_SCREENS has no entry) cannot start: say so on the Start button.
    const ready = !!games?.[mode];
    const check = ready ? checkCanStart(s.players) : { ok: false as const, reason: `${MODE_LABELS[mode] ?? 'This game'} is not ready yet` };
    const players = [...s.players].sort((a, b) => a.joined_at.localeCompare(b.joined_at));
    const away = players.filter((p) => !p.connected).length;
    const address = joinAddressText(deps.pageUrl());
    if (players.length === 0 && kickMode) kickMode = false;
    const copied = invite === 'copied';

    return hostStage({ class: 'lobby', 'data-page': 'host', 'data-stage': 'lobby' },
      h('div', { class: 'stage-top' },
        h('div', { class: 'lobby-game' },
          // Silly mode's only sign on the big screen: a tiny dot after the D of ONE TRACK MIND that only the host knows about.
          h('span', { class: 'tag' }, 'ONE TRACK MIND', sillyOf(s.room.settings) ? h('span', { class: 'silly-dot', 'data-silly': '', 'aria-hidden': 'true' }) : null), h('span', {}, '·'),
          h('span', { class: 'mode', 'data-mode-name': mode }, MODE_LABELS[mode]),
          lobbyFacts(mode, s.room.settings)),
        h('div', { class: 'lobby-tools' },
          // Last-second changes (a decade, the timer...): everyone stays in the room with their seat.
          h('button', { class: 'menu-btn quiet', type: 'button', 'data-action': 'change-settings', onclick: () => { menuOpen = false; changeSettings(); } },
            icon('sliders', 28), 'Change settings'),
          h('button', {
          class: 'menu-btn', type: 'button', 'data-action': 'host-menu', 'aria-haspopup': 'menu', 'aria-expanded': String(menuOpen),
          onclick: () => { menuOpen = !menuOpen; render(); if (menuOpen) root.querySelector<HTMLElement>('.host-menu .menu-item')?.focus(); },
        }, icon('menu', 28), 'Host menu'))),
      h('div', { class: 'lobby-main' },
        h('div', { class: 'lobby-hero' },
          h('div', { class: 'join' },
            h('div', { class: 'code-label' }, 'Room code'),
            h('div', { class: `room-code-big${(s.room.code.match(/[MW]/g) ?? []).length >= 2 ? ' wide' : ''}`, role: 'text', 'data-room-code': s.room.code, 'aria-label': `Room code ${s.room.code.split('').join(' ')}` }, s.room.code),
            h('div', { class: `join-at${address.length > 22 ? ' long' : ''}` }, 'Join at ', h('b', {}, address))),
          h('div', { class: 'qr-block' }, qrElement(joinUrl(deps.pageUrl(), s.room.code)), h('span', {}, 'or scan to join')),
          h('div', { class: 'lobby-go' },
            h('button', {
              class: 'hbtn primary start', 'data-action': 'start', disabled: check.ok ? null : true,
              onclick: () => { const g = games?.[mode]; if (g) void act(() => g.start()); },
            }, check.ok ? icon('play', 32) : null, check.ok ? 'Start game' : check.reason),
            h('button', {
              class: `hbtn quiet invite${copied ? ' copied' : ''}`, 'data-action': 'copy-invite', onclick: () => void copyInvite(s.room.code),
            }, icon(copied ? 'tick' : 'link', 26), copied ? 'Link copied' : 'Copy invite link'),
            h('p', { class: 'invite-note' }, copied ? 'Paste it in your group chat' : 'for friends somewhere else'))),
        h('div', { class: 'players-block' },
          h('div', { class: 'players-head' },
            h('div', { class: 'title' },
              h('h2', {}, 'Players'),
              h('span', { class: 'count', 'data-count': String(players.length) }, players.length ? `${players.length} joined${away ? ` · ${away} away` : ''}` : '')),
            // Removing someone sits right by the list (it was only in the Host menu, where nobody found it).
            !kickMode && players.length > 0 && h('button', {
              class: 'hbtn remove-start', type: 'button', 'data-action': 'kick-start', onclick: () => { menuOpen = false; kickMode = true; kickArmed = null; render(); },
            }, icon('kick', 22), 'Remove a player'),
            kickMode && h('div', { class: 'kick-bar' },
              h('span', {}, 'Tap × to remove a player'),
              h('button', { class: 'hbtn', 'data-action': 'kick-mode', 'aria-pressed': 'true', onclick: () => { kickMode = false; kickArmed = null; render(); } }, 'Done'))),
          players.length === 0
            ? h('div', { class: 'pempty' },
              h('div', { class: 'big' }, icon('waiting', 36), 'Waiting for players'),
              h('div', { class: 'small' }, 'Everyone joins on their own phone'))
            : h('ul', { class: `pgrid players${players.length > 12 ? ' many' : ''}` }, ...players.map(playerItem))),
        invite === 'failed' && h('p', { class: 'stage-alert', role: 'alert', 'data-invite-link': '' },
          'Could not copy. Send this link: ', h('b', {}, joinUrl(deps.pageUrl(), s.room.code))),
        error && h('p', { class: 'stage-alert', role: 'alert' }, error)),
      menuOpen && h('div', { class: 'menu-backdrop', 'aria-hidden': 'true', onclick: () => { menuOpen = false; render(); } }),
      menuOpen && hostMenu(players.length > 0),
    );
  }

  function openSongs() {
    if (!session) return;
    songs?.close();
    songs = openSongsScreen(root, {
      session, loadPool,
      onBack: () => { songs?.close(); songs = null; render(); },
    });
  }

  function render() {
    if (stopped) return;
    awake.set(state?.room.status === 'playing'); // the screen stays on from Start to the final results
    if (!state) { renderSetup(); return; }
    eachGame((g) => g.onPublic(state!)); // each also resets itself when the room goes back to the lobby
    if (inGame(state)) { setup = null; menuOpen = false; kickMode = false; if (songs) { songs.close(); songs = null; } return; } // the game's own screens draw themselves
    if (setup) { renderSetup(); return; }
    if (songs) return; // the Songs screen draws itself
    show(root, lobbyView(state));
  }

  // ------------------------------------------------------------------ lifecycle
  async function open(creds: { code: string; roomId: string; hostToken: string }) {
    await teardown(); // nothing from an earlier room may keep listening
    session = new HostSession(backend, creds, playedStore(kv));
    eachGame((g) => g.stop());
    const gameDeps = {
      session, player: deps.player ?? htmlClipPlayer(), now: deps.now, rng: deps.rng,
      loadPool,
      code: creds.code,
      // "Change settings" on the game-over screen: a clean lobby (the finished game's rounds, scores and results are gone),
      // with the setup screen open over it.
      onLobby: () => void act(async () => {
        await session!.newGame();
        if (state) openEdit(state.room);
      }),
      onEnded: () => void ended(),
      tutorial: deps.tutorial ?? true,
    };
    games = makeAll(HOST_SCREENS, root, gameDeps);
    try {
      stops.push(await session.mirrorPresence());
      stops.push(await watchRoom(backend, creds.roomId, (s) => { if (!stopped) { state = s; render(); } }));
    } catch (e) {
      await teardown();
      session = null; state = null;
      if (e instanceof Error && e.message === ROOM_NOT_FOUND) {
        renderStarting('That room has ended. Start a new one.', true);
      } else {
        renderStarting('Could not reach the game server.', true);
      }
    }
  }

  /** End game from the paused card: the room is already deleted, so let go of it and go home. */
  async function ended() {
    eachGame((g) => g.stop()); games = null;
    await teardown();
    session = null; state = null;
    if (stopped) return;
    if (deps.onEnded) deps.onEnded(); else location.hash = HOME_HASH;
  }

  let creating = false;
  async function create() {
    // One room per host page: never a second room while one is being made or is open (it would draw over this one).
    if (creating || session) { setup = null; render(); return; }
    creating = true;
    try { await createOnce(); } finally { creating = false; }
  }
  async function createOnce() {
    const d = setup?.draft ?? recallSetup(memory);
    setup = null; error = '';
    renderStarting();
    try {
      const creds = await createHostRoom(backend, d.mode, {
        ...settingsOf(d), ...(deps.silly ? { silly: 'tilt' } : {}), ...bankSettings(pageBank),
      });
      if (stopped) return; // the host left before the room was ready; it expires on its own
      rememberHosted(d);
      await open(creds);
    } catch {
      if (stopped) return;
      setup = { draft: d, editing: false, page: 'main', picked: d.mode, pickBack: true };
      error = 'Could not create a room. Check the connection and try again.';
      renderSetup();
    }
  }

  const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
  document.addEventListener('visibilitychange', onVisible);
  const awake = keepScreenAwake();

  // No room is remembered between visits: opening this page always starts a brand new game (only the choices are kept).
  clearOldHostStorage(kv);
  renderSetup();

  return {
    hosting: () => session !== null,
    async stop() {
      stopped = true;
      awake.stop();
      songs?.close();
      eachGame((g) => g.stop());
      clearTimeout(kickTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('keydown', onKey);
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
