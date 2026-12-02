-- Change answer after locking in (design refresh, feature A).
-- While the round is open, a phone may take back its lock: the answer stays saved (it still counts at time-up) but is
-- no longer locked, and its round_locks row goes, so the host waits for this player again. Locking in again works as
-- before (submit_answer with p_lock). Once the round has closed the lock stays: {ok:false, reason:'round-closed'}.
create or replace function public.unlock_answer(p_seat_token text, p_round uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_player public.players;
  v_round public.rounds;
begin
  select p.* into v_player
  from public.players p join public.player_secrets s on s.player_id = p.id
  where s.seat_token = p_seat_token;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no-seat'); end if;

  select * into v_round from public.rounds where id = p_round and room_id = v_player.room_id;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no-round'); end if;
  if v_round.status <> 'open' then return jsonb_build_object('ok', false, 'reason', 'round-closed'); end if;

  update public.answers set locked = false, updated_at = now() where round_id = p_round and player_id = v_player.id;
  delete from public.round_locks where round_id = p_round and player_id = v_player.id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.unlock_answer(text, uuid) from public;
grant execute on function public.unlock_answer(text, uuid) to anon, authenticated;
