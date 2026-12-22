-- Daily #0, a test day (Nathan 2026-12-22): its scores show on that day's league boards but never count (weeks, All
-- time, bests, averages, streaks). counts = false marks such a day; numbers may now start at 0.
alter table public.daily_days add column if not exists counts boolean not null default true;
alter table public.daily_days drop constraint if exists daily_days_number_check;
alter table public.daily_days add constraint daily_days_number_check check (number >= 0);
