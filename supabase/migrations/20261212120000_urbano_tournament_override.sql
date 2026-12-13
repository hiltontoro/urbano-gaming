-- Founder decision 2026-12-12: URBANO may override a tournament decision when there is sufficient proof.
--
--  * URBANO here is what already decides a disagreement in a tournament: an active OPERATIONAL authority grant.
--  * An override is one more immutable revision (action OVERRIDE); the earlier decision stays in the history. Its proof files are stored beside it
--    and only URBANO can read them back.
--  * An override may empty later knockout matches, so it may reopen a complete tournament.
--  * The organizer's own score correction closes 48 hours after the tournament is complete.
--  * Proof files are deleted 30 days after the tournament ends; the written history stays.

create table public.tournament_override_proofs (
  competition_id uuid not null,
  revision integer not null,
  ordinal integer not null check (ordinal between 1 and 3),
  override_id uuid not null,
  file_name text not null check (char_length(file_name) between 1 and 120),
  content_type text not null check (content_type in ('image/jpeg','image/png','image/webp','application/pdf')),
  content bytea not null check (octet_length(content) between 1 and 2097152),
  primary key (competition_id, revision, ordinal),
  foreign key (competition_id, revision) references public.tournament_round_revisions (competition_id, revision)
);
alter table public.tournament_override_proofs enable row level security;
revoke all on public.tournament_override_proofs from public, anon, authenticated, service_role;

-- When a tournament ended: the first revision after the last one that still had a match without a result, or when it was cancelled.
-- NULL while it is being played, so a tournament that an override reopens starts counting again when it next finishes.
create function public.tournament_ended_at(p_id uuid)
returns timestamptz language sql stable security definer set search_path=public,pg_temp as $$
  select case c.state
    when 'CANCELLED_WITHOUT_CHAMPION' then c.cancelled_at
    when 'COMPLETE' then (select min(r.recorded_at) from tournament_round_revisions r
      where r.competition_id = p_id and r.revision > coalesce((
        select max(o.revision) from tournament_round_revisions o
         where o.competition_id = p_id
           and exists (select from jsonb_array_elements(o.snapshot->'matches') item where item->>'result' is null)), 0))
  end from competitions c where c.competition_id = p_id
$$;
revoke all on function public.tournament_ended_at(uuid) from public, anon, authenticated, service_role;

-- The same context as before, plus `correctionOpen` and `proofsKept` (the overrides whose files still exist).
-- Wrapping keeps the existing access rules in exactly one place.
alter function public.tournament_round_context(uuid,uuid) rename to tournament_round_context_base;
revoke all on function public.tournament_round_context_base(uuid,uuid) from public, anon, authenticated, service_role;

create function public.tournament_round_context(p_id uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare info jsonb;
begin
  info := tournament_round_context_base(p_id, p_actor);
  if info is null then return null; end if;
  return info || jsonb_build_object(
    'proofsKept', coalesce((select jsonb_agg(distinct f.override_id) from tournament_override_proofs f where f.competition_id = p_id), '[]'::jsonb),
    'correctionOpen', info->>'state' <> 'COMPLETE' or coalesce(clock_timestamp() < tournament_ended_at(p_id) + interval '48 hours', false));
end $$;
revoke all on function public.tournament_round_context(uuid,uuid) from public, anon, authenticated;
grant execute on function public.tournament_round_context(uuid,uuid) to service_role;

create or replace function public.save_tournament_round(p_id uuid,p_actor uuid,p_token text,p_action text,p_snapshot jsonb)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare ctx jsonb; done boolean;
begin
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || p_id::text));
  perform 1 from competitions where competition_id=p_id for update;
  ctx := tournament_round_context(p_id,p_actor);
  if ctx is null or ctx->>'token' is distinct from p_token then return false; end if;
  -- An override is saved only by save_tournament_override, which requires its proof.
  if p_action='OVERRIDE' then return false; end if;
  if p_action in ('DRAW','ASSIGN','APPROVE','REJECT','CORRECT','FORFEIT','ESCALATE') and not (ctx->>'host')::boolean then return false; end if;
  if p_action='CORRECT' and not (ctx->>'correctionOpen')::boolean then return false; end if;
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

create function public.save_tournament_override(p_id uuid,p_actor uuid,p_token text,p_override uuid,p_snapshot jsonb,p_proofs jsonb)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare ctx jsonb; done boolean; next_revision integer;
begin
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || p_id::text));
  perform 1 from competitions where competition_id=p_id for update;
  ctx := tournament_round_context(p_id,p_actor);
  if ctx is null or ctx->>'token' is distinct from p_token or not (ctx->>'admin')::boolean or (ctx->>'revision')::int = 0 then return false; end if;
  if p_override is null or jsonb_typeof(p_proofs) is distinct from 'array' or jsonb_array_length(p_proofs) not between 1 and 3 then return false; end if;
  if jsonb_array_length(p_snapshot->'matches') is distinct from
    (case when ctx->>'kind'='LEAGUE' then (ctx->>'teamCount')::int*((ctx->>'teamCount')::int-1)/2 else (ctx->>'teamCount')::int-1 end)
    then return false; end if;
  done := not exists(select from jsonb_array_elements(p_snapshot->'matches') item where item->>'result' is null);
  next_revision := (ctx->>'revision')::integer + 1;
  insert into tournament_round_revisions(competition_id,revision,actor_id,action,snapshot)
    values(p_id,next_revision,p_actor,'OVERRIDE',p_snapshot);
  -- A missing name, an unknown type, bad base64 or an oversized file fails a constraint and nothing at all is saved.
  insert into tournament_override_proofs(competition_id,revision,ordinal,override_id,file_name,content_type,content)
    select p_id, next_revision, f.n, p_override, f.item->>'name', f.item->>'type', decode(f.item->>'data','base64')
      from jsonb_array_elements(p_proofs) with ordinality as f(item,n);
  update competitions set state = case when done then 'COMPLETE' else 'TEAM_REGISTRATION_OPEN' end
    where competition_id=p_id and state is distinct from case when done then 'COMPLETE' else 'TEAM_REGISTRATION_OPEN' end;
  return true;
end $$;
revoke all on function public.save_tournament_override(uuid,uuid,text,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.save_tournament_override(uuid,uuid,text,uuid,jsonb,jsonb) to service_role;

-- The drawn tournaments URBANO may open, the ones waiting for it first. NULL for anyone who is not URBANO.
create function public.list_tournaments_for_override(p_actor uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not exists(select from authority_grants where gaming_member_id=p_actor and authority_class='OPERATIONAL' and revoked_at is null) then return null; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('competitionId',c.competition_id,'name',c.name,'state',c.state,'escalated',w.waiting)
                     order by w.waiting desc, latest.recorded_at desc)
      from competitions c
      join lateral (select r.snapshot, r.recorded_at from tournament_round_revisions r
                     where r.competition_id=c.competition_id order by r.revision desc limit 1) latest on true
      join lateral (select count(*)::int as waiting from jsonb_array_elements(latest.snapshot->'matches') item
                     where item->>'escalated' is not null and item->>'result' is null) w on true
     where c.state in ('TEAM_REGISTRATION_OPEN','COMPLETE')), '[]'::jsonb);
end $$;
revoke all on function public.list_tournaments_for_override(uuid) from public,anon,authenticated;
grant execute on function public.list_tournaments_for_override(uuid) to service_role;

create function public.tournament_override_proof(p_actor uuid,p_id uuid,p_override uuid,p_ordinal integer)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not exists(select from authority_grants where gaming_member_id=p_actor and authority_class='OPERATIONAL' and revoked_at is null) then return null; end if;
  return (select jsonb_build_object('name',file_name,'type',content_type,'data',encode(content,'base64'))
            from tournament_override_proofs where competition_id=p_id and override_id=p_override and ordinal=p_ordinal);
end $$;
revoke all on function public.tournament_override_proof(uuid,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.tournament_override_proof(uuid,uuid,uuid,integer) to service_role;

-- Files only: each override stays in the revision history with its reason and file names. A file attached after the tournament had already ended
-- is kept 30 days from the day it was attached.
create function public.purge_expired_tournament_proofs()
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare gone integer;
begin
  delete from tournament_override_proofs f using tournament_round_revisions r
   where r.competition_id = f.competition_id and r.revision = f.revision
     and tournament_ended_at(f.competition_id) is not null
     and greatest(tournament_ended_at(f.competition_id), r.recorded_at) + interval '30 days' <= clock_timestamp();
  get diagnostics gone = row_count;
  return gone;
end $$;
revoke all on function public.purge_expired_tournament_proofs() from public, anon, authenticated, service_role;

create extension if not exists pg_cron;
select cron.schedule('tournament-proof-thirty-day-retention', '23 * * * *', 'select public.purge_expired_tournament_proofs()');
