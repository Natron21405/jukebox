-- The Daily and leagues. Additive only: the live site keeps working before and after this runs.
--   * daily_days: one row per Daily (uploaded by `node tools/upload-days.mjs` from the git-ignored day files). Song ids
--     only; the songs themselves come from the private `songs` table. Days can be uploaded weeks ahead: the server only
--     hands out a day's songs on that day, one clip at a time, and a song's title/artist/year only after it is answered.
--   * daily_players: guest players (no accounts). daily_player_tokens holds the SHA-256 hash of each phone's secret
--     player code, never the code itself; one player can have several phones.
--   * daily_results: one row per player per day: the whole play as the `daily` Edge Function keeps it (`play`, with the
--     server's own song clocks), plus the summed-up scores the boards read. `version` stops two phones overwriting.
--   * daily_leagues, daily_league_members: leagues of friends joined by link. Names are unique inside one league.
--   * daily_links: one-time "Add another phone" / "Let Sam back in" codes.
-- No table is readable by the browser: RLS is on with no policies, and anon/authenticated have no grants. Only the
-- Edge Function (service role) reads and writes them.

create table if not exists public.daily_days (
  date          date primary key,
  number        int  not null unique check (number > 0),
  blitz         text[] not null check (cardinality(blitz) = 5),
  closest_year  text[] not null check (cardinality(closest_year) = 5),
  uploaded_at   timestamptz not null default now()
);

create table if not exists public.daily_players (
  id            uuid primary key,
  created_at    timestamptz not null default now(),
  days          int  not null default 0,
  total         bigint not null default 0,
  streak        int  not null default 0,
  best_streak   int  not null default 0,
  last_day      date,
  -- Best single days: {"day": {"score", "date"} | null, "blitz": ..., "closestYear": ...} (profile, All time board).
  best          jsonb not null default '{"day": null, "blitz": null, "closestYear": null}',
  -- Each Daily on its own: {"blitz": {"days", "total"}, "closestYear": {...}} (its average = total / days).
  halves        jsonb not null default '{"blitz": {"days": 0, "total": 0}, "closestYear": {"days": 0, "total": 0}}'
);
alter table public.daily_players add column if not exists halves jsonb not null default '{"blitz": {"days": 0, "total": 0}, "closestYear": {"days": 0, "total": 0}}';
-- Main name (set by the first league joined; a league may hold a league-only name) and last use (starter hand-over).
alter table public.daily_players add column if not exists name text check (name is null or char_length(name) between 1 and 40);
alter table public.daily_players add column if not exists seen_at timestamptz not null default now();
alter table public.daily_players add column if not exists best jsonb not null default '{"day": null, "blitz": null, "closestYear": null}';

create table if not exists public.daily_player_tokens (
  token_hash    text primary key check (char_length(token_hash) = 64),
  player_id     uuid not null references public.daily_players (id) on delete cascade,
  created_at    timestamptz not null default now()
);
create index if not exists daily_player_tokens_player_idx on public.daily_player_tokens (player_id);

create table if not exists public.daily_results (
  player_id     uuid not null references public.daily_players (id) on delete cascade,
  day           date not null,
  play          jsonb not null,
  blitz         int,
  closest_year  int,
  total         int  not null default 0,
  years_off     int,
  blitz_ms      int,
  blitz_named   int,
  cy_exact      int,
  flagged       boolean not null default false,
  version       int  not null default 1,
  updated_at    timestamptz not null default now(),
  primary key (player_id, day)
);
alter table public.daily_results add column if not exists blitz_named int;
alter table public.daily_results add column if not exists cy_exact int;
create index if not exists daily_results_day_idx on public.daily_results (day);
create index if not exists daily_results_flagged_idx on public.daily_results (day) where flagged;

create table if not exists public.daily_leagues (
  code            text primary key check (char_length(code) = 8),
  name            text not null check (char_length(name) between 1 and 40),
  starter_id      uuid not null references public.daily_players (id) on delete cascade,
  created_at      timestamptz not null default now(),
  last_active_at  timestamptz not null default now()
);
create index if not exists daily_leagues_active_idx on public.daily_leagues (last_active_at);

create table if not exists public.daily_league_members (
  league_code   text not null references public.daily_leagues (code) on delete cascade,
  player_id     uuid not null references public.daily_players (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 20),
  name_key      text not null,
  joined_at     timestamptz not null default now(),
  primary key (league_code, player_id),
  unique (league_code, name_key)
);
create index if not exists daily_league_members_player_idx on public.daily_league_members (player_id);

create table if not exists public.daily_links (
  code          text primary key check (char_length(code) = 8),
  player_id     uuid not null references public.daily_players (id) on delete cascade,
  made_by       uuid not null references public.daily_players (id) on delete cascade,
  expires_at    timestamptz not null,
  used_at       timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['daily_days', 'daily_players', 'daily_player_tokens', 'daily_results', 'daily_leagues', 'daily_league_members', 'daily_links']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    -- On this project new tables did not give service_role row access by default (see 20261211120000_turn_based_grants).
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
