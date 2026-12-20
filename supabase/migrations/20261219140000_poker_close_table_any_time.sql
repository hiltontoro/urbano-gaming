-- URBANO Poker: the creator can end the table at any moment, also while a hand is being played.
--
-- close_poker_table_atomically (0155) refused to close a table whose most recent hand was not COMPLETE
-- ('POKER_TABLE_HAS_ACTIVE_HAND'). With nobody acting on their turn the hand never finished, so the table could never be
-- ended. The refusal is removed; nothing else in the function changes: same name, same argument, same result columns,
-- same lock on the table row, same answer for a table that is already closed (already_closed = true).
--
-- Closing mid-hand leaves every hand row exactly as it was (poker_hands, poker_hand_players, poker_hand_actions, and no
-- poker_hand_results row for the abandoned hand). Chips are only moved into poker_seats.stack when a hand is settled, so
-- the abandoned hand moves none: the standings of the closed table are the stacks before that hand began.
--
-- The function is replaced in place (create or replace), so its privileges stay as 20261208215947 set them: executable by
-- service_role only. They are stated again below and checked, so the transaction fails rather than leave it open to a
-- client role or closed to the server.
--
-- Safe to apply before the code that closes mid-hand is deployed (the code running today never asks for it). Apply this
-- before deploying that code: until then the server answers "a hand is in progress" for such a request.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.close_poker_table_atomically(
  p_poker_table_id uuid
)
returns table (
  poker_table_id uuid,
  closed_at timestamptz,
  already_closed boolean
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_closed_at timestamptz;
  v_new_closed_at timestamptz;
begin
  select poker_tables.closed_at into v_closed_at
  from poker_tables
  where poker_tables.poker_table_id = p_poker_table_id
  for update;

  if not found then
    raise exception 'POKER_TABLE_NOT_FOUND: no poker table exists for this id'
      using errcode = 'P0001';
  end if;

  if v_closed_at is not null then
    return query select p_poker_table_id, v_closed_at, true;
    return;
  end if;

  v_new_closed_at := now();
  update poker_tables set closed_at = v_new_closed_at
  where poker_tables.poker_table_id = p_poker_table_id;

  return query select p_poker_table_id, v_new_closed_at, false;
end;
$$;

revoke execute on function public.close_poker_table_atomically(uuid)
  from public, anon, authenticated;
grant execute on function public.close_poker_table_atomically(uuid)
  to service_role;

-- Fail, and roll everything back, rather than leave the function with the old refusal, open to a client role or closed to the server.
do $$
declare
  c_function constant regprocedure := 'public.close_poker_table_atomically(uuid)'::regprocedure;
begin
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'close_poker_table_atomically') <> 1 then
    raise exception 'POKER_CLOSE_UNEXPECTED_SIGNATURE';
  end if;
  if position('POKER_TABLE_HAS_ACTIVE_HAND' in pg_get_functiondef(c_function)) > 0 then
    raise exception 'POKER_CLOSE_STILL_REFUSES_ACTIVE_HAND';
  end if;
  if has_function_privilege('anon', c_function, 'execute')
     or has_function_privilege('authenticated', c_function, 'execute')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = c_function and a.grantee = 0) then
    raise exception 'POKER_CLOSE_CLIENT_CAN_EXECUTE';
  end if;
  if not has_function_privilege('service_role', c_function, 'execute') then
    raise exception 'POKER_CLOSE_SERVICE_ROLE_CANNOT_EXECUTE';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
