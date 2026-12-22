begin;
set local lock_timeout = '5s';

-- Email/password accounts stay in Supabase Auth. This table only throttles the server's quick-entry endpoint.
create table public.urbano_identity_quotas (
  quota_key text not null check (quota_key ~ '^[0-9a-f]{64}$'),
  bucket timestamptz not null,
  attempts integer not null check (attempts > 0),
  primary key (quota_key, bucket)
);
alter table public.urbano_identity_quotas enable row level security;
revoke all on public.urbano_identity_quotas from public, anon, authenticated;
grant select, insert, update, delete on public.urbano_identity_quotas to service_role;
create function public.consume_urbano_identity_quota(p_key text, p_maximum integer)
returns boolean language plpgsql security invoker set search_path = public as $$
declare n integer;
begin
  if p_maximum not between 1 and 100 then raise exception 'INVALID_QUOTA'; end if;
  delete from urbano_identity_quotas where bucket < now() - interval '2 hours';
  insert into urbano_identity_quotas values (p_key, date_trunc('hour', now()), 1)
    on conflict (quota_key, bucket) do update set attempts = urbano_identity_quotas.attempts + 1
    returning attempts into n;
  return n <= p_maximum;
end $$;
revoke all on function public.consume_urbano_identity_quota(text,integer) from public, anon, authenticated;
grant execute on function public.consume_urbano_identity_quota(text,integer) to service_role;

-- Narrow profile-level organizing permission, not platform authority, Night lifecycle or XP eligibility.
create table public.trivia_host_requests (
  request_id uuid primary key default gen_random_uuid(),
  gaming_member_id uuid not null unique references public.gaming_members(gaming_member_id),
  venue_name text not null check (char_length(venue_name) between 1 and 160),
  state text not null default 'PENDING' check (state in ('PENDING','APPROVED','REJECTED','REVOKED')),
  submitted_at timestamptz not null default now()
);
create table public.trivia_host_authorizations (
  gaming_member_id uuid primary key references public.gaming_members(gaming_member_id),
  request_id uuid not null unique references public.trivia_host_requests(request_id),
  granted_by uuid not null references public.gaming_members(gaming_member_id),
  granted_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz
);
create table public.trivia_host_decisions (
  decision_id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.trivia_host_requests(request_id),
  actor_member_id uuid not null references public.gaming_members(gaming_member_id),
  decision text not null check (decision in ('APPROVE','REJECT','REVOKE')),
  decided_at timestamptz not null default now()
);
alter table public.trivia_host_requests enable row level security;
alter table public.trivia_host_authorizations enable row level security;
alter table public.trivia_host_decisions enable row level security;
revoke all on public.trivia_host_requests, public.trivia_host_authorizations, public.trivia_host_decisions from public, anon, authenticated;
grant select, insert on public.trivia_host_requests, public.trivia_host_decisions to service_role;
grant update (state) on public.trivia_host_requests to service_role;
grant select, insert on public.trivia_host_authorizations to service_role;
grant update (revoked_at) on public.trivia_host_authorizations to service_role;
create function public.decide_trivia_host_request(p_actor uuid, p_request uuid, p_decision text)
returns void language plpgsql security invoker set search_path = public as $$
declare r public.trivia_host_requests;
begin
  -- Governance is checked before a request, including an already-applied decision, is read.
  perform 1 from authority_grants where gaming_member_id=p_actor and authority_class='PRODUCT_GOVERNANCE' and revoked_at is null for share;
  if not found then raise exception 'NOT_AUTHORIZED'; end if;
  select * into r from trivia_host_requests where request_id=p_request for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if p_decision='APPROVE' and r.state='APPROVED' or p_decision='REJECT' and r.state='REJECTED' or p_decision='REVOKE' and r.state='REVOKED' then return; end if;
  if p_decision in ('APPROVE','REJECT') and r.state <> 'PENDING' or p_decision='REVOKE' and r.state <> 'APPROVED' then raise exception 'DECISION_CONFLICT'; end if;
  if p_decision='APPROVE' then
    insert into trivia_host_authorizations(gaming_member_id,request_id,granted_by) values(r.gaming_member_id,r.request_id,p_actor);
  elsif p_decision='REVOKE' then
    update trivia_host_authorizations set revoked_at=now() where request_id=r.request_id and revoked_at is null;
  elsif p_decision <> 'REJECT' then raise exception 'INVALID_DECISION';
  end if;
  update trivia_host_requests set state=case p_decision when 'APPROVE' then 'APPROVED' when 'REJECT' then 'REJECTED' else 'REVOKED' end where request_id=r.request_id;
  insert into trivia_host_decisions(request_id,actor_member_id,decision) values(r.request_id,p_actor,p_decision);
end $$;
revoke all on function public.decide_trivia_host_request(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.decide_trivia_host_request(uuid,uuid,text) to service_role;

-- This guard also covers conversion of a freely created generic room into Trivia, and old host tokens after revocation.
create function public.guard_authorized_trivia_host() returns trigger
language plpgsql security invoker set search_path=public as $$
declare sid uuid; caps text[];
begin
  if tg_table_name='sessions' then
    sid:=new.session_id; caps:=new.declared_capabilities;
  else
    sid:=new.session_id;
    select declared_capabilities into caps from sessions where session_id=sid;
  end if;
  if tg_table_name='sessions' and tg_op='UPDATE' then
    caps := coalesce(caps,'{}'::text[]) || coalesce(old.declared_capabilities,'{}'::text[]);
  end if;
  if coalesce(caps,'{}'::text[]) @> array['TRIVIA'] then
    perform 1 from gaming_room_owners o
      join gaming_members m on m.auth_user_id=o.auth_user_id
      join trivia_host_authorizations a on a.gaming_member_id=m.gaming_member_id
      where o.room_kind='SESSION' and o.room_id=sid and a.revoked_at is null and (a.expires_at is null or a.expires_at>now()) for share of a;
    if not found then raise exception 'TRIVIA_ORGANIZER_REQUIRED' using errcode='P0001'; end if;
  end if;
  return new;
end $$;
create trigger authorized_trivia_session before insert or update on public.sessions for each row execute function public.guard_authorized_trivia_host();
create trigger authorized_trivia_question before insert or update on public.prepared_questions for each row execute function public.guard_authorized_trivia_host();
create trigger authorized_trivia_interaction before insert on public.interaction_instances for each row execute function public.guard_authorized_trivia_host();

create function public.guard_trivia_account_participation() returns trigger
language plpgsql security invoker set search_path=public as $$
declare sid uuid; member uuid; caps text[];
begin
  if tg_table_name='participants' then sid:=new.session_id; member:=new.gaming_member_id;
  else select session_id,gaming_member_id into sid,member from participants where participant_id=new.participant_id;
  end if;
  select declared_capabilities into caps from sessions where session_id=sid;
  if coalesce(caps,'{}'::text[]) @> array['TRIVIA'] and member is null then
    raise exception 'TRIVIA_ACCOUNT_REQUIRED' using errcode='P0001';
  end if;
  return new;
end $$;
create trigger trivia_account_join before insert on public.participants for each row execute function public.guard_trivia_account_participation();
create trigger trivia_account_response before insert or update on public.submissions for each row execute function public.guard_trivia_account_participation();
revoke all on function public.guard_authorized_trivia_host(), public.guard_trivia_account_participation() from public, anon, authenticated;

-- The changed functions are server commands. No API client can bypass the account/organizer checks using their RPC directly.
do $$ declare p record; begin
  for p in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and proname in
    ('create_session_atomically','create_successor_session_atomically','set_session_capabilities_atomically','join_participant_atomically','submit_response_atomically','start_session_atomically')
  loop execute format('revoke execute on function %s from public, anon, authenticated',p.signature);
       execute format('grant execute on function %s to service_role',p.signature);
  end loop;
end $$;
-- Preserve historical awards; check only the first transition into redeemed.
-- A trigger-only definer is necessary to read Auth ownership evidence without granting auth.users to API roles.
create function public.guard_prize_email_ownership() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare valid boolean;
begin
  if new.redeemed_at is not null and old.redeemed_at is null then
    select case when u.raw_app_meta_data->>'urbano_quick_entry'='true'
      then u.raw_app_meta_data->>'urbano_verified_email'=lower(u.email)
      else u.email_confirmed_at is not null end into valid
      from public.gaming_members m join auth.users u on u.id=m.auth_user_id where m.gaming_member_id=new.gaming_member_id;
    if valid is distinct from true then raise exception 'VERIFIED_EMAIL_REQUIRED' using errcode='P0001'; end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_prize_email_ownership() from public,anon,authenticated,service_role;
create trigger prize_email_ownership before update of redeemed_at on public.prize_qualifications
  for each row execute function public.guard_prize_email_ownership();

-- No browser reads or writes the server-owned identity and Session tables directly.
do $$ declare t text; begin
  foreach t in array array['sessions','participants','submissions','prepared_questions','interaction_instances','authority_grants','gaming_members'] loop
    if exists(select 1 from pg_policy where polrelid=to_regclass('public.'||t)) then raise exception 'UNEXPECTED_CLIENT_POLICY: %',t; end if;
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public,anon,authenticated',t);
  end loop;
end $$;
commit;
