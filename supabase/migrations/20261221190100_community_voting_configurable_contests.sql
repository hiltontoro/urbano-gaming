-- Configurable Community Voting contests (UG-IV-VOTING-NEW-EVENT-002).
--
-- WHAT. A contest may now be created with its OWN name, its OWN set of 2 to 8 categories (each INDIVIDUAL or GROUP) and its OWN time zone, instead of the
-- four fixed Halloween categories. The contest is "configured" if, and only if, a row exists for it in community_voting_contest_configs: the row is the
-- discriminator, it can be written only in the act that creates the contest, and it can never be removed or added later, so a legacy (four-category)
-- contest can never become configured and a configured contest can never fall back to the legacy rules.
--
-- THE FOUNDER'S DECISIONS THAT SHAPE THIS FILE.
--   * Retention is FIXED: seven periods of 24 hours after the contest's last SCHEDULED voting close, for the originals, the thumbnails and the
--     registration WhatsApps. There is no per-contest retention column and no selector (community_voting_configured_retention()).
--   * Name, categories, zone and schedule are FROZEN the moment registration is explicitly opened. There is no extension and no reopening.
--   * The public code of a configured contest is VOT-XXXXX. Existing HAL-XXXXX codes stay valid and are never rewritten.
--
-- LEGACY IS UNTOUCHED. Every existing row keeps its meaning: nothing here updates or deletes a row of an existing table, every re-declared function keeps its
-- legacy branch word for word, and the new rules apply only where a configuration row exists.
--
-- THE LOCKING CONTRACT (extends the database's own convention "the Session lock comes first"). Every function that changes something that spans the contest
-- takes, in this order: the Sessions of ALL the contest's rounds (ORDER BY session_id, FOR UPDATE), then the contest row, then the schedules (ORDER BY
-- instance_id). Triggers and the idempotent upload take the contest row FOR SHARE and never a Session after it, so no ordering can form a cycle.

begin;

-- ---------------------------------------------------------------------------------------
-- Constants of the format
-- ---------------------------------------------------------------------------------------

-- Seven PERIODS OF 24 HOURS, not "seven calendar days": the interval is exact whatever the session time zone does around a clock change.
create function community_voting_configured_retention()
returns interval
language sql
immutable
security invoker
set search_path = public
as $$
  select 7 * interval '24 hours';
$$;

-- ---------------------------------------------------------------------------------------
-- The configuration: one row per configured contest, one row per category definition
-- ---------------------------------------------------------------------------------------

create table community_voting_contest_configs (
  contest_id           uuid primary key references community_voting_contests (contest_id) on delete restrict,
  -- The public name. Repeated names are allowed: the contest is told apart by its id (and, in the operator's list, by its date and purpose).
  name                 text not null,
  -- An IANA zone known to the database. The schedule is stored as instants; the zone only says how a person's local time was understood.
  time_zone            text not null,
  -- What the entries of the contest are made of, fixed when the contest is created (the guard below refuses any change): PHOTO, a picture of the person
  -- taken at the station, or PERFORMANCE, a CARD that the station draws with the person's public name and, if wanted, the song or the act. A card is an
  -- image that travels through exactly the same capture, consent, approval, vote and erasure path as a photograph; this column only says which words the
  -- people are shown around it. Every contest created before this column existed is PHOTO.
  entry_media_kind     text not null default 'PHOTO',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  updated_by_member_id uuid not null references gaming_members (gaming_member_id) on delete restrict,

  constraint community_voting_contest_configs_name_shape check (
    name = btrim(name) and char_length(name) between 3 and 80 and name !~ '[[:cntrl:]]'
  ),
  constraint community_voting_contest_configs_zone_shape check (time_zone ~ '^[A-Za-z][A-Za-z0-9_+./-]{0,63}$'),
  constraint community_voting_contest_configs_entry_media_values check (entry_media_kind in ('PHOTO', 'PERFORMANCE'))
);

create table community_voting_contest_categories (
  contest_id   uuid not null references community_voting_contest_configs (contest_id) on delete restrict,
  -- Stable, server-generated, never derived from the name and never one of the legacy keys: CAT_ followed by ten hexadecimal digits.
  category_key text not null,
  position     integer not null,
  display_name text not null,
  -- The kind comes from here and from nowhere else: never from the name or from the key.
  kind         text not null,
  prompt       text null,

  constraint community_voting_contest_categories_pk primary key (contest_id, category_key),
  constraint community_voting_contest_categories_position_unique unique (contest_id, position),
  constraint community_voting_contest_categories_key_shape check (category_key ~ '^CAT_[0-9A-F]{10}$'),
  constraint community_voting_contest_categories_position_range check (position between 1 and 8),
  constraint community_voting_contest_categories_kind_values check (kind in ('INDIVIDUAL', 'GROUP')),
  constraint community_voting_contest_categories_name_shape check (
    display_name = btrim(display_name) and char_length(display_name) between 1 and 60 and display_name !~ '[[:cntrl:]]'
  ),
  constraint community_voting_contest_categories_prompt_shape check (
    prompt is null or (prompt = btrim(prompt) and char_length(prompt) between 1 and 200 and prompt !~ '[[:cntrl:]]')
  )
);
-- Two categories of one contest never share a name (case-insensitive): the voter and the operator must be able to tell them apart.
create unique index community_voting_contest_categories_name_unique on community_voting_contest_categories (contest_id, lower(display_name));

alter table community_voting_contest_configs enable row level security;
alter table community_voting_contest_categories enable row level security;
revoke all on community_voting_contest_configs from public, anon, authenticated;
revoke all on community_voting_contest_categories from public, anon, authenticated;
-- The project's default privileges grant a service role everything; only what the functions need stays (no delete, no truncate, no references, no trigger).
revoke all on community_voting_contest_configs from service_role;
revoke all on community_voting_contest_categories from service_role;
grant select, insert, update on community_voting_contest_configs to service_role;
grant select, insert, update on community_voting_contest_categories to service_role;

-- ---------------------------------------------------------------------------------------
-- Helpers (all stable and read-only)
-- ---------------------------------------------------------------------------------------

create function community_voting_contest_is_configured(p_contest_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select exists (select 1 from community_voting_contest_configs k where k.contest_id = p_contest_id);
$$;

-- The kind of a round's category: the definition when the contest is configured; otherwise EXACTLY the legacy expression (BEST_GROUP is the group).
-- Null when the Instance is not a category round.
create function community_voting_category_kind(p_instance_id uuid)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select case
           when d.kind is not null then d.kind
           when cr.category_key = 'BEST_GROUP' then 'GROUP'
           else 'INDIVIDUAL'
         end
  from community_voting_category_rounds cr
  left join community_voting_contest_categories d on d.contest_id = cr.contest_id and d.category_key = cr.category_key
  where cr.instance_id = p_instance_id;
$$;

-- Has the contest passed the point from which nothing about it may change? Registration explicitly opened, or Voting already started in any category.
create function community_voting_contest_frozen(p_contest_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select exists (select 1 from community_voting_registration_openings o where o.contest_id = p_contest_id)
      or exists (
        select 1
        from community_voting_category_rounds cr
        join community_voting_instances i on i.instance_id = cr.instance_id
        join interaction_instances ii on ii.session_id = i.session_id
        where cr.contest_id = p_contest_id
      );
$$;

-- What a configured contest still lacks before it can be opened or capture anything. EMPTY means complete. The reasons are stable words, not sentences.
--   NOT_CONFIGURED       the contest has no configuration row (a legacy contest is never "complete" in this sense);
--   CATEGORY_COUNT       fewer than 2 or more than 8 definitions;
--   POSITIONS            the positions are not exactly 1..N;
--   ROUND_MISSING        a definition has no round;
--   ROUND_UNDEFINED      a round has no definition;
--   SCHEDULE_INCOMPLETE  a round lacks one of the four instants;
--   SCHEDULE_NOT_UNIFORM the rounds do not all carry the same four instants.
create function community_voting_contest_missing(p_contest_id uuid)
returns text[]
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_missing text[] := '{}';
  v_n integer;
begin
  if not exists (select 1 from community_voting_contest_configs k where k.contest_id = p_contest_id) then
    return array['NOT_CONFIGURED'];
  end if;

  select count(*) into v_n from community_voting_contest_categories d where d.contest_id = p_contest_id;
  if v_n < 2 or v_n > 8 then
    v_missing := array_append(v_missing, 'CATEGORY_COUNT');
  end if;
  if exists (
    select 1 from generate_series(1, v_n) g
    where not exists (select 1 from community_voting_contest_categories d where d.contest_id = p_contest_id and d.position = g)
  ) then
    v_missing := array_append(v_missing, 'POSITIONS');
  end if;
  if exists (
    select 1 from community_voting_contest_categories d
    where d.contest_id = p_contest_id
      and not exists (select 1 from community_voting_category_rounds cr where cr.contest_id = p_contest_id and cr.category_key = d.category_key)
  ) then
    v_missing := array_append(v_missing, 'ROUND_MISSING');
  end if;
  if exists (
    select 1 from community_voting_category_rounds cr
    where cr.contest_id = p_contest_id
      and not exists (select 1 from community_voting_contest_categories d where d.contest_id = p_contest_id and d.category_key = cr.category_key)
  ) then
    v_missing := array_append(v_missing, 'ROUND_UNDEFINED');
  end if;
  if exists (
    select 1 from community_voting_category_rounds cr
    left join community_voting_schedules s on s.instance_id = cr.instance_id
    where cr.contest_id = p_contest_id
      and (s.registration_opens_at is null or s.contestant_cutoff_at is null or s.voting_opens_at is null or s.voting_closes_at is null)
  ) then
    v_missing := array_append(v_missing, 'SCHEDULE_INCOMPLETE');
  elsif (
    select count(distinct (s.registration_opens_at, s.contestant_cutoff_at, s.voting_opens_at, s.voting_closes_at))
    from community_voting_category_rounds cr
    join community_voting_schedules s on s.instance_id = cr.instance_id
    where cr.contest_id = p_contest_id
  ) > 1 then
    v_missing := array_append(v_missing, 'SCHEDULE_NOT_UNIFORM');
  end if;
  return v_missing;
end;
$$;

-- ---------------------------------------------------------------------------------------
-- Retention: the ONLY function of the retention family that changes. Legacy keeps its expression word for word.
-- ---------------------------------------------------------------------------------------
-- A configured contest is due seven periods of 24 hours after its last scheduled close, and only when it is complete; an incomplete one is NULL, which
-- every consumer reads as "no limit" -- which is why the capture gate below refuses any photograph or contact while it is NULL.

create or replace function community_voting_retention_due(p_contest_id uuid)
returns timestamptz
language sql
stable
security invoker
set search_path = public
as $$
  select case
    when exists (select 1 from community_voting_contest_configs k where k.contest_id = p_contest_id) then
      case when cardinality(community_voting_contest_missing(p_contest_id)) = 0 then
        (select max(s.voting_closes_at)
         from community_voting_category_rounds r
         join community_voting_schedules s on s.instance_id = r.instance_id
         where r.contest_id = p_contest_id) + community_voting_configured_retention()
      end
    else
      (select case when count(*)=4 and count(s.voting_closes_at)=4
         then max(s.voting_closes_at)+interval '7 days' end
       from community_voting_category_rounds r
       left join community_voting_schedules s on s.instance_id=r.instance_id
       where r.contest_id=p_contest_id)
  end
$$;

-- ---------------------------------------------------------------------------------------
-- Guards of the new tables. Every one holds for EVERY writer (the table owner included): a trigger is the backstop, not the first line.
-- ---------------------------------------------------------------------------------------

create function community_voting_guard_contest_config()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'COMMUNITY_VOTING_HISTORY_IMMUTABLE: the configuration of a configured contest never leaves; without it the contest would fall back to the legacy rules'
      using errcode = 'P0001';
  end if;

  if current_setting('urbano.community_voting_contest_config', true) is distinct from new.contest_id::text then
    raise exception 'COMMUNITY_VOTING_ROUND_PATH_REQUIRED: a contest configuration is written only through its operations'
      using errcode = 'P0001';
  end if;
  if not exists (select 1 from pg_timezone_names z where z.name = new.time_zone) then
    raise exception 'CV_ZONE_UNSUPPORTED: this time zone is not supported'
      using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' then
    -- A contest becomes configured only in the act that creates it: no round, no opening yet.
    if exists (select 1 from community_voting_category_rounds r where r.contest_id = new.contest_id)
       or exists (select 1 from community_voting_registration_openings o where o.contest_id = new.contest_id) then
      raise exception 'CV_CONTEST_FROZEN: a contest can become configured only when it is created'
        using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.contest_id is distinct from old.contest_id or new.created_at is distinct from old.created_at then
    raise exception 'COMMUNITY_VOTING_HISTORY_IMMUTABLE: the identity of a configuration never changes'
      using errcode = 'P0001';
  end if;
  if new.entry_media_kind is distinct from old.entry_media_kind then
    raise exception 'COMMUNITY_VOTING_HISTORY_IMMUTABLE: what the entries of a contest are made of is fixed when the contest is created'
      using errcode = 'P0001';
  end if;
  if community_voting_contest_frozen(old.contest_id) then
    raise exception 'CV_CONTEST_FROZEN: registration has opened; the contest can no longer change'
      using errcode = 'P0001';
  end if;
  if new.time_zone is distinct from old.time_zone and exists (
    select 1 from community_voting_category_rounds r
    join community_voting_schedules s on s.instance_id = r.instance_id
    where r.contest_id = old.contest_id
      and (s.registration_opens_at is not null or s.contestant_cutoff_at is not null or s.voting_opens_at is not null or s.voting_closes_at is not null)
  ) then
    raise exception 'CV_CONTEST_FROZEN: the time zone cannot change once a schedule is saved'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger community_voting_contest_configs_guard before insert or update or delete on community_voting_contest_configs
  for each row execute function community_voting_guard_contest_config();

create function community_voting_guard_contest_categories()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'COMMUNITY_VOTING_HISTORY_IMMUTABLE: a category definition is never removed; a contest keeps the categories it was created with'
      using errcode = 'P0001';
  end if;

  if current_setting('urbano.community_voting_contest_config', true) is distinct from new.contest_id::text then
    raise exception 'COMMUNITY_VOTING_ROUND_PATH_REQUIRED: a category definition is written only through the contest operations'
      using errcode = 'P0001';
  end if;
  if community_voting_contest_frozen(new.contest_id) then
    raise exception 'CV_CONTEST_FROZEN: registration has opened; the categories can no longer change'
      using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' then
    -- All the definitions are written with the configuration, before any round exists.
    if exists (select 1 from community_voting_category_rounds r where r.contest_id = new.contest_id) then
      raise exception 'CV_CONTEST_FROZEN: the categories of a contest are fixed when it is created'
        using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- UPDATE: the shown name and the voter's prompt only. The key, the kind and the position never change.
  if new.contest_id is distinct from old.contest_id or new.category_key is distinct from old.category_key
     or new.kind is distinct from old.kind or new.position is distinct from old.position then
    raise exception 'COMMUNITY_VOTING_HISTORY_IMMUTABLE: the key, the kind and the position of a category never change'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger community_voting_contest_categories_guard before insert or update or delete on community_voting_contest_categories
  for each row execute function community_voting_guard_contest_categories();

create trigger community_voting_contest_configs_no_truncate before truncate on community_voting_contest_configs
  for each statement execute function community_voting_reject_history_loss();
create trigger community_voting_contest_categories_no_truncate before truncate on community_voting_contest_categories
  for each statement execute function community_voting_reject_history_loss();

-- ---------------------------------------------------------------------------------------
-- Rounds of a configured contest. The legacy CHECK on the key (four literals) becomes a SHAPE check plus a trigger that applies the right rule
-- to each kind of contest: legacy keeps exactly the four; a configured contest takes only the keys it defined, and only until registration opens.
-- ---------------------------------------------------------------------------------------

alter table community_voting_category_rounds drop constraint community_voting_category_rounds_category_values;
alter table community_voting_category_rounds add constraint community_voting_category_rounds_category_values
  check (category_key ~ '^[A-Z][A-Z0-9_]{1,31}$');

create function community_voting_guard_category_round_key()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if exists (select 1 from community_voting_contest_configs k where k.contest_id = new.contest_id) then
    if not exists (select 1 from community_voting_contest_categories d where d.contest_id = new.contest_id and d.category_key = new.category_key) then
      raise exception 'CV_INVALID_REQUEST: this category is not defined for the contest'
        using errcode = 'P0001';
    end if;
    if community_voting_contest_frozen(new.contest_id) then
      raise exception 'CV_CONTEST_FROZEN: registration has opened; no round can be added'
        using errcode = 'P0001';
    end if;
  elsif new.category_key not in ('MOST_ELABORATE', 'SEXIEST', 'BEST_GROUP', 'FUNNIEST') then
    raise exception 'CV_INVALID_REQUEST: the category must be one of the four categories of the contest'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger community_voting_category_rounds_key_guard before insert on community_voting_category_rounds
  for each row execute function community_voting_guard_category_round_key();

-- ---------------------------------------------------------------------------------------
-- Schedules of a configured contest: written only for the WHOLE contest at once, only before registration opens
-- ---------------------------------------------------------------------------------------

create function community_voting_guard_configured_schedule()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_contest uuid;
begin
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = new.instance_id;
  if v_contest is null or not exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest) then
    return new;   -- legacy and non-category schedules: exactly as before
  end if;
  if current_setting('urbano.community_voting_contest_schedule', true) is distinct from v_contest::text then
    raise exception 'CV_WRONG_ROUND: a configured contest has one schedule for all its categories; it is saved for the whole contest at once'
      using errcode = 'P0001';
  end if;
  if community_voting_contest_frozen(v_contest) then
    raise exception 'CV_CONTEST_FROZEN: registration has opened; the schedule can no longer change'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger community_voting_schedules_configured_guard before update on community_voting_schedules
  for each row execute function community_voting_guard_configured_schedule();

-- ---------------------------------------------------------------------------------------
-- The capture gate. A configured contest takes no photograph and no contact (WhatsApp) unless it is COMPLETE, registration has been explicitly
-- OPENED, the window is current and its retention is computable. With a NULL retention nothing is ever erased, so no content may enter.
-- Because everything is frozen from the opening on, retention cannot become NULL afterwards.
-- ---------------------------------------------------------------------------------------

create function community_voting_configured_capture_gate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_contest uuid;
  v_opens timestamptz;
  v_cutoff timestamptz;
begin
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = new.instance_id;
  if v_contest is null or not exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest) then
    return new;
  end if;
  -- FOR SHARE: a concurrent change of the contest cannot slip between this check and the insert (the writers take the row FOR UPDATE).
  perform 1 from community_voting_contests c where c.contest_id = v_contest for share;
  if cardinality(community_voting_contest_missing(v_contest)) > 0 or community_voting_retention_due(v_contest) is null then
    raise exception 'CV_CONTEST_INCOMPLETE: the contest configuration is not complete; nothing can be captured yet'
      using errcode = 'P0001';
  end if;
  if not exists (select 1 from community_voting_registration_openings o where o.contest_id = v_contest) then
    raise exception 'CV_REGISTRATION_NOT_OPEN: the operator has not explicitly opened registration'
      using errcode = 'P0001';
  end if;
  select s.registration_opens_at, s.contestant_cutoff_at into v_opens, v_cutoff from community_voting_schedules s where s.instance_id = new.instance_id;
  if v_opens is null or clock_timestamp() < v_opens then
    raise exception 'CV_REGISTRATION_NOT_OPEN: registration has not opened yet'
      using errcode = 'P0001';
  end if;
  if not community_voting_deadline_open(v_cutoff, clock_timestamp()) then
    raise exception 'CV_CUTOFF_PASSED: the cutoff has passed'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger community_voting_registrations_capture_gate before insert on community_voting_registrations
  for each row execute function community_voting_configured_capture_gate();
create trigger community_voting_entry_photos_capture_gate before insert on community_voting_entry_photos
  for each row execute function community_voting_configured_capture_gate();

-- ---------------------------------------------------------------------------------------
-- Re-declared functions. Same signature, same privileges, the legacy branch copied WORD FOR WORD; the only additions are the configured branches.
-- ---------------------------------------------------------------------------------------

-- Registers one category round. A configured contest takes only keys it defined; legacy keeps the four. (Everything else is the existing definition.)
create or replace function register_community_voting_category_round_atomically(
  p_session_id uuid,
  p_host_token text,
  p_operator_member_id uuid,
  p_rule_version integer,
  p_contest_id uuid,
  p_category_key text
)
returns table (
  instance_id uuid,
  session_id uuid,
  contest_id uuid,
  category_key text,
  rule_version integer,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_contest uuid;
  v_operator uuid;
  v_inst record;
begin
  if p_contest_id is not null and exists (select 1 from community_voting_contest_configs k where k.contest_id = p_contest_id) then
    if p_category_key is null or not exists (
      select 1 from community_voting_contest_categories d where d.contest_id = p_contest_id and d.category_key = p_category_key
    ) then
      raise exception 'CV_INVALID_REQUEST: this category is not defined for the contest'
        using errcode = 'P0001';
    end if;
  elsif p_category_key is null or p_category_key not in ('MOST_ELABORATE', 'SEXIEST', 'BEST_GROUP', 'FUNNIEST') then
    raise exception 'CV_INVALID_REQUEST: the category must be one of the four categories of the contest'
      using errcode = 'P0001';
  end if;

  if p_contest_id is not null then
    select c.contest_id, c.operator_gaming_member_id into v_contest, v_operator
    from community_voting_contests c
    where c.contest_id = p_contest_id
    for update;

    if v_contest is null then
      raise exception 'CV_CONTEST_NOT_FOUND: no contest exists for this id'
        using errcode = 'P0001';
    end if;
    if p_operator_member_id is null or v_operator is distinct from p_operator_member_id then
      raise exception 'CV_OPERATOR_REQUIRED: only the contest''s designated operator may register its categories'
        using errcode = 'P0001';
    end if;
    if exists (select 1 from community_voting_category_rounds cr where cr.contest_id = v_contest and cr.category_key = p_category_key) then
      raise exception 'CV_CATEGORY_ALREADY_REGISTERED: this category already has its round in the contest'
        using errcode = 'P0001';
    end if;
  end if;

  -- Host token, designated operator, capability set, "before any participant" and the one-Instance-per-Session rule are the pilot's own.
  select * into v_inst
  from register_community_voting_round_atomically(
    p_session_id, p_host_token, p_operator_member_id, p_rule_version, 'PRELIMINARY', null, null, null, null, null, null, null, null, false
  );

  if v_contest is null then
    insert into community_voting_contests (operator_gaming_member_id) values (p_operator_member_id) returning community_voting_contests.contest_id into v_contest;
  end if;

  perform set_config('urbano.community_voting_category_register', v_inst.instance_id::text, true);
  insert into community_voting_category_rounds (instance_id, contest_id, category_key) values (v_inst.instance_id, v_contest, p_category_key);
  perform set_config('urbano.community_voting_category_register', '', true);

  return query select v_inst.instance_id, v_inst.session_id, v_contest, p_category_key, v_inst.rule_version, v_inst.created_at;
end;
$$;

-- A group candidacy: the category must be a GROUP category (by kind, no longer by the literal name).
create or replace function create_community_voting_group_entry_atomically(
  p_instance_id uuid,
  p_host_token text,
  p_operator_member_id uuid,
  p_claim_ttl_seconds integer default 900
)
returns table (entry_id uuid, label text, claim_code text, claim_expires_at timestamptz)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_row record;
begin
  perform 1 from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, true);
  perform community_voting_require_category_round(p_instance_id);

  if community_voting_category_kind(p_instance_id) <> 'GROUP' then
    raise exception 'CV_WRONG_CATEGORY: only the group category takes group candidacies'
      using errcode = 'P0001';
  end if;

  select * into v_row from community_voting_create_entry_row(p_instance_id, 'GROUP', null, p_claim_ttl_seconds);

  perform community_voting_log_operator_action(p_instance_id, p_operator_member_id, 'CREATE_ENTRY', v_row.entry_id, jsonb_build_object('kind', 'GROUP'));

  return query select v_row.entry_id, v_row.label, v_row.claim_code, v_row.claim_expires_at;
end;
$$;

-- Which kind of entry goes where, by the category's KIND. For a legacy contest the kind is exactly the legacy rule, so behaviour is unchanged.
create or replace function community_voting_guard_entry_kind()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_category text;
  v_group_kind text;
begin
  select cr.category_key into v_category from community_voting_category_rounds cr where cr.instance_id = new.instance_id;

  if v_category is null then
    if new.entry_kind <> 'INDIVIDUAL' or new.group_entry_id is not null then
      raise exception 'CV_WRONG_ENTRY_KIND: groups exist only in the group category of a contest'
        using errcode = 'P0001';
    end if;
    return new;
  end if;

  if community_voting_category_kind(new.instance_id) = 'GROUP' then
    if new.entry_kind = 'INDIVIDUAL' then
      raise exception 'CV_WRONG_CATEGORY: the group category takes group candidacies only'
        using errcode = 'P0001';
    end if;
    if new.entry_kind = 'GROUP_MEMBER' then
      select g.entry_kind into v_group_kind
      from community_voting_entries g
      where g.entry_id = new.group_entry_id and g.instance_id = new.instance_id;
      if v_group_kind is distinct from 'GROUP' then
        raise exception 'CV_WRONG_ENTRY_KIND: a member belongs to a group candidacy of this category'
          using errcode = 'P0001';
      end if;
    end if;
  elsif new.entry_kind <> 'INDIVIDUAL' then
    raise exception 'CV_WRONG_CATEGORY: only the group category takes group candidacies'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- A group is complete with its representative confirmed and consenting (by KIND: the existing behaviour for BEST_GROUP, now for any group category).
create or replace function community_voting_group_complete(p_entry_id uuid,p_photo_id uuid)
returns boolean language sql stable security invoker set search_path=public as $$
  select case when e.entry_kind<>'GROUP' then true
    when community_voting_category_kind(e.instance_id) = 'GROUP'
      then e.confirmed_binding_id is not null and exists(
        select 1 from community_voting_entry_consents c where c.entry_id=e.entry_id and c.photo_id=p_photo_id)
    else exists(select 1 from community_voting_entries m where m.group_entry_id=e.entry_id and m.entry_kind='GROUP_MEMBER')
      and not exists(select 1 from community_voting_entries m where m.group_entry_id=e.entry_id and m.entry_kind='GROUP_MEMBER'
        and (m.confirmed_binding_id is null or not exists(select 1 from community_voting_member_consents mc where mc.member_entry_id=m.entry_id and mc.photo_id=p_photo_id)))
    end from community_voting_entries e where e.entry_id=p_entry_id;
$$;

-- ---------------------------------------------------------------------------------------
-- The public code: VOT-XXXXX for configured contests, HAL-XXXXX unchanged for legacy
-- ---------------------------------------------------------------------------------------

alter table community_voting_candidacies drop constraint community_voting_candidacies_code_shape;
alter table community_voting_candidacies add constraint community_voting_candidacies_code_shape
  check (public_code ~ '^(HAL|VOT)-[2-9A-HJKMNP-TV-Z]{5}$');

-- Same alphabet and same draw as the legacy generator (30 symbols, no 0, 1, I, L, O or U); only the prefix is a parameter.
create function community_voting_new_public_code(p_prefix text)
returns text
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_hex text := replace(gen_random_uuid()::text, '-', '');
  v_code text;
  i integer;
begin
  if p_prefix not in ('HAL-', 'VOT-') then
    raise exception 'CV_INVALID_REQUEST: unknown public code prefix'
      using errcode = 'P0001';
  end if;
  v_code := p_prefix;
  for i in 0..4 loop
    v_code := v_code || substr(v_alphabet, 1 + (('x' || substr(v_hex, 1 + 2 * i, 2))::bit(8)::integer % 30), 1);
  end loop;
  return v_code;
end;
$$;

create or replace function community_voting_candidacy_create()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_contest uuid;
  v_attempt integer := 0;
  v_prefix text;
begin
  if new.entry_kind = 'GROUP_MEMBER' then
    return new;
  end if;
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = new.instance_id;
  if v_contest is null then
    return new;
  end if;
  v_prefix := case when exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest) then 'VOT-' else 'HAL-' end;
  loop
    v_attempt := v_attempt + 1;
    if v_attempt > 40 then
      raise exception 'CV_ALIAS_EXHAUSTED: no free public code could be drawn'
        using errcode = 'P0001';
    end if;
    begin
      insert into community_voting_candidacies (entry_id, instance_id, contest_id, public_code)
      values (new.entry_id, new.instance_id, v_contest, community_voting_new_public_code(v_prefix));
      exit;
    exception when unique_violation then
      null; -- the code was taken: draw another
    end;
  end loop;
  return new;
end;
$$;

-- The code is normalized the way a person types it: case and a missing hyphen do not matter. Both prefixes are understood; a code is never rewritten.
create or replace function community_voting_normalize_public_code(p_code text)
returns text
language sql
immutable
security invoker
set search_path = public
as $$
  select case
           when upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g')) ~ '^(HAL|VOT)[2-9A-HJKMNP-TV-Z]{5}$'
             then substr(upper(regexp_replace(p_code, '[^0-9A-Za-z]', '', 'g')), 1, 3) || '-' || substr(upper(regexp_replace(p_code, '[^0-9A-Za-z]', '', 'g')), 4)
           else null
         end;
$$;

-- ---------------------------------------------------------------------------------------
-- The operator's audit trail learns the two new acts (the list of values only grows; it starts from the 28 values of the private recovery migration)
-- ---------------------------------------------------------------------------------------

alter table community_voting_operator_actions drop constraint community_voting_operator_actions_values;
alter table community_voting_operator_actions add constraint community_voting_operator_actions_values check (action in (
  'REGISTER_INSTANCE', 'SET_SCHEDULE', 'CREATE_ENTRY', 'REMOVE_ENTRY', 'UPLOAD_PHOTO', 'RECORD_CONSENT', 'APPROVE_PHOTO',
  'REJECT_PHOTO', 'CONFIRM_ASSOCIATION', 'OPEN_VOTING', 'CLOSE_VOTING', 'WITHDRAW_CANDIDATURE', 'HIDE_PHOTO',
  'SELECT_FINALISTS', 'PREPARE_FINAL', 'REVIEW_RESULTS', 'PUBLISH_RESULTS', 'RECORD_PROMO_CONSENT',
  'RECORD_POLICY_APPROVAL', 'RESOLVE_FOLLOWUP_TASK', 'CONFIGURE_GEOFENCE',
  'LIST_CONTEST', 'UNLIST_CONTEST',
  'CONFIRM_REGISTRATION', 'READ_CONTACT', 'MARK_DELIVERED', 'CORRECT_NAME',
  'READ_PENDING_PHOTO',
  'CONFIGURE_CONTEST', 'SAVE_CONTEST_SCHEDULE'
));

-- ---------------------------------------------------------------------------------------
-- Self-registration of a candidacy: the definition in force with TWO additions -- the kind of the entry comes from the category's kind
-- (community_voting_category_kind) instead of from the literal name of the group category. For a legacy contest the kind is the same value as before.
-- ---------------------------------------------------------------------------------------
create or replace function register_community_voting_candidacy_atomically(
  p_instance_id uuid,
  p_auth_user_id uuid,
  p_public_name text,
  p_adult_confirmed boolean,
  p_requirements_version text,
  p_requirements_sha256 text,
  p_whatsapp text,
  p_whatsapp_confirmed boolean,
  p_delivery_version text,
  p_delivery_sha256 text,
  p_delivery_authorized boolean
)
returns table (entry_id uuid, category_key text, public_code text, public_name text, entry_kind text)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_category text;
  v_session_id uuid;
  v_contest uuid;
  v_binding community_voting_voter_bindings%rowtype;
  v_opens timestamptz;
  v_cutoff timestamptz;
  v_name text;
  v_kind text;
  v_row record;
  v_code text;
begin
  v_category := community_voting_require_category_round(p_instance_id);
  select i.session_id into v_session_id from community_voting_instances i where i.instance_id = p_instance_id;
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = p_instance_id;

  perform 1 from sessions where sessions.session_id = v_session_id for update;

  select * into v_binding from community_voting_voter_bindings b where b.instance_id = p_instance_id and b.auth_user_id = p_auth_user_id for update;
  if not found then
    raise exception 'CV_NOT_BOUND: this identity is not bound to the Instance'
      using errcode = 'P0001';
  end if;
  if not community_voting_email_confirmed(p_auth_user_id) then
    raise exception 'CV_VERIFIED_EMAIL_REQUIRED: a verified email address is required to take part'
      using errcode = 'P0001';
  end if;
  if v_binding.gaming_member_id is null or not exists (
    select 1 from gaming_members m where m.gaming_member_id = v_binding.gaming_member_id and m.auth_user_id = p_auth_user_id
  ) then
    raise exception 'CV_PROFILE_INCOMPLETE: complete your URBANO Gaming profile to take part'
      using errcode = 'P0001';
  end if;

  if exists (select 1 from interaction_instances ii where ii.session_id = v_session_id) then
    raise exception 'CV_PREPARATION_CLOSED: Voting has opened; no new candidacy can be registered'
      using errcode = 'P0001';
  end if;

  select sc.registration_opens_at, sc.contestant_cutoff_at into v_opens, v_cutoff from community_voting_schedules sc where sc.instance_id = p_instance_id;
  if v_opens is null or v_cutoff is null then
    raise exception 'CV_SCHEDULE_REQUIRED: registration needs its configured opening and closing times'
      using errcode = 'P0001';
  end if;
  if clock_timestamp() < v_opens then
    raise exception 'CV_REGISTRATION_NOT_OPEN: registration has not opened yet'
      using errcode = 'P0001';
  end if;
  if not community_voting_deadline_open(v_cutoff, clock_timestamp()) then
    raise exception 'CV_CUTOFF_PASSED: registration has ended'
      using errcode = 'P0001';
  end if;

  v_name := btrim(coalesce(p_public_name, ''));
  if char_length(v_name) < 2 or char_length(v_name) > 40 or v_name ~ '[[:cntrl:]]' then
    raise exception 'CV_INVALID_REQUEST: the public name must be 2 to 40 characters'
      using errcode = 'P0001';
  end if;
  if p_adult_confirmed is distinct from true then
    raise exception 'CV_CONSENT_REQUIRED: the person must confirm being of legal age and accept the requirements'
      using errcode = 'P0001';
  end if;
  if p_requirements_version is null or p_requirements_version !~ '^[A-Za-z0-9._-]{1,64}$' or p_requirements_sha256 is null or p_requirements_sha256 !~ '^[0-9a-f]{64}$'
     or p_delivery_version is null or p_delivery_version !~ '^[A-Za-z0-9._-]{1,64}$' or p_delivery_sha256 is null or p_delivery_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'CV_INVALID_REQUEST: a consent version or statement digest is malformed'
      using errcode = 'P0001';
  end if;
  if p_whatsapp is null or p_whatsapp !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'CV_INVALID_REQUEST: the WhatsApp number must have its country code'
      using errcode = 'P0001';
  end if;
  if p_whatsapp_confirmed is distinct from true then
    raise exception 'CV_CONSENT_REQUIRED: the person must confirm that the WhatsApp number is theirs'
      using errcode = 'P0001';
  end if;
  if p_delivery_authorized is distinct from true then
    raise exception 'CV_CONSENT_REQUIRED: the person must authorize the delivery by WhatsApp'
      using errcode = 'P0001';
  end if;

  v_kind := community_voting_category_kind(p_instance_id);
  -- A configured contest records only the texts of a configured contest: their versions live in their own namespace, so the historical texts can never be
  -- recorded as accepted for it (a legacy contest is untouched).
  if exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest)
     and (p_requirements_version not like 'configured-%' or p_delivery_version not like 'configured-%') then
    raise exception 'CV_INVALID_REQUEST: the texts shown are not the texts of a configured contest'
      using errcode = 'P0001';
  end if;

  -- the entry (the number of its ballot position and its public code are drawn by the pilot's own helper and the candidacy trigger); a
  -- self-registered entry has no claim credential: the one the helper draws is erased at once
  select * into v_row from community_voting_create_entry_row(p_instance_id, v_kind, null, 1);
  perform set_config('urbano.community_voting_round_op', p_instance_id::text, true);
  update community_voting_entries set claim_code_hash = null where community_voting_entries.entry_id = v_row.entry_id;

  -- ONE candidacy per person, by the database: the identity row is written NOW (not only at the station), so the same person cannot register
  -- twice, nor in two categories, nor as a member and as a contestant
  begin
    insert into community_voting_contest_identities (contest_id, gaming_member_id, instance_id, entry_id, role)
    values (v_contest, v_binding.gaming_member_id, p_instance_id, v_row.entry_id, case v_kind when 'GROUP' then 'REPRESENTATIVE' else 'INDIVIDUAL' end);
  exception when unique_violation then
    raise exception 'CV_ALREADY_CANDIDATE: this person already belongs to a candidacy of the contest; a person takes part once, in one category'
      using errcode = 'P0001';
  end;

  perform set_config('urbano.community_voting_candidacy_name', v_row.entry_id::text, true);
  update community_voting_candidacies set public_name = v_name where community_voting_candidacies.entry_id = v_row.entry_id returning community_voting_candidacies.public_code into v_code;
  perform set_config('urbano.community_voting_candidacy_name', '', true);

  perform set_config('urbano.community_voting_registration', v_row.entry_id::text, true);
  insert into community_voting_registrations (
    entry_id, instance_id, contest_id, registrant_gaming_member_id, registrant_binding_id,
    adult_confirmed, requirements_version, requirements_sha256,
    whatsapp_e164, whatsapp_confirmed_at, delivery_version, delivery_sha256, delivery_authorized_at
  )
  values (
    v_row.entry_id, p_instance_id, v_contest, v_binding.gaming_member_id, v_binding.binding_id,
    true, p_requirements_version, p_requirements_sha256,
    p_whatsapp, now(), p_delivery_version, p_delivery_sha256, now()
  );
  perform set_config('urbano.community_voting_registration', '', true);
  perform set_config('urbano.community_voting_round_op', '', true);

  return query select v_row.entry_id, v_category, v_code, v_name, v_kind;
end;
$$;

-- =====================================================================================================================================================
-- PART B — the operations of a configured contest
-- =====================================================================================================================================================

-- A fixed UTC rendering for the JSON this module returns (milliseconds, trailing Z): the same text whatever the session time zone is.
create function community_voting_iso(p_ts timestamptz)
returns text
language sql
immutable
security invoker
set search_path = public
as $$
  select to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
$$;

-- ---------------------------------------------------------------------------------------
-- The definition of a configured contest, as one JSON value (the server needs the same facts in several places)
--   p_operator = false  the public contract: name, zone, categories (key, position, name, kind, prompt), the effective schedule, whether registration opened
--   p_operator = true   adds what only the operator needs: each category's round, purpose, completeness, what is missing, the freeze and the deletion date
-- Returns null for a contest that is not configured (the caller owns the legacy meaning).
-- ---------------------------------------------------------------------------------------
create function community_voting_contest_definition_json(p_contest_id uuid, p_operator boolean)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_cfg community_voting_contest_configs%rowtype;
  v_missing text[];
  v_categories jsonb;
  v_schedule jsonb;
  v_opened boolean;
  v_result jsonb;
begin
  select * into v_cfg from community_voting_contest_configs k where k.contest_id = p_contest_id;
  if not found then
    return null;
  end if;

  v_missing := community_voting_contest_missing(p_contest_id);

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'categoryKey', d.category_key, 'position', d.position, 'displayName', d.display_name, 'kind', d.kind, 'prompt', d.prompt
           ) || case when p_operator then jsonb_build_object('instanceId', cr.instance_id) else '{}'::jsonb end
           order by d.position), '[]'::jsonb)
    into v_categories
  from community_voting_contest_categories d
  left join community_voting_category_rounds cr on cr.contest_id = d.contest_id and cr.category_key = d.category_key
  where d.contest_id = p_contest_id;

  -- The effective schedule is the one of the first category that has a round (a complete contest has the same one in all of them).
  select jsonb_build_object(
           'registrationOpensAt', community_voting_iso(s.registration_opens_at),
           'contestantCutoffAt', community_voting_iso(s.contestant_cutoff_at),
           'votingOpensAt', community_voting_iso(s.voting_opens_at),
           'votingClosesAt', community_voting_iso(s.voting_closes_at),
           'status', s.status)
    into v_schedule
  from community_voting_contest_categories d
  join community_voting_category_rounds cr on cr.contest_id = d.contest_id and cr.category_key = d.category_key
  join community_voting_schedules s on s.instance_id = cr.instance_id
  where d.contest_id = p_contest_id
  order by d.position
  limit 1;

  v_opened := exists (select 1 from community_voting_registration_openings o where o.contest_id = p_contest_id);

  v_result := jsonb_build_object(
    'contestId', p_contest_id,
    'legacy', false,
    'name', v_cfg.name,
    'timeZone', v_cfg.time_zone,
    'entryMedia', v_cfg.entry_media_kind,
    'categories', v_categories,
    'schedule', v_schedule,
    'registrationOpened', v_opened
  );

  if p_operator then
    v_result := v_result || jsonb_build_object(
      'purpose', (select c.purpose from community_voting_contests c where c.contest_id = p_contest_id),
      'complete', cardinality(v_missing) = 0,
      'missing', to_jsonb(v_missing),
      'frozen', community_voting_contest_frozen(p_contest_id),
      'retentionDueAt', community_voting_iso(community_voting_retention_due(p_contest_id)),
      'scheduleUniform', not ('SCHEDULE_NOT_UNIFORM' = any (v_missing))
    );
  end if;
  return v_result;
end;
$$;

-- The public read (by contest id). Nothing operator-only, and nothing at all for a contest that is not configured.
create function read_community_voting_contest_definition(p_contest_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select community_voting_contest_definition_json(p_contest_id, false);
$$;

-- The operator's read: the same authority proof as every operator operation (host token of THIS Session and the contest's designated operator), no
-- Session lock (a read), and for a legacy contest only the fact that it is legacy, so the caller can answer with the legacy definition.
create function read_community_voting_operator_contest(p_instance_id uuid, p_host_token text, p_operator_member_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_contest uuid;
  v_result jsonb;
begin
  perform 1 from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, false);
  perform community_voting_require_category_round(p_instance_id);
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = p_instance_id;
  v_result := community_voting_contest_definition_json(v_contest, true);
  if v_result is null then
    return jsonb_build_object('contestId', v_contest, 'legacy', true);
  end if;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------------------
-- Input validation shared by the two writers of the configuration
-- ---------------------------------------------------------------------------------------

create function community_voting_validate_config_text(p_value text, p_min integer, p_max integer)
returns boolean
language sql
immutable
security invoker
set search_path = public
as $$
  select p_value is not null and p_value = btrim(p_value) and char_length(p_value) between p_min and p_max and p_value !~ '[[:cntrl:]]';
$$;

-- ---------------------------------------------------------------------------------------
-- Registration of a category round of a CONFIGURED contest
-- ---------------------------------------------------------------------------------------
-- The first call (no contest id, a configuration, the position of the category this round is for) creates the contest, its configuration and ALL its
-- category definitions -- with server-generated keys -- and registers the round of that position. Every later call carries the contest id and the key
-- of the category. The round itself is registered by the existing registration (host token, designated operator, exact VOTING capability set, "before
-- any participant", one Instance per Session), which this function calls after the definitions exist; a refusal there rolls the whole call back.

create function register_community_voting_configured_category_atomically(
  p_session_id uuid,
  p_host_token text,
  p_operator_member_id uuid,
  p_rule_version integer,
  p_contest_id uuid,
  p_category_key text,
  p_purpose text,
  p_config jsonb,
  p_category_position integer
)
returns table (
  instance_id uuid,
  session_id uuid,
  contest_id uuid,
  category_key text,
  rule_version integer,
  created_at timestamptz,
  definition jsonb
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_contest uuid;
  v_key text;
  v_name text;
  v_zone text;
  v_categories jsonb;
  v_count integer;
  v_item jsonb;
  v_i integer;
  v_kind text;
  v_prompt text;
  v_display text;
  v_keys text[] := '{}';
  v_new_key text;
  v_round record;
  v_media text := 'PHOTO';
begin
  if p_purpose is null or p_purpose not in ('LIVE', 'REHEARSAL') then
    raise exception 'CV_INVALID_REQUEST: unknown contest purpose'
      using errcode = 'P0001';
  end if;
  if p_operator_member_id is null then
    raise exception 'CV_OPERATOR_REQUIRED: an operator identity is required to create a contest'
      using errcode = 'P0001';
  end if;

  if p_config is not null then
    -- FIRST call: creates the contest. It must not name a contest or a key, and it must say which of the defined categories this round is for.
    if p_contest_id is not null or p_category_key is not null then
      raise exception 'CV_INVALID_REQUEST: the first call of a configured contest carries its configuration, not a contest or a category key'
        using errcode = 'P0001';
    end if;
    if jsonb_typeof(p_config) <> 'object' then
      raise exception 'CV_CONFIG_INVALID: the contest configuration must be an object'
        using errcode = 'P0001';
    end if;
    v_name := p_config ->> 'name';
    v_zone := p_config ->> 'timeZone';
    v_categories := p_config -> 'categories';
    -- What the entries are made of: absent means PHOTO; present, it is exactly the text PHOTO or PERFORMANCE (a JSON null, a number or a list is refused).
    if p_config ? 'entryMedia' then
      if jsonb_typeof(p_config -> 'entryMedia') <> 'string' or (p_config ->> 'entryMedia') not in ('PHOTO', 'PERFORMANCE') then
        raise exception 'CV_CONFIG_INVALID: entryMedia is PHOTO or PERFORMANCE'
          using errcode = 'P0001';
      end if;
      v_media := p_config ->> 'entryMedia';
    end if;
    if not community_voting_validate_config_text(v_name, 3, 80) then
      raise exception 'CV_CONFIG_INVALID: the contest name must be 3 to 80 characters, trimmed, without control characters'
        using errcode = 'P0001';
    end if;
    if v_zone is null or v_zone !~ '^[A-Za-z][A-Za-z0-9_+./-]{0,63}$' or not exists (select 1 from pg_timezone_names z where z.name = v_zone) then
      raise exception 'CV_ZONE_UNSUPPORTED: this time zone is not supported'
        using errcode = 'P0001';
    end if;
    if v_categories is null or jsonb_typeof(v_categories) <> 'array' then
      raise exception 'CV_CONFIG_INVALID: the categories must be a list'
        using errcode = 'P0001';
    end if;
    v_count := jsonb_array_length(v_categories);
    if v_count < 2 or v_count > 8 then
      raise exception 'CV_CONFIG_INVALID: a contest has from 2 to 8 categories'
        using errcode = 'P0001';
    end if;
    if p_category_position is null or p_category_position < 1 or p_category_position > v_count then
      raise exception 'CV_CONFIG_INVALID: the category position is outside the list'
        using errcode = 'P0001';
    end if;
    for v_i in 0 .. v_count - 1 loop
      v_item := v_categories -> v_i;
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'CV_CONFIG_INVALID: every category must be an object'
          using errcode = 'P0001';
      end if;
      v_display := v_item ->> 'displayName';
      v_kind := v_item ->> 'kind';
      v_prompt := v_item ->> 'prompt';
      if not community_voting_validate_config_text(v_display, 1, 60) then
        raise exception 'CV_CONFIG_INVALID: a category name must be 1 to 60 characters, trimmed, without control characters'
          using errcode = 'P0001';
      end if;
      if v_kind is null or v_kind not in ('INDIVIDUAL', 'GROUP') then
        raise exception 'CV_CONFIG_INVALID: a category is INDIVIDUAL or GROUP'
          using errcode = 'P0001';
      end if;
      if v_prompt is not null and not community_voting_validate_config_text(v_prompt, 1, 200) then
        raise exception 'CV_CONFIG_INVALID: a category prompt must be 1 to 200 characters, trimmed, without control characters'
          using errcode = 'P0001';
      end if;
    end loop;
    if (select count(distinct lower(c ->> 'displayName')) from jsonb_array_elements(v_categories) c) <> v_count then
      raise exception 'CV_CONFIG_INVALID: two categories of a contest cannot share a name'
        using errcode = 'P0001';
    end if;

    -- The contest, its configuration and its definitions are written together, through the marker the table guards require.
    perform set_config('urbano.contest_purpose', p_purpose, true);
    insert into community_voting_contests (operator_gaming_member_id) values (p_operator_member_id)
    returning community_voting_contests.contest_id into v_contest;
    perform set_config('urbano.contest_purpose', '', true);

    perform set_config('urbano.community_voting_contest_config', v_contest::text, true);
    insert into community_voting_contest_configs (contest_id, name, time_zone, entry_media_kind, updated_by_member_id)
    values (v_contest, v_name, v_zone, v_media, p_operator_member_id);
    for v_i in 0 .. v_count - 1 loop
      v_item := v_categories -> v_i;
      loop
        v_new_key := 'CAT_' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
        exit when not (v_new_key = any (v_keys));
      end loop;
      v_keys := v_keys || v_new_key;
      insert into community_voting_contest_categories (contest_id, category_key, position, display_name, kind, prompt)
      values (v_contest, v_new_key, v_i + 1, v_item ->> 'displayName', v_item ->> 'kind', v_item ->> 'prompt');
    end loop;
    perform set_config('urbano.community_voting_contest_config', '', true);

    v_key := v_keys[p_category_position];
  else
    -- LATER call: the contest exists and is configured, and the key is one of its definitions.
    if p_contest_id is null or p_category_key is null or p_category_position is not null then
      raise exception 'CV_INVALID_REQUEST: a later call names the contest and the category key'
        using errcode = 'P0001';
    end if;
    if not exists (select 1 from community_voting_contest_configs k where k.contest_id = p_contest_id) then
      raise exception 'CV_INVALID_REQUEST: this contest is not a configured contest'
        using errcode = 'P0001';
    end if;
    if exists (select 1 from community_voting_contests c where c.contest_id = p_contest_id and c.purpose <> p_purpose) then
      raise exception 'CV_INVALID_REQUEST: cannot mix rehearsal and live categories'
        using errcode = 'P0001';
    end if;
    v_contest := p_contest_id;
    v_key := p_category_key;
  end if;

  perform set_config('urbano.contest_purpose', p_purpose, true);
  select * into v_round
  from register_community_voting_category_round_atomically(p_session_id, p_host_token, p_operator_member_id, p_rule_version, v_contest, v_key);
  perform set_config('urbano.contest_purpose', '', true);

  return query
    select v_round.instance_id, v_round.session_id, v_round.contest_id, v_round.category_key, v_round.rule_version, v_round.created_at,
           community_voting_contest_definition_json(v_contest, true);
end;
$$;

-- ---------------------------------------------------------------------------------------
-- Editing the draft: the shown name of the contest and of its categories, their prompts, and the time zone. NOTHING ELSE: the set of categories, their
-- kinds, their positions and their keys are fixed when the contest is created (a different set is a different contest).
-- ---------------------------------------------------------------------------------------
create function save_community_voting_contest_config_atomically(
  p_instance_id uuid,
  p_host_token text,
  p_operator_member_id uuid,
  p_name text,
  p_time_zone text,
  p_categories jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_contest uuid;
  v_item jsonb;
  v_key text;
  v_display text;
  v_prompt text;
  v_changed jsonb := '[]'::jsonb;
begin
  perform 1 from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, false);
  perform community_voting_require_category_round(p_instance_id);
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = p_instance_id;
  if not exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest) then
    raise exception 'CV_WRONG_ROUND: a legacy contest has no editable configuration'
      using errcode = 'P0001';
  end if;

  -- Locks: the Sessions of every round (in order), then the contest, then the authority again with the Session held.
  perform 1 from sessions s where s.session_id in
    (select i.session_id from community_voting_instances i join community_voting_category_rounds cr using (instance_id) where cr.contest_id = v_contest)
    order by s.session_id for update;
  perform 1 from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, true);
  perform 1 from community_voting_contests c where c.contest_id = v_contest for update;

  if community_voting_contest_frozen(v_contest) then
    raise exception 'CV_CONTEST_FROZEN: registration has opened; the contest can no longer change'
      using errcode = 'P0001';
  end if;

  if p_name is not null and not community_voting_validate_config_text(p_name, 3, 80) then
    raise exception 'CV_CONFIG_INVALID: the contest name must be 3 to 80 characters, trimmed, without control characters'
      using errcode = 'P0001';
  end if;
  if p_time_zone is not null and (p_time_zone !~ '^[A-Za-z][A-Za-z0-9_+./-]{0,63}$' or not exists (select 1 from pg_timezone_names z where z.name = p_time_zone)) then
    raise exception 'CV_ZONE_UNSUPPORTED: this time zone is not supported'
      using errcode = 'P0001';
  end if;
  if p_categories is not null and jsonb_typeof(p_categories) <> 'array' then
    raise exception 'CV_CONFIG_INVALID: the categories must be a list'
      using errcode = 'P0001';
  end if;

  perform set_config('urbano.community_voting_contest_config', v_contest::text, true);

  if p_name is not null or p_time_zone is not null then
    update community_voting_contest_configs k
    set name = coalesce(p_name, k.name),
        time_zone = coalesce(p_time_zone, k.time_zone),
        updated_at = now(),
        updated_by_member_id = p_operator_member_id
    where k.contest_id = v_contest;
  end if;

  if p_categories is not null then
    for v_item in select * from jsonb_array_elements(p_categories) loop
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'CV_CONFIG_INVALID: every category must be an object'
          using errcode = 'P0001';
      end if;
      v_key := v_item ->> 'categoryKey';
      if v_key is null or not exists (select 1 from community_voting_contest_categories d where d.contest_id = v_contest and d.category_key = v_key) then
        raise exception 'CV_CONFIG_INVALID: this category is not defined for the contest'
          using errcode = 'P0001';
      end if;
      -- The kind, the position and the key cannot be sent: they never change.
      if v_item ? 'kind' or v_item ? 'position' then
        raise exception 'CV_CONFIG_INVALID: the kind and the position of a category cannot change'
          using errcode = 'P0001';
      end if;
      select d.display_name, d.prompt into v_display, v_prompt from community_voting_contest_categories d where d.contest_id = v_contest and d.category_key = v_key;
      if v_item ? 'displayName' then
        v_display := v_item ->> 'displayName';
        if not community_voting_validate_config_text(v_display, 1, 60) then
          raise exception 'CV_CONFIG_INVALID: a category name must be 1 to 60 characters, trimmed, without control characters'
            using errcode = 'P0001';
        end if;
      end if;
      if v_item ? 'prompt' then
        v_prompt := v_item ->> 'prompt';
        if v_prompt is not null and not community_voting_validate_config_text(v_prompt, 1, 200) then
          raise exception 'CV_CONFIG_INVALID: a category prompt must be 1 to 200 characters, trimmed, without control characters'
            using errcode = 'P0001';
        end if;
      end if;
      begin
        update community_voting_contest_categories d set display_name = v_display, prompt = v_prompt
        where d.contest_id = v_contest and d.category_key = v_key;
      exception when unique_violation then
        raise exception 'CV_CONFIG_INVALID: two categories of a contest cannot share a name'
          using errcode = 'P0001';
      end;
      v_changed := v_changed || to_jsonb(v_key);
    end loop;
  end if;

  perform set_config('urbano.community_voting_contest_config', '', true);

  perform community_voting_log_operator_action(
    p_instance_id, p_operator_member_id, 'CONFIGURE_CONTEST', null,
    jsonb_build_object('name', p_name is not null, 'timeZone', p_time_zone is not null, 'categories', v_changed)
  );

  return community_voting_contest_definition_json(v_contest, true);
end;
$$;

-- ---------------------------------------------------------------------------------------
-- The schedule of a configured contest: one schedule for ALL its categories, written together, before registration opens
-- ---------------------------------------------------------------------------------------
-- Saving a schedule opens nothing (registration and Voting open only by their own explicit acts) and never accepts a missing instant: the four are
-- required, so retention can always be computed. The instants arrive already converted (the server turns local dates and the contest's zone into
-- instants and refuses a time that does not exist or is ambiguous; the database only sees instants). It also receives the zone they were converted with
-- and refuses them unless it is still the contest's zone, checked under the contest lock the configuration writer takes too.
create function save_community_voting_contest_schedule_atomically(
  p_instance_id uuid,
  p_host_token text,
  p_operator_member_id uuid,
  p_registration_opens_at timestamptz,
  p_contestant_cutoff_at timestamptz,
  p_voting_opens_at timestamptz,
  p_voting_closes_at timestamptz,
  p_status text,
  p_expected_time_zone text
)
returns table (
  registration_opens_at timestamptz,
  contestant_cutoff_at timestamptz,
  voting_opens_at timestamptz,
  voting_closes_at timestamptz,
  status text,
  updated_at timestamptz,
  retention_due_at timestamptz
)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_contest uuid;
  v_updated timestamptz := now();
begin
  perform 1 from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, false);
  perform community_voting_require_category_round(p_instance_id);
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = p_instance_id;
  if not exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest) then
    raise exception 'CV_WRONG_ROUND: a legacy contest keeps its schedule per category'
      using errcode = 'P0001';
  end if;

  -- Locks: the Sessions of every round (in order), the authority again with the Session held, the contest, then every schedule in a fixed order (the
  -- same order the scheduled erasure uses).
  perform 1 from sessions s where s.session_id in
    (select i.session_id from community_voting_instances i join community_voting_category_rounds cr using (instance_id) where cr.contest_id = v_contest)
    order by s.session_id for update;
  perform 1 from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, true);
  perform 1 from community_voting_contests c where c.contest_id = v_contest for update;
  perform 1 from community_voting_schedules sc join community_voting_category_rounds cr using (instance_id)
    where cr.contest_id = v_contest order by sc.instance_id for update of sc;

  -- Voting already opened in some category: the code the per-category writer has always used.
  if exists (
    select 1 from community_voting_category_rounds cr
    join community_voting_instances i on i.instance_id = cr.instance_id
    join interaction_instances ii on ii.session_id = i.session_id
    where cr.contest_id = v_contest
  ) then
    raise exception 'CV_PREPARATION_CLOSED: Voting has opened; the schedule can no longer change'
      using errcode = 'P0001';
  end if;
  if community_voting_contest_frozen(v_contest) then
    raise exception 'CV_CONTEST_FROZEN: registration has opened; the schedule can no longer change'
      using errcode = 'P0001';
  end if;
  if p_expected_time_zone is distinct from (select k.time_zone from community_voting_contest_configs k where k.contest_id = v_contest) then
    raise exception 'CV_TIME_ZONE_CHANGED: these times were not converted with the contest''s current time zone; review the schedule again'
      using errcode = 'P0001';
  end if;

  if p_status is null or p_status not in ('TENTATIVE', 'CONFIRMED') then
    raise exception 'CV_INVALID_REQUEST: the schedule status must be TENTATIVE or CONFIRMED'
      using errcode = 'P0001';
  end if;
  if p_registration_opens_at is null or p_contestant_cutoff_at is null or p_voting_opens_at is null or p_voting_closes_at is null then
    raise exception 'CV_SCHEDULE_INVALID: all four times are required: registration, cutoff, voting opening and voting closing'
      using errcode = 'P0001';
  end if;
  if p_registration_opens_at > p_contestant_cutoff_at or p_contestant_cutoff_at > p_voting_opens_at
     or p_voting_opens_at >= p_voting_closes_at or p_contestant_cutoff_at >= p_voting_closes_at then
    raise exception 'CV_SCHEDULE_INVALID: registration, cutoff, opening and closing must be in that order, and the opening must precede the closing'
      using errcode = 'P0001';
  end if;

  perform set_config('urbano.community_voting_contest_schedule', v_contest::text, true);
  update community_voting_schedules sc
  set registration_opens_at = p_registration_opens_at,
      contestant_cutoff_at = p_contestant_cutoff_at,
      voting_opens_at = p_voting_opens_at,
      voting_closes_at = p_voting_closes_at,
      status = p_status,
      updated_at = v_updated,
      updated_by_member_id = p_operator_member_id
  where sc.instance_id in (select cr.instance_id from community_voting_category_rounds cr where cr.contest_id = v_contest);
  perform set_config('urbano.community_voting_contest_schedule', '', true);

  perform community_voting_log_operator_action(
    p_instance_id, p_operator_member_id, 'SAVE_CONTEST_SCHEDULE', null,
    jsonb_build_object('status', p_status, 'registrationOpens', p_registration_opens_at, 'cutoff', p_contestant_cutoff_at,
                       'opens', p_voting_opens_at, 'closes', p_voting_closes_at)
  );

  return query
    select p_registration_opens_at, p_contestant_cutoff_at, p_voting_opens_at, p_voting_closes_at, p_status, v_updated,
           community_voting_retention_due(v_contest);
end;
$$;

-- ---------------------------------------------------------------------------------------
-- Opening registration. The legacy branch is the existing definition word for word; the configured branch asks for a COMPLETE contest instead of
-- "four rounds", and the window and "Voting not started" checks are the same.
-- ---------------------------------------------------------------------------------------
create or replace function open_community_voting_registration_atomically(p_instance_id uuid,p_host_token text,p_operator_member_id uuid)
returns table(contest_id uuid,opened_at timestamptz)
language plpgsql security invoker set search_path=public as $$
declare v_contest uuid; v_now timestamptz; v_configured boolean;
begin
  perform 1 from community_voting_authorize_operator(p_instance_id,p_host_token,p_operator_member_id,false);
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id=p_instance_id;
  v_configured := v_contest is not null and exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest);
  if v_contest is null or (not v_configured and (select count(*) from community_voting_category_rounds cr where cr.contest_id=v_contest)<>4) then
    raise exception 'CV_INVALID_REQUEST: all four categories must exist before registration opens' using errcode='P0001';
  end if;
  -- Same Session-first order as registration, with deterministic order across the four categories.
  perform 1 from sessions s where s.session_id in
    (select i.session_id from community_voting_instances i join community_voting_category_rounds cr using(instance_id) where cr.contest_id=v_contest)
    order by s.session_id for update;
  perform 1 from community_voting_authorize_operator(p_instance_id,p_host_token,p_operator_member_id,true);
  perform 1 from community_voting_contests c where c.contest_id=v_contest for update;
  -- An exact retry only reports the already applied opening; it never creates a second opening.
  if exists(select 1 from community_voting_registration_openings o where o.contest_id=v_contest) then
    return query select o.contest_id,o.opened_at from community_voting_registration_openings o where o.contest_id=v_contest;
    return;
  end if;
  v_now:=clock_timestamp();
  if v_configured then
    -- A configured contest opens only when it is complete (configuration, 2 to 8 categories, one round each, one four-instant schedule for all).
    perform 1 from community_voting_schedules sc join community_voting_category_rounds cr using(instance_id)
      where cr.contest_id=v_contest order by sc.instance_id for update of sc;
    if cardinality(community_voting_contest_missing(v_contest)) > 0 then
      raise exception 'CV_CONTEST_INCOMPLETE: the contest is not complete; finish its configuration and schedule before opening registration' using errcode='P0001';
    end if;
  elsif exists(select 1 from community_voting_category_rounds cr left join community_voting_schedules sc using(instance_id)
    where cr.contest_id=v_contest and (sc.registration_opens_at is null or sc.contestant_cutoff_at is null or sc.voting_closes_at is null)) then
    raise exception 'CV_SCHEDULE_REQUIRED: configure all four category schedules' using errcode='P0001';
  end if;
  if exists(select 1 from community_voting_category_rounds cr join community_voting_schedules sc using(instance_id)
    where cr.contest_id=v_contest and (v_now<sc.registration_opens_at or v_now>=sc.contestant_cutoff_at)) then
    raise exception 'CV_REGISTRATION_NOT_OPEN: outside the configured registration window' using errcode='P0001';
  end if;
  if exists(select 1 from community_voting_category_rounds cr join community_voting_instances i using(instance_id)
    join interaction_instances ii on ii.session_id=i.session_id where cr.contest_id=v_contest) then
    raise exception 'CV_PREPARATION_CLOSED: Voting has already started' using errcode='P0001';
  end if;
  perform set_config('urbano.registration_open',v_contest::text,true);
  insert into community_voting_registration_openings(contest_id,operator_gaming_member_id) values(v_contest,p_operator_member_id);
  perform set_config('urbano.registration_open','',true);
  return query select o.contest_id,o.opened_at from community_voting_registration_openings o where o.contest_id=v_contest;
end; $$;

-- ---------------------------------------------------------------------------------------
-- Access: every new function and trigger function is for service_role ONLY (revoked from PUBLIC, anon and authenticated, then granted to
-- service_role explicitly, as the retention migration does).
-- ---------------------------------------------------------------------------------------
revoke all on function community_voting_configured_retention() from public, anon, authenticated;
revoke all on function community_voting_contest_is_configured(uuid) from public, anon, authenticated;
revoke all on function community_voting_category_kind(uuid) from public, anon, authenticated;
revoke all on function community_voting_contest_frozen(uuid) from public, anon, authenticated;
revoke all on function community_voting_contest_missing(uuid) from public, anon, authenticated;
revoke all on function community_voting_guard_contest_config() from public, anon, authenticated;
revoke all on function community_voting_guard_contest_categories() from public, anon, authenticated;
revoke all on function community_voting_guard_category_round_key() from public, anon, authenticated;
revoke all on function community_voting_guard_configured_schedule() from public, anon, authenticated;
revoke all on function community_voting_configured_capture_gate() from public, anon, authenticated;
revoke all on function community_voting_new_public_code(text) from public, anon, authenticated;
revoke all on function community_voting_iso(timestamptz) from public, anon, authenticated;
revoke all on function community_voting_contest_definition_json(uuid, boolean) from public, anon, authenticated;
revoke all on function read_community_voting_contest_definition(uuid) from public, anon, authenticated;
revoke all on function read_community_voting_operator_contest(uuid, text, uuid) from public, anon, authenticated;
revoke all on function community_voting_validate_config_text(text, integer, integer) from public, anon, authenticated;
revoke all on function register_community_voting_configured_category_atomically(uuid, text, uuid, integer, uuid, text, text, jsonb, integer) from public, anon, authenticated;
revoke all on function save_community_voting_contest_config_atomically(uuid, text, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function save_community_voting_contest_schedule_atomically(uuid, text, uuid, timestamptz, timestamptz, timestamptz, timestamptz, text, text) from public, anon, authenticated;

grant execute on function community_voting_configured_retention() to service_role;
grant execute on function community_voting_contest_is_configured(uuid) to service_role;
grant execute on function community_voting_category_kind(uuid) to service_role;
grant execute on function community_voting_contest_frozen(uuid) to service_role;
grant execute on function community_voting_contest_missing(uuid) to service_role;
grant execute on function community_voting_guard_contest_config() to service_role;
grant execute on function community_voting_guard_contest_categories() to service_role;
grant execute on function community_voting_guard_category_round_key() to service_role;
grant execute on function community_voting_guard_configured_schedule() to service_role;
grant execute on function community_voting_configured_capture_gate() to service_role;
grant execute on function community_voting_new_public_code(text) to service_role;
grant execute on function community_voting_iso(timestamptz) to service_role;
grant execute on function community_voting_contest_definition_json(uuid, boolean) to service_role;
grant execute on function read_community_voting_contest_definition(uuid) to service_role;
grant execute on function read_community_voting_operator_contest(uuid, text, uuid) to service_role;
grant execute on function community_voting_validate_config_text(text, integer, integer) to service_role;
grant execute on function register_community_voting_configured_category_atomically(uuid, text, uuid, integer, uuid, text, text, jsonb, integer) to service_role;
grant execute on function save_community_voting_contest_config_atomically(uuid, text, uuid, text, text, jsonb) to service_role;
grant execute on function save_community_voting_contest_schedule_atomically(uuid, text, uuid, timestamptz, timestamptz, timestamptz, timestamptz, text, text) to service_role;

commit;
