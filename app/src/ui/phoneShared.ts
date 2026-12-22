import { CONFIG, bestRound, finalStandings, gameSongList, gameStats, normalizeSettings, tiebreakRows, ordinal, statsFor, type BoardMode } from '../logic';
import { suddenDeathContenders, winnerKey, winnerOf } from '../game';
import type { MyState, PlayerRow, PublicRoomState, RoundRow, StoredSeat } from '../net';
import { h, type Child } from './dom';
import { icon, wave } from './kit';
import {
  bigButton, footNote, heroMessage, lockProgress, phoneScreen, phoneTimer, stateRow, topRow, youChip,
  type PhoneTimer,
} from './phoneKit';

/**
 * Phone screens that look the same in both modes (Closest Year and Timeline): the round header, waiting between
 * rounds, counting up, time's up with no answer, locked in, sudden-death watching, and game over.
 */

export type Mode = 'closest_year' | 'timeline';
const boardMode = (m: Mode): BoardMode => (m === 'timeline' ? 'timeline' : 'closestYear');

export interface Ctx {
  mode: Mode;
  seat: StoredSeat;
  my: MyState;
  pub: PublicRoomState | null;
  now: () => number;
  /** The round as the screen's controller holds it now (patched in place on pause / resume, replaced on refresh). */
  liveRound?: () => RoundRow | null | undefined;
}

const plural = (n: number, w: string) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
export const roundsPlayed = (settings: Record<string, unknown>) => (typeof settings.roundsPlayed === 'number' ? settings.roundsPlayed : 0);
const players = (c: Ctx): PlayerRow[] => c.pub?.players ?? [c.my.player];

/** The chip's stat: "27 pts" (Closest Year) or "7/12 cards" (Timeline). */
export function chipStat(c: Ctx): { text: string; attrs: Record<string, string> } {
  if (c.mode === 'timeline') {
    const n = c.my.player.timeline.length;
    return { text: `${n}/${normalizeSettings(c.my.room.settings).targetCards} cards`, attrs: { 'data-cards': String(n) } };
  }
  return { text: plural(c.my.player.score, 'pt'), attrs: { 'data-score': String(c.my.player.score) } };
}
export const chip = (c: Ctx) => { const s = chipStat(c); return youChip(c.seat.name, s.text, s.attrs); };

/** "ROUND 9 / 15" (Closest Year) or "ROUND 8" (Timeline). `done` = the round just played (result screens). */
export function roundLabel(c: Ctx, played: number, done: boolean): string {
  const n = Math.max(1, played + (done ? 0 : 1));
  if (c.mode === 'timeline') return `ROUND ${n}`;
  const total = normalizeSettings(c.my.room.settings).rounds;
  return `ROUND ${Math.min(n, total)} / ${total}`;
}
const isSudden = (c: Ctx) => c.my.round?.kind === 'sudden_death';
/** The top row during a round: chip + round label (or SUDDEN DEATH in pink). */
export function roundTop(c: Ctx, done = false, played = roundsPlayed(c.my.room.settings)): HTMLElement {
  return isSudden(c) ? topRow(chip(c), 'SUDDEN DEATH', true) : topRow(chip(c), roundLabel(c, played, done));
}

/** The round timer for the current round (box + bar). The caller stops it when the screen goes. */
export function roundTimer(c: Ctx): PhoneTimer {
  const r = c.my.round;
  // Read the round on every paint, so a pause or resume (see syncTiming) shows without redrawing the screen.
  const live = () => { const x = c.liveRound?.(); return x && r && x.id === r.id ? x : r; };
  return phoneTimer(live, normalizeSettings(c.my.room.settings).roundSeconds, c.now);
}

/**
 * A pause or resume changes only the round's ends_at / paused_remaining_ms, which the phone hears through the public
 * round row. Copy them onto the round the screen holds. Returns true when something changed (re-arm the cut-off then).
 */
export function syncTiming(mine: RoundRow | null | undefined, pub: RoundRow | null | undefined): boolean {
  if (!mine || !pub || mine.id !== pub.id) return false;
  const held = pub.paused_remaining_ms ?? null;
  if (mine.ends_at === pub.ends_at && (mine.paused_remaining_ms ?? null) === held) return false;
  mine.ends_at = pub.ends_at;
  mine.paused_remaining_ms = held;
  return true;
}

/**
 * The bottom of the locked screen (feature A): Change answer, and "You can change it until time runs out."
 * `onChange` takes the lock back; it says 'failed' when that did not go through, so the button comes back.
 */
export function changeAnswerFoot(onChange: () => Promise<'ok' | 'closed' | 'failed'>): Child[] {
  const btn = bigButton('Change answer', { 'data-action': 'change-answer' }, 'secondary');
  const hint = h('div', { class: 'ph-hint center', 'data-change-hint': '' }, 'You can change it until time runs out.');
  btn.addEventListener('click', () => {
    if (btn.dataset.busy) return;
    btn.dataset.busy = '1'; btn.disabled = true; btn.textContent = 'Opening your answer…';
    void onChange().catch(() => 'failed' as const).then((r) => {
      if (r !== 'failed') return;
      delete btn.dataset.busy; btn.disabled = false; btn.textContent = 'Change answer';
      hint.textContent = 'That did not go through. Check your connection and try again.';
    });
  });
  return [btn, hint];
}

/** Header of an in-round screen: top row, state line with "Song is playing" and the timer box, timer bar. */
export function liveHead(c: Ctx, word: string, timer: PhoneTimer): Child[] {
  return [roundTop(c), stateRow(word, timer.status, timer.box), timer.bar];
}

/** Header of a screen after the song: top row and a state line without a timer. */
export function quietHead(c: Ctx, word: string, sub: string, done = true, played?: number): Child[] {
  return [roundTop(c, done, played), stateRow(word, sub)];
}

export const hostReady = () => footNote('Next song starts when the host is ready');

// ------------------------------------------------------------------ between rounds
/** No mockup: the E-PhoneLobby look. "Get ready", the next song is coming. */
export function waitingScreen(c: Ctx, below?: Child): HTMLElement {
  const lateJoiner = c.mode === 'timeline' && c.my.player.timeline.length === 0 && c.my.room.status === 'playing';
  return phoneScreen('waiting', {
    head: [roundTop(c)],
    body: [heroMessage(wave('phone'), lateJoiner ? 'You’re in for the next song' : 'Get ready',
      'The next song is coming up. Keep an eye on the host’s screen.'), below],
    // Opens the How to play walkthrough (phone.ts listens for this action), for late joiners who missed the lobby.
    foot: h('button', { class: 'pbtn quiet', type: 'button', 'data-action': 'how-to-play' }, 'How to play'),
  });
}

/** The round is closed and the host is scoring it. */
export function countingScreen(c: Ctx): HTMLElement {
  return phoneScreen('counting', {
    head: quietHead(c, 'Time’s up', 'The answer is coming up on the host’s screen', false),
    body: [heroMessage(wave('phone', 'idle'), c.mode === 'timeline' ? 'Counting up the cards…' : 'Counting up the scores…', '')],
  });
}

/** F-PhoneTimesUp: shown at the reveal only when nothing at all was entered. */
export function timesUpScreen(c: Ctx, played: number): HTMLElement {
  const what = c.mode === 'timeline' && !isSudden(c) ? 'picked a spot or typed an artist' : isSudden(c) ? 'picked a year' : 'picked a year or typed an artist';
  return phoneScreen('result', {
    attrs: { 'data-times-up': '' },
    head: quietHead(c, 'Time’s up', 'The answer is on the host’s screen', true, played),
    body: [heroMessage(icon('clock', 88, 'ic-muted'), 'No answer this round',
      [`Time ran out before you ${what}, so this round ${c.mode === 'timeline' && !isSudden(c) ? 'wins no card' : 'scores 0'}.`, h('br'),
        'Whatever you enter counts, even if you forget to tap Lock in.'])],
    foot: hostReady(),
  });
}

// ------------------------------------------------------------------ locked in
export interface LockedRow { label: string; value: string; big?: boolean; attrs?: Record<string, string> }

/** E-PhoneLockedYear / E-PhoneLockedTimeline: hero, "Your answer is in", the answer, and how many have locked in. */
export function lockedScreen(c: Ctx, timer: PhoneTimer, rows: LockedRow[], foot: Child | Child[]): HTMLElement {
  return phoneScreen('locked', {
    head: liveHead(c, 'Locked in', timer),
    body: [
      h('div', { class: 'ph-locked-hero' }, wave('phone'), h('div', { class: 'ph-locked-word' }, icon('lock', 24), 'Your answer is in')),
      h('section', { class: 'ph-card ph-answer', 'aria-label': 'Your answer' },
        ...rows.map((r) => h('div', { class: 'ph-answer-row' },
          h('span', { class: 'ph-answer-label' }, r.label),
          h('span', { class: `ph-answer-value${r.big ? ' big' : ''}${r.value ? '' : ' none'}`, ...(r.attrs ?? {}) }, r.value || 'None')))),
      lockProgress(),
    ],
    foot,
  });
}

// ------------------------------------------------------------------ sudden death
const nameList = (names: string[]) => names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
export function contenderNames(c: Ctx, exceptMe: boolean): string[] {
  const ids = suddenDeathContenders(c.my.room.settings);
  return players(c).filter((p) => ids.includes(p.id) && (!exceptMe || p.id !== c.my.player.id)).map((p) => p.name);
}

/** In a sudden-death round, is this phone only watching (not one of the tied players)? */
export const watchingSudden = (c: Ctx, round: { kind?: string } | null | undefined) =>
  round?.kind === 'sudden_death' && !suddenDeathContenders(c.my.room.settings).includes(c.my.player.id);

/** F-PhoneSuddenDeathWatch: everyone who is not in the tiebreaker. */
export function watchScreen(c: Ctx): HTMLElement {
  const names = contenderNames(c, false);
  return phoneScreen('watching', {
    head: [topRow(chip(c), 'SUDDEN DEATH', true)],
    body: [heroMessage(wave('phone'), names.length === 2 ? `${names[0]} vs ${names[1]}` : names.length ? nameList(names) : 'Sudden death',
      'They’re tied for 1st. One more song decides it, so you can sit this one out and watch the host’s screen.')],
    foot: footNote('Final standings come after the tiebreaker'),
  });
}

/**
 * Game over, but the host has not put the final results up yet: the winner stays a surprise until the host's screen
 * shows it (phones switch the moment it does). Shown to everyone who has no last answer to look at.
 */
export function finaleScreen(c: Ctx): HTMLElement {
  return phoneScreen('finale', {
    head: [topRow(chip(c), 'GAME OVER')],
    body: [heroMessage(wave('phone'), 'That’s the last song', 'The winner is coming up on the host’s screen. Your final place shows here right after.')],
    foot: footNote('Watch the host’s screen'),
  });
}

/** Under the last answer while the final results are still to come on the host's screen. */
export const finaleNote = () => footNote('The winner is coming up on the host’s screen');

/** The note on a contender's answer screen: who they are tied with, and the rule. */
export function suddenNote(c: Ctx): HTMLElement {
  const others = contenderNames(c, true);
  return h('div', { class: 'ph-note-card', 'data-sudden-note': '' },
    ...(others.length ? ['You’re tied with ', h('b', {}, nameList(others)), '. '] : []),
    'Closest year wins, and there’s no artist this time.');
}

// ------------------------------------------------------------------ game over
/**
 * E-PhoneGameOver: your place, points and the gap to the winner, two stat tiles, your best round (Closest Year only),
 * and the top 5. Stats and best round come from the stored reveals, read once (`rounds`); they fill in when loaded.
 */
export function gameOverScreen(c: Ctx, onLeave: (() => void) | undefined, loadRounds: (() => Promise<RoundRow[]>) | null): HTMLElement {
  const tl = c.mode === 'timeline';
  const list = players(c);
  const total = (p: PlayerRow) => (tl ? p.timeline.length : p.score);
  const win = winnerOf(c.my.room.settings);
  const rows = finalStandings(boardMode(c.mode), list.map((p) => ({ id: p.id, name: p.name, total: total(p), hits: p.artist_hits })), winnerKey(win), tiebreakRows(c.my.round));
  const me = rows.find((r) => r.id === c.my.player.id);
  const top = rows[0];
  const winner = list.find((p) => p.id === (win?.winnerId ?? top?.id));
  const unit = (n: number) => (tl ? plural(n, 'card') : plural(n, 'point'));
  const myTotal = total(c.my.player);
  const won = !!winner && winner.id === c.my.player.id;
  const gap = winner ? total(winner) - myTotal : 0;
  const co = win?.decidedBy === 'tie' ? list.filter((p) => win.coWinners.includes(p.id)) : [];
  const line = co.length > 1 ? (co.some((p) => p.id === c.my.player.id) ? `${unit(myTotal)} · You tied for 1st!` : `${unit(myTotal)} · ${co.map((p) => p.name).join(' and ')} tied for 1st`)
    : won ? `${unit(myTotal)} · You won!`
    : !winner ? unit(myTotal)
    : gap > 0 ? `${unit(myTotal)} · ${gap} behind ${winner.name}`
    : `${unit(myTotal)} · ${winner.name} won the tiebreak`;

  const tiles = h('section', { class: 'ph-tiles', 'aria-label': 'Your game' });
  const best = h('div', { class: 'ph-best-slot' });
  const songs = songsCard();
  const fill = (rounds: RoundRow[]) => {
    songs.fill(rounds);
    const reveals = rounds.filter((r) => r.status === 'revealed').map((r) => r.reveal);
    const stats = gameStats(reveals);
    const mine = statsFor(stats, c.my.player.id);
    const tile = (n: string, label: string) => h('div', { class: 'ph-tile' }, h('span', { class: 'n' }, n), h('span', { class: 'l' }, label));
    tiles.replaceChildren(
      tl ? tile(`${mine.placed}/${stats.rounds}`, 'correct placements') : tile(String(mine.exact), mine.exact === 1 ? 'exact year' : 'exact years'),
      tile(`${mine.artists}/${stats.rounds}`, 'artists'));
    if (tl) return;
    const b = bestRound(reveals, c.my.player.id);
    if (!b) return;
    best.replaceChildren(h('section', { class: 'ph-card ph-best', 'aria-label': 'Your best round', 'data-best-round': String(b.round) },
      h('div', { class: 'ph-best-head' }, h('span', { class: 'ph-card-label muted' }, 'Best round'), h('span', { class: 'ph-best-why' }, `Round ${b.round}${b.reason ? ` · ${b.reason}` : ''}`)),
      h('div', { class: 'ph-best-body' },
        h('span', { class: 'ph-best-pts' }, `+${b.points.toLocaleString('en-US')}`),
        h('div', { class: 'ph-best-song' },
          h('span', { class: 'ph-best-title' }, b.song.title),
          h('span', { class: 'ph-best-meta' }, `${b.song.artists.join(', ')} · ${b.song.year}`)))));
  };
  if (loadRounds) void loadRounds().then(fill, () => undefined);

  const board = h('section', { class: 'ph-card ph-top5', 'aria-label': 'Top of the leaderboard' },
    ...rows.slice(0, 5).map((r) => {
      const you = r.id === c.my.player.id;
      return h('div', { class: `ph-top5-row${you ? ' you' : ''}`, 'data-player': r.name },
        h('span', { class: `rk${r.rank === 1 ? ' first' : ''}` }, String(r.rank)),
        h('span', { class: 'nm' }, you ? `${r.name} (you)` : r.name),
        h('span', { class: 'pt' }, r.total.toLocaleString('en-US')));
    }));

  return phoneScreen('over', {
    attrs: winner ? { 'data-winner': winner.name } : {},
    head: [topRow(chip(c), 'GAME OVER')],
    body: [
      h('div', { class: 'ph-place' },
        h('span', { class: 'ph-place-label' }, 'You finished'),
        h('span', { class: 'ph-place-n', 'data-own-rank': String(me?.rank ?? '') }, me ? ordinal(me.rank) : '–'),
        h('span', { class: 'ph-place-line', 'data-final': '' }, line)),
      tiles, best, board, songs.el,
    ],
    foot: [
      footNote('Waiting for the host to start a new game'),
      onLeave ? bigButton('Leave game', { 'data-action': 'leave' }, 'secondary', onLeave) : null,
    ],
  });
}

/** Closest Year: a guess this many years off still scores (the "Close" band). */
export const closeWithin = () => Math.max(...CONFIG.closestYear.pointsTable.filter((r) => r.points > 0).map((r) => r.maxDistance));

/**
 * "Songs in this game" on the phone's game-over screen: a closed card that opens to every song of the game in play
 * order (year, title, artist), so players can look one up afterwards. Fill it once the rounds have loaded.
 */
export function songsCard(): { el: HTMLElement; fill(rounds: RoundRow[]): void } {
  const el = h('details', { class: 'ph-card ph-songs', 'data-songs-card': '' },
    h('summary', { class: 'ph-card-label' }, 'Songs in this game'),
    h('p', { class: 'ph-songs-wait' }, 'Loading the songs…'));
  el.hidden = true; // shown once there is at least one song
  // Opening it brings the list into view (it sits at the bottom of a screen that scrolls).
  el.addEventListener('toggle', () => { if ((el as HTMLDetailsElement).open) el.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); });
  return {
    el,
    fill(rounds) {
      const songs = gameSongList(rounds.filter((r) => r.status === 'revealed').map((r) => r.reveal));
      el.hidden = songs.length === 0;
      el.querySelector('.ph-songs-wait')?.remove();
      el.querySelectorAll('.ph-gsong').forEach((n) => n.remove());
      el.append(...songs.map((s) => h('div', { class: 'ph-gsong', 'data-song-n': String(s.n) },
        h('span', { class: 'ph-gsong-year' }, Number.isFinite(s.year) ? String(s.year) : ''),
        h('span', { class: 'ph-gsong-text' }, h('b', {}, s.title), ` · ${s.artists.join(', ')}`,
          s.sudden ? h('span', { class: 'ph-gsong-tag' }, 'Sudden death') : null))));
    },
  };
}
