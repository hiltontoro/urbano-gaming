-- Founder decision 2026-12-11: an application to host must say who to contact and where the venue is, so URBANO can check it is real before approving it.
--
-- Applications submitted before this migration keep NULL in the four new columns (nothing is invented for them); every new one carries all four, checked by
-- submit_host_application_atomically, whose 10-argument form is dropped so that no path can submit without them. The application code that sends the new
-- arguments is deployed together with this migration (Become a Host is closed while BECOME_A_HOST_SCHEMA_READY is unset).
--
-- The new columns are personal data. Only the applicant (get_host_status) and an active PRODUCT_GOVERNANCE reviewer (list_host_applications_for_review)
-- receive them; they are not written to audit events. Like the rest of a submitted application they cannot be edited afterwards.
--
-- The three functions are restated from 20261007215002 / 20261007215004 with the four values added; nothing else in them changes.

alter table competition_host_applications
  add column contact_name text null,
  add column contact_phone text null,
  add column contact_email text null,
  add column venue_address text null,
  add constraint competition_host_applications_contact_name_shape
    check (contact_name is null or length(btrim(contact_name)) between 2 and 80),
  add constraint competition_host_applications_contact_phone_shape
    check (contact_phone is null or (length(contact_phone) <= 30 and contact_phone ~ '^\+?[0-9 ().-]+$'
      and length(regexp_replace(contact_phone, '[^0-9]', '', 'g')) between 8 and 15)),
  add constraint competition_host_applications_contact_email_shape
    check (contact_email is null or (length(contact_email) <= 254 and contact_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  add constraint competition_host_applications_venue_address_shape
    check (venue_address is null or length(btrim(venue_address)) between 5 and 160);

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

drop function submit_host_application_atomically(uuid, text, text, integer, text, text, integer, boolean, boolean, boolean);

create function submit_host_application_atomically(
  p_gaming_member_id uuid,
  p_venue_name text,
  p_city_area text,
  p_playing_fields integer,
  p_venue_description text,
  p_expected_window text,
  p_expected_team_count integer,
  p_confirm_all_adults boolean,
  p_confirm_independent_scorekeepers boolean,
  p_confirm_pilot_exclusions boolean,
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
  if length(v_venue) not between 2 and 80 then
    raise exception 'INVALID_HOST_APPLICATION: venue_name' using errcode = 'P0001';
  end if;
  if length(v_city) not between 2 and 80 then
    raise exception 'INVALID_HOST_APPLICATION: city_area' using errcode = 'P0001';
  end if;
  if p_playing_fields is null or p_playing_fields not between 1 and 50 then
    raise exception 'INVALID_HOST_APPLICATION: playing_fields' using errcode = 'P0001';
  end if;
  if length(v_description) not between 20 and 800 then
    raise exception 'INVALID_HOST_APPLICATION: venue_description' using errcode = 'P0001';
  end if;
  if length(v_window) not between 3 and 100 then
    raise exception 'INVALID_HOST_APPLICATION: expected_window' using errcode = 'P0001';
  end if;
  if p_expected_team_count is null or p_expected_team_count not between 4 and 16 then
    raise exception 'INVALID_HOST_APPLICATION: expected_team_count' using errcode = 'P0001';
  end if;
  if p_confirm_all_adults is distinct from true
     or p_confirm_independent_scorekeepers is distinct from true
     or p_confirm_pilot_exclusions is distinct from true then
    raise exception 'INVALID_HOST_APPLICATION: confirmations' using errcode = 'P0001';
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
  if length(v_address) not between 5 and 160 then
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
    gaming_member_id, venue_name, city_area, playing_fields, venue_description,
    expected_window, expected_team_count, confirm_all_adults,
    confirm_independent_scorekeepers, confirm_pilot_exclusions, submitted_at,
    contact_name, contact_phone, contact_email, venue_address
  )
  values (
    p_gaming_member_id, v_venue, v_city, p_playing_fields, v_description,
    v_window, p_expected_team_count, true, true, true, v_submitted_at,
    v_contact, v_phone, v_email, v_address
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

-- A function's result columns cannot be changed in place: the two reads are dropped and created again.
drop function get_host_status(uuid);

create function get_host_status(p_gaming_member_id uuid)
returns table (
  public_code text,
  state text,
  venue_name text,
  city_area text,
  playing_fields integer,
  venue_description text,
  expected_window text,
  expected_team_count integer,
  submitted_at timestamptz,
  decided_at timestamptz,
  withdrawn_at timestamptz,
  capability_state text,
  competition_name text,
  competition_public_code text,
  competition_state text,
  contact_name text,
  contact_phone text,
  contact_email text,
  venue_address text
)
language sql
stable
set search_path = public
as $$
  select a.public_code, a.state, a.venue_name, a.city_area, a.playing_fields, a.venue_description,
         a.expected_window, a.expected_team_count, a.submitted_at, a.decided_at, a.withdrawn_at,
         cap.state, comp.name, comp.public_code, comp.state,
         a.contact_name, a.contact_phone, a.contact_email, a.venue_address
    from competition_host_applications a
    left join competition_host_capabilities cap on cap.host_application_id = a.host_application_id
    left join competitions comp on comp.competition_id = cap.competition_id
   where a.gaming_member_id = p_gaming_member_id
   order by (a.state in ('PENDING', 'APPROVED')) desc, a.submitted_at desc
   limit 1;
$$;

drop function list_host_applications_for_review(uuid, text);

create function list_host_applications_for_review(
  p_reviewer_gaming_member_id uuid,
  p_view text
)
returns table (
  public_code text,
  state text,
  applicant_display_name text,
  venue_name text,
  city_area text,
  playing_fields integer,
  venue_description text,
  expected_window text,
  expected_team_count integer,
  submitted_at timestamptz,
  decided_at timestamptz,
  decided_by_display_name text,
  decision_reason text,
  withdrawn_at timestamptz,
  capability_state text,
  capability_granted_at timestamptz,
  capability_consumed_at timestamptz,
  capability_revoked_at timestamptz,
  capability_revoke_reason text,
  competition_name text,
  competition_state text,
  contact_name text,
  contact_phone text,
  contact_email text,
  venue_address text
)
language plpgsql
stable
set search_path = public
as $$
begin
  if p_view is null or p_view not in ('PENDING', 'ACTIVE', 'HISTORY') then
    raise exception 'INVALID_HOST_REVIEW_VIEW: view must be PENDING, ACTIVE or HISTORY' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from authority_grants g
    where g.gaming_member_id = p_reviewer_gaming_member_id
      and g.authority_class = 'PRODUCT_GOVERNANCE' and g.revoked_at is null
  ) then
    raise exception 'GOVERNANCE_AUTHORITY_REQUIRED: only an active Product Governance reviewer may review host applications'
      using errcode = 'P0001';
  end if;

  return query
  select a.public_code, a.state, applicant.display_name, a.venue_name, a.city_area, a.playing_fields,
         a.venue_description, a.expected_window, a.expected_team_count, a.submitted_at, a.decided_at,
         reviewer.display_name, a.decision_reason, a.withdrawn_at,
         cap.state, cap.granted_at, cap.consumed_at, cap.revoked_at, cap.revoke_reason,
         comp.name, comp.state,
         a.contact_name, a.contact_phone, a.contact_email, a.venue_address
    from competition_host_applications a
    join gaming_members applicant on applicant.gaming_member_id = a.gaming_member_id
    left join gaming_members reviewer on reviewer.gaming_member_id = a.decided_by_gaming_member_id
    left join competition_host_capabilities cap on cap.host_application_id = a.host_application_id
    left join competitions comp on comp.competition_id = cap.competition_id
   where (p_view = 'PENDING' and a.state = 'PENDING')
      or (p_view = 'ACTIVE' and a.state = 'APPROVED' and cap.state in ('AVAILABLE', 'CONSUMED'))
      or (p_view = 'HISTORY' and (a.state = 'REJECTED' or (a.state = 'APPROVED' and cap.state = 'REVOKED')))
   order by case when p_view = 'PENDING' then a.submitted_at end asc,
            case when p_view = 'ACTIVE' then cap.granted_at end desc,
            case when p_view = 'HISTORY' then coalesce(cap.revoked_at, a.decided_at) end desc
   limit (case when p_view = 'ACTIVE' then 100000 else 200 end);
end;
$$;

revoke all on function submit_host_application_atomically(uuid, text, text, integer, text, text, integer, boolean, boolean, boolean, text, text, text, text) from public, anon, authenticated;
revoke all on function get_host_status(uuid) from public, anon, authenticated;
revoke all on function list_host_applications_for_review(uuid, text) from public, anon, authenticated;

grant execute on function submit_host_application_atomically(uuid, text, text, integer, text, text, integer, boolean, boolean, boolean, text, text, text, text) to service_role;
grant execute on function get_host_status(uuid) to service_role;
grant execute on function list_host_applications_for_review(uuid, text) to service_role;
