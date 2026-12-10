-- Turn-based play (Duel and Group): matches played on each person's own time and passed on by message.
-- Additive only: the live site keeps working before and after this runs.
--   * songs: the server's private copy of app/public/songs.json, so the server can pick a match's songs and score
--     answers without the phone ever holding them. Refreshed after each song batch by `node tools/upload-songs.mjs`.
--   * matches: one row per match. `state` is the whole match as the Edge Function `match` keeps it (seats and their
--     secret tokens, the songs, every answer); `version` lets two phones answering at once never overwrite each other.
-- Neither table is readable by the browser at all: RLS is on with no policies, and anon/authenticated have no grants.
-- Only the Edge Function (service role) reads and writes them; it shows each phone just what that seat may see.

create table if not exists public.songs (
  id         text primary key,
  year       int  not null,
  data       jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists songs_year_idx on public.songs (year);

create table if not exists public.matches (
  code         text primary key check (char_length(code) = 8),
  state        jsonb not null,
  version      int  not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  delete_after timestamptz not null
);
create index if not exists matches_delete_after_idx on public.matches (delete_after);

alter table public.songs   enable row level security;
alter table public.matches enable row level security;
revoke all on public.songs   from anon, authenticated;
revoke all on public.matches from anon, authenticated;
