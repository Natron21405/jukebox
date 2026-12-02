-- Sound on the phones (setup screen "Sound: Phones").
-- When the room's sound is set to Phones, the host passes the clip's streaming address (Apple's preview URL, never a
-- copy) as it starts a round. It goes on the public rounds row so every phone can stream it through Realtime, like the
-- timer. It is never the title, artist or year; those still stay in round_secrets until the reveal. Null when the host
-- screen plays the sound (the default), so nothing changes for those games.
alter table public.rounds add column if not exists clip_url text
  check (clip_url is null or (clip_url like 'https://%' and char_length(clip_url) <= 500));

-- Same function with one more optional argument. The old 5-argument version is dropped so PostgREST never sees two
-- candidates; calls without p_clip_url (the live site before this change) still match through the default.
drop function if exists public.host_start_round(uuid, text, text, text, int);

create or replace function public.host_start_round(
  p_room uuid, p_token text, p_song_id text, p_kind text default 'normal', p_seconds int default 40, p_clip_url text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_room public.rooms;
  v_round public.rounds;
  v_clip text := case when p_clip_url like 'https://%' and char_length(p_clip_url) <= 500 then p_clip_url end;
begin
  perform private.assert_host(p_room, p_token);
  -- Anything still open or closed-but-unrevealed is abandoned.
  update public.rounds set status = 'skipped' where room_id = p_room and status in ('open', 'closed');
  update public.rooms set round_no = round_no + 1, status = 'playing', updated_at = now()
    where id = p_room returning * into v_room;
  insert into public.rounds (room_id, game_no, round_no, kind, ends_at, clip_url)
  values (p_room, v_room.game_no, v_room.round_no, coalesce(p_kind, 'normal'),
          now() + make_interval(secs => greatest(coalesce(p_seconds, 40), 1)), v_clip)
  returning * into v_round;
  insert into public.round_secrets (round_id, song_id) values (v_round.id, p_song_id);
  insert into public.play_history (song_id, room_id, game_no) values (p_song_id, p_room, v_room.game_no);
  return to_jsonb(v_round) || jsonb_build_object('song_id', p_song_id);
end $$;

revoke all on function public.host_start_round(uuid, text, text, text, int, text) from public;
grant execute on function public.host_start_round(uuid, text, text, text, int, text) to anon, authenticated;
