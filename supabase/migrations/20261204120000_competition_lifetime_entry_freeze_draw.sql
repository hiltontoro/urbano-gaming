-- UG-CR-GATE-CFM-025 — Lifetime freeze to four-team draw.
--
-- WHAT THIS DOES. A competition of the invite-only lifetime flow (CFM-001, CFM-004) freezes its team ENTRIES (competition_lifetime_freezes) and never makes a V1
-- registration freeze, so the auditable draw (SSS-019) could never be made for it. This migration lets the SAME draw - the same two tables, two operations,
-- algorithm, entropy, draw digest, evidence, replay and one-draw-per-competition rule - take its four teams from a lifetime freeze that recorded exactly four
-- accepted entries.
--
--   1. The two evidence tables learn a second, exclusive source. A draw names EITHER a registration freeze (V1, as before) OR its own competition's lifetime
--      freeze; each of its entries names EITHER its team in the V1 freeze OR its lifetime entry (the same triple a roster claim references). Exactly one of the
--      two, by constraint.
--   2. One internal helper, executable by nobody: the digest of the lifetime frozen set. Canonical text (version 1), lines joined by a newline with none at the
--      end: the version line, the competition, the planning revision, its format, the roster range, the deadline, the freeze instant, the two recorded counts,
--      and then one line per accepted entry in the byte order of the entry identifiers - the entry, its team, its captain, its sub-captain (empty if none) and
--      its accepted players in byte order. After a lifetime freeze no entry can be created, decided or withdrawn and no accepted place can change except to date
--      a departure, which the digest does not read, so it is reproducible.
--   3. The eligibility test, the evidence builder, the commit-time verification and the create operation gain a lifetime branch; their V1 branches decide what
--      SSS-019 decided. A lifetime freeze of any size but four is refused with its own code, COMPETITION_DRAW_TEAM_COUNT.
--
-- WHAT THIS DELIBERATELY DOES NOT DO. No new table, operation or trigger. get_competition_draw is unchanged, so a lifetime draw is read by the competition's
-- active organizer only: the captain of a lifetime entry is told nothing. It changes no competition state, creates no fixture and no schedule, and makes no
-- format creatable: the pilot is five-a-side and any other frozen format is refused. Schedule proposals and publication still require a V1 registration freeze.
--
-- Append-only: no earlier migration is edited. Existing draws are untouched: each already names its registration freeze.

-- 1/6  A second, exclusive source for a draw and for each of its entries.
alter table competition_draws
  alter column registration_freeze_id drop not null,
  add column lifetime_freeze_competition_id uuid,
  add constraint competition_draws_lifetime_freeze_fkey foreign key (lifetime_freeze_competition_id) references competition_lifetime_freezes (competition_id),
  add constraint competition_draws_one_source check ((registration_freeze_id is null) <> (lifetime_freeze_competition_id is null)),
  add constraint competition_draws_own_lifetime_freeze check (lifetime_freeze_competition_id is null or lifetime_freeze_competition_id = competition_id);

alter table competition_draw_entries
  alter column registration_freeze_id drop not null,
  add column lifetime_team_id uuid,
  add constraint competition_draw_entries_lifetime_entry_fkey foreign key (competition_team_id, competition_id, lifetime_team_id)
    references competition_teams (competition_team_id, competition_id, lifetime_team_id),
  add constraint competition_draw_entries_one_source check ((registration_freeze_id is null) <> (lifetime_team_id is null));

-- 2/6  The digest of the lifetime frozen set. Null when the competition has no lifetime freeze.
create function competition_lifetime_freeze_digest(p_competition_id uuid)
 returns text
 language plpgsql
 stable
 set search_path = public, pg_temp
as $function$
declare
  v_freeze competition_lifetime_freezes%rowtype;
  v_format text;
  v_text text;
  v_entry record;
  v_members text;
begin
  select * into v_freeze from competition_lifetime_freezes f where f.competition_id = p_competition_id;
  if not found then
    return null;
  end if;
  select r.format_key into v_format from competition_planning_revisions r
   where r.competition_id = p_competition_id and r.planning_revision_id = v_freeze.planning_revision_id;
  v_text := 'URBANO-LIFETIME-FREEZE-V1'
    || E'\ncompetition:' || p_competition_id::text
    || E'\nrevision:' || v_freeze.planning_revision_id::text
    || E'\nformat:' || v_format
    || E'\nroster:' || v_freeze.roster_minimum::text || '-' || v_freeze.roster_maximum::text
    || E'\ndeadline:' || to_char(v_freeze.registration_deadline_utc at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    || E'\nfrozen:' || to_char(v_freeze.frozen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    || E'\nentries:' || v_freeze.entry_count::text
    || E'\nplaces:' || v_freeze.claim_count::text;
  for v_entry in
    select e.competition_team_id, e.lifetime_team_id, e.captain_gaming_member_id, e.sub_captain_gaming_member_id
      from competition_teams e
     where e.competition_id = p_competition_id and e.entry_flow = 'LIFETIME' and e.status = 'ACCEPTED'
     order by e.competition_team_id::text collate "C"
  loop
    select coalesce(string_agg(c.gaming_member_id::text, ',' order by c.gaming_member_id::text collate "C"), '') into v_members
      from competition_lifetime_roster_claims c
     where c.competition_team_id = v_entry.competition_team_id and c.status = 'ACCEPTED';
    v_text := v_text || E'\nentry:' || v_entry.competition_team_id::text
      || '|team:' || v_entry.lifetime_team_id::text
      || '|captain:' || v_entry.captain_gaming_member_id::text
      || '|sub-captain:' || coalesce(v_entry.sub_captain_gaming_member_id::text, '')
      || '|players:' || v_members;
  end loop;
  return encode(sha256(convert_to(v_text, 'UTF8')), 'hex');
end;
$function$;
revoke all on function competition_lifetime_freeze_digest(uuid) from public, anon, authenticated;
revoke all on function competition_lifetime_freeze_digest(uuid) from service_role;

-- 3/6  Eligibility. A competition of the lifetime flow is judged against its lifetime freeze, in this order: cancelled; no lifetime freeze; any other state,
-- publication or fixture; a freeze that did not record exactly four entries; and a frozen set or plan that no longer matches what the freeze recorded. Every
-- other competition is judged exactly as SSS-019 judged it.
create or replace function competition_draw_eligibility_problem(p_competition_id uuid)
 returns text
 language plpgsql
 set search_path = public, pg_temp
as $function$
declare
  v_state text;
  v_published_at timestamptz;
  v_freeze competition_registration_freezes%rowtype;
  v_entry_freeze competition_lifetime_freezes%rowtype;
  v_current record;
  v_now timestamptz;
begin
  if exists (select 1 from competition_lifetime_flows f where f.competition_id = p_competition_id) then
    select c.state, c.published_at into v_state, v_published_at from competitions c where c.competition_id = p_competition_id;
    if v_state = 'CANCELLED_WITHOUT_CHAMPION' then
      return 'WRONG_STATE';
    end if;
    select * into v_entry_freeze from competition_lifetime_freezes f where f.competition_id = p_competition_id;
    if not found then
      return 'FREEZE_REQUIRED';
    end if;
    -- A lifetime freeze changes no state: the competition is still open for team registration, with nothing published and no fixture.
    if v_state is distinct from 'TEAM_REGISTRATION_OPEN' or v_published_at is not null
       or exists (select 1 from competition_fixtures x where x.competition_id = p_competition_id) then
      return 'WRONG_STATE';
    end if;
    if v_entry_freeze.entry_count is distinct from 4 then
      return 'TEAM_COUNT';
    end if;
    select cur.* into v_current from competition_current_registration_plan(p_competition_id) cur;
    if (select count(*) from competition_teams e where e.competition_id = p_competition_id and e.entry_flow = 'LIFETIME' and e.status = 'ACCEPTED') <> 4
       or (select count(*) from competition_lifetime_roster_claims c join competition_teams e on e.competition_team_id = c.competition_team_id
            where c.competition_id = p_competition_id and c.status = 'ACCEPTED' and e.status = 'ACCEPTED') <> v_entry_freeze.claim_count
       or v_current.planning_revision_id is distinct from v_entry_freeze.planning_revision_id
       or v_current.format_key is distinct from 'SOCCER_5V5'
       or v_current.roster_minimum is distinct from v_entry_freeze.roster_minimum
       or v_current.roster_maximum is distinct from v_entry_freeze.roster_maximum
       or v_current.registration_deadline_utc is distinct from v_entry_freeze.registration_deadline_utc then
      return 'FREEZE_INCONSISTENT';
    end if;
    return null;
  end if;

  select c.state, c.published_at into v_state, v_published_at from competitions c where c.competition_id = p_competition_id;
  if not found or v_state is distinct from 'READY_TO_PUBLISH' or v_published_at is not null then
    return 'WRONG_STATE';
  end if;
  select * into v_freeze from competition_registration_freezes f where f.competition_id = p_competition_id;
  if not found then
    return 'FREEZE_REQUIRED';
  end if;
  if exists (select 1 from competition_fixtures x where x.competition_id = p_competition_id) then
    return 'WRONG_STATE';
  end if;
  if v_freeze.team_count is distinct from 4
     or (select count(*) from competition_registration_freeze_teams ft where ft.registration_freeze_id = v_freeze.registration_freeze_id) <> 4
     or (select count(*) from competition_teams t where t.competition_id = p_competition_id and t.status = 'ACCEPTED') <> 4 then
    return 'FREEZE_INCONSISTENT';
  end if;
  select cur.* into v_current from competition_current_registration_plan(p_competition_id) cur;
  if v_current.planning_revision_id is null
     or v_current.format_key is distinct from v_freeze.format_key
     or v_current.roster_minimum is distinct from v_freeze.roster_minimum
     or v_current.roster_maximum is distinct from v_freeze.roster_maximum
     or v_current.registration_deadline_utc is distinct from v_freeze.registration_deadline_utc
     or not competition_registration_freeze_consistent(p_competition_id) then
    return 'FREEZE_INCONSISTENT';
  end if;
  v_now := competition_registration_clock();
  if exists (select 1 from competition_plan_change_proposals a
              where a.competition_id = p_competition_id and competition_plan_amendment_status_of(a.plan_amendment_id, v_now) = 'PENDING') then
    return 'AMENDMENT_PENDING';
  end if;
  return null;
end;
$function$;
revoke all on function competition_draw_eligibility_problem(uuid) from public, anon, authenticated;
revoke all on function competition_draw_eligibility_problem(uuid) from service_role;

-- 4/6  Evidence, in the same shape for both sources. A lifetime draw's input is its own four entries at their input positions (the verification below pins those
-- to the frozen set in byte order); an entry's name is the snapshot it was made with and never changes.
create or replace function competition_draw_evidence(p_competition_draw_id uuid)
 returns jsonb
 language sql
 set search_path = public, pg_temp
as $function$
  select jsonb_build_object(
    'algorithm', d.algorithm_version,
    'drawn_at', to_char(d.drawn_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'seed', d.seed,
    'permutation_index', d.permutation_index,
    'freeze_digest', d.freeze_digest,
    'draw_digest', d.draw_digest,
    'input', case when d.lifetime_freeze_competition_id is null then
               (select jsonb_agg(jsonb_build_object('input_position', ft.position, 'team_id', ft.competition_team_id, 'team_name', t.name) order by ft.position)
                  from competition_registration_freeze_teams ft
                  join competition_teams t on t.competition_team_id = ft.competition_team_id
                 where ft.registration_freeze_id = d.registration_freeze_id)
             else
               (select jsonb_agg(jsonb_build_object('input_position', e.input_position, 'team_id', e.competition_team_id, 'team_name', t.name) order by e.input_position)
                  from competition_draw_entries e
                  join competition_teams t on t.competition_team_id = e.competition_team_id
                 where e.competition_draw_id = d.competition_draw_id)
             end,
    'order', (select jsonb_agg(jsonb_build_object('draw_position', e.draw_position, 'input_position', e.input_position, 'team_id', e.competition_team_id, 'team_name', t.name) order by e.draw_position)
                from competition_draw_entries e
                join competition_teams t on t.competition_team_id = e.competition_team_id
               where e.competition_draw_id = d.competition_draw_id))
    from competition_draws d
   where d.competition_draw_id = p_competition_draw_id
$function$;
revoke all on function competition_draw_evidence(uuid) from public, anon, authenticated;
revoke all on function competition_draw_evidence(uuid) from service_role;

-- 5/6  The evidence is consistent whatever wrote it, for either source: the draw names its own competition's freeze and that freeze's digest; its four entries are
-- exactly the frozen teams at their canonical positions; and the index, the order, the digest and the actor all follow.
create or replace function competition_draw_verify(p_competition_draw_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_d competition_draws%rowtype;
  v_freeze competition_registration_freezes%rowtype;
  v_from_entries boolean;
  v_entries integer;
  v_positions integer;
  v_inputs integer;
  v_teams integer;
  v_input uuid[];
  v_input_sorted uuid[];
  v_order uuid[];
  v_organizer uuid;
begin
  select * into v_d from competition_draws d where d.competition_draw_id = p_competition_draw_id;
  if not found then
    raise exception 'COMPETITION_DRAW_INVALID: the draw does not exist' using errcode = 'P0001';
  end if;
  v_from_entries := v_d.lifetime_freeze_competition_id is not null;
  if v_from_entries then
    if v_d.lifetime_freeze_competition_id is distinct from v_d.competition_id
       or competition_lifetime_freeze_digest(v_d.competition_id) is distinct from v_d.freeze_digest then
      raise exception 'COMPETITION_DRAW_INVALID: a draw must name its own competition''s freeze and that freeze''s digest' using errcode = 'P0001';
    end if;
  else
    select * into v_freeze from competition_registration_freezes f where f.registration_freeze_id = v_d.registration_freeze_id and f.competition_id = v_d.competition_id;
    if not found or v_freeze.snapshot_digest is distinct from v_d.freeze_digest then
      raise exception 'COMPETITION_DRAW_INVALID: a draw must name its own competition''s freeze and that freeze''s digest' using errcode = 'P0001';
    end if;
  end if;
  select count(*), count(distinct e.draw_position), count(distinct e.input_position), count(distinct e.competition_team_id)
    into v_entries, v_positions, v_inputs, v_teams
    from competition_draw_entries e where e.competition_draw_id = v_d.competition_draw_id;
  if v_entries <> 4 or v_positions <> 4 or v_inputs <> 4 or v_teams <> 4 then
    raise exception 'COMPETITION_DRAW_INVALID: a draw has exactly four entries, at four positions, for four distinct teams' using errcode = 'P0001';
  end if;
  -- Null-safe: an entry of a V1 draw names that draw's freeze; an entry of a lifetime draw names none (so, by constraint, it names its lifetime entry).
  if exists (select 1 from competition_draw_entries e
              where e.competition_draw_id = v_d.competition_draw_id and (e.competition_id <> v_d.competition_id or e.registration_freeze_id is distinct from v_d.registration_freeze_id)) then
    raise exception 'COMPETITION_DRAW_INVALID: every entry belongs to its draw''s own competition and freeze' using errcode = 'P0001';
  end if;
  if v_from_entries then
    if (select f.entry_count from competition_lifetime_freezes f where f.competition_id = v_d.competition_id) is distinct from 4 then
      raise exception 'COMPETITION_DRAW_INVALID: the frozen teams are not four, in canonical order' using errcode = 'P0001';
    end if;
    select array_agg(t.competition_team_id order by t.competition_team_id::text collate "C") into v_input
      from competition_teams t where t.competition_id = v_d.competition_id and t.entry_flow = 'LIFETIME' and t.status = 'ACCEPTED';
    v_input_sorted := v_input;
  else
    select array_agg(ft.competition_team_id order by ft.position), array_agg(ft.competition_team_id order by ft.competition_team_id::text collate "C")
      into v_input, v_input_sorted
      from competition_registration_freeze_teams ft where ft.registration_freeze_id = v_d.registration_freeze_id;
  end if;
  if array_length(v_input, 1) is distinct from 4 or v_input is distinct from v_input_sorted then
    raise exception 'COMPETITION_DRAW_INVALID: the frozen teams are not four, in canonical order' using errcode = 'P0001';
  end if;
  if v_from_entries then
    if exists (select 1 from competition_draw_entries e
                where e.competition_draw_id = v_d.competition_draw_id and e.input_position is distinct from array_position(v_input, e.competition_team_id)) then
      raise exception 'COMPETITION_DRAW_INVALID: every entry names its team''s own frozen position' using errcode = 'P0001';
    end if;
  elsif exists (select 1 from competition_draw_entries e
                 join competition_registration_freeze_teams ft on ft.registration_freeze_id = e.registration_freeze_id and ft.competition_team_id = e.competition_team_id
                where e.competition_draw_id = v_d.competition_draw_id and e.input_position is distinct from ft.position) then
    raise exception 'COMPETITION_DRAW_INVALID: every entry names its team''s own frozen position' using errcode = 'P0001';
  end if;
  if competition_draw_permutation_index(v_d.seed) is distinct from v_d.permutation_index then
    raise exception 'COMPETITION_DRAW_INVALID: the permutation index does not follow from the seed' using errcode = 'P0001';
  end if;
  select array_agg(e.competition_team_id order by e.draw_position) into v_order from competition_draw_entries e where e.competition_draw_id = v_d.competition_draw_id;
  if competition_draw_order(v_input, v_d.permutation_index) is distinct from v_order then
    raise exception 'COMPETITION_DRAW_INVALID: the drawn order does not follow from the permutation index' using errcode = 'P0001';
  end if;
  if competition_draw_digest(v_d.competition_id, v_d.freeze_digest, v_d.seed, v_d.permutation_index, v_input, v_order) is distinct from v_d.draw_digest then
    raise exception 'COMPETITION_DRAW_INVALID: the draw digest does not match the evidence' using errcode = 'P0001';
  end if;
  select c.organizer_gaming_member_id into v_organizer from competitions c where c.competition_id = v_d.competition_id;
  if v_d.drawn_by_gaming_member_id is distinct from v_organizer then
    raise exception 'COMPETITION_DRAW_INVALID: a draw is made by the competition''s own organizer' using errcode = 'P0001';
  end if;
end;
$function$;
revoke all on function competition_draw_verify(uuid) from public, anon, authenticated;
revoke all on function competition_draw_verify(uuid) from service_role;

-- 6/6  The create operation. The order of its decisions is unchanged: the competition lock (the one the lifetime freeze takes too), the exact organizer and the
-- host-revocation guard, the request identifier, the replay or the conflict, eligibility, and only then the entropy and the writes.
create or replace function create_competition_draw_atomically(p_competition_id uuid, p_organizer_gaming_member_id uuid, p_intent_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  v_organizer_id uuid;
  v_existing competition_draws%rowtype;
  v_problem text;
  v_from_entries boolean;
  v_freeze competition_registration_freezes%rowtype;
  v_freeze_digest text;
  v_input uuid[];
  v_seed text;
  v_index smallint;
  v_order uuid[];
  v_digest text;
  v_now timestamptz;
  v_draw_id uuid;
begin
  -- Lock the competition (the same scope every organizer operation uses), then read it.
  perform pg_advisory_xact_lock(hashtext('competition_scope:' || p_competition_id::text));

  select competitions.organizer_gaming_member_id
    into v_organizer_id
    from competitions
   where competitions.competition_id = p_competition_id
   for update;

  if v_organizer_id is null then
    raise exception 'COMPETITION_NOT_FOUND: no such competition exists' using errcode = 'P0001';
  end if;

  -- Exact, null-safe ownership: a missing caller is refused, never skipped.
  if p_organizer_gaming_member_id is distinct from v_organizer_id then
    raise exception 'COMPETITION_ACCESS_DENIED: only this competition''s own organizer may make the draw' using errcode = 'P0001';
  end if;
  perform assert_competition_not_host_revoked(p_competition_id);

  if p_intent_id is null then
    raise exception 'COMPETITION_DRAW_INVALID: REQUIRED: a draw identifier is required' using errcode = 'P0001';
  end if;

  -- An exact retry is answered from the record, after the caller's identity and the host's standing (judged above) and BEFORE the lifecycle: the draw stays
  -- replayable after the competition has moved on, and a replay writes nothing. Any other request, once a draw exists, is a conflict and changes nothing.
  select * into v_existing from competition_draws d where d.competition_id = p_competition_id;
  if found then
    if v_existing.intent_id = p_intent_id then
      return jsonb_build_object('already_drawn', true, 'draw', competition_draw_evidence(v_existing.competition_draw_id));
    end if;
    raise exception 'COMPETITION_DRAW_ALREADY_DRAWN: the draw has already been made and cannot be repeated' using errcode = 'P0001';
  end if;

  v_problem := competition_draw_eligibility_problem(p_competition_id);
  if v_problem = 'WRONG_STATE' then
    raise exception 'COMPETITION_DRAW_WRONG_STATE: the draw can only be made while the competition is ready to publish, before anything is published or played' using errcode = 'P0001';
  elsif v_problem = 'FREEZE_REQUIRED' then
    raise exception 'COMPETITION_DRAW_FREEZE_REQUIRED: registration must be closed and frozen before the draw can be made' using errcode = 'P0001';
  elsif v_problem = 'FREEZE_INCONSISTENT' then
    raise exception 'COMPETITION_DRAW_FREEZE_INCONSISTENT: the frozen registration no longer matches this competition, so the draw cannot be made' using errcode = 'P0001';
  elsif v_problem = 'AMENDMENT_PENDING' then
    raise exception 'COMPETITION_DRAW_AMENDMENT_PENDING: a plan change is still waiting for the captains'' answers' using errcode = 'P0001';
  elsif v_problem = 'TEAM_COUNT' then
    raise exception 'COMPETITION_DRAW_TEAM_COUNT: the draw needs a freeze of exactly four teams' using errcode = 'P0001';
  end if;

  -- The input is the four frozen teams in the canonical byte order of their identifiers: the V1 freeze's own position order, or the lifetime frozen set's.
  v_from_entries := exists (select 1 from competition_lifetime_flows f where f.competition_id = p_competition_id);
  if v_from_entries then
    select array_agg(e.competition_team_id order by e.competition_team_id::text collate "C") into v_input
      from competition_teams e where e.competition_id = p_competition_id and e.entry_flow = 'LIFETIME' and e.status = 'ACCEPTED';
    v_freeze_digest := competition_lifetime_freeze_digest(p_competition_id);
  else
    select * into v_freeze from competition_registration_freezes f where f.competition_id = p_competition_id;
    select array_agg(ft.competition_team_id order by ft.position) into v_input
      from competition_registration_freeze_teams ft where ft.registration_freeze_id = v_freeze.registration_freeze_id;
    v_freeze_digest := v_freeze.snapshot_digest;
  end if;

  -- The entropy: 244 random bits from the database's own strong generator, hashed to a 256-bit seed. Generated here, after every check, and nowhere else.
  v_seed := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex');
  v_index := competition_draw_permutation_index(v_seed);
  v_order := competition_draw_order(v_input, v_index);
  v_digest := competition_draw_digest(p_competition_id, v_freeze_digest, v_seed, v_index, v_input, v_order);
  v_now := competition_registration_clock();
  v_draw_id := gen_random_uuid();

  insert into competition_draws (
    competition_draw_id, competition_id, registration_freeze_id, lifetime_freeze_competition_id, freeze_digest, algorithm_version, seed, permutation_index,
    drawn_by_gaming_member_id, intent_id, drawn_at, draw_digest
  ) values (
    v_draw_id, p_competition_id, v_freeze.registration_freeze_id, case when v_from_entries then p_competition_id end, v_freeze_digest, 'URBANO-DRAW-PERMUTATION-V1',
    v_seed, v_index, p_organizer_gaming_member_id, p_intent_id, v_now, v_digest
  );

  if v_from_entries then
    insert into competition_draw_entries (competition_draw_id, competition_id, lifetime_team_id, draw_position, input_position, competition_team_id)
    select v_draw_id, p_competition_id, e.lifetime_team_id, o.ord::smallint, array_position(v_input, o.team_id)::smallint, o.team_id
      from unnest(v_order) with ordinality as o(team_id, ord)
      join competition_teams e on e.competition_team_id = o.team_id and e.competition_id = p_competition_id;
  else
    insert into competition_draw_entries (competition_draw_id, competition_id, registration_freeze_id, draw_position, input_position, competition_team_id)
    select v_draw_id, p_competition_id, v_freeze.registration_freeze_id, o.ord::smallint, ft.position, o.team_id
      from unnest(v_order) with ordinality as o(team_id, ord)
      join competition_registration_freeze_teams ft on ft.registration_freeze_id = v_freeze.registration_freeze_id and ft.competition_team_id = o.team_id;
  end if;

  return jsonb_build_object('already_drawn', false, 'draw', competition_draw_evidence(v_draw_id));
end;
$function$;
revoke all on function create_competition_draw_atomically(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function create_competition_draw_atomically(uuid, uuid, uuid) to service_role;
