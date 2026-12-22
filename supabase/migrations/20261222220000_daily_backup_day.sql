-- Backup Daily (Nathan 2026-12-22): when no day was uploaded for today, the daily Edge Function picks 10 songs never
-- used in a Daily and saves them as the next Daily number, so every player gets the same songs. Only service_role
-- (the Edge Function) may call these; the browser cannot.

-- Up to p_limit random songs with a clip that no Daily has used.
create or replace function public.daily_unused_songs(p_limit int)
returns table (id text, data jsonb) language sql stable set search_path = '' as $$
  select s.id, s.data from public.songs s
  where s.data->>'previewUrl' like 'https://%'
    and not exists (select 1 from public.daily_days d where s.id = any(d.blitz) or s.id = any(d.closest_year))
  order by random()
  limit greatest(0, least(p_limit, 2000));
$$;

-- Saves a backup day as the next number. A date (or number) already taken: nothing happens, the first save wins.
create or replace function public.daily_insert_backup_day(p_date date, p_blitz text[], p_closest_year text[])
returns void language sql set search_path = '' as $$
  insert into public.daily_days (date, number, blitz, closest_year, uploaded_at)
  select p_date, coalesce(max(number), 0) + 1, p_blitz, p_closest_year, now() from public.daily_days
  on conflict do nothing;
$$;

revoke all on function public.daily_unused_songs(int) from public, anon, authenticated;
revoke all on function public.daily_insert_backup_day(date, text[], text[]) from public, anon, authenticated;
grant execute on function public.daily_unused_songs(int) to service_role;
grant execute on function public.daily_insert_backup_day(date, text[], text[]) to service_role;
