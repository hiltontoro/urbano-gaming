-- Migration: 20261208170000_party_rooms_and_papelitos_matches
-- URBANO Papelitos S2 (ADR-038, Product/Papelitos_Minigame.md).
--
-- A Party Room is a persistent, host-owned group under one Room Registry
-- code; a Papelitos match is one independent game that runs inside it.
-- The room's members are rows; a match is ONE jsonb document, because the
-- game rules live in exactly one place (lib/papelitos/match.ts) and are
-- never re-implemented in SQL. What the database guarantees instead:
--   * who may see anything: server-only access, from the first instant;
--   * one active match per room, one winner per race (version compare-and-swap);
--   * the room code is globally unique and non-reusable (Room Registry);
--   * the secret texts cannot outlive the match (SL-5, SL-6) — a check
--     constraint refuses a finished/cancelled match that still carries
--     slip text, and a scheduled job cancels and wipes abandoned matches;
--   * nothing is kept as history (PR-8): only the last result survives, so it
--     can be shown; starting another match, ending the session or leaving
--     the room idle for a day erases it. The room code stays issued and is
--     never reused: a closed room remains as a bare row holding only its code.
--
-- Containment (same pattern as Pulse, UG-CR-GATE-058): row level security
-- with no policies, every client role revoked, service_role granted, and
-- every function's EXECUTE revoked from public/anon/authenticated and
-- granted to service_role — all in THIS migration, so there is no window
-- where a table or function is reachable by a client role.
--
-- This migration changes `rooms` (a new nullable column and a wider
-- exactly-one-runtime check) and nothing else that already exists. It does
-- not touch create_session_atomically or any other Session function, so it
-- is compatible with the Session-core hardening migration in the Trivia
-- lane (20261201181507) whichever lands first.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.party_rooms (
  party_room_id  uuid primary key default gen_random_uuid(),
  room_code      text not null,
  status         text not null default 'OPEN',
  host_member_id uuid null,
  created_at     timestamptz not null default now(),
  closed_at      timestamptz null,

  constraint party_rooms_status_check check (status in ('OPEN', 'CLOSED')),
  constraint party_rooms_closed_at_check check ((status = 'CLOSED') = (closed_at is not null))
);

create unique index party_rooms_room_code_unique on public.party_rooms (room_code);

create table public.party_members (
  party_member_id  uuid primary key default gen_random_uuid(),
  party_room_id    uuid not null references public.party_rooms (party_room_id) on delete cascade,
  display_name     text not null,
  -- Computed by the application (the same function the in-memory model uses)
  -- so both always agree on what "the same name" means.
  display_name_key text not null,
  -- null for a guest. An account that is later deleted leaves a guest-like seat.
  gaming_member_id uuid null references public.gaming_members (gaming_member_id) on delete set null,
  -- SHA-256 of the member's opaque token; the token itself is never stored.
  token_hash       text not null,
  joined_at        timestamptz not null default now(),
  removed_at       timestamptz null,
  -- PR-6: a one-time code the host asked for, so this seat can move to a new
  -- device. Only its SHA-256 is kept; it expires, and claiming it clears it.
  recovery_hash       text null,
  recovery_expires_at timestamptz null,

  constraint party_members_display_name_length_check
    check (char_length(display_name) between 1 and 40),
  constraint party_members_display_name_key_length_check
    check (char_length(display_name_key) between 1 and 160),
  constraint party_members_token_hash_length_check
    check (char_length(token_hash) between 32 and 128),
  constraint party_members_recovery_pair_check
    check ((recovery_hash is null) = (recovery_expires_at is null)),
  constraint party_members_recovery_hash_length_check
    check (recovery_hash is null or char_length(recovery_hash) between 32 and 128)
);

-- PR-2: a name is unique inside the room among people who are still in it.
create unique index party_members_active_name_unique
  on public.party_members (party_room_id, display_name_key) where removed_at is null;
-- One seat per account per room.
create unique index party_members_active_account_unique
  on public.party_members (party_room_id, gaming_member_id)
  where removed_at is null and gaming_member_id is not null;
create unique index party_members_token_hash_unique on public.party_members (token_hash);
create unique index party_members_recovery_hash_unique
  on public.party_members (recovery_hash) where recovery_hash is not null;
create index party_members_party_room_id_idx on public.party_members (party_room_id);

-- The room points at its host member; deferred because the room and its
-- first member are created in the same transaction.
alter table public.party_rooms
  add constraint party_rooms_host_member_fk
  foreign key (host_member_id) references public.party_members (party_member_id)
  deferrable initially deferred;

create table public.papelitos_matches (
  match_id       uuid primary key,
  party_room_id  uuid not null references public.party_rooms (party_room_id) on delete cascade,
  -- Mirrors state->>'status'; kept as a column for the one-active-match index.
  status         text not null,
  -- Compare-and-swap counter: every save names the version it was based on.
  version        integer not null default 1,
  state          jsonb not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint papelitos_matches_status_check
    check (status in ('SETUP', 'PLAYING', 'FINISHED', 'CANCELLED')),
  constraint papelitos_matches_state_is_object_check check (jsonb_typeof(state) = 'object'),
  constraint papelitos_matches_state_status_check check (state ->> 'status' = status),
  constraint papelitos_matches_state_id_check check (state ->> 'id' = match_id::text),
  constraint papelitos_matches_state_room_check check (state ->> 'roomId' = party_room_id::text),
  -- SL-6: texts are gone once the match is over.
  constraint papelitos_matches_no_texts_when_over_check
    check (status in ('SETUP', 'PLAYING')
           or (state -> 'slips' = '[]'::jsonb and state -> 'submissions' = '{}'::jsonb)),
  -- SL-5: before start there is no jar; after start nobody holds raw authorship.
  constraint papelitos_matches_no_jar_in_setup_check
    check (status <> 'SETUP' or state -> 'slips' = '[]'::jsonb),
  constraint papelitos_matches_no_authorship_when_playing_check
    check (status <> 'PLAYING' or state -> 'submissions' = '{}'::jsonb)
);

-- PR-7: at most one match in setup or playing per room.
create unique index papelitos_matches_one_active_per_room
  on public.papelitos_matches (party_room_id) where status in ('SETUP', 'PLAYING');
create index papelitos_matches_room_created_idx
  on public.papelitos_matches (party_room_id, created_at desc);
create index papelitos_matches_idle_idx
  on public.papelitos_matches (updated_at) where status in ('SETUP', 'PLAYING');

-- ---------------------------------------------------------------------------
-- Room Registry: a third runtime type beside Session and Poker Table
-- ---------------------------------------------------------------------------

alter table public.rooms
  add column party_room_id uuid null references public.party_rooms (party_room_id) on delete cascade;

alter table public.rooms
  drop constraint rooms_exactly_one_runtime,
  add constraint rooms_exactly_one_runtime
    check (num_nonnulls(session_id, poker_table_id, party_room_id) = 1);

create index rooms_party_room_id_idx on public.rooms (party_room_id) where party_room_id is not null;

-- ---------------------------------------------------------------------------
-- Containment: server-only, from the first instant
-- ---------------------------------------------------------------------------

alter table public.party_rooms enable row level security;
alter table public.party_members enable row level security;
alter table public.papelitos_matches enable row level security;

revoke all on table public.party_rooms, public.party_members, public.papelitos_matches
  from public, anon, authenticated;
grant select, insert, update, delete
  on table public.party_rooms, public.party_members, public.papelitos_matches
  to service_role;

-- ---------------------------------------------------------------------------
-- Commands. Each failure is a named exception the repository translates.
-- ---------------------------------------------------------------------------

-- Creates the room, its host member and its registry row in one transaction.
-- A code already issued to any runtime fails on rooms_room_code_unique and
-- leaves nothing behind.
create function public.create_party_room_atomically(
  p_party_room_id    uuid,
  p_room_code        text,
  p_member_id        uuid,
  p_display_name     text,
  p_display_name_key text,
  p_token_hash       text,
  p_gaming_member_id uuid
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into party_rooms (party_room_id, room_code, host_member_id)
  values (p_party_room_id, p_room_code, p_member_id);

  insert into party_members (
    party_member_id, party_room_id, display_name, display_name_key, gaming_member_id, token_hash
  )
  values (
    p_member_id, p_party_room_id, p_display_name, p_display_name_key, p_gaming_member_id, p_token_hash
  );

  insert into rooms (room_code, party_room_id) values (p_room_code, p_party_room_id);
end;
$$;

-- PR-2, PR-3. Order matters and mirrors the domain: closed room, then an
-- account that is already a seat re-enters (new device, token rotated, even
-- mid-game), then nobody new while a match is playing, then the name.
-- The room row is locked first so a join and a match start cannot interleave.
create function public.join_party_room_atomically(
  p_room_code        text,
  p_member_id        uuid,
  p_display_name     text,
  p_display_name_key text,
  p_token_hash       text,
  p_gaming_member_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room   party_rooms%rowtype;
  v_member uuid;
begin
  select * into v_room from party_rooms where room_code = p_room_code for update;
  if not found then
    raise exception 'PARTY_ROOM_NOT_FOUND';
  end if;
  if v_room.status <> 'OPEN' then
    raise exception 'PARTY_ROOM_CLOSED';
  end if;

  if p_gaming_member_id is not null then
    select party_member_id into v_member
    from party_members
    where party_room_id = v_room.party_room_id
      and gaming_member_id = p_gaming_member_id
      and removed_at is null;
    if found then
      -- The account came back by itself: a code the host asked for is moot (PR-6).
      update party_members
      set token_hash = p_token_hash, recovery_hash = null, recovery_expires_at = null
      where party_member_id = v_member;
      return jsonb_build_object(
        'partyRoomId', v_room.party_room_id, 'memberId', v_member, 'outcome', 'REJOINED');
    end if;
  end if;

  if exists (
    select 1 from papelitos_matches
    where party_room_id = v_room.party_room_id and status = 'PLAYING'
  ) then
    raise exception 'PARTY_MATCH_IN_PROGRESS';
  end if;

  if exists (
    select 1 from party_members
    where party_room_id = v_room.party_room_id
      and display_name_key = p_display_name_key
      and removed_at is null
  ) then
    raise exception 'PARTY_NAME_TAKEN';
  end if;

  -- The room row is locked above, so two last places cannot both be taken.
  if (
    select count(*) from party_members
    where party_room_id = v_room.party_room_id and removed_at is null
  ) >= 24 then
    raise exception 'PARTY_ROOM_FULL';
  end if;

  insert into party_members (
    party_member_id, party_room_id, display_name, display_name_key, gaming_member_id, token_hash
  )
  values (
    p_member_id, v_room.party_room_id, p_display_name, p_display_name_key, p_gaming_member_id, p_token_hash
  );

  return jsonb_build_object(
    'partyRoomId', v_room.party_room_id, 'memberId', p_member_id, 'outcome', 'JOINED');
end;
$$;

-- PR-6. The host asks for a one-time code so that a member's seat can move to a
-- new device. Asking again replaces the code, and nothing about the seat changes
-- until it is claimed. Returns when the code stops working.
create function public.issue_party_seat_recovery_atomically(
  p_party_room_id uuid,
  p_actor_member_id uuid,
  p_member_id uuid,
  p_recovery_hash text
)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room    party_rooms%rowtype;
  v_expires timestamptz := now() + interval '5 minutes';
begin
  select * into v_room from party_rooms where party_room_id = p_party_room_id for update;
  if not found then
    raise exception 'PARTY_ROOM_NOT_FOUND';
  end if;
  if v_room.host_member_id is distinct from p_actor_member_id then
    raise exception 'PARTY_NOT_HOST';
  end if;

  update party_members
  set recovery_hash = p_recovery_hash, recovery_expires_at = v_expires
  where party_member_id = p_member_id
    and party_room_id = p_party_room_id
    and removed_at is null;
  if not found then
    raise exception 'PARTY_UNKNOWN_MEMBER';
  end if;
  return v_expires;
end;
$$;

-- PR-6. A new device presents the code once: the seat takes a new token, so the
-- old device stops working, and the code is spent. Unknown, spent, replaced,
-- expired, removed and ended-session codes are all the same refusal.
create function public.claim_party_seat_atomically(
  p_recovery_hash text,
  p_token_hash text
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room_id uuid;
  v_member  uuid;
begin
  select party_room_id into v_room_id from party_members where recovery_hash = p_recovery_hash;
  if not found then
    raise exception 'PARTY_RECOVERY_INVALID';
  end if;
  -- Room first, like every command, so ending or removing cannot interleave.
  perform 1 from party_rooms where party_room_id = v_room_id and status = 'OPEN' for update;
  if not found then
    raise exception 'PARTY_RECOVERY_INVALID';
  end if;

  update party_members
  set token_hash = p_token_hash, recovery_hash = null, recovery_expires_at = null
  where recovery_hash = p_recovery_hash
    and party_room_id = v_room_id
    and removed_at is null
    and recovery_expires_at > now()
  returning party_member_id into v_member;
  if not found then
    raise exception 'PARTY_RECOVERY_INVALID';
  end if;
  return jsonb_build_object('partyRoomId', v_room_id, 'memberId', v_member);
end;
$$;

-- PR-4. Only the host, never while a match is playing, never the host, and
-- never a player of the match being set up.
create function public.remove_party_member_atomically(
  p_party_room_id uuid,
  p_actor_member_id uuid,
  p_member_id uuid
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room party_rooms%rowtype;
begin
  select * into v_room from party_rooms where party_room_id = p_party_room_id for update;
  if not found then
    raise exception 'PARTY_ROOM_NOT_FOUND';
  end if;
  if v_room.host_member_id is distinct from p_actor_member_id then
    raise exception 'PARTY_NOT_HOST';
  end if;
  if exists (
    select 1 from papelitos_matches where party_room_id = p_party_room_id and status = 'PLAYING'
  ) then
    raise exception 'PARTY_MATCH_IN_PROGRESS';
  end if;
  if p_member_id = v_room.host_member_id then
    raise exception 'PARTY_NOT_HOST';
  end if;
  -- A member who is still a player of the match being set up cannot vanish
  -- from the room underneath it: the service removes the player from the
  -- match first (the engine's own rule), then the seat.
  if exists (
    select 1 from papelitos_matches
    where party_room_id = p_party_room_id
      and status = 'SETUP'
      and state -> 'players' @> jsonb_build_array(jsonb_build_object('memberId', p_member_id))
  ) then
    raise exception 'PARTY_MATCH_ACTIVE';
  end if;

  update party_members
  set removed_at = now()
  where party_member_id = p_member_id
    and party_room_id = p_party_room_id
    and removed_at is null;
  if not found then
    raise exception 'PARTY_UNKNOWN_MEMBER';
  end if;
end;
$$;

-- PR-4. The current host hands the role to a member who is still in the room.
create function public.transfer_party_host_atomically(
  p_party_room_id uuid,
  p_actor_member_id uuid,
  p_new_host_member_id uuid
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room party_rooms%rowtype;
begin
  select * into v_room from party_rooms where party_room_id = p_party_room_id for update;
  if not found then
    raise exception 'PARTY_ROOM_NOT_FOUND';
  end if;
  if v_room.host_member_id is distinct from p_actor_member_id then
    raise exception 'PARTY_NOT_HOST';
  end if;
  if not exists (
    select 1 from party_members
    where party_member_id = p_new_host_member_id
      and party_room_id = p_party_room_id
      and removed_at is null
  ) then
    raise exception 'PARTY_UNKNOWN_MEMBER';
  end if;

  update party_rooms set host_member_id = p_new_host_member_id where party_room_id = p_party_room_id;

  -- PR-6: codes a host asked for stop working when the role moves.
  update party_members
  set recovery_hash = null, recovery_expires_at = null
  where party_room_id = p_party_room_id and recovery_hash is not null;

  -- The match's host is always the room's host (create_papelitos_match checks
  -- it at the start). Handing the room over hands the match over in the same
  -- transaction: one structural key, no game rule involved.
  update papelitos_matches
  set state = jsonb_set(state, '{hostMemberId}', to_jsonb(p_new_host_member_id::text)),
      version = version + 1,
      updated_at = now()
  where party_room_id = p_party_room_id and status in ('SETUP', 'PLAYING');
end;
$$;

-- PR-4, PR-8. The host ends the session at any time, even mid-game. Nothing is
-- kept: matches and members are erased and every token stops working. Only the
-- bare room row stays, so the code is never issued again. Ending twice is harmless.
create function public.close_party_room_atomically(
  p_party_room_id uuid,
  p_actor_member_id uuid
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room party_rooms%rowtype;
begin
  select * into v_room from party_rooms where party_room_id = p_party_room_id for update;
  if not found then
    raise exception 'PARTY_ROOM_NOT_FOUND';
  end if;
  if v_room.status = 'CLOSED' then
    return;
  end if;
  if v_room.host_member_id is distinct from p_actor_member_id then
    raise exception 'PARTY_NOT_HOST';
  end if;

  update party_rooms
  set status = 'CLOSED', closed_at = now(), host_member_id = null
  where party_room_id = p_party_room_id;
  delete from papelitos_matches where party_room_id = p_party_room_id;
  delete from party_members where party_room_id = p_party_room_id;
end;
$$;

-- PR-7. A new match starts in setup, belongs to the room's current host, and
-- only one can be active.
create function public.create_papelitos_match_atomically(
  p_match_id      uuid,
  p_party_room_id uuid,
  p_state         jsonb
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room party_rooms%rowtype;
begin
  select * into v_room from party_rooms where party_room_id = p_party_room_id for update;
  if not found then
    raise exception 'PARTY_ROOM_NOT_FOUND';
  end if;
  if v_room.status <> 'OPEN' then
    raise exception 'PARTY_ROOM_CLOSED';
  end if;
  if p_state ->> 'status' is distinct from 'SETUP' then
    raise exception 'PARTY_INVALID_MATCH_STATE';
  end if;
  if p_state ->> 'hostMemberId' is distinct from v_room.host_member_id::text then
    raise exception 'PARTY_NOT_HOST';
  end if;
  if exists (
    select 1 from papelitos_matches
    where party_room_id = p_party_room_id and status in ('SETUP', 'PLAYING')
  ) then
    raise exception 'PARTY_MATCH_ACTIVE';
  end if;

  -- Everyone playing is in the room.
  if exists (
    select 1 from jsonb_array_elements(p_state -> 'players') as p(player)
    where not exists (
      select 1 from party_members m
      where m.party_room_id = p_party_room_id
        and m.removed_at is null
        and m.party_member_id::text = p.player ->> 'memberId'
    )
  ) then
    raise exception 'PARTY_UNKNOWN_MEMBER';
  end if;

  -- PR-8: no history. The last result stayed only so it could be shown;
  -- starting another match replaces it.
  delete from papelitos_matches
  where party_room_id = p_party_room_id and status in ('FINISHED', 'CANCELLED');

  insert into papelitos_matches (match_id, party_room_id, status, state)
  values (p_match_id, p_party_room_id, p_state ->> 'status', p_state);
end;
$$;

-- Saves the next state of a match if, and only if, nobody saved since the
-- version the caller read. Returns the new version. A finished or cancelled
-- match is final, and a started match never goes back to setup.
create function public.save_papelitos_match_atomically(
  p_match_id         uuid,
  p_expected_version integer,
  p_state            jsonb
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match   papelitos_matches%rowtype;
  v_new_ver integer;
begin
  select * into v_match from papelitos_matches where match_id = p_match_id;
  if not found then
    raise exception 'PAPELITOS_MATCH_NOT_FOUND';
  end if;

  -- Room first, then the match row: the same order every command uses, and
  -- the reason a join and a match start can never interleave.
  perform 1 from party_rooms where party_room_id = v_match.party_room_id for update;
  select * into v_match from papelitos_matches where match_id = p_match_id for update;

  if v_match.status in ('FINISHED', 'CANCELLED') then
    raise exception 'PAPELITOS_MATCH_CLOSED';
  end if;
  if v_match.version <> p_expected_version then
    raise exception 'PAPELITOS_VERSION_CONFLICT';
  end if;
  if v_match.status = 'PLAYING' and p_state ->> 'status' = 'SETUP' then
    raise exception 'PARTY_INVALID_MATCH_STATE';
  end if;
  -- Everyone playing a match in setup is still in the room. The room row is
  -- locked above, so a removal and a "join the game" cannot both win.
  if p_state ->> 'status' = 'SETUP' and exists (
    select 1 from jsonb_array_elements(p_state -> 'players') as p(player)
    where not exists (
      select 1 from party_members m
      where m.party_room_id = v_match.party_room_id
        and m.removed_at is null
        and m.party_member_id::text = p.player ->> 'memberId'
    )
  ) then
    raise exception 'PARTY_UNKNOWN_MEMBER';
  end if;

  update papelitos_matches
  set state = p_state,
      status = p_state ->> 'status',
      version = version + 1,
      updated_at = now()
  where match_id = p_match_id
  returning version into v_new_ver;

  return v_new_ver;
end;
$$;

-- SL-6 for abandoned games: a match nobody touched for p_idle is cancelled
-- and its texts erased. Returns how many matches it cancelled.
create function public.purge_abandoned_papelitos_matches(p_idle interval default interval '24 hours')
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count integer;
begin
  update papelitos_matches
  set state = state || jsonb_build_object(
        'status', 'CANCELLED',
        'turn', null,
        'slips', '[]'::jsonb,
        'submissions', '{}'::jsonb,
        'finishedAt', (extract(epoch from clock_timestamp()) * 1000)::bigint
      ),
      status = 'CANCELLED',
      version = version + 1
      -- updated_at stays: it is when somebody last played, and the room's
      -- own 24 hours (PR-8) are counted from it.
  where status in ('SETUP', 'PLAYING')
    and updated_at < now() - p_idle;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- PR-8 for abandoned rooms: a room nobody joined, played in or touched for p_idle
-- is ended and erased exactly as if its host had ended the session. Rooms that
-- are mid-command are skipped and picked up on the next run.
create function public.purge_idle_party_rooms(p_idle interval default interval '24 hours')
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room  uuid;
  v_count integer := 0;
begin
  for v_room in
    select r.party_room_id
    from party_rooms r
    where r.status = 'OPEN'
      and greatest(
            r.created_at,
            coalesce((select max(m.joined_at) from party_members m where m.party_room_id = r.party_room_id), r.created_at),
            coalesce((select max(x.updated_at) from papelitos_matches x where x.party_room_id = r.party_room_id), r.created_at)
          ) < now() - p_idle
    for update of r skip locked
  loop
    update party_rooms
    set status = 'CLOSED', closed_at = now(), host_member_id = null
    where party_room_id = v_room;
    delete from papelitos_matches where party_room_id = v_room;
    delete from party_members where party_room_id = v_room;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: exact signatures, never the bare name.
-- ---------------------------------------------------------------------------

revoke execute on function public.create_party_room_atomically(uuid, text, uuid, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.create_party_room_atomically(uuid, text, uuid, text, text, text, uuid)
  to service_role;

revoke execute on function public.join_party_room_atomically(text, uuid, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.join_party_room_atomically(text, uuid, text, text, text, uuid)
  to service_role;

revoke execute on function public.issue_party_seat_recovery_atomically(uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.issue_party_seat_recovery_atomically(uuid, uuid, uuid, text)
  to service_role;

revoke execute on function public.claim_party_seat_atomically(text, text)
  from public, anon, authenticated;
grant execute on function public.claim_party_seat_atomically(text, text)
  to service_role;

revoke execute on function public.remove_party_member_atomically(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.remove_party_member_atomically(uuid, uuid, uuid)
  to service_role;

revoke execute on function public.transfer_party_host_atomically(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.transfer_party_host_atomically(uuid, uuid, uuid)
  to service_role;

revoke execute on function public.close_party_room_atomically(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.close_party_room_atomically(uuid, uuid)
  to service_role;

revoke execute on function public.create_papelitos_match_atomically(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_papelitos_match_atomically(uuid, uuid, jsonb)
  to service_role;

revoke execute on function public.save_papelitos_match_atomically(uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_papelitos_match_atomically(uuid, integer, jsonb)
  to service_role;

revoke execute on function public.purge_abandoned_papelitos_matches(interval)
  from public, anon, authenticated;
grant execute on function public.purge_abandoned_papelitos_matches(interval)
  to service_role;

revoke execute on function public.purge_idle_party_rooms(interval)
  from public, anon, authenticated;
grant execute on function public.purge_idle_party_rooms(interval)
  to service_role;

-- ---------------------------------------------------------------------------
-- Abandoned matches: pg_cron runs inside Postgres — no HTTP, no provider
-- credentials, no public cleanup endpoint (same posture as the community
-- voting retention job).
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Postcondition: the migration fails instead of leaving a gap. Every function
-- here is security invoker and touches the tables, so the table boundary alone
-- already stops a client role; this also proves, from the catalog, that no
-- client role can even execute them and that the tables are closed.
-- ---------------------------------------------------------------------------

do $$
declare
  v_bad text;
begin
  select string_agg(format('%s: %s', x.relname, x.problem), '; ') into v_bad from (
    select c.relname, case
      when not c.relrowsecurity then 'RLS_OFF'
      when exists (select 1 from pg_policy p where p.polrelid = c.oid) then 'POLICY_PRESENT'
      when has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')
        then 'ANON_PRIVILEGE'
      when has_table_privilege('authenticated', c.oid, 'select,insert,update,delete,truncate,references,trigger')
        then 'AUTHENTICATED_PRIVILEGE'
      when has_any_column_privilege('anon', c.oid, 'select,insert,update,references')
        then 'ANON_COLUMN_PRIVILEGE'
      when has_any_column_privilege('authenticated', c.oid, 'select,insert,update,references')
        then 'AUTHENTICATED_COLUMN_PRIVILEGE'
      when not has_table_privilege('service_role', c.oid, 'select,insert,update,delete')
        then 'SERVICE_ROLE_PRIVILEGE_MISSING'
    end as problem
    from pg_class c
    where c.oid in ('public.party_rooms'::regclass, 'public.party_members'::regclass,
                    'public.papelitos_matches'::regclass)
  ) x
  where x.problem is not null;
  if v_bad is not null then
    raise exception 'party room table boundary postcondition failed: %', v_bad;
  end if;

  select string_agg(format('%s: %s', p.oid::regprocedure, y.problem), '; ') into v_bad
  from pg_proc p
  cross join lateral (select case
      when has_function_privilege('anon', p.oid, 'execute') then 'ANON_EXECUTE'
      when has_function_privilege('authenticated', p.oid, 'execute') then 'AUTHENTICATED_EXECUTE'
      when not has_function_privilege('service_role', p.oid, 'execute') then 'SERVICE_ROLE_EXECUTE_MISSING'
    end as problem) y
  where p.pronamespace = 'public'::regnamespace
    and p.proname in (
      'create_party_room_atomically', 'join_party_room_atomically', 'remove_party_member_atomically',
      'transfer_party_host_atomically', 'close_party_room_atomically', 'create_papelitos_match_atomically',
      'save_papelitos_match_atomically', 'purge_abandoned_papelitos_matches', 'purge_idle_party_rooms',
      'issue_party_seat_recovery_atomically', 'claim_party_seat_atomically')
    and y.problem is not null;
  if v_bad is not null then
    raise exception 'party room function boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc
      where pronamespace = 'public'::regnamespace
        and proname in (
          'create_party_room_atomically', 'join_party_room_atomically', 'remove_party_member_atomically',
          'transfer_party_host_atomically', 'close_party_room_atomically', 'create_papelitos_match_atomically',
          'save_papelitos_match_atomically', 'purge_abandoned_papelitos_matches', 'purge_idle_party_rooms',
          'issue_party_seat_recovery_atomically', 'claim_party_seat_atomically')) <> 11 then
    raise exception 'party room function boundary postcondition failed: expected exactly eleven functions';
  end if;
end;
$$;

create extension if not exists pg_cron;
select cron.schedule(
  'papelitos-abandoned-purge',
  '*/15 * * * *',
  'select public.purge_idle_party_rooms(); select public.purge_abandoned_papelitos_matches();'
);

-- The purge is what makes "nothing is kept" true for rooms nobody ended, so the
-- migration fails instead of finishing with a job that does not run both purges.
do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'papelitos-abandoned-purge'
      and schedule = '*/15 * * * *'
      and active
      and command like '%public.purge_idle_party_rooms()%'
      and command like '%public.purge_abandoned_papelitos_matches()%'
  ) then
    raise exception 'party room purge postcondition failed: the scheduled job is missing, inactive or incomplete';
  end if;
end;
$$;

commit;
