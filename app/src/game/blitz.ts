import {
  CONFIG, applyBlitzOverride, capSuddenDeath, audioOutput, blitzLive, blitzOutcome, blitzPoints, blitzRoundDone, buildBlitzRows, chooseNextSong, isGuessRight,
  makeBlitzLive, nameTarget, normalizeSettings, songChoices, speedPaused, pauseLive, resumeLive, liveSeg,
  type BlitzReveal, type BlitzStanding, type BlitzSuddenReveal, type GameSong, type LobbySettings, type Outcome, type Rng,
} from '../logic';
import type { HostGuessRow, HostSession, HostState, PlayerResult, PlayerRow } from '../net';
import { gamePhase, outcomeMismatch, outcomeSettings, suddenDeathContenders, suddenSongsOf, type GamePhase } from './closestYear';
import { dropMissingContenders, removeFromGame } from './removePlayer';
import { checkNewGuesses } from './guessChecker';
import { suddenDone, suddenLiveSeconds, suddenOverride, suddenResult, suddenRoundSeconds } from './speedSudden';

/**
 * Blitz, host side. Like ClosestYearGame it holds no game state of its own: everything is read from and written to the
 * room, so a fresh instance after a host refresh carries on.
 *
 * Timing (all server-clock ms, see logic/blitz.ts BlitzLive): nextRound opens the round (phones show "Get ready") and
 * at once writes `live = { startAt: now + countdownMs, endsAt: startAt + seconds }`. Every device schedules the clip for
 * startAt; the host screen re-stamps startAt with the moment its audio really started (restamp) if that was late.
 * Answers are timed from startAt by the server (submit_guess). The round's ends_at covers countdown + song + grace, so
 * the older code paths that read it stay sane; Blitz itself ends on live.endsAt.
 *
 * Scores: players.score as usual; players.artist_hits holds the Blitz tiebreak (total ms over the right answers), which
 * is written in the same step as the reveal and reset by newGame.
 *
 * Sudden death (players level on both points and time for 1st after the last song), exactly as in Snippet:
 * room.settings.suddenDeath holds the tied players, the next round is kind 'sudden_death' (Blitz live timing for
 * CONFIG.speedSuddenDeath.seconds), only they answer, it ends once the places are settled, and its points are never
 * added to the totals (game/speedSudden.ts). Nobody gets it: another sudden-death song.
 */
export interface BlitzDeps {
  session: HostSession;
  pool: readonly GameSong[];
  rng: Rng;
  /** Server time in ms (net/clock.ts). Injected so tests control it. */
  now: () => number;
  yearRange?: { min: number; max: number };
}

export type BlitzNextRound =
  | { status: 'started'; roundId: string; roundNo: number; kind: 'normal' | 'sudden_death'; songId: string }
  | { status: 'exhausted'; resetWouldHelp: boolean }
  | { status: 'not-now'; phase: GamePhase };

const roundsPlayedOf = (settings: Record<string, unknown>) => (typeof settings.roundsPlayed === 'number' ? settings.roundsPlayed : 0);
/** Seconds the song runs for, from the round's live timing (falls back to the setting). */
export type AnyBlitzReveal = BlitzReveal | BlitzSuddenReveal;
const windowSeconds = (round: { live?: unknown } | null | undefined, st: LobbySettings) => {
  const live = blitzLive(round?.live);
  return live ? Math.round((live.endsAt - live.startAt) / 1000) : st.blitzSeconds;
};

export class BlitzGame {
  private readonly songs: Map<string, GameSong>;
  private busy: Promise<unknown> = Promise.resolve();
  /** Players connected when the round opened (memory only): a phone that goes quiet mid-song is still waited for. */
  private roster: { roundId: string; ids: Set<string> } | null = null;

  constructor(private readonly d: BlitzDeps) {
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
        mode: 'blitz', status: 'playing',
        settings: { roundsPlayed: 0, suddenDeath: [], winnerId: null, decidedBy: null, coWinners: [], suddenSongs: 0, finalShown: false },
      });
    });
  }

  async playAgain(): Promise<void> {
    await this.d.session.newGame();
    await this.begin();
  }

  /** Pick the next unplayed song, open the round and start the "Get ready" countdown. */
  nextRound(): Promise<BlitzNextRound> {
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
      const st = this.settings(s.room);
      const sudden = suddenDeathContenders(s.room.settings).length > 0;
      const kind = sudden ? 'sudden_death' as const : 'normal' as const;
      const clipUrl = audioOutput(s.room.settings) === 'phones' ? picked.song.previewUrl : null;
      const seconds = sudden ? suddenRoundSeconds() : Math.ceil(CONFIG.blitz.countdownMs / 1000 + st.blitzSeconds + CONFIG.host.closeGraceMs / 1000 + 1);
      const round = await this.d.session.startRound(picked.song.id, { kind, seconds, clipUrl });
      this.roster = { roundId: round.id, ids: new Set(s.players.filter((p) => p.connected).map((p) => p.id)) };
      await this.d.session.setLive(round.id, { ...this.firstLive(s.room, sudden) });
      return { status: 'started', roundId: round.id, roundNo: round.round_no, kind, songId: picked.song.id };
    });
  }

  private firstLive(room: HostState['room'], sudden: boolean) {
    return makeBlitzLive(this.d.now() + CONFIG.blitz.countdownMs, sudden ? suddenLiveSeconds(null) : this.settings(room).blitzSeconds);
  }

  /**
   * The host's audio really started at `startedAt` (server ms). If that is off from the planned start by more than
   * a little and nobody has answered yet, move the song's start (and end) to it, so points follow what people heard.
   */
  restamp(roundId: string, startedAt: number): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      const r = s.round;
      const live = blitzLive(r?.live);
      if (!r || r.id !== roundId || r.status !== 'open' || !live || speedPaused(r)) return false;
      if (Math.abs(startedAt - live.startAt) < 150) return false;
      if ((await this.d.session.guesses(roundId)).length > 0) return false;
      await this.d.session.setLive(roundId, { ...makeBlitzLive(startedAt, (live.endsAt - live.startAt) / 1000, liveSeg(live)) });
      return true;
    });
  }

  /**
   * Pause (true) or resume (false) the open song. Pause stamps `pausedAt` on the live timing (every screen's clock, the
   * points on offer and the time left stop there, and the server takes no guesses), then pauses the round row as in the
   * other games. Resume un-pauses the row, then moves the live timing on by the length of the pause, so points and
   * answer times carry on from where they stopped. Either half on its own (a host refresh between the two writes) still
   * reads as paused, and the next Pause or Resume finishes it.
   */
  setPaused(paused: boolean): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      const r = s.round;
      if (gamePhase(s) !== 'listening' || !r) return false;
      const live = blitzLive(r.live);
      if (paused) {
        if (speedPaused(r) && live?.pausedAt != null) return false;
        if (live && live.pausedAt == null) await this.d.session.setLive(r.id, { ...pauseLive(live, this.d.now()) });
        if (r.paused_remaining_ms == null) await this.d.session.pauseRound(r.id, true);
        return true;
      }
      if (!speedPaused(r)) return false;
      if (r.paused_remaining_ms != null) await this.d.session.pauseRound(r.id, false);
      if (live && live.pausedAt != null) await this.d.session.setLive(r.id, { ...resumeLive(live, this.d.now()) });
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

  /** Check one guess: right scores by its answer time. */
  private judge(s: HostState) {
    const song = s.round ? this.songs.get(s.round.song_id) : undefined;
    const target = nameTarget(s.room.settings);
    const seconds = windowSeconds(s.round, this.settings(s.room));
    return (g: HostGuessRow) => {
      if (!song || g.verdict === 'pass') return null;
      const ok = isGuessRight(g.text, song, target);
      return { verdict: ok ? 'right' as const : 'wrong' as const, points: ok ? blitzPoints(g.elapsed_ms ?? 0, seconds) : 0 };
    };
  }

  /**
   * Call on every new guess and on each tick. Writes the live timing if it is missing (a host refresh between the two
   * writes), checks and marks new guesses, and ends the song once everyone has it or is out of tries, or time is up.
   */
  async check(onState?: (s: HostState, guesses: HostGuessRow[]) => void): Promise<AnyBlitzReveal | null> {
    const s = await this.d.session.state();
    if (gamePhase(s) !== 'listening' || !s.round) { onState?.(s, []); return null; }
    if (!blitzLive(s.round.live)) {
      await this.serial(async () => {
        const again = await this.d.session.state();
        if (again.round?.id === s.round!.id && again.round.status === 'open' && !blitzLive(again.round.live)) {
          await this.d.session.setLive(s.round!.id, { ...this.firstLive(s.room, s.round!.kind === 'sudden_death') });
        }
      });
      return null;
    }
    const guesses = await checkNewGuesses(this.d.session, s.round.id, this.judge(s));
    onState?.(s, guesses);
    if (speedPaused(s.round)) return null; // nothing ends while the host has paused
    const live = blitzLive(s.round.live)!;
    // Sudden death ends as soon as the places are settled (e.g. 3 tied and 2 have it: the third is 3rd), or on time.
    if (s.round.kind === 'sudden_death') return suddenDone(this.expectedIds(s), guesses, s.round.live, this.d.now()) ? this.endRound() : null;
    const done = blitzRoundDone(this.expectedIds(s), guesses.map((g) => ({ playerId: g.player_id, verdict: g.verdict })), CONFIG.blitz.maxTries);
    if (!done && this.d.now() < live.endsAt + CONFIG.host.closeGraceMs) return null;
    return this.endRound();
  }

  /** Close the song, check anything left, publish the reveal with the new scores. Safe to call twice. */
  endRound(): Promise<AnyBlitzReveal | null> {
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
      const seconds = windowSeconds(r, st);
      const songInfo = { id: song.id, title: song.title, artists: [...song.artists], featuredArtists: [...song.featuredArtists], year: song.year };
      if (r.kind === 'sudden_death') {
        const contenders = suddenDeathContenders(s.room.settings);
        const exact = suddenLiveSeconds(r.live);
        const res = suddenResult(contenders, guesses, (text) => isGuessRight(text, song, target), exact);
        const suddenNo = suddenSongsOf(s.room.settings) + 1;
        const outcome = capSuddenDeath(res.outcome, suddenNo);
        const played = roundsPlayedOf(s.room.settings);
        const reveal: BlitzSuddenReveal = {
          mode: 'blitz', kind: 'sudden_death', song: songInfo, target, seconds: exact, rows: res.rows, roundsPlayed: played, roundsTotal: st.blitzSongs, outcome, suddenNo,
        };
        await session.reveal(r.id, reveal, []);
        await this.saveOutcome(played, outcome, suddenNo);
        return reveal;
      }
      const rows = buildBlitzRows(s.players.map((p) => p.id), guesses.map((g) => ({
        id: g.id, playerId: g.player_id, tryNo: g.try_no, elapsedMs: g.elapsed_ms, text: g.text, verdict: g.verdict,
      })), (text) => isGuessRight(text, song, target), seconds);
      const byId = new Map(rows.map((x) => [x.playerId, x]));
      const updated = s.players.map((p) => {
        const row = byId.get(p.id);
        return row && row.points > 0 ? { ...p, score: p.score + row.points, artist_hits: p.artist_hits + (row.rightMs ?? 0) } : p;
      });
      const roundsPlayed = roundsPlayedOf(s.room.settings) + 1;
      const outcome = blitzOutcome(roundsPlayed, st.blitzSongs, updated.map(standing));
      const reveal: BlitzReveal = {
        mode: 'blitz', kind: 'normal', target, seconds, rows, roundsPlayed, roundsTotal: st.blitzSongs, outcome, song: songInfo,
      };
      await session.reveal(r.id, reveal, changes(s.players, updated));
      await this.saveOutcome(roundsPlayed, outcome, 0);
      return reveal;
    });
  }

  /** Count it (true), Reject (false) or back to the checker (null) on one guess of the song just revealed. */
  setGuessOverride(guessId: string, value: boolean | null): Promise<AnyBlitzReveal | null> {
    return this.serial(async () => {
      const { session } = this.d;
      const s = await session.state();
      const r = s.round;
      const phase = gamePhase(s);
      if ((phase !== 'reveal' && phase !== 'over') || !r || r.status !== 'revealed' || !r.reveal) return null;
      const any = r.reveal as AnyBlitzReveal;
      if (any.mode !== 'blitz') return null;
      if (any.kind === 'sudden_death') {
        const res = suddenOverride(any.rows, any.seconds, guessId, value);
        if (!res) return null;
        const outcome = capSuddenDeath(res.outcome, any.suddenNo ?? 0);
        const payload: BlitzSuddenReveal = { ...any, rows: res.rows, outcome };
        await session.reveal(r.id, payload, []);
        await session.markGuess(guessId, res.mark.verdict, res.mark.points).catch(() => null);
        await this.saveOutcome(any.roundsPlayed, outcome);
        return payload;
      }
      const old = any;
      const res = applyBlitzOverride(old.rows, old.seconds, guessId, value);
      if (!res) return null;
      const updated = s.players.map((p) => (p.id === res.playerId
        ? { ...p, score: Math.max(0, p.score + res.pointsDelta), artist_hits: Math.max(0, p.artist_hits + res.msDelta) }
        : p));
      const outcome = blitzOutcome(old.roundsPlayed, old.roundsTotal, updated.map(standing));
      const payload: BlitzReveal = { ...old, rows: res.rows, outcome };
      await session.reveal(r.id, payload, changes(s.players, updated));
      // Keep the guess row in step (phones read their verdict from it during a song; the reveal is what they show now).
      const row = res.rows.find((x) => x.playerId === res.playerId)!;
      const g = row.guesses.find((x) => x.id === guessId)!;
      const counts = g.override ?? g.checker;
      await session.markGuess(guessId, counts ? 'right' : 'wrong', counts && row.rightMs === g.elapsedMs ? row.points : 0).catch(() => null);
      await this.saveOutcome(old.roundsPlayed, outcome);
      return payload;
    });
  }

  /** Take a player out of the game under way (left, or joined twice). Everyone else carries on. */
  removePlayer(playerId: string): Promise<void> {
    return this.serial(() => removeFromGame(this.d.session, playerId));
  }

  /** The reveal says the game is over but the room did not get that write: write it. */
  repairOutcome(): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.d.session.state();
      const fix = outcomeMismatch(s);
      if (!fix) return dropMissingContenders(this.d.session, s);
      await this.saveOutcome(fix.roundsPlayed, fix.outcome);
      return true;
    });
  }

  private async saveOutcome(roundsPlayed: number, o: Outcome, suddenNo?: number): Promise<void> {
    await this.d.session.updateRoom({ status: o.status === 'winner' ? 'over' : 'playing', settings: outcomeSettings(roundsPlayed, o, suddenNo) });
  }
}

/** A player as a Blitz standing (artist_hits holds the total answer time in Blitz). */
export const standing = (p: Pick<PlayerRow, 'id' | 'name' | 'score' | 'artist_hits'>): BlitzStanding => ({ id: p.id, name: p.name, score: p.score, timeMs: p.artist_hits });

function changes(before: readonly PlayerRow[], after: readonly PlayerRow[]): PlayerResult[] {
  return after
    .filter((p, i) => p.score !== before[i].score || p.artist_hits !== before[i].artist_hits)
    .map((p) => ({ id: p.id, score: p.score, artist_hits: p.artist_hits }));
}
