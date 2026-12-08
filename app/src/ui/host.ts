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
  let menuOpen = false; // the lobby's Host menu popover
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
  // The setup screen's second view (song mix and pacing). UI state only: the draft is the same in both views.
  let setupMore = false;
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

  /** Short notes beside Hits / Everything / Deep cuts (they sit on one line next to the control). */
  const POPULARITY_SHORT: Record<Popularity, string> = {
    hits: 'Only the best-known songs of each decade.',
    everything: 'Every song is equally likely.',
    deep: 'Only the lesser-known songs of each decade.',
  };

  /**
   * The More options card's summary: one part per tucked-away setting, so the host never has to open it just to check.
   * A part is "changed" when it differs from the standard game (defaultSetup), and then shows in bold.
   */
  function moreSummary(d: GameSetup): Array<{ text: string; changed: boolean }> {
    const std = defaultSetup();
    const allDecades = d.decades.length >= ALL_DECADES.length;
    const allGenres = d.genres.length >= GENRES.length;
    const dec = decadesSummary(d.decades);
    return [
      ...(mixReady.popularity ? [{ text: d.popularity === 'everything' ? 'All songs' : POPULARITY_LABELS[d.popularity], changed: d.popularity !== 'everything' }] : []),
      { text: allDecades ? 'All decades' : (/^\d+ /.test(dec) || dec.includes('–') ? dec : `${dec} only`), changed: !allDecades },
      ...(mixReady.genres ? [{ text: allGenres ? 'All genres' : genresSummary(d.genres), changed: !allGenres }] : []),
      { text: `${d.roundSeconds} s to answer`, changed: d.roundSeconds !== std.roundSeconds },
      { text: d.autoAdvance > 0 ? `Next song after ${d.autoAdvance} s` : 'You press Next', changed: d.autoAdvance !== std.autoAdvance },
      { text: d.lateJoin ? 'Late joiners welcome' : 'No late joiners', changed: d.lateJoin !== std.lateJoin },
    ];
  }

  /** Puts the six More options settings back to the standard game (mode, sound and length stay). */
  function resetMore() {
    const std = defaultSetup();
    setDraft({ popularity: std.popularity, decades: std.decades, genres: std.genres, roundSeconds: std.roundSeconds, autoAdvance: std.autoAdvance, lateJoin: std.lateJoin });
  }

  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (setup) { if (setupMore && !hostGuide) openMore(false); return; }
    if (menuOpen) { menuOpen = false; render(); root.querySelector<HTMLElement>('[data-action=host-menu]')?.focus(); return; }
    if (kickMode) { kickMode = false; kickArmed = null; render(); }
  };
  window.addEventListener('keydown', onEscape);
  const openMore = (open: boolean) => {
    setupMore = open; error = ''; renderSetup();
    const focus = open ? '[data-popularity].on, [data-decade]' : '[data-action=more-options]';
    root.querySelector<HTMLElement>(focus)?.focus();
  };

  /** The first view: only what a host picks per game (mode, sound, length), plus a card that opens More options. */
  function essentialsBody(d: GameSetup) {
    const tl = d.mode === 'timeline';
    const parts = moreSummary(d);
    const changed = parts.filter((p) => p.changed).length;
    const summaryText = parts.map((p) => p.text).join(' · ');
    return h('div', { class: 'setup-body' },
      choice('mode', 'Game', d.mode, [
        { value: 'closest_year', title: MODE_LABELS.closest_year, note: 'Guess each song’s year. Closer scores more.' },
        { value: 'timeline', title: MODE_LABELS.timeline, note: 'Build a timeline. First to the target wins.' },
      ], (mode) => setDraft({ mode })),
      choice('audio', 'Sound', d.audio, [
        { value: 'host', title: AUDIO_LABELS.host, icon: 'screen', note: 'Songs play here, for one room.' },
        { value: 'phones', title: AUDIO_LABELS.phones, icon: 'phone', note: 'Songs play on every phone.' },
      ], (audio) => setDraft({ audio })),
      h('div', { class: 'setup-strip' },
        h('div', { class: 'length-tile' }, tl ? stepper('Cards to win', 'targetCards', d.targetCards) : stepper('Rounds', 'rounds', d.rounds)),
        h('button', {
          class: 'more-card', type: 'button', 'data-action': 'more-options', 'aria-expanded': 'false',
          'aria-label': `More options: ${summaryText}`, onclick: () => openMore(true),
        },
          icon('sliders', 36),
          h('span', { class: 'more-text' },
            h('span', { class: 'more-title' }, 'More options', changed > 0 && h('span', { class: 'more-badge', 'data-changed': String(changed) }, `${changed} changed`)),
            h('span', { class: 'more-sum', 'data-summary': '' },
              ...parts.flatMap((p, i) => [i > 0 ? ' · ' : null, h(p.changed ? 'b' : 'span', { class: 'part' }, p.text)]))),
          icon('chevronRight', 36, 'chev'))));
  }

  /** A pacing tile: the setting on one line, a short note below. */
  const paceTile = (control: HTMLElement, note: string) => h('div', { class: 'pace-tile' }, control, h('p', { class: 'pace-note' }, note));

  /** The second view: the song mix and the pacing, in two calm panels. */
  function moreBody(d: GameSetup) {
    return h('div', { class: 'more-body', role: 'region', 'aria-label': 'More options' },
      h('section', { class: 'group', 'aria-label': 'Song mix' },
        h('h3', { class: 'group-head' }, 'SONG MIX'),
        mixReady.popularity && h('div', { class: 'row' }, popularitySetting(d.popularity), h('span', { class: 'row-note' }, POPULARITY_SHORT[d.popularity])),
        decadesSetting(d.decades),
        mixReady.genres && genresSetting(d.genres)),
      h('section', { class: 'group', 'aria-label': 'Pacing' },
        h('h3', { class: 'group-head' }, 'PACING'),
        h('div', { class: 'pace' },
          paceTile(stepper('Timer', 'roundSeconds', d.roundSeconds, ' s'), 'Time to answer each song.'),
          paceTile(stepper('Auto-advance', 'autoAdvance', d.autoAdvance, '', autoAdvanceLabel),
            d.autoAdvance > 0 ? `Next song starts ${d.autoAdvance} s after each answer.` : 'You press Next after each answer.'),
          paceTile(onOff('late-join', 'Late joiners', d.lateJoin, (lateJoin) => setDraft({ lateJoin })),
            d.lateJoin ? 'Latecomers join at the next song.' : 'No new players once it starts.'))));
  }

  function setupView(d: GameSetup, editing: boolean) {
    const more = setupMore;
    const save = h('button', {
      class: 'hbtn primary', 'data-action': editing ? 'save-settings' : 'create', 'aria-keyshortcuts': 'Space',
      onclick: () => void (editing ? saveSetup() : create()),
    }, editing ? icon('tick', 28) : icon('play', 28), editing ? 'Save settings' : 'Host game');
    bindSpace(() => save);
    const tag = editing ? 'CHANGE SETTINGS' : 'HOST A GAME';
    const changed = moreSummary(d).some((p) => p.changed);
    const tools = more
      ? (changed ? h('button', { class: 'hbtn quiet', 'data-action': 'reset-more', onclick: resetMore }, 'Reset to defaults') : null)
      : editing
        ? h('button', { class: 'hbtn quiet', 'data-action': 'cancel-settings', onclick: () => { setup = null; setupMore = false; error = ''; render(); } }, 'Cancel')
        : h('div', { class: 'tools' }, guideButton(), homeLink());
    return hostStage({ class: `setup${more ? ' more-view' : ''}`, 'data-page': 'host', 'data-stage': 'setup', 'data-view': more ? 'more' : 'main' },
      stageTop(more ? `${tag} › MORE OPTIONS` : tag, '', tools),
      more ? moreBody(d) : essentialsBody(d),
      h('div', { class: 'stage-foot' },
        error ? h('p', { class: 'setup-note bad', role: 'alert' }, error) : h('p', { class: 'setup-note' }),
        h('div', { class: 'right' },
          more && h('button', { class: 'hbtn raised', 'data-action': 'more-done', onclick: () => openMore(false) }, icon('tick', 28), 'Done'),
          save)),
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
      setup = null; setupMore = false;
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
  const changeSettings = () => { if (state) { setup = { draft: setupOf(state.room), editing: true }; setupMore = false; error = ''; renderSetup(); } };

  /** The lobby's top line: rounds (or cards to win) and the timer. Everything else is one tap away under Change settings. */
  function lobbyFacts(mode: GameMode, raw: Record<string, unknown>) {
    const st = normalizeSettings(raw);
    const tl = mode === 'timeline';
    return h('span', { class: 'facts', 'data-facts': '' },
      h('span', { 'data-setting': tl ? 'targetCards' : 'rounds' }, '· ', h('span', { class: 'stepper-value' }, String(tl ? st.targetCards : st.rounds)), tl ? ' cards to win' : ' rounds'), ' ',
      h('span', { 'data-setting': 'roundSeconds' }, '· ', h('span', { class: 'stepper-value' }, `${st.roundSeconds} s`), ' to guess'));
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
      h('a', { class: 'menu-item', role: 'menuitem', href: HOME_HASH, 'data-action': 'home', onclick: close }, icon('home', 28), 'Home'));
  }

  function lobbyView(s: PublicRoomState) {
    const mode = s.room.mode as GameMode;
    const check = checkCanStart(s.players);
    const players = [...s.players].sort((a, b) => a.joined_at.localeCompare(b.joined_at));
    const away = players.filter((p) => !p.connected).length;
    const address = joinAddressText(deps.pageUrl());
    if (players.length === 0 && kickMode) kickMode = false;
    const copied = invite === 'copied';

    return hostStage({ class: 'lobby', 'data-page': 'host', 'data-stage': 'lobby' },
      h('div', { class: 'stage-top' },
        h('div', { class: 'lobby-game' },
          h('span', { class: 'tag' }, 'JUKEBOX'), h('span', {}, '·'),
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
              onclick: () => void act(() => games![mode].start()),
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
      session, loadPool: deps.loadPool ?? defaultLoadPool,
      onBack: () => { songs?.close(); songs = null; render(); },
    });
  }

  function render() {
    if (stopped) return;
    if (!state) { renderSetup(); return; }
    games?.closest_year.onPublic(state); // each also resets itself when the room goes back to the lobby
    games?.timeline.onPublic(state);
    if (inGame(state)) { setup = null; menuOpen = false; kickMode = false; if (songs) { songs.close(); songs = null; } return; } // the game's own screens draw themselves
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
    setup = null; setupMore = false; error = '';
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
      window.removeEventListener('keydown', onEscape);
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
