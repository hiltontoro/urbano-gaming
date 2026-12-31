-- One match per time slot, per venue (Founder, 2026-12-31). At a venue with `slot_minutes`, a member cannot hold predictions for two matches whose
-- kickoffs are closer than that many minutes: they choose one. Matches separated by that much or more are all open (10, 12, 2 and 4 o'clock at 120).
-- A member may release a prediction while its match has not started, and then choose the other one. Released predictions are kept as a record.
-- A venue without `slot_minutes` behaves exactly as before. Predictions already sent are not touched.

alter table venues add column slot_minutes smallint check (slot_minutes between 1 and 720);

create table prediction_releases (
  release_id uuid primary key default gen_random_uuid(),
  match_id uuid not null references matches (match_id),
  gaming_member_id uuid not null,
  venue_activation_id uuid not null references venue_activations (venue_activation_id),
  prediction jsonb not null,
  released_at timestamptz not null default now()
);
alter table prediction_releases enable row level security;
revoke all on table prediction_releases from public, anon, authenticated;
grant select, insert on table prediction_releases to service_role;

-- On the table, so that every write path (football and NBA) is held to it.
create function predictions_slot_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_venue_id uuid;
  v_minutes smallint;
  v_kickoff_at timestamptz;
begin
  select venues.venue_id, venues.slot_minutes into v_venue_id, v_minutes
  from venue_activations
  join venues on venues.venue_id = venue_activations.venue_id
  where venue_activations.venue_activation_id = new.venue_activation_id;

  if v_minutes is null then
    return new;
  end if;

  -- Two requests for two different matches lock two different match rows, so they are serialized here, per member and venue.
  perform pg_advisory_xact_lock(hashtextextended('prediction-slot:' || new.gaming_member_id::text || ':' || v_venue_id::text, 0));

  select matches.kickoff_at into v_kickoff_at from matches where matches.match_id = new.match_id;

  if exists (
    select 1
    from predictions
    join venue_activations on venue_activations.venue_activation_id = predictions.venue_activation_id
    join matches on matches.match_id = predictions.match_id
    where predictions.gaming_member_id = new.gaming_member_id
      and predictions.match_id <> new.match_id
      and venue_activations.venue_id = v_venue_id
      and matches.cancelled_at is null
      and matches.kickoff_at > v_kickoff_at - make_interval(mins => v_minutes)
      and matches.kickoff_at < v_kickoff_at + make_interval(mins => v_minutes)
  ) then
    raise exception 'SLOT_TAKEN: you already chose another match at this venue at this time'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

create trigger predictions_slot_guard
  before insert on predictions
  for each row execute function predictions_slot_guard();

create function release_slot_prediction_atomically(p_match_id uuid, p_gaming_member_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_kickoff_at timestamptz;
  v_cancelled_at timestamptz;
  v_prediction predictions%rowtype;
begin
  select matches.kickoff_at, matches.cancelled_at into v_kickoff_at, v_cancelled_at
  from matches
  where matches.match_id = p_match_id
  for update;

  if v_kickoff_at is null then
    raise exception 'MATCH_NOT_FOUND: no match exists for this match_id' using errcode = 'P0001';
  end if;

  select * into v_prediction from predictions
  where predictions.match_id = p_match_id and predictions.gaming_member_id = p_gaming_member_id
  for update;

  -- Releasing exists only for the venue rule: a prediction at any other venue is edited, never removed.
  if v_prediction.prediction_id is null or not exists (
    select 1 from venue_activations
    join venues on venues.venue_id = venue_activations.venue_id
    where venue_activations.venue_activation_id = v_prediction.venue_activation_id
      and venues.slot_minutes is not null
  ) then
    raise exception 'RELEASE_NOT_ALLOWED: there is no prediction of yours that can be removed for this match' using errcode = 'P0001';
  end if;

  -- Once the match started nobody can watch how it goes and then move to another one.
  if v_cancelled_at is null and now() >= v_kickoff_at then
    raise exception 'KICKOFF_PASSED: predictions are locked for this match' using errcode = 'P0001';
  end if;

  if exists (select 1 from match_results where match_results.match_id = p_match_id and match_results.finalized_at is not null) then
    raise exception 'RESULT_ALREADY_FINALIZED: this match already has a finalized result' using errcode = 'P0001';
  end if;

  insert into prediction_releases (match_id, gaming_member_id, venue_activation_id, prediction)
  values (p_match_id, p_gaming_member_id, v_prediction.venue_activation_id, to_jsonb(v_prediction));

  delete from predictions where predictions.prediction_id = v_prediction.prediction_id;
end;
$$;

revoke execute on function release_slot_prediction_atomically(uuid, uuid) from public, anon, authenticated;
grant execute on function release_slot_prediction_atomically(uuid, uuid) to service_role;
revoke execute on function predictions_slot_guard() from public, anon, authenticated;

-- Beer Box San Carlos, two hours.
update venues set slot_minutes = 120 where venue_id = '35444688-6ba6-4a81-aeae-a95fbb16a77c';
