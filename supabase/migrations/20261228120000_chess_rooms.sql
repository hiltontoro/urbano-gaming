-- Migration: 20261228120000_chess_rooms
-- Chess, 1 vs 1 without a host, on the clock.
--
-- A room is one Room Registry code and two players at most (HOME created it,
-- AWAY joined with the code), with 5, 10 or 15 minutes for each player's whole
-- game. A coin toss decides who plays white first; each rematch swaps colours.
--
-- The rules of how the pieces move are NOT written here. They live in
-- lib/chess/engine.ts: the server works out the move and the position after it,
-- and play_chess_move_atomically stores them only if the match is still at the
-- position they were worked out from (p_ply). Only the server can call it.
--
-- Time belongs to the database. Every function that reads or changes a room
-- first locks the room row, then brings it up to date with the clock
-- (chess_advance_room): whoever's time ran out has lost, or drawn if the other
-- one has nothing left to mate with. No background job moves a game along; the
-- one scheduled job only erases rooms nobody has used for a day.
--
-- The seats, clocks and endings are written once more in lib/chess/rules.ts for
-- the in-memory repository; __tests__/helpers/chessRoomRepositoryContract.ts
-- holds both to one behaviour. Change them together.
--
-- The clocks start only after each side's first move: until then nobody loses
-- time and no flag falls, so whoever created the room is not on the clock while
-- still sharing the link.
--
--   pause before white may move   3 s     idle room expires   24 h
--   network grace                 1 s
--
-- Containment: row level security with no policy, every client role revoked,
-- service_role granted, and every function's EXECUTE revoked from
-- public/anon/authenticated and granted to service_role, all in THIS
-- migration.
--
-- This migration also widens `rooms` with a nullable chess_room_id and replaces
-- the check rooms_exactly_one_runtime, so it lists all seven runtime columns. A
-- later runtime must list every column again.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.chess_rooms (
  chess_room_id    uuid primary key default gen_random_uuid(),
  room_code        text not null,
  minutes          integer not null,
  status           text not null default 'WAITING_OPPONENT',
  created_at       timestamptz not null default now(),
  -- Moved by commands only, never by reads: a screen left open does not keep a room alive.
  last_activity_at timestamptz not null default now(),
  closed_at        timestamptz null,

  constraint chess_rooms_minutes_check check (minutes in (5, 10, 15)),
  constraint chess_rooms_status_check
    check (status in ('WAITING_OPPONENT', 'PLAYING', 'FINISHED', 'CLOSED')),
  constraint chess_rooms_closed_at_check check ((status = 'CLOSED') = (closed_at is not null))
);

create unique index chess_rooms_room_code_unique on public.chess_rooms (room_code);
create index chess_rooms_idle_idx on public.chess_rooms (last_activity_at) where status <> 'CLOSED';

create table public.chess_room_players (
  chess_room_id        uuid not null references public.chess_rooms (chess_room_id) on delete cascade,
  -- The primary key on (room, side) is what makes a third player impossible.
  side                 text not null,
  display_name         text not null,
  display_name_key     text not null,
  -- SHA-256 of the player's opaque token; the token itself is never stored.
  token_hash           text not null,
  rematch_requested_at timestamptz null,
  series_wins          integer not null default 0,
  joined_at            timestamptz not null default now(),

  primary key (chess_room_id, side),
  constraint chess_room_players_side_check check (side in ('HOME', 'AWAY')),
  constraint chess_room_players_name_length_check check (char_length(display_name) between 1 and 40),
  constraint chess_room_players_name_key_length_check check (char_length(display_name_key) between 1 and 160),
  constraint chess_room_players_token_hash_length_check check (char_length(token_hash) between 32 and 128),
  constraint chess_room_players_series_wins_check check (series_wins >= 0)
);

create unique index chess_room_players_name_unique on public.chess_room_players (chess_room_id, display_name_key);
create unique index chess_room_players_token_hash_unique on public.chess_room_players (token_hash);

create table public.chess_room_matches (
  match_id        uuid primary key default gen_random_uuid(),
  chess_room_id   uuid not null references public.chess_rooms (chess_room_id) on delete cascade,
  number          integer not null,
  status          text not null default 'PLAYING',
  white_side      text not null,
  fen             text not null,
  -- "e2e4", "e7e8q", oldest first: its length is the number of half moves.
  moves           text[] not null default '{}',
  -- Position keys since the last capture or pawn move, for repetition.
  seen            text[] not null,
  -- Time left; for the side to move, as it was when its turn opened.
  home_ms         integer not null,
  away_ms         integer not null,
  turn            text null,
  turn_opens_at   timestamptz null,
  home_can_mate   boolean not null default true,
  away_can_mate   boolean not null default true,
  draw_offered_by text null,
  winner          text null,
  end_reason      text null,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz null,

  constraint chess_room_matches_number_check check (number >= 1),
  constraint chess_room_matches_status_check check (status in ('PLAYING', 'FINISHED')),
  constraint chess_room_matches_white_check check (white_side in ('HOME', 'AWAY')),
  constraint chess_room_matches_fen_check check (char_length(fen) between 10 and 120),
  constraint chess_room_matches_time_check check (home_ms >= 0 and away_ms >= 0),
  constraint chess_room_matches_turn_check check (
    (status = 'PLAYING') = (turn is not null and turn_opens_at is not null)
  ),
  constraint chess_room_matches_turn_side_check check (turn is null or turn in ('HOME', 'AWAY')),
  constraint chess_room_matches_draw_check check (
    draw_offered_by is null or (status = 'PLAYING' and draw_offered_by in ('HOME', 'AWAY'))
  ),
  constraint chess_room_matches_winner_check check (winner is null or winner in ('HOME', 'AWAY')),
  constraint chess_room_matches_end_reason_check check (
    case status
      when 'FINISHED' then coalesce(
        (end_reason in ('CHECKMATE', 'RESIGN', 'TIMEOUT') and winner is not null)
        or (end_reason in ('STALEMATE', 'REPETITION', 'FIFTY_MOVES', 'MATERIAL', 'AGREEMENT', 'TIMEOUT_MATERIAL')
            and winner is null),
        false)
      else end_reason is null and winner is null
    end
  )
);

create unique index chess_room_matches_number_unique on public.chess_room_matches (chess_room_id, number);

-- ---------------------------------------------------------------------------
-- Room Registry: one more runtime type
-- ---------------------------------------------------------------------------

alter table public.rooms
  add column chess_room_id uuid null references public.chess_rooms (chess_room_id) on delete cascade;

alter table public.rooms
  drop constraint rooms_exactly_one_runtime,
  add constraint rooms_exactly_one_runtime
    check (num_nonnulls(
      session_id, poker_table_id, party_room_id, duel_room_id, radar_room_id, linea_room_id, chess_room_id) = 1);

create index rooms_chess_room_id_idx on public.rooms (chess_room_id) where chess_room_id is not null;

-- ---------------------------------------------------------------------------
-- Containment: server-only, from the first instant
-- ---------------------------------------------------------------------------

alter table public.chess_rooms enable row level security;
alter table public.chess_room_players enable row level security;
alter table public.chess_room_matches enable row level security;

revoke all on table public.chess_rooms, public.chess_room_players, public.chess_room_matches
  from public, anon, authenticated;
grant select, insert, update, delete on table
  public.chess_rooms, public.chess_room_players, public.chess_room_matches
  to service_role;

-- ---------------------------------------------------------------------------
-- Internal steps. Callers already hold the room lock.
-- ---------------------------------------------------------------------------

-- Locks the room, refuses one that is gone or idle for a day, and returns the
-- time read AFTER the lock was granted.
create function public.chess_lock_live_room(p_chess_room_id uuid)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room chess_rooms%rowtype;
  v_now  timestamptz;
begin
  select * into v_room from chess_rooms where chess_room_id = p_chess_room_id for update;
  if not found then
    raise exception 'CHESS_ROOM_NOT_FOUND';
  end if;
  v_now := clock_timestamp();
  if v_room.status = 'CLOSED' or v_room.last_activity_at < v_now - interval '24 hours' then
    raise exception 'CHESS_ROOM_CLOSED';
  end if;
  return v_now;
end;
$$;

-- What a clock shows at p_now if it has been running since p_since.
create function public.chess_time_left(p_ms integer, p_since timestamptz, p_now timestamptz)
returns integer
language sql
immutable
security invoker
set search_path = public
as $$
  select greatest(p_ms - greatest(0, floor(extract(epoch from (p_now - p_since)) * 1000)::bigint), 0)::integer;
$$;

-- Ends the match, stopping the clock that was running where it is. Until both
-- have moved none was running.
create function public.chess_end_match(
  p_chess_room_id uuid,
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
  update chess_room_matches
  set home_ms = case when turn = 'HOME' and cardinality(moves) >= 2
                     then chess_time_left(home_ms, turn_opens_at, p_now) else home_ms end,
      away_ms = case when turn = 'AWAY' and cardinality(moves) >= 2
                     then chess_time_left(away_ms, turn_opens_at, p_now) else away_ms end,
      status = 'FINISHED', winner = p_winner, end_reason = p_reason, finished_at = p_now,
      turn = null, turn_opens_at = null, draw_offered_by = null
  where match_id = p_match_id;
  update chess_rooms set status = 'FINISHED' where chess_room_id = p_chess_room_id;
  update chess_room_players set series_wins = series_wins + 1
  where chess_room_id = p_chess_room_id and side = p_winner;
end;
$$;

-- Brings the latest match up to the clock.
create function public.chess_advance_room(p_chess_room_id uuid, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match chess_room_matches%rowtype;
  v_left  integer;
begin
  select * into v_match from chess_room_matches
  where chess_room_id = p_chess_room_id order by number desc limit 1;
  -- No flag falls before both have made their first move.
  if not found or v_match.status <> 'PLAYING' or cardinality(v_match.moves) < 2 then
    return;
  end if;
  v_left := case when v_match.turn = 'HOME' then v_match.home_ms else v_match.away_ms end;
  if p_now <= v_match.turn_opens_at + (v_left + 1000) * interval '1 millisecond' then
    return;
  end if;
  if v_match.turn = 'HOME' and v_match.away_can_mate then
    perform chess_end_match(p_chess_room_id, v_match.match_id, 'AWAY', 'TIMEOUT', p_now);
  elsif v_match.turn = 'AWAY' and v_match.home_can_mate then
    perform chess_end_match(p_chess_room_id, v_match.match_id, 'HOME', 'TIMEOUT', p_now);
  else
    perform chess_end_match(p_chess_room_id, v_match.match_id, null, 'TIMEOUT_MATERIAL', p_now);
  end if;
end;
$$;

-- Starts the next match: white may move after the 3 s pause.
create function public.chess_open_match(p_chess_room_id uuid, p_white text, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_ms integer;
begin
  select minutes * 60000 into v_ms from chess_rooms where chess_room_id = p_chess_room_id;
  insert into chess_room_matches
    (chess_room_id, number, white_side, fen, seen, home_ms, away_ms, turn, turn_opens_at)
  select p_chess_room_id, coalesce(max(number), 0) + 1, p_white,
         'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
         array['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -'],
         v_ms, v_ms, p_white, p_now + interval '3 seconds'
  from chess_room_matches where chess_room_id = p_chess_room_id;
  update chess_rooms set status = 'PLAYING' where chess_room_id = p_chess_room_id;
  update chess_room_players set rematch_requested_at = null where chess_room_id = p_chess_room_id;
end;
$$;

-- The latest match, if this player is seated and it is the one named and still going.
create function public.chess_running_match(p_chess_room_id uuid, p_side text, p_match_number integer)
returns public.chess_room_matches
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match chess_room_matches%rowtype;
begin
  if not exists (select 1 from chess_room_players where chess_room_id = p_chess_room_id and side = p_side) then
    raise exception 'CHESS_PLAYER_NOT_FOUND';
  end if;
  select * into v_match from chess_room_matches
  where chess_room_id = p_chess_room_id order by number desc limit 1;
  if not found then
    raise exception 'CHESS_NOT_READY';
  end if;
  if v_match.number is distinct from p_match_number then
    raise exception 'CHESS_STALE_MATCH';
  end if;
  if v_match.status <> 'PLAYING' then
    raise exception 'CHESS_NOT_PLAYING';
  end if;
  return v_match;
end;
$$;

-- ---------------------------------------------------------------------------
-- Commands. Each failure is a named exception the repository translates.
-- ---------------------------------------------------------------------------

create function public.create_chess_room_atomically(
  p_chess_room_id    uuid,
  p_room_code        text,
  p_minutes          integer,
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
  insert into chess_rooms (chess_room_id, room_code, minutes) values (p_chess_room_id, p_room_code, p_minutes);
  insert into chess_room_players (chess_room_id, side, display_name, display_name_key, token_hash)
  values (p_chess_room_id, 'HOME', p_display_name, p_display_name_key, p_token_hash);
  insert into rooms (room_code, chess_room_id) values (p_room_code, p_chess_room_id);
end;
$$;

create function public.join_chess_room_atomically(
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
  select chess_room_id into v_room_id from chess_rooms where room_code = p_room_code;
  if not found then
    raise exception 'CHESS_ROOM_NOT_FOUND';
  end if;
  -- The lock is what lets two people arriving at once produce one rival.
  v_now := chess_lock_live_room(v_room_id);

  if exists (select 1 from chess_room_players where chess_room_id = v_room_id and side = 'AWAY') then
    raise exception 'CHESS_ROOM_FULL';
  end if;
  if exists (
    select 1 from chess_room_players
    where chess_room_id = v_room_id and display_name_key = p_display_name_key
  ) then
    raise exception 'CHESS_NAME_TAKEN';
  end if;

  insert into chess_room_players (chess_room_id, side, display_name, display_name_key, token_hash)
  values (v_room_id, 'AWAY', p_display_name, p_display_name_key, p_token_hash);
  perform chess_open_match(v_room_id, case when random() < 0.5 then 'HOME' else 'AWAY' end, v_now);
  update chess_rooms set last_activity_at = v_now where chess_room_id = v_room_id;
  return v_room_id;
end;
$$;

-- Stores a move the server worked out from the position after p_ply half moves.
create function public.play_chess_move_atomically(
  p_chess_room_id uuid,
  p_side          text,
  p_match_number  integer,
  p_ply           integer,
  p_uci           text,
  p_fen           text,
  p_key           text,
  p_irreversible  boolean,
  p_winner        text,
  p_end_reason    text,
  p_home_can_mate boolean,
  p_away_can_mate boolean
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now   timestamptz;
  v_match chess_room_matches%rowtype;
begin
  v_now := chess_lock_live_room(p_chess_room_id);
  perform chess_advance_room(p_chess_room_id, v_now);
  v_match := chess_running_match(p_chess_room_id, p_side, p_match_number);

  if v_match.turn <> p_side or v_now < v_match.turn_opens_at then
    raise exception 'CHESS_NOT_YOUR_TURN';
  end if;
  if cardinality(v_match.moves) is distinct from p_ply then
    raise exception 'CHESS_STALE_POSITION';
  end if;

  -- Every value on the right is the row before this move: each one's first is free.
  update chess_room_matches
  set home_ms = case when p_side = 'HOME' and cardinality(moves) >= 2
                     then chess_time_left(home_ms, turn_opens_at, v_now) else home_ms end,
      away_ms = case when p_side = 'AWAY' and cardinality(moves) >= 2
                     then chess_time_left(away_ms, turn_opens_at, v_now) else away_ms end,
      moves = array_append(moves, p_uci),
      fen = p_fen,
      seen = case when p_irreversible then array[p_key] else array_append(seen, p_key) end,
      home_can_mate = p_home_can_mate,
      away_can_mate = p_away_can_mate,
      -- Moving turns the rival's offer down; one's own stays for the rival to answer.
      draw_offered_by = case when draw_offered_by = p_side then draw_offered_by end,
      turn = case when p_side = 'HOME' then 'AWAY' else 'HOME' end,
      turn_opens_at = v_now
  where match_id = v_match.match_id;
  update chess_rooms set last_activity_at = v_now where chess_room_id = p_chess_room_id;

  if p_end_reason is not null then
    perform chess_end_match(p_chess_room_id, v_match.match_id, p_winner, p_end_reason, v_now);
  end if;
end;
$$;

create function public.resign_chess_match_atomically(
  p_chess_room_id uuid,
  p_side          text,
  p_match_number  integer
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now   timestamptz;
  v_match chess_room_matches%rowtype;
begin
  v_now := chess_lock_live_room(p_chess_room_id);
  perform chess_advance_room(p_chess_room_id, v_now);
  v_match := chess_running_match(p_chess_room_id, p_side, p_match_number);

  update chess_rooms set last_activity_at = v_now where chess_room_id = p_chess_room_id;
  perform chess_end_match(
    p_chess_room_id, v_match.match_id, case when p_side = 'HOME' then 'AWAY' else 'HOME' end, 'RESIGN', v_now);
end;
$$;

-- Offering a draw to someone who offered one accepts it.
create function public.answer_chess_draw_atomically(
  p_chess_room_id uuid,
  p_side          text,
  p_match_number  integer,
  p_action        text
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now     timestamptz;
  v_match   chess_room_matches%rowtype;
  v_offered boolean;
begin
  v_now := chess_lock_live_room(p_chess_room_id);
  perform chess_advance_room(p_chess_room_id, v_now);
  v_match := chess_running_match(p_chess_room_id, p_side, p_match_number);

  if p_action is null or p_action not in ('OFFER', 'ACCEPT', 'DECLINE') then
    raise exception 'CHESS_INVALID_DRAW_ACTION';
  end if;
  v_offered := coalesce(v_match.draw_offered_by <> p_side, false);
  if p_action = 'OFFER' and not v_offered then
    update chess_room_matches set draw_offered_by = p_side where match_id = v_match.match_id;
  elsif not v_offered then
    raise exception 'CHESS_NO_DRAW_OFFER';
  elsif p_action = 'DECLINE' then
    update chess_room_matches set draw_offered_by = null where match_id = v_match.match_id;
  else
    perform chess_end_match(p_chess_room_id, v_match.match_id, null, 'AGREEMENT', v_now);
  end if;
  update chess_rooms set last_activity_at = v_now where chess_room_id = p_chess_room_id;
end;
$$;

-- Both must ask. The request names the match it follows, so a late repeat
-- cannot start another.
create function public.request_chess_rematch_atomically(
  p_chess_room_id uuid,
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
  v_white  text;
begin
  v_now := chess_lock_live_room(p_chess_room_id);
  perform chess_advance_room(p_chess_room_id, v_now);

  if not exists (select 1 from chess_room_players where chess_room_id = p_chess_room_id and side = p_side) then
    raise exception 'CHESS_PLAYER_NOT_FOUND';
  end if;
  select max(number) into v_number from chess_room_matches where chess_room_id = p_chess_room_id;
  if v_number is null then
    raise exception 'CHESS_NOT_READY';
  end if;
  if v_number is distinct from p_match_number then
    raise exception 'CHESS_STALE_MATCH';
  end if;
  if (select status from chess_rooms where chess_room_id = p_chess_room_id) <> 'FINISHED' then
    raise exception 'CHESS_MATCH_IN_PROGRESS';
  end if;

  update chess_room_players set rematch_requested_at = coalesce(rematch_requested_at, v_now)
  where chess_room_id = p_chess_room_id and side = p_side;
  update chess_rooms set last_activity_at = v_now where chess_room_id = p_chess_room_id;

  if (select count(*) from chess_room_players
      where chess_room_id = p_chess_room_id and rematch_requested_at is not null) = 2 then
    select white_side into v_white from chess_room_matches
    where chess_room_id = p_chess_room_id and number = v_number;
    perform chess_open_match(p_chess_room_id, case when v_white = 'HOME' then 'AWAY' else 'HOME' end, v_now);
  end if;
end;
$$;

-- Brings the room up to date and returns its latest match, for the SERVER.
-- What leaves it is decided by lib/chess/projection.ts and nowhere else.
create function public.read_chess_room_atomically(p_chess_room_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now    timestamptz;
  v_result jsonb;
begin
  v_now := chess_lock_live_room(p_chess_room_id);
  perform chess_advance_room(p_chess_room_id, v_now);

  select jsonb_build_object(
    'now', floor(extract(epoch from v_now) * 1000)::bigint,
    'room', jsonb_build_object(
      'id', r.chess_room_id,
      'code', r.room_code,
      'minutes', r.minutes,
      'status', r.status,
      'players', (
        select jsonb_agg(jsonb_build_object(
          'side', p.side,
          'displayName', p.display_name,
          'rematchRequested', p.rematch_requested_at is not null,
          'seriesWins', p.series_wins
        ) order by p.side desc) -- HOME, then AWAY
        from chess_room_players p where p.chess_room_id = r.chess_room_id
      ),
      'match', (
        select jsonb_build_object(
          'number', m.number,
          'status', m.status,
          'white', m.white_side,
          'fen', m.fen,
          'moves', to_jsonb(m.moves),
          'seen', to_jsonb(m.seen),
          'clockMs', jsonb_build_object('HOME', m.home_ms, 'AWAY', m.away_ms),
          'turn', m.turn,
          'turnOpensAt', floor(extract(epoch from m.turn_opens_at) * 1000)::bigint,
          'canMate', jsonb_build_object('HOME', m.home_can_mate, 'AWAY', m.away_can_mate),
          'drawOfferedBy', m.draw_offered_by,
          'winner', m.winner,
          'endReason', m.end_reason
        )
        from chess_room_matches m
        where m.chess_room_id = r.chess_room_id
        order by m.number desc
        limit 1
      )
    )
  )
  into v_result
  from chess_rooms r
  where r.chess_room_id = p_chess_room_id;

  return v_result;
end;
$$;

-- What someone holding the code may know before taking a seat. It only reads.
create function public.preview_chess_room(p_room_code text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_room chess_rooms%rowtype;
begin
  select * into v_room from chess_rooms where room_code = p_room_code;
  if not found then
    raise exception 'CHESS_ROOM_NOT_FOUND';
  end if;
  if v_room.status = 'CLOSED' or v_room.last_activity_at < now() - interval '24 hours' then
    raise exception 'CHESS_ROOM_CLOSED';
  end if;
  return jsonb_build_object(
    'challenger', (
      select p.display_name from chess_room_players p
      where p.chess_room_id = v_room.chess_room_id and p.side = 'HOME'
    ),
    'open', not exists (
      select 1 from chess_room_players p
      where p.chess_room_id = v_room.chess_room_id and p.side = 'AWAY'
    ),
    'minutes', v_room.minutes
  );
end;
$$;

-- Rooms nobody used for p_idle are erased: players and matches. The bare room
-- row stays, closed, so its code is never issued again.
create function public.purge_idle_chess_rooms(p_idle interval default interval '24 hours')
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
    select r.chess_room_id from chess_rooms r
    where r.status <> 'CLOSED' and r.last_activity_at < now() - p_idle
    for update skip locked
  loop
    update chess_rooms set status = 'CLOSED', closed_at = now() where chess_room_id = v_room;
    delete from chess_room_matches where chess_room_id = v_room;
    delete from chess_room_players where chess_room_id = v_room;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: exact signatures, never the bare name.
-- ---------------------------------------------------------------------------

revoke execute on function public.chess_lock_live_room(uuid) from public, anon, authenticated;
grant execute on function public.chess_lock_live_room(uuid) to service_role;

revoke execute on function public.chess_time_left(integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.chess_time_left(integer, timestamptz, timestamptz) to service_role;

revoke execute on function public.chess_end_match(uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.chess_end_match(uuid, uuid, text, text, timestamptz) to service_role;

revoke execute on function public.chess_advance_room(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.chess_advance_room(uuid, timestamptz) to service_role;

revoke execute on function public.chess_open_match(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.chess_open_match(uuid, text, timestamptz) to service_role;

revoke execute on function public.chess_running_match(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.chess_running_match(uuid, text, integer) to service_role;

revoke execute on function public.create_chess_room_atomically(uuid, text, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.create_chess_room_atomically(uuid, text, integer, text, text, text) to service_role;

revoke execute on function public.join_chess_room_atomically(text, text, text, text) from public, anon, authenticated;
grant execute on function public.join_chess_room_atomically(text, text, text, text) to service_role;

revoke execute on function public.play_chess_move_atomically(uuid, text, integer, integer, text, text, text, boolean, text, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.play_chess_move_atomically(uuid, text, integer, integer, text, text, text, boolean, text, text, boolean, boolean) to service_role;

revoke execute on function public.resign_chess_match_atomically(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.resign_chess_match_atomically(uuid, text, integer) to service_role;

revoke execute on function public.answer_chess_draw_atomically(uuid, text, integer, text) from public, anon, authenticated;
grant execute on function public.answer_chess_draw_atomically(uuid, text, integer, text) to service_role;

revoke execute on function public.request_chess_rematch_atomically(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.request_chess_rematch_atomically(uuid, text, integer) to service_role;

revoke execute on function public.read_chess_room_atomically(uuid) from public, anon, authenticated;
grant execute on function public.read_chess_room_atomically(uuid) to service_role;

revoke execute on function public.preview_chess_room(text) from public, anon, authenticated;
grant execute on function public.preview_chess_room(text) to service_role;

revoke execute on function public.purge_idle_chess_rooms(interval) from public, anon, authenticated;
grant execute on function public.purge_idle_chess_rooms(interval) to service_role;

-- ---------------------------------------------------------------------------
-- Postcondition: the migration fails instead of leaving a gap.
-- ---------------------------------------------------------------------------

do $$
declare
  v_bad   text;
  v_names text[] := array[
    'chess_lock_live_room',
    'chess_time_left',
    'chess_end_match',
    'chess_advance_room',
    'chess_open_match',
    'chess_running_match',
    'create_chess_room_atomically',
    'join_chess_room_atomically',
    'play_chess_move_atomically',
    'resign_chess_match_atomically',
    'answer_chess_draw_atomically',
    'request_chess_rematch_atomically',
    'read_chess_room_atomically',
    'preview_chess_room',
    'purge_idle_chess_rooms'];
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
      'public.chess_rooms'::regclass, 'public.chess_room_players'::regclass,
      'public.chess_room_matches'::regclass)
  ) x
  where x.problem is not null;
  if v_bad is not null then
    raise exception 'chess table boundary postcondition failed: %', v_bad;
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
    raise exception 'chess function boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc
      where pronamespace = 'public'::regnamespace and proname = any (v_names)) <> cardinality(v_names) then
    raise exception 'chess function boundary postcondition failed: unexpected number of functions';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanup of abandoned rooms (same scheduler as the duel's).
-- ---------------------------------------------------------------------------

create extension if not exists pg_cron;
select cron.schedule('chess-idle-rooms-purge', '*/15 * * * *', 'select public.purge_idle_chess_rooms();');

do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'chess-idle-rooms-purge'
      and schedule = '*/15 * * * *'
      and active
      and command like '%public.purge_idle_chess_rooms()%'
  ) then
    raise exception 'chess purge postcondition failed: the scheduled job is missing or inactive';
  end if;
end;
$$;

commit;
