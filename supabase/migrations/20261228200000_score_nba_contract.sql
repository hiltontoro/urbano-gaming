-- URBANO Score: NBA (Founder decisions, 2026-12-27).
-- Contract SCORE_NBA_WINNER_MARGIN_TOTAL_V1: winner, winning-margin range, total-points range.
-- The final score counts, overtime included. Adds only: no data is changed, no match, prize or
-- participation is created. Football keeps its functions for saving and closing; the three shared
-- rules (offer size, entry guard, prize-tier guard, result check) are restated here knowing the new contract.
-- A finalized NBA result cannot be corrected yet.
begin;

alter table teams add column sport text not null default 'SOCCER';
alter table teams add constraint teams_sport_known check (sport in ('SOCCER', 'BASKETBALL'));

alter table matches drop constraint matches_prediction_contract_known;
alter table matches add constraint matches_prediction_contract_known check (prediction_contract in ('COMPLETE_COUNT_V1', 'PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1'));
alter table predictions drop constraint predictions_contract_known;
alter table predictions add constraint predictions_contract_known check (prediction_contract in ('COMPLETE_COUNT_V1', 'PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1'));
alter table evaluations drop constraint evaluations_contract_known;
alter table evaluations add constraint evaluations_contract_known check (prediction_contract in ('COMPLETE_COUNT_V1', 'PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1'));

alter table predictions
  add column nba_winner text,
  add column nba_margin_band text,
  add column nba_total_band text;
alter table predictions alter column predicted_home_score drop not null;
alter table predictions alter column predicted_away_score drop not null;
alter table predictions add constraint predictions_nba_shape check (
  case when prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1' then
    nba_winner is not null and nba_winner in ('HOME', 'AWAY')
    and (nba_margin_band is null or nba_margin_band in ('M1_3', 'M4_6', 'M7_9', 'M10_12', 'M13_15', 'M16_UP'))
    and (nba_total_band is null or nba_total_band in ('T_UP_TO_209', 'T210_219', 'T220_229', 'T230_239', 'T240_UP'))
    and (nba_total_band is null or nba_margin_band is not null)
    and predicted_home_score is null and predicted_away_score is null
    and predicted_goalscorer_player_id is null and predicted_goal_minute_regulation is null
    and predicted_goal_minute_stoppage is null and predicted_first_team_to_score is null
  else
    nba_winner is null and nba_margin_band is null and nba_total_band is null
    and predicted_home_score is not null and predicted_away_score is not null
  end
);

alter table predictions alter column attempted_level set expression as (
  case
    when prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1') then (
      1 + (first_team_state <> 'NOT_ATTEMPTED')::int
        + (goalscorer_state <> 'NOT_ATTEMPTED')::int
        + (goal_minute_state <> 'NOT_ATTEMPTED')::int
    )::smallint
    when prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1' then
      (1 + (nba_margin_band is not null)::int + (nba_total_band is not null)::int)::smallint
  end
);

alter table evaluations
  add column nba_winner_correct boolean,
  add column nba_margin_correct boolean,
  add column nba_total_correct boolean;
alter table evaluations alter column scoreline_correct drop not null;
alter table evaluations add constraint evaluations_nba_columns check (
  case when prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1' then true
  else scoreline_correct is not null and nba_winner_correct is null
       and nba_margin_correct is null and nba_total_correct is null end
);

create function nba_ladder_level(p_winner boolean, p_margin boolean, p_total boolean)
returns smallint language sql immutable security invoker set search_path = public as $$
  select (case when p_winner is not true then 0
               when p_margin is not true then 1
               when p_total is not true then 2 else 3 end)::smallint;
$$;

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
    or
    (
      prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1'
      and first_team_state is null and goalscorer_state is null and goal_minute_state is null
      and accepted_offer_digest is not null
      and accepted_offer_max_level is not null and accepted_offer_max_level between 1 and 3
    )
  );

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
    or (
      prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1'
      and scoreline_correct is null and first_team_to_score_correct is null
      and goalscorer_correct is null and goal_minute_correct is null
      and nba_winner_correct is not null
      and attempted_level is not null and attempted_level between 1 and 3
      and ((nba_margin_correct is null) = (attempted_level < 2))
      and ((nba_total_correct is null) = (attempted_level < 3))
      and ladder_level is not null
      and ladder_level = nba_ladder_level(nba_winner_correct, nba_margin_correct, nba_total_correct)
      and correct_dimension_count = nba_winner_correct::int + coalesce(nba_margin_correct::int,0) + coalesce(nba_total_correct::int,0)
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
                 ) in ('SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1') then 3 else 4 end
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

  if new.prediction_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1') then
    perform 1 from venue_activations
    where venue_activations.venue_activation_id = new.venue_activation_id
    for share;

    v_max_level := progressive_offer_max_level(new.venue_activation_id);
    if v_max_level = 0 then
      raise exception 'OFFER_NOT_AVAILABLE: this venue has no valid prize offer for this match, so it cannot take new predictions'
        using errcode = 'P0001';
    end if;

    v_attempted := case when new.prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1'
      then 1 + (new.nba_margin_band is not null)::int + (new.nba_total_band is not null)::int
      else 1
        + (new.first_team_state <> 'NOT_ATTEMPTED')::int
        + (new.goalscorer_state <> 'NOT_ATTEMPTED')::int
        + (new.goal_minute_state <> 'NOT_ATTEMPTED')::int
      end;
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

    if v_contract in ('PROGRESSIVE_LADDER_V1', 'SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1') then
      perform 1 from venue_activations
      where venue_activations.venue_activation_id = v_activation
      for no key update;

      if tg_op <> 'DELETE' and v_contract in ('SCORE_SCORER_MINUTE_V1', 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1') and new.ladder_level > 3 then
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

create or replace function assert_match_result_integrity(p_match_result_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_home_team_id uuid;
  v_away_team_id uuid;
  v_home_score integer;
  v_away_score integer;
  v_invalid_scorers integer;
  v_credited_home integer;
  v_credited_away integer;
begin
  select matches.home_team_id, matches.away_team_id, match_results.home_score, match_results.away_score
    into v_home_team_id, v_away_team_id, v_home_score, v_away_score
  from match_results
  join matches on matches.match_id = match_results.match_id
  where match_results.match_result_id = p_match_result_id;

  if not found then
    raise exception 'MATCH_RESULT_NOT_FOUND: no result exists for this id'
      using errcode = 'P0001';
  end if;

  -- NBA: the score is points, there are no goal events to add up.
  if exists (select 1 from match_results join matches on matches.match_id = match_results.match_id
             where match_results.match_result_id = p_match_result_id
               and matches.prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1') then
    if exists (select 1 from official_goal_events where official_goal_events.match_result_id = p_match_result_id) then
      raise exception 'MATCH_RESULT_EVENTS_INVALID: an NBA result has no goal events' using errcode = 'P0001';
    end if;
    return;
  end if;

  select count(*) into v_invalid_scorers
  from official_goal_events
  left join players on players.player_id = official_goal_events.scorer_player_id
  where official_goal_events.match_result_id = p_match_result_id
    and (players.team_id is null or players.team_id not in (v_home_team_id, v_away_team_id));

  if v_invalid_scorers > 0 then
    raise exception 'MATCH_RESULT_SCORER_NOT_IN_MATCH: every goal scorer must be a player on one of this match''s two teams'
      using errcode = 'P0001';
  end if;

  -- Regulation time only (minute 1-90, which includes first- and
  -- second-half stoppage at 45 and 90). An own goal credits the
  -- opponent of the scorer's team. Extra-time events (91-120) are
  -- evidence only and never part of this check.
  select count(*) filter (where (players.team_id = v_home_team_id) <> official_goal_events.is_own_goal),
         count(*) filter (where (players.team_id = v_home_team_id) = official_goal_events.is_own_goal)
    into v_credited_home, v_credited_away
  from official_goal_events
  join players on players.player_id = official_goal_events.scorer_player_id
  where official_goal_events.match_result_id = p_match_result_id
    and official_goal_events.minute_regulation <= 90;

  if v_credited_home <> v_home_score or v_credited_away <> v_away_score then
    raise exception 'MATCH_RESULT_EVENTS_CONTRADICT_SCORE: regulation-time goal events credit % home and % away, but the score is %-%',
      v_credited_home, v_credited_away, v_home_score, v_away_score
      using errcode = 'P0001';
  end if;
end;
$$;

-- Both teams of a match belong to the sport of its contract.
create function matches_team_sport_guard()
returns trigger language plpgsql security invoker set search_path = public as $$
declare
  v_sport text := case when new.prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1' then 'BASKETBALL' else 'SOCCER' end;
begin
  if exists (select 1 from teams where teams.team_id in (new.home_team_id, new.away_team_id) and teams.sport <> v_sport) then
    raise exception 'TEAM_SPORT_MISMATCH: both teams must play the sport of this match' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger matches_team_sport_guard
  before insert or update of home_team_id, away_team_id, prediction_contract on matches
  for each row execute function matches_team_sport_guard();

-- Correcting a finalized NBA result is not built: refuse the draft that would start one.
create function nba_result_correction_guard()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if new.supersedes_match_result_id is not null and exists (
    select 1 from matches where matches.match_id = new.match_id
      and matches.prediction_contract = 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1') then
    raise exception 'NBA_CORRECTION_NOT_AVAILABLE: a finalized NBA result cannot be corrected yet' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger nba_result_correction_guard
  before insert on match_results
  for each row execute function nba_result_correction_guard();

create function upsert_nba_prediction_atomically(
  p_match_id uuid,
  p_gaming_member_id uuid,
  p_venue_activation_id uuid,
  p_attempted_level integer,
  p_winner text,
  p_margin_band text,
  p_total_band text,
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
  v_match record;
  v_activation record;
  v_max_level smallint;
  v_digest text;
  v_existing_id uuid;
  v_existing_venue_activation_id uuid;
begin
  select matches.kickoff_at, matches.cancelled_at, matches.activity_classification, matches.prediction_contract
    into v_match
  from matches where matches.match_id = p_match_id
  for update;

  if not found then
    raise exception 'MATCH_NOT_FOUND: no match exists for this match_id' using errcode = 'P0001';
  end if;
  if v_match.prediction_contract <> 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1' then
    raise exception 'CONTRACT_MISMATCH: this match is not an NBA match' using errcode = 'P0001';
  end if;

  -- An exact replay returns what is stored and writes nothing.
  select predictions.prediction_id into v_existing_id
  from predictions
  where predictions.match_id = p_match_id
    and predictions.gaming_member_id = p_gaming_member_id
    and predictions.venue_activation_id = p_venue_activation_id
    and predictions.attempted_level is not distinct from p_attempted_level
    and predictions.nba_winner is not distinct from p_winner
    and predictions.nba_margin_band is not distinct from p_margin_band
    and predictions.nba_total_band is not distinct from p_total_band
    and p_offer_digest is not null
    and predictions.accepted_offer_digest = p_offer_digest
  for update;
  if v_existing_id is not null then
    return query select * from predictions where predictions.prediction_id = v_existing_id;
    return;
  end if;

  if v_match.cancelled_at is not null then
    raise exception 'MATCH_CANCELLED: this match has been cancelled' using errcode = 'P0001';
  end if;
  if v_match.activity_classification is null then
    raise exception 'MATCH_NOT_CLASSIFIED: this match has no declared Activity Classification and cannot accept predictions yet' using errcode = 'P0001';
  end if;
  if now() >= v_match.kickoff_at then
    raise exception 'KICKOFF_PASSED: predictions are locked for this match' using errcode = 'P0001';
  end if;
  if exists (select 1 from match_results where match_results.match_id = p_match_id and match_results.finalized_at is not null) then
    raise exception 'RESULT_ALREADY_FINALIZED: this match already has a finalized result, so predictions can no longer be created or edited' using errcode = 'P0001';
  end if;

  select venue_activations.match_id, venue_activations.enabled into v_activation
  from venue_activations where venue_activations.venue_activation_id = p_venue_activation_id
  for share;
  if not found then
    raise exception 'VENUE_ACTIVATION_NOT_FOUND: no venue activation exists for this id' using errcode = 'P0001';
  end if;
  if v_activation.match_id <> p_match_id then
    raise exception 'VENUE_ACTIVATION_MATCH_MISMATCH: this venue activation is not for the supplied match' using errcode = 'P0001';
  end if;
  if not v_activation.enabled then
    raise exception 'VENUE_ACTIVATION_DISABLED: this venue activation is not currently enabled' using errcode = 'P0001';
  end if;
  if p_geo_eligible is not true then
    raise exception 'GEO_NOT_ELIGIBLE: submission failed geolocation eligibility' using errcode = 'P0001';
  end if;

  if p_attempted_level is null or p_attempted_level not between 1 and 3
     or p_winner is null or p_winner not in ('HOME', 'AWAY')
     or ((p_attempted_level >= 2) <> (p_margin_band is not null))
     or ((p_attempted_level >= 3) <> (p_total_band is not null)) then
    raise exception 'INVALID_ATTEMPT_SHAPE: the answers contradict the attempted level' using errcode = 'P0001';
  end if;

  v_max_level := progressive_offer_max_level(p_venue_activation_id);
  if v_max_level = 0 then
    raise exception 'OFFER_NOT_AVAILABLE: this venue has no valid prize offer for this match, so it cannot take new predictions' using errcode = 'P0001';
  end if;
  if p_attempted_level > v_max_level then
    raise exception 'LEVEL_NOT_OFFERED: that level is not offered at this venue' using errcode = 'P0001';
  end if;
  if p_offer_digest is null or length(p_offer_digest) = 0 then
    raise exception 'OFFER_DIGEST_REQUIRED: the fingerprint of the prize offer you saw is required to send a prediction' using errcode = 'P0001';
  end if;
  v_digest := progressive_offer_digest(p_venue_activation_id);
  if p_offer_digest <> v_digest then
    raise exception 'OFFER_CHANGED: the prizes offered at this venue changed since you loaded the page' using errcode = 'P0001';
  end if;

  select predictions.prediction_id, predictions.venue_activation_id
    into v_existing_id, v_existing_venue_activation_id
  from predictions
  where predictions.match_id = p_match_id and predictions.gaming_member_id = p_gaming_member_id
  for update;

  if v_existing_id is not null and v_existing_venue_activation_id <> p_venue_activation_id then
    raise exception 'VENUE_ACTIVATION_IMMUTABLE: this prediction was first submitted through a different venue activation' using errcode = 'P0001';
  end if;

  if v_existing_id is null then
    insert into predictions (
      match_id, gaming_member_id, venue_activation_id, prediction_contract,
      nba_winner, nba_margin_band, nba_total_band,
      accepted_offer_digest, accepted_offer_max_level,
      geo_verified_at, measured_distance_meters, reported_accuracy_meters, geo_eligible
    ) values (
      p_match_id, p_gaming_member_id, p_venue_activation_id, 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1',
      p_winner, p_margin_band, p_total_band,
      v_digest, v_max_level,
      p_geo_verified_at, p_measured_distance_meters, p_reported_accuracy_meters, p_geo_eligible
    ) returning predictions.prediction_id into v_existing_id;
  else
    update predictions set
      nba_winner = p_winner,
      nba_margin_band = p_margin_band,
      nba_total_band = p_total_band,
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

-- Closes an NBA result and issues the prize of the level won. No XP or experience is granted yet.
create function finalize_nba_result_atomically(
  p_match_result_id uuid,
  p_finalized_by_gaming_member_id uuid,
  p_reason text default null,
  p_expected_digest text default null
)
returns table (match_result_id uuid, match_id uuid, finalized_at timestamptz, already_finalized boolean)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_match_id uuid;
  v_result record;
  v_match record;
  v_now timestamptz;
  r_prediction record;
  v_winner boolean;
  v_margin boolean;
  v_total boolean;
  v_margin_band text;
  v_total_band text;
  v_level smallint;
  v_evaluation_id uuid;
  v_tier_id uuid;
begin
  select match_results.match_id into v_match_id
  from match_results where match_results.match_result_id = p_match_result_id;
  if v_match_id is null then
    raise exception 'MATCH_RESULT_NOT_FOUND: no draft result exists for this id' using errcode = 'P0001';
  end if;

  select matches.prediction_contract, matches.cancelled_at into v_match
  from matches where matches.match_id = v_match_id for no key update;

  select match_results.home_score, match_results.away_score, match_results.finalized_at,
         match_results.supersedes_match_result_id
    into v_result
  from match_results where match_results.match_result_id = p_match_result_id for update;
  if not found then
    raise exception 'MATCH_RESULT_NOT_FOUND: no draft result exists for this id' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from authority_grants
    where authority_grants.gaming_member_id = p_finalized_by_gaming_member_id
      and authority_grants.authority_class = 'CONSEQUENTIAL_FINALIZER'
      and authority_grants.revoked_at is null
  ) then
    raise exception 'CONSEQUENTIAL_FINALIZER_AUTHORITY_REQUIRED: this action requires Consequential Finalizer authority' using errcode = 'P0001';
  end if;
  if p_expected_digest is null or length(btrim(p_expected_digest)) = 0 then
    raise exception 'MATCH_RESULT_DIGEST_REQUIRED: the digest of the reviewed result content is required' using errcode = 'P0001';
  end if;
  if v_match.prediction_contract <> 'SCORE_NBA_WINNER_MARGIN_TOTAL_V1' then
    raise exception 'CONTRACT_MISMATCH: this match is not an NBA match' using errcode = 'P0001';
  end if;

  if v_result.finalized_at is not null then
    if p_expected_digest <> match_result_content_digest(p_match_result_id) then
      raise exception 'MATCH_RESULT_DIGEST_MISMATCH: the reviewed content is not the content of this result' using errcode = 'P0001';
    end if;
    return query select p_match_result_id, v_match_id, v_result.finalized_at, true;
    return;
  end if;

  if v_match.cancelled_at is not null then
    raise exception 'MATCH_CANCELLED: this match has been cancelled' using errcode = 'P0001';
  end if;
  if p_expected_digest <> match_result_content_digest(p_match_result_id) then
    raise exception 'MATCH_RESULT_DIGEST_MISMATCH: the draft changed since it was reviewed; reload and review it again' using errcode = 'P0001';
  end if;
  if v_result.home_score = v_result.away_score then
    raise exception 'NBA_RESULT_TIED: an NBA game cannot end tied; enter the final score with overtime' using errcode = 'P0001';
  end if;
  if exists (select 1 from official_goal_events where official_goal_events.match_result_id = p_match_result_id) then
    raise exception 'MATCH_RESULT_EVENTS_INVALID: an NBA result has no goal events' using errcode = 'P0001';
  end if;

  v_now := now();
  update match_results
     set finalized_at = v_now, finalized_by_gaming_member_id = p_finalized_by_gaming_member_id
   where match_results.match_result_id = p_match_result_id;

  insert into admin_audit_events (
    action_type, actor_kind, actor_id, authority_class_used,
    target_type, target_id, occurred_at, resulting_reference, outcome, reason
  ) values (
    'FINALIZE_RESULT', 'GAMING_MEMBER', p_finalized_by_gaming_member_id, 'CONSEQUENTIAL_FINALIZER',
    'match_results', p_match_result_id, v_now,
    jsonb_build_object('table', 'match_results', 'id', p_match_result_id), 'SUCCESS', p_reason
  );

  -- The ranges are the ones of lib/gaming/predictions/nbaLadder.ts.
  v_margin_band := case
    when abs(v_result.home_score - v_result.away_score) <= 3 then 'M1_3'
    when abs(v_result.home_score - v_result.away_score) <= 6 then 'M4_6'
    when abs(v_result.home_score - v_result.away_score) <= 9 then 'M7_9'
    when abs(v_result.home_score - v_result.away_score) <= 12 then 'M10_12'
    when abs(v_result.home_score - v_result.away_score) <= 15 then 'M13_15'
    else 'M16_UP' end;
  v_total_band := case
    when v_result.home_score + v_result.away_score <= 209 then 'T_UP_TO_209'
    when v_result.home_score + v_result.away_score <= 219 then 'T210_219'
    when v_result.home_score + v_result.away_score <= 229 then 'T220_229'
    when v_result.home_score + v_result.away_score <= 239 then 'T230_239'
    else 'T240_UP' end;

  for r_prediction in
    select predictions.prediction_id, predictions.gaming_member_id, predictions.venue_activation_id,
           predictions.nba_winner, predictions.nba_margin_band, predictions.nba_total_band,
           predictions.attempted_level
    from predictions where predictions.match_id = v_match_id
  loop
    v_winner := r_prediction.nba_winner = case when v_result.home_score > v_result.away_score then 'HOME' else 'AWAY' end;
    v_margin := case when r_prediction.nba_margin_band is not null then r_prediction.nba_margin_band = v_margin_band end;
    v_total := case when r_prediction.nba_total_band is not null then r_prediction.nba_total_band = v_total_band end;
    v_level := nba_ladder_level(v_winner, v_margin, v_total);

    insert into evaluations (
      prediction_id, match_result_id, nba_winner_correct, nba_margin_correct, nba_total_correct,
      correct_dimension_count, prediction_contract, attempted_level, ladder_level
    ) values (
      r_prediction.prediction_id, p_match_result_id, v_winner, v_margin, v_total,
      v_winner::int + coalesce(v_margin::int, 0) + coalesce(v_total::int, 0),
      'SCORE_NBA_WINNER_MARGIN_TOTAL_V1', r_prediction.attempted_level, v_level
    ) returning evaluations.evaluation_id into v_evaluation_id;

    v_tier_id := null;
    if v_level >= 1 then
      select prize_tiers.prize_tier_id into v_tier_id
      from prize_tiers
      where prize_tiers.venue_activation_id = r_prediction.venue_activation_id and prize_tiers.ladder_level = v_level;
    end if;
    if v_tier_id is not null then
      insert into prize_qualifications (evaluation_id, gaming_member_id, venue_activation_id, prize_tier_id, lineage_ordinal)
      values (v_evaluation_id, r_prediction.gaming_member_id, r_prediction.venue_activation_id, v_tier_id,
              match_result_lineage_ordinal(p_match_result_id));
    end if;
  end loop;

  return query select p_match_result_id, v_match_id, v_now, false;
end;
$$;

revoke execute on function nba_ladder_level(boolean, boolean, boolean) from public, anon, authenticated;
revoke execute on function matches_team_sport_guard() from public, anon, authenticated;
revoke execute on function nba_result_correction_guard() from public, anon, authenticated;
revoke execute on function upsert_nba_prediction_atomically(uuid, uuid, uuid, integer, text, text, text, text, timestamptz, numeric, numeric, boolean) from public, anon, authenticated;
revoke execute on function finalize_nba_result_atomically(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function nba_ladder_level(boolean, boolean, boolean) to service_role;
grant execute on function upsert_nba_prediction_atomically(uuid, uuid, uuid, integer, text, text, text, text, timestamptz, numeric, numeric, boolean) to service_role;
grant execute on function finalize_nba_result_atomically(uuid, uuid, text, text) to service_role;

commit;
