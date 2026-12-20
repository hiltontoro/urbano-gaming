-- URBANO Poker: a player picks a chair, a table has six of them, and one of them can be marked as the creator's.
--
-- join_poker_table_atomically (last defined by 0078) gains p_seat_number, the chair the player picked: 0 to 5, shown to
-- people as 1 to 6. It is optional, so the six-argument call made by the code running before this migration keeps working.
-- Without it the player gets the lowest free chair (before: highest seat number plus one, which would run past the sixth
-- chair once chairs can be picked). A table seats at most six players, whatever its max_seats says.
--
-- It also gains p_is_host, which the server sets when the join carried the table's host token. The mark is stored in the
-- new column poker_seats.is_host, so that the account that opened the table can get its own chair back on another phone.
-- One chair per table can carry it (unique partial index); asking when another already does seats the player unmarked.
--
-- One column (false for every existing row) and one index; no other table, constraint or row changes. In particular there
-- is no new check on seat_number or max_seats (max_seats is already limited to 2..6 by 0067), so every existing row stays
-- updatable (closing, stacks). The table privileges of 20261208215947 cover the new column.
--
-- Everything else in the function is as in 0078. A recreated function is executable by PUBLIC again, so the server-only
-- boundary of 20261208215947 is applied to the new signature in the same transaction.
--
-- Apply this before deploying the code that sends p_seat_number and p_is_host.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.poker_seats add column if not exists is_host boolean not null default false;
create unique index if not exists poker_seats_one_host_per_table on public.poker_seats (poker_table_id) where is_host;

-- One function only: keeping the six-argument one beside this would make the old call ambiguous.
drop function if exists public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamptz);

create or replace function public.join_poker_table_atomically(
  p_poker_seat_id uuid,
  p_poker_table_id uuid,
  p_display_name text,
  p_normalized_display_name text,
  p_participant_token text,
  p_joined_at timestamptz,
  p_seat_number integer default null,
  p_is_host boolean default false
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
  v_current_seat_count integer;
  v_seat_number integer;
begin
  -- The lock on the table row serialises joins: two players picking the same chair are answered one after the other.
  select poker_tables.max_seats, poker_tables.closed_at, poker_tables.starting_stack
    into v_max_seats, v_closed_at, v_starting_stack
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
    normalized_display_name, participant_token, joined_at, stack, is_host
  )
  values (
    p_poker_seat_id, p_poker_table_id, v_seat_number, p_display_name,
    p_normalized_display_name, p_participant_token, p_joined_at, v_starting_stack,
    -- One host chair per table; the lock above makes this check safe.
    coalesce(p_is_host, false) and not exists (
      select 1 from poker_seats
      where poker_seats.poker_table_id = p_poker_table_id and poker_seats.is_host
    )
  );

  return query
    select poker_seats.poker_seat_id, poker_seats.poker_table_id, poker_seats.seat_number,
           poker_seats.display_name, poker_seats.normalized_display_name,
           poker_seats.participant_token, poker_seats.joined_at, poker_seats.stack
    from poker_seats
    where poker_seats.poker_seat_id = p_poker_seat_id;
end;
$$;

revoke execute on function public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone, integer, boolean)
  to service_role;

-- Fail, and roll everything back, rather than leave the function open to a client role or closed to the server.
do $$
declare
  c_function constant regprocedure :=
    'public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone, integer, boolean)'::regprocedure;
begin
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'join_poker_table_atomically') <> 1 then
    raise exception 'POKER_SEATS_UNEXPECTED_JOIN_SIGNATURE';
  end if;
  if has_function_privilege('anon', c_function, 'execute')
     or has_function_privilege('authenticated', c_function, 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = c_function and a.grantee = 0) then
    raise exception 'POKER_SEATS_CLIENT_CAN_EXECUTE_JOIN';
  end if;
  if not has_function_privilege('service_role', c_function, 'execute') then
    raise exception 'POKER_SEATS_SERVICE_ROLE_CANNOT_EXECUTE_JOIN';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
