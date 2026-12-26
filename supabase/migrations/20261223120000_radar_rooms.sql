-- Migration: 20261223120000_radar_rooms
-- URBANO Radar: a 1-vs-1 search game without a host.
--
-- A Radar room is one Room Registry code and two players at most (HOME created
-- it, AWAY joined with the code). Each hides four figures (2, 2, 3 and 4 cells)
-- on an 8×8 board, a coin toss decides who starts and they take turns firing at
-- one cell. Whoever finds all eleven cells of the other wins. The layout rule
-- is the hosted Pulse's own (pulse_forms_are_valid). The hosted Pulse (duels,
-- pulse_*) is not touched.
--
-- Time belongs to the database. Every function that reads or changes a room
-- first locks the room row, then brings it up to date with the clock
-- (radar_advance_room). No background job moves a game along; the one scheduled
-- job only erases rooms nobody has used for a day.
--
-- The same rules are written once more in lib/radar/rules.ts for the in-memory
-- repository; __tests__/helpers/radarRoomRepositoryContract.ts holds both to
-- one behaviour. Change them together.
--
--   pause before the first turn   3 s     turns let go by that lose     3 in a row
--   a turn lasts                 60 s     both gone                     no winner
--   network grace                 1 s     idle room expires            24 h
--
-- "Both gone": at the third missed turn, if the other player has also let go
-- at least two in a row, the match is voided instead of awarded.
--
-- Containment: row level security with no policy, every client role revoked,
-- service_role granted, and every function's EXECUTE revoked from
-- public/anon/authenticated and granted to service_role, all in THIS
-- migration.
--
-- This migration also widens `rooms` with a nullable radar_room_id and replaces
-- the check rooms_exactly_one_runtime, which 20261222120000 (the host-less
-- duel) replaced before; so it lists all five runtime columns. A later runtime
-- must list every column again.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.radar_rooms (
  radar_room_id    uuid primary key default gen_random_uuid(),
  room_code        text not null,
  status           text not null default 'WAITING_OPPONENT',
  created_at       timestamptz not null default now(),
  -- Moved by commands only, never by reads: a screen left open does not keep a room alive.
  last_activity_at timestamptz not null default now(),
  closed_at        timestamptz null,

  constraint radar_rooms_status_check
    check (status in ('WAITING_OPPONENT', 'SETUP', 'PLAYING', 'FINISHED', 'CLOSED')),
  constraint radar_rooms_closed_at_check check ((status = 'CLOSED') = (closed_at is not null))
);

create unique index radar_rooms_room_code_unique on public.radar_rooms (room_code);
create index radar_rooms_idle_idx on public.radar_rooms (last_activity_at) where status <> 'CLOSED';

create table public.radar_room_players (
  radar_room_id        uuid not null references public.radar_rooms (radar_room_id) on delete cascade,
  -- The primary key on (room, side) is what makes a third player impossible.
  side                 text not null,
  display_name         text not null,
  display_name_key     text not null,
  -- SHA-256 of the player's opaque token; the token itself is never stored.
  token_hash           text not null,
  rematch_requested_at timestamptz null,
  series_wins          integer not null default 0,
  joined_at            timestamptz not null default now(),

  primary key (radar_room_id, side),
  constraint radar_room_players_side_check check (side in ('HOME', 'AWAY')),
  constraint radar_room_players_name_length_check check (char_length(display_name) between 1 and 40),
  constraint radar_room_players_name_key_length_check check (char_length(display_name_key) between 1 and 160),
  constraint radar_room_players_token_hash_length_check check (char_length(token_hash) between 32 and 128),
  constraint radar_room_players_series_wins_check check (series_wins >= 0)
);

create unique index radar_room_players_name_unique on public.radar_room_players (radar_room_id, display_name_key);
create unique index radar_room_players_token_hash_unique on public.radar_room_players (token_hash);

-- home_forms and away_forms ARE the secret of the game: only the server reads
-- them, and lib/radar/projection.ts decides what of them a player sees.
create table public.radar_room_matches (
  match_id       uuid primary key default gen_random_uuid(),
  radar_room_id  uuid not null references public.radar_rooms (radar_room_id) on delete cascade,
  number         integer not null,
  status         text not null default 'SETUP',
  home_forms     jsonb null,
  away_forms     jsonb null,
  turn           text null,
  turn_opens_at  timestamptz null,
  turn_closes_at timestamptz null,
  home_missed    integer not null default 0,
  away_missed    integer not null default 0,
  winner         text null,
  end_reason     text null,
  created_at     timestamptz not null default now(),
  finished_at    timestamptz null,

  constraint radar_room_matches_number_check check (number >= 1),
  constraint radar_room_matches_status_check check (status in ('SETUP', 'PLAYING', 'FINISHED', 'VOIDED')),
  constraint radar_room_matches_turn_check check (
    (status = 'PLAYING') = (turn is not null and turn_opens_at is not null and turn_closes_at is not null)
  ),
  constraint radar_room_matches_turn_side_check check (turn is null or turn in ('HOME', 'AWAY')),
  constraint radar_room_matches_winner_check check (winner is null or winner in ('HOME', 'AWAY')),
  constraint radar_room_matches_winner_iff_finished_check check ((status = 'FINISHED') = (winner is not null)),
  constraint radar_room_matches_end_reason_check check (
    case status
      when 'FINISHED' then coalesce(end_reason in ('CLEARED', 'FORFEIT'), false)
      when 'VOIDED' then coalesce(end_reason = 'ABANDONED', false)
      else end_reason is null
    end
  ),
  constraint radar_room_matches_forms_check check (
    status = 'SETUP' or (home_forms is not null and away_forms is not null)
  ),
  constraint radar_room_matches_missed_check check (home_missed >= 0 and away_missed >= 0)
);

create unique index radar_room_matches_number_unique on public.radar_room_matches (radar_room_id, number);

create table public.radar_room_shots (
  match_id uuid not null references public.radar_room_matches (match_id) on delete cascade,
  number   integer not null,
  side     text not null,
  cell_row integer not null,
  cell_col integer not null,
  result   text not null,
  fired_at timestamptz not null,

  primary key (match_id, number),
  constraint radar_room_shots_side_check check (side in ('HOME', 'AWAY')),
  constraint radar_room_shots_row_check check (cell_row between 0 and 7),
  constraint radar_room_shots_col_check check (cell_col between 0 and 7),
  constraint radar_room_shots_result_check check (result in ('MISS', 'HIT', 'SUNK'))
);

create unique index radar_room_shots_cell_unique on public.radar_room_shots (match_id, side, cell_row, cell_col);

-- ---------------------------------------------------------------------------
-- Room Registry: one more runtime type
-- ---------------------------------------------------------------------------

alter table public.rooms
  add column radar_room_id uuid null references public.radar_rooms (radar_room_id) on delete cascade;

alter table public.rooms
  drop constraint rooms_exactly_one_runtime,
  add constraint rooms_exactly_one_runtime
    check (num_nonnulls(session_id, poker_table_id, party_room_id, duel_room_id, radar_room_id) = 1);

create index rooms_radar_room_id_idx on public.rooms (radar_room_id) where radar_room_id is not null;

-- ---------------------------------------------------------------------------
-- Containment: server-only, from the first instant
-- ---------------------------------------------------------------------------

alter table public.radar_rooms enable row level security;
alter table public.radar_room_players enable row level security;
alter table public.radar_room_matches enable row level security;
alter table public.radar_room_shots enable row level security;

revoke all on table
  public.radar_rooms, public.radar_room_players, public.radar_room_matches, public.radar_room_shots
  from public, anon, authenticated;
grant select, insert, update, delete on table
  public.radar_rooms, public.radar_room_players, public.radar_room_matches, public.radar_room_shots
  to service_role;

-- ---------------------------------------------------------------------------
-- Internal steps. Callers already hold the room lock.
-- ---------------------------------------------------------------------------

-- Locks the room, refuses one that is gone or idle for a day, and returns the
-- time read AFTER the lock was granted.
create function public.radar_lock_live_room(p_radar_room_id uuid)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room radar_rooms%rowtype;
  v_now  timestamptz;
begin
  select * into v_room from radar_rooms where radar_room_id = p_radar_room_id for update;
  if not found then
    raise exception 'RADAR_ROOM_NOT_FOUND';
  end if;
  v_now := clock_timestamp();
  if v_room.status = 'CLOSED' or v_room.last_activity_at < v_now - interval '24 hours' then
    raise exception 'RADAR_ROOM_CLOSED';
  end if;
  return v_now;
end;
$$;

create function public.radar_end_match(
  p_radar_room_id uuid,
  p_match_id      uuid,
  p_winner        text,
  p_reason        text,
  p_now           timestamptz
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  update radar_room_matches
  set status = case when p_winner is null then 'VOIDED' else 'FINISHED' end,
      winner = p_winner, end_reason = p_reason, finished_at = p_now,
      turn = null, turn_opens_at = null, turn_closes_at = null
  where match_id = p_match_id;
  update radar_rooms set status = 'FINISHED' where radar_room_id = p_radar_room_id;
  update radar_room_players set series_wins = series_wins + 1
  where radar_room_id = p_radar_room_id and side = p_winner;
end;
$$;

-- Brings the latest match up to the clock: turns that ran out pass to the other
-- player, or end the match.
create function public.radar_advance_room(p_radar_room_id uuid, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match  radar_room_matches%rowtype;
  v_late   text;
  v_other  text;
  v_mine   integer;
  v_theirs integer;
begin
  loop
    select * into v_match from radar_room_matches
    where radar_room_id = p_radar_room_id order by number desc limit 1;
    exit when not found or v_match.status <> 'PLAYING'
      or p_now <= v_match.turn_closes_at + interval '1 second';

    v_late := v_match.turn;
    v_other := case when v_late = 'HOME' then 'AWAY' else 'HOME' end;
    v_mine := 1 + case when v_late = 'HOME' then v_match.home_missed else v_match.away_missed end;
    v_theirs := case when v_late = 'HOME' then v_match.away_missed else v_match.home_missed end;

    update radar_room_matches
    set home_missed = home_missed + (v_late = 'HOME')::integer,
        away_missed = away_missed + (v_late = 'AWAY')::integer
    where match_id = v_match.match_id;

    if v_mine >= 3 then
      if v_theirs >= 2 then
        perform radar_end_match(p_radar_room_id, v_match.match_id, null, 'ABANDONED', p_now);
      else
        perform radar_end_match(p_radar_room_id, v_match.match_id, v_other, 'FORFEIT', p_now);
      end if;
      return;
    end if;

    update radar_room_matches
    set turn = v_other,
        turn_opens_at = turn_closes_at,
        turn_closes_at = turn_closes_at + interval '60 seconds'
    where match_id = v_match.match_id;
  end loop;
end;
$$;

create function public.radar_open_setup(p_radar_room_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into radar_room_matches (radar_room_id, number)
  select p_radar_room_id, coalesce(max(number), 0) + 1
  from radar_room_matches where radar_room_id = p_radar_room_id;
  update radar_rooms set status = 'SETUP' where radar_room_id = p_radar_room_id;
  update radar_room_players set rematch_requested_at = null where radar_room_id = p_radar_room_id;
end;
$$;

-- Which cells a layout takes, in an order that does not depend on how they were listed.
create function public.radar_layout_key(p_forms jsonb)
returns text
language sql
immutable
security invoker
set search_path = public
as $$
  select string_agg(f.cells, ';' order by f.cells)
  from (
    select (
      select string_agg(x.n::text, ',' order by x.n)
      from (
        select (c ->> 'row')::integer * 8 + (c ->> 'col')::integer as n
        from jsonb_array_elements(form -> 'cells') c
      ) x
    ) as cells
    from jsonb_array_elements(p_forms) form
  ) f;
$$;

-- ---------------------------------------------------------------------------
-- Commands. Each failure is a named exception the repository translates.
-- ---------------------------------------------------------------------------

create function public.create_radar_room_atomically(
  p_radar_room_id    uuid,
  p_room_code        text,
  p_display_name     text,
  p_display_name_key text,
  p_token_hash       text
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into radar_rooms (radar_room_id, room_code) values (p_radar_room_id, p_room_code);
  insert into radar_room_players (radar_room_id, side, display_name, display_name_key, token_hash)
  values (p_radar_room_id, 'HOME', p_display_name, p_display_name_key, p_token_hash);
  insert into rooms (room_code, radar_room_id) values (p_room_code, p_radar_room_id);
end;
$$;

create function public.join_radar_room_atomically(
  p_room_code        text,
  p_display_name     text,
  p_display_name_key text,
  p_token_hash       text
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room_id uuid;
  v_now     timestamptz;
begin
  select radar_room_id into v_room_id from radar_rooms where room_code = p_room_code;
  if not found then
    raise exception 'RADAR_ROOM_NOT_FOUND';
  end if;
  -- The lock is what lets two people arriving at once produce one rival.
  v_now := radar_lock_live_room(v_room_id);

  if exists (select 1 from radar_room_players where radar_room_id = v_room_id and side = 'AWAY') then
    raise exception 'RADAR_ROOM_FULL';
  end if;
  if exists (
    select 1 from radar_room_players
    where radar_room_id = v_room_id and display_name_key = p_display_name_key
  ) then
    raise exception 'RADAR_NAME_TAKEN';
  end if;

  insert into radar_room_players (radar_room_id, side, display_name, display_name_key, token_hash)
  values (v_room_id, 'AWAY', p_display_name, p_display_name_key, p_token_hash);
  perform radar_open_setup(v_room_id);
  update radar_rooms set last_activity_at = v_now where radar_room_id = v_room_id;
  return v_room_id;
end;
$$;

-- The second layout starts the match. Repeating the same layout is harmless.
create function public.commit_radar_forms_atomically(
  p_radar_room_id uuid,
  p_side          text,
  p_match_number  integer,
  p_forms         jsonb
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now   timestamptz;
  v_match radar_room_matches%rowtype;
  v_mine  jsonb;
begin
  v_now := radar_lock_live_room(p_radar_room_id);
  perform radar_advance_room(p_radar_room_id, v_now);

  if not exists (select 1 from radar_room_players where radar_room_id = p_radar_room_id and side = p_side) then
    raise exception 'RADAR_PLAYER_NOT_FOUND';
  end if;
  select * into v_match from radar_room_matches
  where radar_room_id = p_radar_room_id order by number desc limit 1;
  if not found then
    raise exception 'RADAR_NOT_READY';
  end if;
  if v_match.number is distinct from p_match_number then
    raise exception 'RADAR_STALE_MATCH';
  end if;
  if not coalesce(pulse_forms_are_valid(p_forms), false) then
    raise exception 'RADAR_INVALID_SETUP';
  end if;

  v_mine := case when p_side = 'HOME' then v_match.home_forms else v_match.away_forms end;
  if v_mine is not null then
    if radar_layout_key(v_mine) = radar_layout_key(p_forms) then
      return;
    end if;
    raise exception 'RADAR_SETUP_ALREADY_COMMITTED';
  end if;
  if v_match.status <> 'SETUP' then
    raise exception 'RADAR_NOT_READY';
  end if;

  if p_side = 'HOME' then
    update radar_room_matches set home_forms = p_forms where match_id = v_match.match_id;
  else
    update radar_room_matches set away_forms = p_forms where match_id = v_match.match_id;
  end if;
  update radar_rooms set last_activity_at = v_now where radar_room_id = p_radar_room_id;

  update radar_room_matches
  set status = 'PLAYING',
      turn = case when random() < 0.5 then 'HOME' else 'AWAY' end,
      turn_opens_at = v_now + interval '3 seconds',
      turn_closes_at = v_now + interval '63 seconds'
  where match_id = v_match.match_id and home_forms is not null and away_forms is not null;
  if found then
    update radar_rooms set status = 'PLAYING' where radar_room_id = p_radar_room_id;
  end if;
end;
$$;

create function public.fire_radar_shot_atomically(
  p_radar_room_id uuid,
  p_side          text,
  p_match_number  integer,
  p_row           integer,
  p_col           integer
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now    timestamptz;
  v_match  radar_room_matches%rowtype;
  v_target jsonb;
  v_form   jsonb;
  v_result text := 'MISS';
  v_other  text;
begin
  v_now := radar_lock_live_room(p_radar_room_id);
  perform radar_advance_room(p_radar_room_id, v_now);

  if not exists (select 1 from radar_room_players where radar_room_id = p_radar_room_id and side = p_side) then
    raise exception 'RADAR_PLAYER_NOT_FOUND';
  end if;
  select * into v_match from radar_room_matches
  where radar_room_id = p_radar_room_id order by number desc limit 1;
  if not found then
    raise exception 'RADAR_NOT_READY';
  end if;
  if v_match.number is distinct from p_match_number then
    raise exception 'RADAR_STALE_MATCH';
  end if;
  if v_match.status <> 'PLAYING' then
    raise exception 'RADAR_NOT_PLAYING';
  end if;
  if v_match.turn <> p_side or v_now < v_match.turn_opens_at then
    raise exception 'RADAR_NOT_YOUR_TURN';
  end if;
  if p_row is null or p_col is null or p_row not between 0 and 7 or p_col not between 0 and 7 then
    raise exception 'RADAR_INVALID_CELL';
  end if;
  if exists (
    select 1 from radar_room_shots
    where match_id = v_match.match_id and side = p_side and cell_row = p_row and cell_col = p_col
  ) then
    raise exception 'RADAR_ALREADY_FIRED';
  end if;

  v_other := case when p_side = 'HOME' then 'AWAY' else 'HOME' end;
  v_target := case when p_side = 'HOME' then v_match.away_forms else v_match.home_forms end;

  select form into v_form
  from jsonb_array_elements(v_target) form
  where exists (
    select 1 from jsonb_array_elements(form -> 'cells') c
    where (c ->> 'row')::integer = p_row and (c ->> 'col')::integer = p_col
  );
  if found then
    v_result := case when exists (
      select 1 from jsonb_array_elements(v_form -> 'cells') c
      where not ((c ->> 'row')::integer = p_row and (c ->> 'col')::integer = p_col)
        and not exists (
          select 1 from radar_room_shots s
          where s.match_id = v_match.match_id and s.side = p_side
            and s.cell_row = (c ->> 'row')::integer and s.cell_col = (c ->> 'col')::integer
        )
    ) then 'HIT' else 'SUNK' end;
  end if;

  insert into radar_room_shots (match_id, number, side, cell_row, cell_col, result, fired_at)
  select v_match.match_id, coalesce(max(number), 0) + 1, p_side, p_row, p_col, v_result, v_now
  from radar_room_shots where match_id = v_match.match_id;

  update radar_room_matches
  set home_missed = case when p_side = 'HOME' then 0 else home_missed end,
      away_missed = case when p_side = 'AWAY' then 0 else away_missed end
  where match_id = v_match.match_id;
  update radar_rooms set last_activity_at = v_now where radar_room_id = p_radar_room_id;

  if (select count(*) from radar_room_shots
      where match_id = v_match.match_id and side = p_side and result <> 'MISS') = 11 then
    perform radar_end_match(p_radar_room_id, v_match.match_id, p_side, 'CLEARED', v_now);
    return;
  end if;

  update radar_room_matches
  set turn = v_other, turn_opens_at = v_now, turn_closes_at = v_now + interval '60 seconds'
  where match_id = v_match.match_id;
end;
$$;

-- Both must ask. The request names the match it follows, so a late repeat
-- cannot start another.
create function public.request_radar_rematch_atomically(
  p_radar_room_id uuid,
  p_side          text,
  p_match_number  integer
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now    timestamptz;
  v_number integer;
begin
  v_now := radar_lock_live_room(p_radar_room_id);
  perform radar_advance_room(p_radar_room_id, v_now);

  if not exists (select 1 from radar_room_players where radar_room_id = p_radar_room_id and side = p_side) then
    raise exception 'RADAR_PLAYER_NOT_FOUND';
  end if;
  select max(number) into v_number from radar_room_matches where radar_room_id = p_radar_room_id;
  if v_number is null then
    raise exception 'RADAR_NOT_READY';
  end if;
  if v_number is distinct from p_match_number then
    raise exception 'RADAR_STALE_MATCH';
  end if;
  if (select status from radar_rooms where radar_room_id = p_radar_room_id) <> 'FINISHED' then
    raise exception 'RADAR_MATCH_IN_PROGRESS';
  end if;

  update radar_room_players set rematch_requested_at = coalesce(rematch_requested_at, v_now)
  where radar_room_id = p_radar_room_id and side = p_side;
  update radar_rooms set last_activity_at = v_now where radar_room_id = p_radar_room_id;

  if (select count(*) from radar_room_players
      where radar_room_id = p_radar_room_id and rematch_requested_at is not null) = 2 then
    perform radar_open_setup(p_radar_room_id);
  end if;
end;
$$;

-- Brings the room up to date and returns its latest match, for the SERVER. It
-- holds both boards: what a player may see is decided by
-- lib/radar/projection.ts and nowhere else.
create function public.read_radar_room_atomically(p_radar_room_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now    timestamptz;
  v_result jsonb;
begin
  v_now := radar_lock_live_room(p_radar_room_id);
  perform radar_advance_room(p_radar_room_id, v_now);

  select jsonb_build_object(
    'now', floor(extract(epoch from v_now) * 1000)::bigint,
    'room', jsonb_build_object(
      'id', r.radar_room_id,
      'code', r.room_code,
      'status', r.status,
      'players', (
        select jsonb_agg(jsonb_build_object(
          'side', p.side,
          'displayName', p.display_name,
          'rematchRequested', p.rematch_requested_at is not null,
          'seriesWins', p.series_wins
        ) order by p.side desc) -- HOME, then AWAY
        from radar_room_players p where p.radar_room_id = r.radar_room_id
      ),
      'match', (
        select jsonb_build_object(
          'number', m.number,
          'status', m.status,
          'forms', jsonb_build_object('HOME', m.home_forms, 'AWAY', m.away_forms),
          'turn', m.turn,
          'turnOpensAt', floor(extract(epoch from m.turn_opens_at) * 1000)::bigint,
          'turnClosesAt', floor(extract(epoch from m.turn_closes_at) * 1000)::bigint,
          'missed', jsonb_build_object('HOME', m.home_missed, 'AWAY', m.away_missed),
          'shots', coalesce((
            select jsonb_agg(jsonb_build_object(
              'side', s.side, 'row', s.cell_row, 'col', s.cell_col, 'result', s.result
            ) order by s.number)
            from radar_room_shots s where s.match_id = m.match_id
          ), '[]'::jsonb),
          'winner', m.winner,
          'endReason', m.end_reason
        )
        from radar_room_matches m
        where m.radar_room_id = r.radar_room_id
        order by m.number desc
        limit 1
      )
    )
  )
  into v_result
  from radar_rooms r
  where r.radar_room_id = p_radar_room_id;

  return v_result;
end;
$$;

-- What someone holding the code may know before taking a seat. It only reads.
create function public.preview_radar_room(p_room_code text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_room radar_rooms%rowtype;
begin
  select * into v_room from radar_rooms where room_code = p_room_code;
  if not found then
    raise exception 'RADAR_ROOM_NOT_FOUND';
  end if;
  if v_room.status = 'CLOSED' or v_room.last_activity_at < now() - interval '24 hours' then
    raise exception 'RADAR_ROOM_CLOSED';
  end if;
  return jsonb_build_object(
    'challenger', (
      select p.display_name from radar_room_players p
      where p.radar_room_id = v_room.radar_room_id and p.side = 'HOME'
    ),
    'open', not exists (
      select 1 from radar_room_players p
      where p.radar_room_id = v_room.radar_room_id and p.side = 'AWAY'
    )
  );
end;
$$;

-- Rooms nobody used for p_idle are erased: players, matches and shots. The bare
-- room row stays, closed, so its code is never issued again.
create function public.purge_idle_radar_rooms(p_idle interval default interval '24 hours')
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
    select r.radar_room_id from radar_rooms r
    where r.status <> 'CLOSED' and r.last_activity_at < now() - p_idle
    for update skip locked
  loop
    update radar_rooms set status = 'CLOSED', closed_at = now() where radar_room_id = v_room;
    delete from radar_room_matches where radar_room_id = v_room; -- shots cascade
    delete from radar_room_players where radar_room_id = v_room;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: exact signatures, never the bare name.
-- ---------------------------------------------------------------------------

revoke execute on function public.radar_lock_live_room(uuid) from public, anon, authenticated;
grant execute on function public.radar_lock_live_room(uuid) to service_role;

revoke execute on function public.radar_end_match(uuid, uuid, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.radar_end_match(uuid, uuid, text, text, timestamptz) to service_role;

revoke execute on function public.radar_advance_room(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.radar_advance_room(uuid, timestamptz) to service_role;

revoke execute on function public.radar_open_setup(uuid) from public, anon, authenticated;
grant execute on function public.radar_open_setup(uuid) to service_role;

revoke execute on function public.radar_layout_key(jsonb) from public, anon, authenticated;
grant execute on function public.radar_layout_key(jsonb) to service_role;

revoke execute on function public.create_radar_room_atomically(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_radar_room_atomically(uuid, text, text, text, text) to service_role;

revoke execute on function public.join_radar_room_atomically(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.join_radar_room_atomically(text, text, text, text) to service_role;

revoke execute on function public.commit_radar_forms_atomically(uuid, text, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.commit_radar_forms_atomically(uuid, text, integer, jsonb) to service_role;

revoke execute on function public.fire_radar_shot_atomically(uuid, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.fire_radar_shot_atomically(uuid, text, integer, integer, integer) to service_role;

revoke execute on function public.request_radar_rematch_atomically(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.request_radar_rematch_atomically(uuid, text, integer) to service_role;

revoke execute on function public.read_radar_room_atomically(uuid) from public, anon, authenticated;
grant execute on function public.read_radar_room_atomically(uuid) to service_role;

revoke execute on function public.preview_radar_room(text) from public, anon, authenticated;
grant execute on function public.preview_radar_room(text) to service_role;

revoke execute on function public.purge_idle_radar_rooms(interval) from public, anon, authenticated;
grant execute on function public.purge_idle_radar_rooms(interval) to service_role;

-- ---------------------------------------------------------------------------
-- Postcondition: the migration fails instead of leaving a gap.
-- ---------------------------------------------------------------------------

do $$
declare
  v_bad   text;
  v_names text[] := array[
    'radar_lock_live_room', 'radar_end_match', 'radar_advance_room', 'radar_open_setup', 'radar_layout_key',
    'create_radar_room_atomically', 'join_radar_room_atomically', 'commit_radar_forms_atomically',
    'fire_radar_shot_atomically', 'request_radar_rematch_atomically', 'read_radar_room_atomically',
    'preview_radar_room', 'purge_idle_radar_rooms'];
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
    where c.oid in (
      'public.radar_rooms'::regclass, 'public.radar_room_players'::regclass,
      'public.radar_room_matches'::regclass, 'public.radar_room_shots'::regclass)
  ) x
  where x.problem is not null;
  if v_bad is not null then
    raise exception 'radar table boundary postcondition failed: %', v_bad;
  end if;

  select string_agg(format('%s: %s', p.oid::regprocedure, y.problem), '; ') into v_bad
  from pg_proc p
  cross join lateral (select case
      when has_function_privilege('anon', p.oid, 'execute') then 'ANON_EXECUTE'
      when has_function_privilege('authenticated', p.oid, 'execute') then 'AUTHENTICATED_EXECUTE'
      when not has_function_privilege('service_role', p.oid, 'execute') then 'SERVICE_ROLE_EXECUTE_MISSING'
      when p.prosecdef then 'SECURITY_DEFINER'
      when p.proconfig is null or not ('search_path=public' = any (p.proconfig)) then 'SEARCH_PATH_NOT_FIXED'
    end as problem) y
  where p.pronamespace = 'public'::regnamespace
    and p.proname = any (v_names)
    and y.problem is not null;
  if v_bad is not null then
    raise exception 'radar function boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc
      where pronamespace = 'public'::regnamespace and proname = any (v_names)) <> cardinality(v_names) then
    raise exception 'radar function boundary postcondition failed: unexpected number of functions';
  end if;

  -- The layout rule this game borrows must be there and usable by the server.
  if not has_function_privilege('service_role', 'public.pulse_forms_are_valid(jsonb)', 'execute') then
    raise exception 'radar postcondition failed: the server cannot execute pulse_forms_are_valid';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanup of abandoned rooms (same scheduler as the duel's).
-- ---------------------------------------------------------------------------

create extension if not exists pg_cron;
select cron.schedule('radar-idle-rooms-purge', '*/15 * * * *', 'select public.purge_idle_radar_rooms();');

do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'radar-idle-rooms-purge'
      and schedule = '*/15 * * * *'
      and active
      and command like '%public.purge_idle_radar_rooms()%'
  ) then
    raise exception 'radar purge postcondition failed: the scheduled job is missing or inactive';
  end if;
end;
$$;

commit;
