-- The Daily's page loads and song starts, straight from the database (2026-12-22). Supabase counts Edge Function calls
-- against the plan but not database calls, and a day's play was about 36 function calls. With this, only answers (and
-- rare things: joining, names, phone links, a clip that failed) still use the function. Additive: the function and the
-- old site keep working before and after, and the new site uses the function whenever these are missing or say `fallback`.
--   * daily_read:  the stored rows one player may see for one page. The phone runs the same shared rules over them
--     (app/src/net/daily/direct.ts), so scores and boards are worked out in one place only.
--   * daily_start: hands out the next song's clip and starts its clock (the plain cases of startHalf in play.ts).
-- Both check the player's secret code themselves. Nothing about a song leaves here before the player's go at it is over:
-- daily_read sends a song only once it is final or its time has run out, and daily_start sends only the clip.
-- The numbers below repeat CONFIG.daily; app/src/net/daily/direct.test.ts fails if they drift apart.

create or replace function public.daily_const(p_name text)
returns bigint language sql immutable set search_path = '' as $$
  select case p_name
    when 'songsPerHalf' then 5
    when 'blitzMs' then 30000
    when 'closestYearMs' then 40000
    when 'loadGraceMs' then 5000
    when 'retriesPerHalf' then 1
    when 'seenEveryMs' then 3600000
    when 'starterAwayDays' then 14
  end::bigint;
$$;

-- The player holding this secret code (null: none). Saves when they were last seen, at most every seenEveryMs.
create or replace function public.daily_player_of(p_token text)
returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
  if p_token is null or char_length(p_token) not between 16 and 64 then return null; end if;
  select t.player_id into v_id from public.daily_player_tokens t
    where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  update public.daily_players set seen_at = now()
    where id = v_id and seen_at <= now() - public.daily_const('seenEveryMs') * interval '1 millisecond';
  return v_id;
end $$;

-- One day as a player who has played `p_play` of it may see it: each song they are done with, null for every other one.
-- Null when the day is missing or one of its songs is gone.
create or replace function public.daily_day_seen(p_date date, p_play jsonb, p_now bigint)
returns jsonb language sql stable set search_path = '' as $$
  with d as (select * from public.daily_days where date = p_date),
  slots as (
    select h.key, h.half, h.limit_ms, x.id, x.ord - 1 as i
    from d cross join lateral (values
      ('blitz', 'blitz', public.daily_const('blitzMs'), d.blitz),
      ('closestYear', 'closest_year', public.daily_const('closestYearMs'), d.closest_year)
    ) h(key, half, limit_ms, ids) cross join lateral unnest(h.ids) with ordinality x(id, ord)
  ),
  shown as (
    select s.key, s.i, coalesce(g.data->>'previewUrl', '') <> '' as ok,
      case when mine.song->>'final' = 'true'
             or (jsonb_typeof(mine.song) = 'object' and not mine.song ? 'pausedMs'
                 and p_now - (mine.song->>'startedAt')::bigint > s.limit_ms + public.daily_const('loadGraceMs'))
        then jsonb_build_object('id', g.data->'id', 'title', g.data->'title', 'artists', g.data->'artists',
               'featuredArtists', coalesce(g.data->'featuredArtists', '[]'::jsonb), 'year', g.data->'year')
      end as song
    from slots s left join public.songs g on g.id = s.id
    cross join lateral (select p_play->s.half->'songs'->(s.i::int) as song) mine
  )
  select jsonb_build_object('date', d.date, 'number', d.number, 'counts', d.counts,
    'blitz', (select jsonb_agg(song order by i) from shown where key = 'blitz'),
    'closestYear', (select jsonb_agg(song order by i) from shown where key = 'closestYear'))
  from d where (select bool_and(ok) and count(*) = 2 * public.daily_const('songsPerHalf') from shown);
$$;

create or replace function public.daily_read(p_token text, p_what text, p_arg text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now    bigint := floor(extract(epoch from now()) * 1000);
  v_today  date := (now() at time zone 'America/Chicago')::date;
  v_me     uuid := public.daily_player_of(p_token);
  v_date   date;          -- the day asked about
  v_since  date;          -- summed-up days from here on...
  v_until  date;          -- ...to here
  v_who    uuid[];        -- whose summed-up days
  v_codes  text[] := '{}';
  v_day    jsonb;
  v_play   jsonb;
  v_played boolean := false;
  v_out    jsonb;
begin
  if p_what not in ('today', 'past-day', 'my-leagues', 'league-board', 'profile') then return jsonb_build_object('fallback', true); end if;
  v_out := jsonb_build_object('now', v_now, 'player', (
    select jsonb_build_object('id', p.id, 'name', p.name, 'stats', jsonb_build_object('days', p.days, 'total', p.total,
      'streak', p.streak, 'bestStreak', p.best_streak, 'lastDay', p.last_day, 'best', p.best, 'halves', p.halves))
    from public.daily_players p where p.id = v_me));

  if p_what in ('today', 'past-day') then
    v_date := case when p_what = 'today' then v_today else coalesce(p_arg::date, v_today - 1) end;
    if v_date > v_today then return v_out; end if;
    select r.play, r.blitz is not null or r.closest_year is not null into v_play, v_played
      from public.daily_results r where r.player_id = v_me and r.day = v_date;
    v_day := public.daily_day_seen(v_date, v_play, v_now);
    -- No Daily for today yet: the Edge Function makes the backup one.
    if p_what = 'today' and v_day is null then return jsonb_build_object('fallback', true); end if;
    v_out := v_out || jsonb_build_object('days', jsonb_build_array(v_day), 'plays', jsonb_build_array(jsonb_build_object('day', v_date, 'play', v_play)));
  end if;
  if v_me is null then return v_out; end if;

  if p_what = 'profile' then
    return v_out || jsonb_build_object(
      'days', (select coalesce(jsonb_agg(public.daily_day_seen(r.day, r.play, v_now)), '[]') from public.daily_results r
        join public.daily_players p on p.id = r.player_id
        where r.player_id = v_me and r.day::text in (p.best->'day'->>'date', p.best->'blitz'->>'date', p.best->'closestYear'->>'date')),
      'plays', (select coalesce(jsonb_agg(jsonb_build_object('day', r.day, 'play', r.play)), '[]') from public.daily_results r
        join public.daily_players p on p.id = r.player_id
        where r.player_id = v_me and r.day::text in (p.best->'day'->>'date', p.best->'blitz'->>'date', p.best->'closestYear'->>'date')),
      'results', public.daily_rows(array[v_me], v_today - 6, v_today),
      'uncounted', (select coalesce(jsonb_agg(d.date), '[]') from public.daily_days d where not d.counts and d.date <= v_today));
  end if;

  -- The rest is about leagues: only ones this player is in (a finished past day shows their places; an unplayed one none).
  if p_what = 'league-board' and not exists (select 1 from public.daily_league_members m where m.league_code = p_arg and m.player_id = v_me) then
    return v_out || jsonb_build_object('leagues', (select coalesce(jsonb_agg(jsonb_build_object('code', l.code)), '[]') from public.daily_leagues l where l.code = p_arg));
  end if;
  if p_what <> 'past-day' or v_played then
    select coalesce(array_agg(m.league_code), '{}') into v_codes from public.daily_league_members m
      where m.player_id = v_me and (p_what <> 'league-board' or m.league_code = p_arg);
  end if;
  -- A starter unseen for starterAwayDays hands the league to the longest-standing member seen since (checkStarter).
  if p_what in ('my-leagues', 'league-board') then
    update public.daily_leagues l set starter_id = n.player_id
    from public.daily_leagues old
    join public.daily_players s on s.id = old.starter_id
    cross join lateral (
      select m.player_id from public.daily_league_members m join public.daily_players p on p.id = m.player_id
      where m.league_code = old.code and m.player_id <> old.starter_id
        and p.seen_at >= now() - public.daily_const('starterAwayDays') * interval '1 day'
      order by m.joined_at limit 1
    ) n
    where l.code = old.code and old.code = any(v_codes)
      and s.seen_at < now() - public.daily_const('starterAwayDays') * interval '1 day';
  end if;

  select coalesce(array_agg(distinct m.player_id), '{}') into v_who from public.daily_league_members m where m.league_code = any(v_codes);
  v_since := case p_what when 'past-day' then v_date when 'league-board' then date_trunc('week', v_today::timestamp)::date else v_today end;
  v_until := case p_what when 'past-day' then v_date else v_today end;
  v_out := v_out || jsonb_build_object(
    'leagues', (select coalesce(jsonb_agg(jsonb_build_object('code', l.code, 'name', l.name, 'starterId', l.starter_id) order by m.joined_at, l.code), '[]')
      from public.daily_leagues l join public.daily_league_members m on m.league_code = l.code and m.player_id = v_me where l.code = any(v_codes)),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('leagueCode', m.league_code, 'playerId', m.player_id, 'name', m.name) order by m.joined_at, m.player_id), '[]')
      from public.daily_league_members m where m.league_code = any(v_codes)),
    'results', public.daily_rows(v_who, v_since, v_until));
  if p_what = 'league-board' then
    v_out := v_out || jsonb_build_object(
      'stats', (select coalesce(jsonb_agg(jsonb_build_object('playerId', p.id, 'days', p.days, 'total', p.total, 'streak', p.streak,
          'bestStreak', p.best_streak, 'lastDay', p.last_day, 'halves', p.halves, 'best', jsonb_build_object(
            'day', nullif(p.best->'day', 'null') - 'date'::text, 'blitz', nullif(p.best->'blitz', 'null') - 'date'::text, 'closestYear', nullif(p.best->'closestYear', 'null') - 'date'::text))), '[]')
        from public.daily_players p where p.id = any(v_who)),
      'uncounted', (select coalesce(jsonb_agg(d.date), '[]') from public.daily_days d where not d.counts and d.date <= v_today));
  end if;
  return v_out;
end $$;

-- Summed-up days (what boards rank by), never the plays themselves.
create or replace function public.daily_rows(p_players uuid[], p_since date, p_until date)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('playerId', r.player_id, 'day', r.day, 'blitz', r.blitz, 'closestYear', r.closest_year,
    'total', r.total, 'yearsOff', r.years_off, 'blitzMs', r.blitz_ms, 'named', r.blitz_named, 'exact', r.cy_exact) order by r.day, r.player_id), '[]')
  from public.daily_results r where r.player_id = any(p_players) and r.day between p_since and p_until;
$$;

-- Hand out today's next song, or the one already running (it keeps its clock). Everything that needs the game's rules
-- (a song whose time ran out, a paused clip, a Daily from before midnight, a missing day) says `fallback`: the phone
-- then asks the Edge Function. Same version count as the function's saves, so the two never overwrite each other.
-- p_date: the Daily the phone has open (null: today's); one that is no longer today's is never swapped for the new one.
create or replace function public.daily_start(p_token text, p_half text, p_date date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now    bigint;
  v_today  date;
  v_me     uuid;
  v_play   jsonb;
  v_h      jsonb;
  v_song   jsonb;
  v_next   int;
  v_limit  bigint;
  v_clip   text;
  c_fallback constant jsonb := '{"fallback": true}';
begin
  if p_half is null or p_half not in ('blitz', 'closest_year') then return c_fallback; end if;
  v_me := public.daily_player_of(p_token);
  if v_me is null then return jsonb_build_object('ok', false, 'reason', 'no-player'); end if;
  v_today := (clock_timestamp() at time zone 'America/Chicago')::date;
  if p_date <> v_today or public.daily_day_seen(v_today, null, 0) is null then return c_fallback; end if;

  insert into public.daily_results (player_id, day, play, version) values (v_me, v_today, '{"blitz": null, "closest_year": null}', 0)
    on conflict do nothing;
  select r.play into v_play from public.daily_results r where r.player_id = v_me and r.day = v_today for update;
  v_now := floor(extract(epoch from clock_timestamp()) * 1000); -- after any wait for the row
  v_h := coalesce(nullif(v_play->p_half, 'null'), jsonb_build_object(
    'songs', (select jsonb_agg(null::jsonb) from generate_series(1, public.daily_const('songsPerHalf'))), 'next', 0, 'retries', 0,
    'data', case p_half when 'blitz' then '{"timeMs": 0, "fastMs": 0, "named": 0}'::jsonb else '{"off": 0}'::jsonb end, 'doneAt', null));
  v_next := (v_h->>'next')::int;
  if v_next >= public.daily_const('songsPerHalf') then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
  v_limit := public.daily_const(case p_half when 'blitz' then 'blitzMs' else 'closestYearMs' end);
  v_song := nullif(v_h->'songs'->v_next, 'null');
  if v_song is null then
    v_song := jsonb_build_object('startedAt', v_now, 'answeredAt', null, 'final', false, 'points', 0, 'r', null);
    v_h := jsonb_set(v_h, array['songs', v_next::text], v_song);
    update public.daily_results r set play = jsonb_set(v_play, array[p_half], v_h), version = r.version + 1, updated_at = now()
      where r.player_id = v_me and r.day = v_today;
  elsif v_song ? 'pausedMs' or v_now - (v_song->>'startedAt')::bigint > v_limit + public.daily_const('loadGraceMs') then
    return c_fallback;
  end if;
  select g.data->>'previewUrl' into v_clip from public.daily_days d
    join public.songs g on g.id = (case p_half when 'blitz' then d.blitz else d.closest_year end)[v_next + 1] where d.date = v_today;
  return jsonb_build_object('ok', true, 'date', v_today, 'song', jsonb_build_object(
    'index', v_next, 'clipUrl', v_clip, 'elapsedMs', greatest(0, v_now - (v_song->>'startedAt')::bigint), 'limitMs', v_limit,
    'partial', v_song->'r', 'retriesLeft', greatest(0, public.daily_const('retriesPerHalf') - (v_h->>'retries')::int)));
end $$;

-- The browser may call the two entry points only.
revoke all on function public.daily_const(text) from public, anon, authenticated;
revoke all on function public.daily_player_of(text) from public, anon, authenticated;
revoke all on function public.daily_day_seen(date, jsonb, bigint) from public, anon, authenticated;
revoke all on function public.daily_rows(uuid[], date, date) from public, anon, authenticated;
revoke all on function public.daily_read(text, text, text) from public, anon, authenticated;
revoke all on function public.daily_start(text, text, date) from public, anon, authenticated;
grant execute on function public.daily_read(text, text, text) to anon, authenticated;
grant execute on function public.daily_start(text, text, date) to anon, authenticated;
