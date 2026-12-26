-- Migration: 20261227120000_linea_rooms
-- The line games: Tic Tac Toe (3x3, three in a row) and 4 en linea (6 rows,
-- 7 columns, four in a row, pieces fall). 1 vs 1 without a host.
--
-- A room is one Room Registry code and two players at most (HOME created it,
-- AWAY joined with the code); it plays one of the two games for its whole life.
-- A coin toss decides who starts the first match and each rematch is started by
-- the other one. A full board with no line is a draw.
--
-- Time belongs to the database. Every function that reads or changes a room
-- first locks the room row, then brings it up to date with the clock
-- (linea_advance_room). No background job moves a game along; the one scheduled
-- job only erases rooms nobody has used for a day.
--
-- The same rules are written once more in lib/linea/rules.ts for the in-memory
-- repository; __tests__/helpers/lineaRoomRepositoryContract.ts holds both to
-- one behaviour. Change them together.
--
--   pause before the first turn   3 s     turns let go by that lose     3 in a row
--   a turn lasts                 60 s     both gone                     no winner
--   network grace                 1 s     idle room expires            24 h
--
-- Containment: row level security with no policy, every client role revoked,
-- service_role granted, and every function's EXECUTE revoked from
-- public/anon/authenticated and granted to service_role, all in THIS
-- migration.
--
-- This migration also widens `rooms` with a nullable linea_room_id and replaces
-- the check rooms_exactly_one_runtime, so it lists all six runtime columns. A
-- later runtime must list every column again.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.linea_rooms (
  linea_room_id    uuid primary key default gen_random_uuid(),
  room_code        text not null,
  game             text not null,
  status           text not null default 'WAITING_OPPONENT',
  created_at       timestamptz not null default now(),
  -- Moved by commands only, never by reads: a screen left open does not keep a room alive.
  last_activity_at timestamptz not null default now(),
  closed_at        timestamptz null,

  constraint linea_rooms_game_check check (game in ('TICTACTOE', 'FOUR')),
  constraint linea_rooms_status_check
    check (status in ('WAITING_OPPONENT', 'PLAYING', 'FINISHED', 'CLOSED')),
  constraint linea_rooms_closed_at_check check ((status = 'CLOSED') = (closed_at is not null))
);

create unique index linea_rooms_room_code_unique on public.linea_rooms (room_code);
create index linea_rooms_idle_idx on public.linea_rooms (last_activity_at) where status <> 'CLOSED';

create table public.linea_room_players (
  linea_room_id        uuid not null references public.linea_rooms (linea_room_id) on delete cascade,
  -- The primary key on (room, side) is what makes a third player impossible.
  side                 text not null,
  display_name         text not null,
  display_name_key     text not null,
  -- SHA-256 of the player's opaque token; the token itself is never stored.
  token_hash           text not null,
  rematch_requested_at timestamptz null,
  series_wins          integer not null default 0,
  joined_at            timestamptz not null default now(),

  primary key (linea_room_id, side),
  constraint linea_room_players_side_check check (side in ('HOME', 'AWAY')),
  constraint linea_room_players_name_length_check check (char_length(display_name) between 1 and 40),
  constraint linea_room_players_name_key_length_check check (char_length(display_name_key) between 1 and 160),
  constraint linea_room_players_token_hash_length_check check (char_length(token_hash) between 32 and 128),
  constraint linea_room_players_series_wins_check check (series_wins >= 0)
);

create unique index linea_room_players_name_unique on public.linea_room_players (linea_room_id, display_name_key);
create unique index linea_room_players_token_hash_unique on public.linea_room_players (token_hash);

create table public.linea_room_matches (
  match_id       uuid primary key default gen_random_uuid(),
  linea_room_id  uuid not null references public.linea_rooms (linea_room_id) on delete cascade,
  number         integer not null,
  status         text not null default 'PLAYING',
  first_side     text not null,
  turn           text null,
  turn_opens_at  timestamptz null,
  turn_closes_at timestamptz null,
  home_missed    integer not null default 0,
  away_missed    integer not null default 0,
  winner         text null,
  end_reason     text null,
  created_at     timestamptz not null default now(),
  finished_at    timestamptz null,

  constraint linea_room_matches_number_check check (number >= 1),
  constraint linea_room_matches_status_check check (status in ('PLAYING', 'FINISHED', 'VOIDED')),
  constraint linea_room_matches_first_check check (first_side in ('HOME', 'AWAY')),
  constraint linea_room_matches_turn_check check (
    (status = 'PLAYING') = (turn is not null and turn_opens_at is not null and turn_closes_at is not null)
  ),
  constraint linea_room_matches_turn_side_check check (turn is null or turn in ('HOME', 'AWAY')),
  constraint linea_room_matches_winner_check check (winner is null or winner in ('HOME', 'AWAY')),
  constraint linea_room_matches_end_reason_check check (
    case status
      when 'FINISHED' then coalesce(
        (end_reason in ('LINE', 'FORFEIT') and winner is not null) or (end_reason = 'DRAW' and winner is null), false)
      when 'VOIDED' then coalesce(end_reason = 'ABANDONED' and winner is null, false)
      else end_reason is null and winner is null
    end
  ),
  constraint linea_room_matches_missed_check check (home_missed >= 0 and away_missed >= 0)
);

create unique index linea_room_matches_number_unique on public.linea_room_matches (linea_room_id, number);

-- cell_row 0 is the top row.
create table public.linea_room_moves (
  match_id  uuid not null references public.linea_room_matches (match_id) on delete cascade,
  number    integer not null,
  side      text not null,
  cell_row  integer not null,
  cell_col  integer not null,
  played_at timestamptz not null,

  primary key (match_id, number),
  constraint linea_room_moves_side_check check (side in ('HOME', 'AWAY')),
  constraint linea_room_moves_row_check check (cell_row between 0 and 5),
  constraint linea_room_moves_col_check check (cell_col between 0 and 6)
);

create unique index linea_room_moves_cell_unique on public.linea_room_moves (match_id, cell_row, cell_col);

-- ---------------------------------------------------------------------------
-- Room Registry: one more runtime type
-- ---------------------------------------------------------------------------

alter table public.rooms
  add column linea_room_id uuid null references public.linea_rooms (linea_room_id) on delete cascade;

alter table public.rooms
  drop constraint rooms_exactly_one_runtime,
  add constraint rooms_exactly_one_runtime
    check (num_nonnulls(session_id, poker_table_id, party_room_id, duel_room_id, radar_room_id, linea_room_id) = 1);

create index rooms_linea_room_id_idx on public.rooms (linea_room_id) where linea_room_id is not null;

-- ---------------------------------------------------------------------------
-- Containment: server-only, from the first instant
-- ---------------------------------------------------------------------------

alter table public.linea_rooms enable row level security;
alter table public.linea_room_players enable row level security;
alter table public.linea_room_matches enable row level security;
alter table public.linea_room_moves enable row level security;

revoke all on table
  public.linea_rooms, public.linea_room_players, public.linea_room_matches, public.linea_room_moves
  from public, anon, authenticated;
grant select, insert, update, delete on table
  public.linea_rooms, public.linea_room_players, public.linea_room_matches, public.linea_room_moves
  to service_role;

-- ---------------------------------------------------------------------------
-- Internal steps. Callers already hold the room lock.
-- ---------------------------------------------------------------------------

-- Locks the room, refuses one that is gone or idle for a day, and returns the
-- time read AFTER the lock was granted.
create function public.linea_lock_live_room(p_linea_room_id uuid)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room linea_rooms%rowtype;
  v_now  timestamptz;
begin
  select * into v_room from linea_rooms where linea_room_id = p_linea_room_id for update;
  if not found then
    raise exception 'LINEA_ROOM_NOT_FOUND';
  end if;
  v_now := clock_timestamp();
  if v_room.status = 'CLOSED' or v_room.last_activity_at < v_now - interval '24 hours' then
    raise exception 'LINEA_ROOM_CLOSED';
  end if;
  return v_now;
end;
$$;

create function public.linea_end_match(
  p_linea_room_id uuid,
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
  update linea_room_matches
  set status = case when p_reason = 'ABANDONED' then 'VOIDED' else 'FINISHED' end,
      winner = p_winner, end_reason = p_reason, finished_at = p_now,
      turn = null, turn_opens_at = null, turn_closes_at = null
  where match_id = p_match_id;
  update linea_rooms set status = 'FINISHED' where linea_room_id = p_linea_room_id;
  update linea_room_players set series_wins = series_wins + 1
  where linea_room_id = p_linea_room_id and side = p_winner;
end;
$$;

-- Brings the latest match up to the clock: turns that ran out pass to the other
-- player, or end the match.
create function public.linea_advance_room(p_linea_room_id uuid, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match  linea_room_matches%rowtype;
  v_late   text;
  v_other  text;
  v_mine   integer;
  v_theirs integer;
begin
  loop
    select * into v_match from linea_room_matches
    where linea_room_id = p_linea_room_id order by number desc limit 1;
    exit when not found or v_match.status <> 'PLAYING'
      or p_now <= v_match.turn_closes_at + interval '1 second';

    v_late := v_match.turn;
    v_other := case when v_late = 'HOME' then 'AWAY' else 'HOME' end;
    v_mine := 1 + case when v_late = 'HOME' then v_match.home_missed else v_match.away_missed end;
    v_theirs := case when v_late = 'HOME' then v_match.away_missed else v_match.home_missed end;

    update linea_room_matches
    set home_missed = home_missed + (v_late = 'HOME')::integer,
        away_missed = away_missed + (v_late = 'AWAY')::integer
    where match_id = v_match.match_id;

    if v_mine >= 3 then
      if v_theirs >= 2 then
        perform linea_end_match(p_linea_room_id, v_match.match_id, null, 'ABANDONED', p_now);
      else
        perform linea_end_match(p_linea_room_id, v_match.match_id, v_other, 'FORFEIT', p_now);
      end if;
      return;
    end if;

    update linea_room_matches
    set turn = v_other,
        turn_opens_at = turn_closes_at,
        turn_closes_at = turn_closes_at + interval '60 seconds'
    where match_id = v_match.match_id;
  end loop;
end;
$$;

-- Starts the next match: p_first moves first after the 3 s pause.
create function public.linea_open_match(p_linea_room_id uuid, p_first text, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into linea_room_matches (linea_room_id, number, first_side, turn, turn_opens_at, turn_closes_at)
  select p_linea_room_id, coalesce(max(number), 0) + 1, p_first, p_first,
         p_now + interval '3 seconds', p_now + interval '63 seconds'
  from linea_room_matches where linea_room_id = p_linea_room_id;
  update linea_rooms set status = 'PLAYING' where linea_room_id = p_linea_room_id;
  update linea_room_players set rematch_requested_at = null where linea_room_id = p_linea_room_id;
end;
$$;

-- Whether the piece just played at (p_row, p_col) is part of p_length in a row.
create function public.linea_makes_line(
  p_match_id uuid,
  p_side     text,
  p_row      integer,
  p_col      integer,
  p_length   integer
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_dir   integer[];
  v_way   integer;
  v_step  integer;
  v_count integer;
begin
  foreach v_dir slice 1 in array array[[0, 1], [1, 0], [1, 1], [1, -1]] loop
    v_count := 1;
    foreach v_way in array array[1, -1] loop
      v_step := 1;
      while exists (
        select 1 from linea_room_moves
        where match_id = p_match_id and side = p_side
          and cell_row = p_row + v_dir[1] * v_step * v_way
          and cell_col = p_col + v_dir[2] * v_step * v_way
      ) loop
        v_count := v_count + 1;
        v_step := v_step + 1;
      end loop;
    end loop;
    if v_count >= p_length then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

-- ---------------------------------------------------------------------------
-- Commands. Each failure is a named exception the repository translates.
-- ---------------------------------------------------------------------------

create function public.create_linea_room_atomically(
  p_linea_room_id    uuid,
  p_room_code        text,
  p_game             text,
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
  insert into linea_rooms (linea_room_id, room_code, game) values (p_linea_room_id, p_room_code, p_game);
  insert into linea_room_players (linea_room_id, side, display_name, display_name_key, token_hash)
  values (p_linea_room_id, 'HOME', p_display_name, p_display_name_key, p_token_hash);
  insert into rooms (room_code, linea_room_id) values (p_room_code, p_linea_room_id);
end;
$$;

create function public.join_linea_room_atomically(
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
  select linea_room_id into v_room_id from linea_rooms where room_code = p_room_code;
  if not found then
    raise exception 'LINEA_ROOM_NOT_FOUND';
  end if;
  -- The lock is what lets two people arriving at once produce one rival.
  v_now := linea_lock_live_room(v_room_id);

  if exists (select 1 from linea_room_players where linea_room_id = v_room_id and side = 'AWAY') then
    raise exception 'LINEA_ROOM_FULL';
  end if;
  if exists (
    select 1 from linea_room_players
    where linea_room_id = v_room_id and display_name_key = p_display_name_key
  ) then
    raise exception 'LINEA_NAME_TAKEN';
  end if;

  insert into linea_room_players (linea_room_id, side, display_name, display_name_key, token_hash)
  values (v_room_id, 'AWAY', p_display_name, p_display_name_key, p_token_hash);
  perform linea_open_match(v_room_id, case when random() < 0.5 then 'HOME' else 'AWAY' end, v_now);
  update linea_rooms set last_activity_at = v_now where linea_room_id = v_room_id;
  return v_room_id;
end;
$$;

-- One move. In 4 en linea only the column counts: the piece falls.
create function public.play_linea_move_atomically(
  p_linea_room_id uuid,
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
  v_match  linea_room_matches%rowtype;
  v_game   text;
  v_rows   integer;
  v_cols   integer;
  v_line   integer;
  v_row    integer;
  v_played integer;
begin
  v_now := linea_lock_live_room(p_linea_room_id);
  perform linea_advance_room(p_linea_room_id, v_now);

  if not exists (select 1 from linea_room_players where linea_room_id = p_linea_room_id and side = p_side) then
    raise exception 'LINEA_PLAYER_NOT_FOUND';
  end if;
  select * into v_match from linea_room_matches
  where linea_room_id = p_linea_room_id order by number desc limit 1;
  if not found then
    raise exception 'LINEA_NOT_READY';
  end if;
  if v_match.number is distinct from p_match_number then
    raise exception 'LINEA_STALE_MATCH';
  end if;
  if v_match.status <> 'PLAYING' then
    raise exception 'LINEA_NOT_PLAYING';
  end if;
  if v_match.turn <> p_side or v_now < v_match.turn_opens_at then
    raise exception 'LINEA_NOT_YOUR_TURN';
  end if;

  select game into v_game from linea_rooms where linea_room_id = p_linea_room_id;
  v_rows := case v_game when 'TICTACTOE' then 3 else 6 end;
  v_cols := case v_game when 'TICTACTOE' then 3 else 7 end;
  v_line := case v_game when 'TICTACTOE' then 3 else 4 end;

  if p_col is null or p_col not between 0 and v_cols - 1 then
    raise exception 'LINEA_INVALID_CELL';
  end if;
  if v_game = 'FOUR' then
    select v_rows - 1 - count(*) into v_row from linea_room_moves
    where match_id = v_match.match_id and cell_col = p_col;
    if v_row < 0 then
      raise exception 'LINEA_CELL_TAKEN';
    end if;
  else
    if p_row is null or p_row not between 0 and v_rows - 1 then
      raise exception 'LINEA_INVALID_CELL';
    end if;
    if exists (
      select 1 from linea_room_moves
      where match_id = v_match.match_id and cell_row = p_row and cell_col = p_col
    ) then
      raise exception 'LINEA_CELL_TAKEN';
    end if;
    v_row := p_row;
  end if;

  insert into linea_room_moves (match_id, number, side, cell_row, cell_col, played_at)
  select v_match.match_id, coalesce(max(number), 0) + 1, p_side, v_row, p_col, v_now
  from linea_room_moves where match_id = v_match.match_id;

  update linea_room_matches
  set home_missed = case when p_side = 'HOME' then 0 else home_missed end,
      away_missed = case when p_side = 'AWAY' then 0 else away_missed end
  where match_id = v_match.match_id;
  update linea_rooms set last_activity_at = v_now where linea_room_id = p_linea_room_id;

  if linea_makes_line(v_match.match_id, p_side, v_row, p_col, v_line) then
    perform linea_end_match(p_linea_room_id, v_match.match_id, p_side, 'LINE', v_now);
    return;
  end if;
  select count(*) into v_played from linea_room_moves where match_id = v_match.match_id;
  if v_played = v_rows * v_cols then
    perform linea_end_match(p_linea_room_id, v_match.match_id, null, 'DRAW', v_now);
    return;
  end if;

  update linea_room_matches
  set turn = case when p_side = 'HOME' then 'AWAY' else 'HOME' end,
      turn_opens_at = v_now, turn_closes_at = v_now + interval '60 seconds'
  where match_id = v_match.match_id;
end;
$$;

-- Both must ask. The request names the match it follows, so a late repeat
-- cannot start another.
create function public.request_linea_rematch_atomically(
  p_linea_room_id uuid,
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
  v_first  text;
begin
  v_now := linea_lock_live_room(p_linea_room_id);
  perform linea_advance_room(p_linea_room_id, v_now);

  if not exists (select 1 from linea_room_players where linea_room_id = p_linea_room_id and side = p_side) then
    raise exception 'LINEA_PLAYER_NOT_FOUND';
  end if;
  select max(number) into v_number from linea_room_matches where linea_room_id = p_linea_room_id;
  if v_number is null then
    raise exception 'LINEA_NOT_READY';
  end if;
  if v_number is distinct from p_match_number then
    raise exception 'LINEA_STALE_MATCH';
  end if;
  if (select status from linea_rooms where linea_room_id = p_linea_room_id) <> 'FINISHED' then
    raise exception 'LINEA_MATCH_IN_PROGRESS';
  end if;

  update linea_room_players set rematch_requested_at = coalesce(rematch_requested_at, v_now)
  where linea_room_id = p_linea_room_id and side = p_side;
  update linea_rooms set last_activity_at = v_now where linea_room_id = p_linea_room_id;

  if (select count(*) from linea_room_players
      where linea_room_id = p_linea_room_id and rematch_requested_at is not null) = 2 then
    select first_side into v_first from linea_room_matches
    where linea_room_id = p_linea_room_id and number = v_number;
    perform linea_open_match(p_linea_room_id, case when v_first = 'HOME' then 'AWAY' else 'HOME' end, v_now);
  end if;
end;
$$;

-- Brings the room up to date and returns its latest match, for the SERVER.
-- What leaves it is decided by lib/linea/projection.ts and nowhere else.
create function public.read_linea_room_atomically(p_linea_room_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now    timestamptz;
  v_result jsonb;
begin
  v_now := linea_lock_live_room(p_linea_room_id);
  perform linea_advance_room(p_linea_room_id, v_now);

  select jsonb_build_object(
    'now', floor(extract(epoch from v_now) * 1000)::bigint,
    'room', jsonb_build_object(
      'id', r.linea_room_id,
      'code', r.room_code,
      'game', r.game,
      'status', r.status,
      'players', (
        select jsonb_agg(jsonb_build_object(
          'side', p.side,
          'displayName', p.display_name,
          'rematchRequested', p.rematch_requested_at is not null,
          'seriesWins', p.series_wins
        ) order by p.side desc) -- HOME, then AWAY
        from linea_room_players p where p.linea_room_id = r.linea_room_id
      ),
      'match', (
        select jsonb_build_object(
          'number', m.number,
          'status', m.status,
          'first', m.first_side,
          'turn', m.turn,
          'turnOpensAt', floor(extract(epoch from m.turn_opens_at) * 1000)::bigint,
          'turnClosesAt', floor(extract(epoch from m.turn_closes_at) * 1000)::bigint,
          'missed', jsonb_build_object('HOME', m.home_missed, 'AWAY', m.away_missed),
          'moves', coalesce((
            select jsonb_agg(jsonb_build_object('side', s.side, 'row', s.cell_row, 'col', s.cell_col) order by s.number)
            from linea_room_moves s where s.match_id = m.match_id
          ), '[]'::jsonb),
          'winner', m.winner,
          'endReason', m.end_reason
        )
        from linea_room_matches m
        where m.linea_room_id = r.linea_room_id
        order by m.number desc
        limit 1
      )
    )
  )
  into v_result
  from linea_rooms r
  where r.linea_room_id = p_linea_room_id;

  return v_result;
end;
$$;

-- What someone holding the code may know before taking a seat. It only reads.
create function public.preview_linea_room(p_room_code text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_room linea_rooms%rowtype;
begin
  select * into v_room from linea_rooms where room_code = p_room_code;
  if not found then
    raise exception 'LINEA_ROOM_NOT_FOUND';
  end if;
  if v_room.status = 'CLOSED' or v_room.last_activity_at < now() - interval '24 hours' then
    raise exception 'LINEA_ROOM_CLOSED';
  end if;
  return jsonb_build_object(
    'game', v_room.game,
    'challenger', (
      select p.display_name from linea_room_players p
      where p.linea_room_id = v_room.linea_room_id and p.side = 'HOME'
    ),
    'open', not exists (
      select 1 from linea_room_players p
      where p.linea_room_id = v_room.linea_room_id and p.side = 'AWAY'
    )
  );
end;
$$;

-- Rooms nobody used for p_idle are erased: players, matches and moves. The bare
-- room row stays, closed, so its code is never issued again.
create function public.purge_idle_linea_rooms(p_idle interval default interval '24 hours')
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
    select r.linea_room_id from linea_rooms r
    where r.status <> 'CLOSED' and r.last_activity_at < now() - p_idle
    for update skip locked
  loop
    update linea_rooms set status = 'CLOSED', closed_at = now() where linea_room_id = v_room;
    delete from linea_room_matches where linea_room_id = v_room; -- moves cascade
    delete from linea_room_players where linea_room_id = v_room;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: exact signatures, never the bare name.
-- ---------------------------------------------------------------------------

revoke execute on function public.linea_lock_live_room(uuid) from public, anon, authenticated;
grant execute on function public.linea_lock_live_room(uuid) to service_role;

revoke execute on function public.linea_end_match(uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.linea_end_match(uuid, uuid, text, text, timestamptz) to service_role;

revoke execute on function public.linea_advance_room(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.linea_advance_room(uuid, timestamptz) to service_role;

revoke execute on function public.linea_open_match(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.linea_open_match(uuid, text, timestamptz) to service_role;

revoke execute on function public.linea_makes_line(uuid, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.linea_makes_line(uuid, text, integer, integer, integer) to service_role;

revoke execute on function public.create_linea_room_atomically(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_linea_room_atomically(uuid, text, text, text, text, text) to service_role;

revoke execute on function public.join_linea_room_atomically(text, text, text, text) from public, anon, authenticated;
grant execute on function public.join_linea_room_atomically(text, text, text, text) to service_role;

revoke execute on function public.play_linea_move_atomically(uuid, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.play_linea_move_atomically(uuid, text, integer, integer, integer) to service_role;

revoke execute on function public.request_linea_rematch_atomically(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.request_linea_rematch_atomically(uuid, text, integer) to service_role;

revoke execute on function public.read_linea_room_atomically(uuid) from public, anon, authenticated;
grant execute on function public.read_linea_room_atomically(uuid) to service_role;

revoke execute on function public.preview_linea_room(text) from public, anon, authenticated;
grant execute on function public.preview_linea_room(text) to service_role;

revoke execute on function public.purge_idle_linea_rooms(interval) from public, anon, authenticated;
grant execute on function public.purge_idle_linea_rooms(interval) to service_role;

-- ---------------------------------------------------------------------------
-- Postcondition: the migration fails instead of leaving a gap.
-- ---------------------------------------------------------------------------

do $$
declare
  v_bad   text;
  v_names text[] := array[
    'linea_lock_live_room',
    'linea_end_match',
    'linea_advance_room',
    'linea_open_match',
    'linea_makes_line',
    'create_linea_room_atomically',
    'join_linea_room_atomically',
    'play_linea_move_atomically',
    'request_linea_rematch_atomically',
    'read_linea_room_atomically',
    'preview_linea_room',
    'purge_idle_linea_rooms'];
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
      'public.linea_rooms'::regclass, 'public.linea_room_players'::regclass,
      'public.linea_room_matches'::regclass, 'public.linea_room_moves'::regclass)
  ) x
  where x.problem is not null;
  if v_bad is not null then
    raise exception 'linea table boundary postcondition failed: %', v_bad;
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
    raise exception 'linea function boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc
      where pronamespace = 'public'::regnamespace and proname = any (v_names)) <> cardinality(v_names) then
    raise exception 'linea function boundary postcondition failed: unexpected number of functions';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanup of abandoned rooms (same scheduler as the duel's).
-- ---------------------------------------------------------------------------

create extension if not exists pg_cron;
select cron.schedule('linea-idle-rooms-purge', '*/15 * * * *', 'select public.purge_idle_linea_rooms();');

do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'linea-idle-rooms-purge'
      and schedule = '*/15 * * * *'
      and active
      and command like '%public.purge_idle_linea_rooms()%'
  ) then
    raise exception 'linea purge postcondition failed: the scheduled job is missing or inactive';
  end if;
end;
$$;

commit;
