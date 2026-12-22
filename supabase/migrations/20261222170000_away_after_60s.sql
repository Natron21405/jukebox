-- "Away" came too soon: a phone missing from the host's presence list was marked away once its last heartbeat was over
-- 10 s old, but phones only send one every 20 s. So any presence gap flipped a player who never left between away and
-- here. Now it takes 60 s of silence (three missed heartbeats, the same window as private.seat_is_live).
-- Leaving on purpose (seat_ping false) still shows at once.
create or replace function public.host_set_connected(p_room uuid, p_token text, p_connected_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_host(p_room, p_token);
  update public.players p set connected = true
    from public.player_secrets s
    where s.player_id = p.id and p.room_id = p_room and p.id = any(coalesce(p_connected_ids, '{}')) and not p.connected
      and s.last_seen > now() - interval '10 minutes';
  update public.players p set connected = false
    from public.player_secrets s
    where s.player_id = p.id and p.room_id = p_room and p.connected
      and not (p.id = any(coalesce(p_connected_ids, '{}')))
      and s.last_seen < now() - interval '60 seconds';
end $$;
