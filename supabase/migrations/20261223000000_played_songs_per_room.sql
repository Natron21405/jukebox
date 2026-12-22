-- Played songs stop being shared by every host in the world.
-- Before: host_get_state returned every song any room had ever played as `played_earlier`. All hosts used up one list,
-- one host's "Reset played songs" cleared it for everybody, and the host screen, which reads this every second,
-- downloaded a list that grew with every game anywhere.
-- Now the database only remembers a room's own games. Songs from a host's earlier rooms are remembered in that host's
-- browser (playedStore in app/src/net/storage.ts).
-- Safe to run before the new site is deployed: the old site gets a shorter list and may repeat songs between rooms.
-- The old shared list is wiped (Nathan, 2026-12-22), so every song is back in the pool for everyone.

create or replace function public.host_get_state(p_room uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_room public.rooms;
  v_round public.rounds;
  v_song text;
begin
  perform private.assert_host(p_room, p_token);
  select * into v_room from public.rooms where id = p_room;
  v_round := private.latest_round(p_room);
  if v_round.id is not null then
    select song_id into v_song from public.round_secrets where round_id = v_round.id;
  end if;
  return jsonb_build_object(
    'room', to_jsonb(v_room),
    'players', coalesce((select jsonb_agg(to_jsonb(p) order by p.joined_at) from public.players p where p.room_id = p_room), '[]'::jsonb),
    'round', case when v_round.id is null then null else to_jsonb(v_round) || jsonb_build_object('song_id', v_song) end,
    'answers', case when v_round.id is null then '[]'::jsonb else coalesce(
      (select jsonb_agg(to_jsonb(a) - 'id') from public.answers a where a.round_id = v_round.id), '[]'::jsonb) end,
    'locked_player_ids', case when v_round.id is null then '[]'::jsonb else coalesce(
      (select jsonb_agg(l.player_id) from public.round_locks l where l.round_id = v_round.id), '[]'::jsonb) end,
    'played_this_game', coalesce((select jsonb_agg(distinct h.song_id) from public.play_history h
      where h.room_id = p_room and h.game_no = v_room.game_no), '[]'::jsonb),
    'played_earlier', coalesce((select jsonb_agg(distinct h.song_id) from public.play_history h
      where h.room_id = p_room and h.game_no is distinct from v_room.game_no), '[]'::jsonb)
  );
end $$;

-- "Reset played songs": forgets this room's earlier games only, never another room's.
create or replace function public.host_reset_played(p_room uuid, p_token text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_game int; v_n int;
begin
  perform private.assert_host(p_room, p_token);
  select game_no into v_game from public.rooms where id = p_room;
  delete from public.play_history where room_id = p_room and game_no is distinct from v_game;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- A room's history has no use once the room is gone, so it goes with the room (it used to stay, with room_id null).
-- p_keep_history is still accepted because the site sends it, but no longer does anything.
alter table public.play_history drop constraint if exists play_history_room_id_fkey;
alter table public.play_history add constraint play_history_room_id_fkey
  foreign key (room_id) references public.rooms (id) on delete cascade;

-- What is left of the shared list: songs from rooms that no longer exist. Open rooms keep their own games.
delete from public.play_history where room_id is null;
