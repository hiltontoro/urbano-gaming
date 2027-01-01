-- URBANO's administration account may deliver a prize at any business (Founder, 2027-01-01); it could already change prizes and give access.
-- Same function as 20261231220000 with that check widened, plus a refusal for a prize that does not exist. "create or replace" keeps its grants.
create or replace function canje_redeem(p_actor uuid, p_prize_qualification_id uuid)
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
  -- URBANO may deliver at any business; anyone else needs their access row, locked: a removal in progress finishes first, or waits
  if not canje_is_operator(p_actor) then
    perform 1 from canje_venue_staff
      where venue_id = v_venue and gaming_member_id = p_actor and revoked_at is null for share;
    if not found then
      raise exception 'CANJE_NOT_ALLOWED: this account does not work for that business' using errcode = 'P0001';
    end if;
  end if;

  select * into v_q from prize_qualifications where prize_qualification_id = p_prize_qualification_id for update;
  if not found then
    raise exception 'CANJE_NOT_ALLOWED: there is no such prize' using errcode = 'P0001';
  end if;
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
