-- Migration: 20261231220000_canje_portal
-- The redemption portal of a business (comercio = venue): an employee signs in with their OWN account, sees the prizes of the business,
-- marks them as delivered and changes what is offered on a match. Access is given and taken away by URBANO only (an OPERATIONAL grant).
-- It adds no platform authority to anyone, and leaves the existing redemption paths (the finalizer's and the station's) as they were.
-- Additive: two new tables and four new functions. Every rule below is decided here, not by the caller.

create table canje_venue_staff (
  staff_id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references venues (venue_id),
  gaming_member_id uuid not null references gaming_members (gaming_member_id),
  granted_by_gaming_member_id uuid not null references gaming_members (gaming_member_id),
  granted_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  revoked_by_gaming_member_id uuid references gaming_members (gaming_member_id)
);
-- one active access per person and business; a removed access stays as history
create unique index canje_venue_staff_active_key on canje_venue_staff (venue_id, gaming_member_id) where revoked_at is null;
create index canje_venue_staff_member_idx on canje_venue_staff (gaming_member_id) where revoked_at is null;

-- What the business usually gives, by level: copied to a match when URBANO adds the business to it.
create table canje_venue_prizes (
  venue_id uuid not null references venues (venue_id),
  ladder_level smallint not null,
  prize_label text not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (venue_id, ladder_level),
  constraint canje_venue_prizes_level check (ladder_level between 1 and 4),
  constraint canje_venue_prizes_label check (char_length(btrim(prize_label)) between 1 and 80)
);

alter table canje_venue_staff enable row level security;
alter table canje_venue_prizes enable row level security;
revoke all on table canje_venue_staff from public, anon, authenticated;
revoke all on table canje_venue_prizes from public, anon, authenticated;
grant all on table canje_venue_staff to service_role;
grant all on table canje_venue_prizes to service_role;

create function canje_is_operator(p_member uuid)
returns boolean language sql stable security invoker set search_path = public as $$
  select exists (select 1 from authority_grants
                  where gaming_member_id = p_member and authority_class = 'OPERATIONAL' and revoked_at is null);
$$;

-- Access is given to an EXISTING account with a confirmed e-mail. SECURITY DEFINER only to read auth.users; only the server may call it.
create function canje_grant_staff(p_actor uuid, p_venue_id uuid, p_email text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_member uuid;
  v_staff uuid;
begin
  if not canje_is_operator(p_actor) then
    raise exception 'CANJE_NOT_ALLOWED: only URBANO gives access' using errcode = 'P0001';
  end if;
  if not exists (select 1 from venues where venue_id = p_venue_id) then
    raise exception 'CANJE_VENUE_NOT_FOUND: that business does not exist' using errcode = 'P0001';
  end if;
  select m.gaming_member_id into v_member
    from auth.users u join gaming_members m on m.auth_user_id = u.id
   where lower(u.email) = lower(btrim(p_email)) and u.email_confirmed_at is not null;
  if v_member is null then
    raise exception 'CANJE_ACCOUNT_NOT_FOUND: no confirmed URBANO account uses that e-mail' using errcode = 'P0001';
  end if;
  insert into canje_venue_staff (venue_id, gaming_member_id, granted_by_gaming_member_id)
  values (p_venue_id, v_member, p_actor)
  on conflict (venue_id, gaming_member_id) where revoked_at is null do nothing;
  select staff_id into v_staff from canje_venue_staff
   where venue_id = p_venue_id and gaming_member_id = v_member and revoked_at is null;
  return v_staff;
end;
$$;

-- The prizes of ONE business on ONE match, levels 1..n in order. Frozen from the first participation; only before the match starts.
create function canje_set_activation_prizes(p_actor uuid, p_activation_id uuid, p_labels text[])
returns void language plpgsql security invoker set search_path = public as $$
declare
  v_venue uuid;
  v_match uuid;
  v_contract text;
  v_kickoff timestamptz;
  v_cancelled timestamptz;
  v_count integer := coalesce(array_length(p_labels, 1), 0);
  v_max integer;
  i integer;
begin
  select venue_id, match_id into v_venue, v_match from venue_activations where venue_activation_id = p_activation_id;
  if v_venue is null then
    raise exception 'CANJE_MATCH_NOT_FOUND: the business is not on that match' using errcode = 'P0001';
  end if;
  if not canje_is_operator(p_actor) then
    perform 1 from canje_venue_staff
      where venue_id = v_venue and gaming_member_id = p_actor and revoked_at is null for share;
    if not found then
      raise exception 'CANJE_NOT_ALLOWED: this account does not work for that business' using errcode = 'P0001';
    end if;
  end if;

  select prediction_contract, kickoff_at, cancelled_at into v_contract, v_kickoff, v_cancelled
    from matches where match_id = v_match for share;
  perform 1 from venue_activations where venue_activation_id = p_activation_id for no key update;
  if v_contract not in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1') then
    raise exception 'CANJE_MATCH_CLOSED: the prizes of that match cannot be changed here' using errcode = 'P0001';
  end if;
  if v_cancelled is not null or clock_timestamp() >= v_kickoff then
    raise exception 'CANJE_MATCH_CLOSED: the match already started or was cancelled' using errcode = 'P0001';
  end if;
  if exists (select 1 from predictions where venue_activation_id = p_activation_id) then
    raise exception 'OFFER_FROZEN: participants have already accepted these prizes' using errcode = 'P0001';
  end if;

  v_max := case when v_contract = 'PROGRESSIVE_LADDER_V1' then 4 else 3 end;
  if v_count < 1 or v_count > v_max
     or exists (select 1 from unnest(p_labels) l where l is null or char_length(btrim(l)) not between 1 and 80) then
    raise exception 'CANJE_PRIZES_INVALID: write the prizes from level 1, without gaps' using errcode = 'P0001';
  end if;

  delete from prize_tiers where venue_activation_id = p_activation_id and (ladder_level is null or ladder_level > v_count);
  for i in 1..v_count loop
    update prize_tiers set prize_label = btrim(p_labels[i]) where venue_activation_id = p_activation_id and ladder_level = i;
    if not found then
      insert into prize_tiers (venue_activation_id, ladder_level, prize_label) values (p_activation_id, i, btrim(p_labels[i]));
    end if;
  end loop;
end;
$$;

-- Marks ONE prize as delivered by an employee of its business. Same rules as the other two redemption paths.
create function canje_redeem(p_actor uuid, p_prize_qualification_id uuid)
returns table (outcome text, redeemed_at timestamptz, refusal text)
language plpgsql security invoker set search_path = public as $$
#variable_conflict use_column
declare
  v_venue uuid;
  v_q prize_qualifications%rowtype;
  v_label text;
  v_now timestamptz;
  v_refusal text;
begin
  select a.venue_id into v_venue
    from prize_qualifications q join venue_activations a using (venue_activation_id)
   where q.prize_qualification_id = p_prize_qualification_id;
  -- the access row is locked: a removal in progress finishes first, or waits for this delivery
  perform 1 from canje_venue_staff
    where venue_id = v_venue and gaming_member_id = p_actor and revoked_at is null for share;
  if not found then
    raise exception 'CANJE_NOT_ALLOWED: this account does not work for that business' using errcode = 'P0001';
  end if;

  select * into v_q from prize_qualifications where prize_qualification_id = p_prize_qualification_id for update;
  if exists (select 1 from evaluations e where e.evaluation_id = v_q.evaluation_id
              and e.prediction_contract = 'SCORE_SCORER_MINUTE_V1' and e.ladder_level = 1) then
    return query select 'REFUSED'::text, null::timestamptz, 'RAFFLE_ENTRY'::text;
    return;
  end if;
  if v_q.redeemed_at is not null then
    return query select 'ALREADY_REDEEMED'::text, v_q.redeemed_at, null::text;
    return;
  end if;
  v_refusal := case
    when v_q.gaming_member_id = p_actor then 'OWN_PRIZE'
    when v_q.superseded_at is not null then 'SUPERSEDED'
    when v_q.fulfilled_by_prize_qualification_id is not null then 'FULFILLED'
    when v_q.held_at is not null and v_q.released_at is null then 'HELD'
    else null
  end;
  if v_refusal is not null then
    return query select 'REFUSED'::text, null::timestamptz, v_refusal;
    return;
  end if;

  select prize_label into v_label from prize_tiers where prize_tier_id = v_q.prize_tier_id;
  v_now := now();
  update prize_qualifications
     set redeemed_at = v_now, redeemed_by_gaming_member_id = p_actor,
         redeemed_prize_label = v_label, redeemed_prize_label_basis = 'SNAPSHOT_AT_REDEMPTION'
   where prize_qualification_id = p_prize_qualification_id;
  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used, target_type, target_id, resulting_reference, outcome, reason
  )
  values (
    'CONFIRM_PRIZE_REDEMPTION', 'GAMING_MEMBER', p_actor, null, 'prize_qualifications', p_prize_qualification_id,
    jsonb_build_object('table', 'prize_qualifications', 'id', p_prize_qualification_id), 'SUCCESS',
    'Canje en el portal de canjes del comercio.'
  );
  return query select 'REDEEMED'::text, v_now, null::text;
end;
$$;

revoke execute on function canje_is_operator(uuid) from public, anon, authenticated;
revoke execute on function canje_grant_staff(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function canje_set_activation_prizes(uuid, uuid, text[]) from public, anon, authenticated;
revoke execute on function canje_redeem(uuid, uuid) from public, anon, authenticated;
grant execute on function canje_is_operator(uuid) to service_role;
grant execute on function canje_grant_staff(uuid, uuid, text) to service_role;
grant execute on function canje_set_activation_prizes(uuid, uuid, text[]) to service_role;
grant execute on function canje_redeem(uuid, uuid) to service_role;
