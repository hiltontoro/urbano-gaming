-- URBANO Poker: the Poker-owned database objects belong to the server.
--
-- Every Poker read and write goes through the Next.js server, which uses the service key. The browser never talks to
-- these objects: lib/gaming/poker/db/supabasePokerRepository.ts only SELECTs the six tables and calls the seven
-- functions below, always as service_role.
--
-- A database built only from this repository's migrations nevertheless left all of it open to the public key: the six
-- tables had row level security OFF and every table privilege for anon and authenticated (through the platform's default
-- privileges), and the seven functions were executable by PUBLIC. That includes the columns that must never leave the
-- server: poker_hands.deck_order, poker_tables.host_token and poker_seats.participant_token. The protection of these
-- objects must come from the migrations themselves.
--
-- This migration makes the boundary explicit and reproducible:
--   1. row level security ON for the six Poker tables (no policies: nothing but the server may reach them);
--   2. no table privilege of any kind for PUBLIC, anon or authenticated. That includes TRUNCATE and REFERENCES, which
--      act on the whole table and are not subject to row level security, and TRIGGER and MAINTAIN;
--   3. no EXECUTE on the seven Poker functions for PUBLIC, anon or authenticated;
--   4. service_role keeps EXECUTE on the seven functions and the table operations the server performs.
--
-- Nothing else is touched: only the six tables and the seven functions named below. No function body, table definition,
-- constraint, row, policy or default privilege changes. service_role is not narrowed: the grants in step 4 only restate
-- what it must keep (it receives no DELETE or TRUNCATE here).
--
-- The file opens and commits its own transaction: applied as written, a failed precondition or postcondition leaves the
-- database exactly as it was. Running it again changes nothing. A table that already has row level security on is not
-- altered, so on a database where the tables are already protected this file takes no table lock.

begin;
set local lock_timeout = '5s';        -- enabling RLS takes ACCESS EXCLUSIVE on a table: fail fast instead of queueing
set local statement_timeout = '30s';

-- 0. Preconditions: stop on anything this migration was not written for.
do $$
declare
  c_tables constant text[] := array[
    'poker_tables', 'poker_seats', 'poker_hands', 'poker_hand_players', 'poker_hand_actions', 'poker_hand_results'];
  c_functions constant text[] := array[
    'create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer)',
    'join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone)',
    'deal_poker_hand_atomically(uuid, uuid, integer, integer[], jsonb)',
    'start_poker_hand_atomically(uuid, uuid, integer, integer[], integer, integer, integer, jsonb)',
    'apply_player_action_atomically(uuid, integer, text, integer, text)',
    'settle_showdown_atomically(uuid, jsonb, jsonb, jsonb)',
    'close_poker_table_atomically(uuid)'];
  v_bad text;
begin
  select string_agg(r, ', ') into v_bad from unnest(array['anon', 'authenticated', 'service_role']) r
   where not exists (select 1 from pg_roles where rolname = r);
  if v_bad is not null then raise exception 'POKER_BOUNDARY_ROLE_MISSING: %', v_bad; end if;

  -- with row level security on and no policy, only a role that bypasses it can work: the server's role must
  if not exists (select 1 from pg_roles where rolname = 'service_role' and rolbypassrls) then
    raise exception 'POKER_BOUNDARY_SERVICE_ROLE_MUST_BYPASS_RLS';
  end if;

  select string_agg(t, ', ') into v_bad from unnest(c_tables) t
   where not exists (select 1 from pg_class c
                      where c.relnamespace = 'public'::regnamespace and c.relname = t and c.relkind = 'r');
  if v_bad is not null then raise exception 'POKER_BOUNDARY_TABLE_MISSING: %', v_bad; end if;

  -- a policy or FORCE on these tables would mean someone designed client access: that needs a decision, not this file
  select string_agg(c.relname, ', ') into v_bad from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relname = any (c_tables)
     and (c.relforcerowsecurity or exists (select 1 from pg_policy p where p.polrelid = c.oid));
  if v_bad is not null then raise exception 'POKER_BOUNDARY_UNEXPECTED_POLICY_OR_FORCE: %', v_bad; end if;

  -- the seven names must resolve to exactly the seven signatures handled below: none missing, no extra overload
  select string_agg(f, '; ') into v_bad from unnest(c_functions) f
   where not exists (select 1 from pg_proc p
                      where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
                        and p.proname || '(' || oidvectortypes(p.proargtypes) || ')' = f);
  if v_bad is not null then raise exception 'POKER_BOUNDARY_FUNCTION_MISSING: %', v_bad; end if;

  select string_agg(p.proname || '(' || oidvectortypes(p.proargtypes) || ')', '; ') into v_bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in (select split_part(f, '(', 1) from unnest(c_functions) f)
     and p.proname || '(' || oidvectortypes(p.proargtypes) || ')' <> all (c_functions);
  if v_bad is not null then raise exception 'POKER_BOUNDARY_UNEXPECTED_FUNCTION_SIGNATURE: %', v_bad; end if;
end $$;

-- 1. Row level security on. No policy is created: these tables are for the server only.
--    ALTER TABLE takes ACCESS EXCLUSIVE even when there is nothing to change, so a table that already has row level
--    security on is left alone (step 5 verifies all six either way).
do $$
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.poker_tables'::regclass) then
    alter table public.poker_tables enable row level security;
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.poker_seats'::regclass) then
    alter table public.poker_seats enable row level security;
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.poker_hands'::regclass) then
    alter table public.poker_hands enable row level security;
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.poker_hand_players'::regclass) then
    alter table public.poker_hand_players enable row level security;
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.poker_hand_actions'::regclass) then
    alter table public.poker_hand_actions enable row level security;
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.poker_hand_results'::regclass) then
    alter table public.poker_hand_results enable row level security;
  end if;
end $$;

-- 2. Client roles keep no table privilege (revoking on the table also removes column-level grants made by the table
--    owner; step 5 fails on any that would remain).
revoke all on table
  public.poker_tables,
  public.poker_seats,
  public.poker_hands,
  public.poker_hand_players,
  public.poker_hand_actions,
  public.poker_hand_results
  from public, anon, authenticated;

-- 3. Client roles may not execute the Poker functions (PostgreSQL grants EXECUTE to PUBLIC on every new function).
revoke execute on function public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer)
  from public, anon, authenticated;
revoke execute on function public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone)
  from public, anon, authenticated;
revoke execute on function public.deal_poker_hand_atomically(uuid, uuid, integer, integer[], jsonb)
  from public, anon, authenticated;
revoke execute on function public.start_poker_hand_atomically(uuid, uuid, integer, integer[], integer, integer, integer, jsonb)
  from public, anon, authenticated;
revoke execute on function public.apply_player_action_atomically(uuid, integer, text, integer, text)
  from public, anon, authenticated;
revoke execute on function public.settle_showdown_atomically(uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
revoke execute on function public.close_poker_table_atomically(uuid)
  from public, anon, authenticated;

-- 4. The server keeps what it uses: EXECUTE on the seven functions by name, and its table operations.
grant execute on function public.create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer)
  to service_role;
grant execute on function public.join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone)
  to service_role;
grant execute on function public.deal_poker_hand_atomically(uuid, uuid, integer, integer[], jsonb)
  to service_role;
grant execute on function public.start_poker_hand_atomically(uuid, uuid, integer, integer[], integer, integer, integer, jsonb)
  to service_role;
grant execute on function public.apply_player_action_atomically(uuid, integer, text, integer, text)
  to service_role;
grant execute on function public.settle_showdown_atomically(uuid, jsonb, jsonb, jsonb)
  to service_role;
grant execute on function public.close_poker_table_atomically(uuid)
  to service_role;

--    Table operations the repository and the seven functions perform (UPDATE also covers SELECT ... FOR UPDATE):
--    rows are created and changed in four tables; actions and results are only ever added and read.
grant select, insert, update on table
  public.poker_tables,
  public.poker_seats,
  public.poker_hands,
  public.poker_hand_players
  to service_role;
grant select, insert on table
  public.poker_hand_actions,
  public.poker_hand_results
  to service_role;

-- 5. Postconditions: fail (and roll everything back) instead of leaving a gap.
do $$
declare
  c_tables constant text[] := array[
    'poker_tables', 'poker_seats', 'poker_hands', 'poker_hand_players', 'poker_hand_actions', 'poker_hand_results'];
  c_functions constant text[] := array[
    'create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer)',
    'join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone)',
    'deal_poker_hand_atomically(uuid, uuid, integer, integer[], jsonb)',
    'start_poker_hand_atomically(uuid, uuid, integer, integer[], integer, integer, integer, jsonb)',
    'apply_player_action_atomically(uuid, integer, text, integer, text)',
    'settle_showdown_atomically(uuid, jsonb, jsonb, jsonb)',
    'close_poker_table_atomically(uuid)'];
  c_clients constant oid[] := array[
    0::oid,  -- PUBLIC
    (select oid from pg_roles where rolname = 'anon'),
    (select oid from pg_roles where rolname = 'authenticated')];
  v_bad text;
begin
  -- tables: RLS on, not forced, no policy; nothing effective and nothing listed for a client role, table or column
  select string_agg(format('%s: %s', x.relname, x.problem), '; ') into v_bad from (
    select c.relname, case
      when not c.relrowsecurity then 'RLS_OFF'
      when c.relforcerowsecurity then 'RLS_FORCED'
      when exists (select 1 from pg_policy p where p.polrelid = c.oid) then 'POLICY_PRESENT'
      when has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')
        then 'ANON_PRIVILEGE'
      when has_table_privilege('authenticated', c.oid, 'select,insert,update,delete,truncate,references,trigger')
        then 'AUTHENTICATED_PRIVILEGE'
      when has_any_column_privilege('anon', c.oid, 'select,insert,update,references')
        or has_any_column_privilege('authenticated', c.oid, 'select,insert,update,references')
        then 'COLUMN_PRIVILEGE'
      -- any privilege type at all in the table's own list (this is what catches MAINTAIN and future types)
      when exists (select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                    where a.grantee = any (c_clients))
        then 'CLIENT_GRANTEE_IN_TABLE_ACL'
      when exists (select 1 from pg_attribute t, aclexplode(t.attacl) a
                    where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped and a.grantee = any (c_clients))
        then 'CLIENT_GRANTEE_IN_COLUMN_ACL'
    end as problem
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any (c_tables)) x
  where x.problem is not null;
  if v_bad is not null then raise exception 'POKER_BOUNDARY_TABLE_GAP: %', v_bad; end if;

  if (select count(*) from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relname = any (c_tables) and c.relkind = 'r') <> 6 then
    raise exception 'POKER_BOUNDARY_TABLE_COUNT';
  end if;

  -- MAINTAIN exists from PostgreSQL 17: also rule out an effective one (the privilege name is unknown before 17)
  if current_setting('server_version_num')::int >= 170000 then
    select string_agg(format('%s: %s', c.relname, r), '; ') into v_bad
      from pg_class c cross join unnest(array['anon', 'authenticated']) r
     where c.relnamespace = 'public'::regnamespace and c.relname = any (c_tables)
       and has_table_privilege(r, c.oid, 'maintain');
    if v_bad is not null then raise exception 'POKER_BOUNDARY_TABLE_GAP: MAINTAIN %', v_bad; end if;
  end if;

  -- functions: every signature that carries one of the seven names, so an overlooked overload cannot stay open
  select string_agg(format('%s: %s', x.signature, x.problem), '; ') into v_bad from (
    select p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as signature, case
      when p.proname || '(' || oidvectortypes(p.proargtypes) || ')' <> all (c_functions) then 'UNEXPECTED_SIGNATURE'
      when has_function_privilege('anon', p.oid, 'execute') then 'ANON_EXECUTE'
      when has_function_privilege('authenticated', p.oid, 'execute') then 'AUTHENTICATED_EXECUTE'
      when exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                    where a.grantee = any (c_clients))
        then 'CLIENT_GRANTEE_IN_FUNCTION_ACL'
      when not has_function_privilege('service_role', p.oid, 'execute') then 'SERVICE_ROLE_CANNOT_EXECUTE'
    end as problem
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in (select split_part(f, '(', 1) from unnest(c_functions) f)) x
  where x.problem is not null;
  if v_bad is not null then raise exception 'POKER_BOUNDARY_FUNCTION_GAP: %', v_bad; end if;

  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname || '(' || oidvectortypes(p.proargtypes) || ')' = any (c_functions)) <> 7 then
    raise exception 'POKER_BOUNDARY_FUNCTION_COUNT';
  end if;

  -- the server can still do its work
  select string_agg(format('%s: %s', e.name, p.priv), '; ') into v_bad
    from (values
      ('poker_tables',       array['SELECT', 'INSERT', 'UPDATE']),
      ('poker_seats',        array['SELECT', 'INSERT', 'UPDATE']),
      ('poker_hands',        array['SELECT', 'INSERT', 'UPDATE']),
      ('poker_hand_players', array['SELECT', 'INSERT', 'UPDATE']),
      ('poker_hand_actions', array['SELECT', 'INSERT']),
      ('poker_hand_results', array['SELECT', 'INSERT'])) as e(name, privs)
    cross join lateral unnest(e.privs) as p(priv)
   where not has_table_privilege('service_role', ('public.' || e.name)::regclass, p.priv);
  if v_bad is not null then raise exception 'POKER_BOUNDARY_SERVICE_ROLE_LOST: %', v_bad; end if;
end $$;

commit;
