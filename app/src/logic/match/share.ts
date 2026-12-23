import { CONFIG } from '../config';
import { ALL_DECADES, decadeLabel } from '../decades';
import { modeInfo, MODE_LABELS } from '../modes';
import { ALL_GENRES, genreLabel, POPULARITY_LABELS } from '../songMix';
import type { MatchSettings, MatchView, PlayerView } from './types';

/**
 * Words for turn-based play that several screens share: whose turn it is, the line a player sends with the link, and
 * the Your games summary. Pure; never a song, artist or year.
 */

export const kindLabel = (kind: MatchView['kind']) => (kind === 'duel' ? 'Duel' : 'Group');

/**
 * Every choice the starter made, for the join screen, so a friend sees the song mix before taking the challenge:
 * [label, value] rows such as ["Decades", "1980s, 1990s"] or ["Genres", "All genres"]. Pure; never a song.
 */
export function matchSettingsRows(v: Pick<MatchView, 'game' | 'settings'>): [string, string][] {
  const s = v.settings;
  const info = modeInfo(v.game);
  const rows: [string, string][] = [
    ['Game', MODE_LABELS[v.game]],
    ['Length', lengthText(s)],
  ];
  if (info.timer) rows.push([info.timer.label, `${info.timer.key === 'blitzSeconds' ? s.blitzSeconds : s.roundSeconds} seconds`]);
  if (info.namesTarget) rows.push(['Players name the', s.nameTarget === 'artist' ? 'Artist' : 'Song title']);
  const decades = ALL_DECADES.filter((d) => s.decades.includes(d));
  rows.push(['Decades', decades.length === ALL_DECADES.length ? 'All decades' : decades.map(decadeLabel).join(', ')]);
  const genres = ALL_GENRES.filter((g) => s.genres.includes(g));
  rows.push(['Genres', genres.length === ALL_GENRES.length ? 'All genres' : genres.map(genreLabel).join(', ')]);
  rows.push(['Songs', POPULARITY_LABELS[s.popularity]]);
  return rows;
}

/** "10 songs" (an old match with sets: "3 sets of 5 songs"). */
export const lengthText = (s: Pick<MatchSettings, 'sets' | 'perSet'>) => (s.sets > 1 ? `${s.sets} sets of ${s.perSet} songs` : `${s.perSet} songs`);

/** A match made before 2026-12-23 with more than one set (the screens still talk about sets for those). */
export const hasSets = (v: Pick<MatchView, 'settings'>) => v.settings.sets > 1;

/** "Closest Year · Duel · 10 songs". */
export function matchFacts(v: Pick<MatchView, 'game' | 'kind' | 'settings'>): string {
  return `${MODE_LABELS[v.game]} · ${kindLabel(v.kind)} · ${lengthText(v.settings)}`;
}

const inPlay = (v: MatchView) => v.players.filter((p) => p.outAt === null);
const setsDone = (v: MatchView, p: PlayerView) => Math.floor(Math.min(p.done, v.total) / v.settings.perSet);

/** Players still in who have not finished the open set (the ones everyone waits on). */
export function waitingOn(v: MatchView): PlayerView[] {
  if (v.status !== 'open') return [];
  const need = Math.min(v.total, v.openSet * v.settings.perSet);
  return inPlay(v).filter((p) => p.done < need);
}

/** "Sam", "Sam and Leo", "Sam, Leo and Ana". */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Best first (score, then join order: the screens show the exact tie-break where it matters). */
export const standings = (v: MatchView) => [...v.players].sort((a, b) => (a.outAt === null ? 0 : 1) - (b.outAt === null ? 0 : 1) || b.score - a.score);

/** "Sam 31, Nathan 27". */
export const scoreLine = (v: MatchView) => standings(v).filter((p) => p.outAt === null).map((p) => `${p.name} ${p.score}`).join(', ');

/** Hours (or minutes) left on the open set: "23 h left", "40 min left". */
export function timeLeftText(v: MatchView): string | null {
  const d = v.sets[v.openSet - 1]?.deadline;
  if (v.status !== 'open' || !d) return null;
  const ms = Math.max(0, d - v.now);
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)} h left`;
  return `${Math.max(1, Math.ceil(ms / 60_000))} min left`;
}

export type MatchPhase = 'join' | 'play' | 'wait' | 'out' | 'over';

/** What this seat should be doing. */
export function phaseOf(v: MatchView): MatchPhase {
  if (!v.me) return 'join';
  if (v.status === 'over') return 'over';
  if (v.me.outAt !== null) return 'out';
  return v.me.canPlay ? 'play' : 'wait';
}

/**
 * The line that goes with the link when a player taps Send (the share sheet adds the link itself). Written for the
 * chat it lands in: in a Duel it talks to the other player, in a Group to everyone.
 */
export function sendText(v: MatchView): string {
  const me = v.me;
  const game = MODE_LABELS[v.game];
  const label = v.kind === 'duel' ? `our One Track Mind ${game} duel` : `our One Track Mind ${game} game`;
  if (!me) return `Join ${label}.`;
  if (v.status === 'over') {
    const s = v.series ? ` Running total: ${v.series.rows.map((r) => `${r.name} ${r.points ?? r.wins}${r.points === null ? ` win${r.wins === 1 ? '' : 's'}` : ''}`).join(', ')}.` : '';
    return `Final in ${label}: ${scoreLine(v)}.${s}${v.rematch ? ' Rematch?' : ''}`;
  }
  const meP = v.players.find((p) => p.me)!;
  const done = setsDone(v, meP);
  const others = v.players.filter((p) => !p.me && p.outAt === null);
  const waiting = waitingOn(v).filter((p) => !p.me).map((p) => p.name);
  const joinLine = v.canJoin ? ' Tap to join.' : '';
  if (!hasSets(v)) {
    const played = meP.done >= v.total;
    if (v.kind === 'duel') {
      if (others.length === 0) return played ? `I challenge you to a One Track Mind ${game} duel. I scored ${meP.score}. Your turn.` : `I challenge you to a One Track Mind ${game} duel.`;
      return `Your turn in ${label}.`;
    }
    if (!played) return `Play ${label} with us.${joinLine}`;
    return `${me.name} scored ${meP.score} in ${label}.${waiting.length ? ` Waiting on ${nameList(waiting)}.` : ''}${joinLine}`;
  }
  if (v.kind === 'duel') {
    if (others.length === 0) return `I challenge you to a One Track Mind ${game} duel. I've played set ${Math.max(1, done)} of ${v.settings.sets}. Your turn.`;
    if (done === 0) return `Your turn in ${label}.`;
    return `${scoreLine(v)} after set ${done}. Your turn in ${label}.`;
  }
  if (done === 0) return `Play ${label} with us.${joinLine}`;
  return `${me.name} played set ${done} of ${v.settings.sets} in ${label}.${waiting.length ? ` Waiting on ${nameList(waiting)}.` : ''}${joinLine}`;
}

/** One line for a match in Your games: "Your turn · 23 h left", "Waiting on Sam", "You won", "Over". */
export function listLine(v: MatchView): { text: string; tone: 'go' | 'wait' | 'done' } {
  const phase = phaseOf(v);
  if (phase === 'over') {
    const meId = v.me?.id;
    const won = !!meId && v.winners.includes(meId);
    if (v.end === 'nobody') return { text: 'Nobody joined in time', tone: 'done' };
    if (v.players.find((p) => p.me)?.gaveUp || (v.end === 'gave-up' && v.players.length < 2)) return { text: 'You gave up', tone: 'done' };
    if (won) return { text: v.winners.length > 1 ? 'Shared first place' : 'You won', tone: 'done' };
    const top = v.players.filter((p) => v.winners.includes(p.id)).map((p) => p.name);
    return { text: top.length ? `${nameList(top)} won` : 'Over', tone: 'done' };
  }
  if (phase === 'out' && v.players.find((p) => p.me)?.gaveUp) return { text: 'You gave up', tone: 'done' };
  if (phase === 'out') return { text: hasSets(v) ? `Out after set ${(v.me?.outAt ?? 1) - 1}` : 'Out of time', tone: 'done' };
  const left = timeLeftText(v);
  if (phase === 'play') {
    const mid = v.me && v.me.next % v.settings.perSet !== 0;
    return { text: `${mid ? 'Carry on' : 'Your turn'}${left ? ` · ${left}` : ''}`, tone: 'go' };
  }
  const w = waitingOn(v).filter((p) => !p.me).map((p) => p.name);
  if (v.canEnd) return { text: 'Everyone has played · end it or wait', tone: 'go' };
  if (v.closesAt && !w.length) return { text: `Scores so far${left ? ` · ${left}` : ''}`, tone: 'wait' };
  if (v.players.length < 2) return { text: 'Send it to a friend', tone: 'wait' };
  return { text: w.length ? `Waiting on ${nameList(w)}` : 'Waiting', tone: 'wait' };
}

/** The address of a match (same site and path as this page). */
export function matchUrl(pageUrl: string, code: string): string {
  const u = new URL(pageUrl);
  u.search = '';
  u.hash = `#/m/${code}`;
  return u.toString();
}

/**
 * A player's own rejoin link: the match address plus their seat, so they can carry on in another browser or on another
 * phone (a seat is otherwise only remembered by the browser that took it). Anyone with it plays as them.
 */
export function seatUrl(pageUrl: string, code: string, token: string): string {
  const u = new URL(pageUrl);
  u.search = '';
  u.hash = `#/m/${code}/seat/${encodeURIComponent(token)}`;
  return u.toString();
}

/** Minutes a game (or an old match's set) takes to play, roughly, for the start page ("About 7 min to play"). */
export function turnMinutes(perSet: number, secondsPerSong: number): number {
  return Math.max(1, Math.round((perSet * (secondsPerSong + 15)) / 60));
}

export const MAX_GROUP = CONFIG.maxPlayers;
