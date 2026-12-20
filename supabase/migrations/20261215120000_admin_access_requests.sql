-- URBANO Gaming: requests for access to the admin portal.
--
-- A signed-in member who holds no platform authority may ask for OPERATIONAL authority (and only that one: finalizing results and
-- Product Governance are never asked for through a form). A Product Governance holder approves or rejects. Approving grants the
-- authority through the existing grant_platform_authority_atomically, inside the same transaction as the decision, so a request is
-- never marked approved without the grant, nor granted without being marked.
--
-- One new table and three functions. Nothing that exists is changed. Only the server reaches any of it (service_role): row level
-- security on, no policy, no privilege for the public roles.

create table if not exists gaming_admin_access_requests (
  request_id       uuid        primary key default gen_random_uuid(),
  gaming_member_id uuid        not null references gaming_members (gaming_member_id),
  contact          text        not null check (char_length(contact) between 3 and 120),
  purpose          text        not null check (char_length(purpose) between 20 and 500),
  duration_text    text        not null check (char_length(duration_text) between 2 and 80),
  requested_class  text        not null default 'OPERATIONAL' check (requested_class = 'OPERATIONAL'),
  state            text        not null default 'PENDING' check (state in ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  submitted_at     timestamptz not null default now(),
  decided_at       timestamptz,
  decided_by       uuid        references gaming_members (gaming_member_id),
  decision_reason  text        check (decision_reason is null or char_length(decision_reason) between 1 and 500),
  withdrawn_at     timestamptz,
  check (decided_by is distinct from gaming_member_id),
  check ((state in ('APPROVED', 'REJECTED')) = (decided_at is not null and decided_by is not null)),
  check ((state = 'WITHDRAWN') = (withdrawn_at is not null))
);

-- One open request per person.
create unique index if not exists gaming_admin_access_requests_one_pending
  on gaming_admin_access_requests (gaming_member_id) where state = 'PENDING';
create index if not exists gaming_admin_access_requests_by_state
  on gaming_admin_access_requests (state, submitted_at desc);

alter table gaming_admin_access_requests enable row level security;
revoke all on gaming_admin_access_requests from public, anon, authenticated;
grant select on gaming_admin_access_requests to service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Ask for access. Refused for someone who already holds any authority and for someone with a request still open.
create or replace function submit_admin_access_request_atomically(
  p_gaming_member_id uuid,
  p_contact text,
  p_purpose text,
  p_duration text
)
returns table (request_id uuid, state text, submitted_at timestamptz)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_contact text := btrim(coalesce(p_contact, ''));
  v_purpose text := btrim(coalesce(p_purpose, ''));
  v_duration text := btrim(coalesce(p_duration, ''));
begin
  if char_length(v_contact) not between 3 and 120
     or char_length(v_purpose) not between 20 and 500
     or char_length(v_duration) not between 2 and 80 then
    raise exception 'INVALID_ADMIN_ACCESS_REQUEST: contact, purpose or duration is out of range' using errcode = 'P0001';
  end if;

  -- The member row is the lock the whole request is scoped to, as in the grant function.
  perform 1 from gaming_members where gaming_members.gaming_member_id = p_gaming_member_id for update;
  if not found then
    raise exception 'GAMING_MEMBER_NOT_FOUND: no such Gaming Member' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from authority_grants
    where authority_grants.gaming_member_id = p_gaming_member_id and authority_grants.revoked_at is null
  ) then
    raise exception 'ALREADY_HAS_AUTHORITY: this member already holds platform authority' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from gaming_admin_access_requests r
    where r.gaming_member_id = p_gaming_member_id and r.state = 'PENDING'
  ) then
    raise exception 'REQUEST_ALREADY_PENDING: this member already has an open request' using errcode = 'P0001';
  end if;

  return query
    insert into gaming_admin_access_requests (gaming_member_id, contact, purpose, duration_text)
    values (p_gaming_member_id, v_contact, v_purpose, v_duration)
    returning gaming_admin_access_requests.request_id, gaming_admin_access_requests.state, gaming_admin_access_requests.submitted_at;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Withdraw an open request. Only its own author, and only while it is open.
create or replace function withdraw_admin_access_request_atomically(
  p_gaming_member_id uuid,
  p_request_id uuid
)
returns table (request_id uuid, state text)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_state text;
begin
  select r.state into v_state from gaming_admin_access_requests r
  where r.request_id = p_request_id and r.gaming_member_id = p_gaming_member_id for update;
  if not found then
    raise exception 'REQUEST_NOT_FOUND: no such request' using errcode = 'P0001';
  end if;
  if v_state <> 'PENDING' then
    raise exception 'REQUEST_NOT_PENDING: the request is no longer open' using errcode = 'P0001';
  end if;
  return query
    update gaming_admin_access_requests r
       set state = 'WITHDRAWN', withdrawn_at = now()
     where r.request_id = p_request_id
    returning r.request_id, r.state;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Decide an open request. Only an active Product Governance holder, never on their own request. Approving grants OPERATIONAL in
-- the same transaction; rejecting needs a reason.
create or replace function decide_admin_access_request_atomically(
  p_deciding_gaming_member_id uuid,
  p_request_id uuid,
  p_decision text,
  p_reason text
)
returns table (request_id uuid, state text, decided_at timestamptz)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_member uuid;
  v_state text;
begin
  if p_decision not in ('APPROVE', 'REJECT') then
    raise exception 'INVALID_DECISION: the decision must be APPROVE or REJECT' using errcode = 'P0001';
  end if;
  if p_decision = 'REJECT' and v_reason is null then
    raise exception 'REASON_REQUIRED: a rejection requires a reason' using errcode = 'P0001';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception 'REASON_REQUIRED: the reason is too long' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from authority_grants
    where authority_grants.gaming_member_id = p_deciding_gaming_member_id
      and authority_grants.authority_class = 'PRODUCT_GOVERNANCE'
      and authority_grants.revoked_at is null
  ) then
    raise exception 'GOVERNANCE_AUTHORITY_REQUIRED: only an active Product Governance actor may decide' using errcode = 'P0001';
  end if;

  select r.gaming_member_id, r.state into v_member, v_state
  from gaming_admin_access_requests r where r.request_id = p_request_id for update;
  if not found then
    raise exception 'REQUEST_NOT_FOUND: no such request' using errcode = 'P0001';
  end if;
  if v_member = p_deciding_gaming_member_id then
    raise exception 'SELF_REVIEW_FORBIDDEN: nobody decides their own request' using errcode = 'P0001';
  end if;
  if v_state <> 'PENDING' then
    raise exception 'REQUEST_NOT_PENDING: the request is no longer open' using errcode = 'P0001';
  end if;

  if p_decision = 'APPROVE' then
    perform grant_platform_authority_atomically(
      p_deciding_gaming_member_id, v_member, 'OPERATIONAL',
      coalesce(v_reason, 'Approved from admin access request ' || p_request_id::text)
    );
  end if;

  return query
    update gaming_admin_access_requests r
       set state = case when p_decision = 'APPROVE' then 'APPROVED' else 'REJECTED' end,
           decided_at = now(),
           decided_by = p_deciding_gaming_member_id,
           decision_reason = v_reason
     where r.request_id = p_request_id
    returning r.request_id, r.state, r.decided_at;
end;
$$;

revoke all on function submit_admin_access_request_atomically(uuid, text, text, text) from public, anon, authenticated;
revoke all on function withdraw_admin_access_request_atomically(uuid, uuid) from public, anon, authenticated;
revoke all on function decide_admin_access_request_atomically(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function submit_admin_access_request_atomically(uuid, text, text, text) to service_role;
grant execute on function withdraw_admin_access_request_atomically(uuid, uuid) to service_role;
grant execute on function decide_admin_access_request_atomically(uuid, uuid, text, text) to service_role;
