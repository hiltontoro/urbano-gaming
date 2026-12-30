-- URBANO Gaming: the day each round of a FIFA tournament has to be played by, set by its organizer.
-- A date only: the two players agree the time, and nothing happens on its own when it passes.
-- Server only. Apply before the code is published.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.fifa_round_deadlines (
  tournament_id uuid not null references public.fifa_tournaments (tournament_id) on delete cascade,
  round integer not null check (round between 1 and 6),
  due_on date not null,
  primary key (tournament_id, round)
);
alter table public.fifa_round_deadlines enable row level security;
revoke all on public.fifa_round_deadlines from public, anon, authenticated;
grant select, insert, update, delete on public.fifa_round_deadlines to service_role;

notify pgrst, 'reload schema';

commit;

-- Check. Expected: tabla 1, con_proteccion 1, acceso_de_clientes 0.
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'fifa_round_deadlines') as tabla,
  (select count(*) from pg_class where oid = 'public.fifa_round_deadlines'::regclass and relrowsecurity) as con_proteccion,
  (select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name = 'fifa_round_deadlines' and grantee in ('anon', 'authenticated')) as acceso_de_clientes;
