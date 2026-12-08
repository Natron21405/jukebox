import { audioOutput, normalizeSettings, ordinal, type GameMode } from '../logic';
import type { PlayerRow } from '../net';
import { h, type Child } from './dom';
import { bindSpace, countdownWave, hostStage, icon, moreLine, scrollTable, wave, yearDial } from './kit';

/**
 * Host screen layouts shared by Closest Year and Timeline (mockups D-HostListening, D-HostReveal,
 * E-HostRevealTimeline, F-HostSuddenDeath, E-HostGameOver, F-HostGameOverTimeline). Each takes plain data and
 * callbacks; the mode controllers (hostGame.ts, hostTimeline.ts) decide what goes in.
 */

export const MODE_NAME: Record<GameMode, string> = { closest_year: 'Closest Year', timeline: 'Timeline' };

/** The room's sound is set to Phones: the host screen stays silent. */
export const audioOnPhones = (s: { room: { settings: Record<string, unknown> } } | null): boolean => !!s && audioOutput(s.room.settings) === 'phones';

/** "ROUND 4 / 15 · Closest Year" or "SUDDEN DEATH · Timeline" (the tag carries data-round-label). */
export function stageTop(tag: string, rest: string, right: Child, pinkTag = false): HTMLElement {
  return h('header', { class: 'stage-top' },
    h('div', {}, h('span', { class: `tag${pinkTag ? ' pink' : ''}`, 'data-round-label': '' }, tag), rest ? ` · ${rest}` : ''),
    right ?? h('span', {}));
}
/** The room code, always in the top-right corner of a game screen, so people can join mid-game (at the next song). */
export const roomTag = (code: string) => h('span', { class: 'room-tag', 'data-room-code': code, 'aria-label': `Room code ${code.split('').join(' ')}` },
  h('span', { class: 'room-tag-label' }, 'Room code'), h('b', {}, code));

/** One player chip: pink check (locked in / here), or a dashed circle and dimmed (waiting / away). */
export function playerChip(p: PlayerRow, on: boolean, tall = true, extra?: Child): HTMLElement {
  return h('li', { class: `pchip${tall ? ' tall' : ''}${on ? '' : ' dim'}`, 'data-player': p.name, 'data-on': String(on) },
    icon(on ? 'joined' : 'waiting', 28),
    h('span', { class: 'pname', title: p.name }, p.name),
    extra);
}

export interface ListeningOpts {
  stageTag: string;
  stageRest: string;
  sudden: boolean;
  players: readonly PlayerRow[];
  /** Who must answer this round (everyone, or only the sudden-death contenders). */
  expectedIds: readonly string[];
  lockedIds: ReadonlySet<string>;
  countdownEl: HTMLElement;
  waveEl: HTMLElement;
  progressEl: HTMLElement;
  needTap: boolean;
  clipFailed: boolean;
  onPlay: () => void;
  onSkip: () => void;
  tools?: Child[];
  /** The room code, shown top right. */
  code: string;
  /** Sound comes out of the phones: the host plays nothing, and says so under the countdown. */
  onPhones?: boolean;
}

/** Listening: round label, quiet tools top right, big countdown over a 30-bar waveform, who has locked in. */
export function listeningView(o: ListeningOpts, ...extra: Child[]): HTMLElement {
  const expected = new Set(o.expectedIds);
  const shown = o.players.filter((p) => expected.has(p.id));
  const trouble = o.needTap || o.clipFailed;
  return hostStage({ class: 'listening', 'data-stage': 'listening' },
    stageTop(o.stageTag, o.stageRest, h('div', { class: 'tools' },
      ...(o.tools ?? []),
      h('button', { class: 'hbtn quiet', 'data-action': 'skip', onclick: o.onSkip }, icon('skip', 24), 'Skip'),
      roomTag(o.code)), o.sudden),
    h('div', { class: 'timer-block', role: 'timer' },
      o.countdownEl,
      trouble
        ? h('div', { class: 'clip-trouble' },
          o.needTap && h('button', { class: 'hbtn primary', 'data-action': 'play', onclick: o.onPlay }, icon('play', 26), 'Tap to play the song'),
          o.clipFailed && h('span', { class: 'msg', role: 'alert', 'data-clip': 'failed' }, 'The clip would not play.'),
          o.clipFailed && h('button', { class: 'hbtn primary', 'data-action': 'skip-failed', onclick: o.onSkip }, icon('skip', 26), 'Skip this song'))
        : o.waveEl,
      o.onPhones && !trouble && h('p', { class: 'on-phones', 'data-audio': 'phones' }, icon('phone', 26), 'Playing on everyone’s phones')),
    h('div', { class: 'roster' },
      o.progressEl,
      h('ul', { class: 'pgrid' }, ...shown.map((p) => playerChip(p, o.lockedIds.has(p.id))))),
    ...extra);
}

/** The quiet Pause button in the Listening screen's top-right tools (left of Skip). */
export function pauseButton(onPause: () => void, busy: boolean): HTMLElement {
  return h('button', { class: 'hbtn quiet', 'data-action': 'pause', disabled: busy ? true : null, onclick: onPause }, icon('pause', 24), 'Pause');
}

/**
 * F-HostPaused: the Listening screen dimmed under a centred card. End game needs a second tap (it closes the room for
 * everyone); Space resumes.
 */
const END_ARM_MS = 4000;
let endArmedAt = 0;

export function pausedOverlay(o: { secondsLeft: number | null; busy: boolean; onResume: () => void; onEnd: () => void }): HTMLElement {
  const resume = h('button', { class: 'hbtn primary big', 'data-action': 'resume', disabled: o.busy ? true : null, 'aria-keyshortcuts': 'Space', onclick: () => { endArmedAt = 0; o.onResume(); } },
    icon('play', 26), 'Resume');
  // The first tap arms it for 4 s. The arm time lives outside this element, because the host screen redraws the overlay
  // whenever anything changes (a player locks in or joins), and a redraw must not undo the first tap.
  const end = h('button', { class: 'hbtn raised big', 'data-action': 'end-game', disabled: o.busy ? true : null }, 'End game');
  const paint = () => {
    const armed = Date.now() - endArmedAt < END_ARM_MS;
    end.textContent = armed ? 'Tap again to end' : 'End game';
    end.classList.toggle('armed', armed);
    return armed;
  };
  let disarm: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => { clearTimeout(disarm); const left = END_ARM_MS - (Date.now() - endArmedAt); if (left > 0) disarm = setTimeout(paint, left + 20); };
  paint(); schedule();
  end.addEventListener('click', () => {
    if (!paint()) {
      endArmedAt = Date.now(); paint(); schedule();
      return;
    }
    clearTimeout(disarm);
    endArmedAt = 0;
    o.onEnd();
  });
  bindSpace(() => resume);
  const at = o.secondsLeft === null ? '' : ` at ${o.secondsLeft} sec`;
  return h('div', { class: 'paused-cover', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Game paused', 'data-paused': '' },
    h('div', { class: 'paused-card' },
      icon('pausedDisc', 72),
      h('div', { class: 'paused-title' }, 'Paused'),
      h('p', { class: 'paused-text' }, `Music and timer are stopped${at}. Answers already locked in are kept.`),
      h('div', { class: 'paused-actions' }, end, resume)));
}

/** The countdown number, the wave and the "N of M locked in" line, created once per draw and repainted every tick. */
export function listeningParts() {
  return {
    countdownEl: h('div', { class: 'countdown-num', 'data-countdown': '', 'aria-live': 'off' }),
    waveEl: countdownWave(),
    progressEl: h('p', { class: 'locked-head', 'data-progress': '' }),
  };
}

/** Between rounds (no mockup): the Listening layout with a hero wave and the main button instead of the countdown. */
export function betweenView(o: {
  stageTag: string; stageRest: string; code: string; players: readonly PlayerRow[];
  line: string; sub: string; buttonLabel: string; busy: boolean; onNext: () => void;
}, ...extra: Child[]): HTMLElement {
  const btn = h('button', { class: 'hbtn primary', 'data-action': 'next', disabled: o.busy ? true : null, 'aria-keyshortcuts': 'Space', onclick: o.onNext },
    icon('play', 26), o.buttonLabel);
  bindSpace(() => btn);
  const here = o.players.filter((p) => p.connected).length;
  return hostStage({ class: 'listening between', 'data-stage': 'between' },
    stageTop(o.stageTag, o.stageRest, roomTag(o.code)),
    h('section', { class: 'stage-center' },
      wave('hero'),
      h('p', { class: 'big-line' }, o.line),
      o.sub && h('p', { class: 'sub-line' }, o.sub),
      h('div', { class: 'right', style: 'display:flex;gap:16px;align-items:center' }, h('span', { class: 'kbd', 'aria-hidden': 'true' }, 'Space'), btn)),
    h('div', { class: 'roster' },
      h('p', { class: 'locked-head' }, `${here} of ${o.players.length} here`),
      h('ul', { class: 'pgrid' }, ...o.players.map((p) => playerChip(p, p.connected)))),
    ...extra);
}

/** "Counting up the scores…": a short wait, kept minimal. */
export function closedView(o: { stageTag: string; stageRest: string; code: string; line: string; onShow: () => void }, ...extra: Child[]) {
  bindSpace(null);
  return hostStage({ class: 'closed', 'data-stage': 'closed' },
    stageTop(o.stageTag, o.stageRest, roomTag(o.code)),
    h('section', { class: 'stage-center' },
      wave('hero', 'idle'),
      h('p', { class: 'big-line' }, o.line),
      h('button', { class: 'hbtn quiet', 'data-action': 'end-now', onclick: o.onShow }, 'Show the answer')),
    ...extra);
}

/** Top of both reveal screens: year at 140 over the dial, round label, title and artist. */
export function revealTop(song: { title: string; artists: string[]; featuredArtists: string[]; year: number }, label: string): HTMLElement {
  const artists = [...song.artists, ...song.featuredArtists.map((a) => `feat. ${a}`)].join(', ');
  return h('div', { class: 'reveal-top' },
    h('div', { class: 'reveal-year-col' },
      h('div', { class: 'reveal-year', 'data-answer-year': String(song.year), 'aria-label': `Released in ${song.year}` }, String(song.year)),
      yearDial(song.year)),
    h('div', { class: 'reveal-song' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'reveal-title', 'data-answer-song': '', title: song.title }, song.title),
      h('div', { class: 'reveal-artist', title: artists }, artists),
      appleCredit(song.title, song.artists)));
}

/**
 * Apple's preview terms ask for attribution and a link to the song in Apple's store beside every clip. Kept as small
 * as possible: one faint link pinned to the stage's bottom-left corner. Songs carry no Apple track id yet, so the
 * link is an Apple Music search for title + main artist.
 */
export function appleMusicUrl(title: string, artists: readonly string[]): string {
  return `https://music.apple.com/us/search?term=${encodeURIComponent([title, artists[0] ?? ''].join(' ').trim())}`;
}

export function appleCredit(title: string, artists: readonly string[]): HTMLElement {
  return h('a', {
    class: 'apple-credit', href: appleMusicUrl(title, artists), target: '_blank', rel: 'noopener noreferrer', 'data-action': 'apple-music',
  }, 'Preview courtesy of Apple Music');
}

/** Bottom row of the reveal: "N more below" on the left, Space hint + the main button on the right. */
export function revealFoot(more: HTMLElement, label: string, busy: boolean, onNext: () => void, auto?: Child): HTMLElement {
  const btn = h('button', { class: 'hbtn primary', 'data-action': 'next', disabled: busy ? true : null, 'aria-keyshortcuts': 'Space', onclick: onNext },
    label, icon('arrowRight', 26));
  bindSpace(() => btn);
  return h('div', { class: 'stage-foot' }, more,
    h('div', { class: 'right' }, auto, h('span', { class: 'kbd', 'aria-hidden': 'true' }, 'Space'), btn));
}

/** A table head row from [label, width-class or px, right-aligned]. */
export function tableHead(cols: Array<[string, number | 'flex', boolean?]>): HTMLElement {
  return h('div', { class: 'lb-head', role: 'row' }, ...cols.map(([label, w, right]) => h('span', {
    role: 'columnheader',
    style: `${w === 'flex' ? 'flex:1;min-width:0' : `width:${w}px;flex:none`}${right ? ';text-align:right' : ''}`,
  }, label)));
}

export function revealView(o: {
  stageClass: string; top: HTMLElement; head: HTMLElement; rows: HTMLElement[]; count: number; label: string; busy: boolean; onNext: () => void;
  code: string; attrs?: Record<string, string>;
  /** Auto-advance countdown (autoNext.ts), beside the main button. */
  auto?: Child;
}, ...extra: Child[]): HTMLElement {
  const more = moreLine();
  return hostStage({ class: `reveal ${o.stageClass}`, 'data-stage': 'reveal', ...(o.attrs ?? {}) },
    h('div', { class: 'corner-code' }, roomTag(o.code)),
    o.top,
    scrollTable({ label: 'Round results and leaderboard', head: o.head, rows: o.rows, more, attrs: { 'data-leaderboard': String(o.count) } }),
    revealFoot(more, o.label, o.busy, o.onNext, o.auto),
    ...extra);
}

/** Sudden death: the tied players as big cards with "vs", the rule in one line, and the button. */
export function suddenDeathView(o: {
  mode: GameMode; code: string; contenders: Array<{ name: string; stat: string }>; rule: string; busy: boolean; onNext: () => void;
  auto?: Child;
}, ...extra: Child[]): HTMLElement {
  const btn = h('button', { class: 'hbtn primary', 'data-action': 'next', disabled: o.busy ? true : null, 'aria-keyshortcuts': 'Space', onclick: o.onNext },
    icon('play', 26), 'Play the tiebreaker');
  bindSpace(() => btn);
  const many = o.contenders.length > 2;
  const cards: Child[] = [];
  o.contenders.forEach((c, i) => {
    if (i > 0 && !many) cards.push(h('span', { class: 'vs' }, 'vs'));
    cards.push(h('div', { class: 'sd-card', 'data-contender': c.name }, h('span', { class: 'n' }, c.name), h('span', { class: 's' }, c.stat)));
  });
  return hostStage({ class: 'sudden', 'data-stage': 'between', 'data-sudden': '' },
    stageTop('SUDDEN DEATH', MODE_NAME[o.mode], roomTag(o.code), true),
    h('section', { class: 'stage-center', style: 'gap:40px' },
      h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:12px' },
        wave('hero'),
        h('p', { class: 'home-title', style: 'line-height:104px' }, 'Tie for 1st')),
      h('div', { class: `sd-cards${many ? ' many' : ''}` }, ...cards),
      h('p', { class: 'sd-rule' }, ...o.rule.split('\n').flatMap((line, i) => (i ? [h('br'), line] : [line])))),
    h('div', { class: 'stage-foot', style: 'margin-top:0' }, h('span', {}), h('div', { class: 'right' }, o.auto, btn)),
    ...extra);
}

/** "Maya and Priya", "Maya, Priya and Theo". */
export function nameList(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** `a` is shown only when the table has three columns (Timeline: placements). */
export interface OverRow { id: string; name: string; rank: number; total: string; a: string; b: string }

/** Game over: winner on the left with 2nd and 3rd, the full leaderboard on the right, Change settings + Play again. */
export function overView(o: {
  mode: GameMode; code: string; topRest: string;
  winner: { name: string; score: string; stats: string; decidedBy: string } | null;
  podium: Array<{ place: number; name: string; score: string }>;
  cols: [string, string, string] | [string, string]; rows: OverRow[]; winnerId: string | null;
  busy: boolean; onLobby: () => void; onAgain: () => void;
}, ...extra: Child[]): HTMLElement {
  const more = moreLine();
  const three = o.cols.length === 3;
  const [subB, totalCol] = o.cols.slice(-2) as [string, string];
  const cols: Array<[string, number | 'flex', boolean?]> = [['#', 40], ['Player', 'flex']];
  if (three) cols.push([o.cols[0], 110, true]);
  cols.push([subB, 100, true], [totalCol, 90, true]);
  const head = tableHead(cols);
  const rows = o.rows.map((r) => h('div', {
    class: `lb-row tall${r.id === o.winnerId ? ' first' : ''}`, role: 'row', 'data-player': r.name, 'data-rank': String(r.rank),
  },
    h('span', { class: `c-rank${r.rank === 1 ? ' top' : ''}` }, String(r.rank)),
    h('span', { class: 'c-name', style: 'flex:1;min-width:0' }, r.name),
    three && h('span', { class: 'c-sub', style: 'width:110px' }, r.a),
    h('span', { class: 'c-sub', style: 'width:100px' }, r.b),
    h('span', { class: 'c-num', style: 'width:90px', 'data-score': r.total }, r.total)));
  const again = h('button', { class: 'hbtn primary', 'data-action': 'play-again', disabled: o.busy ? true : null, 'aria-keyshortcuts': 'Space', onclick: o.onAgain },
    icon('replay', 26), 'Play again');
  bindSpace(() => again);
  const w = o.winner;
  return hostStage({ class: 'over', 'data-stage': 'over' },
    stageTop('GAME OVER', o.topRest, roomTag(o.code)),
    h('div', { class: 'over-body' },
      h('div', { class: 'over-left' },
        h('div', { class: 'winner-block' },
          wave('hero'),
          w ? h('div', { class: 'winner-label' }, 'Winner') : h('div', { class: 'winner-label' }, 'That is the game'),
          w && h('div', { class: `winner-name${w.name.length > 7 ? ' long' : ''}`, 'data-winner': w.name, title: w.name }, w.name),
          w && h('div', { class: 'winner-score' }, w.score),
          w && h('div', { class: 'winner-stats' }, w.stats),
          w && w.decidedBy && h('div', { class: 'winner-stats', 'data-decided-by': w.decidedBy }, w.decidedBy)),
        o.podium.length > 0 && h('div', { class: 'podium' }, ...o.podium.map((p) => h('div', { class: 'podium-card' },
          h('span', { class: 'place' }, ordinal(p.place)), h('span', { class: 'n', title: p.name }, p.name), h('span', { class: 's' }, p.score))))),
      h('div', { class: 'over-right' },
        scrollTable({ label: 'Final leaderboard', head, rows, more, attrs: { 'data-leaderboard': String(rows.length) } }))),
    h('div', { class: 'stage-foot' }, more,
      h('div', { class: 'right' },
        h('button', { class: 'hbtn', 'data-action': 'back-to-lobby', onclick: o.onLobby }, 'Change settings'),
        again)),
    ...extra);
}

/** Error and "no songs left" messages float over the bottom of any host screen. */
export function stageNotice(text: string): HTMLElement {
  return h('p', { class: 'stage-alert', role: 'alert' }, text);
}

/** Why the game ended the way it did, when it was not simply the most points or the first to the target. */
export const DECIDED_BY: Record<string, string> = { artistHits: 'Won the tiebreak on artists named', suddenDeath: 'Won in sudden death' };

/** The round's full length in seconds (for the draining waveform). */
export function roundSeconds(s: { round: { started_at: string; ends_at: string | null } | null; room: { settings: Record<string, unknown> } } | null): number {
  const r = s?.round;
  if (r?.ends_at && r.started_at) {
    const sec = Math.round((Date.parse(r.ends_at) - Date.parse(r.started_at)) / 1000);
    if (Number.isFinite(sec) && sec > 0) return sec;
  }
  return normalizeSettings(s?.room.settings).roundSeconds;
}

/** Redraw without losing the host's place in a scrolled table (an override redraws the reveal). */
export function keepScroll(root: HTMLElement, redraw: () => void) {
  const before = root.querySelector<HTMLElement>('.lb');
  const stage = root.querySelector('.stage')?.getAttribute('data-stage');
  const top = before?.scrollTop ?? 0;
  redraw();
  const after = root.querySelector<HTMLElement>('.lb');
  if (after && top > 0 && root.querySelector('.stage')?.getAttribute('data-stage') === stage) after.scrollTop = top;
}

/**
 * The host's artist override on a reveal row, as before the redesign: Count it and Reject on every typed guess
 * (the pressed one is the host's call), and Auto, once overridden, hands the verdict back to the matcher.
 */
export function overrideButtons(playerId: string, current: boolean | null, set: (playerId: string, v: boolean | null) => unknown): HTMLElement {
  const btn = (label: string, v: boolean | null, on: boolean) => h('button', {
    class: `judge-btn${on ? ' on' : ''}${v === null ? ' undo' : ''}`, 'data-override': v === null ? 'auto' : String(v), 'aria-pressed': String(on),
    onclick: () => void set(playerId, v),
  }, label);
  return h('span', { class: 'judge' },
    btn('Count it', true, current === true), btn('Reject', false, current === false), current !== null && btn('Auto', null, false));
}
