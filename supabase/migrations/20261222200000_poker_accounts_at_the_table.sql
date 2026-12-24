-- URBANO Poker: tables with history, where every seat belongs to a signed-in URBANO Gaming member.
--
-- Until now a Poker seat is a name and a token: nobody can say that the person who played last night is the person who plays
-- tonight. A table can now be opened WITH HISTORY. Everybody who sits at it is a signed-in member, the seat is tied to the
-- member's account, and where each player finishes is kept against that account (a fuller record of the hands comes later).
-- An ordinary table is exactly as before: guests, no account, nothing kept by account.
--
--   poker_tables.records_history      false for every existing table; true only for a table opened with history
--   poker_seats.gaming_member_id      null for every existing seat; the member's id at a table with history
--                                     (on delete set null, as the other participant tables do: a removed account takes its
--                                     link with it and leaves the seat itself in place)
--   poker_seats_one_seat_per_member_per_table
--                                     a member holds at most ONE seat at a table (partial unique index)
--   poker_seats_member_history        lets a member's own history be read newest first without scanning every seat (partial index)
--   poker_seats.finish_place          where the player finished at a table with history: 1 is the winner, the first player out
--                                     has the highest number; null while still in, and for every seat of an ordinary table
--   poker_seats.busted_hand_ordinal   the table's own hand number in which the player lost their last chip, when known
--                                     (the application writes both once and never changes them: its update only touches a seat
--                                     whose finish_place is still null)
--
-- create_poker_table_atomically (0154) gains p_records_history, and join_poker_table_atomically (20261214230000) gains
-- p_gaming_member_id. Both are optional (default false / null), so the code running before this migration keeps working. Each
-- is replaced by DROP + CREATE because two overloads side by side would make a call that omits the new argument ambiguous.
--
-- At a table with history the join function (all of it under the same lock on the table row that already orders the joins):
--   * refuses a join without a member (POKER_ACCOUNT_REQUIRED);
--   * answers a member who already holds a seat with THAT seat, token included, and adds nothing — the same person on another
--     phone, or after losing the page, gets their own chair back, even when the table has filled up meanwhile;
--   * otherwise seats the member as before (chair choice, table-full and name rules unchanged) and stores the member's id.
-- A table without history ignores p_gaming_member_id altogether, so no account is ever recorded at an ordinary table.
--
-- Everything else in both functions is as before. A recreated function is executable by PUBLIC again, so the server-only
-- boundary of 20261208215947 is applied to the new signatures in the same transaction, and checked at the end.
--
-- Safe to apply before the code that sends p_records_history / p_gaming_member_id (it never sends them for an ordinary table),
-- and the new code also runs against a database without this migration (ordinary tables only: it never sends them there, and
-- reads a missing column as "no history"). Apply it first for tables with history to exist.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.poker_tables add column if not exists records_history boolean not null default false;
alter table public.poker_seats
  add column if not exists gaming_member_id uuid references public.gaming_members (gaming_member_id) on delete set null;
create unique index if not exists poker_seats_one_seat_per_member_per_table
  on public.poker_seats (poker_table_id, gaming_member_id) where gaming_member_id is not null;
-- A member's own history (GET /api/gaming/poker/history) reads their seats newest first.
create index if not exists poker_seats_member_history
  on public.poker_seats (gaming_member_id, joined_at desc) where gaming_member_id is not null;
alter table public.poker_seats add column if not exists finish_place integer;
alter table public.poker_seats add column if not exists busted_hand_ordinal integer;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'poker_seats_finish_place_range' and conrelid = 'public.poker_seats'::regclass) then
    alter table public.poker_seats
      add constraint poker_seats_finish_place_range check (finish_place is null or (finish_place between 1 and 6));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'poker_seats_busted_hand_ordinal_positive' and conrelid = 'public.poker_seats'::regclass) then
    alter table public.poker_seats
      add constraint poker_seats_busted_hand_ordinal_positive check (busted_hand_ordinal is null or busted_hand_ordinal >= 1);
  end if;
end
$$;

-- --- create_poker_table_atomically ----------------------------------------------------------------------------------------

drop function if exists public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer);

create function public.create_poker_table_atomically(
  p_poker_table_id uuid,
  p_room_code text,
  p_host_token text,
  p_max_seats integer,
  p_starting_stack integer,
  p_small_blind integer,
  p_big_blind integer,
  p_records_history boolean default false
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into poker_tables (
    poker_table_id, room_code, host_token, max_seats, starting_stack, small_blind, big_blind, records_history
  )
  values (
    p_poker_table_id, p_room_code, p_host_token, p_max_seats, p_starting_stack, p_small_blind, p_big_blind,
    coalesce(p_records_history, false)
  );

  insert into rooms (room_code, poker_table_id)
  values (p_room_code, p_poker_table_id);
end;
$$;

revoke execute on function public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean)
  to service_role;

-- --- join_poker_table_atomically ------------------------------------------------------------------------------------------

drop function if exists public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamptz, integer, boolean);

create or replace function public.join_poker_table_atomically(
  p_poker_seat_id uuid,
  p_poker_table_id uuid,
  p_display_name text,
  p_normalized_display_name text,
  p_participant_token text,
  p_joined_at timestamptz,
  p_seat_number integer default null,
  p_is_host boolean default false,
  p_gaming_member_id uuid default null
)
returns table (
  poker_seat_id uuid,
  poker_table_id uuid,
  seat_number integer,
  display_name text,
  normalized_display_name text,
  participant_token text,
  joined_at timestamptz,
  stack integer
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  c_chairs constant integer := 6;
  v_max_seats integer;
  v_closed_at timestamptz;
  v_starting_stack integer;
  v_records_history boolean;
  v_current_seat_count integer;
  v_seat_number integer;
  v_held_seat_id uuid;
begin
  -- The lock on the table row serialises joins: two players picking the same chair are answered one after the other.
  select poker_tables.max_seats, poker_tables.closed_at, poker_tables.starting_stack, poker_tables.records_history
    into v_max_seats, v_closed_at, v_starting_stack, v_records_history
  from poker_tables
  where poker_tables.poker_table_id = p_poker_table_id
  for update;

  if v_max_seats is null then
    raise exception 'POKER_TABLE_NOT_FOUND: no poker table exists for this id'
      using errcode = 'P0001';
  end if;

  if v_closed_at is not null then
    raise exception 'POKER_TABLE_CLOSED: this poker table is closed'
      using errcode = 'P0001';
  end if;

  if v_records_history then
    if p_gaming_member_id is null then
      raise exception 'POKER_ACCOUNT_REQUIRED: this table keeps history, so it seats signed-in members only'
        using errcode = 'P0001';
    end if;

    -- A member who already holds a seat here gets that seat back, token and all (whatever else is true of the table).
    select poker_seats.poker_seat_id into v_held_seat_id
    from poker_seats
    where poker_seats.poker_table_id = p_poker_table_id and poker_seats.gaming_member_id = p_gaming_member_id;

    if v_held_seat_id is not null then
      return query
        select poker_seats.poker_seat_id, poker_seats.poker_table_id, poker_seats.seat_number,
               poker_seats.display_name, poker_seats.normalized_display_name,
               poker_seats.participant_token, poker_seats.joined_at, poker_seats.stack
        from poker_seats
        where poker_seats.poker_seat_id = v_held_seat_id;
      return;
    end if;
  end if;

  select count(*) into v_current_seat_count
  from poker_seats
  where poker_seats.poker_table_id = p_poker_table_id;

  if v_current_seat_count >= least(v_max_seats, c_chairs) then
    raise exception 'POKER_TABLE_FULL: this poker table already has the maximum number of seats filled'
      using errcode = 'P0001';
  end if;

  if p_seat_number is null then
    select min(chair) into v_seat_number
    from generate_series(0, c_chairs - 1) as chair
    where not exists (
      select 1 from poker_seats
      where poker_seats.poker_table_id = p_poker_table_id and poker_seats.seat_number = chair
    );
  else
    if p_seat_number < 0 or p_seat_number >= c_chairs then
      raise exception 'POKER_SEAT_INVALID: that seat does not exist at this table'
        using errcode = 'P0001';
    end if;
    if exists (
      select 1 from poker_seats
      where poker_seats.poker_table_id = p_poker_table_id and poker_seats.seat_number = p_seat_number
    ) then
      raise exception 'POKER_SEAT_TAKEN: that seat is already taken'
        using errcode = 'P0001';
    end if;
    v_seat_number := p_seat_number;
  end if;

  insert into poker_seats (
    poker_seat_id, poker_table_id, seat_number, display_name,
    normalized_display_name, participant_token, joined_at, stack, is_host, gaming_member_id
  )
  values (
    p_poker_seat_id, p_poker_table_id, v_seat_number, p_display_name,
    p_normalized_display_name, p_participant_token, p_joined_at, v_starting_stack,
    -- One host chair per table; the lock above makes this check safe.
    coalesce(p_is_host, false) and not exists (
      select 1 from poker_seats
      where poker_seats.poker_table_id = p_poker_table_id and poker_seats.is_host
    ),
    -- Kept only at a table with history; an ordinary table never learns who sat.
    case when v_records_history then p_gaming_member_id else null end
  );

  return query
    select poker_seats.poker_seat_id, poker_seats.poker_table_id, poker_seats.seat_number,
           poker_seats.display_name, poker_seats.normalized_display_name,
           poker_seats.participant_token, poker_seats.joined_at, poker_seats.stack
    from poker_seats
    where poker_seats.poker_seat_id = p_poker_seat_id;
end;
$$;

revoke execute on function public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone, integer, boolean, uuid)
  from public, anon, authenticated;
grant execute on function public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone, integer, boolean, uuid)
  to service_role;

-- --- Checks: fail, and roll everything back, rather than leave anything wrong or open to a client role -------------------------

do $$
declare
  c_join constant regprocedure :=
    'public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone, integer, boolean, uuid)'::regprocedure;
  c_create constant regprocedure :=
    'public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean)'::regprocedure;
  v_fn regprocedure;
begin
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'join_poker_table_atomically') <> 1 then
    raise exception 'POKER_ACCOUNTS_UNEXPECTED_JOIN_SIGNATURE';
  end if;
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'create_poker_table_atomically') <> 1 then
    raise exception 'POKER_ACCOUNTS_UNEXPECTED_CREATE_SIGNATURE';
  end if;

  foreach v_fn in array array[c_join, c_create] loop
    if has_function_privilege('anon', v_fn, 'execute')
       or has_function_privilege('authenticated', v_fn, 'execute')
       or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where p.oid = v_fn and a.grantee = 0) then
      raise exception 'POKER_ACCOUNTS_CLIENT_CAN_EXECUTE %', v_fn;
    end if;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception 'POKER_ACCOUNTS_SERVICE_ROLE_CANNOT_EXECUTE %', v_fn;
    end if;
  end loop;

  if not exists (select 1 from pg_attribute where attrelid = 'public.poker_tables'::regclass
                  and attname = 'records_history' and not attisdropped and attnotnull) then
    raise exception 'POKER_ACCOUNTS_RECORDS_HISTORY_MISSING';
  end if;
  if not exists (select 1 from pg_attribute where attrelid = 'public.poker_seats'::regclass
                  and attname = 'gaming_member_id' and not attisdropped) then
    raise exception 'POKER_ACCOUNTS_GAMING_MEMBER_ID_MISSING';
  end if;
  if has_column_privilege('anon', 'public.poker_seats', 'gaming_member_id', 'select')
     or has_column_privilege('authenticated', 'public.poker_seats', 'gaming_member_id', 'select')
     or has_column_privilege('anon', 'public.poker_tables', 'records_history', 'select')
     or has_column_privilege('authenticated', 'public.poker_tables', 'records_history', 'select') then
    raise exception 'POKER_ACCOUNTS_CLIENT_CAN_READ';
  end if;
  if not exists (select 1 from pg_attribute where attrelid = 'public.poker_seats'::regclass
                  and attname = 'finish_place' and not attisdropped)
     or not exists (select 1 from pg_attribute where attrelid = 'public.poker_seats'::regclass
                     and attname = 'busted_hand_ordinal' and not attisdropped) then
    raise exception 'POKER_ACCOUNTS_STANDINGS_COLUMNS_MISSING';
  end if;
  if has_column_privilege('anon', 'public.poker_seats', 'finish_place', 'select')
     or has_column_privilege('authenticated', 'public.poker_seats', 'finish_place', 'select')
     or has_column_privilege('anon', 'public.poker_seats', 'busted_hand_ordinal', 'select')
     or has_column_privilege('authenticated', 'public.poker_seats', 'busted_hand_ordinal', 'select') then
    raise exception 'POKER_ACCOUNTS_CLIENT_CAN_READ_STANDINGS';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'poker_seats'
                  and indexname = 'poker_seats_member_history') then
    raise exception 'POKER_ACCOUNTS_MEMBER_HISTORY_INDEX_MISSING';
  end if;
  if not has_column_privilege('service_role', 'public.poker_seats', 'gaming_member_id', 'select') then
    raise exception 'POKER_ACCOUNTS_SERVICE_ROLE_CANNOT_READ';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
