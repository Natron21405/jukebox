-- Change name in the lobby (design refresh, feature F).
-- Only while the room is in the lobby. The name is cleaned exactly as join_room does it. A name held by another seat
-- in the room is taken whether that seat is connected or not (a disconnected seat keeps its name so its owner can
-- reclaim it). A change of capitals only is allowed and updates the display name. name_key is a generated column.
create or replace function public.rename_player(p_seat_token text, p_name text, p_max_name int default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_player public.players;
  v_status text;
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_key text := lower(v_name);
begin
  select p.* into v_player
  from public.players p join public.player_secrets s on s.player_id = p.id
  where s.seat_token = p_seat_token;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no-seat'); end if;

  select status into v_status from public.rooms where id = v_player.room_id;
  if v_status is distinct from 'lobby' then return jsonb_build_object('ok', false, 'reason', 'not-lobby'); end if;

  if v_key = '' then return jsonb_build_object('ok', false, 'reason', 'empty'); end if;
  if char_length(v_key) > least(coalesce(p_max_name, 20), 20) then return jsonb_build_object('ok', false, 'reason', 'too-long'); end if;

  if v_key = v_player.name_key then
    if v_name is distinct from v_player.name then
      update public.players set name = v_name where id = v_player.id;
    end if;
    return jsonb_build_object('ok', true, 'name', v_name);
  end if;

  if exists (select 1 from public.players where room_id = v_player.room_id and name_key = v_key and id <> v_player.id) then
    return jsonb_build_object('ok', false, 'reason', 'taken');
  end if;

  begin
    update public.players set name = v_name where id = v_player.id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'taken');  -- lost a race with the same name
  end;
  return jsonb_build_object('ok', true, 'name', v_name);
end $$;

revoke all on function public.rename_player(text, text, int) from public;
grant execute on function public.rename_player(text, text, int) to anon, authenticated;
