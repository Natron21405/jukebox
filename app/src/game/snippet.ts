import {
  CONFIG, applyBlitzOverride, applySnippetOverride, audioOutput, blitzLive, blitzPoints, buildBlitzRows, buildSnippetRows,
  chooseNextSong, isGuessRight, makeBlitzLive, makeSnippetLive, nameTarget, normalizeSettings, resolveSnippetSudden, snippetLive,
  snippetMaxSeconds, snippetOutcome, snippetPoints, snippetStep, songChoices, withDistance, suddenSettled, speedPaused, pauseLive, resumeLive,
  resumeSnippetLive, liveSeg,
  type GameSong, type LobbySettings, type Outcome, type Rng, type SnippetReveal, type SnippetSuddenReveal,
} from '../logic';
import type { HostGuessRow, HostSession, HostState, PlayerResult, PlayerRow } from '../net';
import { gamePhase, outcomeMismatch, suddenDeathContenders, type GamePhase } from './closestYear';
import { checkNewGuesses } from './guessChecker';

/**
 * Snippet, host side. Like BlitzGame it holds no game state of its own: everything lives in the room, so a fresh
 * instance after a host refresh carries on.
 *
 * Timing (server-clock ms, logic/snippet.ts SnippetLive): nextRound opens the round ("Get ready") and writes
 * `live = stage 0, startAt = now + countdownMs`. Each clip plays from clipStartSeconds at its own startAt; after it,
 * the answer window. check() (on every guess and every tick) marks new guesses, then moves on: the next clip
 * (`live` re-written with the next stage, startAt = now + nextClipMs, which is what the server times answers from and
 * what makes it refuse answers to an older clip), or the reveal.
 *
 * Sudden death (a tie for 1st after the last song): room.settings.suddenDeath holds the tied players, like Closest
 * Year. The next round is kind 'sudden_death' and runs on Blitz rules and Blitz live timing (one song, points by time,
 * 2 tries, a wait after a wrong one), and only the tied players answer. Its points are never added to the totals; the
 * reveal rows carry `distance` = answer time, so the shared finalStandings places the others 2nd, 3rd...
 */
export interface SnippetDeps {
  session: HostSession;
  pool: readonly GameSong[];
  rng: Rng;
  /** Server time in ms (net/clock.ts). Injected so tests control it. */
  now: () => number;
  yearRange?: { min: number; max: number };
}

export type SnippetNextRound =
  | { status: 'started'; roundId: string; roundNo: number; kind: 'normal' | 'sudden_death'; songId: string }
  | { status: 'exhausted'; resetWouldHelp: boolean }
  | { status: 'not-now'; phase: GamePhase };

export type AnyReveal = SnippetReveal | SnippetSuddenReveal;

const roundsPlayedOf = (settings: Record<string, unknown>) => (typeof settings.roundsPlayed === 'number' ? settings.roundsPlayed : 0);
/** Seconds a sudden-death song runs for: the whole preview, then time to answer (CONFIG.snippet.suddenDeathSeconds). */
export const suddenSeconds = () => CONFIG.snippet.suddenDeathSeconds;

export class SnippetGame {
  private readonly songs: Map<string, GameSong>;
  private busy: Promise<unknown> = Promise.resolve();
  /** Players connected when the round opened (memory only): a phone that goes quiet mid-song is still waited for. */
  private roster: { roundId: string; ids: Set<string> } | null = null;

  constructor(private readonly d: SnippetDeps) {
    this.songs = new Map(d.pool.map((s) => [s.id, s]));
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.busy.then(fn, fn);
    this.busy = run.catch(() => undefined);
    return run;
  }

  settings(room: HostState['room']): LobbySettings { return normalizeSettings(room.settings); }
  song(id: string): GameSong | undefined { return this.songs.get(id); }

  begin(): Promise<void> {
    return this.serial(async () => {
      await this.d.session.updateRoom({
        mode: 'snippet', status: 'playing',
        settings: { roundsPlayed: 0, suddenDeath: [], winnerId: null, decidedBy: null, finalShown: false },
      });
    });
  }

  async playAgain(): Promise<void> {
    await this.d.session.newGame();
    await this.begin();
  }

  /** Pick the next unplayed song and open the round: a normal song, or the sudden-death song when players are tied. */
  nextRound(): Promise<SnippetNextRound> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      const phase = gamePhase(s);
      if (phase === 'over' || phase === 'listening' || phase === 'closed') return { status: 'not-now', phase };
      const picked = chooseNextSong(
        this.d.pool,
        { playedThisGame: s.played_this_game, playedEarlier: s.played_earlier, yearRange: this.d.yearRange, ...songChoices(s.room.settings) },
        this.d.rng,
      );
      if (picked.status === 'exhausted') return { status: 'exhausted', resetWouldHelp: picked.resetWouldHelp };
      const sudden = suddenDeathContenders(s.room.settings).length > 0;
      const kind = sudden ? 'sudden_death' as const : 'normal' as const;
      const clipUrl = audioOutput(s.room.settings) === 'phones' ? picked.song.previewUrl : null;
      const grace = CONFIG.host.closeGraceMs / 1000 + 1;
      const seconds = sudden ? Math.ceil(CONFIG.blitz.countdownMs / 1000 + suddenSeconds() + grace) : snippetMaxSeconds();
      const round = await this.d.session.startRound(picked.song.id, { kind, seconds, clipUrl });
      this.roster = { roundId: round.id, ids: new Set(s.players.filter((p) => p.connected).map((p) => p.id)) };
      await this.d.session.setLive(round.id, { ...this.firstLive(sudden) });
      return { status: 'started', roundId: round.id, roundNo: round.round_no, kind, songId: picked.song.id };
    });
  }

  private firstLive(sudden: boolean) {
    return sudden
      ? makeBlitzLive(this.d.now() + CONFIG.blitz.countdownMs, suddenSeconds())
      : makeSnippetLive(0, this.d.now() + CONFIG.snippet.countdownMs);
  }

  /**
   * The host's audio for clip `stage` really started at `startedAt` (server ms). If that is off from the plan by more
   * than a little and nobody has answered this clip yet, move the clip (and its window) to it.
   */
  restamp(roundId: string, stage: number, startedAt: number): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      const r = s.round;
      if (!r || r.id !== roundId || r.status !== 'open' || speedPaused(r)) return false;
      if (r.kind === 'sudden_death') {
        const live = blitzLive(r.live);
        if (!live || Math.abs(startedAt - live.startAt) < 150) return false;
        if ((await this.d.session.guesses(roundId)).length > 0) return false;
        await this.d.session.setLive(roundId, { ...makeBlitzLive(startedAt, (live.endsAt - live.startAt) / 1000, liveSeg(live)) });
        return true;
      }
      const live = snippetLive(r.live);
      if (!live || live.stage !== stage || Math.abs(startedAt - live.startAt) < 150) return false;
      if ((await this.d.session.guesses(roundId)).some((g) => g.stage === stage)) return false;
      await this.d.session.setLive(roundId, { ...makeSnippetLive(stage, startedAt, liveSeg(live)) });
      return true;
    });
  }

  /**
   * Pause (true) or resume (false) the open song. Pause stamps `pausedAt` on the live timing (every screen's clock stops
   * there and the server takes no guesses), then pauses the round row as in the other games. Resume un-pauses the row,
   * then moves the live timing on by the length of the pause (a clip cut off mid-way plays again from its start).
   */
  setPaused(paused: boolean): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      const r = s.round;
      if (gamePhase(s) !== 'listening' || !r) return false;
      const live = (r.kind === 'sudden_death' ? blitzLive(r.live) : snippetLive(r.live));
      if (paused) {
        if (speedPaused(r) && live?.pausedAt != null) return false;
        if (live && live.pausedAt == null) await this.d.session.setLive(r.id, { ...pauseLive(live, this.d.now()) });
        if (r.paused_remaining_ms == null) await this.d.session.pauseRound(r.id, true);
        return true;
      }
      if (!speedPaused(r)) return false;
      if (r.paused_remaining_ms != null) await this.d.session.pauseRound(r.id, false);
      if (live && live.pausedAt != null) {
        const next = r.kind === 'sudden_death' ? resumeLive(live, this.d.now()) : resumeSnippetLive(snippetLive(r.live)!, this.d.now());
        await this.d.session.setLive(r.id, { ...next });
      }
      return true;
    });
  }

  skipRound(): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      if (!s.round || (s.round.status !== 'open' && s.round.status !== 'closed')) return false;
      return (await this.d.session.closeRound(s.round.id, 'skipped')) != null;
    });
  }

  /** Who is waited for this song: connected now or when it started; in sudden death, only the tied players. */
  expectedIds(s: Pick<HostState, 'players' | 'round' | 'room'>): string[] {
    const roster = this.roster && s.round && this.roster.roundId === s.round.id ? this.roster.ids : null;
    const contenders = s.round?.kind === 'sudden_death' ? suddenDeathContenders(s.room.settings) : null;
    return s.players.filter((p) => (p.connected || !!roster?.has(p.id)) && (!contenders || contenders.includes(p.id))).map((p) => p.id);
  }

  /** Check one guess: a right one scores by its clip (sudden death: by its time). */
  private judge(s: HostState) {
    const song = s.round ? this.songs.get(s.round.song_id) : undefined;
    const target = nameTarget(s.room.settings);
    const sudden = s.round?.kind === 'sudden_death';
    const live = blitzLive(s.round?.live);
    const seconds = live ? (live.endsAt - live.startAt) / 1000 : suddenSeconds();
    return (g: HostGuessRow) => {
      if (!song || g.verdict === 'pass') return null;
      const ok = isGuessRight(g.text, song, target);
      const points = !ok ? 0 : sudden ? blitzPoints(g.elapsed_ms ?? 0, seconds) : snippetPoints(g.stage);
      return { verdict: ok ? 'right' as const : 'wrong' as const, points };
    };
  }

  /**
   * Call on every new guess and on each tick. Writes the live timing if it is missing (a host refresh between the two
   * writes), checks new guesses, starts the next clip when this one's window is over, and ends the song when it is done.
   */
  async check(onState?: (s: HostState, guesses: HostGuessRow[]) => void): Promise<AnyReveal | null> {
    const s = await this.d.session.state();
    if (gamePhase(s) !== 'listening' || !s.round) { onState?.(s, []); return null; }
    const r = s.round;
    const sudden = r.kind === 'sudden_death';
    if (sudden ? !blitzLive(r.live) : !snippetLive(r.live)) {
      await this.serial(async () => {
        const again = await this.d.session.state();
        if (again.round?.id === r.id && again.round.status === 'open' && (sudden ? !blitzLive(again.round.live) : !snippetLive(again.round.live))) {
          await this.d.session.setLive(r.id, { ...this.firstLive(sudden) });
        }
      });
      return null;
    }
    const guesses = await checkNewGuesses(this.d.session, r.id, this.judge(s));
    onState?.(s, guesses);
    if (speedPaused(r)) return null; // nothing moves on while the host has paused
    const expected = this.expectedIds(s);
    if (sudden) {
      const live = blitzLive(r.live)!;
      // Ends as soon as the places are settled (e.g. 3 tied and 2 have it: the third is 3rd), or when time is up.
      const done = suddenSettled(expected, guesses.map((g) => ({ playerId: g.player_id, verdict: g.verdict })), CONFIG.blitz.maxTries);
      if (!done && this.d.now() < live.endsAt + CONFIG.host.closeGraceMs) return null;
      return this.endRound();
    }
    const live = snippetLive(r.live)!;
    const step = snippetStep(live, this.d.now(), expected, guesses.map((g) => ({ playerId: g.player_id, stage: g.stage, verdict: g.verdict })));
    if (step === 'wait') return null;
    if (step === 'reveal') return this.endRound();
    await this.nextClip(r.id, live.stage);
    return null;
  }

  /** Start clip `from + 1` (once: a second call for the same clip does nothing). */
  private nextClip(roundId: string, from: number): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      const live = snippetLive(s.round?.live);
      if (!s.round || s.round.id !== roundId || s.round.status !== 'open' || !live || live.stage !== from || speedPaused(s.round)) return false;
      await this.d.session.setLive(roundId, { ...makeSnippetLive(from + 1, this.d.now() + CONFIG.snippet.nextClipMs) });
      return true;
    });
  }

  /** Close the song, check anything left, publish the reveal with the new scores. Safe to call twice. */
  endRound(): Promise<AnyReveal | null> {
    return this.serial(async () => {
      const { session } = this.d;
      const s = await session.state();
      const r = s.round;
      const phase = gamePhase(s);
      if (!r || (phase !== 'listening' && phase !== 'closed')) return null;
      if (phase === 'listening') await session.closeRound(r.id, 'closed');
      const song = this.songs.get(r.song_id);
      if (!song) throw new Error('song not in pool');
      const guesses = await checkNewGuesses(session, r.id, this.judge(s));
      const st = this.settings(s.room);
      const target = nameTarget(s.room.settings);
      const checker = (text: string) => isGuessRight(text, song, target);
      const songInfo = { id: song.id, title: song.title, artists: [...song.artists], featuredArtists: [...song.featuredArtists], year: song.year };
      const roundsPlayed = roundsPlayedOf(s.room.settings);

      if (r.kind === 'sudden_death') {
        const contenders = suddenDeathContenders(s.room.settings);
        const live = blitzLive(r.live);
        const seconds = live ? (live.endsAt - live.startAt) / 1000 : suddenSeconds();
        const rows = withDistance(buildBlitzRows(contenders, guesses.filter((g) => contenders.includes(g.player_id)).map((g) => ({
          id: g.id, playerId: g.player_id, tryNo: g.try_no, elapsedMs: g.elapsed_ms, text: g.text, verdict: g.verdict,
        })), checker, seconds));
        const outcome = resolveSnippetSudden(contenders, rows);
        const reveal: SnippetSuddenReveal = {
          mode: 'snippet', kind: 'sudden_death', song: songInfo, target, seconds, rows, roundsPlayed, roundsTotal: st.snippetSongs, outcome,
        };
        await session.reveal(r.id, reveal, []);
        await this.saveOutcome(roundsPlayed, outcome);
        return reveal;
      }

      const rows = buildSnippetRows(s.players.map((p) => p.id), guesses.map((g) => ({
        id: g.id, playerId: g.player_id, stage: g.stage, elapsedMs: g.elapsed_ms, text: g.text, verdict: g.verdict,
      })), checker);
      const byId = new Map(rows.map((x) => [x.playerId, x]));
      const updated = s.players.map((p) => {
        const row = byId.get(p.id);
        return row && row.points > 0 ? { ...p, score: p.score + row.points } : p;
      });
      const played = roundsPlayed + 1;
      const outcome = snippetOutcome(played, st.snippetSongs, updated);
      const reveal: SnippetReveal = { mode: 'snippet', kind: 'normal', song: songInfo, target, rows, roundsPlayed: played, roundsTotal: st.snippetSongs, outcome };
      await session.reveal(r.id, reveal, changes(s.players, updated));
      await this.saveOutcome(played, outcome);
      return reveal;
    });
  }

  /** Count it (true), Reject (false) or back to the checker (null) on one guess of the song just revealed. */
  setGuessOverride(guessId: string, value: boolean | null): Promise<AnyReveal | null> {
    return this.serial(async () => {
      const { session } = this.d;
      const s = await session.state();
      const r = s.round;
      const phase = gamePhase(s);
      if ((phase !== 'reveal' && phase !== 'over') || !r || r.status !== 'revealed' || !r.reveal) return null;
      const old = r.reveal as AnyReveal;
      if (old.mode !== 'snippet') return null;
      if (old.kind === 'sudden_death') {
        const res = applyBlitzOverride(old.rows, old.seconds, guessId, value);
        if (!res) return null;
        const rows = withDistance(res.rows);
        const outcome = resolveSnippetSudden(rows.map((x) => x.playerId), rows);
        const payload: SnippetSuddenReveal = { ...old, rows, outcome };
        await session.reveal(r.id, payload, []);
        const row = rows.find((x) => x.playerId === res.playerId)!;
        const g = row.guesses.find((x) => x.id === guessId)!;
        const counts = g.override ?? g.checker;
        await session.markGuess(guessId, counts ? 'right' : 'wrong', counts && row.rightMs === g.elapsedMs ? row.points : 0).catch(() => null);
        await this.saveOutcome(old.roundsPlayed, outcome);
        return payload;
      }
      const res = applySnippetOverride(old.rows, guessId, value);
      if (!res) return null;
      const updated = s.players.map((p) => (p.id === res.playerId ? { ...p, score: Math.max(0, p.score + res.pointsDelta) } : p));
      const outcome = snippetOutcome(old.roundsPlayed, old.roundsTotal, updated);
      const payload: SnippetReveal = { ...old, rows: res.rows, outcome };
      await session.reveal(r.id, payload, changes(s.players, updated));
      const row = res.rows.find((x) => x.playerId === res.playerId)!;
      const g = row.guesses.find((x) => x.id === guessId)!;
      const counts = g.override ?? g.checker;
      await session.markGuess(guessId, counts ? 'right' : 'wrong', counts && row.stage === g.stage ? row.points : 0).catch(() => null);
      await this.saveOutcome(old.roundsPlayed, outcome);
      return payload;
    });
  }

  /** The reveal says the game is over (or sudden death) but the room did not get that write: write it. */
  repairOutcome(): Promise<boolean> {
    return this.serial(async () => {
      const fix = outcomeMismatch(await this.d.session.state());
      if (!fix) return false;
      await this.saveOutcome(fix.roundsPlayed, fix.outcome);
      return true;
    });
  }

  private async saveOutcome(roundsPlayed: number, o: Outcome): Promise<void> {
    await this.d.session.updateRoom({
      status: o.status === 'winner' ? 'over' : 'playing',
      settings: {
        roundsPlayed,
        suddenDeath: o.status === 'suddenDeath' ? o.contenders : [],
        winnerId: o.status === 'winner' ? o.winnerId : null,
        decidedBy: o.status === 'winner' ? o.decidedBy : null,
      },
    });
  }
}

function changes(before: readonly PlayerRow[], after: readonly PlayerRow[]): PlayerResult[] {
  return after
    .filter((p, i) => p.score !== before[i].score)
    .map((p) => ({ id: p.id, score: p.score }));
}
