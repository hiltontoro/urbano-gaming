-- URBANO Poker: MULTI-TABLE tournaments — sign-up under one tournament code, then tables with their own codes.
--
--   poker_tournaments          one tournament: who organizes it, how many may sign up, its chips and its times.
--   poker_tournament_entries   one row per signed-up member; table_number is written when the tables are drawn.
--   poker_tournament_tables    which Poker table is which table of the tournament.
--
-- The tables themselves are ordinary tournament tables (20261226120000): poker_tables is not changed. Who may sit at one is
-- kept inside its tournament setting and checked by the application. Everything here is server only: row level security is on
-- with no policy, and no client role may read, write or call anything.
--
-- Safe to apply before or after the code: nothing that exists today reads or writes these objects.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.poker_tournaments (
  tournament_id uuid primary key,
  code text not null unique,
  host_auth_user_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  player_limit integer not null check (player_limit between 2 and 200),
  starting_stack integer not null check (starting_stack between 100 and 1000000),
  round_minutes integer not null check (round_minutes between 1 and 120),
  final_level_minutes integer not null check (final_level_minutes between 1 and 120),
  status text not null default 'REGISTRATION' check (status in ('REGISTRATION', 'SEATING', 'SEATED', 'FINISHED')),
  seating_claimed_at timestamptz,
  current_round integer not null default 0 check (current_round >= 0),
  winner_name text,
  created_at timestamptz not null default now()
);
create index if not exists poker_tournaments_host_idx on public.poker_tournaments (host_auth_user_id, created_at desc);

create table if not exists public.poker_tournament_entries (
  tournament_id uuid not null references public.poker_tournaments (tournament_id) on delete cascade,
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  display_name text not null,
  registered_at timestamptz not null default now(),
  table_number integer,
  eliminated_round integer,
  primary key (tournament_id, gaming_member_id)
);

create table if not exists public.poker_tournament_tables (
  tournament_id uuid not null references public.poker_tournaments (tournament_id) on delete cascade,
  round integer not null check (round >= 1),
  table_number integer not null check (table_number >= 1),
  poker_table_id uuid not null unique references public.poker_tables (poker_table_id) on delete cascade,
  advance_count integer not null check (advance_count >= 1),
  primary key (tournament_id, round, table_number)
);

alter table public.poker_tournaments enable row level security;
alter table public.poker_tournament_entries enable row level security;
alter table public.poker_tournament_tables enable row level security;
revoke all on public.poker_tournaments, public.poker_tournament_entries, public.poker_tournament_tables from public, anon, authenticated;
grant select, insert, update, delete on public.poker_tournaments, public.poker_tournament_entries, public.poker_tournament_tables
  to service_role;

-- Signing up: under a lock on the tournament, so the limit holds and nobody gets in once the draw has begun.
create or replace function public.register_poker_tournament(p_tournament_id uuid, p_gaming_member_id uuid, p_display_name text)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
  v_limit integer;
begin
  select status, player_limit into v_status, v_limit
    from poker_tournaments where tournament_id = p_tournament_id for update;
  if not found then
    raise exception 'POKER_TOURNAMENT_NOT_FOUND';
  end if;
  if exists (select 1 from poker_tournament_entries
              where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id) then
    return;
  end if;
  if v_status <> 'REGISTRATION' then
    raise exception 'POKER_TOURNAMENT_CLOSED';
  end if;
  if (select count(*) from poker_tournament_entries where tournament_id = p_tournament_id) >= v_limit then
    raise exception 'POKER_TOURNAMENT_FULL';
  end if;
  insert into poker_tournament_entries (tournament_id, gaming_member_id, display_name)
  values (p_tournament_id, p_gaming_member_id, p_display_name);
end;
$$;

create or replace function public.unregister_poker_tournament(p_tournament_id uuid, p_gaming_member_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
begin
  select status into v_status from poker_tournaments where tournament_id = p_tournament_id for update;
  if not found then
    raise exception 'POKER_TOURNAMENT_NOT_FOUND';
  end if;
  if v_status <> 'REGISTRATION' then
    raise exception 'POKER_TOURNAMENT_CLOSED';
  end if;
  delete from poker_tournament_entries where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id;
end;
$$;

-- A claim given back: to registration before the first round was drawn, to playing after it.
create or replace function public.release_poker_tournament_seating(p_tournament_id uuid, p_claimed_at timestamptz)
returns void
language sql
security invoker
set search_path = public
as $$
  update poker_tournaments
     set status = case when current_round = 0 then 'REGISTRATION' else 'SEATED' end, seating_claimed_at = null
   where tournament_id = p_tournament_id and status = 'SEATING' and seating_claimed_at = p_claimed_at;
$$;

-- A round, written all at once and only by the request that holds the claim: who went out, then the next tables or the winner.
create or replace function public.save_poker_tournament_round(
  p_tournament_id uuid,
  p_claimed_at timestamptz,
  p_tables jsonb,
  p_eliminated jsonb,
  p_finished boolean,
  p_winner_name text
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_round integer;
  v_table jsonb;
begin
  select current_round into v_round from poker_tournaments
    where tournament_id = p_tournament_id and status = 'SEATING' and seating_claimed_at = p_claimed_at
    for update;
  if not found then
    return false;
  end if;
  update poker_tournament_entries set eliminated_round = v_round, table_number = null
    where tournament_id = p_tournament_id
      and gaming_member_id in (select value::uuid from jsonb_array_elements_text(p_eliminated));
  for v_table in select value from jsonb_array_elements(p_tables) loop
    insert into poker_tournament_tables (tournament_id, round, table_number, poker_table_id, advance_count)
    values (p_tournament_id, (v_table->>'round')::integer, (v_table->>'table_number')::integer,
            (v_table->>'poker_table_id')::uuid, (v_table->>'advance_count')::integer);
    update poker_tournament_entries set table_number = (v_table->>'table_number')::integer
      where tournament_id = p_tournament_id
        and gaming_member_id in (select value::uuid from jsonb_array_elements_text(v_table->'member_ids'));
    v_round := (v_table->>'round')::integer;
  end loop;
  update poker_tournaments
     set status = case when p_finished then 'FINISHED' else 'SEATED' end, current_round = v_round, winner_name = p_winner_name
   where tournament_id = p_tournament_id;
  return true;
end;
$$;

revoke execute on function public.register_poker_tournament(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.unregister_poker_tournament(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.release_poker_tournament_seating(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.save_poker_tournament_round(uuid, timestamptz, jsonb, jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.register_poker_tournament(uuid, uuid, text) to service_role;
grant execute on function public.unregister_poker_tournament(uuid, uuid) to service_role;
grant execute on function public.release_poker_tournament_seating(uuid, timestamptz) to service_role;
grant execute on function public.save_poker_tournament_round(uuid, timestamptz, jsonb, jsonb, boolean, text) to service_role;

-- --- Checks: fail, and roll everything back, rather than leave anything open to a client role ----------------------------------

do $$
declare
  v_function regprocedure;
  v_table text;
begin
  foreach v_function in array array[
    'public.register_poker_tournament(uuid, uuid, text)'::regprocedure,
    'public.unregister_poker_tournament(uuid, uuid)'::regprocedure,
    'public.release_poker_tournament_seating(uuid, timestamptz)'::regprocedure,
    'public.save_poker_tournament_round(uuid, timestamptz, jsonb, jsonb, boolean, text)'::regprocedure
  ] loop
    if has_function_privilege('anon', v_function, 'execute') or has_function_privilege('authenticated', v_function, 'execute') then
      raise exception 'POKER_MULTITABLE_CLIENT_CAN_EXECUTE %', v_function;
    end if;
  end loop;
  foreach v_table in array array['public.poker_tournaments', 'public.poker_tournament_entries', 'public.poker_tournament_tables'] loop
    if has_table_privilege('anon', v_table, 'select, insert, update, delete')
       or has_table_privilege('authenticated', v_table, 'select, insert, update, delete') then
      raise exception 'POKER_MULTITABLE_CLIENT_CAN_REACH %', v_table;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
