-- Host pause (design refresh, feature D).
-- A paused round keeps the time it had left in paused_remaining_ms and has no ends_at, so nothing times out while it is
-- paused. Resume sets ends_at = now() + the time that was left and clears paused_remaining_ms. Both columns are on the
-- public rounds row, so phones see the frozen timer through Realtime like any other round change.
alter table public.rounds add column if not exists paused_remaining_ms int check (paused_remaining_ms is null or paused_remaining_ms >= 0);

create or replace function public.host_pause_round(p_room uuid, p_token text, p_round uuid, p_paused boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_round public.rounds;
begin
  perform private.assert_host(p_room, p_token);
  select * into v_round from public.rounds where id = p_round and room_id = p_room for update;
  if not found or v_round.status <> 'open' then return null; end if;

  if coalesce(p_paused, false) then
    if v_round.paused_remaining_ms is null then
      update public.rounds set
        paused_remaining_ms = greatest(0, floor(extract(epoch from (coalesce(ends_at, now()) - now())) * 1000))::int,
        ends_at = null
      where id = p_round returning * into v_round;
    end if;
  elsif v_round.paused_remaining_ms is not null then
    update public.rounds set
      ends_at = now() + make_interval(secs => v_round.paused_remaining_ms / 1000.0),
      paused_remaining_ms = null
    where id = p_round returning * into v_round;
  end if;

  update public.rooms set updated_at = now() where id = p_room;
  return to_jsonb(v_round);
end $$;

revoke all on function public.host_pause_round(uuid, text, uuid, boolean) from public;
grant execute on function public.host_pause_round(uuid, text, uuid, boolean) to anon, authenticated;
