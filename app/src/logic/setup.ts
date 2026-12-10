import { ALL_DECADES, chosenDecades, decadesSummary } from './decades';
import {
  audioOutput, lateJoinAllowed, nameTarget, NAME_TARGET_LABELS, normalizeSettings,
  type AudioOutput, type GameMode, type LobbySettings, type NameTarget,
} from './lobby';
import { DEFAULT_MODE, isGameMode, modeInfo } from './modes';
import { ALL_GENRES, chosenGenres, chosenPopularity, genresSummary, POPULARITY_LABELS, type Genre, type Popularity } from './songMix';

/**
 * The host's game setup (Choose a game, Setup, More options) as pure data: defaults, the room settings it writes and
 * reads back, the More options summary, the lobby's facts line, and the setup this browser remembers. No DOM.
 */

/** Everything the setup pages decide before the room exists (and can change again from the lobby). */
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
  /** Blitz and Snippet: players name the song title or the artist. */
  nameTarget: NameTarget;
}

/** The standard game: every decade and genre, sound on the host screen, each setting at its default. */
export function defaultSetup(mode: GameMode = DEFAULT_MODE): GameSetup {
  return setupFromSettings(mode, {});
}

/** Read a setup from loose room settings (fills in defaults and clamps, like normalizeSettings). */
export function setupFromSettings(mode: GameMode, raw: Record<string, unknown> | null | undefined): GameSetup {
  return {
    mode, ...normalizeSettings(raw), decades: chosenDecades(raw), genres: chosenGenres(raw), popularity: chosenPopularity(raw),
    audio: audioOutput(raw), lateJoin: lateJoinAllowed(raw), nameTarget: nameTarget(raw),
  };
}

/** A room's mode and settings as a setup (to edit them from the lobby). */
export function setupOf(room: { mode: string; settings: Record<string, unknown> }): GameSetup {
  return setupFromSettings(isGameMode(room.mode) ? room.mode : DEFAULT_MODE, room.settings);
}

/** What goes into the room's settings (the mode is a column of its own). Every key is written, so the room reads back the same. */
export function settingsOf(d: GameSetup): Record<string, unknown> {
  return {
    roundSeconds: d.roundSeconds, rounds: d.rounds, targetCards: d.targetCards, blitzSongs: d.blitzSongs, snippetSongs: d.snippetSongs,
    blitzSeconds: d.blitzSeconds, nameTarget: d.nameTarget, decades: d.decades, genres: d.genres, popularity: d.popularity, audio: d.audio,
    autoAdvance: d.autoAdvance, lateJoin: d.lateJoin,
  };
}

// ------------------------------------------------------------------ More options summary
export interface SummaryPart { key: string; text: string; changed: boolean }

const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * The More options card's one-line summary: the song mix, the game's timer, and Auto-advance and Late joiners only when
 * they differ from the standard game (so the line stays on one line). A part is "changed" when it differs from the
 * game's default, and then shows in bold. `mix` says whether the songs carry genre and popularity data.
 */
export function moreSummary(d: GameSetup, mix: { genres: boolean; popularity: boolean }): SummaryPart[] {
  const std = defaultSetup(d.mode);
  const timer = modeInfo(d.mode).timer;
  const allDecades = d.decades.length >= ALL_DECADES.length;
  const allGenres = d.genres.length >= ALL_GENRES.length;
  const dec = decadesSummary(d.decades);
  const parts: SummaryPart[] = [];
  if (mix.popularity) parts.push({ key: 'popularity', text: d.popularity === 'everything' ? 'All songs' : POPULARITY_LABELS[d.popularity], changed: d.popularity !== 'everything' });
  parts.push({ key: 'decades', text: allDecades ? 'All decades' : (/^\d+ /.test(dec) || dec.includes('–') ? dec : `${dec} only`), changed: !allDecades });
  if (mix.genres) parts.push({ key: 'genres', text: allGenres ? 'All genres' : genresSummary(d.genres), changed: !allGenres });
  if (timer) parts.push({ key: timer.key, text: `${d[timer.key]} ${timer.fact}`, changed: d[timer.key] !== std[timer.key] });
  if (d.autoAdvance !== std.autoAdvance) parts.push({ key: 'autoAdvance', text: d.autoAdvance > 0 ? `Next song after ${d.autoAdvance} s` : 'You press Next', changed: true });
  if (d.lateJoin !== std.lateJoin) parts.push({ key: 'lateJoin', text: d.lateJoin ? 'Late joiners welcome' : 'No late joiners', changed: true });
  return parts;
}

/** True when anything on the More options page differs from the game's defaults (Reset to defaults shows then). */
export function moreChanged(d: GameSetup): boolean {
  const std = defaultSetup(d.mode);
  const timer = modeInfo(d.mode).timer;
  return d.popularity !== std.popularity || !sameSet(d.decades, std.decades) || !sameSet(d.genres, std.genres)
    || (!!timer && d[timer.key] !== std[timer.key]) || d.autoAdvance !== std.autoAdvance || d.lateJoin !== std.lateJoin;
}

/** Reset to defaults: the song mix and this game's pacing go back to the standard game (game, sound, length, names stay). */
export function resetMore(d: GameSetup): GameSetup {
  const std = defaultSetup(d.mode);
  const timer = modeInfo(d.mode).timer;
  return {
    ...d, popularity: std.popularity, decades: std.decades, genres: std.genres, autoAdvance: std.autoAdvance, lateJoin: std.lateJoin,
    ...(timer ? { [timer.key]: std[timer.key] } : {}),
  };
}

// ------------------------------------------------------------------ lobby facts
export interface Fact { key: string; value: string; text: string }

/**
 * The lobby's facts after the game's name: "Song title · 15 songs · 20 s per song". Each fact has a key (the setting),
 * the value on its own (to show in bold) and the words after it.
 */
export function gameFacts(mode: GameMode, raw: Record<string, unknown> | null | undefined): Fact[] {
  const m = modeInfo(mode);
  const s = normalizeSettings(raw);
  const out: Fact[] = [];
  if (m.namesTarget) out.push({ key: 'nameTarget', value: NAME_TARGET_LABELS[nameTarget(raw)], text: '' });
  out.push({ key: m.length.key, value: String(s[m.length.key]), text: m.length.fact });
  if (m.timer) out.push({ key: m.timer.key, value: `${s[m.timer.key]} s`, text: m.timer.fact.replace(/^s /, '') });
  return out;
}

/** The facts as one line: "Song title · 15 songs · 20 s per song". */
export function gameFactsLine(mode: GameMode, raw: Record<string, unknown> | null | undefined): string {
  return gameFacts(mode, raw).map((f) => (f.text ? `${f.value} ${f.text}` : f.value)).join(' · ');
}

// ------------------------------------------------------------------ remembered setup (this browser)
/**
 * What a browser remembers between visits: the last game hosted, the shared choices (sound, song mix), and for each
 * game its own length, pacing and names target. Stored as loose JSON, so every read is checked.
 */
export interface RememberedGame { length?: number; timer?: number; autoAdvance?: number; lateJoin?: boolean; nameTarget?: NameTarget }
export interface RememberedSetup {
  last?: GameMode;
  shared?: { audio?: AudioOutput; decades?: number[]; genres?: Genre[]; popularity?: Popularity };
  games?: Partial<Record<GameMode, RememberedGame>>;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** One game's own part of a setup. */
function gamePart(d: GameSetup): RememberedGame {
  const m = modeInfo(d.mode);
  return {
    length: d[m.length.key], ...(m.timer ? { timer: d[m.timer.key] } : {}), autoAdvance: d.autoAdvance, lateJoin: d.lateJoin,
    ...(m.namesTarget ? { nameTarget: d.nameTarget } : {}),
  };
}

/** The remembered setup after `d` (a hosted game, or a game left on the Choose a game page). `last` moves only when hosted. */
export function rememberSetup(prev: unknown, d: GameSetup, hosted = true): RememberedSetup {
  const p = obj(prev);
  const games = { ...obj(p.games) } as Partial<Record<GameMode, RememberedGame>>;
  games[d.mode] = gamePart(d);
  const last = hosted ? d.mode : isGameMode(p.last) ? p.last : undefined;
  return {
    ...(last ? { last } : {}),
    shared: { audio: d.audio, decades: [...d.decades], genres: [...d.genres], popularity: d.popularity },
    games,
  };
}

/** Room-settings keys for one game's remembered part (read back through normalizeSettings, so bad values are clamped). */
function gameRaw(mode: GameMode, g: Record<string, unknown>): Record<string, unknown> {
  const m = modeInfo(mode);
  const raw: Record<string, unknown> = { autoAdvance: g.autoAdvance, lateJoin: typeof g.lateJoin === 'boolean' ? g.lateJoin : undefined };
  raw[m.length.key] = g.length;
  if (m.timer) raw[m.timer.key] = g.timer;
  if (m.namesTarget) raw.nameTarget = g.nameTarget;
  return raw;
}

/** The shared choices of a remembered setup as room-settings keys. */
function sharedRaw(stored: unknown): Record<string, unknown> {
  const s = obj(obj(stored).shared);
  return { audio: s.audio, decades: s.decades, genres: s.genres, popularity: s.popularity };
}

/**
 * A setup for `mode` from what this browser remembers: the shared choices, plus that game's own settings (its defaults
 * when it has never been set up here). Without `mode`, the last game hosted (or the default game).
 */
export function recallSetup(stored: unknown, mode?: GameMode): GameSetup {
  const st = obj(stored);
  const m = mode ?? (isGameMode(st.last) ? st.last : DEFAULT_MODE);
  return setupFromSettings(m, { ...sharedRaw(stored), ...gameRaw(m, obj(obj(st.games)[m])) });
}

/**
 * Switch the setup being edited to another game: the shared choices (sound, song mix) carry over from `d`, and the
 * new game brings its own length, pacing and names target as remembered (or its defaults).
 */
export function switchGame(d: GameSetup, mode: GameMode, stored: unknown): GameSetup {
  if (mode === d.mode) return d;
  const own = recallSetup({ games: obj(stored).games }, mode);
  const m = modeInfo(mode);
  const next: GameSetup = { ...d, mode, autoAdvance: own.autoAdvance, lateJoin: own.lateJoin };
  next[m.length.key] = own[m.length.key];
  if (m.timer) next[m.timer.key] = own[m.timer.key];
  if (m.namesTarget) next.nameTarget = own.nameTarget;
  return next;
}

/** "Closest Year · 15 rounds" for the home page's Host again button, or null when nothing was hosted here yet. */
export function hostAgainLabel(stored: unknown): { mode: GameMode; text: string } | null {
  const st = obj(stored);
  if (!isGameMode(st.last)) return null;
  const d = recallSetup(stored);
  const m = modeInfo(d.mode);
  return { mode: d.mode, text: `${m.name} · ${d[m.length.key]} ${m.length.unit}` };
}
