-- URBANO Gaming: two organizer permissions (virtual, in person), a start time for tournaments, requests to start sooner,
-- and URBANO's cancellation. Server only. Apply before the code is published.
--
--   organizer_permissions     who may organize what. VIRTUAL: videogames. IN_PERSON: soccer, padel and other sports.
--   organizer_early_requests  an organizer asking to start in less than 24 hours; URBANO answers. An approval is used once.
--   starts_at                 when a tournament starts; empty on the ones made before this.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.organizer_permissions (
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  kind text not null check (kind in ('VIRTUAL', 'IN_PERSON')),
  granted_by_gaming_member_id uuid references public.gaming_members (gaming_member_id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (gaming_member_id, kind)
);

create table if not exists public.organizer_early_requests (
  request_id uuid primary key default gen_random_uuid(),
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  kind text not null check (kind in ('VIRTUAL', 'IN_PERSON')),
  name text not null check (char_length(name) between 1 and 80),
  starts_at timestamptz not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED', 'USED')),
  created_at timestamptz not null default now(),
  decided_by_gaming_member_id uuid references public.gaming_members (gaming_member_id) on delete set null,
  decided_at timestamptz
);
create unique index if not exists organizer_early_requests_one_pending
  on public.organizer_early_requests (gaming_member_id, kind) where status = 'PENDING';

alter table public.organizer_permissions enable row level security;
alter table public.organizer_early_requests enable row level security;
revoke all on public.organizer_permissions, public.organizer_early_requests from public, anon, authenticated;
grant select, insert, update, delete on public.organizer_permissions, public.organizer_early_requests to service_role;

alter table public.fifa_tournaments add column if not exists starts_at timestamptz;
alter table public.fifa_tournaments add column if not exists cancelled_at timestamptz;
alter table public.fifa_tournaments add column if not exists cancel_reason text;
alter table public.competitions add column if not exists starts_at timestamptz;

-- Who already organizes keeps doing so: URBANO's operators get both, whoever made a FIFA tournament gets VIRTUAL.
insert into public.organizer_permissions (gaming_member_id, kind)
select g.gaming_member_id, k.kind
  from public.authority_grants g cross join (values ('VIRTUAL'), ('IN_PERSON')) as k (kind)
 where g.authority_class = 'OPERATIONAL' and g.revoked_at is null
on conflict do nothing;
insert into public.organizer_permissions (gaming_member_id, kind)
select distinct m.gaming_member_id, 'VIRTUAL'
  from public.fifa_tournaments t join public.gaming_members m on m.auth_user_id = t.host_auth_user_id
on conflict do nothing;

-- Creating a competition: as before, or with the in-person permission.
create or replace function public.create_competition_atomically(
  p_organizer_gaming_member_id uuid,
  p_name text,
  p_activity_key text,
  p_public_code text
)
returns table (competition_id uuid, state text, created_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_competition_id uuid;
  v_created_at timestamptz;
begin
  if not exists (
    select 1 from authority_grants g
     where g.gaming_member_id = p_organizer_gaming_member_id and g.authority_class = 'OPERATIONAL' and g.revoked_at is null
  ) and not exists (
    select 1 from organizer_permissions p where p.gaming_member_id = p_organizer_gaming_member_id and p.kind = 'IN_PERSON'
  ) then
    raise exception 'OPERATIONAL_AUTHORITY_REQUIRED: creating a competition requires the in-person organizer permission'
      using errcode = 'P0001';
  end if;

  if p_activity_key <> 'SOCCER_5V5' then
    raise exception 'UNSUPPORTED_ACTIVITY_KEY: only SOCCER_5V5 is supported in Slice 001' using errcode = 'P0001';
  end if;

  if p_public_code is null or length(trim(p_public_code)) = 0 then
    raise exception 'PUBLIC_CODE_REQUIRED: an opaque public code is required' using errcode = 'P0001';
  end if;

  insert into competitions (organizer_gaming_member_id, name, activity_key, state, public_code)
  values (p_organizer_gaming_member_id, p_name, p_activity_key, 'DRAFT', p_public_code)
  returning competitions.competition_id, competitions.created_at into v_competition_id, v_created_at;

  return query select v_competition_id, 'DRAFT'::text, v_created_at;
end;
$$;

-- A competition with a start: between 24 hours and 14 days ahead. Sooner needs an approved request, spent here.
create or replace function public.create_dated_competition_atomically(
  p_organizer_gaming_member_id uuid,
  p_name text,
  p_activity_key text,
  p_public_code text,
  p_starts_at timestamptz,
  p_tournament_kind text default null,
  p_team_count integer default null
)
returns table (competition_id uuid, state text, created_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_made record;
  v_request uuid;
begin
  if p_starts_at is null or p_starts_at <= now() or p_starts_at > now() + interval '14 days' then
    raise exception 'START_OUT_OF_WINDOW: a competition starts within the next 14 days' using errcode = 'P0001';
  end if;

  if p_starts_at < now() + interval '24 hours' then
    select r.request_id into v_request
      from organizer_early_requests r
     where r.gaming_member_id = p_organizer_gaming_member_id and r.kind = 'IN_PERSON'
       and r.status = 'APPROVED' and r.starts_at <= p_starts_at
     order by r.created_at limit 1
     for update;
    if v_request is null then
      raise exception 'EARLY_START_NOT_APPROVED: starting in less than 24 hours needs URBANO''s approval' using errcode = 'P0001';
    end if;
    update organizer_early_requests r set status = 'USED' where r.request_id = v_request;
  end if;

  if p_tournament_kind is null then
    select * into strict v_made from create_competition_atomically(p_organizer_gaming_member_id, p_name, p_activity_key, p_public_code);
  else
    select * into strict v_made from create_structured_competition_atomically(
      p_organizer_gaming_member_id, p_name, p_activity_key, p_public_code, p_tournament_kind, p_team_count);
  end if;
  update competitions c set starts_at = p_starts_at where c.competition_id = v_made.competition_id;

  return query select v_made.competition_id, v_made.state, v_made.created_at;
end;
$$;
revoke all on function public.create_dated_competition_atomically(uuid, text, text, text, timestamptz, text, integer) from public, anon, authenticated;
grant execute on function public.create_dated_competition_atomically(uuid, text, text, text, timestamptz, text, integer) to service_role;

-- No match is scheduled before the competition starts.
create or replace function public.competition_fixture_reject_before_start()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.scheduled_at is not null and exists (
    select 1 from competitions c where c.competition_id = new.competition_id and c.starts_at > new.scheduled_at
  ) then
    raise exception 'BEFORE_COMPETITION_START: a match cannot be before the competition starts' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists competition_fixtures_not_before_start on public.competition_fixtures;
create trigger competition_fixtures_not_before_start
  before insert or update of scheduled_at on public.competition_fixtures
  for each row execute function public.competition_fixture_reject_before_start();

-- URBANO cancels a competition that has no champion yet, whoever organizes it.
create or replace function public.urbano_cancel_competition_atomically(p_competition_id uuid, p_actor_gaming_member_id uuid, p_reason text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_state text;
begin
  if not exists (
    select 1 from authority_grants g
     where g.gaming_member_id = p_actor_gaming_member_id and g.authority_class = 'OPERATIONAL' and g.revoked_at is null
  ) then
    raise exception 'OPERATIONAL_AUTHORITY_REQUIRED: only URBANO cancels another organizer''s competition' using errcode = 'P0001';
  end if;
  if p_reason is null or length(trim(p_reason)) = 0 then
    raise exception 'REASON_REQUIRED: cancelling a competition requires a reason' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('competition_scope:' || p_competition_id::text));
  select c.state into v_state from competitions c where c.competition_id = p_competition_id for update;
  if v_state is null then
    raise exception 'COMPETITION_NOT_FOUND: no such competition exists' using errcode = 'P0001';
  end if;
  if v_state = 'CANCELLED_WITHOUT_CHAMPION' then return v_state; end if;
  if v_state = 'COMPLETE' then
    raise exception 'COMPETITION_NOT_CANCELLABLE: a finished competition stays finished' using errcode = 'P0001';
  end if;

  update competitions
     set state = 'CANCELLED_WITHOUT_CHAMPION', cancelled_reason = p_reason,
         cancelled_by_gaming_member_id = p_actor_gaming_member_id, cancelled_at = now()
   where competitions.competition_id = p_competition_id;

  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used,
    target_type, target_id, occurred_at, previous_reference, resulting_reference, outcome, reason
  ) values (
    'URBANO_CANCEL_COMPETITION', 'GAMING_MEMBER', p_actor_gaming_member_id, 'OPERATIONAL',
    'competitions', p_competition_id, now(),
    jsonb_build_object('table', 'competitions', 'id', p_competition_id, 'state', v_state),
    jsonb_build_object('table', 'competitions', 'id', p_competition_id, 'state', 'CANCELLED_WITHOUT_CHAMPION'),
    'SUCCESS', p_reason
  );
  return 'CANCELLED_WITHOUT_CHAMPION';
end;
$$;
revoke all on function public.urbano_cancel_competition_atomically(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.urbano_cancel_competition_atomically(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';

commit;

-- Check. Expected: tablas 2, columnas 4, funciones 2, aviso 1, acceso_de_clientes 0.
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('organizer_permissions', 'organizer_early_requests')) as tablas,
  (select count(*) from information_schema.columns where table_schema = 'public' and ((table_name = 'fifa_tournaments' and column_name in ('starts_at', 'cancelled_at', 'cancel_reason')) or (table_name = 'competitions' and column_name = 'starts_at'))) as columnas,
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('create_dated_competition_atomically', 'urbano_cancel_competition_atomically')) as funciones,
  (select count(*) from pg_trigger where tgname = 'competition_fixtures_not_before_start') as aviso,
  (select count(*) from information_schema.role_table_grants where table_schema = 'public' and table_name in ('organizer_permissions', 'organizer_early_requests') and grantee in ('anon', 'authenticated')) as acceso_de_clientes;
