import { ALL_DECADES, ALL_GENRES, CONFIG, decadeLabel, GENRES, MODES, POPULARITY_LABELS, POPULARITY_NOTES, type GameMode, type Popularity } from '../../logic';
import { hasTurnRules, nameList, normalizeMatchSettings, turnMinutes, type MatchKind, type MatchSettings } from '../../logic/match';
import { matchStore, type MatchApi } from '../../net/match/client';
import type { KV } from '../../net';
import { h } from '../dom';
import { icon } from '../kit';
import { bigButton, brandMark, card, errorLine, phoneScreen, topRow } from '../phoneKit';
import { NAME_KEY } from './match';
import { TURN_SCREENS } from './screens';
import './turns.css';

/**
 * Start a turn-based game (#/turns): Duel or Group, which game, how many songs, the game's own timer or "Players name
 * the", the song mix, and your name. Start plays the songs straight away; Send comes after.
 * The choices are remembered on this phone for next time.
 *
 * Rematch with new settings (#/turns/again/CODE, `again`): the same page filled in with that game's choices, without
 * Duel/Group or a name (the same people play on, in the same seats). Its button makes the rematch, and the running
 * total carries on.
 */
export interface StartPageDeps { api: MatchApi; kv: KV; go: (hash: string) => void; now?: () => number; again?: string }

export const TURN_SETUP_KEY = 'jukebox.turnSetup';

interface Choice { kind: MatchKind; game: GameMode; settings: MatchSettings }

/** Games that can be played in turns: rules on the server side and screens on the phone. */
export const turnGames = () => MODES.filter((m) => hasTurnRules(m.id) && TURN_SCREENS[m.id]);

function recall(kv: KV): Choice {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(kv.getItem(TURN_SETUP_KEY) ?? '{}') as Record<string, unknown>; } catch { /* fresh */ }
  const games = turnGames();
  const game = games.find((g) => g.id === raw.game)?.id ?? games[0]?.id ?? 'closest_year';
  return { kind: raw.kind === 'group' ? 'group' : 'duel', game, settings: normalizeMatchSettings(raw.settings) };
}

export function mountStart(root: HTMLElement, deps: StartPageDeps): { stop(): Promise<void> } {
  const { kv, api } = deps;
  let c = recall(kv);
  // Rematch with new settings: the finished game's code, my seat in it, and who plays (filled in once it loads).
  const again = deps.again ? { code: deps.again, token: matchStore(kv).get(deps.again)?.token ?? null, names: [] as string[] } : null;
  let busy = false;
  let stopped = false;
  const T = CONFIG.turns;
  const L = CONFIG.lobby;

  const name = h('input', {
    class: 'ph-input', id: 'turn-name', type: 'text', maxlength: CONFIG.maxNameLength, autocomplete: 'nickname',
    autocapitalize: 'words', enterkeyhint: 'done', placeholder: 'Nickname, e.g. Sam', 'aria-label': 'Your name', value: kv.getItem(NAME_KEY) ?? '',
  });
  const msg = errorLine('', { 'data-message': 'start' });
  msg.hidden = true;
  const startBtn = bigButton('', { 'data-action': 'start-match' });
  startBtn.addEventListener('click', () => void start());
  name.addEventListener('input', () => paintStart());

  function save() {
    try { kv.setItem(TURN_SETUP_KEY, JSON.stringify(c)); } catch { /* not remembered */ }
  }
  function paintStart() {
    if (busy) return;
    if (again) {
      startBtn.hidden = false;
      startBtn.disabled = !c.settings.decades.length || !c.settings.genres.length;
      startBtn.textContent = 'Start the rematch';
      return;
    }
    // No name yet: no Start button at all. A greyed-out "Type your name to start" bar pinned to the bottom read as a box
    // to type in (Nathan, Dec 21); the "Scroll down" pill already leads down to the name box, and Start appears once typed.
    const ready = !!name.value.trim();
    startBtn.hidden = !ready;
    startBtn.disabled = !ready || !c.settings.decades.length || !c.settings.genres.length;
    startBtn.textContent = 'Start and play';
  }

  async function start() {
    if (busy || startBtn.disabled) return;
    if (again) return startRematch();
    busy = true;
    startBtn.hidden = false; startBtn.disabled = true; startBtn.textContent = 'Picking the songs…';
    msg.hidden = true;
    try { kv.setItem(NAME_KEY, name.value.trim()); } catch { /* not remembered */ }
    save();
    const r = await api.create({ game: c.game, kind: c.kind, settings: { ...c.settings }, name: name.value });
    if (stopped) return;
    busy = false;
    if (r.ok) {
      matchStore(kv).put({ code: r.code, token: r.token, name: r.view.me?.name ?? name.value.trim(), game: c.game, kind: c.kind, savedAt: (deps.now ?? Date.now)() });
      deps.go(`#/m/${r.code}`);
      return;
    }
    msg.querySelector('.ph-error-text')!.textContent = r.reason === 'few-songs'
      ? 'Not enough songs fit those choices. Turn on more decades or genres, or pick Everything.'
      : r.reason === 'too-long' ? `Names can be up to ${CONFIG.maxNameLength} letters.`
      : 'Could not start the game. Check your connection and try again.';
    msg.hidden = false;
    paintStart();
  }

  async function startRematch() {
    if (!again?.token) return;
    busy = true;
    startBtn.disabled = true; startBtn.textContent = 'Picking the songs…';
    msg.hidden = true;
    save();
    const r = await api.rematch(again.code, again.token, { game: c.game, settings: { ...c.settings } });
    if (stopped) return;
    busy = false;
    if (r.ok) {
      const old = matchStore(kv).get(again.code);
      matchStore(kv).put({ code: r.code, token: again.token, name: old?.name ?? '', game: c.game, kind: c.kind, savedAt: (deps.now ?? Date.now)() });
      deps.go(`#/m/${r.code}`);
      return;
    }
    msg.querySelector('.ph-error-text')!.textContent = r.reason === 'few-songs'
      ? 'Not enough new songs fit those choices. Turn on more decades or genres, or pick Everything.'
      : 'Could not start the rematch. Check your connection and try again.';
    msg.hidden = false;
    paintStart();
  }

  // ------------------------------------------------------------------ controls
  const pressed = (on: boolean) => (on ? 'true' : 'false');

  function stepper(label: string, note: string, value: number, range: { min: number; max: number; step: number }, set: (n: number) => void, attr: string) {
    const out = h('output', { 'data-value': attr }, String(value));
    const minus = h('button', { type: 'button', 'aria-label': `Fewer: ${label}`, 'data-step': `${attr}-down` }, '−');
    const plus = h('button', { type: 'button', 'aria-label': `More: ${label}`, 'data-step': `${attr}-up` }, '+');
    const paint = () => { minus.disabled = value <= range.min; plus.disabled = value >= range.max; out.textContent = String(value); };
    minus.addEventListener('click', () => { value = Math.max(range.min, value - range.step); set(value); paint(); });
    plus.addEventListener('click', () => { value = Math.min(range.max, value + range.step); set(value); paint(); });
    paint();
    return h('div', { class: 'tb-step' }, h('div', { class: 'tb-step-label' }, label, note ? h('small', {}, note) : null), h('div', { class: 'tb-stepper' }, minus, out, plus));
  }

  function draw() {
    const games = turnGames();
    const info = games.find((g) => g.id === c.game) ?? games[0];
    const s = c.settings;
    const kindBtn = (k: MatchKind, title: string, sub: string) => h('button', {
      type: 'button', 'aria-pressed': pressed(c.kind === k), 'data-kind': k,
      onclick: () => { c = { ...c, kind: k }; save(); draw(); },
    }, h('b', {}, title), h('span', {}, sub));
    const gameBtn = (g: (typeof games)[number]) => h('button', {
      class: 'tb-game', type: 'button', 'aria-pressed': pressed(c.game === g.id), 'data-game': g.id,
      onclick: () => { c = { ...c, game: g.id }; save(); draw(); },
    }, icon(g.icon, 28), h('b', {}, g.name), h('span', {}, g.facts.filter((f) => f !== g.length.label).join(' · ')));
    const timer = info?.timer
      ? info.timer.key === 'blitzSeconds'
        ? stepper('Time per song', 'seconds', s.blitzSeconds, L.blitzSeconds, (n) => { s.blitzSeconds = n; save(); paintSummary(); }, 'blitzSeconds')
        : stepper('Time to answer', 'seconds per song', s.roundSeconds, L.roundSeconds, (n) => { s.roundSeconds = n; save(); paintSummary(); }, 'roundSeconds')
      : null;
    const names = info?.namesTarget
      ? h('div', {}, h('div', { class: 'tb-step-label' }, 'Players name the'),
        h('div', { class: 'tb-seg' }, ...(['title', 'artist'] as const).map((t) => h('button', {
          type: 'button', 'aria-pressed': pressed(s.nameTarget === t), 'data-name-target': t,
          onclick: () => { s.nameTarget = t; save(); draw(); },
        }, h('b', {}, t === 'title' ? 'Song title' : 'Artist')))))
      : null;
    const decades = h('div', { class: 'tb-chips', role: 'group', 'aria-label': 'Decades' }, ...ALL_DECADES.map((d) => h('button', {
      type: 'button', 'aria-pressed': pressed(s.decades.includes(d)), 'data-decade': String(d),
      onclick: () => {
        const on = s.decades.includes(d);
        s.decades = on ? s.decades.filter((x) => x !== d) : ALL_DECADES.filter((x) => x === d || s.decades.includes(x));
        save(); draw();
      },
    }, decadeLabel(d))));
    // Genres, as in the party game's setup: tap to turn one off or on; at least one stays on.
    const genres = h('div', { class: 'tb-chips', role: 'group', 'aria-label': 'Genres' }, ...GENRES.map((g) => h('button', {
      type: 'button', 'aria-pressed': pressed(s.genres.includes(g.key)), 'data-genre': g.key,
      onclick: () => {
        s.genres = s.genres.includes(g.key) ? s.genres.filter((x) => x !== g.key) : ALL_GENRES.filter((x) => x === g.key || s.genres.includes(x));
        save(); draw();
      },
    }, g.label)));
    // Hits / Everything / Deep cuts: one choice, so its own card with a three-way switch (not chips that read as more genres).
    const pops = h('div', { class: 'tb-seg tb-seg3', role: 'group', 'aria-label': 'How well-known' }, ...(['hits', 'everything', 'deep'] as Popularity[]).map((p) => h('button', {
      type: 'button', 'aria-pressed': pressed(s.popularity === p), 'data-popularity': p,
      onclick: () => { s.popularity = p; save(); draw(); },
    }, h('b', {}, POPULARITY_LABELS[p]))));
    const popNote = h('p', { class: 'tb-pop-note', 'data-popularity-note': '' }, POPULARITY_NOTES[s.popularity]);
    // Decades / Genres heading with "Check all" (when any is off) or "Uncheck all" (when all are on). Unchecking all
    // leaves the group empty until one is picked; Start waits for that (a note under the chips says so).
    const chipHead = (label: string, allOn: boolean, attr: string, set: (all: boolean) => void) => h('div', { class: 'tb-chip-head' },
      h('span', {}, label),
      h('button', { type: 'button', class: 'tb-all', 'data-all': attr, onclick: () => { set(!allOn); save(); draw(); } }, allOn ? 'Uncheck all' : 'Check all'));
    const pickOne = (what: string) => h('p', { class: 'tb-pick-one', 'data-pick-one': what }, `Pick at least one ${what}.`);
    const summary = h('div', { class: 'tb-summary', 'data-summary': '' });
    function paintSummary() {
      summary.textContent = `About ${turnMinutes(s.perSet, c.game === 'blitz' ? s.blitzSeconds : c.game === 'snippet' ? 25 : s.roundSeconds)} min to play · ${c.kind === 'duel' ? 'no time limit' : `open ${T.turnHours} h for friends to join`}`;
    }
    // A chip or button tap redraws the page; keep the scroll spot so the player is not thrown back to the top.
    const scrollTop = root.querySelector<HTMLElement>('.ph-body')?.scrollTop ?? 0;
    root.replaceChildren(phoneScreen('turn-start', {
      head: [topRow(brandMark(), again ? 'REMATCH' : 'PLAY BY MESSAGE')],
      body: [
        again
          ? card('Rematch', null, h('p', { class: 'tb-again', 'data-again': '' },
            `${again.names.length ? `With ${nameList(again.names)}. ` : ''}Change anything you like. The running total carries on.`))
          : card('Who’s playing', null, h('div', { class: 'tb-seg' },
            kindBtn('duel', 'Duel', 'You and one friend'),
            kindBtn('group', 'Group', `Up to ${CONFIG.maxPlayers}, in a group chat`))),
        card('Game', null, h('div', { class: 'tb-games' }, ...games.map(gameBtn))),
        card('Length', null,
          stepper('Songs', 'in the game', s.perSet, { ...T.songs, step: 1 }, (n) => { s.perSet = n; save(); paintSummary(); }, 'songs'),
          timer, summary),
        names ? card(null, null, names) : null,
        card('Songs', null,
          chipHead('Decades', s.decades.length === ALL_DECADES.length, 'decades', (all) => { s.decades = all ? [...ALL_DECADES] : []; }),
          decades, s.decades.length ? null : pickOne('decade'),
          chipHead('Genres', s.genres.length === ALL_GENRES.length, 'genres', (all) => { s.genres = all ? [...ALL_GENRES] : []; }),
          genres, s.genres.length ? null : pickOne('genre')),
        card('How well-known', null, pops, popNote),
        again ? null : card('Your name', null, name),
        msg,
      ],
      foot: [startBtn, bigButton('Back', { 'data-action': 'back' }, 'secondary', () => deps.go(again ? `#/m/${again.code}` : '#/'))],
      attrs: { 'data-turns': 'start' },
    }));
    const body = root.querySelector<HTMLElement>('.ph-body');
    if (body) body.scrollTop = scrollTop;
    paintSummary();
    paintStart();
  }

  if (!again) draw();
  else if (!again.token) deps.go(`#/m/${again.code}`); // not my game on this phone: show it as it is
  else {
    root.replaceChildren(phoneScreen('loading', { head: [topRow(brandMark(), 'REMATCH')], body: [] }));
    void api.view(again.code, again.token).then((r) => {
      if (stopped) return;
      if (!r.ok || !r.view.me || r.view.status !== 'over') { deps.go(`#/m/${again.code}`); return; }
      if (r.view.rematch) { deps.go(`#/m/${r.view.rematch}`); return; } // someone already made it
      const v = r.view;
      const game = turnGames().some((g) => g.id === v.game) ? v.game : c.game;
      // Old matches had sets: their whole length becomes the song count.
      c = { kind: v.kind, game, settings: normalizeMatchSettings({ ...v.settings, songs: v.total }) };
      again.names = v.players.filter((p) => !p.me).map((p) => p.name);
      draw();
    });
  }
  return { async stop() { stopped = true; } };
}
