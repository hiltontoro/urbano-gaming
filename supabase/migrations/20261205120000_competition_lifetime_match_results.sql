-- UG-CR-GATE-CFM-027 — Lifetime pilot results.
--
-- WHAT THIS DOES. An invite-only (lifetime) four-team five-a-side competition whose draw was made from its lifetime freeze (CFM-025) can be played to a champion
-- through the SAME fixture, evidence, finalization, forfeit, void and correction operations V1 uses. Teams arrange their matches outside the application, so such a
-- match has no scheduled time: the date, time and venue it was actually played at are recorded with its result.
--
--   1. A fixture is either scheduled by a publication (V1: it has a time and names no draw) or arranged by the teams (it names its competition's lifetime draw and
--      has no time). Exactly one of the two, by constraint.
--   2. create_lifetime_matches_atomically makes the three matches from the draw: positions 1 and 2 play the first semifinal, 3 and 4 the second, and the final
--      takes the winner of each. The organizer chooses nothing.
--   3. A match's rosters are the frozen accepted players of its teams, written by the database; a finalist's roster is written when that team reaches the final.
--   4. submit_lifetime_match_result_atomically is the existing evidence submission (same authority, checks and refusals) plus the played date, time and venue,
--      recorded once in the same transaction. No result of an arranged match is stored without them.
--   5. The tables hold the rules whatever writes them: an arranged match is made only from its draw and never deleted; a final's place changes only to the current
--      winner of the semifinal that feeds it; goals, assists, rosters and the shootout winner stay within the match's own teams and their frozen players; and no
--      winner is recorded before both teams are known.
--
-- WHAT THIS DELIBERATELY DOES NOT DO. No scheduling, no new sporting rule, and no change to who may appoint, submit, finalize, forfeit, void, correct or dispute.
-- The competition state is unchanged until the final is finalized, which completes it as in V1. Every new rule applies to arranged matches only.
--
-- Append-only: no earlier migration is edited. The lifetime fixture guard of CFM-001 is replaced in place.

-- 1/8  Scheduled or arranged.
alter table competition_fixtures
  alter column scheduled_at drop not null,
  add column lifetime_competition_draw_id uuid,
  add constraint competition_fixtures_lifetime_draw_fkey foreign key (competition_id, lifetime_competition_draw_id)
    references competition_draws (competition_id, competition_draw_id),
  add constraint competition_fixtures_scheduled_or_arranged check ((scheduled_at is null) = (lifetime_competition_draw_id is not null));

-- 2/8  A lifetime competition's only fixtures are the three matches of its draw, made by the operation below, which marks its own transaction.
create or replace function competition_fixtures_lifetime_flow_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_position smallint;
  v_ok boolean;
begin
  if not exists (select 1 from competition_lifetime_flows f where f.competition_id = new.competition_id) then
    if new.lifetime_competition_draw_id is not null then
      raise exception 'LIFETIME_INVARIANT_VIOLATION: only a lifetime-flow competition has matches arranged by its teams' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if coalesce(current_setting('urbano.lifetime_match_transition', true), '') <> 'create' or new.lifetime_competition_draw_id is null then
    raise exception 'COMPETITION_NOT_READY_TO_PUBLISH: a lifetime-flow competition cannot publish fixtures yet' using errcode = 'P0001';
  end if;
  if new.fixture_role = 'FINAL' then
    v_ok := new.team_a_competition_team_id is null and new.team_b_competition_team_id is null
      and exists (select 1 from competition_fixtures s where s.competition_fixture_id = new.team_a_source_fixture_id and s.competition_id = new.competition_id
                     and s.fixture_role = 'SEMIFINAL_1' and s.lifetime_competition_draw_id = new.lifetime_competition_draw_id)
      and exists (select 1 from competition_fixtures s where s.competition_fixture_id = new.team_b_source_fixture_id and s.competition_id = new.competition_id
                     and s.fixture_role = 'SEMIFINAL_2' and s.lifetime_competition_draw_id = new.lifetime_competition_draw_id);
  else
    v_position := case new.fixture_role when 'SEMIFINAL_1' then 1 when 'SEMIFINAL_2' then 3 end;
    v_ok := v_position is not null and new.team_a_source_fixture_id is null and new.team_b_source_fixture_id is null
      and exists (select 1 from competition_draw_entries e where e.competition_draw_id = new.lifetime_competition_draw_id
                     and e.draw_position = v_position and e.competition_team_id = new.team_a_competition_team_id)
      and exists (select 1 from competition_draw_entries e where e.competition_draw_id = new.lifetime_competition_draw_id
                     and e.draw_position = v_position + 1 and e.competition_team_id = new.team_b_competition_team_id);
  end if;
  if v_ok is not true or new.state is distinct from 'SCHEDULED' or new.scorekeeper_gaming_member_id is not null then
    raise exception 'LIFETIME_INVARIANT_VIOLATION: an arranged match must be exactly the one its draw gives' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
revoke all on function competition_fixtures_lifetime_flow_guard() from public, anon, authenticated;
revoke all on function competition_fixtures_lifetime_flow_guard() from service_role;

-- 3/8  What an arranged match is never changes; a place in the final is filled only by the winner of the semifinal that feeds it.
create function competition_fixtures_lifetime_match_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
begin
  if tg_op = 'DELETE' then
    if old.lifetime_competition_draw_id is not null then
      raise exception 'LIFETIME_INVARIANT_VIOLATION: an arranged match is never deleted' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.lifetime_competition_draw_id is null and new.lifetime_competition_draw_id is null then
    return new;
  end if;
  if new.competition_fixture_id is distinct from old.competition_fixture_id or new.competition_id is distinct from old.competition_id
     or new.fixture_role is distinct from old.fixture_role or new.lifetime_competition_draw_id is distinct from old.lifetime_competition_draw_id
     or new.scheduled_at is distinct from old.scheduled_at or new.team_a_source_fixture_id is distinct from old.team_a_source_fixture_id
     or new.team_b_source_fixture_id is distinct from old.team_b_source_fixture_id then
    raise exception 'LIFETIME_INVARIANT_VIOLATION: what an arranged match is cannot be changed' using errcode = 'P0001';
  end if;
  -- A semifinal has no source, so its teams (the draw's) can never change.
  if (new.team_a_competition_team_id is distinct from old.team_a_competition_team_id
        and not exists (select 1 from competition_fixture_finalizations z where z.competition_fixture_id = old.team_a_source_fixture_id and z.is_current
                          and z.winning_competition_team_id = new.team_a_competition_team_id))
     or (new.team_b_competition_team_id is distinct from old.team_b_competition_team_id
        and not exists (select 1 from competition_fixture_finalizations z where z.competition_fixture_id = old.team_b_source_fixture_id and z.is_current
                          and z.winning_competition_team_id = new.team_b_competition_team_id)) then
    raise exception 'LIFETIME_INVARIANT_VIOLATION: a place in a match is filled only by the winner of the semifinal that feeds it' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
revoke all on function competition_fixtures_lifetime_match_guard() from public, anon, authenticated;
revoke all on function competition_fixtures_lifetime_match_guard() from service_role;
create trigger competition_fixtures_lifetime_match_guard before update or delete on competition_fixtures for each row execute function competition_fixtures_lifetime_match_guard();

-- 4/8  Rosters, goals, assists, shootouts and results of an arranged match stay within its own teams and their frozen players.
create function competition_roster_revision_entries_lifetime_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_team uuid;
begin
  if tg_op <> 'INSERT' then
    if exists (select 1 from competition_roster_revisions r join competition_fixtures f on f.competition_fixture_id = r.competition_fixture_id
                where r.competition_roster_revision_id = old.competition_roster_revision_id and f.lifetime_competition_draw_id is not null) then
      raise exception 'LIFETIME_INVARIANT_VIOLATION: the roster of an arranged match is never edited' using errcode = 'P0001';
    end if;
    if tg_op = 'DELETE' then
      return old;
    end if;
  end if;
  select r.competition_team_id into v_team
    from competition_roster_revisions r join competition_fixtures f on f.competition_fixture_id = r.competition_fixture_id
   where r.competition_roster_revision_id = new.competition_roster_revision_id and f.lifetime_competition_draw_id is not null;
  if v_team is not null and (tg_op <> 'INSERT' or not exists (select 1 from competition_lifetime_roster_claims c
       where c.competition_team_id = v_team and c.gaming_member_id = new.gaming_member_id and c.status = 'ACCEPTED')) then
    raise exception 'ROSTER_MEMBER_NOT_APPROVED: gaming member % is not on this team''s frozen roster', new.gaming_member_id using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
revoke all on function competition_roster_revision_entries_lifetime_guard() from public, anon, authenticated;
revoke all on function competition_roster_revision_entries_lifetime_guard() from service_role;
create trigger competition_roster_revision_entries_lifetime_guard before insert or update or delete on competition_roster_revision_entries
  for each row execute function competition_roster_revision_entries_lifetime_guard();

-- Own goals and unattributed goals are already excluded: a goal counts for the team of the player who scored it.
create function soccer_goal_events_lifetime_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_fixture competition_fixtures%rowtype;
begin
  select * into v_fixture from competition_fixtures f where f.competition_fixture_id = new.competition_fixture_id;
  if v_fixture.lifetime_competition_draw_id is null then
    return new;
  end if;
  if new.competition_team_id is distinct from v_fixture.team_a_competition_team_id and new.competition_team_id is distinct from v_fixture.team_b_competition_team_id then
    raise exception 'INVALID_GOAL_TEAM: a goal names one of the two teams of this match' using errcode = 'P0001';
  end if;
  if not exists (select 1 from competition_lifetime_roster_claims c
                  where c.competition_team_id = new.competition_team_id and c.gaming_member_id = new.scorer_gaming_member_id and c.status = 'ACCEPTED') then
    raise exception 'ROSTER_MEMBER_NOT_APPROVED: a goal is scored by a player on the frozen roster of the team it counts for' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
revoke all on function soccer_goal_events_lifetime_guard() from public, anon, authenticated;
revoke all on function soccer_goal_events_lifetime_guard() from service_role;
create trigger soccer_goal_events_lifetime_guard before insert or update of competition_fixture_id, scorer_gaming_member_id, competition_team_id on soccer_goal_events
  for each row execute function soccer_goal_events_lifetime_guard();

create function soccer_assist_events_lifetime_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_fixture competition_fixtures%rowtype;
begin
  select * into v_fixture from competition_fixtures f where f.competition_fixture_id = new.competition_fixture_id;
  if v_fixture.lifetime_competition_draw_id is not null and not exists (select 1 from competition_lifetime_roster_claims c
       where c.competition_team_id in (v_fixture.team_a_competition_team_id, v_fixture.team_b_competition_team_id)
         and c.gaming_member_id = new.assisting_gaming_member_id and c.status = 'ACCEPTED') then
    raise exception 'ROSTER_MEMBER_NOT_APPROVED: an assist is made by a player on a frozen roster of this match' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
revoke all on function soccer_assist_events_lifetime_guard() from public, anon, authenticated;
revoke all on function soccer_assist_events_lifetime_guard() from service_role;
create trigger soccer_assist_events_lifetime_guard before insert or update of competition_fixture_id, assisting_gaming_member_id on soccer_assist_events
  for each row execute function soccer_assist_events_lifetime_guard();

create function soccer_penalty_shootouts_lifetime_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_fixture competition_fixtures%rowtype;
begin
  select * into v_fixture from competition_fixtures f where f.competition_fixture_id = new.competition_fixture_id;
  if v_fixture.lifetime_competition_draw_id is not null
     and (v_fixture.team_a_competition_team_id is null or v_fixture.team_b_competition_team_id is null
          or (new.winning_competition_team_id is distinct from v_fixture.team_a_competition_team_id
              and new.winning_competition_team_id is distinct from v_fixture.team_b_competition_team_id)) then
    raise exception 'INVALID_SHOOTOUT_WINNER: the shootout winner must be one of the two competing teams' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
revoke all on function soccer_penalty_shootouts_lifetime_guard() from public, anon, authenticated;
revoke all on function soccer_penalty_shootouts_lifetime_guard() from service_role;
create trigger soccer_penalty_shootouts_lifetime_guard before insert or update of competition_fixture_id, winning_competition_team_id on soccer_penalty_shootouts
  for each row execute function soccer_penalty_shootouts_lifetime_guard();

create function competition_fixture_finalizations_lifetime_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_fixture competition_fixtures%rowtype;
begin
  select * into v_fixture from competition_fixtures f where f.competition_fixture_id = new.competition_fixture_id;
  if v_fixture.lifetime_competition_draw_id is null or new.outcome_type = 'VOID' then
    return new;
  end if;
  if v_fixture.team_a_competition_team_id is null or v_fixture.team_b_competition_team_id is null then
    raise exception 'MATCH_TEAMS_NOT_KNOWN: both teams of this match must be known before a winner is recorded' using errcode = 'P0001';
  end if;
  if new.winning_competition_team_id is null or (new.winning_competition_team_id is distinct from v_fixture.team_a_competition_team_id
       and new.winning_competition_team_id is distinct from v_fixture.team_b_competition_team_id) then
    raise exception 'LIFETIME_INVARIANT_VIOLATION: the winner of a match is one of its two teams' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
revoke all on function competition_fixture_finalizations_lifetime_guard() from public, anon, authenticated;
revoke all on function competition_fixture_finalizations_lifetime_guard() from service_role;
create trigger competition_fixture_finalizations_lifetime_guard before insert or update of competition_fixture_id, outcome_type, winning_competition_team_id on competition_fixture_finalizations
  for each row execute function competition_fixture_finalizations_lifetime_guard();

-- 5/8  When and where an arranged match was actually played: one record per match, made with its first result, never rewritten.
create table competition_lifetime_match_records (
  competition_fixture_id uuid primary key references competition_fixtures (competition_fixture_id),
  competition_id uuid not null references competitions (competition_id),
  competition_fixture_evidence_id uuid not null unique references competition_fixture_evidence (competition_fixture_evidence_id),
  played_local timestamp not null,
  time_zone text not null,
  played_at_utc timestamptz not null,
  venue text not null,
  recorded_by_gaming_member_id uuid not null references gaming_members (gaming_member_id),
  recorded_at timestamptz not null,
  constraint competition_lifetime_match_records_venue_check check (venue = btrim(venue) and char_length(venue) between 1 and 120 and venue !~ '[[:cntrl:]]'),
  constraint competition_lifetime_match_records_played_check check (played_at_utc <= recorded_at)
);
alter table competition_lifetime_match_records enable row level security;
revoke all on table competition_lifetime_match_records from public, anon, authenticated, service_role;
grant select on table competition_lifetime_match_records to service_role;
create trigger competition_lifetime_match_records_history_rows before update or delete on competition_lifetime_match_records for each row execute function lifetime_history_guard();
create trigger competition_lifetime_match_records_history_truncate before truncate on competition_lifetime_match_records for each statement execute function lifetime_history_guard();

-- 6/8  No result of an arranged match is stored without that record (judged at commit). This also means a correction can only follow a submitted result.
create function competition_fixture_evidence_lifetime_details_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
begin
  if exists (select 1 from competition_fixtures f where f.competition_fixture_id = new.competition_fixture_id and f.lifetime_competition_draw_id is not null)
     and not exists (select 1 from competition_lifetime_match_records m where m.competition_fixture_id = new.competition_fixture_id) then
    raise exception 'MATCH_DETAILS_REQUIRED: a result of this match is recorded with the date, time and venue it was played' using errcode = 'P0001';
  end if;
  return null;
end;
$function$;
revoke all on function competition_fixture_evidence_lifetime_details_guard() from public, anon, authenticated;
revoke all on function competition_fixture_evidence_lifetime_details_guard() from service_role;
create constraint trigger competition_fixture_evidence_lifetime_details after insert on competition_fixture_evidence
  deferrable initially deferred for each row execute function competition_fixture_evidence_lifetime_details_guard();

-- 7/8  The frozen rosters of the teams in a match. Executable by nobody; called by the create operation and when a place in the final is filled or replaced.
create function competition_lifetime_match_rosters(p_competition_fixture_id uuid)
 returns void
 language plpgsql
 volatile
 set search_path = public, pg_temp
as $function$
declare
  v_fixture competition_fixtures%rowtype;
  v_organizer uuid;
  v_team uuid;
  v_revision uuid;
begin
  select * into v_fixture from competition_fixtures f where f.competition_fixture_id = p_competition_fixture_id;
  if v_fixture.lifetime_competition_draw_id is null then
    return;
  end if;
  select c.organizer_gaming_member_id into v_organizer from competitions c where c.competition_id = v_fixture.competition_id;
  update competition_roster_revisions r set is_current = false
   where r.competition_fixture_id = p_competition_fixture_id and r.is_current
     and r.competition_team_id is distinct from v_fixture.team_a_competition_team_id and r.competition_team_id is distinct from v_fixture.team_b_competition_team_id;
  foreach v_team in array array_remove(array[v_fixture.team_a_competition_team_id, v_fixture.team_b_competition_team_id], null) loop
    if not exists (select 1 from competition_roster_revisions r where r.competition_fixture_id = p_competition_fixture_id and r.competition_team_id = v_team and r.is_current) then
      insert into competition_roster_revisions (competition_fixture_id, competition_team_id, declared_by_gaming_member_id, declared_at, reason, is_current)
      values (p_competition_fixture_id, v_team, v_organizer, now(), 'Frozen lifetime roster', true)
      returning competition_roster_revisions.competition_roster_revision_id into v_revision;
      insert into competition_roster_revision_entries (competition_roster_revision_id, gaming_member_id)
      select v_revision, c.gaming_member_id from competition_lifetime_roster_claims c where c.competition_team_id = v_team and c.status = 'ACCEPTED';
    end if;
  end loop;
  if v_fixture.state = 'SCHEDULED' and v_fixture.team_a_competition_team_id is not null and v_fixture.team_b_competition_team_id is not null then
    update competition_fixtures set state = 'ROSTER_DECLARED' where competition_fixtures.competition_fixture_id = p_competition_fixture_id;
  end if;
end;
$function$;
revoke all on function competition_lifetime_match_rosters(uuid) from public, anon, authenticated;
revoke all on function competition_lifetime_match_rosters(uuid) from service_role;

-- Judged at commit, after the finalizing, forfeiting or correcting operation has done all of its own writes.
create function competition_fixtures_lifetime_rosters_trigger()
 returns trigger
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
begin
  if new.lifetime_competition_draw_id is not null then
    perform competition_lifetime_match_rosters(new.competition_fixture_id);
  end if;
  return null;
end;
$function$;
revoke all on function competition_fixtures_lifetime_rosters_trigger() from public, anon, authenticated;
revoke all on function competition_fixtures_lifetime_rosters_trigger() from service_role;
create constraint trigger competition_fixtures_lifetime_rosters after update of team_a_competition_team_id, team_b_competition_team_id on competition_fixtures
  deferrable initially deferred for each row execute function competition_fixtures_lifetime_rosters_trigger();

-- 8/8  The two operations.
create function create_lifetime_matches_atomically(p_competition_id uuid, p_organizer_gaming_member_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_organizer uuid;
  v_state text;
  v_draw uuid;
  v_teams uuid[];
  v_sf1 uuid;
  v_sf2 uuid;
  v_final uuid;
begin
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || p_competition_id::text));
  select c.organizer_gaming_member_id, c.state into v_organizer, v_state from competitions c where c.competition_id = p_competition_id for update;
  if v_organizer is null then
    raise exception 'COMPETITION_NOT_FOUND: no such competition exists' using errcode = 'P0001';
  end if;
  if p_organizer_gaming_member_id is distinct from v_organizer then
    raise exception 'COMPETITION_ACCESS_DENIED: only this competition''s own organizer may open its matches' using errcode = 'P0001';
  end if;
  perform assert_competition_not_host_revoked(p_competition_id);
  if not exists (select 1 from competition_lifetime_flows f where f.competition_id = p_competition_id) then
    raise exception 'LIFETIME_FLOW_NOT_ENABLED: this competition has not enabled the lifetime flow' using errcode = 'P0001';
  end if;
  if exists (select 1 from competition_fixtures x where x.competition_id = p_competition_id and x.lifetime_competition_draw_id is not null) then
    return jsonb_build_object('already_created', true,
      'fixtures', (select jsonb_object_agg(x.fixture_role, x.competition_fixture_id) from competition_fixtures x where x.competition_id = p_competition_id));
  end if;
  if v_state = 'CANCELLED_WITHOUT_CHAMPION' then
    raise exception 'COMPETITION_CANCELLED: this competition has been cancelled and no longer accepts this action' using errcode = 'P0001';
  end if;
  select d.competition_draw_id into v_draw from competition_draws d where d.competition_id = p_competition_id and d.lifetime_freeze_competition_id = p_competition_id;
  if v_draw is null then
    raise exception 'LIFETIME_MATCHES_DRAW_REQUIRED: the matches are made from the draw, and no draw has been made' using errcode = 'P0001';
  end if;
  if v_state is distinct from 'TEAM_REGISTRATION_OPEN' then
    raise exception 'LIFETIME_MATCHES_UNAVAILABLE: the matches cannot be opened in this state of the competition' using errcode = 'P0001';
  end if;
  perform competition_draw_verify(v_draw);
  select array_agg(e.competition_team_id order by e.draw_position) into v_teams from competition_draw_entries e where e.competition_draw_id = v_draw;

  perform set_config('urbano.lifetime_match_transition', 'create', true);
  insert into competition_fixtures (competition_id, fixture_role, team_a_competition_team_id, team_b_competition_team_id, state, lifetime_competition_draw_id)
  values (p_competition_id, 'SEMIFINAL_1', v_teams[1], v_teams[2], 'SCHEDULED', v_draw) returning competition_fixtures.competition_fixture_id into v_sf1;
  insert into competition_fixtures (competition_id, fixture_role, team_a_competition_team_id, team_b_competition_team_id, state, lifetime_competition_draw_id)
  values (p_competition_id, 'SEMIFINAL_2', v_teams[3], v_teams[4], 'SCHEDULED', v_draw) returning competition_fixtures.competition_fixture_id into v_sf2;
  insert into competition_fixtures (competition_id, fixture_role, team_a_source_fixture_id, team_b_source_fixture_id, state, lifetime_competition_draw_id)
  values (p_competition_id, 'FINAL', v_sf1, v_sf2, 'SCHEDULED', v_draw) returning competition_fixtures.competition_fixture_id into v_final;
  perform set_config('urbano.lifetime_match_transition', 'off', true);

  perform competition_lifetime_match_rosters(v_sf1);
  perform competition_lifetime_match_rosters(v_sf2);
  return jsonb_build_object('already_created', false, 'fixtures', jsonb_build_object('SEMIFINAL_1', v_sf1, 'SEMIFINAL_2', v_sf2, 'FINAL', v_final));
end;
$function$;
revoke all on function create_lifetime_matches_atomically(uuid, uuid) from public, anon, authenticated;
grant execute on function create_lifetime_matches_atomically(uuid, uuid) to service_role;

create function submit_lifetime_match_result_atomically(p_competition_fixture_id uuid, p_scorekeeper_gaming_member_id uuid, p_team_a_score integer, p_team_b_score integer,
  p_goal_events jsonb, p_assist_events jsonb, p_participation_attestations jsonb, p_penalty_shootout_winning_team_id uuid, p_played_local timestamp, p_venue text)
 returns jsonb
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_result record;
  v_fixture competition_fixtures%rowtype;
  v_venue text := btrim(coalesce(p_venue, ''));
  v_zone text;
  v_played timestamptz;
  v_now timestamptz;
begin
  -- The existing operation first: it takes the competition lock and decides who may submit, what may be submitted, and whether this is a retry. Any refusal
  -- below undoes everything it wrote.
  select * into v_result from submit_competition_fixture_evidence_atomically(p_competition_fixture_id, p_scorekeeper_gaming_member_id, p_team_a_score, p_team_b_score,
    p_goal_events, p_assist_events, p_participation_attestations, p_penalty_shootout_winning_team_id);
  select * into v_fixture from competition_fixtures f where f.competition_fixture_id = p_competition_fixture_id;
  if v_fixture.lifetime_competition_draw_id is null then
    raise exception 'MATCH_DETAILS_NOT_ACCEPTED: the date, time and venue are recorded only for matches arranged by the teams' using errcode = 'P0001';
  end if;
  if v_result.already_submitted then
    return jsonb_build_object('competition_fixture_evidence_id', v_result.competition_fixture_evidence_id, 'fixture_state', v_result.fixture_state, 'already_submitted', true);
  end if;
  if p_played_local is null or v_venue = '' or char_length(v_venue) > 120 or v_venue ~ '[[:cntrl:]]' then
    raise exception 'MATCH_DETAILS_INVALID: give the date, time and venue the match was played at' using errcode = 'P0001';
  end if;
  select r.venue_time_zone into v_zone
    from competition_lifetime_freezes z join competition_planning_revisions r on r.competition_id = z.competition_id and r.planning_revision_id = z.planning_revision_id
   where z.competition_id = v_fixture.competition_id;
  if v_zone is null or competition_planning_local_time_kind(p_played_local, v_zone) <> 'ok' then
    raise exception 'MATCH_DETAILS_INVALID: that date and time do not name exactly one moment at the venue''s clock' using errcode = 'P0001';
  end if;
  v_played := p_played_local at time zone v_zone;
  v_now := lifetime_clock();
  if v_played > v_now then
    raise exception 'MATCH_PLAYED_IN_FUTURE: a result is recorded after the match has been played' using errcode = 'P0001';
  end if;
  insert into competition_lifetime_match_records (competition_fixture_id, competition_id, competition_fixture_evidence_id, played_local, time_zone, played_at_utc, venue,
    recorded_by_gaming_member_id, recorded_at)
  values (p_competition_fixture_id, v_fixture.competition_id, v_result.competition_fixture_evidence_id, p_played_local, v_zone, v_played, v_venue,
    p_scorekeeper_gaming_member_id, v_now);
  return jsonb_build_object('competition_fixture_evidence_id', v_result.competition_fixture_evidence_id, 'fixture_state', v_result.fixture_state, 'already_submitted', false);
end;
$function$;
revoke all on function submit_lifetime_match_result_atomically(uuid, uuid, integer, integer, jsonb, jsonb, jsonb, uuid, timestamp, text) from public, anon, authenticated;
grant execute on function submit_lifetime_match_result_atomically(uuid, uuid, integer, integer, jsonb, jsonb, jsonb, uuid, timestamp, text) to service_role;
