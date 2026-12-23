-- The profile's fun stats (Nathan 2026-12-23): fastest correct guess, exact years, best decade. Additive: the live site
-- keeps working before and after. Nothing new is stored: the sums are read from the plays already kept, so days played
-- before this count too.
--   * daily_fun:  one player's sums over their finished halves of days that count. The same sums as funFacts in
--     app/src/logic/daily/fun.ts; app/src/net/daily/direct.test.ts compares the two.
--   * daily_read: as in 20261223010000, with those sums added to the profile page (the one line with daily_fun).

create or replace function public.daily_fun(p_player uuid)
returns jsonb language sql stable set search_path = '' as $$
  with mine as (
    select r.day, r.play, r.blitz, r.closest_year, d.number, d.blitz as blitz_ids, d.closest_year as cy_ids
    from public.daily_results r join public.daily_days d on d.date = r.day and d.counts
    where r.player_id = p_player
  ),
  named as (
    select (s.song->'r'->>'rightMs')::numeric as ms, m.day, m.number, m.blitz_ids[s.ord] as id, s.ord
    from mine m cross join lateral jsonb_array_elements(m.play->'blitz'->'songs') with ordinality s(song, ord)
    where m.blitz is not null and jsonb_typeof(s.song->'r'->'rightMs') = 'number'
  ),
  years as (
    select (s.song->'r'->>'distance')::int as off, m.cy_ids[s.ord] as id
    from mine m cross join lateral jsonb_array_elements(m.play->'closest_year'->'songs') with ordinality s(song, ord)
    where m.closest_year is not null and jsonb_typeof(s.song->'r'->'distance') = 'number'
  ),
  decades as (
    select (g.data->>'year')::int / 10 * 10 as decade, count(*) as songs, sum(y.off) as off
    from years y join public.songs g on g.id = y.id group by 1
  )
  select jsonb_build_object(
    'fastest', (select jsonb_build_object('ms', n.ms, 'date', n.day, 'number', n.number, 'title', g.data->>'title')
      from named n join public.songs g on g.id = n.id order by n.ms, n.day, n.ord limit 1),
    'exact', (select count(*) from years where off = 0),
    'decades', (select coalesce(jsonb_agg(jsonb_build_object('decade', decade, 'songs', songs, 'off', off) order by decade), '[]') from decades));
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
      'fun', public.daily_fun(v_me),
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

-- The browser calls daily_read only (its grants stay as they were); the Edge Function may ask for the sums itself.
revoke all on function public.daily_fun(uuid) from public, anon, authenticated;
grant execute on function public.daily_fun(uuid) to service_role;
