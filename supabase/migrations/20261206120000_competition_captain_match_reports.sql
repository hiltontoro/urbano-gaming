-- Independent reports for arranged lifetime 5v5 fixtures. The official result is
-- derived under the same competition lock as fixture advancement.
create table competition_captain_match_reports (
  competition_fixture_id uuid not null references competition_fixtures,
  competition_team_id uuid not null references competition_teams,
  captain_id uuid not null references gaming_members,
  score_a integer not null check (score_a >= 0),
  score_b integer not null check (score_b >= 0),
  shootout_side text check (shootout_side in ('A', 'B')),
  participants uuid[] not null check (cardinality(participants) >= 4),
  assigned_date date not null,
  reported_at timestamptz not null default now(),
  primary key (competition_fixture_id, competition_team_id),
  check ((score_a = score_b) = (shootout_side is not null))
);
alter table competition_captain_match_reports enable row level security;
revoke all on competition_captain_match_reports from public, anon, authenticated, service_role;
create trigger competition_captain_match_reports_history before update or delete on competition_captain_match_reports
  for each row execute function lifetime_history_guard();
create trigger competition_captain_match_reports_truncate before truncate on competition_captain_match_reports
  for each statement execute function lifetime_history_guard();

alter table competition_lifetime_match_records
  alter column played_local drop not null,
  alter column played_at_utc drop not null,
  add column assigned_date date,
  add constraint competition_lifetime_record_date_shape check (
    (assigned_date is null and played_local is not null and played_at_utc is not null)
    or (assigned_date is not null and played_local is null and played_at_utc is null)
  );

create table competition_captain_match_date_events (
  event_id bigint generated always as identity primary key,
  competition_fixture_id uuid not null references competition_fixtures,
  actor_id uuid not null references gaming_members,
  action text not null check (action in ('ASSIGN', 'REQUEST', 'APPROVE', 'REJECT')),
  match_date date,
  reason text,
  occurred_at timestamptz not null default now()
);
alter table competition_captain_match_date_events enable row level security;
revoke all on competition_captain_match_date_events from public, anon, authenticated, service_role;
revoke all on sequence competition_captain_match_date_events_event_id_seq from public, anon, authenticated, service_role;
create index competition_captain_match_date_events_fixture_idx on competition_captain_match_date_events (competition_fixture_id, event_id desc);
create trigger competition_captain_match_date_events_history before update or delete on competition_captain_match_date_events
  for each row execute function lifetime_history_guard();
create trigger competition_captain_match_date_events_truncate before truncate on competition_captain_match_date_events
  for each statement execute function lifetime_history_guard();

create function competition_captain_match_side(f competition_fixtures, actor uuid)
returns uuid language sql stable set search_path = public, pg_temp as $$
  select case when count(*) = 1 then (array_agg(e.competition_team_id))[1] end
  from competition_teams e
  join lifetime_team_leaderships l on l.lifetime_team_id = e.lifetime_team_id
  where e.competition_id = f.competition_id
    and e.competition_team_id in (f.team_a_competition_team_id, f.team_b_competition_team_id)
    and l.gaming_member_id = actor and l.status = 'ACTIVE' and l.role = 'CAPTAIN';
$$;
revoke all on function competition_captain_match_side(competition_fixtures, uuid) from public, anon, authenticated, service_role;

create function competition_captain_match_host(f competition_fixtures, actor uuid)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from competitions c where c.competition_id = f.competition_id
    and c.organizer_gaming_member_id = actor and not exists (
      select 1 from competition_host_capabilities h where h.competition_id = c.competition_id and h.state = 'REVOKED'));
$$;
revoke all on function competition_captain_match_host(competition_fixtures, uuid) from public, anon, authenticated, service_role;

create function write_competition_captain_match_date(p_fixture uuid, p_actor uuid, p_action text, p_date date, p_reason text, p_request bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f competition_fixtures%rowtype;
  latest competition_captain_match_date_events%rowtype;
  current_date_assigned date;
  why text := nullif(btrim(p_reason), '');
begin
  select * into f from competition_fixtures where competition_fixture_id = p_fixture;
  if f.lifetime_competition_draw_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || f.competition_id::text));
  select * into f from competition_fixtures where competition_fixture_id = p_fixture for update;
  if p_action = 'REQUEST' then
    if competition_captain_match_side(f, p_actor) is null then return null; end if;
  elsif not competition_captain_match_host(f, p_actor) then return null;
  end if;
  if f.state <> 'ROSTER_DECLARED' or f.team_a_competition_team_id is null or f.team_b_competition_team_id is null
    or not exists (select 1 from competitions c where c.competition_id = f.competition_id and c.state = 'TEAM_REGISTRATION_OPEN')
    or exists (select 1 from competition_captain_match_reports where competition_fixture_id = p_fixture)
  then raise exception 'CAPTAIN_MATCH_NOT_OPEN'; end if;
  select * into latest from competition_captain_match_date_events where competition_fixture_id = p_fixture order by event_id desc limit 1;
  select match_date into current_date_assigned from competition_captain_match_date_events
    where competition_fixture_id = p_fixture and action in ('ASSIGN', 'APPROVE') order by event_id desc limit 1;
  if p_date is not null and p_date not between date '2000-01-01' and date '2100-12-31' then raise exception 'CAPTAIN_DATE_INVALID'; end if;
  if p_action = 'ASSIGN' then
    if current_date_assigned is not null or p_date is null or why is not null or p_request is not null then raise exception 'CAPTAIN_DATE_INVALID'; end if;
  elsif p_action = 'REQUEST' then
    if current_date_assigned is null or latest.action = 'REQUEST' or why is null or char_length(why) > 280
      or why ~ '[[:cntrl:]]' or p_date = current_date_assigned or p_request is not null then raise exception 'CAPTAIN_DATE_INVALID'; end if;
  elsif p_action in ('APPROVE', 'REJECT') then
    if latest.action is distinct from 'REQUEST' or latest.event_id is distinct from p_request or why is not null
      or (p_action = 'APPROVE' and (p_date is null or p_date = current_date_assigned))
      or (p_action = 'REJECT' and p_date is not null) then raise exception 'CAPTAIN_DATE_INVALID'; end if;
  else raise exception 'CAPTAIN_DATE_INVALID';
  end if;
  insert into competition_captain_match_date_events (competition_fixture_id, actor_id, action, match_date, reason)
    values (p_fixture, p_actor, p_action, p_date, why);
  return jsonb_build_object('status', 'DATE_SAVED');
end;
$$;
revoke all on function write_competition_captain_match_date(uuid, uuid, text, date, text, bigint) from public, anon, authenticated;
grant execute on function write_competition_captain_match_date(uuid, uuid, text, date, text, bigint) to service_role;

create function competition_captain_match_can_resolve(f competition_fixtures, actor uuid)
returns boolean language sql volatile set search_path = public, pg_temp as $$
  select exists (
    select 1 from competitions c where c.competition_id = f.competition_id
      and ((c.organizer_gaming_member_id = actor and not exists (
        select 1 from competition_host_capabilities h where h.competition_id = c.competition_id and h.state = 'REVOKED'
      )) or exists (
        select 1 from authority_grants g
        where g.gaming_member_id = actor and g.authority_class = 'OPERATIONAL' and g.revoked_at is null
      ))
  ) and not exists (
    select 1 from competition_teams e
    where e.competition_team_id in (f.team_a_competition_team_id, f.team_b_competition_team_id)
      and (e.captain_gaming_member_id = actor or e.sub_captain_gaming_member_id = actor
        or exists (select 1 from lifetime_team_leaderships l where l.lifetime_team_id = e.lifetime_team_id and l.gaming_member_id = actor and l.status = 'ACTIVE')
        or exists (select 1 from competition_lifetime_roster_claims r where r.competition_team_id = e.competition_team_id and r.gaming_member_id = actor and r.status = 'ACCEPTED'))
  ) and f.scorekeeper_gaming_member_id is distinct from actor;
$$;
revoke all on function competition_captain_match_can_resolve(competition_fixtures, uuid) from public, anon, authenticated, service_role;

create function read_competition_captain_match(p_fixture uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f competition_fixtures%rowtype;
  side uuid;
  may_resolve boolean;
  host boolean;
  assigned date;
  latest competition_captain_match_date_events%rowtype;
  venue text;
  a competition_captain_match_reports%rowtype;
  b competition_captain_match_reports%rowtype;
begin
  select * into f from competition_fixtures where competition_fixture_id = p_fixture;
  if f.lifetime_competition_draw_id is null or f.team_a_competition_team_id is null or f.team_b_competition_team_id is null then return null; end if;
  side := competition_captain_match_side(f, p_actor);
  may_resolve := competition_captain_match_can_resolve(f, p_actor);
  host := competition_captain_match_host(f, p_actor);
  if side is null and not may_resolve and not host then return null; end if;
  select match_date into assigned from competition_captain_match_date_events where competition_fixture_id = p_fixture
    and action in ('ASSIGN', 'APPROVE') order by event_id desc limit 1;
  select * into latest from competition_captain_match_date_events where competition_fixture_id = p_fixture order by event_id desc limit 1;
  select r.venue_name into venue from competition_lifetime_freezes z join competition_planning_revisions r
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
    'canReport', side is not null and f.state = 'ROSTER_DECLARED' and assigned is not null and latest.action <> 'REQUEST'
      and not exists (select 1 from competition_captain_match_reports where competition_fixture_id = p_fixture and competition_team_id = side),
    'canResolve', may_resolve and f.state = 'ROSTER_DECLARED' and a.captain_id is not null and b.captain_id is not null,
    'canAddGoal', side is not null and f.state = 'FINALIZED'
      and (select count(*) from soccer_goal_events g where g.competition_fixture_id = p_fixture and g.competition_team_id = side and g.is_current)
        < (select case when side = f.team_a_competition_team_id then e.team_a_score else e.team_b_score end
          from competition_fixture_evidence e where e.competition_fixture_id = p_fixture and e.is_current),
    'scorers', coalesce((select jsonb_agg(jsonb_build_object('id', m.gaming_member_id, 'name', m.display_name) order by m.display_name, m.gaming_member_id)
      from gaming_members m where m.gaming_member_id = any(case when side = f.team_a_competition_team_id then a.participants
        when side = f.team_b_competition_team_id then b.participants end)), '[]'::jsonb),
    'roster', coalesce((select jsonb_agg(jsonb_build_object('id', m.gaming_member_id, 'name', m.display_name) order by m.display_name, m.gaming_member_id)
      from competition_roster_revisions r join competition_roster_revision_entries e using (competition_roster_revision_id)
      join gaming_members m using (gaming_member_id)
      where r.competition_fixture_id = p_fixture and r.competition_team_id = side and r.is_current), '[]'::jsonb),
    'scores', case when may_resolve and a.captain_id is not null and b.captain_id is not null then jsonb_build_array(
      jsonb_build_object('a', a.score_a, 'b', a.score_b, 'shootout', a.shootout_side),
      jsonb_build_object('a', b.score_a, 'b', b.score_b, 'shootout', b.shootout_side)) end
  );
end;
$$;
revoke all on function read_competition_captain_match(uuid, uuid) from public, anon, authenticated;
grant execute on function read_competition_captain_match(uuid, uuid) to service_role;

create function write_competition_captain_match(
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
    side := competition_captain_match_side(f, p_actor);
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
  elsif p_resolution not in ('A', 'B', 'OFFICIAL') or coalesce(char_length(btrim(p_reason)), 0) not between 1 and 280 then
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
    if p_resolution is not null then raise exception 'CAPTAIN_RESOLUTION_INVALID'; end if;
    return jsonb_build_object('status', 'WAITING');
  end if;
  if a.captain_id = b.captain_id then raise exception 'CAPTAIN_REPORT_NOT_INDEPENDENT'; end if;
  if (a.score_a, a.score_b, a.shootout_side) is distinct from (b.score_a, b.score_b, b.shootout_side) then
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
    select f.competition_id, p_fixture, id, final_id from unnest(a.participants || b.participants) id;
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

-- Captain reports supply participation. A legacy check-in would move the
-- fixture to CHECKIN_OPEN and prevent either captain from reporting.
create function competition_captain_checkin_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (
    select 1 from competition_fixtures f
    where f.competition_fixture_id = new.competition_fixture_id
      and f.lifetime_competition_draw_id is not null
  ) then
    raise exception 'FIXTURE_NOT_READY_FOR_CHECKIN: captain-report matches do not use check-in';
  end if;
  return new;
end;
$$;
revoke all on function competition_captain_checkin_guard() from public, anon, authenticated, service_role;
create trigger competition_captain_checkin_guard before insert on competition_checkins
  for each row execute function competition_captain_checkin_guard();

-- The legacy appointment API must not assign a scorekeeper to a captain-report match.
create function competition_captain_scorekeeper_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception 'CAPTAIN_MATCH_REQUIRES_REPORTS';
end;
$$;
revoke all on function competition_captain_scorekeeper_guard() from public, anon, authenticated, service_role;
create trigger competition_captain_scorekeeper_guard before update of scorekeeper_gaming_member_id on competition_fixtures
  for each row when (new.lifetime_competition_draw_id is not null and new.scorekeeper_gaming_member_id is not null)
  execute function competition_captain_scorekeeper_guard();

-- An arranged result can never bypass captain agreement through the older fixture endpoints.
create function competition_captain_result_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('urbano.captain_result_close', true), '') <> 'on' and exists (
    select 1 from competition_fixtures f where f.competition_fixture_id = new.competition_fixture_id and f.lifetime_competition_draw_id is not null
  ) then raise exception 'CAPTAIN_MATCH_REQUIRES_REPORTS'; end if;
  return new;
end;
$$;
revoke all on function competition_captain_result_guard() from public, anon, authenticated, service_role;
create trigger competition_captain_evidence_guard before insert on competition_fixture_evidence
  for each row execute function competition_captain_result_guard();
create trigger competition_captain_finalization_guard before insert on competition_fixture_finalizations
  for each row execute function competition_captain_result_guard();

-- Goal attribution after closure is optional and only affects individual statistics.
create function add_competition_captain_goal(p_fixture uuid, p_actor uuid, p_goal uuid, p_scorer uuid)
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
  if f.state <> 'FINALIZED' or not exists (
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
