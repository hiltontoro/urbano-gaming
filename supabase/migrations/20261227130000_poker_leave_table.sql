-- URBANO Poker: a player can leave a table until its first hand is dealt.
--
-- Until now a seat was kept for good: once sat down, the only ways out were the end of the table or a hand dealt without you.
-- A player who sat at the wrong table, or in the wrong chair, could not go. This adds ONE function, leave_poker_table_atomically,
-- and changes nothing else (no table, column, index or existing function is touched).
--
--   * It runs under the same lock on the table row that joining a table and dealing a hand take, so a leave, a join and a deal are
--     answered one after another. A deal that had already listed the seat that left is refused by start_poker_hand_atomically
--     itself ("every dealt seat must currently be seated with a positive stack") and the host simply deals again.
--   * Only the seat's own token works: the seat is found BY the token and is never named in the request, so nobody can remove
--     somebody else's seat.
--   * Only until the table's first hand exists. After that the seat is part of a game (the places a table with history records
--     only mean something among the same people), so it is refused with POKER_SEAT_LOCKED.
--   * A closed table refuses with POKER_TABLE_CLOSED; an unknown table with POKER_TABLE_NOT_FOUND; a token that holds no seat
--     here with POKER_SEAT_NOT_FOUND. The chair is simply free again for the next player (nothing else points at poker_seats).
--
-- Executable by service_role only, like every other Poker server function (20261208215947).

begin;

create or replace function public.leave_poker_table_atomically(
  p_poker_table_id uuid,
  p_participant_token text
)
returns table (
  seat_number integer
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_closed_at timestamptz;
  v_table_found boolean;
  v_seat_number integer;
begin
  select true, poker_tables.closed_at
    into v_table_found, v_closed_at
  from poker_tables
  where poker_tables.poker_table_id = p_poker_table_id
  for update;

  if v_table_found is null then
    raise exception 'POKER_TABLE_NOT_FOUND: no poker table exists for this id'
      using errcode = 'P0001';
  end if;

  if v_closed_at is not null then
    raise exception 'POKER_TABLE_CLOSED: this poker table is closed'
      using errcode = 'P0001';
  end if;

  if exists (select 1 from poker_hands where poker_hands.poker_table_id = p_poker_table_id) then
    raise exception 'POKER_SEAT_LOCKED: the first hand has been dealt, so a seat can no longer be left'
      using errcode = 'P0001';
  end if;

  select poker_seats.seat_number into v_seat_number
  from poker_seats
  where poker_seats.poker_table_id = p_poker_table_id
    and poker_seats.participant_token = p_participant_token;

  if v_seat_number is null then
    raise exception 'POKER_SEAT_NOT_FOUND: this token holds no seat at this table'
      using errcode = 'P0001';
  end if;

  delete from poker_seats
  where poker_seats.poker_table_id = p_poker_table_id
    and poker_seats.participant_token = p_participant_token;

  return query select v_seat_number;
end;
$$;

revoke execute on function public.leave_poker_table_atomically(uuid, text)
  from public, anon, authenticated;
grant execute on function public.leave_poker_table_atomically(uuid, text)
  to service_role;

-- --- Checks: fail, and roll everything back, rather than leave anything wrong or open to a client role -------------------------

do $$
declare
  c_leave constant regprocedure := 'public.leave_poker_table_atomically(uuid, text)'::regprocedure;
begin
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'leave_poker_table_atomically') <> 1 then
    raise exception 'POKER_LEAVE_UNEXPECTED_SIGNATURE';
  end if;
  if has_function_privilege('anon', c_leave, 'execute')
     or has_function_privilege('authenticated', c_leave, 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = c_leave and a.grantee = 0) then
    raise exception 'POKER_LEAVE_CLIENT_CAN_EXECUTE';
  end if;
  if not has_function_privilege('service_role', c_leave, 'execute') then
    raise exception 'POKER_LEAVE_SERVICE_ROLE_CANNOT_EXECUTE';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
