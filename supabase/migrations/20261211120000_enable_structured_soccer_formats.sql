-- Enable registry formats for structured tournaments while retaining legacy creation authority.

create or replace function public.create_structured_competition_atomically(
  p_organizer_gaming_member_id uuid, p_name text, p_activity_key text,
  p_public_code text, p_tournament_kind text, p_team_count integer
) returns table (competition_id uuid, state text, created_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
declare
  draft record;
begin
  if not exists (select 1 from public.competition_format_rules where format_key = p_activity_key) then
    raise exception 'UNSUPPORTED_ACTIVITY_KEY: unsupported soccer format';
  end if;
  select * into strict draft from public.create_competition_atomically(
    p_organizer_gaming_member_id, p_name, 'SOCCER_5V5', p_public_code
  );
  update public.competitions c
    set activity_key = p_activity_key, managed_structure = true, tournament_kind = p_tournament_kind, tournament_team_count = p_team_count
    where c.competition_id = draft.competition_id and c.state = 'DRAFT';
  if not found then raise exception 'Competition draft unavailable'; end if;
  perform public.enable_lifetime_entry_flow_atomically(draft.competition_id, p_organizer_gaming_member_id);
  return query select draft.competition_id, draft.state, draft.created_at;
end;
$$;

create or replace function public.create_structured_host_competition_atomically(
  p_host_gaming_member_id uuid, p_name text, p_activity_key text,
  p_public_code text, p_tournament_kind text, p_team_count integer
) returns table (competition_id uuid, state text, created_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
declare
  draft record;
begin
  if not exists (select 1 from public.competition_format_rules where format_key = p_activity_key) then
    raise exception 'UNSUPPORTED_ACTIVITY_KEY: unsupported soccer format';
  end if;
  select * into strict draft from public.create_host_competition_atomically(
    p_host_gaming_member_id, p_name, 'SOCCER_5V5', p_public_code
  );
  update public.competitions c
    set activity_key = p_activity_key, managed_structure = true, tournament_kind = p_tournament_kind, tournament_team_count = p_team_count
    where c.competition_id = draft.competition_id and c.state = 'DRAFT';
  if not found then raise exception 'Competition draft unavailable'; end if;
  perform public.enable_lifetime_entry_flow_atomically(draft.competition_id, p_host_gaming_member_id);
  return query select draft.competition_id, draft.state, draft.created_at;
end;
$$;

create or replace function public.tournament_round_context(p_id uuid,p_actor uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c competitions%rowtype; host boolean; admin boolean; info jsonb; latest tournament_round_revisions%rowtype;
begin
  select * into c from competitions where competition_id=p_id and managed_structure
    and (tournament_team_count > 4 or activity_key <> 'SOCCER_5V5') and state in ('TEAM_REGISTRATION_OPEN','COMPLETE');
  if not found or p_actor is null then return null; end if;
  host := c.organizer_gaming_member_id=p_actor;
  if exists(select from competition_host_capabilities where competition_id=p_id and gaming_member_id=p_actor and state='REVOKED') then return null; end if;
  admin := exists(select from authority_grants where gaming_member_id=p_actor and authority_class='OPERATIONAL' and revoked_at is null);
  if not host and not admin and not exists(select from competition_registrations where competition_id=p_id and gaming_member_id=p_actor)
    and not exists(select from competition_teams t join lifetime_team_leaderships l using(lifetime_team_id)
                   where t.competition_id=p_id and t.status='ACCEPTED' and l.status='ACTIVE' and l.gaming_member_id=p_actor)
    then return null; end if;
  select * into latest from tournament_round_revisions where competition_id=p_id order by revision desc limit 1;
  select jsonb_build_object('host',host,'admin',admin,'state',c.state,'kind',c.tournament_kind,'teamCount',c.tournament_team_count,
    'minimumParticipants',(select minimum_actual_participants_normal_result from competition_format_rules where format_key=c.activity_key),
    'today',(now() at time zone r.venue_time_zone)::date,'venue',r.venue_name,'revision',coalesce(latest.revision,0),
    'teams',(select jsonb_agg(jsonb_build_object('id',t.competition_team_id,'name',t.name,
      'leader',exists(select from lifetime_team_leaderships l where l.lifetime_team_id=t.lifetime_team_id and l.status='ACTIVE' and l.gaming_member_id=p_actor),
      'related',p_actor in (t.captain_gaming_member_id,t.sub_captain_gaming_member_id) is true,
      'roster',(select jsonb_agg(jsonb_build_object('id',m.gaming_member_id,'name',m.display_name) order by m.gaming_member_id)
         from competition_lifetime_roster_claims a join gaming_members m using(gaming_member_id)
         where a.competition_team_id=t.competition_team_id and a.status='ACCEPTED')
      ) order by t.competition_team_id) from competition_teams t where t.competition_id=p_id and t.status='ACCEPTED' and t.entry_flow='LIFETIME'))
    into info from competition_lifetime_freezes z join competition_planning_revisions r using(competition_id,planning_revision_id)
    where z.competition_id=p_id and z.entry_count=c.tournament_team_count;
  if info is null or jsonb_array_length(info->'teams') is distinct from c.tournament_team_count then return null; end if;
  return info || jsonb_build_object('token',md5(info::text),'season',latest.snapshot);
end $$;

create or replace function competition_lifetime_pilot_host_entry_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.lifetime_team_id is not null and new.status in ('PENDING_ORGANIZER_APPROVAL', 'ACCEPTED')
    and exists (
      select 1 from competitions c where c.competition_id = new.competition_id
        and (c.managed_structure or c.activity_key = 'SOCCER_5V5')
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

create or replace function competition_lifetime_pilot_host_claim_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status in ('PROPOSED', 'ACCEPTED') and exists (
    select 1 from competitions c join competition_teams t using (competition_id)
    where t.competition_team_id = new.competition_team_id and (c.managed_structure or c.activity_key = 'SOCCER_5V5')
      and c.organizer_gaming_member_id = new.gaming_member_id
  ) then
    raise exception 'LIFETIME_PILOT_HOST_PARTICIPATION: The host cannot play or lead a team in this pilot';
  end if;
  return new;
end;
$$;
