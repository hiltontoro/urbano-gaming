-- Three-question ladder for newly configured matches only.
-- Historical COMPLETE_COUNT_V1 and PROGRESSIVE_LADDER_V1 keep their rules.
-- No data migration, activation, participant enrollment, prize issuance or XP grant.
-- First-team is explicitly NOT_ATTEMPTED; it is never synthesized as an answer.
begin;


alter table matches drop constraint matches_prediction_contract_known;
alter table matches add constraint matches_prediction_contract_known check (prediction_contract in ('COMPLETE_COUNT_V1', 'PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1'));


alter table predictions drop constraint predictions_contract_known;
alter table predictions add constraint predictions_contract_known check (prediction_contract in ('COMPLETE_COUNT_V1', 'PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1'));


alter table evaluations drop constraint evaluations_contract_known;
alter table evaluations add constraint evaluations_contract_known check (prediction_contract in ('COMPLETE_COUNT_V1', 'PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1'));


alter table predictions alter column attempted_level set expression as (
  case when prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then (
    1 + (first_team_state <> 'NOT_ATTEMPTED')::int
      + (goalscorer_state <> 'NOT_ATTEMPTED')::int
      + (goal_minute_state <> 'NOT_ATTEMPTED')::int
  )::smallint end
);


alter table predictions drop constraint predictions_contract_shape;
alter table predictions
  add constraint predictions_contract_shape
  check (
    (
      prediction_contract = 'COMPLETE_COUNT_V1'
      and first_team_state is null
      and goalscorer_state is null
      and goal_minute_state is null
      and accepted_offer_digest is null
      and accepted_offer_max_level is null
    )
    or
    (
      prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1')
      and first_team_state is not null
      and goalscorer_state is not null
      and goal_minute_state is not null
      and accepted_offer_digest is not null
      and accepted_offer_max_level is not null
      and accepted_offer_max_level between 1 and case when prediction_contract = 'SCORE_SCORER_MINUTE_V1' then 3 else 4 end
    )
  );


alter table predictions drop constraint predictions_progressive_values;
alter table predictions
  add constraint predictions_progressive_values
  check (
    prediction_contract not in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1')
    or (
      ((first_team_state = 'PICKED') = (predicted_first_team_to_score is not null))
      and ((goalscorer_state = 'PICKED') = (predicted_goalscorer_player_id is not null))
      and ((goal_minute_state = 'PICKED') = (predicted_goal_minute_regulation is not null))
      and (predicted_goal_minute_stoppage is null or goal_minute_state = 'PICKED')
    )
  );


alter table predictions drop constraint predictions_progressive_no_gaps;
alter table predictions
  add constraint predictions_progressive_no_gaps
  check (
    prediction_contract <> 'PROGRESSIVE_LADDER_V1'
    or (
      (first_team_state <> 'NOT_ATTEMPTED' or goalscorer_state = 'NOT_ATTEMPTED')
      and (goalscorer_state <> 'NOT_ATTEMPTED' or goal_minute_state = 'NOT_ATTEMPTED')
    )
  );


alter table predictions add constraint predictions_three_question_shape check (
  prediction_contract <> 'SCORE_SCORER_MINUTE_V1' or (
    first_team_state = 'NOT_ATTEMPTED' and predicted_first_team_to_score is null
    and goalscorer_state in ('NOT_ATTEMPTED', 'PICKED')
    and goal_minute_state in ('NOT_ATTEMPTED', 'PICKED')
    and (goalscorer_state = 'PICKED' or goal_minute_state = 'NOT_ATTEMPTED')
  )
);

create or replace function prediction_three_question_ladder_level(
  p_scoreline boolean, p_goalscorer boolean, p_goal_minute boolean
) returns smallint language sql immutable security invoker set search_path = public as $$
  select (case when p_scoreline is not true then 0
               when p_goalscorer is not true then 1
               when p_goal_minute is not true then 2 else 3 end)::smallint;
$$;
revoke execute on function prediction_three_question_ladder_level(boolean,boolean,boolean) from public, anon, authenticated;
grant execute on function prediction_three_question_ladder_level(boolean,boolean,boolean) to service_role;


alter table evaluations drop constraint evaluations_contract_shape;
alter table evaluations
  add constraint evaluations_contract_shape
  check (
    (
      prediction_contract = 'COMPLETE_COUNT_V1'
      and attempted_level is null
      and ladder_level is null
      and goalscorer_correct is not null
      and goal_minute_correct is not null
      and first_team_to_score_correct is not null
    )
    or
    (
      prediction_contract = 'PROGRESSIVE_LADDER_V1'
      and attempted_level is not null
      and attempted_level between 1 and 4
      and ladder_level is not null
      and ladder_level between 0 and 4
      and ladder_level <= attempted_level
      and ((first_team_to_score_correct is null) = (attempted_level < 2))
      and ((goalscorer_correct is null) = (attempted_level < 3))
      and ((goal_minute_correct is null) = (attempted_level < 4))
      and ladder_level = prediction_prize_ladder_level(
            scoreline_correct, first_team_to_score_correct, goalscorer_correct, goal_minute_correct)
      and correct_dimension_count = (
            scoreline_correct::int
            + coalesce(first_team_to_score_correct::int, 0)
            + coalesce(goalscorer_correct::int, 0)
            + coalesce(goal_minute_correct::int, 0))
    )

    or (
      prediction_contract = 'SCORE_SCORER_MINUTE_V1'
      and attempted_level is not null and attempted_level between 1 and 3
      and ladder_level is not null and ladder_level between 0 and 3
      and ladder_level <= attempted_level
      and first_team_to_score_correct is null
      and ((goalscorer_correct is null) = (attempted_level < 2))
      and ((goal_minute_correct is null) = (attempted_level < 3))
      and ladder_level = prediction_three_question_ladder_level(scoreline_correct, goalscorer_correct, goal_minute_correct)
      and correct_dimension_count = scoreline_correct::int + coalesce(goalscorer_correct::int,0) + coalesce(goal_minute_correct::int,0)
    )
  );


create or replace function progressive_offer_max_level(p_venue_activation_id uuid)
returns smallint
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(
    (
      select case
               when count(*) = max(prize_tiers.ladder_level) and min(prize_tiers.ladder_level) = 1
                 and max(prize_tiers.ladder_level) <= case when (
                   select matches.prediction_contract from venue_activations join matches using (match_id)
                   where venue_activations.venue_activation_id = p_venue_activation_id
                 ) = 'SCORE_SCORER_MINUTE_V1' then 3 else 4 end
                 then max(prize_tiers.ladder_level)::smallint
               else 0::smallint
             end
      from prize_tiers
      where prize_tiers.venue_activation_id = p_venue_activation_id
        and prize_tiers.ladder_level is not null
    ),
    0::smallint
  );
$$;

create or replace function predictions_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_contract text;
  v_max_level smallint;
  v_digest text;
  v_attempted integer;
begin
  select matches.prediction_contract into v_contract
  from matches
  where matches.match_id = new.match_id
  for share;

  if v_contract is null then
    return new; -- no such match: the foreign key refuses the row
  end if;

  if tg_op = 'UPDATE' and new.prediction_contract is distinct from old.prediction_contract then
    raise exception 'CONTRACT_MISMATCH: the prediction contract of a prediction cannot change'
      using errcode = 'P0001';
  end if;

  if new.prediction_contract is distinct from v_contract then
    raise exception 'CONTRACT_MISMATCH: this match uses a different prediction contract than this prediction'
      using errcode = 'P0001';
  end if;

  if exists (
    select 1 from match_results
    where match_results.match_id = new.match_id
      and match_results.finalized_at is not null
  ) then
    raise exception 'RESULT_ALREADY_FINALIZED: this match already has a finalized result, so predictions can no longer be created or edited'
      using errcode = 'P0001';
  end if;

  if new.prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
    perform 1 from venue_activations
    where venue_activations.venue_activation_id = new.venue_activation_id
    for share;

    v_max_level := progressive_offer_max_level(new.venue_activation_id);
    if v_max_level = 0 then
      raise exception 'OFFER_NOT_AVAILABLE: this venue has no valid prize offer for this match, so it cannot take new predictions'
        using errcode = 'P0001';
    end if;

    v_attempted := 1
      + (new.first_team_state <> 'NOT_ATTEMPTED')::int
      + (new.goalscorer_state <> 'NOT_ATTEMPTED')::int
      + (new.goal_minute_state <> 'NOT_ATTEMPTED')::int;
    if v_attempted > v_max_level then
      raise exception 'LEVEL_NOT_OFFERED: that level is not offered at this venue'
        using errcode = 'P0001';
    end if;

    v_digest := progressive_offer_digest(new.venue_activation_id);
    if new.accepted_offer_digest is distinct from v_digest
       or new.accepted_offer_max_level is distinct from v_max_level then
      raise exception 'OFFER_CHANGED: the prizes offered at this venue changed since the offer was accepted'
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

create or replace function prize_tiers_offer_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_activation uuid;
  v_match uuid;
  v_contract text;
begin
  for v_activation in
    select distinct activation_id
    from (
      select case when tg_op <> 'INSERT' then old.venue_activation_id end as activation_id
      union all
      select case when tg_op <> 'DELETE' then new.venue_activation_id end
    ) touched
    where activation_id is not null
  loop
    select venue_activations.match_id into v_match
    from venue_activations
    where venue_activations.venue_activation_id = v_activation;

    if v_match is null then
      continue; -- no such activation: the foreign key refuses the row
    end if;

    -- Match first, then the activation: the same order the prediction
    -- guard and the settlement functions use. A no-key-update lock on the
    -- activation conflicts with the share lock a progressive prediction
    -- takes, and not with the key-share locks plain foreign-key checks take.
    select matches.prediction_contract into v_contract
    from matches
    where matches.match_id = v_match
    for share;

    if v_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
      perform 1 from venue_activations
      where venue_activations.venue_activation_id = v_activation
      for no key update;

      if tg_op <> 'DELETE' and v_contract = 'SCORE_SCORER_MINUTE_V1' and new.ladder_level > 3 then
        raise exception 'LEVEL_NOT_OFFERED: the three-question contract supports levels 1 through 3' using errcode = 'P0001';
      end if;
      if tg_op <> 'DELETE' and new.ladder_level is null then
        raise exception 'TIER_KEY_CONTRACT_MISMATCH: a prize tier of a progressive match must be keyed by a ladder level'
          using errcode = 'P0001';
      end if;

      if exists (select 1 from predictions where predictions.venue_activation_id = v_activation) then
        raise exception 'OFFER_FROZEN: participants have already accepted this venue''s offer, so its prizes can no longer change'
          using errcode = 'P0001';
      end if;
    elsif tg_op <> 'DELETE' and new.correct_dimension_count is null then
      raise exception 'TIER_KEY_CONTRACT_MISMATCH: a prize tier of this match must be keyed by a correct-dimension count'
        using errcode = 'P0001';
    end if;
  end loop;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function upsert_progressive_prediction_atomically(
  p_match_id uuid,
  p_gaming_member_id uuid,
  p_venue_activation_id uuid,
  p_attempted_level integer,
  p_predicted_home_score integer,
  p_predicted_away_score integer,
  p_first_team_state text,
  p_first_team text,
  p_goalscorer_state text,
  p_goalscorer_player_id uuid,
  p_goal_minute_state text,
  p_goal_minute_regulation integer,
  p_goal_minute_stoppage integer,
  p_offer_digest text,
  p_geo_verified_at timestamptz,
  p_measured_distance_meters numeric,
  p_reported_accuracy_meters numeric,
  p_geo_eligible boolean
)
returns setof predictions
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_kickoff_at timestamptz;
  v_cancelled_at timestamptz;
  v_activity_classification text;
  v_contract text;
  v_home_team_id uuid;
  v_away_team_id uuid;
  v_activation_match_id uuid;
  v_activation_enabled boolean;
  v_max_level smallint;
  v_digest text;
  v_existing_id uuid;
  v_existing_venue_activation_id uuid;
  v_replay_id uuid;
  v_goalscorer_team_id uuid;
  v_goalscorer_active boolean;
begin
  select matches.kickoff_at, matches.cancelled_at, matches.activity_classification,
         matches.prediction_contract, matches.home_team_id, matches.away_team_id
    into v_kickoff_at, v_cancelled_at, v_activity_classification,
         v_contract, v_home_team_id, v_away_team_id
  from matches
  where matches.match_id = p_match_id
  for update;

  if v_kickoff_at is null then
    raise exception 'MATCH_NOT_FOUND: no match exists for this match_id'
      using errcode = 'P0001';
  end if;

  if v_contract not in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
    raise exception 'CONTRACT_MISMATCH: this match does not use the progressive prediction contract'
      using errcode = 'P0001';
  end if;

  -- An exact replay of the request already accepted for this member and
  -- match returns what is stored and writes nothing: the row is not updated
  -- and its geolocation evidence is not rewritten. It is decided before the
  -- checks that close a match (cancelled, kickoff, finalized result, closed
  -- activation, geolocation), because a replay changes nothing and so cannot
  -- be refused for what has happened since. A request that differs in ANY
  -- answer, in the venue or in the offer fingerprint is a new edit and goes
  -- through every check below. The stored row is locked here, under the
  -- match lock this function already holds.
  select predictions.prediction_id into v_replay_id
  from predictions
  where predictions.match_id = p_match_id
    and predictions.gaming_member_id = p_gaming_member_id
    and predictions.venue_activation_id = p_venue_activation_id
    and predictions.prediction_contract = v_contract
    and predictions.attempted_level is not distinct from p_attempted_level
    and predictions.predicted_home_score is not distinct from p_predicted_home_score
    and predictions.predicted_away_score is not distinct from p_predicted_away_score
    and predictions.first_team_state is not distinct from p_first_team_state
    and predictions.predicted_first_team_to_score is not distinct from p_first_team
    and predictions.goalscorer_state is not distinct from p_goalscorer_state
    and predictions.predicted_goalscorer_player_id is not distinct from p_goalscorer_player_id
    and predictions.goal_minute_state is not distinct from p_goal_minute_state
    and predictions.predicted_goal_minute_regulation is not distinct from p_goal_minute_regulation
    and predictions.predicted_goal_minute_stoppage is not distinct from p_goal_minute_stoppage
    and p_offer_digest is not null
    and predictions.accepted_offer_digest = p_offer_digest
  for update;

  if v_replay_id is not null then
    return query select * from predictions where predictions.prediction_id = v_replay_id;
    return;
  end if;

  if v_cancelled_at is not null then
    raise exception 'MATCH_CANCELLED: this match has been cancelled'
      using errcode = 'P0001';
  end if;

  if v_activity_classification is null then
    raise exception 'MATCH_NOT_CLASSIFIED: this match has no declared Activity Classification and cannot accept predictions yet'
      using errcode = 'P0001';
  end if;

  if now() >= v_kickoff_at then
    raise exception 'KICKOFF_PASSED: predictions are locked for this match'
      using errcode = 'P0001';
  end if;

  if exists (
    select 1 from match_results
    where match_results.match_id = p_match_id
      and match_results.finalized_at is not null
  ) then
    raise exception 'RESULT_ALREADY_FINALIZED: this match already has a finalized result, so predictions can no longer be created or edited'
      using errcode = 'P0001';
  end if;

  select venue_activations.match_id, venue_activations.enabled
    into v_activation_match_id, v_activation_enabled
  from venue_activations
  where venue_activations.venue_activation_id = p_venue_activation_id
  for share;

  if v_activation_match_id is null then
    raise exception 'VENUE_ACTIVATION_NOT_FOUND: no venue activation exists for this id'
      using errcode = 'P0001';
  end if;

  if v_activation_match_id <> p_match_id then
    raise exception 'VENUE_ACTIVATION_MATCH_MISMATCH: this venue activation is not for the supplied match'
      using errcode = 'P0001';
  end if;

  if not v_activation_enabled then
    raise exception 'VENUE_ACTIVATION_DISABLED: this venue activation is not currently enabled'
      using errcode = 'P0001';
  end if;

  if p_geo_eligible is not true then
    raise exception 'GEO_NOT_ELIGIBLE: submission failed geolocation eligibility'
      using errcode = 'P0001';
  end if;

  -- Shape. A category above the attempted level must be NOT_ATTEMPTED with
  -- no value; one at or below it must be NONE (no value) or PICKED (its
  -- value). A missing category, a value under a state without one and a
  -- contradiction between the level and the states are all refused.
  if p_attempted_level is null or p_attempted_level not between 1 and (case when v_contract = 'SCORE_SCORER_MINUTE_V1' then 3 else 4 end) then
    raise exception 'INVALID_ATTEMPT_SHAPE: the attempted level must be a whole number from 1 to 4'
      using errcode = 'P0001';
  end if;

  if p_predicted_home_score is null or p_predicted_away_score is null
     or p_predicted_home_score < 0 or p_predicted_away_score < 0 then
    raise exception 'INVALID_ATTEMPT_SHAPE: the scoreline must have both scores, as non-negative whole numbers'
      using errcode = 'P0001';
  end if;

  if p_first_team_state is null
     or p_first_team_state not in ('NOT_ATTEMPTED', 'NONE', 'PICKED')
     or ((v_contract = 'PROGRESSIVE_LADDER_V1' and p_attempted_level >= 2) <> (p_first_team_state <> 'NOT_ATTEMPTED')) then
    raise exception 'INVALID_ATTEMPT_SHAPE: the first team category contradicts the attempted level'
      using errcode = 'P0001';
  end if;
  if p_goalscorer_state is null
     or p_goalscorer_state not in ('NOT_ATTEMPTED', 'NONE', 'PICKED')
     or (p_attempted_level >= case when v_contract = 'SCORE_SCORER_MINUTE_V1' then 2 else 3 end) <> (p_goalscorer_state <> 'NOT_ATTEMPTED') then
    raise exception 'INVALID_ATTEMPT_SHAPE: the goalscorer category contradicts the attempted level'
      using errcode = 'P0001';
  end if;
  if p_goal_minute_state is null
     or p_goal_minute_state not in ('NOT_ATTEMPTED', 'NONE', 'PICKED')
     or (p_attempted_level >= case when v_contract = 'SCORE_SCORER_MINUTE_V1' then 3 else 4 end) <> (p_goal_minute_state <> 'NOT_ATTEMPTED') then
    raise exception 'INVALID_ATTEMPT_SHAPE: the goal minute category contradicts the attempted level'
      using errcode = 'P0001';
  end if;

  if v_contract = 'SCORE_SCORER_MINUTE_V1' and (p_first_team is not null or p_goalscorer_state = 'NONE' or p_goal_minute_state = 'NONE') then
    raise exception 'INVALID_ATTEMPT_SHAPE: higher levels require a selected goalscorer and a goal minute; no first-team answer is accepted'
      using errcode = 'P0001';
  end if;

  if (p_first_team_state = 'PICKED') <> (p_first_team is not null)
     or (p_first_team is not null and p_first_team not in ('HOME', 'AWAY')) then
    raise exception 'INVALID_ATTEMPT_SHAPE: the first team value must be HOME or AWAY, and only when the category is PICKED'
      using errcode = 'P0001';
  end if;
  if (p_goalscorer_state = 'PICKED') <> (p_goalscorer_player_id is not null) then
    raise exception 'INVALID_ATTEMPT_SHAPE: a goalscorer player is given exactly when the category is PICKED'
      using errcode = 'P0001';
  end if;
  if (p_goal_minute_state = 'PICKED') <> (p_goal_minute_regulation is not null)
     or (p_goal_minute_stoppage is not null and p_goal_minute_state <> 'PICKED') then
    raise exception 'INVALID_ATTEMPT_SHAPE: a goal minute is given exactly when the category is PICKED'
      using errcode = 'P0001';
  end if;
  if p_goal_minute_regulation is not null
     and (p_goal_minute_regulation < 1 or p_goal_minute_regulation > 90) then
    raise exception 'INVALID_ATTEMPT_SHAPE: the goal minute must be between 1 and 90'
      using errcode = 'P0001';
  end if;
  if p_goal_minute_stoppage is not null
     and (p_goal_minute_stoppage <= 0 or p_goal_minute_regulation not in (45, 90)) then
    raise exception 'INVALID_ATTEMPT_SHAPE: added time is a positive whole number and only with minute 45 or 90'
      using errcode = 'P0001';
  end if;

  -- The offer. The activation row is share-locked above, so a tier change
  -- (which needs a no-key-update lock on it) cannot slip in between this
  -- read and the write.
  v_max_level := progressive_offer_max_level(p_venue_activation_id);
  if v_max_level = 0 then
    raise exception 'OFFER_NOT_AVAILABLE: this venue has no valid prize offer for this match, so it cannot take new predictions'
      using errcode = 'P0001';
  end if;
  if p_attempted_level > v_max_level then
    raise exception 'LEVEL_NOT_OFFERED: that level is not offered at this venue'
      using errcode = 'P0001';
  end if;
  if p_offer_digest is null or length(p_offer_digest) = 0 then
    raise exception 'OFFER_DIGEST_REQUIRED: the fingerprint of the prize offer you saw is required to send a prediction'
      using errcode = 'P0001';
  end if;
  v_digest := progressive_offer_digest(p_venue_activation_id);
  if p_offer_digest <> v_digest then
    raise exception 'OFFER_CHANGED: the prizes offered at this venue changed since you loaded the page'
      using errcode = 'P0001';
  end if;

  if p_goalscorer_player_id is not null then
    select players.team_id, players.active into v_goalscorer_team_id, v_goalscorer_active
    from players
    where players.player_id = p_goalscorer_player_id;

    if v_goalscorer_team_id is null then
      raise exception 'INVALID_GOALSCORER_SELECTION: no player exists for this id'
        using errcode = 'P0001';
    end if;

    if v_goalscorer_team_id <> v_home_team_id and v_goalscorer_team_id <> v_away_team_id then
      raise exception 'INVALID_GOALSCORER_SELECTION: this player does not belong to either team in this match'
        using errcode = 'P0001';
    end if;

    if not v_goalscorer_active then
      raise exception 'INVALID_GOALSCORER_SELECTION: this player is not currently selectable'
        using errcode = 'P0001';
    end if;
  end if;

  -- Coherence between answers. It judges a NEW answer or an EDIT: an exact replay was returned above and is never judged again, so a
  -- prediction accepted before this rule keeps being returned as it is. The order is the application's (lib/gaming/predictions/
  -- prizeLadder.ts, progressiveCoherenceProblems), and the texts are the application's, so the same refusal reads the same from either:
  --   0-0: a later attempted category can only be answered with an explicit NONE;
  --   any goal: NONE is not an answer for a later category;
  --   the first team to score needs at least one goal in the predicted scoreline;
  --   the goalscorer must belong to a team with at least one goal in the predicted scoreline.
  -- A category that was not attempted is NOT_ATTEMPTED, is never completed here and is never raised to a level.
  if p_predicted_home_score + p_predicted_away_score = 0 then
    if p_first_team_state = 'PICKED' or p_goalscorer_state = 'PICKED' or p_goal_minute_state = 'PICKED' then
      raise exception 'INVALID_ATTEMPT_SHAPE: With a 0-0 scoreline, a later category can only be answered with none.'
        using errcode = 'P0001';
    end if;
  else
    if p_first_team_state = 'NONE' or p_goalscorer_state = 'NONE' or p_goal_minute_state = 'NONE' then
      raise exception 'INVALID_ATTEMPT_SHAPE: With goals in the scoreline, none is not a valid answer for a later category.'
        using errcode = 'P0001';
    end if;
    if p_first_team_state = 'PICKED'
       and ((p_first_team = 'HOME' and p_predicted_home_score = 0)
         or (p_first_team = 'AWAY' and p_predicted_away_score = 0)) then
      raise exception 'INVALID_ATTEMPT_SHAPE: The first team to score must have at least one goal in the predicted scoreline.'
        using errcode = 'P0001';
    end if;
    if p_goalscorer_state = 'PICKED'
       and ((v_goalscorer_team_id = v_home_team_id and p_predicted_home_score = 0)
         or (v_goalscorer_team_id = v_away_team_id and p_predicted_away_score = 0)) then
      raise exception 'INVALID_ATTEMPT_SHAPE: The goalscorer must belong to a team with at least one goal in the predicted scoreline.'
        using errcode = 'P0001';
    end if;
  end if;

  select predictions.prediction_id, predictions.venue_activation_id
    into v_existing_id, v_existing_venue_activation_id
  from predictions
  where predictions.match_id = p_match_id
    and predictions.gaming_member_id = p_gaming_member_id
  for update;

  if v_existing_id is not null and v_existing_venue_activation_id <> p_venue_activation_id then
    raise exception 'VENUE_ACTIVATION_IMMUTABLE: this prediction was first submitted through a different venue activation'
      using errcode = 'P0001';
  end if;

  if v_existing_id is null then
    insert into predictions (
      match_id, gaming_member_id, venue_activation_id,
      predicted_home_score, predicted_away_score,
      predicted_goalscorer_player_id, predicted_goal_minute_regulation, predicted_goal_minute_stoppage,
      predicted_first_team_to_score,
      prediction_contract, first_team_state, goalscorer_state, goal_minute_state,
      accepted_offer_digest, accepted_offer_max_level,
      geo_verified_at, measured_distance_meters, reported_accuracy_meters, geo_eligible
    )
    values (
      p_match_id, p_gaming_member_id, p_venue_activation_id,
      p_predicted_home_score, p_predicted_away_score,
      p_goalscorer_player_id, p_goal_minute_regulation, p_goal_minute_stoppage,
      p_first_team,
      v_contract, p_first_team_state, p_goalscorer_state, p_goal_minute_state,
      v_digest, v_max_level,
      p_geo_verified_at, p_measured_distance_meters, p_reported_accuracy_meters, p_geo_eligible
    )
    returning predictions.prediction_id into v_existing_id;
  else
    -- The whole row is replaced: a lower attempted level overwrites every
    -- higher category with NOT_ATTEMPTED and no value, in this statement.
    update predictions set
      predicted_home_score = p_predicted_home_score,
      predicted_away_score = p_predicted_away_score,
      predicted_goalscorer_player_id = p_goalscorer_player_id,
      predicted_goal_minute_regulation = p_goal_minute_regulation,
      predicted_goal_minute_stoppage = p_goal_minute_stoppage,
      predicted_first_team_to_score = p_first_team,
      first_team_state = p_first_team_state,
      goalscorer_state = p_goalscorer_state,
      goal_minute_state = p_goal_minute_state,
      accepted_offer_digest = v_digest,
      accepted_offer_max_level = v_max_level,
      geo_verified_at = p_geo_verified_at,
      measured_distance_meters = p_measured_distance_meters,
      reported_accuracy_meters = p_reported_accuracy_meters,
      geo_eligible = p_geo_eligible,
      updated_at = now()
    where predictions.prediction_id = v_existing_id;
  end if;

  return query select * from predictions where predictions.prediction_id = v_existing_id;
end;
$$;

create or replace function finalize_match_result_atomically(
  p_match_result_id uuid,
  p_finalized_by_gaming_member_id uuid,
  p_reason text default null,
  p_expected_digest text default null
)
returns table (
  match_result_id uuid,
  match_id uuid,
  finalized_at timestamptz,
  already_finalized boolean
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_match_id uuid;
  v_home_team_id uuid;
  v_away_team_id uuid;
  v_home_score integer;
  v_away_score integer;
  v_supersedes_id uuid;
  v_activity_classification text;
  v_xp_eligible boolean;
  v_cancelled_at timestamptz;
  v_existing_finalized_at timestamptz;
  v_new_finalized_at timestamptz;
  v_has_authority boolean;
  r_prediction record;
  v_official_goal_count integer;
  v_first_scorer_player_id uuid;
  v_first_is_own_goal boolean;
  v_first_scorer_team_id uuid;
  v_official_first_team text;
  v_scoreline_correct boolean;
  v_goalscorer_correct boolean;
  v_goal_minute_correct boolean;
  v_first_team_correct boolean;
  v_attempted_level smallint;
  v_ladder_level smallint;
  v_dimension_count integer;
  v_dimension_keys text[];
  v_evaluation_id uuid;
  v_tier_id uuid;
  v_performance_band_key text;
  v_experience_summary_id uuid;
  v_lineage integer;
begin
  select match_results.match_id into v_match_id
  from match_results
  where match_results.match_result_id = p_match_result_id;

  if v_match_id is null then
    raise exception 'MATCH_RESULT_NOT_FOUND: no draft result exists for this id'
      using errcode = 'P0001';
  end if;

  -- Match lock first (shared lock order with save and correct), then the
  -- result row; every fact below is read AFTER both are held.
  perform 1 from matches where matches.match_id = v_match_id for no key update;

  select match_results.home_score, match_results.away_score,
         match_results.finalized_at, match_results.supersedes_match_result_id
    into v_home_score, v_away_score, v_existing_finalized_at, v_supersedes_id
  from match_results
  where match_results.match_result_id = p_match_result_id
  for update;

  if not found then
    raise exception 'MATCH_RESULT_NOT_FOUND: no draft result exists for this id'
      using errcode = 'P0001';
  end if;

  select exists(
    select 1 from authority_grants
    where authority_grants.gaming_member_id = p_finalized_by_gaming_member_id
      and authority_grants.authority_class = 'CONSEQUENTIAL_FINALIZER'
      and authority_grants.revoked_at is null
  ) into v_has_authority;

  if not v_has_authority then
    raise exception 'CONSEQUENTIAL_FINALIZER_AUTHORITY_REQUIRED: this action requires Consequential Finalizer authority'
      using errcode = 'P0001';
  end if;

  if p_expected_digest is null or length(btrim(p_expected_digest)) = 0 then
    raise exception 'MATCH_RESULT_DIGEST_REQUIRED: the digest of the reviewed result content is required'
      using errcode = 'P0001';
  end if;

  if v_supersedes_id is not null then
    raise exception 'MATCH_RESULT_IS_CORRECTION: this result supersedes a prior finalized result and must be finalized as a correction'
      using errcode = 'P0001';
  end if;

  -- An already-finalized result is an idempotent replay only for the
  -- exact content that was finalized.
  if v_existing_finalized_at is not null then
    if p_expected_digest <> match_result_content_digest(p_match_result_id) then
      raise exception 'MATCH_RESULT_DIGEST_MISMATCH: the reviewed content is not the content of this result'
        using errcode = 'P0001';
    end if;
    return query select p_match_result_id, v_match_id, v_existing_finalized_at, true;
    return;
  end if;

  select matches.cancelled_at into v_cancelled_at
  from matches
  where matches.match_id = v_match_id;

  if v_cancelled_at is not null then
    raise exception 'MATCH_CANCELLED: this match has been cancelled'
      using errcode = 'P0001';
  end if;

  if p_expected_digest <> match_result_content_digest(p_match_result_id) then
    raise exception 'MATCH_RESULT_DIGEST_MISMATCH: the draft changed since it was reviewed; reload and review it again'
      using errcode = 'P0001';
  end if;

  perform assert_match_result_integrity(p_match_result_id);

  v_new_finalized_at := now();

  update match_results
     set finalized_at = v_new_finalized_at,
         finalized_by_gaming_member_id = p_finalized_by_gaming_member_id
   where match_results.match_result_id = p_match_result_id;

  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used,
    target_type, target_id, occurred_at, resulting_reference, outcome, reason
  )
  values (
    'FINALIZE_RESULT', 'GAMING_MEMBER', p_finalized_by_gaming_member_id, 'CONSEQUENTIAL_FINALIZER',
    'match_results', p_match_result_id, v_new_finalized_at,
    jsonb_build_object('table', 'match_results', 'id', p_match_result_id),
    'SUCCESS', p_reason
  );

  select matches.home_team_id, matches.away_team_id, matches.activity_classification, matches.xp_eligible
    into v_home_team_id, v_away_team_id, v_activity_classification, v_xp_eligible
  from matches
  where matches.match_id = v_match_id;

  select count(*) into v_official_goal_count
  from official_goal_events
  where official_goal_events.match_result_id = p_match_result_id
    and official_goal_events.minute_regulation between 1 and 90;

  -- Chronological order is (minute, stoppage, ordinal). The previous key
  -- minute + stoppage tied first-half stoppage 45+10 with ordinary
  -- minute 55 and let a later goal be treated as the first.
  select official_goal_events.scorer_player_id, official_goal_events.is_own_goal
    into v_first_scorer_player_id, v_first_is_own_goal
  from official_goal_events
  where official_goal_events.match_result_id = p_match_result_id
    and official_goal_events.minute_regulation between 1 and 90
  order by official_goal_events.minute_regulation asc,
           coalesce(official_goal_events.minute_stoppage, 0) asc,
           official_goal_events.ordinal asc
  limit 1;

  if v_first_scorer_player_id is null then
    v_official_first_team := 'NO_GOAL';
  else
    select players.team_id into v_first_scorer_team_id
    from players
    where players.player_id = v_first_scorer_player_id;

    if v_first_is_own_goal then
      v_official_first_team := case when v_first_scorer_team_id = v_home_team_id then 'AWAY' else 'HOME' end;
    else
      v_official_first_team := case when v_first_scorer_team_id = v_home_team_id then 'HOME' else 'AWAY' end;
    end if;
  end if;

  -- Position of this result in the explicit supersession chain (0 for a first result).
  v_lineage := match_result_lineage_ordinal(p_match_result_id);

  for r_prediction in
    select predictions.prediction_id, predictions.gaming_member_id, predictions.venue_activation_id,
           predictions.predicted_home_score, predictions.predicted_away_score,
           predictions.predicted_goalscorer_player_id,
           predictions.predicted_goal_minute_regulation, predictions.predicted_goal_minute_stoppage,
           predictions.predicted_first_team_to_score, predictions.created_at,
           predictions.prediction_contract, predictions.first_team_state,
           predictions.goalscorer_state, predictions.goal_minute_state,
           predictions.attempted_level
    from predictions
    where predictions.match_id = v_match_id
  loop
    v_scoreline_correct := (r_prediction.predicted_home_score = v_home_score and r_prediction.predicted_away_score = v_away_score);

    if r_prediction.prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
      -- Explicit state per category. NOT_ATTEMPTED has no outcome (null)
      -- and stops the ladder; NONE is an answer, correct exactly when the
      -- official record has no regulation-time goals; PICKED is compared.
      -- The state is read, never a null in a value column.
      if r_prediction.first_team_state = 'NOT_ATTEMPTED' then
        v_first_team_correct := null;
      elsif r_prediction.first_team_state = 'NONE' then
        v_first_team_correct := (v_official_first_team = 'NO_GOAL');
      else
        v_first_team_correct := (r_prediction.predicted_first_team_to_score = v_official_first_team);
      end if;

      if r_prediction.goalscorer_state = 'NOT_ATTEMPTED' then
        v_goalscorer_correct := null;
      elsif r_prediction.goalscorer_state = 'NONE' then
        v_goalscorer_correct := (v_official_goal_count = 0);
      else
        v_goalscorer_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.scorer_player_id = r_prediction.predicted_goalscorer_player_id
            and not official_goal_events.is_own_goal
        );
      end if;

      if r_prediction.goal_minute_state = 'NOT_ATTEMPTED' then
        v_goal_minute_correct := null;
      elsif r_prediction.goal_minute_state = 'NONE' then
        v_goal_minute_correct := (v_official_goal_count = 0);
      else
        v_goal_minute_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.minute_regulation = r_prediction.predicted_goal_minute_regulation
            and official_goal_events.minute_stoppage is not distinct from r_prediction.predicted_goal_minute_stoppage
        );
      end if;

      v_attempted_level := r_prediction.attempted_level;
      v_ladder_level := case when r_prediction.prediction_contract = 'SCORE_SCORER_MINUTE_V1'
        then prediction_three_question_ladder_level(v_scoreline_correct, v_goalscorer_correct, v_goal_minute_correct)
        else prediction_prize_ladder_level(v_scoreline_correct, v_first_team_correct, v_goalscorer_correct, v_goal_minute_correct) end;
    else
      if r_prediction.predicted_goalscorer_player_id is null then
        v_goalscorer_correct := (v_official_goal_count = 0);
      else
        v_goalscorer_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.scorer_player_id = r_prediction.predicted_goalscorer_player_id
            and not official_goal_events.is_own_goal
        );
      end if;

      if r_prediction.predicted_goal_minute_regulation is null then
        v_goal_minute_correct := (v_official_goal_count = 0);
      else
        v_goal_minute_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.minute_regulation = r_prediction.predicted_goal_minute_regulation
            and official_goal_events.minute_stoppage is not distinct from r_prediction.predicted_goal_minute_stoppage
        );
      end if;

      if r_prediction.predicted_first_team_to_score is null then
        v_first_team_correct := (v_official_first_team = 'NO_GOAL');
      else
        v_first_team_correct := (r_prediction.predicted_first_team_to_score = v_official_first_team);
      end if;


      v_attempted_level := null;
      v_ladder_level := null;
    end if;

    v_dimension_count := (
      v_scoreline_correct::int
      + coalesce(v_goalscorer_correct::int, 0)
      + coalesce(v_goal_minute_correct::int, 0)
      + coalesce(v_first_team_correct::int, 0)
    );

    v_dimension_keys := array[]::text[];
    if v_scoreline_correct then v_dimension_keys := array_append(v_dimension_keys, 'EXACT_SCORELINE'); end if;
    if v_goalscorer_correct then v_dimension_keys := array_append(v_dimension_keys, 'ANY_GOALSCORER'); end if;
    if v_goal_minute_correct then v_dimension_keys := array_append(v_dimension_keys, 'ANY_GOAL_MINUTE'); end if;
    if v_first_team_correct then v_dimension_keys := array_append(v_dimension_keys, 'FIRST_TEAM_TO_SCORE'); end if;

    insert into evaluations (
      prediction_id, match_result_id, scoreline_correct, goalscorer_correct,
      goal_minute_correct, first_team_to_score_correct, correct_dimension_count,
      prediction_contract, attempted_level, ladder_level
    )
    values (
      r_prediction.prediction_id, p_match_result_id, v_scoreline_correct, v_goalscorer_correct,
      v_goal_minute_correct, v_first_team_correct, v_dimension_count,
      r_prediction.prediction_contract, v_attempted_level, v_ladder_level
    )
    returning evaluations.evaluation_id into v_evaluation_id;

    v_performance_band_key := 'CORRECT_' || v_dimension_count || case when r_prediction.prediction_contract = 'SCORE_SCORER_MINUTE_V1' then '_OF_3' else '_OF_4' end;

    select record_experience_summary_atomically.experience_summary_id into v_experience_summary_id
    from record_experience_summary_atomically(
      r_prediction.gaming_member_id,
      'SOCCER_PREDICTIONS',
      'SOCCER_PREDICTIONS',
      v_activity_classification,
      'ADMIN_FINALIZED',
      r_prediction.created_at,
      v_new_finalized_at,
      true,
      v_performance_band_key,
      v_evaluation_id::text,
      case when r_prediction.prediction_contract = 'SCORE_SCORER_MINUTE_V1' then 'predictions-three-v1' else 'predictions-v2' end,
      null,
      v_evaluation_id::text,
      jsonb_build_object(
        'correctDimensionCount', v_dimension_count,
        'scorelineCorrect', v_scoreline_correct,
        'goalscorerCorrect', v_goalscorer_correct,
        'goalMinuteCorrect', v_goal_minute_correct,
        'firstTeamCorrect', v_first_team_correct
      ),
      v_dimension_count,
      v_dimension_keys,
      coalesce(v_xp_eligible, false)
    );

    perform 1 from process_experience_summary_consequences_atomically(v_experience_summary_id);

    -- COMPLETE_COUNT_V1: equality on the number of correct dimensions.
    -- PROGRESSIVE_LADDER_V1: the tier of the WON level; level 0 has no tier
    -- and a level without a tier has no prize. Never a descent to another
    -- level's prize.
    v_tier_id := null;
    if r_prediction.prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
      if v_ladder_level >= 1 then
        select prize_tiers.prize_tier_id into v_tier_id
        from prize_tiers
        where prize_tiers.venue_activation_id = r_prediction.venue_activation_id
          and prize_tiers.ladder_level = v_ladder_level;
      end if;
    else
      select prize_tiers.prize_tier_id into v_tier_id
      from prize_tiers
      where prize_tiers.venue_activation_id = r_prediction.venue_activation_id
        and prize_tiers.correct_dimension_count = v_dimension_count;
    end if;

    if v_tier_id is not null then
      insert into prize_qualifications (
        evaluation_id, gaming_member_id, venue_activation_id, prize_tier_id, lineage_ordinal
      )
      values (
        v_evaluation_id, r_prediction.gaming_member_id, r_prediction.venue_activation_id, v_tier_id, v_lineage
      );
    end if;
  end loop;

  return query select p_match_result_id, v_match_id, v_new_finalized_at, false;
end;
$$;

create or replace function correct_match_result_atomically(
  p_match_result_id uuid,
  p_finalized_by_gaming_member_id uuid,
  p_reason text,
  p_expected_digest text default null
)
returns table (
  match_result_id uuid,
  match_id uuid,
  finalized_at timestamptz,
  supersedes_match_result_id uuid,
  already_finalized boolean
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_match_id uuid;
  v_home_team_id uuid;
  v_away_team_id uuid;
  v_home_score integer;
  v_away_score integer;
  v_activity_classification text;
  v_xp_eligible boolean;
  v_cancelled_at timestamptz;
  v_existing_finalized_at timestamptz;
  v_new_finalized_at timestamptz;
  v_supersedes_id uuid;
  v_supersedes_finalized_at timestamptz;
  v_has_authority boolean;
  r_prediction record;
  v_official_goal_count integer;
  v_first_scorer_player_id uuid;
  v_first_is_own_goal boolean;
  v_first_scorer_team_id uuid;
  v_official_first_team text;
  v_scoreline_correct boolean;
  v_goalscorer_correct boolean;
  v_goal_minute_correct boolean;
  v_first_team_correct boolean;
  v_attempted_level smallint;
  v_ladder_level smallint;
  v_dimension_count integer;
  v_dimension_keys text[];
  v_new_evaluation_id uuid;
  v_old_evaluation_id uuid;
  v_old_prize_qualification_id uuid;
  v_new_tier_id uuid;
  v_new_tier_label text;
  v_last_redeemed_id uuid;
  v_last_redeemed_tier_id uuid;
  v_last_redeemed_label text;
  v_last_redeemed_basis text;
  v_last_redeemed_observed text;
  v_last_redeemed_ordinal integer;
  v_last_redeemed_dimension_count integer;
  v_new_key_text text;
  v_last_key_text text;
  v_redeemed_count integer;
  v_unordered_redeemed integer;
  v_lineage integer;
  v_hold_basis text;
  v_hold_text text;
  v_performance_band_key text;
  v_old_experience_summary_id uuid;
  v_new_experience_summary_id uuid;
begin
  if p_reason is null or length(trim(p_reason)) = 0 then
    raise exception 'REASON_REQUIRED: correction requires a reason'
      using errcode = 'P0001';
  end if;

  select match_results.match_id into v_match_id
  from match_results
  where match_results.match_result_id = p_match_result_id;

  if v_match_id is null then
    raise exception 'MATCH_RESULT_NOT_FOUND: no correction draft exists for this id'
      using errcode = 'P0001';
  end if;

  perform 1 from matches where matches.match_id = v_match_id for no key update;

  select match_results.home_score, match_results.away_score,
         match_results.finalized_at, match_results.supersedes_match_result_id
    into v_home_score, v_away_score, v_existing_finalized_at, v_supersedes_id
  from match_results
  where match_results.match_result_id = p_match_result_id
  for update;

  if not found then
    raise exception 'MATCH_RESULT_NOT_FOUND: no correction draft exists for this id'
      using errcode = 'P0001';
  end if;

  if v_supersedes_id is null then
    raise exception 'NOT_A_CORRECTION: this result does not supersede a prior finalized result'
      using errcode = 'P0001';
  end if;

  select exists(
    select 1 from authority_grants
    where authority_grants.gaming_member_id = p_finalized_by_gaming_member_id
      and authority_grants.authority_class = 'CONSEQUENTIAL_FINALIZER'
      and authority_grants.revoked_at is null
  ) into v_has_authority;

  if not v_has_authority then
    raise exception 'CONSEQUENTIAL_FINALIZER_AUTHORITY_REQUIRED: this action requires Consequential Finalizer authority'
      using errcode = 'P0001';
  end if;

  if p_expected_digest is null or length(btrim(p_expected_digest)) = 0 then
    raise exception 'MATCH_RESULT_DIGEST_REQUIRED: the digest of the reviewed result content is required'
      using errcode = 'P0001';
  end if;

  if v_existing_finalized_at is not null then
    if p_expected_digest <> match_result_content_digest(p_match_result_id) then
      raise exception 'MATCH_RESULT_DIGEST_MISMATCH: the reviewed content is not the content of this result'
        using errcode = 'P0001';
    end if;
    return query select p_match_result_id, v_match_id, v_existing_finalized_at, v_supersedes_id, true;
    return;
  end if;

  select matches.cancelled_at into v_cancelled_at
  from matches
  where matches.match_id = v_match_id;

  if v_cancelled_at is not null then
    raise exception 'MATCH_CANCELLED: this match has been cancelled'
      using errcode = 'P0001';
  end if;

  select match_results.finalized_at into v_supersedes_finalized_at
  from match_results
  where match_results.match_result_id = v_supersedes_id
  for update;

  if v_supersedes_finalized_at is null then
    raise exception 'SUPERSEDED_RESULT_NOT_FINALIZED: the result being corrected is not itself finalized'
      using errcode = 'P0001';
  end if;

  if p_expected_digest <> match_result_content_digest(p_match_result_id) then
    raise exception 'MATCH_RESULT_DIGEST_MISMATCH: the draft changed since it was reviewed; reload and review it again'
      using errcode = 'P0001';
  end if;

  perform assert_match_result_integrity(p_match_result_id);

  -- Lock every entitlement of the result being superseded BEFORE deciding
  -- anything about delivery. A redemption or a hold release racing this
  -- correction either committed first (and is seen below) or waits and
  -- then finds the row superseded. No lock ORDER is imposed on these rows
  -- (no ordering by identifier or time): this is the only function that
  -- takes several entitlement locks, it does so while holding the match
  -- lock that serializes every settlement operation, and redeem and
  -- release take exactly one entitlement lock and wait on nothing else —
  -- so no wait cycle can form.
  perform 1
  from prize_qualifications
  join evaluations on evaluations.evaluation_id = prize_qualifications.evaluation_id
  where evaluations.match_result_id = v_supersedes_id
  for update of prize_qualifications;

  v_new_finalized_at := now();

  update match_results
     set finalized_at = v_new_finalized_at,
         finalized_by_gaming_member_id = p_finalized_by_gaming_member_id
   where match_results.match_result_id = p_match_result_id;

  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used,
    target_type, target_id, occurred_at, previous_reference, resulting_reference, outcome, reason
  )
  values (
    'CORRECT_RESULT', 'GAMING_MEMBER', p_finalized_by_gaming_member_id, 'CONSEQUENTIAL_FINALIZER',
    'match_results', p_match_result_id, v_new_finalized_at,
    jsonb_build_object('table', 'match_results', 'id', v_supersedes_id),
    jsonb_build_object('table', 'match_results', 'id', p_match_result_id),
    'SUCCESS', p_reason
  );

  select matches.home_team_id, matches.away_team_id, matches.activity_classification, matches.xp_eligible
    into v_home_team_id, v_away_team_id, v_activity_classification, v_xp_eligible
  from matches
  where matches.match_id = v_match_id;

  select count(*) into v_official_goal_count
  from official_goal_events
  where official_goal_events.match_result_id = p_match_result_id
    and official_goal_events.minute_regulation between 1 and 90;

  select official_goal_events.scorer_player_id, official_goal_events.is_own_goal
    into v_first_scorer_player_id, v_first_is_own_goal
  from official_goal_events
  where official_goal_events.match_result_id = p_match_result_id
    and official_goal_events.minute_regulation between 1 and 90
  order by official_goal_events.minute_regulation asc,
           coalesce(official_goal_events.minute_stoppage, 0) asc,
           official_goal_events.ordinal asc
  limit 1;

  if v_first_scorer_player_id is null then
    v_official_first_team := 'NO_GOAL';
  else
    select players.team_id into v_first_scorer_team_id
    from players
    where players.player_id = v_first_scorer_player_id;

    if v_first_is_own_goal then
      v_official_first_team := case when v_first_scorer_team_id = v_home_team_id then 'AWAY' else 'HOME' end;
    else
      v_official_first_team := case when v_first_scorer_team_id = v_home_team_id then 'HOME' else 'AWAY' end;
    end if;
  end if;

  -- Position of this correction in the explicit supersession chain.
  v_lineage := match_result_lineage_ordinal(p_match_result_id);

  for r_prediction in
    select predictions.prediction_id, predictions.gaming_member_id, predictions.venue_activation_id,
           predictions.predicted_home_score, predictions.predicted_away_score,
           predictions.predicted_goalscorer_player_id,
           predictions.predicted_goal_minute_regulation, predictions.predicted_goal_minute_stoppage,
           predictions.predicted_first_team_to_score, predictions.created_at,
           predictions.prediction_contract, predictions.first_team_state,
           predictions.goalscorer_state, predictions.goal_minute_state,
           predictions.attempted_level
    from predictions
    where predictions.match_id = v_match_id
  loop
    select evaluations.evaluation_id
      into v_old_evaluation_id
    from evaluations
    where evaluations.prediction_id = r_prediction.prediction_id
      and evaluations.match_result_id = v_supersedes_id;

    v_scoreline_correct := (r_prediction.predicted_home_score = v_home_score and r_prediction.predicted_away_score = v_away_score);

    if r_prediction.prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
      -- Explicit state per category. NOT_ATTEMPTED has no outcome (null)
      -- and stops the ladder; NONE is an answer, correct exactly when the
      -- official record has no regulation-time goals; PICKED is compared.
      -- The state is read, never a null in a value column.
      if r_prediction.first_team_state = 'NOT_ATTEMPTED' then
        v_first_team_correct := null;
      elsif r_prediction.first_team_state = 'NONE' then
        v_first_team_correct := (v_official_first_team = 'NO_GOAL');
      else
        v_first_team_correct := (r_prediction.predicted_first_team_to_score = v_official_first_team);
      end if;

      if r_prediction.goalscorer_state = 'NOT_ATTEMPTED' then
        v_goalscorer_correct := null;
      elsif r_prediction.goalscorer_state = 'NONE' then
        v_goalscorer_correct := (v_official_goal_count = 0);
      else
        v_goalscorer_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.scorer_player_id = r_prediction.predicted_goalscorer_player_id
            and not official_goal_events.is_own_goal
        );
      end if;

      if r_prediction.goal_minute_state = 'NOT_ATTEMPTED' then
        v_goal_minute_correct := null;
      elsif r_prediction.goal_minute_state = 'NONE' then
        v_goal_minute_correct := (v_official_goal_count = 0);
      else
        v_goal_minute_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.minute_regulation = r_prediction.predicted_goal_minute_regulation
            and official_goal_events.minute_stoppage is not distinct from r_prediction.predicted_goal_minute_stoppage
        );
      end if;

      v_attempted_level := r_prediction.attempted_level;
      v_ladder_level := case when r_prediction.prediction_contract = 'SCORE_SCORER_MINUTE_V1'
        then prediction_three_question_ladder_level(v_scoreline_correct, v_goalscorer_correct, v_goal_minute_correct)
        else prediction_prize_ladder_level(v_scoreline_correct, v_first_team_correct, v_goalscorer_correct, v_goal_minute_correct) end;
    else
      if r_prediction.predicted_goalscorer_player_id is null then
        v_goalscorer_correct := (v_official_goal_count = 0);
      else
        v_goalscorer_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.scorer_player_id = r_prediction.predicted_goalscorer_player_id
            and not official_goal_events.is_own_goal
        );
      end if;

      if r_prediction.predicted_goal_minute_regulation is null then
        v_goal_minute_correct := (v_official_goal_count = 0);
      else
        v_goal_minute_correct := exists (
          select 1 from official_goal_events
          where official_goal_events.match_result_id = p_match_result_id
            and official_goal_events.minute_regulation between 1 and 90
            and official_goal_events.minute_regulation = r_prediction.predicted_goal_minute_regulation
            and official_goal_events.minute_stoppage is not distinct from r_prediction.predicted_goal_minute_stoppage
        );
      end if;

      if r_prediction.predicted_first_team_to_score is null then
        v_first_team_correct := (v_official_first_team = 'NO_GOAL');
      else
        v_first_team_correct := (r_prediction.predicted_first_team_to_score = v_official_first_team);
      end if;


      v_attempted_level := null;
      v_ladder_level := null;
    end if;

    v_dimension_count := (
      v_scoreline_correct::int
      + coalesce(v_goalscorer_correct::int, 0)
      + coalesce(v_goal_minute_correct::int, 0)
      + coalesce(v_first_team_correct::int, 0)
    );

    v_dimension_keys := array[]::text[];
    if v_scoreline_correct then v_dimension_keys := array_append(v_dimension_keys, 'EXACT_SCORELINE'); end if;
    if v_goalscorer_correct then v_dimension_keys := array_append(v_dimension_keys, 'ANY_GOALSCORER'); end if;
    if v_goal_minute_correct then v_dimension_keys := array_append(v_dimension_keys, 'ANY_GOAL_MINUTE'); end if;
    if v_first_team_correct then v_dimension_keys := array_append(v_dimension_keys, 'FIRST_TEAM_TO_SCORE'); end if;

    insert into evaluations (
      prediction_id, match_result_id, scoreline_correct, goalscorer_correct,
      goal_minute_correct, first_team_to_score_correct, correct_dimension_count,
      prediction_contract, attempted_level, ladder_level
    )
    values (
      r_prediction.prediction_id, p_match_result_id, v_scoreline_correct, v_goalscorer_correct,
      v_goal_minute_correct, v_first_team_correct, v_dimension_count,
      r_prediction.prediction_contract, v_attempted_level, v_ladder_level
    )
    returning evaluations.evaluation_id into v_new_evaluation_id;

    v_performance_band_key := 'CORRECT_' || v_dimension_count || case when r_prediction.prediction_contract = 'SCORE_SCORER_MINUTE_V1' then '_OF_3' else '_OF_4' end;

    v_old_experience_summary_id := null;
    if v_old_evaluation_id is not null then
      select experience_summaries.experience_summary_id into v_old_experience_summary_id
      from experience_summaries
      where experience_summaries.experience_key = 'SOCCER_PREDICTIONS'
        and experience_summaries.idempotency_key = v_old_evaluation_id::text;
    end if;

    select record_experience_summary_atomically.experience_summary_id into v_new_experience_summary_id
    from record_experience_summary_atomically(
      r_prediction.gaming_member_id,
      'SOCCER_PREDICTIONS',
      'SOCCER_PREDICTIONS',
      v_activity_classification,
      'ADMIN_FINALIZED',
      r_prediction.created_at,
      v_new_finalized_at,
      true,
      v_performance_band_key,
      v_new_evaluation_id::text,
      case when r_prediction.prediction_contract = 'SCORE_SCORER_MINUTE_V1' then 'predictions-three-v1' else 'predictions-v2' end,
      v_old_experience_summary_id,
      v_new_evaluation_id::text,
      jsonb_build_object(
        'correctDimensionCount', v_dimension_count,
        'scorelineCorrect', v_scoreline_correct,
        'goalscorerCorrect', v_goalscorer_correct,
        'goalMinuteCorrect', v_goal_minute_correct,
        'firstTeamCorrect', v_first_team_correct,
        'correction', true
      ),
      v_dimension_count,
      v_dimension_keys,
      coalesce(v_xp_eligible, false)
    );

    perform 1 from process_experience_summary_consequences_atomically(v_new_experience_summary_id);

    -- Prize policy. The old entitlement is always superseded (history is
    -- kept). What the correction issues in its place depends on what was
    -- PHYSICALLY DELIVERED for this member and activation, never on the
    -- old row alone.
    v_old_prize_qualification_id := null;
    if v_old_evaluation_id is not null then
      select prize_qualifications.prize_qualification_id into v_old_prize_qualification_id
      from prize_qualifications
      where prize_qualifications.evaluation_id = v_old_evaluation_id;

      update prize_qualifications
         set superseded_at = v_new_finalized_at
       where prize_qualifications.evaluation_id = v_old_evaluation_id
         and prize_qualifications.superseded_at is null;
    end if;

    v_new_tier_id := null;
    v_new_tier_label := null;
    if r_prediction.prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
      if v_ladder_level >= 1 then
        select prize_tiers.prize_tier_id, prize_tiers.prize_label
          into v_new_tier_id, v_new_tier_label
        from prize_tiers
        where prize_tiers.venue_activation_id = r_prediction.venue_activation_id
          and prize_tiers.ladder_level = v_ladder_level;
      end if;
    else
      select prize_tiers.prize_tier_id, prize_tiers.prize_label
        into v_new_tier_id, v_new_tier_label
      from prize_tiers
      where prize_tiers.venue_activation_id = r_prediction.venue_activation_id
        and prize_tiers.correct_dimension_count = v_dimension_count;
    end if;

    if v_new_tier_id is not null then
      v_last_redeemed_id := null;
      v_last_redeemed_tier_id := null;
      v_last_redeemed_label := null;
      v_last_redeemed_basis := null;
      v_last_redeemed_observed := null;
      v_last_redeemed_ordinal := null;

      select count(*) filter (where prize_qualifications.redeemed_at is not null),
             count(*) filter (where prize_qualifications.redeemed_at is not null
                                and prize_qualifications.lineage_ordinal is null)
        into v_redeemed_count, v_unordered_redeemed
      from prize_qualifications
      where prize_qualifications.gaming_member_id = r_prediction.gaming_member_id
        and prize_qualifications.venue_activation_id = r_prediction.venue_activation_id;

      -- Latest delivery = the redeemed row at the highest LINEAGE position
      -- (its result's place in the explicit supersession chain). Never a
      -- timestamp, never an id: transaction-start times cannot order a
      -- chain, because transactions can begin in one order and take their
      -- locks in another, and one transaction can write many rows with one
      -- timestamp. (member, activation, lineage_ordinal) is unique, so the
      -- latest position is unambiguous when every delivery has one.
      select prize_qualifications.prize_qualification_id,
             prize_qualifications.prize_tier_id,
             prize_qualifications.redeemed_prize_label,
             prize_qualifications.redeemed_prize_label_basis,
             prize_qualifications.legacy_observed_prize_label,
             prize_qualifications.lineage_ordinal
        into v_last_redeemed_id, v_last_redeemed_tier_id, v_last_redeemed_label,
             v_last_redeemed_basis, v_last_redeemed_observed, v_last_redeemed_ordinal
      from prize_qualifications
      where prize_qualifications.gaming_member_id = r_prediction.gaming_member_id
        and prize_qualifications.venue_activation_id = r_prediction.venue_activation_id
        and prize_qualifications.redeemed_at is not null
        and prize_qualifications.lineage_ordinal is not null
      order by prize_qualifications.lineage_ordinal desc
      limit 1;

      v_hold_basis := null;
      v_hold_text := null;
      v_last_redeemed_dimension_count := null;
      if v_last_redeemed_tier_id is not null then
        -- A delivered tier carries exactly one key; the ladder level for a
        -- progressive Match, the correct-dimension count for a historical one.
        select coalesce(prize_tiers.ladder_level, prize_tiers.correct_dimension_count) into v_last_redeemed_dimension_count
        from prize_tiers
        where prize_tiers.prize_tier_id = v_last_redeemed_tier_id;
      end if;

      if r_prediction.prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then
        v_new_key_text := 'level ' || v_ladder_level || ' of 4';
        v_last_key_text := 'level ' || coalesce(v_last_redeemed_dimension_count::text, '?') || ' of 4';
      else
        v_new_key_text := v_dimension_count || ' of 4 correct';
        v_last_key_text := coalesce(v_last_redeemed_dimension_count::text, '?') || ' of 4 correct';
      end if;

      if v_redeemed_count = 0 then
        -- Nothing delivered yet: replace the unredeemed entitlement.
        insert into prize_qualifications (
          evaluation_id, gaming_member_id, venue_activation_id, prize_tier_id,
          replaces_prize_qualification_id, lineage_ordinal
        )
        values (
          v_new_evaluation_id, r_prediction.gaming_member_id, r_prediction.venue_activation_id, v_new_tier_id,
          v_old_prize_qualification_id, v_lineage
        );
      else
        if v_lineage is null or v_unordered_redeemed > 0 or v_last_redeemed_id is null or v_last_redeemed_ordinal >= v_lineage then
          -- A delivery exists whose place in the chain cannot be
          -- established (or sits at or beyond this correction, or this
          -- correction's own place is unreadable): do not invent an
          -- order. Hold for reconciliation, naming no prior. (The null
          -- test comes first: comparing against a null position would
          -- otherwise read as "not later" instead of "unknown".)
          v_hold_basis := 'DELIVERY_ORDER_UNKNOWN';
          v_last_redeemed_id := null;
          v_hold_text := format(
            'A correction affected a prize for a member who already has a delivery, but the order of this member''s deliveries and replacements could not be established from the records. Now entitled to: "%s" (%s). A Consequential Finalizer must reconcile this with the venue, with a reason, before any further delivery.',
            v_new_tier_label, v_new_key_text
          );
        elsif v_last_redeemed_basis = 'SNAPSHOT_AT_REDEMPTION'
              and v_last_redeemed_tier_id = v_new_tier_id
              and v_last_redeemed_label = v_new_tier_label then
          -- Same prize identity AND the label recorded at delivery equals
          -- today's definition: the original delivery already satisfies it.
          insert into prize_qualifications (
            evaluation_id, gaming_member_id, venue_activation_id, prize_tier_id,
            replaces_prize_qualification_id, fulfilled_by_prize_qualification_id, lineage_ordinal
          )
          values (
            v_new_evaluation_id, r_prediction.gaming_member_id, r_prediction.venue_activation_id, v_new_tier_id,
            v_old_prize_qualification_id, v_last_redeemed_id, v_lineage
          );
        elsif v_last_redeemed_basis = 'SNAPSHOT_AT_REDEMPTION' then
          v_hold_basis := 'DELIVERED_PRIZE_CHANGED';
          v_hold_text := format(
            'A correction changed a prize that was already delivered. Delivered: "%s" (%s). Now entitled to: "%s" (%s). No further delivery is authorized until a Consequential Finalizer releases this hold with a reason.',
            v_last_redeemed_label,
            v_last_key_text,
            v_new_tier_label,
            v_new_key_text
          );
        else
          -- The earlier delivery predates delivery-time label snapshots:
          -- today's definition of that prize is not evidence of what was
          -- handed over, so equivalence is unknown and cannot be inferred.
          v_hold_basis := 'DELIVERY_EQUIVALENCE_UNKNOWN';
          v_hold_text := format(
            'A correction affected a prize that was already delivered, but that delivery was recorded before delivery-time prize labels were kept, so it cannot be shown to be the same prize. The earlier delivery is defined today as "%s" (%s), which may differ from what was handed over; this correction entitles the member to "%s" (%s). A Consequential Finalizer must reconcile this with the venue, with a reason, before any further delivery.',
            coalesce(v_last_redeemed_observed, '(no definition found)'),
            v_last_key_text,
            v_new_tier_label,
            v_new_key_text
          );
        end if;

        if v_hold_basis is not null then
          insert into prize_qualifications (
            evaluation_id, gaming_member_id, venue_activation_id, prize_tier_id,
            replaces_prize_qualification_id, lineage_ordinal,
            hold_prior_prize_qualification_id, held_at, hold_basis, hold_reason
          )
          values (
            v_new_evaluation_id, r_prediction.gaming_member_id, r_prediction.venue_activation_id, v_new_tier_id,
            v_old_prize_qualification_id, v_lineage,
            v_last_redeemed_id, v_new_finalized_at, v_hold_basis, v_hold_text
          );
        end if;
      end if;
    end if;
  end loop;

  return query select p_match_result_id, v_match_id, v_new_finalized_at, v_supersedes_id, false;
end;
$$;


do $$ declare r record; begin
  for r in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in (
      'upsert_progressive_prediction_atomically','finalize_match_result_atomically','correct_match_result_atomically',
      'progressive_offer_max_level','prediction_three_question_ladder_level'
    ) loop
    if has_function_privilege('anon',r.signature,'execute') or has_function_privilege('authenticated',r.signature,'execute') then
      raise exception 'FUNCTION_NOT_SERVER_ONLY: %',r.signature;
    end if;
    if not has_function_privilege('service_role',r.signature,'execute') then
      raise exception 'FUNCTION_MISSING_SERVER_GRANT: %',r.signature;
    end if;
  end loop;
end $$;
create or replace function redeem_prize_qualification_atomically(
  p_prize_qualification_id uuid,
  p_redeemed_by_gaming_member_id uuid,
  p_reason text default null
)
returns table (
  prize_qualification_id uuid,
  redeemed_at timestamptz,
  already_redeemed boolean
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_existing_redeemed_at timestamptz;
  v_existing_superseded_at timestamptz;
  v_held_at timestamptz;
  v_released_at timestamptz;
  v_fulfilled_by uuid;
  v_prize_tier_id uuid;
  v_prize_label text;
  v_new_redeemed_at timestamptz;
  v_has_authority boolean;
begin
  select prize_qualifications.redeemed_at, prize_qualifications.superseded_at,
         prize_qualifications.held_at, prize_qualifications.released_at,
         prize_qualifications.fulfilled_by_prize_qualification_id, prize_qualifications.prize_tier_id
    into v_existing_redeemed_at, v_existing_superseded_at,
         v_held_at, v_released_at, v_fulfilled_by, v_prize_tier_id
  from prize_qualifications
  where prize_qualifications.prize_qualification_id = p_prize_qualification_id
  for update;

  if not found then
    raise exception 'PRIZE_QUALIFICATION_NOT_FOUND: no qualification exists for this id'
      using errcode = 'P0001';
  end if;

  select exists(
    select 1 from authority_grants
    where authority_grants.gaming_member_id = p_redeemed_by_gaming_member_id
      and authority_grants.authority_class = 'CONSEQUENTIAL_FINALIZER'
      and authority_grants.revoked_at is null
  ) into v_has_authority;

  if not v_has_authority then
    raise exception 'CONSEQUENTIAL_FINALIZER_AUTHORITY_REQUIRED: this action requires Consequential Finalizer authority'
      using errcode = 'P0001';
  end if;

  -- The score-only entitlement is an entry in an external draw, not a beer delivery.
  -- Use the immutable evaluation basis, not the editable display label.
  if exists (
    select 1 from prize_qualifications q join evaluations e using (evaluation_id)
    where q.prize_qualification_id = p_prize_qualification_id
      and e.prediction_contract = 'SCORE_SCORER_MINUTE_V1' and e.ladder_level = 1
  ) then
    raise exception 'RAFFLE_ENTRY_NOT_REDEEMABLE: this qualification is a raffle entry, not a directly redeemable prize'
      using errcode = 'P0001';
  end if;

  -- Every decision below is made against the row as locked above.
  if v_existing_redeemed_at is not null then
    return query select p_prize_qualification_id, v_existing_redeemed_at, true;
    return;
  end if;

  if v_existing_superseded_at is not null then
    raise exception 'QUALIFICATION_SUPERSEDED: this qualification is no longer supported by the current result'
      using errcode = 'P0001';
  end if;

  if v_fulfilled_by is not null then
    raise exception 'PRIZE_ALREADY_FULFILLED: an earlier delivery already satisfies this entitlement'
      using errcode = 'P0001';
  end if;

  if v_held_at is not null and v_released_at is null then
    raise exception 'PRIZE_QUALIFICATION_HELD: this entitlement is on hold until a Consequential Finalizer releases it'
      using errcode = 'P0001';
  end if;

  select prize_tiers.prize_label into v_prize_label
  from prize_tiers
  where prize_tiers.prize_tier_id = v_prize_tier_id;

  v_new_redeemed_at := now();

  update prize_qualifications
     set redeemed_at = v_new_redeemed_at,
         redeemed_by_gaming_member_id = p_redeemed_by_gaming_member_id,
         redeemed_prize_label = v_prize_label,
         redeemed_prize_label_basis = 'SNAPSHOT_AT_REDEMPTION'
   where prize_qualifications.prize_qualification_id = p_prize_qualification_id;

  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used,
    target_type, target_id, resulting_reference, outcome, reason
  )
  values (
    'CONFIRM_PRIZE_REDEMPTION', 'GAMING_MEMBER', p_redeemed_by_gaming_member_id, 'CONSEQUENTIAL_FINALIZER',
    'prize_qualifications', p_prize_qualification_id,
    jsonb_build_object('table', 'prize_qualifications', 'id', p_prize_qualification_id),
    'SUCCESS', p_reason
  );

  return query select p_prize_qualification_id, v_new_redeemed_at, false;
end;
$$;
revoke execute on function redeem_prize_qualification_atomically(uuid,uuid,text) from public, anon, authenticated;
grant execute on function redeem_prize_qualification_atomically(uuid,uuid,text) to service_role;
create or replace function redemption_station_redeem(
  p_session_token_sha256 text,
  p_prize_qualification_id uuid,
  p_declared_operator text
)
returns table (outcome text, redeemed_at timestamptz, refusal text, event_id uuid)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_station_id uuid;
  v_station redemption_stations%rowtype;
  v_session redemption_station_sessions%rowtype;
  v_operator text := btrim(p_declared_operator);
  v_prize_activation uuid;
  v_redeemed_at timestamptz;
  v_superseded_at timestamptz;
  v_held_at timestamptz;
  v_released_at timestamptz;
  v_fulfilled_by uuid;
  v_prize_tier_id uuid;
  v_prize_label text;
  v_now timestamptz;
  v_event_id uuid := gen_random_uuid();
  v_refusal text;
begin
  select s.station_id into v_station_id from redemption_station_sessions s where s.token_sha256 = p_session_token_sha256;
  if not found then
    raise exception 'REDEMPTION_STATION_SESSION_INVALID: the session is not valid' using errcode = 'P0001';
  end if;
  select * into v_station from redemption_stations where station_id = v_station_id for share;
  -- read again once the station is locked: a revocation or a PIN change that was in progress has committed by now
  select * into v_session from redemption_station_sessions s where s.token_sha256 = p_session_token_sha256;
  if v_session.revoked_at is not null
     or clock_timestamp() >= v_session.expires_at
     or v_session.pin_version <> v_station.pin_version then
    raise exception 'REDEMPTION_STATION_SESSION_INVALID: the session is not valid' using errcode = 'P0001';
  end if;
  if v_station.revoked_at is not null or clock_timestamp() >= v_station.expires_at then
    raise exception 'REDEMPTION_STATION_CLOSED: the station is closed' using errcode = 'P0001';
  end if;
  if exists (select 1 from authority_grants g where g.gaming_member_id = v_station.actor_gaming_member_id and g.revoked_at is null) then
    raise exception 'REDEMPTION_STATION_ACTOR: the identity of a station must not hold any platform authority' using errcode = 'P0001';
  end if;
  if v_operator is null or length(v_operator) not between 2 and 40 or v_operator ~ '[[:cntrl:]]' then
    raise exception 'REDEMPTION_STATION_OPERATOR: the declared name must have 2 to 40 characters and no control characters' using errcode = 'P0001';
  end if;

  -- scope: this station's activation and match, and nothing else; an unknown or foreign prize is not even looked at further
  select q.venue_activation_id into v_prize_activation from prize_qualifications q where q.prize_qualification_id = p_prize_qualification_id;
  if not found
     or v_prize_activation is distinct from v_station.venue_activation_id
     or not exists (select 1 from venue_activations a where a.venue_activation_id = v_prize_activation and a.match_id = v_station.match_id) then
    raise exception 'REDEMPTION_STATION_SCOPE: that prize is not one of this station''s' using errcode = 'P0001';
  end if;

  select q.redeemed_at, q.superseded_at, q.held_at, q.released_at, q.fulfilled_by_prize_qualification_id, q.prize_tier_id
    into v_redeemed_at, v_superseded_at, v_held_at, v_released_at, v_fulfilled_by, v_prize_tier_id
    from prize_qualifications q
   where q.prize_qualification_id = p_prize_qualification_id
     for update;

  -- A score-only raffle entry does not authorize delivery by this station.
  if exists (
    select 1 from prize_qualifications q join evaluations e using (evaluation_id)
    where q.prize_qualification_id = p_prize_qualification_id
      and e.prediction_contract = 'SCORE_SCORER_MINUTE_V1' and e.ladder_level = 1
  ) then
    raise exception 'RAFFLE_ENTRY_NOT_REDEEMABLE: this qualification is a raffle entry, not a directly redeemable prize'
      using errcode = 'P0001';
  end if;

  -- every decision below is made against the row as locked above, in the order of the existing redemption
  if v_redeemed_at is not null then
    insert into redemption_station_events (event_id, station_id, session_id, prize_qualification_id, outcome)
    values (v_event_id, v_station.station_id, v_session.session_id, p_prize_qualification_id, 'ALREADY_REDEEMED');
    return query select 'ALREADY_REDEEMED'::text, v_redeemed_at, null::text, v_event_id;
    return;
  end if;

  v_refusal := case
    when v_superseded_at is not null then 'SUPERSEDED'
    when v_fulfilled_by is not null then 'FULFILLED'
    when v_held_at is not null and v_released_at is null then 'HELD'
    else null
  end;
  if v_refusal is not null then
    insert into redemption_station_events (event_id, station_id, session_id, prize_qualification_id, outcome, detail)
    values (v_event_id, v_station.station_id, v_session.session_id, p_prize_qualification_id, 'REFUSED', v_refusal);
    return query select 'REFUSED'::text, null::timestamptz, v_refusal, v_event_id;
    return;
  end if;

  select t.prize_label into v_prize_label from prize_tiers t where t.prize_tier_id = v_prize_tier_id;
  v_now := now();

  update prize_qualifications q
     set redeemed_at = v_now,
         redeemed_by_gaming_member_id = v_station.actor_gaming_member_id,
         redeemed_prize_label = v_prize_label,
         redeemed_prize_label_basis = 'SNAPSHOT_AT_REDEMPTION'
   where q.prize_qualification_id = p_prize_qualification_id;

  insert into redemption_station_events (event_id, station_id, session_id, prize_qualification_id, outcome, declared_operator)
  values (v_event_id, v_station.station_id, v_session.session_id, p_prize_qualification_id, 'REDEEMED', v_operator);

  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used,
    target_type, target_id, resulting_reference, outcome, reason
  )
  values (
    'CONFIRM_PRIZE_REDEMPTION', 'GAMING_MEMBER', v_station.actor_gaming_member_id, null,
    'prize_qualifications', p_prize_qualification_id,
    jsonb_build_object('table', 'prize_qualifications', 'id', p_prize_qualification_id),
    'SUCCESS',
    'Canje en la estación «' || v_station.label || '» con PIN compartido (no acredita individualmente quién operó); el encargado declarado consta en el registro de la estación, evento ' || v_event_id::text || '.'
  );

  return query select 'REDEEMED'::text, v_now, null::text, v_event_id;
end;
$$;
revoke execute on function redemption_station_redeem(text,uuid,text) from public, anon, authenticated;
grant execute on function redemption_station_redeem(text,uuid,text) to service_role;
commit;
