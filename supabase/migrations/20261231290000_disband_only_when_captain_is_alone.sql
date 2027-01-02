-- A permanent team is disbanded only when its captain is the last person on it (Founder, 2027-01-02). The same function as in
-- 20261120053000 with that one refusal added. "create or replace" keeps its grants.
create or replace function disband_lifetime_team_atomically(p_lifetime_team_id uuid, p_actor_gaming_member_id uuid)
 returns table(lifetime_team_id uuid, status text, disbanded_at timestamptz)
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
#variable_conflict use_column
declare
  v_status text;
  v_role text;
  v_now timestamptz;
  v_competition uuid;
  v_stamp timestamptz;
  v_frozen_at timestamptz;
begin
  select t.status into v_status from lifetime_teams t where t.lifetime_team_id = p_lifetime_team_id for update;
  if v_status is null then
    raise exception 'LIFETIME_TEAM_NOT_FOUND: no such team exists' using errcode = 'P0001';
  end if;
  -- Authorization first: a disbanded team has no leaders, so everyone but a current captain gets the same answer.
  select l.role into v_role from lifetime_team_leaderships l where l.lifetime_team_id = p_lifetime_team_id and l.gaming_member_id = p_actor_gaming_member_id and l.status = 'ACTIVE';
  if v_role is distinct from 'CAPTAIN' then
    raise exception 'LIFETIME_NOT_THE_CAPTAIN: only the captain can do this' using errcode = 'P0001';
  end if;
  if v_status <> 'ACTIVE' then
    raise exception 'LIFETIME_TEAM_NOT_ACTIVE: this team has been disbanded' using errcode = 'P0001';
  end if;
  if exists (select 1 from competition_teams e join competitions c on c.competition_id = e.competition_id
              where e.lifetime_team_id = p_lifetime_team_id and e.status <> 'REJECTED' and c.state <> 'CANCELLED_WITHOUT_CHAMPION') then
    raise exception 'LIFETIME_TEAM_HAS_LIVE_ENTRIES: withdraw the team from its competitions before disbanding it' using errcode = 'P0001';
  end if;
  -- Nobody disbands a team over the heads of its players: the captain must be the last one on it (Founder, 2027-01-02).
  -- Invitations and requests still waiting are not players; the disband closes them. The team row is locked above, as it is when a membership starts.
  if exists (select 1 from lifetime_team_memberships m
              where m.lifetime_team_id = p_lifetime_team_id and m.status = 'ACTIVE' and m.gaming_member_id <> p_actor_gaming_member_id) then
    raise exception 'LIFETIME_TEAM_HAS_MEMBERS: the captain must be the last person on the team to disband it' using errcode = 'P0001';
  end if;
  v_now := lifetime_clock();
  -- The only live entries left sit in cancelled competitions. Their open claims are settled like any other departure: released before the competition's freeze, dated
  -- after it. Each competition is locked on its own, in lock-key order (team, then competition: the order of every operation).
  for v_competition in
    select d.competition_id from (select distinct c.competition_id from competition_lifetime_roster_claims c
                                   where c.lifetime_team_id = p_lifetime_team_id and c.status in ('PROPOSED', 'ACCEPTED')) d
     order by hashtext('competition_scope:' || d.competition_id::text), d.competition_id
  loop
    perform pg_advisory_xact_lock(hashtext('competition_scope:' || v_competition::text));
    perform 1 from competitions c where c.competition_id = v_competition for update;
    v_stamp := lifetime_clock();
    select f.frozen_at into v_frozen_at from competition_lifetime_freezes f where f.competition_id = v_competition;
    if v_frozen_at is not null then
      update competition_lifetime_roster_claims c set departed_at = greatest(v_stamp, v_frozen_at), departure_reason = 'TEAM_DISBANDED'
       where c.competition_id = v_competition and c.lifetime_team_id = p_lifetime_team_id and c.status = 'ACCEPTED' and c.departed_at is null;
    else
      update competition_lifetime_roster_claims c
         set status = case when c.status = 'ACCEPTED' then 'REMOVED' else 'WITHDRAWN' end, released_at = v_stamp, released_by_gaming_member_id = p_actor_gaming_member_id, release_reason = 'TEAM_DISBANDED'
       where c.competition_id = v_competition and c.lifetime_team_id = p_lifetime_team_id and c.status in ('PROPOSED', 'ACCEPTED');
    end if;
  end loop;
  -- Every membership and seat the disband ends has its own event, in the order the rows were made.
  with ended as (
    update lifetime_team_memberships m set status = 'ENDED', ended_at = v_now, ended_by_gaming_member_id = p_actor_gaming_member_id, end_reason = 'TEAM_DISBANDED'
     where m.lifetime_team_id = p_lifetime_team_id and m.status in ('PENDING', 'ACTIVE')
    returning m.lifetime_team_membership_id, m.gaming_member_id, m.joined_at, m.seq)
  insert into lifetime_team_events (lifetime_team_id, event_type, actor_gaming_member_id, subject_gaming_member_id, related_id, occurred_at, details)
  select p_lifetime_team_id, 'MEMBERSHIP_ENDED', p_actor_gaming_member_id, e.gaming_member_id, e.lifetime_team_membership_id, v_now,
         jsonb_build_object('end_reason', 'TEAM_DISBANDED', 'was_member', e.joined_at is not null)
    from ended e order by e.seq;
  with ended as (
    update lifetime_team_leaderships l set status = 'ENDED', ended_at = v_now, ended_by_gaming_member_id = p_actor_gaming_member_id, end_reason = 'TEAM_DISBANDED'
     where l.lifetime_team_id = p_lifetime_team_id and l.status in ('PENDING', 'ACTIVE')
    returning l.lifetime_team_leadership_id, l.gaming_member_id, l.role, l.seq)
  insert into lifetime_team_events (lifetime_team_id, event_type, actor_gaming_member_id, subject_gaming_member_id, related_id, occurred_at, details)
  select p_lifetime_team_id, 'LEADERSHIP_ENDED', p_actor_gaming_member_id, e.gaming_member_id, e.lifetime_team_leadership_id, v_now,
         jsonb_build_object('role', e.role, 'end_reason', 'TEAM_DISBANDED')
    from ended e order by e.seq;
  update lifetime_teams t set status = 'DISBANDED', disbanded_at = v_now, disbanded_by_gaming_member_id = p_actor_gaming_member_id where t.lifetime_team_id = p_lifetime_team_id;
  insert into lifetime_team_events (lifetime_team_id, event_type, actor_gaming_member_id, occurred_at) values (p_lifetime_team_id, 'TEAM_DISBANDED', p_actor_gaming_member_id, v_now);
  return query select p_lifetime_team_id, 'DISBANDED'::text, v_now;
end;
$function$;
