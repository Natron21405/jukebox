import { CONFIG, NAME_TARGET_LABELS, formatSeconds, nameTarget, ordinal, speedPaused, type GuessBoxStatus, type NameTarget, type Outcome, type SpeedSuddenRow } from '../logic';
import { suddenDeathContenders } from '../game';
import type { PublicRoomState, RoundRow } from '../net';
import { h, type Child } from './dom';
import { icon, wave } from './kit';
import { footNote, heroMessage, phoneScreen, resultRow, songCard, stateRow, youSaid } from './phoneKit';
import { hostReady } from './phoneShared';

/**
 * Sudden death in the speed games (Blitz, Snippet) on a phone: the explainer (play or watch), the note under the last
 * result, "Got it" during the song and the sudden-death result. Shared so both games read the same.
 */
export interface SuddenPhoneCtx {
  pub: PublicRoomState;
  playerId: string;
  /** The game's top row (chip + song label); `done` = after the song. */
  top: (done?: boolean) => Child;
  /** The foot under a result once the game is over ("See final standings"). */
  finalFoot: (r: RoundRow) => Child;
}

export const suddenContenders = (pub: PublicRoomState | null) => suddenDeathContenders(pub?.room.settings ?? {});
const amIn = (c: SuddenPhoneCtx) => suddenContenders(c.pub).includes(c.playerId);
const what = (c: SuddenPhoneCtx) => NAME_TARGET_LABELS[nameTarget(c.pub.room.settings)].toLowerCase();
const nameList = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
export const contenderNames = (c: Pick<SuddenPhoneCtx, 'pub' | 'playerId'>, exceptMe: boolean) =>
  c.pub.players.filter((p) => suddenContenders(c.pub).includes(p.id) && (!exceptMe || p.id !== c.playerId)).map((p) => p.name);

/** The line under the answer box for a tied player. */
export function suddenPlayHint(c: Pick<SuddenPhoneCtx, 'pub' | 'playerId'>): string {
  const others = contenderNames(c, true);
  return `${others.length ? `Tied with ${nameList(others)}. ` : ''}${CONFIG.blitz.maxTries} tries, close spelling is fine.`;
}

/** Before (and between) sudden-death songs, and during one for those not in it: the explainer. */
export function suddenIntroScreen(c: SuddenPhoneCtx, round: RoundRow | null): HTMLElement {
  const names = contenderNames(c, false);
  if (amIn(c)) {
    const others = contenderNames(c, true);
    return phoneScreen('waiting', {
      attrs: { 'data-sudden-intro': 'play' },
      head: [c.top()],
      body: [heroMessage(wave('phone'), 'Sudden death!',
        `You’re tied for 1st${others.length ? ` with ${nameList(others)}` : ''}. The song just plays: first to name the ${what(c)} wins. ${CONFIG.blitz.maxTries} tries.`)],
      foot: footNote('Get ready: it starts when the host presses play'),
    });
  }
  return phoneScreen('watching', {
    attrs: { 'data-sudden-intro': 'watch' },
    head: [c.top(), speedPaused(round) ? stateRow('Paused', 'The host paused the game') : null],
    body: [heroMessage(wave('phone'), names.length === 2 ? `${names[0]} vs ${names[1]}` : 'Sudden death',
      `${names.length > 2 ? `${nameList(names)} are` : 'They’re'} tied for 1st. The song just plays and the first to name it wins. Sit back and watch the host’s screen.`)],
    foot: footNote('Final standings come after the tiebreaker'),
  });
}

/** Under a result when sudden death comes next: what happens, for the tied players and for everyone else. */
export function suddenNext(c: SuddenPhoneCtx): HTMLElement {
  const others = contenderNames(c, true);
  const names = contenderNames(c, false);
  return h('div', { class: 'ph-note-card', 'data-sudden-note': amIn(c) ? 'play' : 'watch' },
    h('b', {}, 'Sudden death next! '),
    amIn(c)
      ? `You’re tied for 1st${others.length ? ` with ${nameList(others)}` : ''}. The song just plays: first to name the ${what(c)} wins.`
      : `${nameList(names)} are tied for 1st. The song just plays and the first to name it wins. You watch this one.`);
}

/** A tied player got it during the sudden-death song. */
export function suddenGotScreen(c: SuddenPhoneCtx, st: Extract<GuessBoxStatus, { kind: 'right' }>, waitLine: string, gotCount: Child): HTMLElement {
  return phoneScreen('got', {
    attrs: { 'data-got': 'sudden', 'data-sudden': '' },
    head: [c.top(), stateRow('Got it!', waitLine)],
    body: [heroMessage(icon('correct', 88, 'r-correct'), 'Got it!', st.elapsedMs !== null ? `You named it in ${formatSeconds(st.elapsedMs)}.` : ''), gotCount],
    foot: footNote('Who was first shows on the host’s screen when the song ends'),
  });
}

/** The sudden-death result, for everyone (the others watched it). Points show as "—": they never count. */
export function suddenResultScreen(c: SuddenPhoneCtx, r: RoundRow, rv: { song: Parameters<typeof songCard>[0]; target: NameTarget; rows: SpeedSuddenRow[]; outcome: Outcome }): HTMLElement {
  const row = rv.rows.find((x) => x.playerId === c.playerId);
  const lbl = NAME_TARGET_LABELS[rv.target];
  const lines: HTMLElement[] = [];
  if (row) {
    if (row.guesses.length === 0) lines.push(resultRow({ kind: 'none', label: lbl, word: 'No answer', points: '—', attrs: { 'data-mark': 'none' } }));
    const counted = row.guesses.find((g) => (g.override ?? g.checker) && g.elapsedMs === row.rightMs);
    for (const g of row.guesses) {
      const ok = g.override ?? g.checker;
      lines.push(resultRow({
        kind: ok ? 'correct' : 'miss', label: youSaid(lbl, g.text), word: ok ? 'Got it' : 'Not it',
        detail: g === counted ? `${formatSeconds(g.elapsedMs)}${row.order ? ` · ${ordinal(row.order)}` : ''}` : undefined,
        points: '—', attrs: { 'data-mark': ok ? 'right' : 'wrong' },
      }));
    }
  }
  const o = rv.outcome;
  const winner = o.status === 'winner' ? c.pub.players.find((p) => p.id === o.winnerId) : null;
  const tie = o.status === 'winner' && o.decidedBy === 'tie' && (o.coWinners?.length ?? 0) > 1;
  const line = tie ? (o.coWinners!.includes(c.playerId) ? 'Still level after sudden death: you tie for 1st!' : 'Still level after sudden death: a tie for 1st.')
    : o.status === 'suddenDeath' ? 'Still tied: one more song.' : winner ? (winner.id === c.playerId ? 'You won the tiebreaker!' : `${winner.name} won the tiebreaker.`) : '';
  const done = c.pub.room.status === 'over';
  return phoneScreen('result', {
    cls: 'bz-result',
    attrs: { 'data-sudden': '' },
    head: [c.top(true), stateRow('Sudden death', line)],
    body: [songCard(rv.song), ...(lines.length ? [h('section', { class: 'ph-card ph-result', 'aria-label': 'Your result' }, ...lines)] : []),
      o.status === 'suddenDeath' ? suddenNext(c) : h('p', { class: 'ph-hint center', 'data-sudden-line': '' }, line)],
    foot: done ? c.finalFoot(r) : hostReady(),
  });
}
