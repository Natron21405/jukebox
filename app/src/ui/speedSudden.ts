import {
  CONFIG, blitzClock, blitzLive, formatSeconds, ordinal, speedSuddenSeconds, suddenDeathBoard, type SpeedSuddenRow,
} from '../logic';
import { suddenDeathContenders } from '../game';
import type { HostState } from '../net';
import { h, type Child } from './dom';
import { paintCountdownWave } from './kit';
import { nameList, revealTier, revealTop, revealView, suddenDeathView, MODE_NAME, type RevealEntry } from './hostScreens';

/**
 * Sudden death in the speed games (Blitz, Snippet) on the host screen: the explainer before the song, the big clock
 * while it plays and the sudden-death reveal. Shared so both games look and read the same.
 */
type SpeedMode = 'blitz' | 'snippet';

/** The explainer: "Tie for 1st", the tied players, "The song just plays. First to name the song wins." */
export function suddenExplainer(o: {
  s: HostState; mode: SpeedMode; code: string; what: string; busy: boolean; onNext: () => void; auto: Child;
}, ...extra: Child[]): HTMLElement {
  const contenders = suddenDeathContenders(o.s.room.settings);
  const tied = o.s.players.filter((p) => contenders.includes(p.id));
  const more = tied.length > 2 ? '\nThe others keep going: the order you get it in decides the next places.' : '';
  return suddenDeathView({
    auto: o.auto, mode: o.mode, code: o.code, busy: o.busy, onNext: o.onNext,
    contenders: tied.map((p) => ({ name: p.name, stat: `${p.score.toLocaleString('en-US')} pts` })),
    rule: `Sudden death! The song just plays. First to name the ${o.what} wins.\nOnly ${nameList(tied.map((p) => p.name))} answer, ${CONFIG.blitz.maxTries} tries each.${more}\nStill level after ${CONFIG.suddenDeathMaxSongs} songs: it’s a tie.`,
  }, ...extra);
}

/** The big line while the sudden-death song plays: countdown, then seconds left, then "Time's up". */
export function paintSuddenClock(els: { big: HTMLElement; sub: HTMLElement; wave: HTMLElement | null }, live: unknown, now: number): void {
  const l = blitzLive(live);
  const c = blitzClock(l, now);
  const seconds = l ? (l.endsAt - l.startAt) / 1000 : speedSuddenSeconds();
  if (c.phase === 'ready') {
    els.big.textContent = String(Math.max(1, Math.ceil(c.msToStart / 1000)));
    els.big.dataset.phase = 'ready';
    els.sub.textContent = 'Get ready';
    paintCountdownWave(els.wave, seconds, seconds);
  } else if (c.phase === 'playing') {
    els.big.textContent = String(Math.ceil(c.msLeft / 1000));
    els.big.dataset.phase = 'playing';
    els.sub.textContent = 'seconds left · first to name it wins';
    paintCountdownWave(els.wave, c.msLeft / 1000, seconds);
  } else {
    els.big.textContent = 'Time’s up';
    els.big.dataset.phase = 'over';
    els.sub.textContent = '';
    paintCountdownWave(els.wave, 0, seconds);
  }
}

/** The paused card's line during sudden death. */
export function suddenPausedText(live: unknown, now: number): string {
  const c = blitzClock(blitzLive(live), now);
  return `Music and timer are stopped${c.phase === 'playing' ? ` at ${Math.ceil(c.msLeft / 1000)} sec` : ''}. Answers already in are kept.`;
}

/** The sudden-death reveal: only the tied players, placed by when they got it; points shown as "—" (never added). */
export function suddenRevealScreen(o: {
  s: HostState; mode: SpeedMode; code: string; busy: boolean; auto: (label: string) => Child; stageClass: string;
  rv: { song: Parameters<typeof revealTop>[0]; rows: SpeedSuddenRow[]; outcome: { status: string } };
  answerCell: (row: SpeedSuddenRow | undefined) => HTMLElement; onNext: () => void;
}, ...extra: Child[]): HTMLElement {
  const { s, rv } = o;
  const rowsById = new Map(rv.rows.map((r) => [r.playerId, r]));
  const people = s.players.filter((p) => rowsById.has(p.id));
  const board = suddenDeathBoard(o.mode, people.map((p) => ({ id: p.id, name: p.name, total: p.score })), rv.rows.map((r) => ({ playerId: r.playerId, distance: r.distance })));
  const tier = revealTier(board.length);
  const entries: RevealEntry[] = board.map((b) => {
    const r = rowsById.get(b.id);
    return {
      attrs: { 'data-player': b.name, 'data-rank': String(b.rank), 'data-total': String(b.total), 'data-round': '0' },
      rank: b.rank, name: b.name,
      guess: [r?.rightMs != null
        ? h('span', { class: 'c-guess bz-when', 'data-time': String(r.rightMs), 'data-order': String(r.order ?? '') },
          h('span', { class: 'bz-order' }, ordinal(r.order ?? 0)), ` ${formatSeconds(r.rightMs)}`)
        : h('span', { class: 'c-guess bz-when none' }, '—')],
      artist: o.answerCell(r),
      round: h('span', { class: 'c-num c-round zero' }, '—'),
      total: h('span', { class: 'c-num c-total' }, tier === 'a' && h('span', { class: 'pc-label' }, 'Total '), b.total.toLocaleString('en-US')),
    };
  });
  const label = rv.outcome.status === 'winner' ? 'Final results' : 'Sudden death';
  return revealView({
    code: o.code, auto: o.auto(label),
    stageClass: o.stageClass, top: revealTop(rv.song, `Sudden death · ${MODE_NAME[o.mode]}`, tier),
    entries, tier, label, busy: o.busy, cols: ['#', 'Player', 'Time', 'Answer', 'Song', 'Total'], attrs: { 'data-sudden': '' },
    onNext: o.onNext,
  }, ...extra);
}
