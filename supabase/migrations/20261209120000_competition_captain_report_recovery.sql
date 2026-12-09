-- An active sub-captain can report on behalf of the same team. The report
-- ledger remains unique per fixture/team, irrespective of who submitted.
create function competition_captain_reporting_side(f competition_fixtures, actor uuid)
returns uuid language sql stable set search_path = public, pg_temp as $$
  select case when count(*) = 1 then (array_agg(e.competition_team_id))[1] end
  from competition_teams e
  join lifetime_team_leaderships l on l.lifetime_team_id = e.lifetime_team_id
  where e.competition_id = f.competition_id
    and e.competition_team_id in (f.team_a_competition_team_id, f.team_b_competition_team_id)
    and l.gaming_member_id = actor and l.status = 'ACTIVE' and l.role in ('CAPTAIN', 'SUB_CAPTAIN')
    and not exists (select 1 from competitions c where c.competition_id = f.competition_id and c.organizer_gaming_member_id = actor);
$$;
revoke all on function competition_captain_reporting_side(competition_fixtures, uuid) from public, anon, authenticated, service_role;

create or replace function read_competition_captain_match(p_fixture uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f competition_fixtures%rowtype;
  side uuid;
  may_resolve boolean;
  host boolean;
  zone text;
  reporting_side uuid;
  assigned date;
  latest competition_captain_match_date_events%rowtype;
  venue text;
  a competition_captain_match_reports%rowtype;
  b competition_captain_match_reports%rowtype;
begin
  select * into f from competition_fixtures where competition_fixture_id = p_fixture;
  if f.lifetime_competition_draw_id is null or f.team_a_competition_team_id is null or f.team_b_competition_team_id is null then return null; end if;
  side := competition_captain_match_side(f, p_actor);
  reporting_side := competition_captain_reporting_side(f, p_actor);
  may_resolve := competition_captain_match_can_resolve(f, p_actor);
  host := competition_captain_match_host(f, p_actor);
  if reporting_side is null and not may_resolve and not host then return null; end if;
  select match_date into assigned from competition_captain_match_date_events where competition_fixture_id = p_fixture
    and action in ('ASSIGN', 'APPROVE') order by event_id desc limit 1;
  select * into latest from competition_captain_match_date_events where competition_fixture_id = p_fixture order by event_id desc limit 1;
  select r.venue_name, r.venue_time_zone into venue, zone from competition_lifetime_freezes z join competition_planning_revisions r
    on r.competition_id = z.competition_id and r.planning_revision_id = z.planning_revision_id where z.competition_id = f.competition_id;
  select * into a from competition_captain_match_reports where competition_fixture_id = p_fixture and competition_team_id = f.team_a_competition_team_id;
  select * into b from competition_captain_match_reports where competition_fixture_id = p_fixture and competition_team_id = f.team_b_competition_team_id;
  return jsonb_build_object(
    'status', case when f.state in ('FINALIZED', 'CORRECTED_AND_FINALIZED', 'FORFEIT_FINALIZED') then 'CLOSED'
      when a.captain_id is not null and b.captain_id is not null then 'DISPUTED'
      when a.captain_id is not null or b.captain_id is not null then 'WAITING' else 'OPEN' end,
    'matchDate', assigned, 'venue', venue,
    'dateStatus', latest.action,
    'requestId', case when latest.action = 'REQUEST' then latest.event_id::text end,
    'proposedDate', case when latest.action = 'REQUEST' then latest.match_date end,
    'dateReason', case when latest.action = 'REQUEST' then latest.reason end,
    'canAssignDate', host and f.state = 'ROSTER_DECLARED' and assigned is null,
    'canRequestDate', side is not null and f.state = 'ROSTER_DECLARED' and assigned is not null
      and latest.action <> 'REQUEST' and a.captain_id is null and b.captain_id is null,
    'canDecideDate', host and f.state = 'ROSTER_DECLARED' and latest.action = 'REQUEST',
    'canCorrect', host and may_resolve and f.state in ('FINALIZED', 'CORRECTED_AND_FINALIZED')
      and exists (select 1 from competitions c where c.competition_id = f.competition_id and c.state in ('TEAM_REGISTRATION_OPEN', 'COMPLETE')),
    'canRecover', host and may_resolve and f.state = 'ROSTER_DECLARED' and assigned < (now() at time zone zone)::date
      and latest.action <> 'REQUEST' and (a.captain_id is null or b.captain_id is null),
    'canReport', reporting_side is not null and f.state = 'ROSTER_DECLARED' and assigned is not null and latest.action <> 'REQUEST'
      and not exists (select 1 from competition_captain_match_reports where competition_fixture_id = p_fixture and competition_team_id = reporting_side),
    'canResolve', may_resolve and f.state = 'ROSTER_DECLARED' and a.captain_id is not null and b.captain_id is not null,
    'canAddGoal', side is not null and f.state in ('FINALIZED', 'CORRECTED_AND_FINALIZED')
      and (select count(*) from soccer_goal_events g where g.competition_fixture_id = p_fixture and g.competition_team_id = side and g.is_current)
        < (select case when side = f.team_a_competition_team_id then e.team_a_score else e.team_b_score end
          from competition_fixture_evidence e where e.competition_fixture_id = p_fixture and e.is_current),
    'scorers', coalesce((select jsonb_agg(jsonb_build_object('id', m.gaming_member_id, 'name', m.display_name) order by m.display_name, m.gaming_member_id)
      from gaming_members m where m.gaming_member_id = any(case when side = f.team_a_competition_team_id then a.participants
        when side = f.team_b_competition_team_id then b.participants end)), '[]'::jsonb),
    'roster', coalesce((select jsonb_agg(jsonb_build_object('id', m.gaming_member_id, 'name', m.display_name) order by m.display_name, m.gaming_member_id)
      from competition_roster_revisions r join competition_roster_revision_entries e using (competition_roster_revision_id)
      join gaming_members m using (gaming_member_id)
      where r.competition_fixture_id = p_fixture and r.competition_team_id = reporting_side and r.is_current), '[]'::jsonb),
    'scores', case when may_resolve and a.captain_id is not null and b.captain_id is not null then jsonb_build_array(
      jsonb_build_object('a', a.score_a, 'b', a.score_b, 'shootout', a.shootout_side),
      jsonb_build_object('a', b.score_a, 'b', b.score_b, 'shootout', b.shootout_side)) end
  );
end;
$$;
revoke all on function read_competition_captain_match(uuid, uuid) from public, anon, authenticated;
grant execute on function read_competition_captain_match(uuid, uuid) to service_role;

create or replace function write_competition_captain_match(
  p_fixture uuid, p_actor uuid, p_a integer, p_b integer, p_shootout text,
  p_participants uuid[], p_resolution text, p_reason text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f competition_fixtures%rowtype;
  a competition_captain_match_reports%rowtype;
  b competition_captain_match_reports%rowtype;
  official competition_captain_match_reports%rowtype;
  side uuid;
  zone text;
  assigned date;
  venue text;
  winner uuid;
  evidence_id uuid;
  final_id uuid;
  reason text;
begin
  select * into f from competition_fixtures where competition_fixture_id = p_fixture;
  if f.lifetime_competition_draw_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || f.competition_id::text));
  select * into f from competition_fixtures where competition_fixture_id = p_fixture for update;
  if p_resolution is null then
    side := competition_captain_reporting_side(f, p_actor);
    if side is null then return null; end if;
  elsif not competition_captain_match_can_resolve(f, p_actor) then return null;
  end if;
  if f.team_a_competition_team_id is null or f.team_b_competition_team_id is null or
    not exists (select 1 from competitions c where c.competition_id = f.competition_id and c.state = 'TEAM_REGISTRATION_OPEN' and c.activity_key = 'SOCCER_5V5') then
    raise exception 'CAPTAIN_MATCH_NOT_OPEN';
  end if;
  if f.state <> 'ROSTER_DECLARED' then raise exception 'CAPTAIN_MATCH_NOT_OPEN'; end if;
  if p_resolution is null then
    if exists (select 1 from competition_captain_match_reports where competition_fixture_id = p_fixture and competition_team_id = side) then
      raise exception 'CAPTAIN_REPORT_EXISTS';
    end if;
    if coalesce(cardinality(p_participants), 0) < 4 or
      (select count(distinct id) from unnest(p_participants) id) <> cardinality(p_participants) or exists (
        select 1 from unnest(p_participants) id where not exists (
          select 1 from competition_roster_revisions r join competition_roster_revision_entries e using (competition_roster_revision_id)
          where r.competition_fixture_id = p_fixture and r.competition_team_id = side and r.is_current and e.gaming_member_id = id
        )
      ) then raise exception 'CAPTAIN_REPORT_ROSTER_INVALID'; end if;
  elsif p_resolution not in ('A', 'B', 'OFFICIAL', 'FORFEIT_A', 'FORFEIT_B') or coalesce(char_length(btrim(p_reason)), 0) not between 1 and 280 then
    raise exception 'CAPTAIN_RESOLUTION_INVALID';
  end if;
  select match_date into assigned from competition_captain_match_date_events where competition_fixture_id = p_fixture
    and action in ('ASSIGN', 'APPROVE') order by event_id desc limit 1;
  if assigned is null or (select action = 'REQUEST' from competition_captain_match_date_events
    where competition_fixture_id = p_fixture order by event_id desc limit 1) then raise exception 'CAPTAIN_DATE_REQUIRED'; end if;
  select r.venue_time_zone, r.venue_name into zone, venue from competition_lifetime_freezes z join competition_planning_revisions r
    on r.competition_id = z.competition_id and r.planning_revision_id = z.planning_revision_id where z.competition_id = f.competition_id;
  if p_resolution is null then
    if zone is null or venue is null or assigned > (now() at time zone zone)::date then raise exception 'CAPTAIN_DATE_REQUIRED'; end if;
    insert into competition_captain_match_reports
      (competition_fixture_id, competition_team_id, captain_id, score_a, score_b, shootout_side, participants, assigned_date)
      values (p_fixture, side, p_actor, p_a, p_b, p_shootout, p_participants, assigned);
  end if;
  select * into a from competition_captain_match_reports where competition_fixture_id = p_fixture and competition_team_id = f.team_a_competition_team_id;
  select * into b from competition_captain_match_reports where competition_fixture_id = p_fixture and competition_team_id = f.team_b_competition_team_id;
  if a.captain_id is null or b.captain_id is null then
    if p_resolution is null then return jsonb_build_object('status', 'WAITING'); end if;
    if p_resolution not in ('OFFICIAL', 'FORFEIT_A', 'FORFEIT_B')
      or not competition_captain_match_host(f, p_actor)
      or zone is null or assigned >= (now() at time zone zone)::date
    then raise exception 'CAPTAIN_RECOVERY_UNAVAILABLE'; end if;
    if p_resolution in ('FORFEIT_A', 'FORFEIT_B') then
      perform set_config('urbano.captain_result_close', 'on', true);
      select winning_competition_team_id into winner from forfeit_competition_fixture_atomically(
        p_fixture, p_actor, case when p_resolution = 'FORFEIT_A' then f.team_a_competition_team_id else f.team_b_competition_team_id end, btrim(p_reason));
      perform set_config('urbano.captain_result_close', 'off', true);
      return jsonb_build_object('status', 'CLOSED', 'winner', winner);
    end if;
  end if;
  if p_resolution in ('FORFEIT_A', 'FORFEIT_B') then raise exception 'CAPTAIN_RESOLUTION_INVALID'; end if;
  if a.captain_id = b.captain_id then raise exception 'CAPTAIN_REPORT_NOT_INDEPENDENT'; end if;
  if a.captain_id is null or b.captain_id is null or (a.score_a, a.score_b, a.shootout_side) is distinct from (b.score_a, b.score_b, b.shootout_side) then
    if p_resolution is null then return jsonb_build_object('status', 'DISPUTED'); end if;
    if p_resolution = 'OFFICIAL' then
      if p_a is null or p_b is null or p_a < 0 or p_b < 0
        or (p_shootout is not null and p_shootout not in ('A', 'B'))
        or ((p_a = p_b) <> (p_shootout is not null)) then
        raise exception 'CAPTAIN_RESOLUTION_INVALID';
      end if;
      official.score_a := p_a;
      official.score_b := p_b;
      official.shootout_side := p_shootout;
      reason := 'Official score: ' || btrim(p_reason);
    else
      official := case when p_resolution = 'A' then a else b end;
      reason := 'Captain report ' || p_resolution || ' selected: ' || btrim(p_reason);
    end if;
  elsif p_resolution is null then
    -- Both versions remain in the report ledger.
    official := a;
    reason := 'Agreement by both captains';
  else raise exception 'CAPTAIN_RESOLUTION_INVALID';
  end if;
  winner := case when official.score_a > official.score_b or official.shootout_side = 'A'
    then f.team_a_competition_team_id else f.team_b_competition_team_id end;
  perform set_config('urbano.captain_result_close', 'on', true);
  insert into competition_fixture_evidence (competition_fixture_id, team_a_score, team_b_score, entered_by_gaming_member_id)
    values (p_fixture, official.score_a, official.score_b, p_actor) returning competition_fixture_evidence_id into evidence_id;
  insert into competition_lifetime_match_records
    (competition_fixture_id, competition_id, competition_fixture_evidence_id, assigned_date, time_zone, venue, recorded_by_gaming_member_id, recorded_at)
    values (p_fixture, f.competition_id, evidence_id, assigned, zone, venue, p_actor, now());
  if official.shootout_side is not null then
    insert into soccer_penalty_shootouts (competition_fixture_id, winning_competition_team_id, entered_by_gaming_member_id)
      values (p_fixture, winner, p_actor);
  end if;
  insert into competition_participation_attestations (competition_fixture_id, gaming_member_id, actually_participated, attested_by_gaming_member_id)
    select p_fixture, id, true, a.captain_id from unnest(a.participants) id
    union all select p_fixture, id, true, b.captain_id from unnest(b.participants) id;
  insert into competition_fixture_finalizations (competition_fixture_id, finalized_by_gaming_member_id, outcome_type, winning_competition_team_id, reason)
    values (p_fixture, p_actor, 'NORMAL', winner, reason) returning competition_fixture_finalization_id into final_id;
  insert into competition_member_participation_records (competition_id, competition_fixture_id, gaming_member_id, derived_from_finalization_id)
    select f.competition_id, p_fixture, id, final_id from unnest(coalesce(a.participants, array[]::uuid[]) || coalesce(b.participants, array[]::uuid[])) id;
  update competition_fixtures set state = 'FINALIZED' where competition_fixture_id = p_fixture;
  if f.fixture_role = 'FINAL' then
    update competitions set state = 'COMPLETE' where competition_id = f.competition_id;
  else
    update competition_fixtures set
      team_a_competition_team_id = case when team_a_source_fixture_id = p_fixture then winner else team_a_competition_team_id end,
      team_b_competition_team_id = case when team_b_source_fixture_id = p_fixture then winner else team_b_competition_team_id end
      where competition_id = f.competition_id and fixture_role = 'FINAL'
        and p_fixture in (team_a_source_fixture_id, team_b_source_fixture_id);
  end if;
  perform set_config('urbano.captain_result_close', 'off', true);
  return jsonb_build_object('status', 'CLOSED', 'winner', winner);
end;
$$;
revoke all on function write_competition_captain_match(uuid, uuid, integer, integer, text, uuid[], text, text) from public, anon, authenticated;
grant execute on function write_competition_captain_match(uuid, uuid, integer, integer, text, uuid[], text, text) to service_role;


-- The pilot host cannot enter a team as a leader or take a roster place.
create function competition_lifetime_pilot_host_entry_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.lifetime_team_id is not null and new.status in ('PENDING_ORGANIZER_APPROVAL', 'ACCEPTED')
    and exists (
      select 1 from competitions c where c.competition_id = new.competition_id
        and c.activity_key = 'SOCCER_5V5'
        and (c.organizer_gaming_member_id in (new.captain_gaming_member_id, new.sub_captain_gaming_member_id)
          or exists (select 1 from lifetime_team_leaderships l
            where l.lifetime_team_id = new.lifetime_team_id and l.status = 'ACTIVE'
              and l.gaming_member_id = c.organizer_gaming_member_id))
    ) then
    raise exception 'LIFETIME_PILOT_HOST_PARTICIPATION: The host cannot play or lead a team in this pilot';
  end if;
  return new;
end;
$$;
revoke all on function competition_lifetime_pilot_host_entry_guard() from public, anon, authenticated, service_role;
create trigger competition_lifetime_pilot_host_entry_guard
  before insert or update of status on competition_teams
  for each row execute function competition_lifetime_pilot_host_entry_guard();

create function competition_lifetime_pilot_host_claim_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status in ('PROPOSED', 'ACCEPTED') and exists (
    select 1 from competitions c join competition_teams t using (competition_id)
    where t.competition_team_id = new.competition_team_id and c.activity_key = 'SOCCER_5V5'
      and c.organizer_gaming_member_id = new.gaming_member_id
  ) then
    raise exception 'LIFETIME_PILOT_HOST_PARTICIPATION: The host cannot play or lead a team in this pilot';
  end if;
  return new;
end;
$$;
revoke all on function competition_lifetime_pilot_host_claim_guard() from public, anon, authenticated, service_role;
create trigger competition_lifetime_pilot_host_claim_guard
  before insert or update of status on competition_lifetime_roster_claims
  for each row execute function competition_lifetime_pilot_host_claim_guard();

-- A correction changes the official record and preserves the reports and prior versions.
create function correct_competition_captain_match(
  p_fixture uuid, p_actor uuid, p_a integer, p_b integer, p_shootout text, p_reason text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f competition_fixtures%rowtype;
  former competition_fixture_finalizations%rowtype;
  old_score competition_fixture_evidence%rowtype;
  old_shootout uuid;
  winner uuid;
  evidence_id uuid;
  final_id uuid;
  invalid_stats uuid[];
begin
  select * into f from competition_fixtures where competition_fixture_id = p_fixture;
  if f.lifetime_competition_draw_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || f.competition_id::text));
  select * into f from competition_fixtures where competition_fixture_id = p_fixture for update;
  if not competition_captain_match_host(f, p_actor) or not competition_captain_match_can_resolve(f, p_actor) then return null; end if;
  if f.state not in ('FINALIZED', 'CORRECTED_AND_FINALIZED') or not exists (
    select 1 from competitions c where c.competition_id = f.competition_id and c.state in ('TEAM_REGISTRATION_OPEN', 'COMPLETE')
  ) then raise exception 'CAPTAIN_MATCH_NOT_OPEN'; end if;
  if p_a is null or p_b is null or p_a < 0 or p_b < 0
    or (p_shootout is not null and p_shootout not in ('A', 'B'))
    or ((p_a = p_b) <> (p_shootout is not null))
    or coalesce(char_length(btrim(p_reason)), 0) not between 1 and 280
  then raise exception 'CAPTAIN_RESOLUTION_INVALID'; end if;

  select * into former from competition_fixture_finalizations where competition_fixture_id = p_fixture and is_current;
  select * into old_score from competition_fixture_evidence where competition_fixture_id = p_fixture and is_current;
  if former.outcome_type is distinct from 'NORMAL' or old_score.competition_fixture_evidence_id is null
  then raise exception 'CAPTAIN_MATCH_NOT_OPEN'; end if;
  winner := case when p_a > p_b or p_shootout = 'A' then f.team_a_competition_team_id else f.team_b_competition_team_id end;
  if winner is distinct from former.winning_competition_team_id and exists (
    select 1 from competition_fixtures n where n.competition_id = f.competition_id
      and p_fixture in (n.team_a_source_fixture_id, n.team_b_source_fixture_id)
      and (n.state not in ('SCHEDULED', 'ROSTER_DECLARED')
        or exists (select 1 from competition_captain_match_reports r where r.competition_fixture_id = n.competition_fixture_id))
  ) then raise exception 'CAPTAIN_CORRECTION_NEEDS_REVIEW'; end if;

  -- Scorers are optional. If a team's recorded events exceed the corrected
  -- score, supersede that team's attributions without guessing which goals to keep.
  select array_agg(t.team_id) into invalid_stats
  from (values (f.team_a_competition_team_id, p_a), (f.team_b_competition_team_id, p_b)) t(team_id, score)
  where t.score < (select count(*) from soccer_goal_events g where g.competition_fixture_id = p_fixture
    and g.competition_team_id = t.team_id and g.is_current);
  update soccer_assist_events set is_current = false, corrected_at = now(), corrected_by_gaming_member_id = p_actor
    where competition_fixture_id = p_fixture and is_current and assisted_goal_event_id in (
      select g.soccer_goal_event_id from soccer_goal_events g where g.competition_fixture_id = p_fixture
        and g.competition_team_id = any(invalid_stats) and g.is_current);
  update soccer_goal_events set is_current = false, corrected_at = now(), corrected_by_gaming_member_id = p_actor
    where competition_fixture_id = p_fixture and is_current and competition_team_id = any(invalid_stats);

  perform set_config('urbano.captain_result_close', 'on', true);
  update competition_fixture_evidence set is_current = false where competition_fixture_evidence_id = old_score.competition_fixture_evidence_id;
  insert into competition_fixture_evidence (competition_fixture_id, team_a_score, team_b_score, entered_by_gaming_member_id, supersedes_evidence_id)
    values (p_fixture, p_a, p_b, p_actor, old_score.competition_fixture_evidence_id)
    returning competition_fixture_evidence_id into evidence_id;
  update soccer_penalty_shootouts set is_current = false where competition_fixture_id = p_fixture and is_current
    returning soccer_penalty_shootout_id into old_shootout;
  if p_shootout is not null then
    insert into soccer_penalty_shootouts (competition_fixture_id, winning_competition_team_id, entered_by_gaming_member_id, supersedes_shootout_id)
      values (p_fixture, winner, p_actor, old_shootout);
  end if;
  update competition_fixture_finalizations set is_current = false
    where competition_fixture_finalization_id = former.competition_fixture_finalization_id;
  insert into competition_fixture_finalizations (competition_fixture_id, finalized_by_gaming_member_id, outcome_type, winning_competition_team_id, reason, supersedes_finalization_id)
    values (p_fixture, p_actor, 'NORMAL', winner, btrim(p_reason), former.competition_fixture_finalization_id)
    returning competition_fixture_finalization_id into final_id;
  insert into competition_fixture_corrections (competition_fixture_id, corrected_by_gaming_member_id, reason, target_fact_type, previous_value_snapshot, new_value_snapshot, corrected_at)
    values (p_fixture, p_actor, btrim(p_reason), 'EVIDENCE_BUNDLE',
      jsonb_build_object('evidenceId', old_score.competition_fixture_evidence_id), jsonb_build_object('evidenceId', evidence_id), now());
  with previous as (
    update competition_member_participation_records set is_current = false
      where competition_fixture_id = p_fixture and is_current returning *
  )
  insert into competition_member_participation_records
    (competition_id, competition_fixture_id, gaming_member_id, appeared, goals, assists, derived_from_finalization_id, supersedes_record_id)
  select f.competition_id, p_fixture, p.gaming_member_id, p.appeared,
    (select count(*) from soccer_goal_events g where g.competition_fixture_id = p_fixture and g.is_current and g.scorer_gaming_member_id = p.gaming_member_id),
    (select count(*) from soccer_assist_events a where a.competition_fixture_id = p_fixture and a.is_current and a.assisting_gaming_member_id = p.gaming_member_id),
    final_id, p.competition_member_participation_record_id from previous p;

  update competition_fixtures set state = 'CORRECTED_AND_FINALIZED' where competition_fixture_id = p_fixture;
  if winner is distinct from former.winning_competition_team_id then
    update competition_fixtures set
      team_a_competition_team_id = case when team_a_source_fixture_id = p_fixture then winner else team_a_competition_team_id end,
      team_b_competition_team_id = case when team_b_source_fixture_id = p_fixture then winner else team_b_competition_team_id end
    where competition_id = f.competition_id and p_fixture in (team_a_source_fixture_id, team_b_source_fixture_id);
  end if;
  perform set_config('urbano.captain_result_close', 'off', true);
  return jsonb_build_object('status', 'CLOSED', 'winner', winner);
end;
$$;
revoke all on function correct_competition_captain_match(uuid, uuid, integer, integer, text, text) from public, anon, authenticated;
grant execute on function correct_competition_captain_match(uuid, uuid, integer, integer, text, text) to service_role;

-- Optional scorer attribution can resume after a score correction.
create or replace function add_competition_captain_goal(p_fixture uuid, p_actor uuid, p_goal uuid, p_scorer uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f competition_fixtures%rowtype;
  side uuid;
  official_score integer;
  previous competition_member_participation_records%rowtype;
  existing soccer_goal_events%rowtype;
begin
  select * into f from competition_fixtures where competition_fixture_id = p_fixture;
  if f.lifetime_competition_draw_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || f.competition_id::text));
  select * into f from competition_fixtures where competition_fixture_id = p_fixture for update;
  side := competition_captain_match_side(f, p_actor);
  if side is null then return null; end if;
  if f.state not in ('FINALIZED', 'CORRECTED_AND_FINALIZED') or not exists (
    select 1 from competition_captain_match_reports r
    where r.competition_fixture_id = p_fixture and r.competition_team_id = side and p_scorer = any(r.participants)
  ) then raise exception 'CAPTAIN_GOAL_INVALID'; end if;
  select * into existing from soccer_goal_events where soccer_goal_event_id = p_goal;
  if found then
    if existing.competition_fixture_id = p_fixture and existing.competition_team_id = side
      and existing.scorer_gaming_member_id = p_scorer and existing.entered_by_gaming_member_id = p_actor
      then return jsonb_build_object('status', 'GOAL_RECORDED'); end if;
    raise exception 'CAPTAIN_GOAL_INVALID';
  end if;
  select case when side = f.team_a_competition_team_id then e.team_a_score else e.team_b_score end into official_score
    from competition_fixture_evidence e where e.competition_fixture_id = p_fixture and e.is_current;
  if official_score is null or official_score <= (select count(*) from soccer_goal_events g
    where g.competition_fixture_id = p_fixture and g.competition_team_id = side and g.is_current) then
    raise exception 'CAPTAIN_GOAL_LIMIT';
  end if;
  select * into previous from competition_member_participation_records p where p.competition_fixture_id = p_fixture
    and p.gaming_member_id = p_scorer and p.is_current for update;
  if previous.competition_member_participation_record_id is null then raise exception 'CAPTAIN_GOAL_INVALID'; end if;
  insert into soccer_goal_events
    (soccer_goal_event_id, competition_fixture_id, scorer_gaming_member_id, competition_team_id, entered_by_gaming_member_id)
    values (p_goal, p_fixture, p_scorer, side, p_actor);
  update competition_member_participation_records set is_current = false
    where competition_member_participation_record_id = previous.competition_member_participation_record_id;
  insert into competition_member_participation_records
    (competition_id, competition_fixture_id, gaming_member_id, appeared, goals, assists, derived_from_finalization_id, supersedes_record_id)
    values (f.competition_id, p_fixture, p_scorer, true, previous.goals + 1, previous.assists,
      previous.derived_from_finalization_id, previous.competition_member_participation_record_id);
  return jsonb_build_object('status', 'GOAL_RECORDED');
end;
$$;
revoke all on function add_competition_captain_goal(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function add_competition_captain_goal(uuid, uuid, uuid, uuid) to service_role;
