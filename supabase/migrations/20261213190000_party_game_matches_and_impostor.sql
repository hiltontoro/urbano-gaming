-- Migration: 20261213190000_party_game_matches_and_impostor
-- URBANO Impostor, the second Party Room minigame (ADR-038,
-- Product/Impostor_Minigame.md).
--
-- `party_game_matches` holds the matches of every Party Room game after
-- Papelitos: one jsonb document per match, the rules living only in the
-- application (lib/impostor/match.ts). `papelitos_matches` is not changed.
--
-- A room still has at most one match on and keeps only the last result, now
-- across both tables. Both create functions lock the room row first, so two
-- games can never start at once.
--
-- The five existing room functions that must know a second game exists are
-- replaced with the same signature, so their privileges are kept; the block at
-- the end proves it from the catalog. Apply this BEFORE deploying the code
-- that reads the new table: the code already deployed keeps working with it.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table public.party_game_matches (
  match_id       uuid primary key,
  party_room_id  uuid not null references public.party_rooms (party_room_id) on delete cascade,
  game           text not null,
  -- Mirrors state->>'status'.
  status         text not null,
  -- Compare-and-swap counter: every save names the version it was based on.
  version        integer not null default 1,
  state          jsonb not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint party_game_matches_game_check check (game in ('IMPOSTOR')),
  constraint party_game_matches_status_check check (status in ('PLAYING', 'FINISHED', 'CANCELLED')),
  constraint party_game_matches_state_is_object_check check (jsonb_typeof(state) = 'object'),
  constraint party_game_matches_state_status_check check (state ->> 'status' = status),
  constraint party_game_matches_state_id_check check (state ->> 'id' = match_id::text),
  constraint party_game_matches_state_room_check check (state ->> 'roomId' = party_room_id::text)
);

create unique index party_game_matches_one_active_per_room
  on public.party_game_matches (party_room_id) where status = 'PLAYING';
create index party_game_matches_room_created_idx
  on public.party_game_matches (party_room_id, created_at desc);

alter table public.party_game_matches enable row level security;
revoke all on table public.party_game_matches from public, anon, authenticated;
grant select, insert, update, delete on table public.party_game_matches to service_role;

-- A match of this table starts already being played: who plays and the settings
-- arrive together from the phone of whoever runs the room.
create function public.create_party_game_match_atomically(
  p_match_id        uuid,
  p_party_room_id   uuid,
  p_actor_member_id uuid,
  p_game            text,
  p_state           jsonb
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
  if v_room.host_member_id is distinct from p_actor_member_id then
    raise exception 'PARTY_NOT_HOST';
  end if;
  if p_state ->> 'status' is distinct from 'PLAYING' then
    raise exception 'PARTY_INVALID_MATCH_STATE';
  end if;
  if exists (
    select 1 from papelitos_matches
    where party_room_id = p_party_room_id and status in ('SETUP', 'PLAYING')
  ) or exists (
    select 1 from party_game_matches
    where party_room_id = p_party_room_id and status = 'PLAYING'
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

  -- PR-8: only the last result is kept, whichever game it was.
  delete from papelitos_matches
  where party_room_id = p_party_room_id and status in ('FINISHED', 'CANCELLED');
  delete from party_game_matches
  where party_room_id = p_party_room_id and status in ('FINISHED', 'CANCELLED');

  insert into party_game_matches (match_id, party_room_id, game, status, state)
  values (p_match_id, p_party_room_id, p_game, p_state ->> 'status', p_state);
end;
$$;

-- One winner per version; a finished or cancelled match is final.
create function public.save_party_game_match_atomically(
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
  v_match   party_game_matches%rowtype;
  v_new_ver integer;
begin
  select * into v_match from party_game_matches where match_id = p_match_id;
  if not found then
    raise exception 'PARTY_MATCH_NOT_FOUND';
  end if;

  -- Room first, then the match row, as every command does.
  perform 1 from party_rooms where party_room_id = v_match.party_room_id for update;
  select * into v_match from party_game_matches where match_id = p_match_id for update;
  if not found then
    raise exception 'PARTY_MATCH_NOT_FOUND';
  end if;

  if v_match.status in ('FINISHED', 'CANCELLED') then
    raise exception 'PARTY_MATCH_CLOSED';
  end if;
  if v_match.version <> p_expected_version then
    raise exception 'PARTY_VERSION_CONFLICT';
  end if;

  update party_game_matches
  set state = p_state,
      status = p_state ->> 'status',
      version = version + 1,
      updated_at = now()
  where match_id = p_match_id
  returning version into v_new_ver;

  return v_new_ver;
end;
$$;

revoke execute on function public.create_party_game_match_atomically(uuid, uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_party_game_match_atomically(uuid, uuid, uuid, text, jsonb) to service_role;
revoke execute on function public.save_party_game_match_atomically(uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_party_game_match_atomically(uuid, integer, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- The existing room functions, now counting both kinds of match. Each body is
-- the one of 20261208170000 plus the party_game_matches lines.
-- ---------------------------------------------------------------------------

create or replace function public.join_party_room_atomically(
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
  ) or exists (
    select 1 from party_game_matches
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

create or replace function public.remove_party_member_atomically(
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
  ) or exists (
    select 1 from party_game_matches where party_room_id = p_party_room_id and status = 'PLAYING'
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

create or replace function public.create_papelitos_match_atomically(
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
  ) or exists (
    select 1 from party_game_matches
    where party_room_id = p_party_room_id and status = 'PLAYING'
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
  delete from party_game_matches
  where party_room_id = p_party_room_id and status in ('FINISHED', 'CANCELLED');

  insert into papelitos_matches (match_id, party_room_id, status, state)
  values (p_match_id, p_party_room_id, p_state ->> 'status', p_state);
end;
$$;

create or replace function public.close_party_room_atomically(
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
  delete from party_game_matches where party_room_id = p_party_room_id;
  delete from party_members where party_room_id = p_party_room_id;
end;
$$;

create or replace function public.purge_idle_party_rooms(p_idle interval default interval '24 hours')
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
            coalesce((select max(x.updated_at) from papelitos_matches x where x.party_room_id = r.party_room_id), r.created_at),
            coalesce((select max(g.updated_at) from party_game_matches g where g.party_room_id = r.party_room_id), r.created_at)
          ) < now() - p_idle
    for update of r skip locked
  loop
    update party_rooms
    set status = 'CLOSED', closed_at = now(), host_member_id = null
    where party_room_id = v_room;
    delete from papelitos_matches where party_room_id = v_room;
    delete from party_game_matches where party_room_id = v_room;
    delete from party_members where party_room_id = v_room;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

do $$
declare
  v_bad text;
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.party_game_matches'::regclass)
     or exists (select 1 from pg_policy p where p.polrelid = 'public.party_game_matches'::regclass)
     or has_table_privilege('anon', 'public.party_game_matches', 'select,insert,update,delete,truncate,references,trigger')
     or has_table_privilege('authenticated', 'public.party_game_matches', 'select,insert,update,delete,truncate,references,trigger')
     or has_any_column_privilege('anon', 'public.party_game_matches', 'select,insert,update,references')
     or has_any_column_privilege('authenticated', 'public.party_game_matches', 'select,insert,update,references')
     or not has_table_privilege('service_role', 'public.party_game_matches', 'select,insert,update,delete')
  then
    raise exception 'party game table boundary postcondition failed';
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
      'create_party_game_match_atomically', 'save_party_game_match_atomically',
      'join_party_room_atomically', 'remove_party_member_atomically', 'close_party_room_atomically',
      'create_papelitos_match_atomically', 'purge_idle_party_rooms')
    and y.problem is not null;
  if v_bad is not null then
    raise exception 'party game function boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc
      where pronamespace = 'public'::regnamespace
        and proname in (
          'create_party_game_match_atomically', 'save_party_game_match_atomically',
          'join_party_room_atomically', 'remove_party_member_atomically', 'close_party_room_atomically',
          'create_papelitos_match_atomically', 'purge_idle_party_rooms')) <> 7 then
    raise exception 'party game function boundary postcondition failed: expected exactly seven functions';
  end if;
end;
$$;

notify pgrst, 'reload schema';

commit;
