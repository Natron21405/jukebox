-- Turn-based play: let the `match` Edge Function (which uses the service_role key) read and write its two private
-- tables. On this project, new tables did not give service_role row access by default, so every match start failed.
-- anon and authenticated still get nothing, and RLS stays on (no policies), so browsers cannot read songs or matches.
grant select, insert, update, delete on public.songs   to service_role;
grant select, insert, update, delete on public.matches to service_role;
