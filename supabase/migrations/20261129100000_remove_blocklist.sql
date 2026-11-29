-- Remove the song blocklist ("remove this song") feature entirely.
-- APPLY ONLY AFTER the matching frontend is deployed: the old frontend reads `blocked` from host_get_state.

-- host_get_state without the 'blocked' key (create or replace keeps the existing grants).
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
      where h.room_id is distinct from p_room or h.game_no is distinct from v_room.game_no), '[]'::jsonb)
  );
end $$;

-- host_delete_room no longer touches the blocklist.
create or replace function public.host_delete_room(p_room uuid, p_token text, p_keep_history boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_host(p_room, p_token);
  if not p_keep_history then
    delete from public.play_history where room_id = p_room;
  end if;
  delete from public.rooms where id = p_room;
end $$;

drop function if exists public.host_block_song(uuid, text, text);
drop function if exists public.host_unblock_song(uuid, text, text);
drop table if exists public.blocklist;
