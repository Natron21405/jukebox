import type { GameMode } from '../../logic';
import type { MatchView, PlayedSong, StartedSong } from '../../logic/match';
import type { AnswerRes } from './types';
import { h, type Child } from '../dom';
import { icon } from '../kit';
import { bigButton, phoneTimer, youChip, topRow } from '../phoneKit';
import { htmlPhoneClipPlayer, type PhoneClipPlayer } from '../phoneAudio';
import type { SegmentRequest } from '../clipSegment';

/**
 * Shared pieces of the turn-based phone screens: the sound, the header for one song, the "Tap to hear the song"
 * fallback, and the list of other players' answers on a song's result.
 */

// ------------------------------------------------------------------ sound

export interface TurnSound {
  /** Call inside a tap (Play): later clips may then start without one. */
  unlock(): Promise<void>;
  /** Play a clip from `atSeconds` until stop(). Resolves with the local time it started; rejects if the phone blocks it. */
  play(url: string, atSeconds: number): Promise<number>;
  /** Speed games: one timed segment (see clipSegment.ts). Resolves with the local time its zero sounded. */
  segment(req: SegmentRequest): Promise<number>;
  stop(): void;
}

export function htmlTurnSound(player: PhoneClipPlayer = htmlPhoneClipPlayer(), now: () => number = Date.now): TurnSound {
  return {
    unlock: () => player.unlock(),
    async play(url, at) { await player.play(url, at); return now(); },
    segment(req) { return player.playSegment ? player.playSegment(req) : player.play(req.url, req.offsetSeconds).then(() => now()); },
    stop: () => player.stop(),
  };
}

/** Tests: every clip "starts" at once. `log` records what was asked for. */
export function silentTurnSound(now: () => number = Date.now, log: string[] = []): TurnSound {
  return {
    async unlock() { log.push('unlock'); },
    async play(url, at) { log.push(`play ${url} @${at}`); return now(); },
    async segment(req) { log.push(`segment ${req.url} +${req.offsetSeconds}`); return Math.max(now(), req.startAt); },
    stop() { log.push('stop'); },
  };
}

/**
 * Start a clip; if the phone blocks sound, show a big "Tap to hear the song" button in `slot` and start it from that
 * tap. Resolves with the local time the sound started. If the clip still will not play from a tap (it is gone, or the
 * connection is), "Skip this song" appears under the retry button when `skip` is given.
 */
export function startOrTap(slot: HTMLElement, start: () => Promise<number>, skip?: () => void): Promise<number> {
  return start().catch(() => new Promise<number>((resolve) => {
    const btn = bigButton('Tap to hear the song', { 'data-action': 'tap-to-hear' }, 'primary', () => {
      btn.disabled = true;
      start().then((t) => { slot.replaceChildren(); resolve(t); }, () => {
        btn.disabled = false;
        btn.textContent = 'Won’t play · tap to retry';
        if (skip && !slot.querySelector('[data-action=skip-song]')) {
          const sk = bigButton('Skip this song', { 'data-action': 'skip-song' }, 'secondary', () => { sk.disabled = true; skip(); });
          slot.append(h('p', { class: 'tb-skip-note', 'data-skip-note': '' }, 'If it played for nobody yet, you get a new song instead. If someone else has played it, it counts as a miss.'), sk);
        }
      });
    });
    btn.prepend(icon('speaker', 22));
    slot.replaceChildren(btn);
  }));
}

// ------------------------------------------------------------------ one song

/** What every game's song screen gets from the match page. */
export interface TurnSongDeps {
  root: HTMLElement;
  /** The match before this song (players, scores, my data). */
  view: MatchView;
  song: StartedSong;
  sound: TurnSound;
  now: () => number;
  /** Send one answer. The speed games may call it several times; the last one comes back `final`. */
  answer(input: unknown, elapsedMs: number | null): Promise<AnswerRes>;
  /** The result has been seen: go on (the match page decides what comes next). */
  next(view: MatchView): void;
  /** The result screen's button: "Next song", "See the scores" (last song) or, in an old match with sets, "See set results". */
  nextLabel: string;
  /** The clip will not play: swap it for a spare or close it as a miss (the match page takes over). */
  skip?: () => void;
}

export interface TurnSongScreen { stop(): void }
export type TurnScreen = (d: TurnSongDeps) => TurnSongScreen;

export interface TurnGameScreens {
  game: GameMode;
  song: TurnScreen;
  /** One player's result for one song in a few words, for the set summary and Your games ("1994 · +3"). Optional. */
  short?(r: unknown, points: number): string;
  /** Extra block on the final screen (Timeline: everyone's cards side by side). Optional. */
  finalExtra?(v: MatchView): HTMLElement | null;
}

/** "Set 2 · Song 3/5": short, so the player's name and a 4-digit score still fit beside it. */
export function songLabel(v: MatchView, index: number): string {
  const per = v.settings.perSet;
  if (v.settings.sets <= 1) return `Song ${index + 1}/${v.total}`;
  return `Set ${Math.floor(index / per) + 1} · Song ${(index % per) + 1}/${per}`;
}

/** A score as everywhere else in the game: "1 pt", "980 pts", "1,964 pts". */
export const ptsText = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'pt' : 'pts'}`;
/** A bare score with thousands separators ("7,861"). */
export const scoreText = (n: number) => n.toLocaleString('en-US');

/** The top row on a song screen: my chip with my score, and the set/song label. */
export function songTop(v: MatchView, index: number, extraPoints = 0): HTMLElement {
  const me = v.players.find((p) => p.me);
  return topRow(youChip(me?.name ?? '', ptsText((me?.score ?? 0) + extraPoints)), songLabel(v, index));
}

/**
 * Everyone else's answer for the song I just finished: a row per player who has played it ("Sam · 1994 · off by 2 ·
 * +2"), and a quiet line for those who have not yet ("Leo hasn't played it yet": they will see mine when they do).
 * `describe` is the game's own words for one result.
 */
export function othersBlock(v: MatchView, played: PlayedSong, describe: (r: unknown, points: number) => { said: Child; word: string; kind: 'correct' | 'close' | 'miss' | 'none' }): HTMLElement | null {
  const others = v.players.filter((p) => !p.me && p.outAt === null);
  if (others.length === 0) return null;
  const rows = others.map((p) => {
    const res = played.results[p.id];
    if (!res) return h('div', { class: 'tb-other pending', 'data-other': p.name }, h('span', { class: 'tb-other-name' }, p.name), h('span', { class: 'tb-other-said' }, 'hasn’t played it yet'));
    const d = describe(res.r, res.points);
    return h('div', { class: 'tb-other', 'data-other': p.name },
      icon(d.kind === 'none' ? 'clock' : d.kind, 24, `r-${d.kind}`),
      h('span', { class: 'tb-other-name' }, p.name),
      h('span', { class: 'tb-other-said' }, d.said, d.word ? h('span', { class: `tb-other-word r-${d.kind}` }, ` · ${d.word}`) : null),
      h('span', { class: 'tb-other-pts' }, `+${res.points}`));
  });
  return h('section', { class: 'ph-card tb-others', 'aria-label': v.kind === 'duel' ? 'Their answer' : 'Everyone else' },
    h('div', { class: 'ph-card-head' }, h('span', { class: 'ph-card-label' }, v.kind === 'duel' ? 'Their answer' : 'Everyone else')),
    ...rows);
}

/**
 * The song timer for a turn: it stands still at the time left (and "Song is playing" stays hidden) until the sound
 * really starts, so a blocked clip ("Tap to hear the song") never shows a clock running down with nothing playing.
 */
export interface TurnTimer {
  box: HTMLElement;
  bar: HTMLElement;
  status: HTMLElement;
  /** The sound started at this local time: the clock runs from here. */
  start(localMs: number): void;
  started(): boolean;
  /** Local time the song's time runs out (null until the sound starts). */
  endAt(): number | null;
  /** Ms left: the full remaining time until the sound starts. */
  left(): number;
  stop(): void;
}

export function turnTimer(limitMs: number, remainingMs: number, now: () => number): TurnTimer {
  let end: number | null = null;
  const t = phoneTimer(() => (end === null ? { ends_at: null, paused_remaining_ms: Math.max(0, remainingMs) } : endsAt(end)), limitMs / 1000, now);
  t.status.hidden = true;
  return {
    box: t.box, bar: t.bar, status: t.status,
    start(at) { end = at + Math.max(0, remainingMs); t.status.hidden = false; },
    started: () => end !== null,
    endAt: () => end,
    left: () => (end === null ? Math.max(0, remainingMs) : Math.max(0, end - now())),
    stop: () => t.stop(),
  };
}

/** Local ms → the `ends_at` shape phoneTimer reads. */
export const endsAt = (localMs: number) => ({ ends_at: new Date(localMs).toISOString(), paused_remaining_ms: null });
