import {
  ALL_DECADES, AUDIO_LABELS, CONFIG, GENRES, MODES, NAME_TARGET_LABELS, POPULARITY_LABELS, POPULARITY_NOTES,
  autoAdvanceLabel, clipSteps, decadeLabel, modeInfo, moreChanged, moreSummary, stepSetting, toggleDecade, toggleGenre,
  type GameMode, type GameSetup, type Genre, type LobbySettings, type ModeInfo, type Popularity,
} from '../logic';
import { h, type Child } from './dom';
import { bindSpace, hostStage, icon, type IconName } from './kit';
import { HOME_HASH } from './route';
import { guideContext, guideSteps, stepBlock } from './tutorial';

/**
 * The host's setup pages, before the room exists and again from the lobby's Change settings:
 *   pick  Choose a game: four big cards (the registry's order, logic/modes.ts), Next (or Use this game when editing)
 *   main  the game's Setup page: header with Change game, Players name the (Blitz, Snippet), Sound, the length, More options
 *   more  More options: the song mix and the game's pacing
 * A pure view of the state host.ts keeps: every change goes back through `act`, then host.ts draws again.
 */
export type SetupPage = 'pick' | 'main' | 'more';

export interface SetupState {
  draft: GameSetup;
  /** Editing the open room's settings (from the lobby): the pages say so and the last button saves. */
  editing: boolean;
  page: SetupPage;
  /** The highlighted card on Choose a game (becomes the game on Next). Null on a fresh visit: nothing is preselected. */
  picked: GameMode | null;
  /** Choose a game was opened from the Setup page (Change game), so it offers Back. */
  pickBack: boolean;
  /** The songs carry genre and popularity data (the choices show only then). */
  mixReady: { genres: boolean; popularity: boolean };
  error: string;
  hostGuide: boolean;
}

export interface SetupActions {
  set(patch: Partial<GameSetup>): void;
  fail(message: string): void;
  pick(mode: GameMode): void;
  usePicked(): void;
  backFromPick(): void;
  changeGame(): void;
  openMore(open: boolean): void;
  resetMore(): void;
  /** Host game, or Save settings when editing. */
  go(): void;
  cancel(): void;
  guide(open: boolean): void;
}

const GAME_ICON: Record<ModeInfo['icon'], IconName> = { gauge: 'gauge', timeline: 'timeline', bolt: 'bolt', stopwatch: 'stopwatch' };
const gameIcon = (m: ModeInfo, size: number) => h('span', { class: 'gi', 'aria-hidden': 'true' }, icon(GAME_ICON[m.icon], size));

/** Short notes beside Hits / Everything / Deep cuts (they sit on one line next to the control). */
const POPULARITY_SHORT: Record<Popularity, string> = {
  hits: 'Only the best-known songs of each decade.',
  everything: 'Every song is equally likely.',
  deep: 'Only the lesser-known songs of each decade.',
};

/** "HOST A GAME › BLITZ › MORE OPTIONS": the top bar's breadcrumb. */
function crumbTop(parts: string[], tools: Child): HTMLElement {
  return h('header', { class: 'stage-top' },
    h('span', { class: 'tag crumbs', 'data-crumbs': parts.join(' › ') },
      ...parts.flatMap((p, i) => [i > 0 ? h('span', { class: 'crumb', 'aria-hidden': 'true' }, ' › ') : null, p])),
    tools ?? h('span', {}));
}

export function setupView(st: SetupState, act: SetupActions): HTMLElement {
  const d = st.draft;
  const m = modeInfo(st.page === 'pick' ? st.picked ?? d.mode : d.mode);
  const root = st.editing ? 'CHANGE SETTINGS' : 'HOST A GAME';
  const homeLink = h('a', { class: 'hbtn quiet', href: HOME_HASH, 'data-action': 'home' }, icon('home', 24), 'Home');
  const guideBtn = h('button', { class: 'hbtn quiet', 'data-action': 'host-guide', onclick: () => act.guide(true) }, icon('help', 24), 'Hosting instructions');
  const cancel = h('button', { class: 'hbtn quiet', 'data-action': 'cancel-settings', onclick: act.cancel }, 'Cancel');
  const tools = st.editing ? h('div', { class: 'tools' }, guideBtn, cancel) : h('div', { class: 'tools' }, guideBtn, homeLink);

  let top: HTMLElement;
  let body: HTMLElement;
  let note: Child = null;
  let buttons: HTMLButtonElement[];
  if (st.page === 'pick') {
    top = crumbTop([root, 'CHOOSE A GAME'], tools);
    body = pickBody(st, act);
    note = st.editing ? 'Players stay in the room while you change games.'
      : st.picked ? 'You can change this later from the lobby.' : 'Pick a game to carry on.';
    const go = h('button', { class: 'hbtn primary', 'data-action': 'use-game', 'aria-keyshortcuts': 'Space', onclick: act.usePicked, disabled: !st.picked },
      ...(st.editing ? [icon('tick', 30), 'Use this game'] : ['Next', icon('chevronRight', 30)]));
    buttons = st.pickBack || st.editing
      ? [h('button', { class: 'hbtn raised', 'data-action': 'pick-back', onclick: act.backFromPick }, icon('chevronLeft', 30), 'Back'), go]
      : [go];
  } else {
    const more = st.page === 'more';
    top = crumbTop(more ? [root, m.name.toUpperCase(), 'MORE OPTIONS'] : [root, m.name.toUpperCase()],
      more ? (moreChanged(d) ? h('button', { class: 'hbtn quiet', 'data-action': 'reset-more', onclick: act.resetMore }, 'Reset to defaults') : null) : tools);
    body = more ? moreBody(st, act) : mainBody(st, act);
    if (!more && m.rulesLine) note = h('span', { 'data-rules': d.mode }, m.rulesLine);
    const go = h('button', {
      class: 'hbtn primary', 'data-action': st.editing ? 'save-settings' : 'create', 'aria-keyshortcuts': 'Space', onclick: act.go,
    }, icon(st.editing ? 'tick' : 'play', 28), st.editing ? 'Save settings' : 'Host game');
    buttons = more ? [h('button', { class: 'hbtn raised', 'data-action': 'more-done', onclick: () => act.openMore(false) }, icon('tick', 28), 'Done'), go] : [go];
  }
  const main = buttons[buttons.length - 1];
  bindSpace(() => (st.hostGuide ? null : main));

  return hostStage({ class: `setup setup-${st.page}${st.page === 'more' ? ' more-view' : ''}`, 'data-page': 'host', 'data-stage': 'setup', 'data-view': st.page, 'data-game': st.page === 'pick' ? st.picked ?? '' : d.mode },
    top,
    body,
    h('div', { class: 'stage-foot' },
      st.error ? h('p', { class: 'setup-note bad', role: 'alert' }, st.error) : h('p', { class: 'setup-note' }, note),
      h('div', { class: 'right' }, ...buttons)),
    st.hostGuide && hostGuideCover(act));
}

// ------------------------------------------------------------------ Choose a game
function pickBody(st: SetupState, act: SetupActions): HTMLElement {
  return h('div', { class: 'pick-body' },
    h('h2', { class: 'pick-title' }, 'Which game?'),
    h('div', { class: 'games', role: 'radiogroup', 'aria-label': 'Game' },
      ...MODES.map((g, i) => {
        const on = g.id === st.picked;
        return h('button', {
          class: `game-card${on ? ' on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(on), 'data-mode': g.id,
          tabindex: on || (!st.picked && i === 0) ? '0' : '-1', onclick: () => act.pick(g.id),
        },
          gameIcon(g, 48),
          h('span', { class: 'game-name' }, g.name),
          on && icon('tick', 40, 'ic-accent game-tick'),
          h('span', { class: 'game-blurb' }, g.blurb),
          h('span', { class: 'game-facts' }, ...g.facts.map((f) => h('span', { class: 'game-fact' }, f))));
      })));
}

/** Arrow keys on Choose a game: move the highlight around the 2 x 2 grid. Returns the new mode, or null. */
export function pickByArrow(current: GameMode | null, key: string): GameMode | null {
  const cols = 2;
  if (current === null) return key.startsWith('Arrow') ? MODES[0].id : null;
  const i = MODES.findIndex((g) => g.id === current);
  const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols };
  if (!(key in step)) return null;
  const j = i + step[key];
  return j >= 0 && j < MODES.length ? MODES[j].id : null;
}

// ------------------------------------------------------------------ Setup (essentials)
/** Two big choices side by side, each with an icon and a one-line note. */
function choice<T extends string>(attr: string, label: string, value: T, options: Array<{ value: T; title: string; note: string; icon: IconName }>, pick: (v: T) => void) {
  return h('div', { class: 'setup-row', 'data-setting': attr },
    h('span', { class: 'setting-label' }, label),
    h('div', { class: 'choice-row', role: 'group', 'aria-label': label },
      ...options.map((o) => h('button', {
        class: `choice${o.value === value ? ' on' : ''}`, [`data-${attr}`]: o.value, 'aria-pressed': String(o.value === value),
        onclick: () => { if (o.value !== value) pick(o.value); },
      },
        h('span', { class: 'gi', 'aria-hidden': 'true' }, icon(o.icon, 30)),
        h('span', { class: 'choice-text' },
          h('span', { class: 'choice-title' }, o.title),
          h('span', { class: 'choice-note' }, o.note)),
        o.value === value && icon('tick', 28, 'ic-accent choice-tick')))));
}

/** A setting: label, then − value + in one pill. */
function stepper(act: SetupActions, label: string, key: keyof LobbySettings, value: number, display = (v: number) => String(v)) {
  const range = CONFIG.lobby[key];
  const step = (dir: 1 | -1) => act.set({ [key]: stepSetting(key, value, dir) });
  return h('div', { class: 'setting', 'data-setting': key },
    h('span', { class: 'setting-label' }, label),
    h('span', { class: 'pill' },
      h('button', { class: 'pill-btn', 'aria-label': `Less: ${label}`, disabled: value <= range.min ? true : null, onclick: () => step(-1) }, '−'),
      h('span', { class: 'pill-value stepper-value' }, display(value)),
      h('button', { class: 'pill-btn', 'aria-label': `More: ${label}`, disabled: value >= range.max ? true : null, onclick: () => step(1) }, '+')));
}

function mainBody(st: SetupState, act: SetupActions): HTMLElement {
  const d = st.draft;
  const m = modeInfo(d.mode);
  const parts = moreSummary(d, st.mixReady);
  const changed = parts.filter((p) => p.changed).length;
  const summaryText = parts.map((p) => p.text).join(' · ');
  const two = m.namesTarget;
  return h('div', { class: `setup-body${two ? ' two-rows' : ''}` },
    h('div', { class: 'ghead', 'data-game-head': d.mode },
      gameIcon(m, 34),
      h('div', { class: 'ghead-text' }, h('div', { class: 'ghead-name' }, m.name), h('div', { class: 'ghead-blurb' }, m.blurb)),
      h('button', { class: 'hbtn chg', type: 'button', 'data-action': 'change-game', onclick: act.changeGame }, icon('chevronLeft', 24), 'Change game')),
    two && choice('name-target', 'Players name the', d.nameTarget, [
      { value: 'title', title: NAME_TARGET_LABELS.title, icon: 'note', note: 'Type the name of the song.' },
      { value: 'artist', title: NAME_TARGET_LABELS.artist, icon: 'mic', note: 'Type who sings or plays it.' },
    ], (nameTarget) => act.set({ nameTarget })),
    choice('audio', 'Sound', d.audio, [
      { value: 'host', title: AUDIO_LABELS.host, icon: 'screen', note: 'Songs play here, for one room.' },
      { value: 'phones', title: AUDIO_LABELS.phones, icon: 'phone', note: 'Songs play on every phone.' },
    ], (audio) => act.set({ audio })),
    h('div', { class: 'setup-strip' },
      h('div', { class: 'length-tile' }, stepper(act, m.length.label, m.length.key, d[m.length.key])),
      h('button', {
        class: 'more-card', type: 'button', 'data-action': 'more-options', 'aria-expanded': 'false',
        'aria-label': `More options: ${summaryText}`, onclick: () => act.openMore(true),
      },
        icon('sliders', 36),
        h('span', { class: 'more-text' },
          h('span', { class: 'more-title' }, 'More options', changed > 0 && h('span', { class: 'more-badge', 'data-changed': String(changed) }, `${changed} changed`)),
          h('span', { class: 'more-sum', 'data-summary': '' },
            ...parts.flatMap((p, i) => [i > 0 ? ' · ' : null, h(p.changed ? 'b' : 'span', { class: 'part' }, p.text)]))),
        icon('chevronRight', 36, 'chev'))));
}

// ------------------------------------------------------------------ More options
/**
 * A multi-select row (Decades, Genres). Chosen chips have a pink outline, plum fill and a tick badge on the corner;
 * off chips are grey outlines. The label shows "All 8" or "3 of 8 · All", where All turns everything back on. The last
 * chip left on cannot be turned off: tapping it says why in the footer.
 */
function chipSetting<T extends string | number>(act: SetupActions, o: {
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
          onclick: () => { if (last) act.fail(`At least one ${o.noun} has to stay on.`); else o.toggle(it.value); },
        }, h('span', { class: 'chip-mark', 'aria-hidden': 'true' }, icon('tick', 16)), it.text);
      })));
}

/** Hits / Everything / Deep cuts: one segmented control, one lit segment. */
function popularitySetting(act: SetupActions, value: Popularity) {
  return h('div', { class: 'setting', 'data-setting': 'popularity' },
    h('span', { class: 'setting-label' }, 'Songs'),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Which songs' },
      ...(['hits', 'everything', 'deep'] as const).map((p) => h('button', {
        class: `seg-btn${p === value ? ' on' : ''}`, type: 'button', 'data-popularity': p, 'aria-pressed': String(p === value),
        title: POPULARITY_NOTES[p], onclick: () => { if (p !== value) act.set({ popularity: p }); },
      }, POPULARITY_LABELS[p]))));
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

/** A pacing tile: the setting on one line, a short note below. */
const paceTile = (control: HTMLElement, note: string, attrs: Record<string, string> = {}) =>
  h('div', { class: 'pace-tile', ...attrs }, control, h('p', { class: 'pace-note' }, note));

/** Snippet has no timer: its first pacing tile shows the clip steps, read-only and marked "Set by game". */
function clipTile(): HTMLElement {
  const steps = clipSteps();
  const max = Math.max(...steps.map((s) => s.seconds));
  return h('div', { class: 'pace-tile clip-tile', 'data-setting': 'clip-steps', role: 'group', 'aria-label': 'Clip grows, set by the game' },
    h('div', { class: 'setting' }, h('span', { class: 'setting-label' }, 'Clip grows'), h('span', { class: 'fixed-tag' }, 'SET BY GAME')),
    h('div', { class: 'clip-steps' }, ...steps.map((s) => h('div', { class: 'clip-step' },
      h('span', { class: 'clip-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${(s.seconds / max) * 100}%` })),
      h('span', { class: 'clip-s' }, `${s.seconds} s`),
      h('span', { class: 'clip-p' }, `${s.points} pts`)))));
}

function moreBody(st: SetupState, act: SetupActions): HTMLElement {
  const d = st.draft;
  const m = modeInfo(d.mode);
  const timer = m.timer;
  return h('div', { class: 'more-body', role: 'region', 'aria-label': 'More options' },
    h('section', { class: 'group', 'aria-label': 'Song mix' },
      h('h3', { class: 'group-head' }, 'SONG MIX'),
      st.mixReady.popularity && h('div', { class: 'row' }, popularitySetting(act, d.popularity), h('span', { class: 'row-note' }, POPULARITY_SHORT[d.popularity])),
      chipSetting(act, {
        key: 'decades', attr: 'decade', label: 'Decades', noun: 'decade', chosen: d.decades,
        items: ALL_DECADES.map((x) => ({ value: x, text: `${String(x).slice(2)}s`, aria: decadeLabel(x) })),
        toggle: (x) => act.set({ decades: toggleDecade(d.decades, x) }), setAll: () => act.set({ decades: [...ALL_DECADES] }),
      }),
      st.mixReady.genres && chipSetting<Genre>(act, {
        key: 'genres', attr: 'genre', label: 'Genres', noun: 'genre', chosen: d.genres,
        items: GENRES.map((g) => ({ value: g.key, text: g.label, aria: g.label })),
        toggle: (g) => act.set({ genres: toggleGenre(d.genres, g) }), setAll: () => act.set({ genres: GENRES.map((g) => g.key) }),
      })),
    h('section', { class: 'group', 'aria-label': 'Pacing' },
      h('h3', { class: 'group-head' }, 'PACING'),
      h('div', { class: 'pace' },
        timer ? paceTile(stepper(act, timer.label, timer.key, d[timer.key], (v) => `${v} s`), timer.note) : clipTile(),
        paceTile(stepper(act, 'Auto-advance', 'autoAdvance', d.autoAdvance, autoAdvanceLabel),
          d.autoAdvance > 0 ? `Next song starts ${d.autoAdvance} s after each answer.` : 'You press Next after each answer.'),
        paceTile(onOff('late-join', 'Late joiners', d.lateJoin, (lateJoin) => act.set({ lateJoin })),
          d.lateJoin ? 'Latecomers join at the next song.' : 'No new players once it starts.'))));
}

// ------------------------------------------------------------------ Hosting instructions
/** The hosting steps over the setup pages (a panel, not a page, so nothing chosen is lost). */
function hostGuideCover(act: SetupActions): HTMLElement {
  const close = h('button', { class: 'hbtn primary', 'data-action': 'close-guide', 'aria-keyshortcuts': 'Space', onclick: () => act.guide(false) }, 'Got it');
  bindSpace(() => close);
  return h('div', { class: 'host-guide-cover', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Hosting instructions', 'data-host-guide': '' },
    h('div', { class: 'host-guide-head' }, h('h2', {}, 'Hosting instructions'), close),
    h('div', { class: 'host-guide-steps' }, ...guideSteps('host', guideContext(null)).map((s, i) => stepBlock(s, i + 1, 'stage'))));
}
