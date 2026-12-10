-- Blitz and Snippet (the speed games). Additive only: the live site keeps working before and after this runs, so it
-- can be applied before the new frontend is deployed.
--   * rooms.mode accepts 'blitz' and 'snippet'.
--   * rounds.live: the round's public live timing written by the host (server-clock ms; never song details).
--   * guesses: one row per typed guess (public, WITHOUT the text) so phones see their verdict and the host sees who has
--     it; the text sits in guess_texts, which anon cannot read.
--   * server_now() for clock sync, submit_guess for phones, host_get_guesses / host_mark_guess / host_set_live for the host.

alter table public.rooms drop constraint if exists rooms_mode_check;
alter table public.rooms add constraint rooms_mode_check check (mode in ('timeline', 'closest_year', 'blitz', 'snippet'));

alter table public.rounds add column if not exists live jsonb;

create table if not exists public.guesses (
  id         uuid primary key default gen_random_uuid(),
  round_id   uuid not null references public.rounds (id) on delete cascade,
  room_id    uuid not null references public.rooms (id) on delete cascade,
  player_id  uuid not null references public.players (id) on delete cascade,
  try_no     int  not null check (try_no >= 1),
  stage      int  not null default 0 check (stage between 0 and 20),
  elapsed_ms int  check (elapsed_ms is null or elapsed_ms >= 0),
  verdict    text check (verdict is null or verdict in ('right', 'wrong', 'pass')),
  points     int  not null default 0 check (points >= 0),
  created_at timestamptz not null default clock_timestamp(),
  unique (round_id, player_id, try_no)
);
create index if not exists guesses_round_idx on public.guesses (round_id);
create index if not exists guesses_room_idx on public.guesses (room_id);

create table if not exists public.guess_texts (
  guess_id uuid primary key references public.guesses (id) on delete cascade,
  text     text not null default '' check (char_length(text) <= 100)
);

grant select on public.guesses to anon, authenticated;
alter table public.guesses     enable row level security;
alter table public.guess_texts enable row level security;
drop policy if exists guesses_read on public.guesses;
create policy guesses_read on public.guesses for select to anon, authenticated using (true);
drop policy if exists deny_all on public.guess_texts;
create policy deny_all on public.guess_texts for all to anon, authenticated using (false) with check (false);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'guesses'
  ) then
    alter publication supabase_realtime add table public.guesses;
  end if;
end $$;

-- ---------------------------------------------------------------- clock sync
-- Epoch milliseconds. clock_timestamp() (not now()) so repeated calls in one session move.
create or replace function public.server_now()
returns bigint language sql volatile set search_path = '' as $$
  select (extract(epoch from clock_timestamp()) * 1000)::bigint
$$;
revoke all on function public.server_now() from public;
grant execute on function public.server_now() to anon, authenticated;

-- ---------------------------------------------------------------- phones
-- One typed guess, or a Snippet pass. Mirrors submitGuess in app/src/net/fakeBackend.ts.
-- The rules come from the app's CONFIG (like p_max_players in join_room): p_max_tries and p_lockout_ms for Blitz,
-- p_per_stage for Snippet (one guess per clip, only on the round's current clip).
-- Answer time: the phone reports its own; it is accepted only if it is at most 3000 ms (CONFIG.guessing.maxReportedEarlyMs)
-- shorter than the time measured here from rounds.live.startAt, otherwise the measured time is used.
create or replace function public.submit_guess(
  p_seat_token text, p_round uuid, p_text text default '', p_elapsed_ms int default null, p_stage int default 0,
  p_pass boolean default false, p_max_tries int default 2, p_lockout_ms int default 3000, p_per_stage boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_player public.players;
  v_round public.rounds;
  v_stage int := greatest(coalesce(p_stage, 0), 0);
  v_live_stage int;
  v_start bigint;
  v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_arrival int;
  v_elapsed int;
  v_tries int;
  v_last timestamptz;
  v_guess public.guesses;
begin
  select p.* into v_player
  from public.players p join public.player_secrets s on s.player_id = p.id
  where s.seat_token = p_seat_token;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no-seat'); end if;

  -- Lock the round row so two quick taps from one phone cannot both pass the checks below.
  select * into v_round from public.rounds where id = p_round and room_id = v_player.room_id for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no-round'); end if;
  if v_round.status <> 'open' then return jsonb_build_object('ok', false, 'reason', 'round-closed'); end if;
  -- The host has paused the song (the round row, or pausedAt in its live timing): no guesses until it resumes.
  if v_round.paused_remaining_ms is not null or (v_round.live ? 'pausedAt') then
    return jsonb_build_object('ok', false, 'reason', 'paused');
  end if;

  if exists (select 1 from public.guesses where round_id = p_round and player_id = v_player.id and verdict = 'right') then
    return jsonb_build_object('ok', false, 'reason', 'already-right');
  end if;
  if exists (select 1 from public.guesses where round_id = p_round and player_id = v_player.id and verdict is null) then
    return jsonb_build_object('ok', false, 'reason', 'pending');
  end if;

  v_live_stage := coalesce((v_round.live ->> 'stage')::int, 0);
  if coalesce(p_per_stage, false) then
    if v_stage <> v_live_stage then return jsonb_build_object('ok', false, 'reason', 'wrong-stage'); end if;
    if exists (select 1 from public.guesses where round_id = p_round and player_id = v_player.id and stage = v_stage) then
      return jsonb_build_object('ok', false, 'reason', 'stage-done');
    end if;
  else
    select count(*) filter (where verdict is distinct from 'pass'), max(created_at) into v_tries, v_last
      from public.guesses where round_id = p_round and player_id = v_player.id;
    if not coalesce(p_pass, false) and v_tries >= coalesce(p_max_tries, 2) then
      return jsonb_build_object('ok', false, 'reason', 'no-tries');
    end if;
    if v_last is not null and clock_timestamp() - v_last < make_interval(secs => coalesce(p_lockout_ms, 3000) / 1000.0) then
      return jsonb_build_object('ok', false, 'reason', 'locked-out');
    end if;
  end if;

  -- No guessing blind: no answer before the song or clip has started (300 ms = CONFIG.guessing.earlyStartSlackMs).
  -- A pass scores nothing, so it may come early.
  if not coalesce(p_pass, false) and (nullif(v_round.live ->> 'startAt', '') is null
     or v_now < nullif(v_round.live ->> 'startAt', '')::numeric::bigint - 300) then
    return jsonb_build_object('ok', false, 'reason', 'not-started');
  end if;

  if not coalesce(p_pass, false) then
    v_start := nullif(v_round.live ->> 'startAt', '')::numeric::bigint;
    if v_start is null then
      v_elapsed := greatest(coalesce(p_elapsed_ms, 0), 0);
    else
      v_arrival := greatest(v_now - v_start, 0)::int;
      v_elapsed := case when p_elapsed_ms is not null and p_elapsed_ms <= v_arrival and p_elapsed_ms >= v_arrival - 3000
                        then p_elapsed_ms else v_arrival end;
    end if;
  end if;

  insert into public.guesses (round_id, room_id, player_id, try_no, stage, elapsed_ms, verdict)
  values (p_round, v_player.room_id, v_player.id,
          (select coalesce(max(try_no), 0) + 1 from public.guesses where round_id = p_round and player_id = v_player.id),
          v_stage, v_elapsed, case when coalesce(p_pass, false) then 'pass' end)
  returning * into v_guess;
  insert into public.guess_texts (guess_id, text)
  values (v_guess.id, case when coalesce(p_pass, false) then '' else left(coalesce(p_text, ''), 100) end);
  return jsonb_build_object('ok', true, 'guess', to_jsonb(v_guess));
end $$;
revoke all on function public.submit_guess(text, uuid, text, int, int, boolean, int, int, boolean) from public;
grant execute on function public.submit_guess(text, uuid, text, int, int, boolean, int, int, boolean) to anon, authenticated;

-- ---------------------------------------------------------------- host
create or replace function public.host_get_guesses(p_room uuid, p_token text, p_round uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_host(p_room, p_token);
  return coalesce((
    select jsonb_agg(to_jsonb(g) || jsonb_build_object('text', coalesce(t.text, '')) order by g.created_at)
    from public.guesses g left join public.guess_texts t on t.guess_id = g.id
    where g.round_id = p_round and g.room_id = p_room), '[]'::jsonb);
end $$;
revoke all on function public.host_get_guesses(uuid, text, uuid) from public;
grant execute on function public.host_get_guesses(uuid, text, uuid) to anon, authenticated;

-- The host's verdict (right/wrong, or null to un-check) and the points it scored. Also used for Count it / Reject later.
create or replace function public.host_mark_guess(p_room uuid, p_token text, p_guess uuid, p_verdict text, p_points int default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_guess public.guesses;
begin
  perform private.assert_host(p_room, p_token);
  if p_verdict is not null and p_verdict not in ('right', 'wrong', 'pass') then raise exception 'bad_verdict'; end if;
  update public.guesses set verdict = p_verdict, points = greatest(coalesce(p_points, 0), 0)
   where id = p_guess and room_id = p_room returning * into v_guess;
  return case when v_guess.id is null then null else to_jsonb(v_guess) end;
end $$;
revoke all on function public.host_mark_guess(uuid, text, uuid, text, int) from public;
grant execute on function public.host_mark_guess(uuid, text, uuid, text, int) to anon, authenticated;

create or replace function public.host_set_live(p_room uuid, p_token text, p_round uuid, p_live jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_round public.rounds;
begin
  perform private.assert_host(p_room, p_token);
  update public.rounds set live = p_live where id = p_round and room_id = p_room returning * into v_round;
  return case when v_round.id is null then null else to_jsonb(v_round) end;
end $$;
revoke all on function public.host_set_live(uuid, text, uuid, jsonb) from public;
grant execute on function public.host_set_live(uuid, text, uuid, jsonb) to anon, authenticated;
