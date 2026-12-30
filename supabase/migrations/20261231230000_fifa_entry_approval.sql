-- URBANO Gaming: a FIFA tournament may ask for the organizer's approval before a player is in.
--
--   fifa_tournaments.entry_mode   'APPROVAL' (the organizer accepts each player) or 'DIRECT' (signing up is enough).
--   fifa_tournament_requests      who asked and is not in: waiting, or not accepted. An accepted request becomes an entry.
--
-- Entries stay what they were, the confirmed players: a request takes no place and is not in the draw.
-- Tournaments that already exist stay DIRECT. Apply before the code is published.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.fifa_tournaments
  add column if not exists entry_mode text not null default 'DIRECT' check (entry_mode in ('APPROVAL', 'DIRECT'));

create table if not exists public.fifa_tournament_requests (
  request_id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.fifa_tournaments (tournament_id) on delete cascade,
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  display_name text not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'REJECTED')),
  requested_at timestamptz not null default now(),
  unique (tournament_id, gaming_member_id)
);
create index if not exists fifa_tournament_requests_member_idx on public.fifa_tournament_requests (gaming_member_id);
alter table public.fifa_tournament_requests enable row level security;
revoke all on public.fifa_tournament_requests from public, anon, authenticated;
grant select, insert, update, delete on public.fifa_tournament_requests to service_role;

-- Returns where the member stands: REGISTERED, PENDING or REJECTED. Asking again changes nothing.
create or replace function public.join_fifa_tournament(p_tournament_id uuid, p_gaming_member_id uuid, p_display_name text)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_drawn boolean;
  v_limit integer;
  v_mode text;
  v_status text;
begin
  select drawn, player_limit, entry_mode into v_drawn, v_limit, v_mode
    from fifa_tournaments where tournament_id = p_tournament_id for update;
  if not found then
    raise exception 'FIFA_TOURNAMENT_NOT_FOUND';
  end if;
  if exists (select 1 from fifa_tournament_entries
              where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id) then
    return 'REGISTERED';
  end if;
  select status into v_status from fifa_tournament_requests
    where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id;
  if found then
    return v_status;
  end if;
  if v_drawn then
    raise exception 'FIFA_TOURNAMENT_CLOSED';
  end if;
  if (select count(*) from fifa_tournament_entries where tournament_id = p_tournament_id) >= v_limit then
    raise exception 'FIFA_TOURNAMENT_FULL';
  end if;
  if v_mode = 'APPROVAL' then
    insert into fifa_tournament_requests (tournament_id, gaming_member_id, display_name)
    values (p_tournament_id, p_gaming_member_id, p_display_name);
  else
    insert into fifa_tournament_entries (tournament_id, gaming_member_id, display_name)
    values (p_tournament_id, p_gaming_member_id, p_display_name);
  end if;
  update fifa_tournaments set version = version + 1 where tournament_id = p_tournament_id;
  return case when v_mode = 'APPROVAL' then 'PENDING' else 'REGISTERED' end;
end;
$$;

-- The organizer's answer. Someone not accepted may still be accepted later, while registration is open.
create or replace function public.decide_fifa_request(p_tournament_id uuid, p_request_id uuid, p_accept boolean)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_drawn boolean;
  v_limit integer;
  v_request fifa_tournament_requests%rowtype;
begin
  select drawn, player_limit into v_drawn, v_limit
    from fifa_tournaments where tournament_id = p_tournament_id for update;
  if not found then
    raise exception 'FIFA_TOURNAMENT_NOT_FOUND';
  end if;
  if v_drawn then
    raise exception 'FIFA_TOURNAMENT_CLOSED';
  end if;
  select * into v_request from fifa_tournament_requests
    where tournament_id = p_tournament_id and request_id = p_request_id;
  if not found then
    raise exception 'FIFA_REQUEST_NOT_FOUND';
  end if;
  if p_accept then
    if (select count(*) from fifa_tournament_entries where tournament_id = p_tournament_id) >= v_limit then
      raise exception 'FIFA_TOURNAMENT_FULL';
    end if;
    insert into fifa_tournament_entries (tournament_id, gaming_member_id, display_name)
    values (p_tournament_id, v_request.gaming_member_id, v_request.display_name);
    delete from fifa_tournament_requests where request_id = p_request_id;
  else
    update fifa_tournament_requests set status = 'REJECTED' where request_id = p_request_id;
  end if;
  update fifa_tournaments set version = version + 1 where tournament_id = p_tournament_id;
end;
$$;

-- Leaving also cancels a request that is still waiting. A "not accepted" answer stays.
create or replace function public.unregister_fifa_tournament(p_tournament_id uuid, p_gaming_member_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_drawn boolean;
begin
  select drawn into v_drawn from fifa_tournaments where tournament_id = p_tournament_id for update;
  if not found then
    raise exception 'FIFA_TOURNAMENT_NOT_FOUND';
  end if;
  if v_drawn then
    raise exception 'FIFA_TOURNAMENT_CLOSED';
  end if;
  delete from fifa_tournament_entries where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id;
  delete from fifa_tournament_requests
    where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id and status = 'PENDING';
  update fifa_tournaments set version = version + 1 where tournament_id = p_tournament_id;
end;
$$;

revoke execute on function public.join_fifa_tournament(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.decide_fifa_request(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.join_fifa_tournament(uuid, uuid, text) to service_role;
grant execute on function public.decide_fifa_request(uuid, uuid, boolean) to service_role;

do $$
declare
  v_function regprocedure;
begin
  foreach v_function in array array[
    'public.join_fifa_tournament(uuid, uuid, text)'::regprocedure,
    'public.decide_fifa_request(uuid, uuid, boolean)'::regprocedure,
    'public.unregister_fifa_tournament(uuid, uuid)'::regprocedure
  ] loop
    if has_function_privilege('anon', v_function, 'execute') or has_function_privilege('authenticated', v_function, 'execute') then
      raise exception 'FIFA_CLIENT_CAN_EXECUTE %', v_function;
    end if;
  end loop;
  if has_table_privilege('anon', 'public.fifa_tournament_requests', 'select, insert, update, delete')
     or has_table_privilege('authenticated', 'public.fifa_tournament_requests', 'select, insert, update, delete') then
    raise exception 'FIFA_CLIENT_CAN_REACH fifa_tournament_requests';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;

-- Check. Expected: columna 1, tabla 1, funciones 2, acceso_de_clientes 0.
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'fifa_tournaments' and column_name = 'entry_mode') as columna,
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'fifa_tournament_requests') as tabla,
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('join_fifa_tournament', 'decide_fifa_request')) as funciones,
  (select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name = 'fifa_tournament_requests' and grantee in ('anon', 'authenticated')) as acceso_de_clientes;
