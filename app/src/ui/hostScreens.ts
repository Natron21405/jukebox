import { MODE_LABELS, audioOutput, normalizeSettings, ordinal, type GameMode, type PlayedSongInfo } from '../logic';
import type { PlayerRow } from '../net';
import { h, type Child } from './dom';
import { bindSpace, countdownWave, hostStage, icon, moreLine, scrollTable, wave, yearDial } from './kit';

/**
 * Host screen layouts shared by Closest Year and Timeline (mockups D-HostListening, D-HostReveal,
 * E-HostRevealTimeline, F-HostSuddenDeath, E-HostGameOver, F-HostGameOverTimeline). Each takes plain data and
 * callbacks; the mode controllers (hostGame.ts, hostTimeline.ts) decide what goes in.
 */

export const MODE_NAME: Record<GameMode, string> = MODE_LABELS;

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

export function pausedOverlay(o: { secondsLeft: number | null; busy: boolean; onResume: () => void; onEnd: () => void; text?: string }): HTMLElement {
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
      h('p', { class: 'paused-text' }, o.text ?? `Music and timer are stopped${at}. Answers already locked in are kept.`),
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

/** A table head row from [label, width-class or px, right-aligned]. */
export function tableHead(cols: Array<[string, number | 'flex', boolean?]>): HTMLElement {
  return h('div', { class: 'lb-head', role: 'row' }, ...cols.map(([label, w, right]) => h('span', {
    role: 'columnheader',
    style: `${w === 'flex' ? 'flex:1;min-width:0' : `width:${w}px;flex:none`}${right ? ';text-align:right' : ''}`,
  }, label)));
}

/**
 * How the reveal lays out its players: A = a big card each (1-2 players, a head-to-head), B = a leaderboard of tall rows (3 or more).
 * B rows are the same size at any player count: 5 fit, and from 6 players the list scrolls.
 */
export type RevealTier = 'a' | 'b';
export const revealTier = (n: number): RevealTier => (n <= 2 ? 'a' : 'b');
/** Leaderboard row height and gap on the reveal (canvas px), and how many rows show before it scrolls. */
const ROW_H = 72;
const ROW_GAP = 10;
const ROWS_SHOWN = 5;

/** Top of both reveal screens: the song card. Year over the dial, then the round label, title and artist (never cut short). */
export function revealTop(song: { title: string; artists: string[]; featuredArtists: string[]; year: number }, label: string, tier: RevealTier = 'b'): HTMLElement {
  const main = song.artists.join(', ');
  const artists = [main, ...song.featuredArtists.map((a) => `feat. ${a}`)].join(', ');
  return h('div', { class: `reveal-top rv-song tier-${tier}` },
    h('div', { class: 'reveal-year-col' },
      h('div', { class: 'reveal-year', 'data-answer-year': String(song.year), 'aria-label': `Released in ${song.year}` }, String(song.year)),
      yearDial(song.year, tier === 'a' ? 520 : 440)),
    h('div', { class: 'reveal-song' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'reveal-title', 'data-answer-song': '' }, song.title),
      h('div', { class: 'reveal-artist', 'aria-label': artists }, main,
        song.featuredArtists.length > 0 && h('span', { class: 'feat' }, ' feat. '),
        song.featuredArtists.join(', ')),
      appleCredit(song.title, song.artists)));
}

/** Title sizes per tier: [title max, title floor, artist max, artist floor, song card height cap]. */
const FIT: Record<RevealTier, [number, number, number, number, number]> = {
  a: [84, 40, 44, 26, 330], b: [64, 34, 36, 24, 260],
};

/**
 * Fits the song title without ever cutting it: it wraps to at most 3 balanced lines, and steps the font down (to a
 * floor) until the card fits its height cap. A title too long even at the floor keeps the floor and takes more lines.
 * Measured in canvas px (the stage is a fixed 1440 x 810 canvas, so a window resize does not change the result).
 */
export function fitRevealTitle(stage: HTMLElement) {
  const card = stage.querySelector<HTMLElement>('.rv-song');
  const title = card?.querySelector<HTMLElement>('.reveal-title');
  const artist = card?.querySelector<HTMLElement>('.reveal-artist');
  if (!card || !title || !artist || card.offsetHeight === 0) return; // not laid out (tests)
  const tier = (/tier-([ab])/.exec(card.className)?.[1] ?? 'b') as RevealTier;
  const [tMax, tMin, aMax, aMin, cap0] = FIT[tier];
  // The board needs its minimum height (cards at their natural height, or every row at its smallest), so the song
  // card gets only what is left, up to its cap.
  const board = stage.querySelector<HTMLElement>('.rv-board');
  const foot = stage.querySelector<HTMLElement>('.rv-foot');
  const cs = getComputedStyle(stage);
  const inner = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  let boardMin = 0;
  if (board && tier === 'a') boardMin = Math.max(0, ...[...board.querySelectorAll<HTMLElement>('.pcard')].map((c) => c.scrollHeight));
  else if (board) {
    // Room for the head and up to five rows; more than that scrolls.
    const rows = Math.min(ROWS_SHOWN, board.querySelectorAll('.lb-row').length);
    boardMin = 36 + rows * ROW_H + (rows - 1) * ROW_GAP;
  }
  const cap = Math.min(cap0, inner - (foot ? foot.offsetHeight + 12 : 76) - 16 - boardMin);
  const lines = (el: HTMLElement, size: number) => Math.round(el.offsetHeight / (size * 1.1));
  for (let s = tMax; s >= tMin; s -= 2) {
    const a = Math.max(aMin, Math.min(aMax, Math.round(s * 0.6)));
    title.style.fontSize = `${s}px`; artist.style.fontSize = `${a}px`;
    if (lines(title, s) <= 3 && lines(artist, a) <= 2 && card.offsetHeight <= cap) return;
  }
  // Still too tall at the floor: the title keeps its floor size and takes more lines, and tier A cards get tighter.
  if (board && tier === 'a' && board.scrollHeight > board.clientHeight + 1) board.classList.add('tight');
}

/** One player on the reveal, ready to draw as a card (tier A) or a table row (B, C). */
export interface RevealEntry {
  attrs: Record<string, string>;
  rank: number;
  name: string;
  /** Year guess / placement: the guess and its result mark. */
  guess: Child[];
  artist: HTMLElement;
  /** This round's points (Closest Year only). */
  round?: HTMLElement;
  /** Total score, or the cards bar in Timeline. */
  total: HTMLElement;
}

function revealCard(e: RevealEntry, labels: { guess: string; artist: string }) {
  return h('div', { class: `lb-row pcard${e.rank === 1 ? ' top' : ''}`, role: 'row', ...e.attrs },
    h('div', { class: 'pc-head' }, h('span', { class: 'pc-rank' }, ordinal(e.rank)), h('span', { class: 'pc-name', title: e.name }, e.name)),
    h('div', { class: 'pc-sec' }, h('div', { class: 'pc-label' }, labels.guess), h('div', { class: 'pc-val' }, ...e.guess)),
    h('div', { class: 'pc-sec' }, h('div', { class: 'pc-label' }, labels.artist), e.artist),
    h('div', { class: 'pc-foot' }, e.round ?? h('span', {}), e.total));
}

function revealRow(e: RevealEntry) {
  return h('div', { class: `lb-row${e.rank === 1 ? ' top' : ''}`, role: 'row', ...e.attrs },
    h('span', { class: `c-rank${e.rank === 1 ? ' top' : ''}` }, String(e.rank)),
    h('span', { class: 'c-name', title: e.name }, e.name),
    h('span', { class: 'c-guesscell' }, ...e.guess),
    e.artist, e.round, e.total);
}

export function revealView(o: {
  stageClass: string; top: HTMLElement; entries: RevealEntry[]; tier: RevealTier;
  /** Column labels: [#, Player, guess, artist, (round), total]. */
  cols: string[];
  label: string; busy: boolean; onNext: () => void;
  code: string; attrs?: Record<string, string>;
  /** Auto-advance countdown (autoNext.ts), beside the main button. */
  auto?: Child;
}, ...extra: Child[]): HTMLElement {
  const head = h('div', { class: 'lb-head', role: 'row' }, ...o.cols.map((c) => h('span', { role: 'columnheader' }, c)));
  const attrs = { role: 'table', 'aria-label': 'Round results and leaderboard', 'data-leaderboard': String(o.entries.length) };
  let board: HTMLElement;
  if (o.tier === 'a') {
    board = h('div', { class: 'rv-board lb cards', ...attrs }, ...o.entries.map((e) => revealCard(e, { guess: o.cols[2], artist: o.cols[3] })));
  } else {
    // A leaderboard of tall rows under a fixed head; past five rows it scrolls, with a small "more below" hint.
    const list = h('div', { class: 'lb rows', ...attrs, style: `--row-h:${ROW_H}px;--row-gap:${ROW_GAP}px` }, ...o.entries.map(revealRow));
    const more = h('div', { class: 'rv-more', 'aria-hidden': 'true', hidden: true });
    const fade = h('div', { class: 'lb-fade', 'aria-hidden': 'true', hidden: true });
    const update = () => {
      const view = list.scrollTop + list.clientHeight;
      const below = list.clientHeight > 0 ? [...list.children].filter((r) => (r as HTMLElement).offsetTop + (r as HTMLElement).offsetHeight / 2 > view).length : 0;
      more.hidden = below === 0; fade.hidden = below === 0;
      more.replaceChildren(...(below > 0 ? [icon('chevronDown', 22), `${below} more · scroll`] : []));
    };
    if (o.entries.length > ROWS_SHOWN) list.classList.add('scrolls');
    list.addEventListener('scroll', update, { passive: true });
    if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(update);
    board = h('div', { class: 'rv-board' }, head, h('div', { class: 'rv-scroll' }, list, fade, more));
  }
  const btn = h('button', { class: 'hbtn primary', 'data-action': 'next', disabled: o.busy ? true : null, 'aria-keyshortcuts': 'Space', onclick: o.onNext },
    o.label, icon('arrowRight', 26));
  bindSpace(() => btn);
  const stage = hostStage({ class: `reveal ${o.stageClass} tier-${o.tier}`, 'data-stage': 'reveal', ...(o.attrs ?? {}) },
    o.top,
    board,
    h('div', { class: 'stage-foot rv-foot' },
      h('div', { class: 'corner-code' }, roomTag(o.code)),
      h('div', { class: 'right' }, o.auto, h('span', { class: 'kbd', 'aria-hidden': 'true' }, 'Space'), btn)),
    ...extra);
  if (typeof requestAnimationFrame !== 'undefined') {
    const fit = () => { const s = stage.querySelector<HTMLElement>('.stage'); if (s?.isConnected) fitRevealTitle(s); };
    requestAnimationFrame(fit);
    void document.fonts?.ready.then(fit);
  }
  return stage;
}

/**
 * The artist guess on a reveal row, with the host's override: only the action that would change the verdict shows
 * (Count it on a miss, a quieter Reject on a hit, Undo your call once the host has overruled).
 */
export function artistGuess(o: {
  playerId: string; typed: string; hit: boolean; override: boolean | null; tl?: boolean;
  attrs: Record<string, string>; set: (playerId: string, v: boolean | null) => unknown;
}): HTMLElement {
  const next: boolean | null = o.override !== null ? null : !o.hit;
  const mine = o.override !== null;
  return h('span', { class: `c-artist${o.tl ? ' tl' : ''}`, ...o.attrs },
    h('span', { class: `mark${mine ? ' mine' : ''}` }, icon(o.hit ? 'correct' : 'miss', 24, o.hit ? 'r-correct' : 'r-miss')),
    h('span', { class: 'typed', title: o.typed }, `“${o.typed}”`),
    h('button', {
      class: `judge-one${next === null ? ' mine' : next ? '' : ' quiet'}`, type: 'button', 'data-override': next === null ? 'auto' : String(next),
      title: next === null ? 'You overruled the spelling check. Undo hands it back.' : null,
      onclick: () => void o.set(o.playerId, next),
    }, next === null ? 'Undo your call' : next ? 'Count it' : 'Reject'));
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
  /** The songs of this game in play order (null while they load); with gameKey, a "Songs played" button swaps them in for the leaderboard. */
  songs?: PlayedSongInfo[] | null; gameKey?: string;
}, ...extra: Child[]): HTMLElement {
  const more = moreLine();
  const three = o.cols.length === 3;
  const [subB, totalCol] = o.cols.slice(-2) as [string, string];
  const cols: Array<[string, number | 'flex', boolean?]> = [['#', 40], ['Player', 'flex']];
  if (three) cols.push([o.cols[0], 110, true]);
  cols.push([subB, 100, true], [totalCol, 90, true]);
  const head = tableHead(cols);
  const rows = o.rows.map((r) => h('div', {
    class: `lb-row tall${r.id === o.winnerId || (o.winnerId !== null && r.rank === 1) ? ' first' : ''}`, role: 'row', 'data-player': r.name, 'data-rank': String(r.rank),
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
  const shared = !!w && w.decidedBy === DECIDED_BY.tie;
  // Co-winners are all named as the winner, so the 2nd/3rd cards leave out anyone placed 1st.
  const podium = o.podium.filter((p) => p.place !== 1);
  // "Songs played" swaps the right side between the final leaderboard and the list of songs, and back.
  const board = () => scrollTable({ label: 'Final leaderboard', head, rows, more, attrs: { 'data-leaderboard': String(rows.length) } });
  const key = o.gameKey ?? '';
  const open = () => !!key && songsOpenFor === key;
  const right = h('div', { class: 'over-right' });
  const songsBtn = key ? h('button', { class: 'hbtn', 'data-action': 'songs-played' }) as HTMLButtonElement : null;
  const paint = () => {
    right.replaceChildren(open() ? songsPlayedTable(o.songs ?? null, more) : board());
    if (songsBtn) {
      songsBtn.replaceChildren(open() ? icon('arrowLeft', 26) : icon('note', 26), open() ? 'Leaderboard' : 'Songs played');
      songsBtn.setAttribute('aria-pressed', String(open()));
    }
  };
  if (songsBtn) songsBtn.onclick = () => { songsOpenFor = open() ? '' : key; paint(); };
  paint();
  return hostStage({ class: 'over', 'data-stage': 'over' },
    stageTop('GAME OVER', o.topRest, roomTag(o.code)),
    h('div', { class: 'over-body' },
      h('div', { class: 'over-left' },
        h('div', { class: 'winner-block' },
          wave('hero'),
          w ? h('div', { class: 'winner-label' }, 'Winner') : h('div', { class: 'winner-label' }, 'That is the game'),
          // A shared 1st ("Maya and Jonah") wraps onto lines in smaller type instead of being cut off.
          w && h('div', { class: `winner-name${shared ? ' shared' : w.name.length > 7 ? ' long' : ''}`, 'data-winner': w.name, title: w.name }, w.name),
          w && h('div', { class: 'winner-score' }, w.score),
          w && h('div', { class: 'winner-stats' }, w.stats),
          w && w.decidedBy && h('div', { class: 'winner-stats', 'data-decided-by': w.decidedBy }, w.decidedBy)),
        podium.length > 0 && h('div', { class: 'podium' }, ...podium.map((p) => h('div', { class: 'podium-card' },
          h('span', { class: 'place' }, ordinal(p.place)), h('span', { class: 'n', title: p.name }, p.name), h('span', { class: 's' }, p.score))))),
      right),
    h('div', { class: 'stage-foot' }, more,
      h('div', { class: 'right' },
        songsBtn,
        h('button', { class: 'hbtn', 'data-action': 'back-to-lobby', onclick: o.onLobby }, 'Change settings'),
        again)),
    ...extra);
}

/** Which finished game has its song list open on the game-over screen (survives redraws, e.g. when the stats arrive). */
let songsOpenFor = '';

/** The game-over panel listing every song of the game: number, title, artist, year; tiebreak songs are marked. */
export function songsPlayedTable(songs: PlayedSongInfo[] | null, more: HTMLElement): HTMLElement {
  const head = tableHead([['#', 40], ['Song', 'flex'], ['Year', 90, true]]);
  if (!songs) return h('div', { class: 'lb-block', 'data-songs-played': 'loading' }, head, h('p', { class: 'sp-wait' }, 'Loading the songs…'));
  if (!songs.length) return h('div', { class: 'lb-block', 'data-songs-played': '0' }, head, h('p', { class: 'sp-wait' }, 'No songs were played.'));
  const rows = songs.map((s) => h('div', { class: `lb-row sp-row${s.sudden ? ' sudden' : ''}`, role: 'row', 'data-song-n': String(s.n) },
    h('span', { class: 'c-rank' }, String(s.n)),
    h('span', { class: 'sp-text' },
      h('span', { class: 'sp-title' }, s.title),
      h('span', { class: 'sp-artist' }, s.artists.join(', '), s.sudden ? h('span', { class: 'sp-tag' }, 'Sudden death') : null)),
    h('span', { class: 'c-num sp-year', style: 'width:90px' }, Number.isFinite(s.year) ? String(s.year) : '')));
  return scrollTable({ label: 'Songs in this game', head, rows, more, attrs: { 'data-songs-played': String(rows.length) } });
}

/** Error and "no songs left" messages float over the bottom of any host screen. */
export function stageNotice(text: string): HTMLElement {
  return h('p', { class: 'stage-alert', role: 'alert' }, text);
}

/** Why the game ended the way it did, when it was not simply the most points or the first to the target. */
export const DECIDED_BY: Record<string, string> = {
  artistHits: 'Won the tiebreak on artists named', suddenDeath: 'Won in sudden death', time: 'Won the tiebreak on total answer time',
  tie: 'Still level after sudden death: a tie for 1st',
};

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
