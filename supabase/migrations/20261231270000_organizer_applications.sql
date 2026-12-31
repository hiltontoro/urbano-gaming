-- URBANO Gaming: an application to organize says virtual or in person, and approving it gives that organizer permission.
-- A virtual applicant is not asked about a venue. The three confirmations are no longer asked. Removing an organizer's
-- access removes the permission. The old submit function stays for the code still running while this is applied.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.competition_host_applications add column if not exists organizer_kind text not null default 'IN_PERSON'
  check (organizer_kind in ('VIRTUAL', 'IN_PERSON'));
alter table public.competition_host_applications
  alter column venue_name drop not null,
  alter column playing_fields drop not null,
  alter column expected_window drop not null,
  alter column expected_team_count drop not null,
  alter column confirm_all_adults drop not null,
  alter column confirm_independent_scorekeepers drop not null,
  alter column confirm_pilot_exclusions drop not null;
alter table public.competition_host_applications drop constraint if exists competition_host_applications_in_person_venue;
alter table public.competition_host_applications add constraint competition_host_applications_in_person_venue
  check (organizer_kind = 'VIRTUAL' or (venue_name is not null and playing_fields is not null and expected_window is not null and expected_team_count is not null));

create or replace function competition_host_guard_application_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.host_application_id is distinct from new.host_application_id
     or old.public_code is distinct from new.public_code
     or old.gaming_member_id is distinct from new.gaming_member_id
     or old.venue_name is distinct from new.venue_name
     or old.city_area is distinct from new.city_area
     or old.playing_fields is distinct from new.playing_fields
     or old.venue_description is distinct from new.venue_description
     or old.expected_window is distinct from new.expected_window
     or old.expected_team_count is distinct from new.expected_team_count
     or old.confirm_all_adults is distinct from new.confirm_all_adults
     or old.confirm_independent_scorekeepers is distinct from new.confirm_independent_scorekeepers
     or old.confirm_pilot_exclusions is distinct from new.confirm_pilot_exclusions
     or old.contact_name is distinct from new.contact_name
     or old.contact_phone is distinct from new.contact_phone
     or old.contact_email is distinct from new.contact_email
     or old.venue_address is distinct from new.venue_address
     or old.organizer_kind is distinct from new.organizer_kind
     or old.submitted_at is distinct from new.submitted_at then
    raise exception 'HOST_HISTORY_IMMUTABLE: a submitted host application cannot be edited' using errcode = 'P0001';
  end if;

  -- The only legal move is PENDING -> APPROVED | REJECTED | WITHDRAWN.
  if old.state <> 'PENDING' or new.state = 'PENDING' then
    raise exception 'HOST_HISTORY_IMMUTABLE: a decided or withdrawn host application cannot change' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create or replace function public.submit_organizer_application_atomically(
  p_gaming_member_id uuid,
  p_kind text,
  p_venue_name text,
  p_city_area text,
  p_playing_fields integer,
  p_venue_description text,
  p_expected_window text,
  p_expected_team_count integer,
  p_contact_name text,
  p_contact_phone text,
  p_contact_email text,
  p_venue_address text
)
returns table (public_code text, state text, submitted_at timestamptz)
language plpgsql
set search_path = public
as $$
declare
  v_venue text := btrim(coalesce(p_venue_name, ''));
  v_city text := btrim(coalesce(p_city_area, ''));
  v_description text := btrim(coalesce(p_venue_description, ''));
  v_window text := btrim(coalesce(p_expected_window, ''));
  v_contact text := btrim(coalesce(p_contact_name, ''));
  v_phone text := btrim(coalesce(p_contact_phone, ''));
  v_email text := btrim(coalesce(p_contact_email, ''));
  v_address text := btrim(coalesce(p_venue_address, ''));
  v_application_id uuid;
  v_code text;
  v_submitted_at timestamptz;
begin
  if p_kind is null or p_kind not in ('VIRTUAL', 'IN_PERSON') then
    raise exception 'INVALID_HOST_APPLICATION: organizer_kind' using errcode = 'P0001';
  end if;
  if p_kind = 'IN_PERSON' and length(v_venue) not between 2 and 80 then
    raise exception 'INVALID_HOST_APPLICATION: venue_name' using errcode = 'P0001';
  end if;
  if length(v_city) not between 2 and 80 then
    raise exception 'INVALID_HOST_APPLICATION: city_area' using errcode = 'P0001';
  end if;
  if p_kind = 'IN_PERSON' and (p_playing_fields is null or p_playing_fields not between 1 and 50) then
    raise exception 'INVALID_HOST_APPLICATION: playing_fields' using errcode = 'P0001';
  end if;
  if length(v_description) not between 20 and 800 then
    raise exception 'INVALID_HOST_APPLICATION: venue_description' using errcode = 'P0001';
  end if;
  if p_kind = 'IN_PERSON' and length(v_window) not between 3 and 100 then
    raise exception 'INVALID_HOST_APPLICATION: expected_window' using errcode = 'P0001';
  end if;
  if p_kind = 'IN_PERSON' and (p_expected_team_count is null or p_expected_team_count not between 4 and 16) then
    raise exception 'INVALID_HOST_APPLICATION: expected_team_count' using errcode = 'P0001';
  end if;
  if length(v_contact) not between 2 and 80 then
    raise exception 'INVALID_HOST_APPLICATION: contact_name' using errcode = 'P0001';
  end if;
  if length(v_phone) > 30 or v_phone !~ '^\+?[0-9 ().-]+$' or length(regexp_replace(v_phone, '[^0-9]', '', 'g')) not between 8 and 15 then
    raise exception 'INVALID_HOST_APPLICATION: contact_phone' using errcode = 'P0001';
  end if;
  if length(v_email) > 254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'INVALID_HOST_APPLICATION: contact_email' using errcode = 'P0001';
  end if;
  if p_kind = 'IN_PERSON' and length(v_address) not between 5 and 160 then
    raise exception 'INVALID_HOST_APPLICATION: venue_address' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('host_scope:' || p_gaming_member_id::text));

  perform 1 from gaming_members where gaming_members.gaming_member_id = p_gaming_member_id;
  if not found then
    raise exception 'GAMING_MEMBER_NOT_FOUND: no such Gaming Member' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from competition_host_applications a
    where a.gaming_member_id = p_gaming_member_id and a.state in ('PENDING', 'APPROVED')
  ) then
    raise exception 'HOST_APPLICATION_ALREADY_ACTIVE: you already have a host application that is under review or approved'
      using errcode = 'P0001';
  end if;

  v_submitted_at := now();

  insert into competition_host_applications (
    gaming_member_id, organizer_kind, venue_name, city_area, playing_fields, venue_description,
    expected_window, expected_team_count, confirm_all_adults,
    confirm_independent_scorekeepers, confirm_pilot_exclusions, submitted_at,
    contact_name, contact_phone, contact_email, venue_address
  )
  values (
    p_gaming_member_id, p_kind, case when p_kind = 'IN_PERSON' then v_venue end, v_city,
    case when p_kind = 'IN_PERSON' then p_playing_fields end, v_description,
    case when p_kind = 'IN_PERSON' then v_window end, case when p_kind = 'IN_PERSON' then p_expected_team_count end,
    null, null, null, v_submitted_at,
    v_contact, v_phone, v_email, case when p_kind = 'IN_PERSON' then v_address end
  )
  returning competition_host_applications.host_application_id, competition_host_applications.public_code
  into v_application_id, v_code;

  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used,
    target_type, target_id, occurred_at, resulting_reference, outcome, reason
  )
  values (
    'HOST_APPLICATION_SUBMITTED', 'GAMING_MEMBER', p_gaming_member_id, null,
    'competition_host_applications', v_application_id, v_submitted_at,
    jsonb_build_object('table', 'competition_host_applications', 'id', v_application_id, 'state', 'PENDING'),
    'SUCCESS', null
  );

  return query select v_code, 'PENDING'::text, v_submitted_at;
end;
$$;

revoke all on function public.submit_organizer_application_atomically(uuid, text, text, text, integer, text, text, integer, text, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_organizer_application_atomically(uuid, text, text, text, integer, text, text, integer, text, text, text, text) to service_role;

-- Approving an application gives its permission. Neither of these two is callable from a browser.
create or replace function public.competition_host_grant_organizer_permission()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.state = 'APPROVED' and old.state is distinct from 'APPROVED' then
    insert into organizer_permissions (gaming_member_id, kind, granted_by_gaming_member_id)
    values (new.gaming_member_id, new.organizer_kind, new.decided_by_gaming_member_id)
    on conflict do nothing;
  end if;
  return null;
end;
$$;
drop trigger if exists competition_host_applications_grant_permission on public.competition_host_applications;
create trigger competition_host_applications_grant_permission
  after update of state on public.competition_host_applications
  for each row execute function public.competition_host_grant_organizer_permission();

-- Removing an organizer's access removes it.
create or replace function public.competition_host_remove_organizer_permission()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.state = 'REVOKED' and old.state is distinct from 'REVOKED' then
    delete from organizer_permissions p using competition_host_applications a
     where a.host_application_id = new.host_application_id and p.gaming_member_id = new.gaming_member_id and p.kind = a.organizer_kind;
  end if;
  return null;
end;
$$;
drop trigger if exists competition_host_capabilities_remove_permission on public.competition_host_capabilities;
create trigger competition_host_capabilities_remove_permission
  after update of state on public.competition_host_capabilities
  for each row execute function public.competition_host_remove_organizer_permission();

revoke all on function public.competition_host_grant_organizer_permission() from public, anon, authenticated;
revoke all on function public.competition_host_remove_organizer_permission() from public, anon, authenticated;

-- Who is already approved keeps organizing, in person.
insert into public.organizer_permissions (gaming_member_id, kind, granted_by_gaming_member_id)
select a.gaming_member_id, a.organizer_kind, a.decided_by_gaming_member_id
  from public.competition_host_applications a
  join public.competition_host_capabilities c on c.host_application_id = a.host_application_id
 where a.state = 'APPROVED' and c.state <> 'REVOKED'
on conflict do nothing;

notify pgrst, 'reload schema';

commit;

-- Check. Expected: columna 1, funcion 1, avisos 2, sin_permiso 0, acceso_de_clientes 0.
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'competition_host_applications' and column_name = 'organizer_kind') as columna,
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'submit_organizer_application_atomically') as funcion,
  (select count(*) from pg_trigger where tgname in ('competition_host_applications_grant_permission', 'competition_host_capabilities_remove_permission')) as avisos,
  (select count(*) from public.competition_host_applications a join public.competition_host_capabilities c on c.host_application_id = a.host_application_id
    where a.state = 'APPROVED' and c.state <> 'REVOKED'
      and not exists (select 1 from public.organizer_permissions p where p.gaming_member_id = a.gaming_member_id and p.kind = a.organizer_kind)) as sin_permiso,
  (select count(*) from pg_proc f where f.pronamespace = 'public'::regnamespace
      and f.proname in ('submit_organizer_application_atomically', 'competition_host_grant_organizer_permission', 'competition_host_remove_organizer_permission')
      and (has_function_privilege('anon', f.oid, 'EXECUTE') or has_function_privilege('authenticated', f.oid, 'EXECUTE'))) as acceso_de_clientes;
