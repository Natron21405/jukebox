import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { Backend } from './backend';
import type { AnswerRow, Change, GuessRaw, GuessRow, HostGuessRow, HostState, JoinRaw, LockRow, MyState, PlayerRow, RenameRaw, RoomRow, RoundRow, SubmitRaw, UnlockRaw } from './types';

/** Backend over a real Supabase project: reads are plain selects, writes are RPC calls (see supabase/migrations). */
/** Presence key prefix for the host screen (player keys are their uuids). */
const HOST_KEY = 'host-';

export function createSupabaseBackend(sb: SupabaseClient): Backend {
  const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as T;
  };
  const rows = async <T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<T> => {
    const { data, error } = await q;
    if (error) throw new Error(`${what}: ${error.message}`);
    return data as T;
  };

  /** `onReady` runs on every (re)join: supabase-js rejoins a channel by itself after a dropped connection. */
  const channelReady = (ch: RealtimeChannel, what: string, onReady?: () => void) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${what}: subscribe timeout`)), 15000);
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED') { clearTimeout(t); onReady?.(); resolve(); }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') { clearTimeout(t); reject(new Error(`${what}: ${status}`)); }
      });
    });
  /**
   * Presence belongs to one connection and supabase-js does not announce it again after a reconnect, so without the
   * track() on every rejoin, one wifi blip makes a phone (or the host) look gone for the rest of the game.
   */
  const announce = (ch: RealtimeChannel, payload: Record<string, unknown>) => () => { void ch.track({ ...payload, at: Date.now() }).catch(() => undefined); };
  const closer = (ch: RealtimeChannel) => async () => { await sb.removeChannel(ch); };

  return {
    createRoom: (mode, settings) => rpc('create_room', { p_mode: mode, p_settings: settings }),

    async getRoomByCode(code) {
      const d = await rows<RoomRow[]>(sb.from('rooms').select('*').eq('code', code.trim().toUpperCase()).limit(1), 'getRoomByCode');
      return d[0] ?? null;
    },
    async getRoom(id) {
      const d = await rows<RoomRow[]>(sb.from('rooms').select('*').eq('id', id).limit(1), 'getRoom');
      return d[0] ?? null;
    },
    getPlayers: (roomId) => rows<PlayerRow[]>(sb.from('players').select('*').eq('room_id', roomId).order('joined_at'), 'getPlayers'),
    async getLatestRound(roomId) {
      const d = await rows<RoundRow[]>(
        sb.from('rounds').select('*').eq('room_id', roomId).order('game_no', { ascending: false }).order('round_no', { ascending: false }).limit(1),
        'getLatestRound',
      );
      return d[0] ?? null;
    },
    getRounds: (roomId, gameNo) => rows<RoundRow[]>(
      sb.from('rounds').select('*').eq('room_id', roomId).eq('game_no', gameNo).order('round_no', { ascending: true }),
      'getRounds',
    ),
    getLocks: (roundId) => rows<LockRow[]>(sb.from('round_locks').select('*').eq('round_id', roundId), 'getLocks'),
    getGuesses: (roundId) => rows<GuessRow[]>(
      sb.from('guesses').select('*').eq('round_id', roundId).order('created_at', { ascending: true }), 'getGuesses',
    ),
    async serverNow() { return Number(await rpc<number | string>('server_now', {})); },

    async subscribe(roomId, onChange) {
      const ch = sb.channel(`db:${roomId}:${Math.random().toString(36).slice(2, 8)}`);
      const on = (table: Change['table'], filter: string) =>
        ch.on('postgres_changes', { event: '*', schema: 'public', table, filter }, (p) => {
          const row = (p.eventType === 'DELETE' ? p.old : p.new) as never;
          onChange({ table, event: p.eventType, row } as Change);
        });
      on('rooms', `id=eq.${roomId}`);
      on('players', `room_id=eq.${roomId}`);
      on('rounds', `room_id=eq.${roomId}`);
      on('round_locks', `room_id=eq.${roomId}`);
      on('guesses', `room_id=eq.${roomId}`);
      try { await channelReady(ch, 'subscribe'); } catch (e) { await sb.removeChannel(ch).catch(() => undefined); throw e; }
      return closer(ch);
    },

    async trackPresence(code, playerId, onHost) {
      const ch = sb.channel(`presence:${code.toUpperCase()}`, { config: { presence: { key: playerId } } });
      const hostHere = () => Object.keys(ch.presenceState()).some((k) => k.startsWith(HOST_KEY));
      if (onHost) ch.on('presence', { event: 'sync' }, () => onHost(hostHere()));
      // A slow or failed first join is not fatal: supabase-js keeps trying, and the heartbeat keeps the seat meanwhile.
      await channelReady(ch, 'trackPresence', announce(ch, {})).catch(() => undefined);
      return closer(ch);
    },
    async watchPresence(code, onPresent) {
      const ch = sb.channel(`presence:${code.toUpperCase()}`, { config: { presence: { key: `${HOST_KEY}${Math.random().toString(36).slice(2, 8)}` } } });
      // The host is present too (phones watch for it), so its own key is left out of the player list.
      const players = () => Object.keys(ch.presenceState()).filter((k) => !k.startsWith(HOST_KEY));
      ch.on('presence', { event: 'sync' }, () => onPresent(players()));
      await channelReady(ch, 'watchPresence', announce(ch, { host: true }));
      onPresent(players());
      return closer(ch);
    },

    joinRoom: (a) =>
      rpc<JoinRaw>('join_room', {
        p_code: a.code, p_name: a.name, p_seat_token: a.seatToken ?? null,
        p_max_players: a.maxPlayers, p_max_name: a.maxNameLength,
      }),
    seatPing: (token, connected) => rpc('seat_ping', { p_seat_token: token, p_connected: connected }),
    getMyState: (token) => rpc<MyState | null>('get_my_state', { p_seat_token: token }),
    submitAnswer: (token, roundId, a) =>
      rpc<SubmitRaw>('submit_answer', {
        p_seat_token: token, p_round: roundId, p_slot: a.slot ?? null, p_year: a.year ?? null,
        p_artist: a.artist ?? '', p_lock: a.lock ?? false,
      }),
    submitGuess: (token, roundId, g) =>
      rpc<GuessRaw>('submit_guess', {
        p_seat_token: token, p_round: roundId, p_text: g.text ?? '', p_elapsed_ms: g.elapsedMs ?? null, p_stage: g.stage ?? 0,
        p_pass: g.pass ?? false, p_max_tries: g.maxTries, p_lockout_ms: g.lockoutMs, p_per_stage: g.perStage,
      }),
    unlockAnswer: (token, roundId) => rpc<UnlockRaw>('unlock_answer', { p_seat_token: token, p_round: roundId }),
    renamePlayer: (token, name, max) => rpc<RenameRaw>('rename_player', { p_seat_token: token, p_name: name, p_max_name: max }),

    hostGetState: (room, token) => rpc<HostState>('host_get_state', { p_room: room, p_token: token }),
    hostGetAnswers: (room, token, round) => rpc<AnswerRow[]>('host_get_answers', { p_room: room, p_token: token, p_round: round }),
    hostUpdateRoom: (room, token, patch) =>
      rpc<RoomRow>('host_update_room', { p_room: room, p_token: token, p_mode: patch.mode ?? null, p_status: patch.status ?? null, p_settings: patch.settings ?? null }),
    hostStartRound: (room, token, a) =>
      // p_clip_url only when the sound is on the phones, so host-screen games also work against a database without it.
      rpc('host_start_round', {
        p_room: room, p_token: token, p_song_id: a.songId, p_kind: a.kind ?? 'normal', p_seconds: a.seconds ?? 40,
        ...(a.clipUrl ? { p_clip_url: a.clipUrl } : {}),
      }),
    hostPauseRound: (room, token, round, paused) =>
      rpc('host_pause_round', { p_room: room, p_token: token, p_round: round, p_paused: paused }),
    hostCloseRound: (room, token, round, status = 'closed') =>
      rpc('host_close_round', { p_room: room, p_token: token, p_round: round, p_status: status }),
    hostRevealRound: (room, token, round, reveal, players) =>
      rpc('host_reveal_round', { p_room: room, p_token: token, p_round: round, p_reveal: reveal, p_players: players ?? null }),
    async hostUpdatePlayers(room, token, players) { await rpc('host_update_players', { p_room: room, p_token: token, p_players: players }); },
    hostGetGuesses: (room, token, round) => rpc<HostGuessRow[]>('host_get_guesses', { p_room: room, p_token: token, p_round: round }),
    hostMarkGuess: (room, token, guess, verdict, points) =>
      rpc<GuessRow | null>('host_mark_guess', { p_room: room, p_token: token, p_guess: guess, p_verdict: verdict, p_points: points }),
    hostSetLive: (room, token, round, live) =>
      rpc<RoundRow | null>('host_set_live', { p_room: room, p_token: token, p_round: round, p_live: live }),
    hostSetOverride: (room, token, round, player, value) =>
      rpc('host_set_override', { p_room: room, p_token: token, p_round: round, p_player: player, p_value: value }),
    async hostSetConnected(room, token, ids) { await rpc('host_set_connected', { p_room: room, p_token: token, p_connected_ids: ids }); },
    async hostKickPlayer(room, token, player) { await rpc('host_kick_player', { p_room: room, p_token: token, p_player: player }); },
    hostResetPlayed: (room, token) => rpc('host_reset_played', { p_room: room, p_token: token }),
    hostNewGame: (room, token) => rpc('host_new_game', { p_room: room, p_token: token }),
    async hostDeleteRoom(room, token, keep = false) { await rpc('host_delete_room', { p_room: room, p_token: token, p_keep_history: keep }); },
  };
}
