-- URBANO Poker: TOURNAMENT tables — blinds that rise on a clock, nobody sits out, and a table that ends by itself.
--
-- A table can now be opened as a tournament table. It is always a table with history (20261222200000): every seat belongs to a
-- signed-in member and where each player finishes is kept against that account. What makes it a tournament is kept on the table
-- row, in two columns, and is read by the application (lib/gaming/poker/tournament.ts), which does all the work:
--
--   poker_tables.tournament              null for every existing table and for every ordinary or history-only table. For a
--                                        tournament table, one json object: the blind ladder (levels), minutes per level, how
--                                        many players advance (the table is over when that many, or fewer, still hold chips) and
--                                        the optional time limit in minutes. The application writes it once, checked, and never
--                                        changes it.
--   poker_tables.tournament_started_at   when the first hand was asked for (the blind clock starts there); null until then and at
--                                        every other table. The application sets it once: its update only touches a row where it
--                                        is still null.
--
-- The blinds themselves stay where they have always been (poker_tables.small_blind / big_blind: start_poker_hand_atomically and
-- apply_player_action_atomically read them as they always did, so neither function changes). The application raises them
-- between hands, with a single statement that only ever RAISES them, so a hand in play never has its blinds moved.
--
-- create_poker_table_atomically (replaced once already, by 20261222200000) gains p_tournament. It is optional (default null), so the
-- code running before this migration keeps working, and it is replaced by DROP + CREATE because two overloads side by side would
-- make a call that omits the new argument ambiguous. A recreated function is executable by PUBLIC again, so the server-only
-- boundary of 20261208215947 is applied to the new signature in the same transaction, and checked at the end.
--
-- Safe to apply before the code that sends p_tournament (it never sends it for any other table), and the new code also runs
-- against a database without this migration (ordinary and history tables only: it never sends it there, and reads missing columns
-- as "not a tournament"). Apply it first for tournament tables to exist.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.poker_tables add column if not exists tournament jsonb;
alter table public.poker_tables add column if not exists tournament_started_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'poker_tables_tournament_is_object' and conrelid = 'public.poker_tables'::regclass) then
    alter table public.poker_tables
      add constraint poker_tables_tournament_is_object check (tournament is null or jsonb_typeof(tournament) = 'object');
  end if;
  -- A tournament's places only mean something among the same, signed-in people.
  if not exists (select 1 from pg_constraint where conname = 'poker_tables_tournament_has_history' and conrelid = 'public.poker_tables'::regclass) then
    alter table public.poker_tables
      add constraint poker_tables_tournament_has_history check (tournament is null or records_history);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'poker_tables_tournament_started_needs_tournament' and conrelid = 'public.poker_tables'::regclass) then
    alter table public.poker_tables
      add constraint poker_tables_tournament_started_needs_tournament check (tournament_started_at is null or tournament is not null);
  end if;
end
$$;

-- --- create_poker_table_atomically ----------------------------------------------------------------------------------------

drop function if exists public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean);
-- The new signature too, so that applying this file a second time (pasting it again by hand) works instead of stopping at "already exists".
drop function if exists public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean, jsonb);

create function public.create_poker_table_atomically(
  p_poker_table_id uuid,
  p_room_code text,
  p_host_token text,
  p_max_seats integer,
  p_starting_stack integer,
  p_small_blind integer,
  p_big_blind integer,
  p_records_history boolean default false,
  p_tournament jsonb default null
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into poker_tables (
    poker_table_id, room_code, host_token, max_seats, starting_stack, small_blind, big_blind, records_history, tournament
  )
  values (
    p_poker_table_id, p_room_code, p_host_token, p_max_seats, p_starting_stack, p_small_blind, p_big_blind,
    -- A tournament table is always a table with history, whatever the caller said about history.
    coalesce(p_records_history, false) or p_tournament is not null,
    p_tournament
  );

  insert into rooms (room_code, poker_table_id)
  values (p_room_code, p_poker_table_id);
end;
$$;

revoke execute on function public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean, jsonb)
  to service_role;

-- --- Checks: fail, and roll everything back, rather than leave anything wrong or open to a client role -------------------------

do $$
declare
  c_create constant regprocedure :=
    'public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean, jsonb)'::regprocedure;
begin
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'create_poker_table_atomically') <> 1 then
    raise exception 'POKER_TOURNAMENT_UNEXPECTED_CREATE_SIGNATURE';
  end if;

  if has_function_privilege('anon', c_create, 'execute')
     or has_function_privilege('authenticated', c_create, 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = c_create and a.grantee = 0) then
    raise exception 'POKER_TOURNAMENT_CLIENT_CAN_EXECUTE';
  end if;
  if not has_function_privilege('service_role', c_create, 'execute') then
    raise exception 'POKER_TOURNAMENT_SERVICE_ROLE_CANNOT_EXECUTE';
  end if;

  if not exists (select 1 from pg_attribute where attrelid = 'public.poker_tables'::regclass
                  and attname = 'tournament' and not attisdropped)
     or not exists (select 1 from pg_attribute where attrelid = 'public.poker_tables'::regclass
                     and attname = 'tournament_started_at' and not attisdropped) then
    raise exception 'POKER_TOURNAMENT_COLUMNS_MISSING';
  end if;
  if has_column_privilege('anon', 'public.poker_tables', 'tournament', 'select')
     or has_column_privilege('authenticated', 'public.poker_tables', 'tournament', 'select')
     or has_column_privilege('anon', 'public.poker_tables', 'tournament_started_at', 'select')
     or has_column_privilege('authenticated', 'public.poker_tables', 'tournament_started_at', 'select') then
    raise exception 'POKER_TOURNAMENT_CLIENT_CAN_READ';
  end if;
  if not has_column_privilege('service_role', 'public.poker_tables', 'tournament', 'select') then
    raise exception 'POKER_TOURNAMENT_SERVICE_ROLE_CANNOT_READ';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
