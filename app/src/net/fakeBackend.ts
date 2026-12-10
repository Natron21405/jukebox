import { CONFIG, decideJoin, lateJoinAllowed } from '../logic';
import type { Backend } from './backend';
import type {
  AnswerRow, Change, GuessRow, HostGuessRow, CreatedRoom, HostState, JoinRaw, LockRow, MyState, PlayerResult, PlayerRow, RoomRow, RoundRow,
} from './types';

/** Mirrors `private.seat_is_live` in the SQL: connected flag AND a heartbeat within this window. */
export const LIVE_WINDOW_MS = 60_000;
/** Mirrors the grace period in `host_set_connected`. */
export const PRESENCE_GRACE_MS = 10_000;

interface FakeRoom { row: RoomRow; hostToken: string }
interface FakeSeat { playerId: string; token: string; lastSeen: number }
interface FakeRound { row: RoundRow; songId: string }

export interface FakeBackend extends Backend {
  /** Test helpers. */
  advance(ms: number): void;
  /** The host credentials of a room, for tests that drive the host page and then need to seed or check the database. */
  hostCredsFor(code: string): { code: string; roomId: string; hostToken: string };
  /** Everything a phone could read with the anon key, for "no spoilers" assertions. */
  publicSnapshot(): string;
}

let counter = 0;
const uid = () => `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`;
const tok = () => `tok${(++counter).toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const forbidden = () => new Error('not_host');

/**
 * In-memory stand-in for the database + RPC layer. State lives in plain maps (like tables), so a "host reload" test
 * can throw away every client object and rebuild from the same fake. It reuses decideJoin for the name rules.
 */
export function createFakeBackend(start = Date.UTC(2026, 0, 1)): FakeBackend {
  let clock = start;
  const nowIso = () => new Date(clock).toISOString();

  const rooms = new Map<string, FakeRoom>();
  const players = new Map<string, PlayerRow>();
  const seats = new Map<string, FakeSeat>(); // by player id
  const rounds = new Map<string, FakeRound>();
  const locks: LockRow[] = [];
  const answers: AnswerRow[] = [];
  const guesses: HostGuessRow[] = [];
  const pub = (g: HostGuessRow): GuessRow => { const { text: _t, ...rest } = g; return clone(rest); };
  const history: { songId: string; roomId: string; game: number }[] = [];
  const subs = new Map<string, Set<(c: Change) => void>>();
  const present = new Map<string, Map<string, number>>(); // code -> playerId -> refcount
  const watchers = new Map<string, Set<(ids: string[]) => void>>();

  const emit = (roomId: string, c: Change) => subs.get(roomId)?.forEach((f) => f(clone(c)));
  const touch = (r: FakeRoom) => { r.row.updated_at = nowIso(); emit(r.row.id, { table: 'rooms', event: 'UPDATE', row: clone(r.row) }); };
  const setPlayer = (p: PlayerRow, patch: Partial<PlayerRow>) => {
    Object.assign(p, patch);
    emit(p.room_id, { table: 'players', event: 'UPDATE', row: clone(p) });
  };
  const host = (roomId: string, token: string) => {
    const r = rooms.get(roomId);
    if (!r || r.hostToken !== token) throw forbidden();
    return r;
  };
  const playerBySeat = (token: string) => {
    for (const [pid, s] of seats) if (s.token === token) return players.get(pid) ?? null;
    return null;
  };
  const roomPlayers = (roomId: string) => [...players.values()].filter((p) => p.room_id === roomId);
  const roomRounds = (roomId: string) => [...rounds.values()].filter((r) => r.row.room_id === roomId);
  const latest = (roomId: string) =>
    roomRounds(roomId).sort((a, b) => b.row.game_no - a.row.game_no || b.row.round_no - a.row.round_no)[0] ?? null;
  const live = (p: PlayerRow) => p.connected && clock - (seats.get(p.id)?.lastSeen ?? 0) < LIVE_WINDOW_MS;
  const applyPlayers = (roomId: string, list: PlayerResult[] | null | undefined) => {
    for (const x of list ?? []) {
      const p = players.get(x.id);
      if (!p || p.room_id !== roomId) continue;
      setPlayer(p, {
        score: x.score ?? p.score,
        artist_hits: x.artist_hits ?? p.artist_hits,
        timeline: x.timeline ? clone(x.timeline) : p.timeline,
      });
    }
  };
  const presentIds = (code: string) => [...(present.get(code)?.keys() ?? [])];
  const notifyPresence = (code: string) => watchers.get(code)?.forEach((f) => f(presentIds(code)));
  // Phones that want to know whether the host screen is present (a host is present while it watches presence).
  const hostListeners = new Map<string, Set<(here: boolean) => void>>();
  const notifyHost = (code: string) => {
    const here = (watchers.get(code)?.size ?? 0) > 0;
    hostListeners.get(code)?.forEach((f) => f(here));
  };

  const api: FakeBackend = {
    advance(ms) { clock += ms; },
    hostCredsFor(code) {
      const r = [...rooms.values()].find((x) => x.row.code === code);
      if (!r) throw new Error('no such room');
      return { code, roomId: r.row.id, hostToken: r.hostToken };
    },
    publicSnapshot() {
      return JSON.stringify({
        rooms: [...rooms.values()].map((r) => r.row),
        players: [...players.values()],
        rounds: [...rounds.values()].map((r) => r.row),
        locks,
        guesses: guesses.map(pub),
      });
    },

    async createRoom(mode, settings): Promise<CreatedRoom> {
      const id = uid();
      let code = '';
      do { code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join(''); }
      while ([...rooms.values()].some((r) => r.row.code === code));
      const row: RoomRow = {
        id, code, mode, status: 'lobby', game_no: 1, round_no: 0, settings: clone(settings ?? {}),
        created_at: nowIso(), updated_at: nowIso(),
      };
      const hostToken = tok();
      rooms.set(id, { row, hostToken });
      return { room_id: id, code, host_token: hostToken };
    },

    async getRoomByCode(code) {
      const r = [...rooms.values()].find((x) => x.row.code === code.trim().toUpperCase());
      return r ? clone(r.row) : null;
    },
    async getRoom(id) { const r = rooms.get(id); return r ? clone(r.row) : null; },
    async getPlayers(roomId) { return clone(roomPlayers(roomId)); },
    async getLatestRound(roomId) { const r = latest(roomId); return r ? clone(r.row) : null; },
    async getRounds(roomId, gameNo) {
      return clone(roomRounds(roomId).filter((r) => r.row.game_no === gameNo).sort((a, b) => a.row.round_no - b.row.round_no).map((r) => r.row));
    },
    async getLocks(roundId) { return clone(locks.filter((l) => l.round_id === roundId)); },
    async getGuesses(roundId) { return guesses.filter((g) => g.round_id === roundId).map(pub); },
    async serverNow() { return clock; },

    async subscribe(roomId, onChange) {
      if (!subs.has(roomId)) subs.set(roomId, new Set());
      subs.get(roomId)!.add(onChange);
      return () => { subs.get(roomId)?.delete(onChange); };
    },

    async trackPresence(code, playerId, onHost) {
      const c = code.toUpperCase();
      if (!present.has(c)) present.set(c, new Map());
      const m = present.get(c)!;
      m.set(playerId, (m.get(playerId) ?? 0) + 1);
      notifyPresence(c);
      if (onHost) {
        if (!hostListeners.has(c)) hostListeners.set(c, new Set());
        hostListeners.get(c)!.add(onHost);
        onHost((watchers.get(c)?.size ?? 0) > 0);
      }
      return () => {
        if (onHost) hostListeners.get(c)?.delete(onHost);
        const n = (m.get(playerId) ?? 1) - 1;
        if (n <= 0) m.delete(playerId); else m.set(playerId, n);
        notifyPresence(c);
      };
    },
    async watchPresence(code, onPresent) {
      const c = code.toUpperCase();
      if (!watchers.has(c)) watchers.set(c, new Set());
      watchers.get(c)!.add(onPresent);
      onPresent(presentIds(c));
      notifyHost(c);
      return () => { watchers.get(c)?.delete(onPresent); notifyHost(c); };
    },

    async joinRoom({ code, name, seatToken, maxPlayers, maxNameLength }): Promise<JoinRaw> {
      const room = [...rooms.values()].find((r) => r.row.code === code.trim().toUpperCase());
      if (!room) return { ok: false, reason: 'no-room' };
      const roomId = room.row.id;

      if (seatToken) {
        const mine = playerBySeat(seatToken);
        if (mine && mine.room_id === roomId) {
          seats.get(mine.id)!.lastSeen = clock;
          if (!mine.connected) setPlayer(mine, { connected: true });
          return { ok: true, kind: 'resumed', room_id: roomId, player_id: mine.id, seat_token: seatToken, name: mine.name };
        }
      }

      const clean = name.trim().replace(/\s+/g, ' ');
      const list = roomPlayers(roomId);
      // decideJoin uses CONFIG limits; the explicit limits passed in are checked as well, like the SQL does.
      const closed = room.row.status !== 'lobby' && !lateJoinAllowed(room.row.settings); // as in join_room
      const d = decideJoin(list.map((p) => ({ id: p.id, name: p.name, connected: live(p) })), clean, closed);
      if (d.kind === 'rejected') return { ok: false, reason: d.reason };
      if (clean.length > maxNameLength) return { ok: false, reason: 'too-long' };
      if (d.kind === 'reclaim') {
        const p = players.get(d.seatId)!;
        const s = seats.get(p.id)!;
        s.token = tok(); s.lastSeen = clock;
        setPlayer(p, { connected: true });
        return { ok: true, kind: 'reclaimed', room_id: roomId, player_id: p.id, seat_token: s.token, name: p.name };
      }
      if (list.length >= maxPlayers) return { ok: false, reason: 'full' };
      const p: PlayerRow = {
        id: uid(), room_id: roomId, name: clean, connected: true, score: 0, artist_hits: 0, timeline: [], joined_at: nowIso(),
      };
      players.set(p.id, p);
      const s: FakeSeat = { playerId: p.id, token: tok(), lastSeen: clock };
      seats.set(p.id, s);
      emit(roomId, { table: 'players', event: 'INSERT', row: clone(p) });
      return { ok: true, kind: 'new', room_id: roomId, player_id: p.id, seat_token: s.token, name: p.name };
    },

    async seatPing(token, connected) {
      const p = playerBySeat(token);
      if (!p) return false;
      seats.get(p.id)!.lastSeen = connected ? clock : clock - 3_600_000; // a goodbye back-dates the seat
      if (p.connected !== connected) setPlayer(p, { connected });
      return true;
    },

    async getMyState(token): Promise<MyState | null> {
      const p = playerBySeat(token);
      if (!p) return null;
      const room = rooms.get(p.room_id)!.row;
      const r = latest(room.id);
      const a = r ? answers.find((x) => x.round_id === r.row.id && x.player_id === p.id) : undefined;
      return clone({ player: p, room, round: r ? r.row : null, answer: a ?? null });
    },

    async submitAnswer(token, roundId, a) {
      const p = playerBySeat(token);
      if (!p) return { ok: false, reason: 'no-seat' };
      const r = rounds.get(roundId);
      if (!r || r.row.room_id !== p.room_id) return { ok: false, reason: 'no-round' };
      if (r.row.status !== 'open') return { ok: false, reason: 'round-closed' };
      let row = answers.find((x) => x.round_id === roundId && x.player_id === p.id);
      if (row?.locked) return { ok: false, reason: 'already-locked' };
      const next: AnswerRow = {
        round_id: roundId, player_id: p.id, slot: a.slot ?? null, year: a.year ?? null,
        artist_guess: (a.artist ?? '').slice(0, 100), locked: a.lock ?? false, artist_override: row?.artist_override ?? null,
      };
      if (row) Object.assign(row, next); else { row = next; answers.push(row); }
      if (next.locked && !locks.some((l) => l.round_id === roundId && l.player_id === p.id)) {
        const l: LockRow = { round_id: roundId, player_id: p.id, room_id: p.room_id };
        locks.push(l);
        emit(p.room_id, { table: 'round_locks', event: 'INSERT', row: clone(l) });
      }
      return { ok: true, locked: next.locked };
    },

    async submitGuess(token, roundId, g) {
      // Mirrors public.submit_guess.
      const p = playerBySeat(token);
      if (!p) return { ok: false, reason: 'no-seat' };
      const r = rounds.get(roundId);
      if (!r || r.row.room_id !== p.room_id) return { ok: false, reason: 'no-round' };
      if (r.row.status !== 'open') return { ok: false, reason: 'round-closed' };
      const mine = guesses.filter((x) => x.round_id === roundId && x.player_id === p.id);
      if (mine.some((x) => x.verdict === 'right')) return { ok: false, reason: 'already-right' };
      if (mine.some((x) => x.verdict === null)) return { ok: false, reason: 'pending' };
      const live = r.row.live ?? {};
      // The host has paused the song (round row or live timing): no guesses until it resumes.
      if (r.row.paused_remaining_ms != null || typeof live.pausedAt === 'number') return { ok: false, reason: 'paused' };
      const liveStage = typeof live.stage === 'number' ? live.stage : 0;
      const stage = Math.max(0, Math.floor(g.stage ?? 0));
      if (g.perStage) {
        if (stage !== liveStage) return { ok: false, reason: 'wrong-stage' };
        if (mine.some((x) => x.stage === stage)) return { ok: false, reason: 'stage-done' };
      } else {
        if (!g.pass && mine.filter((x) => x.verdict !== 'pass').length >= g.maxTries) return { ok: false, reason: 'no-tries' };
        const last = mine[mine.length - 1];
        if (last && clock - Date.parse(last.created_at) < g.lockoutMs) return { ok: false, reason: 'locked-out' };
      }
      // No guessing blind: no answer before the song or clip has started (Nathan, 2026-12-10). A pass scores nothing, so it may come early.
      if (!g.pass && (typeof live.startAt !== 'number' || clock < live.startAt - CONFIG.guessing.earlyStartSlackMs)) return { ok: false, reason: 'not-started' };
      const startAt = typeof live.startAt === 'number' ? live.startAt : null;
      let elapsed: number | null = null;
      if (!g.pass) {
        const arrival = startAt === null ? Math.max(0, g.elapsedMs ?? 0) : Math.max(0, clock - startAt);
        const said = g.elapsedMs;
        elapsed = startAt === null ? arrival
          : said !== null && Number.isFinite(said) && said <= arrival && said >= arrival - CONFIG.guessing.maxReportedEarlyMs ? Math.round(said) : arrival;
      }
      const row: HostGuessRow = {
        id: uid(), round_id: roundId, room_id: p.room_id, player_id: p.id, try_no: mine.length + 1, stage,
        elapsed_ms: elapsed, verdict: g.pass ? 'pass' : null, points: 0, created_at: nowIso(),
        text: g.pass ? '' : (g.text ?? '').slice(0, 100),
      };
      guesses.push(row);
      emit(p.room_id, { table: 'guesses', event: 'INSERT', row: pub(row) });
      return { ok: true, guess: pub(row) };
    },

    async unlockAnswer(token, roundId) {
      const p = playerBySeat(token);
      if (!p) return { ok: false, reason: 'no-seat' };
      const r = rounds.get(roundId);
      if (!r || r.row.room_id !== p.room_id) return { ok: false, reason: 'no-round' };
      if (r.row.status !== 'open') return { ok: false, reason: 'round-closed' };
      const row = answers.find((x) => x.round_id === roundId && x.player_id === p.id);
      if (row) row.locked = false;
      // No event, like the real project: Supabase Realtime does not deliver a DELETE through a filtered subscription
      // (checked against the project). The host re-reads the locks every tick; phones catch up on their next re-read.
      const i = locks.findIndex((l) => l.round_id === roundId && l.player_id === p.id);
      if (i >= 0) locks.splice(i, 1);
      return { ok: true };
    },

    async renamePlayer(token, name, maxNameLength) {
      const p = playerBySeat(token);
      if (!p) return { ok: false, reason: 'no-seat' };
      if (rooms.get(p.room_id)?.row.status !== 'lobby') return { ok: false, reason: 'not-lobby' };
      // Same cleaning and key as join_room / the generated name_key column.
      const clean = name.trim().replace(/\s+/g, ' ');
      const key = clean.toLowerCase();
      if (key === '') return { ok: false, reason: 'empty' };
      if (key.length > Math.min(maxNameLength, 20)) return { ok: false, reason: 'too-long' };
      const keyOf = (n: string) => n.trim().replace(/\s+/g, ' ').toLowerCase();
      if (key !== keyOf(p.name) && roomPlayers(p.room_id).some((x) => x.id !== p.id && keyOf(x.name) === key)) {
        return { ok: false, reason: 'taken' }; // connected or not: an away seat keeps its name
      }
      if (clean !== p.name) setPlayer(p, { name: clean });
      return { ok: true, name: clean };
    },

    async hostGetState(roomId, token): Promise<HostState> {
      const room = host(roomId, token);
      const r = latest(roomId);
      const game = room.row.game_no;
      const here = history.filter((h) => h.roomId === roomId && h.game === game).map((h) => h.songId);
      const earlier = history.filter((h) => h.roomId !== roomId || h.game !== game).map((h) => h.songId);
      return clone({
        room: room.row,
        players: roomPlayers(roomId),
        round: r ? { ...r.row, song_id: r.songId } : null,
        answers: r ? answers.filter((a) => a.round_id === r.row.id) : [],
        locked_player_ids: r ? locks.filter((l) => l.round_id === r.row.id).map((l) => l.player_id) : [],
        played_this_game: [...new Set(here)],
        played_earlier: [...new Set(earlier)],
      });
    },
    async hostGetAnswers(roomId, token, roundId) {
      host(roomId, token);
      const r = rounds.get(roundId);
      return r && r.row.room_id === roomId ? clone(answers.filter((a) => a.round_id === roundId)) : [];
    },
    async hostUpdateRoom(roomId, token, patch) {
      const room = host(roomId, token);
      if (patch.mode) room.row.mode = patch.mode;
      if (patch.status) room.row.status = patch.status;
      if (patch.settings) room.row.settings = { ...room.row.settings, ...clone(patch.settings) };
      touch(room);
      return clone(room.row);
    },
    async hostStartRound(roomId, token, a) {
      const room = host(roomId, token);
      for (const r of roomRounds(roomId)) {
        if (r.row.status === 'open' || r.row.status === 'closed') {
          r.row.status = 'skipped';
          emit(roomId, { table: 'rounds', event: 'UPDATE', row: clone(r.row) });
        }
      }
      room.row.round_no += 1;
      room.row.status = 'playing';
      touch(room);
      const row: RoundRow = {
        id: uid(), room_id: roomId, game_no: room.row.game_no, round_no: room.row.round_no, kind: a.kind ?? 'normal',
        status: 'open', started_at: nowIso(), ends_at: new Date(clock + (a.seconds ?? 40) * 1000).toISOString(), reveal: null,
        paused_remaining_ms: null, live: null,
        clip_url: a.clipUrl && a.clipUrl.startsWith('https://') && a.clipUrl.length <= 500 ? a.clipUrl : null, // as in host_start_round
      };
      rounds.set(row.id, { row, songId: a.songId });
      history.push({ songId: a.songId, roomId, game: room.row.game_no });
      emit(roomId, { table: 'rounds', event: 'INSERT', row: clone(row) });
      return clone({ ...row, song_id: a.songId });
    },
    async hostPauseRound(roomId, token, roundId, paused) {
      const room = host(roomId, token);
      const r = rounds.get(roundId);
      if (!r || r.row.room_id !== roomId || r.row.status !== 'open') return null;
      const held = r.row.paused_remaining_ms ?? null;
      if (paused && held === null) {
        const end = r.row.ends_at ? Date.parse(r.row.ends_at) : clock;
        r.row.paused_remaining_ms = Math.max(0, Math.floor(end - clock));
        r.row.ends_at = null;
        emit(roomId, { table: 'rounds', event: 'UPDATE', row: clone(r.row) });
      } else if (!paused && held !== null) {
        r.row.ends_at = new Date(clock + held).toISOString();
        r.row.paused_remaining_ms = null;
        emit(roomId, { table: 'rounds', event: 'UPDATE', row: clone(r.row) });
      }
      touch(room);
      return clone(r.row);
    },
    async hostCloseRound(roomId, token, roundId, status = 'closed') {
      const room = host(roomId, token);
      const r = rounds.get(roundId);
      touch(room);
      if (!r || r.row.room_id !== roomId || (r.row.status !== 'open' && r.row.status !== 'closed')) return null;
      r.row.status = status;
      emit(roomId, { table: 'rounds', event: 'UPDATE', row: clone(r.row) });
      return clone(r.row);
    },
    async hostRevealRound(roomId, token, roundId, reveal, list) {
      const room = host(roomId, token);
      const r = rounds.get(roundId);
      if (!r || r.row.room_id !== roomId || r.row.status === 'skipped') throw new Error('no_such_round');
      r.row.status = 'revealed';
      r.row.reveal = clone(reveal);
      applyPlayers(roomId, list);
      emit(roomId, { table: 'rounds', event: 'UPDATE', row: clone(r.row) });
      touch(room);
      return clone(r.row);
    },
    async hostUpdatePlayers(roomId, token, list) { const room = host(roomId, token); applyPlayers(roomId, list); touch(room); },
    async hostGetGuesses(roomId, token, roundId) {
      host(roomId, token);
      return clone(guesses.filter((g) => g.round_id === roundId && g.room_id === roomId));
    },
    async hostMarkGuess(roomId, token, guessId, verdict, points) {
      host(roomId, token);
      const g = guesses.find((x) => x.id === guessId && x.room_id === roomId);
      if (!g) return null;
      g.verdict = verdict;
      g.points = Math.max(0, Math.round(points));
      emit(roomId, { table: 'guesses', event: 'UPDATE', row: pub(g) });
      return pub(g);
    },
    async hostSetLive(roomId, token, roundId, live) {
      host(roomId, token);
      const r = rounds.get(roundId);
      if (!r || r.row.room_id !== roomId) return null;
      r.row.live = clone(live);
      emit(roomId, { table: 'rounds', event: 'UPDATE', row: clone(r.row) });
      return clone(r.row);
    },
    async hostSetOverride(roomId, token, roundId, playerId, value) {
      host(roomId, token);
      const r = rounds.get(roundId);
      const a = answers.find((x) => x.round_id === roundId && x.player_id === playerId);
      if (!a || !r || r.row.room_id !== roomId) return false;
      a.artist_override = value;
      return true;
    },
    async hostSetConnected(roomId, token, ids) {
      host(roomId, token);
      for (const p of roomPlayers(roomId)) {
        const here = ids.includes(p.id);
        if (here && !p.connected && clock - (seats.get(p.id)?.lastSeen ?? 0) < 600_000) setPlayer(p, { connected: true });
        else if (!here && p.connected && clock - (seats.get(p.id)?.lastSeen ?? 0) > PRESENCE_GRACE_MS) setPlayer(p, { connected: false });
      }
    },
    async hostKickPlayer(roomId, token, playerId) {
      host(roomId, token);
      const p = players.get(playerId);
      if (!p || p.room_id !== roomId) return;
      players.delete(playerId); seats.delete(playerId);
      for (let i = locks.length - 1; i >= 0; i--) if (locks[i].player_id === playerId) locks.splice(i, 1);
      for (let i = answers.length - 1; i >= 0; i--) if (answers[i].player_id === playerId) answers.splice(i, 1);
      for (let i = guesses.length - 1; i >= 0; i--) if (guesses[i].player_id === playerId) guesses.splice(i, 1);
      emit(roomId, { table: 'players', event: 'DELETE', row: clone(p) });
    },
    async hostResetPlayed(roomId, token) {
      const room = host(roomId, token);
      const keep = history.filter((h) => h.roomId === roomId && h.game === room.row.game_no);
      const removed = history.length - keep.length;
      history.splice(0, history.length, ...keep);
      return removed;
    },
    async hostNewGame(roomId, token) {
      const room = host(roomId, token);
      // A new game leaves no results behind: rounds (with their answers and locks) go, result keys leave the settings.
      for (const r of roomRounds(roomId)) {
        rounds.delete(r.row.id);
        for (let i = answers.length - 1; i >= 0; i--) if (answers[i].round_id === r.row.id) answers.splice(i, 1);
        for (let i = locks.length - 1; i >= 0; i--) if (locks[i].round_id === r.row.id) locks.splice(i, 1);
        for (let i = guesses.length - 1; i >= 0; i--) if (guesses[i].round_id === r.row.id) guesses.splice(i, 1);
        emit(roomId, { table: 'rounds', event: 'DELETE', row: clone(r.row) });
      }
      for (const k of ['roundsPlayed', 'suddenDeath', 'winnerId', 'decidedBy']) delete room.row.settings[k];
      room.row.game_no += 1; room.row.round_no = 0; room.row.status = 'lobby';
      for (const p of roomPlayers(roomId)) setPlayer(p, { score: 0, artist_hits: 0, timeline: [] });
      touch(room);
      return clone(room.row);
    },
    async hostDeleteRoom(roomId, token, keep = false) {
      host(roomId, token);
      if (!keep) {
        for (let i = history.length - 1; i >= 0; i--) if (history[i].roomId === roomId) history.splice(i, 1);
      }
      for (const r of roomRounds(roomId)) rounds.delete(r.row.id);
      for (const p of roomPlayers(roomId)) { players.delete(p.id); seats.delete(p.id); }
      for (let i = locks.length - 1; i >= 0; i--) if (locks[i].room_id === roomId) locks.splice(i, 1);
      for (let i = guesses.length - 1; i >= 0; i--) if (guesses[i].room_id === roomId) guesses.splice(i, 1);
      const gone = rooms.get(roomId);
      rooms.delete(roomId);
      if (gone) emit(roomId, { table: 'rooms', event: 'DELETE', row: clone(gone.row) });
    },
  };
  return api;
}
