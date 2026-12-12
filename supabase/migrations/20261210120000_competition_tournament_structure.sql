-- A structure belongs to one competition. Pre-existing tournaments retain the original flow.
alter table public.competitions
  add column tournament_kind text not null default 'KNOCKOUT',
  add column tournament_team_count integer not null default 4,
  add constraint competition_valid_structure check (
    (tournament_kind = 'KNOCKOUT' and tournament_team_count in (4,8,16))
    or (tournament_kind = 'LEAGUE' and tournament_team_count between 5 and 10)
  ),
  add column managed_structure boolean not null default false;

-- Delegate authority, public code and activity checks to the existing RPC.
-- Both writes are in one transaction. Invalid configurations roll back creation.
create function public.create_structured_competition_atomically(
  p_organizer_gaming_member_id uuid, p_name text, p_activity_key text,
  p_public_code text, p_tournament_kind text, p_team_count integer
) returns table (competition_id uuid, state text, created_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
declare
  draft record;
begin
  select * into strict draft from public.create_competition_atomically(
    p_organizer_gaming_member_id, p_name, p_activity_key, p_public_code
  );
  update public.competitions c
    set managed_structure = true, tournament_kind = p_tournament_kind, tournament_team_count = p_team_count
    where c.competition_id = draft.competition_id and c.state = 'DRAFT';
  if not found then raise exception 'Competition draft unavailable'; end if;
  perform public.enable_lifetime_entry_flow_atomically(draft.competition_id, p_organizer_gaming_member_id);
  return query select draft.competition_id, draft.state, draft.created_at;
end;
$$;
revoke all on function public.create_structured_competition_atomically(uuid,text,text,text,text,integer) from public, anon, authenticated;
grant execute on function public.create_structured_competition_atomically(uuid,text,text,text,text,integer) to service_role;
-- Delegate authority, public code and activity checks to the existing RPC.
-- Both writes are in one transaction. Invalid configurations roll back creation.
create function public.create_structured_host_competition_atomically(
  p_host_gaming_member_id uuid, p_name text, p_activity_key text,
  p_public_code text, p_tournament_kind text, p_team_count integer
) returns table (competition_id uuid, state text, created_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
declare
  draft record;
begin
  select * into strict draft from public.create_host_competition_atomically(
    p_host_gaming_member_id, p_name, p_activity_key, p_public_code
  );
  update public.competitions c
    set managed_structure = true, tournament_kind = p_tournament_kind, tournament_team_count = p_team_count
    where c.competition_id = draft.competition_id and c.state = 'DRAFT';
  if not found then raise exception 'Competition draft unavailable'; end if;
  perform public.enable_lifetime_entry_flow_atomically(draft.competition_id, p_host_gaming_member_id);
  return query select draft.competition_id, draft.state, draft.created_at;
end;
$$;
revoke all on function public.create_structured_host_competition_atomically(uuid,text,text,text,text,integer) from public, anon, authenticated;
grant execute on function public.create_structured_host_competition_atomically(uuid,text,text,text,text,integer) to service_role;

-- Approval and freeze already serialize on competition_scope. Protect against
-- legacy writes as well as a stale or tampered browser.
create function public.enforce_tournament_intake() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare cid uuid; capacity integer;
begin
  cid := case when tg_op='DELETE' then old.competition_id else new.competition_id end;
  select tournament_team_count into capacity from competitions where competition_id=cid and managed_structure;
  if capacity is not null then
    perform pg_advisory_xact_lock(hashtext('competition_scope:' || cid::text));
    if tg_op='DELETE' then
      raise exception 'LIFETIME_FLOW_RECOVERY_BLOCKED: configured tournament';
    elsif tg_table_name='competition_lifetime_freezes' then
      if new.entry_count <> capacity then raise exception 'LIFETIME_SIZE_REQUIRED: selected tournament size required'; end if;
    elsif new.status='ACCEPTED' and (select count(*) from competition_teams t where t.competition_id=cid
        and t.status='ACCEPTED' and t.competition_team_id<>new.competition_team_id) >= capacity then
      raise exception 'LIFETIME_SIZE_REQUIRED: selected tournament size required';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.enforce_tournament_intake() from public,anon,authenticated,service_role;
create trigger tournament_capacity before insert or update of status on public.competition_teams
 for each row execute function public.enforce_tournament_intake();
create trigger tournament_size before insert on public.competition_lifetime_freezes
 for each row execute function public.enforce_tournament_intake();
create trigger tournament_flow before delete on public.competition_lifetime_flows
 for each row execute function public.enforce_tournament_intake();

-- Immutable per-competition revisions. The trusted server computes transitions.
-- A compare-and-swap under the registration lock rejects stale actions, including
-- changes in leadership, registration, revocation or the venue-local date.
create table public.tournament_round_revisions (
  competition_id uuid not null references public.competition_lifetime_freezes(competition_id),
  revision integer not null check (revision > 0),
  actor_id uuid not null references public.gaming_members(gaming_member_id),
  recorded_at timestamptz not null default clock_timestamp(),
  action text not null,
  snapshot jsonb not null,
  primary key(competition_id,revision)
);
alter table public.tournament_round_revisions enable row level security;
revoke all on public.tournament_round_revisions from public,anon,authenticated,service_role;

create function public.tournament_round_context(p_id uuid,p_actor uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c competitions%rowtype; host boolean; admin boolean; info jsonb; latest tournament_round_revisions%rowtype;
begin
  select * into c from competitions where competition_id=p_id and managed_structure
    and tournament_team_count>4 and state in ('TEAM_REGISTRATION_OPEN','COMPLETE');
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
revoke all on function public.tournament_round_context(uuid,uuid) from public,anon,authenticated;
grant execute on function public.tournament_round_context(uuid,uuid) to service_role;

create function public.save_tournament_round(p_id uuid,p_actor uuid,p_token text,p_action text,p_snapshot jsonb)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare ctx jsonb; done boolean;
begin
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || p_id::text));
  perform 1 from competitions where competition_id=p_id for update;
  ctx := tournament_round_context(p_id,p_actor);
  if ctx is null or ctx->>'token' is distinct from p_token then return false; end if;
  if p_action in ('DRAW','ASSIGN','APPROVE','REJECT','CORRECT','FORFEIT') and not (ctx->>'host')::boolean then return false; end if;
  if p_action='DRAW' and (ctx->>'revision')::int<>0 then return false; end if;
  if jsonb_array_length(p_snapshot->'matches') is distinct from
    (case when ctx->>'kind'='LEAGUE' then (ctx->>'teamCount')::int*((ctx->>'teamCount')::int-1)/2 else (ctx->>'teamCount')::int-1 end)
    then return false; end if;
  done := not exists(select from jsonb_array_elements(p_snapshot->'matches') item where item->>'result' is null);
  if ctx->>'state'='COMPLETE' and not done then return false; end if;
  insert into tournament_round_revisions(competition_id,revision,actor_id,action,snapshot)
    values(p_id,(ctx->>'revision')::integer+1,p_actor,p_action,p_snapshot);
  if done and ctx->>'state'<>'COMPLETE' then update competitions set state='COMPLETE' where competition_id=p_id; end if;
  return true;
end $$;
revoke all on function public.save_tournament_round(uuid,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_tournament_round(uuid,uuid,text,text,jsonb) to service_role;
