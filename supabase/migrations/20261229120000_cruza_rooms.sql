-- Migration: 20261229120000_cruza_rooms
-- URBANO Cruza, 1 vs 1 without a host: both fill the same crossword by turns.
--
-- A room is one Room Registry code and two players at most (HOME created it,
-- AWAY joined with the code), with 1, 2 or 3 minutes for each turn. A coin toss
-- decides who starts; each rematch brings another crossword and swaps who
-- starts.
--
-- What a turn scores and which letters a hand gets are NOT written here. They
-- live in lib/cruza/rules.ts: the server works the turn out from the answers,
-- and play_cruza_turn_atomically stores it only if the match is still at the
-- turn it was worked out from (p_turn_number). Only the server can call it, and
-- only the server can read the answers (cruza_puzzles).
--
-- The crosswords themselves are NOT in this repository. They are loaded into
-- cruza_puzzles by hand, from a private file; with none loaded, no room can be
-- created.
--
-- Time belongs to the database. Every function that reads or changes a room
-- first locks the room row, then brings it up to date with the clock
-- (cruza_advance_room): a turn that ran out passes, and the third one in a row
-- lost by the same player gives the match to the rival. No background job moves
-- a game along; the one scheduled job only erases rooms nobody has used for a
-- day.
--
-- The seats, turns and endings are written once more in lib/cruza/rules.ts for
-- the in-memory repository; __tests__/helpers/cruzaRoomRepositoryContract.ts
-- holds both to one behaviour. Change them together.
--
--   pause before the first turn   3 s     turns lost in a row to lose   3
--   network grace                 2 s     idle room expires            24 h
--
-- Containment: row level security with no policy, every client role revoked,
-- service_role granted, and every function's EXECUTE revoked from
-- public/anon/authenticated and granted to service_role, all in THIS
-- migration.
--
-- This migration also widens `rooms` with a nullable cruza_room_id and replaces
-- the check rooms_exactly_one_runtime, so it lists all eight runtime columns. A
-- later runtime must list every column again.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.cruza_puzzles (
  puzzle_id  uuid primary key default gen_random_uuid(),
  -- The name the loading file uses, so that loading it again duplicates nothing.
  slug       text not null,
  title      text not null,
  grid_rows  integer not null,
  grid_cols  integer not null,
  -- [{"answer", "clue", "row", "col", "dir": "H" | "V"}]
  words      jsonb not null,
  -- A crossword is retired, never deleted: matches point at it.
  active     boolean not null default true,
  created_at timestamptz not null default now(),

  constraint cruza_puzzles_slug_check check (char_length(slug) between 1 and 60),
  constraint cruza_puzzles_title_check check (char_length(title) between 1 and 60),
  constraint cruza_puzzles_size_check check (grid_rows between 3 and 10 and grid_cols between 3 and 9),
  constraint cruza_puzzles_words_check check (
    case when jsonb_typeof(words) = 'array' then jsonb_array_length(words) between 2 and 40 else false end
  )
);

create unique index cruza_puzzles_slug_unique on public.cruza_puzzles (slug);

create table public.cruza_rooms (
  cruza_room_id    uuid primary key default gen_random_uuid(),
  room_code        text not null,
  turn_seconds     integer not null,
  status           text not null default 'WAITING_OPPONENT',
  created_at       timestamptz not null default now(),
  -- Moved by commands only, never by reads: a screen left open does not keep a room alive.
  last_activity_at timestamptz not null default now(),
  closed_at        timestamptz null,

  constraint cruza_rooms_turn_seconds_check check (turn_seconds in (60, 120, 180)),
  constraint cruza_rooms_status_check
    check (status in ('WAITING_OPPONENT', 'PLAYING', 'FINISHED', 'CLOSED')),
  constraint cruza_rooms_closed_at_check check ((status = 'CLOSED') = (closed_at is not null))
);

create unique index cruza_rooms_room_code_unique on public.cruza_rooms (room_code);
create index cruza_rooms_idle_idx on public.cruza_rooms (last_activity_at) where status <> 'CLOSED';

create table public.cruza_room_players (
  cruza_room_id        uuid not null references public.cruza_rooms (cruza_room_id) on delete cascade,
  -- The primary key on (room, side) is what makes a third player impossible.
  side                 text not null,
  display_name         text not null,
  display_name_key     text not null,
  -- SHA-256 of the player's opaque token; the token itself is never stored.
  token_hash           text not null,
  rematch_requested_at timestamptz null,
  series_wins          integer not null default 0,
  joined_at            timestamptz not null default now(),

  primary key (cruza_room_id, side),
  constraint cruza_room_players_side_check check (side in ('HOME', 'AWAY')),
  constraint cruza_room_players_name_length_check check (char_length(display_name) between 1 and 40),
  constraint cruza_room_players_name_key_length_check check (char_length(display_name_key) between 1 and 160),
  constraint cruza_room_players_token_hash_length_check check (char_length(token_hash) between 32 and 128),
  constraint cruza_room_players_series_wins_check check (series_wins >= 0)
);

create unique index cruza_room_players_name_unique on public.cruza_room_players (cruza_room_id, display_name_key);
create unique index cruza_room_players_token_hash_unique on public.cruza_room_players (token_hash);

create table public.cruza_room_matches (
  match_id      uuid primary key default gen_random_uuid(),
  cruza_room_id uuid not null references public.cruza_rooms (cruza_room_id) on delete cascade,
  number        integer not null,
  status        text not null default 'PLAYING',
  puzzle_id     uuid not null references public.cruza_puzzles (puzzle_id),
  starter       text not null,
  -- Cell number (row * cols + col) -> the side that filled it.
  filled        jsonb not null default '{}'::jsonb,
  -- The letters each one holds.
  home_rack     text not null,
  away_rack     text not null,
  home_score    integer not null default 0,
  away_score    integer not null default 0,
  -- Turns in a row lost to the clock.
  home_missed   integer not null default 0,
  away_missed   integer not null default 0,
  turn          text null,
  turn_number   integer not null default 1,
  turn_opens_at timestamptz null,
  -- What the last turn did: nothing in it is secret.
  last_turn     jsonb null,
  winner        text null,
  end_reason    text null,
  created_at    timestamptz not null default now(),
  finished_at   timestamptz null,

  constraint cruza_room_matches_number_check check (number >= 1),
  constraint cruza_room_matches_status_check check (status in ('PLAYING', 'FINISHED')),
  constraint cruza_room_matches_starter_check check (starter in ('HOME', 'AWAY')),
  constraint cruza_room_matches_rack_check check (char_length(home_rack) <= 5 and char_length(away_rack) <= 5),
  constraint cruza_room_matches_counts_check check (
    home_score >= 0 and away_score >= 0 and home_missed >= 0 and away_missed >= 0 and turn_number >= 1
  ),
  constraint cruza_room_matches_turn_check check (
    (status = 'PLAYING') = (turn is not null and turn_opens_at is not null)
  ),
  constraint cruza_room_matches_turn_side_check check (turn is null or turn in ('HOME', 'AWAY')),
  constraint cruza_room_matches_winner_check check (winner is null or winner in ('HOME', 'AWAY')),
  constraint cruza_room_matches_end_reason_check check (
    case status
      when 'FINISHED' then coalesce(
        end_reason = 'FILLED' or (end_reason in ('RESIGN', 'ABANDONED') and winner is not null), false)
      else end_reason is null and winner is null
    end
  )
);

create unique index cruza_room_matches_number_unique on public.cruza_room_matches (cruza_room_id, number);
create index cruza_room_matches_puzzle_idx on public.cruza_room_matches (puzzle_id);

-- ---------------------------------------------------------------------------
-- Room Registry: one more runtime type
-- ---------------------------------------------------------------------------

alter table public.rooms
  add column cruza_room_id uuid null references public.cruza_rooms (cruza_room_id) on delete cascade;

alter table public.rooms
  drop constraint rooms_exactly_one_runtime,
  add constraint rooms_exactly_one_runtime
    check (num_nonnulls(
      session_id, poker_table_id, party_room_id, duel_room_id, radar_room_id, linea_room_id, chess_room_id,
      cruza_room_id) = 1);

create index rooms_cruza_room_id_idx on public.rooms (cruza_room_id) where cruza_room_id is not null;

-- ---------------------------------------------------------------------------
-- Containment: server-only, from the first instant
-- ---------------------------------------------------------------------------

alter table public.cruza_puzzles enable row level security;
alter table public.cruza_rooms enable row level security;
alter table public.cruza_room_players enable row level security;
alter table public.cruza_room_matches enable row level security;

revoke all on table public.cruza_puzzles, public.cruza_rooms, public.cruza_room_players, public.cruza_room_matches
  from public, anon, authenticated;
grant select, insert, update, delete on table
  public.cruza_puzzles, public.cruza_rooms, public.cruza_room_players, public.cruza_room_matches
  to service_role;

-- ---------------------------------------------------------------------------
-- Internal steps. Callers already hold the room lock.
-- ---------------------------------------------------------------------------

-- Locks the room, refuses one that is gone or idle for a day, and returns the
-- time read AFTER the lock was granted.
create function public.cruza_lock_live_room(p_cruza_room_id uuid)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room cruza_rooms%rowtype;
  v_now  timestamptz;
begin
  select * into v_room from cruza_rooms where cruza_room_id = p_cruza_room_id for update;
  if not found then
    raise exception 'CRUZA_ROOM_NOT_FOUND';
  end if;
  v_now := clock_timestamp();
  if v_room.status = 'CLOSED' or v_room.last_activity_at < v_now - interval '24 hours' then
    raise exception 'CRUZA_ROOM_CLOSED';
  end if;
  return v_now;
end;
$$;

create function public.cruza_end_match(
  p_cruza_room_id uuid,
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
  update cruza_room_matches
  set status = 'FINISHED', winner = p_winner, end_reason = p_reason, finished_at = p_now,
      turn = null, turn_opens_at = null
  where match_id = p_match_id;
  update cruza_rooms set status = 'FINISHED' where cruza_room_id = p_cruza_room_id;
  update cruza_room_players set series_wins = series_wins + 1
  where cruza_room_id = p_cruza_room_id and side = p_winner;
end;
$$;

-- Brings the latest match up to the clock: every turn that ran out passes.
create function public.cruza_advance_room(p_cruza_room_id uuid, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match  cruza_room_matches%rowtype;
  v_length interval;
  v_side   text;
  v_rival  text;
  v_missed integer;
begin
  select turn_seconds * interval '1 second' into v_length from cruza_rooms where cruza_room_id = p_cruza_room_id;
  loop
    select * into v_match from cruza_room_matches
    where cruza_room_id = p_cruza_room_id order by number desc limit 1;
    exit when not found or v_match.status <> 'PLAYING';
    exit when p_now <= v_match.turn_opens_at + v_length + interval '2 seconds';

    v_side := v_match.turn;
    v_rival := case when v_side = 'HOME' then 'AWAY' else 'HOME' end;
    v_missed := case when v_side = 'HOME' then v_match.home_missed else v_match.away_missed end + 1;
    update cruza_room_matches
    set home_missed = case when v_side = 'HOME' then v_missed else home_missed end,
        away_missed = case when v_side = 'AWAY' then v_missed else away_missed end,
        last_turn = jsonb_build_object(
          'side', v_side, 'cells', '[]'::jsonb, 'words', '[]'::jsonb, 'wrong', 0, 'points', 0, 'missed', true)
    where match_id = v_match.match_id;

    if v_missed >= 3 then
      perform cruza_end_match(p_cruza_room_id, v_match.match_id, v_rival, 'ABANDONED', p_now);
      exit;
    end if;
    -- The rival plays next unless they hold no letter.
    update cruza_room_matches
    set turn = case when (case when v_rival = 'HOME' then home_rack else away_rack end) <> ''
                    then v_rival else v_side end,
        turn_number = turn_number + 1,
        turn_opens_at = turn_opens_at + v_length
    where match_id = v_match.match_id;
  end loop;
end;
$$;

-- Starts the next match: the starter may play after the 3 s pause.
create function public.cruza_open_match(
  p_cruza_room_id uuid,
  p_puzzle_id     uuid,
  p_starter       text,
  p_home_rack     text,
  p_away_rack     text,
  p_now           timestamptz
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into cruza_room_matches
    (cruza_room_id, number, puzzle_id, starter, home_rack, away_rack, turn, turn_opens_at)
  select p_cruza_room_id, coalesce(max(number), 0) + 1, p_puzzle_id, p_starter, p_home_rack, p_away_rack,
         p_starter, p_now + interval '3 seconds'
  from cruza_room_matches where cruza_room_id = p_cruza_room_id;
  update cruza_rooms set status = 'PLAYING' where cruza_room_id = p_cruza_room_id;
  update cruza_room_players set rematch_requested_at = null where cruza_room_id = p_cruza_room_id;
end;
$$;

-- The latest match, if this player is seated and it is the one named and still going.
create function public.cruza_running_match(p_cruza_room_id uuid, p_side text, p_match_number integer)
returns public.cruza_room_matches
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match cruza_room_matches%rowtype;
begin
  if not exists (select 1 from cruza_room_players where cruza_room_id = p_cruza_room_id and side = p_side) then
    raise exception 'CRUZA_PLAYER_NOT_FOUND';
  end if;
  select * into v_match from cruza_room_matches
  where cruza_room_id = p_cruza_room_id order by number desc limit 1;
  if not found then
    raise exception 'CRUZA_NOT_READY';
  end if;
  if v_match.number is distinct from p_match_number then
    raise exception 'CRUZA_STALE_MATCH';
  end if;
  if v_match.status <> 'PLAYING' then
    raise exception 'CRUZA_NOT_PLAYING';
  end if;
  return v_match;
end;
$$;

-- ---------------------------------------------------------------------------
-- Commands. Each failure is a named exception the repository translates.
-- ---------------------------------------------------------------------------

create function public.create_cruza_room_atomically(
  p_cruza_room_id    uuid,
  p_room_code        text,
  p_turn_seconds     integer,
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
  insert into cruza_rooms (cruza_room_id, room_code, turn_seconds)
  values (p_cruza_room_id, p_room_code, p_turn_seconds);
  insert into cruza_room_players (cruza_room_id, side, display_name, display_name_key, token_hash)
  values (p_cruza_room_id, 'HOME', p_display_name, p_display_name_key, p_token_hash);
  insert into rooms (room_code, cruza_room_id) values (p_room_code, p_cruza_room_id);
end;
$$;

-- The last four arguments are how the first match starts, worked out by the server.
create function public.join_cruza_room_atomically(
  p_room_code        text,
  p_display_name     text,
  p_display_name_key text,
  p_token_hash       text,
  p_puzzle_id        uuid,
  p_starter          text,
  p_home_rack        text,
  p_away_rack        text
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
  select cruza_room_id into v_room_id from cruza_rooms where room_code = p_room_code;
  if not found then
    raise exception 'CRUZA_ROOM_NOT_FOUND';
  end if;
  -- The lock is what lets two people arriving at once produce one rival.
  v_now := cruza_lock_live_room(v_room_id);

  if exists (select 1 from cruza_room_players where cruza_room_id = v_room_id and side = 'AWAY') then
    raise exception 'CRUZA_ROOM_FULL';
  end if;
  if exists (
    select 1 from cruza_room_players
    where cruza_room_id = v_room_id and display_name_key = p_display_name_key
  ) then
    raise exception 'CRUZA_NAME_TAKEN';
  end if;

  insert into cruza_room_players (cruza_room_id, side, display_name, display_name_key, token_hash)
  values (v_room_id, 'AWAY', p_display_name, p_display_name_key, p_token_hash);
  perform cruza_open_match(v_room_id, p_puzzle_id, p_starter, p_home_rack, p_away_rack, v_now);
  update cruza_rooms set last_activity_at = v_now where cruza_room_id = v_room_id;
  return v_room_id;
end;
$$;

-- Stores a turn the server worked out from the match as it was at p_turn_number.
create function public.play_cruza_turn_atomically(
  p_cruza_room_id uuid,
  p_side          text,
  p_match_number  integer,
  p_turn_number   integer,
  p_cells         integer[],
  p_words         integer[],
  p_wrong         integer,
  p_points        integer,
  p_home_rack     text,
  p_away_rack     text,
  p_next          text,
  p_finished      boolean
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now   timestamptz;
  v_match cruza_room_matches%rowtype;
begin
  v_now := cruza_lock_live_room(p_cruza_room_id);
  perform cruza_advance_room(p_cruza_room_id, v_now);
  v_match := cruza_running_match(p_cruza_room_id, p_side, p_match_number);

  if v_match.turn <> p_side or v_now < v_match.turn_opens_at then
    raise exception 'CRUZA_NOT_YOUR_TURN';
  end if;
  if v_match.turn_number is distinct from p_turn_number then
    raise exception 'CRUZA_STALE_TURN';
  end if;

  update cruza_room_matches
  set filled = filled
        || coalesce((select jsonb_object_agg(c::text, p_side) from unnest(p_cells) as c), '{}'::jsonb),
      home_rack = p_home_rack,
      away_rack = p_away_rack,
      home_score = home_score + case when p_side = 'HOME' then p_points else 0 end,
      away_score = away_score + case when p_side = 'AWAY' then p_points else 0 end,
      home_missed = case when p_side = 'HOME' then 0 else home_missed end,
      away_missed = case when p_side = 'AWAY' then 0 else away_missed end,
      last_turn = jsonb_build_object(
        'side', p_side, 'cells', to_jsonb(p_cells), 'words', to_jsonb(p_words),
        'wrong', p_wrong, 'points', p_points, 'missed', false),
      turn = p_next,
      turn_number = turn_number + 1,
      turn_opens_at = v_now
  where match_id = v_match.match_id
  returning * into v_match;
  update cruza_rooms set last_activity_at = v_now where cruza_room_id = p_cruza_room_id;

  if p_finished then
    perform cruza_end_match(
      p_cruza_room_id, v_match.match_id,
      case when v_match.home_score > v_match.away_score then 'HOME'
           when v_match.away_score > v_match.home_score then 'AWAY' end,
      'FILLED', v_now);
  end if;
end;
$$;

create function public.resign_cruza_match_atomically(
  p_cruza_room_id uuid,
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
  v_match cruza_room_matches%rowtype;
begin
  v_now := cruza_lock_live_room(p_cruza_room_id);
  perform cruza_advance_room(p_cruza_room_id, v_now);
  v_match := cruza_running_match(p_cruza_room_id, p_side, p_match_number);
  update cruza_rooms set last_activity_at = v_now where cruza_room_id = p_cruza_room_id;
  perform cruza_end_match(
    p_cruza_room_id, v_match.match_id, case when p_side = 'HOME' then 'AWAY' else 'HOME' end, 'RESIGN', v_now);
end;
$$;

-- Both must ask. The request names the match it follows, so a late repeat
-- cannot start another.
create function public.request_cruza_rematch_atomically(
  p_cruza_room_id uuid,
  p_side          text,
  p_match_number  integer,
  p_puzzle_id     uuid,
  p_starter       text,
  p_home_rack     text,
  p_away_rack     text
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
  v_now := cruza_lock_live_room(p_cruza_room_id);
  perform cruza_advance_room(p_cruza_room_id, v_now);

  if not exists (select 1 from cruza_room_players where cruza_room_id = p_cruza_room_id and side = p_side) then
    raise exception 'CRUZA_PLAYER_NOT_FOUND';
  end if;
  select max(number) into v_number from cruza_room_matches where cruza_room_id = p_cruza_room_id;
  if v_number is null then
    raise exception 'CRUZA_NOT_READY';
  end if;
  if v_number is distinct from p_match_number then
    raise exception 'CRUZA_STALE_MATCH';
  end if;
  if (select status from cruza_rooms where cruza_room_id = p_cruza_room_id) <> 'FINISHED' then
    raise exception 'CRUZA_MATCH_IN_PROGRESS';
  end if;

  update cruza_room_players set rematch_requested_at = coalesce(rematch_requested_at, v_now)
  where cruza_room_id = p_cruza_room_id and side = p_side;
  update cruza_rooms set last_activity_at = v_now where cruza_room_id = p_cruza_room_id;

  if (select count(*) from cruza_room_players
      where cruza_room_id = p_cruza_room_id and rematch_requested_at is not null) = 2 then
    perform cruza_open_match(p_cruza_room_id, p_puzzle_id, p_starter, p_home_rack, p_away_rack, v_now);
  end if;
end;
$$;

-- Brings the room up to date and returns its latest match and that match's
-- crossword, answers included, for the SERVER. What leaves it is decided by
-- lib/cruza/projection.ts and nowhere else.
create function public.read_cruza_room_atomically(p_cruza_room_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now    timestamptz;
  v_result jsonb;
begin
  v_now := cruza_lock_live_room(p_cruza_room_id);
  perform cruza_advance_room(p_cruza_room_id, v_now);

  select jsonb_build_object(
    'now', floor(extract(epoch from v_now) * 1000)::bigint,
    'room', jsonb_build_object(
      'id', r.cruza_room_id,
      'code', r.room_code,
      'turnSeconds', r.turn_seconds,
      'status', r.status,
      'players', (
        select jsonb_agg(jsonb_build_object(
          'side', p.side,
          'displayName', p.display_name,
          'rematchRequested', p.rematch_requested_at is not null,
          'seriesWins', p.series_wins
        ) order by p.side desc) -- HOME, then AWAY
        from cruza_room_players p where p.cruza_room_id = r.cruza_room_id
      ),
      'match', (
        select jsonb_build_object(
          'number', m.number,
          'status', m.status,
          'puzzleId', m.puzzle_id,
          'starter', m.starter,
          'filled', m.filled,
          'racks', jsonb_build_object('HOME', m.home_rack, 'AWAY', m.away_rack),
          'scores', jsonb_build_object('HOME', m.home_score, 'AWAY', m.away_score),
          'missed', jsonb_build_object('HOME', m.home_missed, 'AWAY', m.away_missed),
          'turn', m.turn,
          'turnNumber', m.turn_number,
          'turnOpensAt', floor(extract(epoch from m.turn_opens_at) * 1000)::bigint,
          'last', m.last_turn,
          'winner', m.winner,
          'endReason', m.end_reason
        )
        from cruza_room_matches m
        where m.cruza_room_id = r.cruza_room_id
        order by m.number desc
        limit 1
      )
    ),
    'puzzle', (
      select jsonb_build_object(
        'id', z.puzzle_id, 'title', z.title, 'rows', z.grid_rows, 'cols', z.grid_cols, 'words', z.words)
      from cruza_room_matches m
      join cruza_puzzles z on z.puzzle_id = m.puzzle_id
      where m.cruza_room_id = r.cruza_room_id
      order by m.number desc
      limit 1
    )
  )
  into v_result
  from cruza_rooms r
  where r.cruza_room_id = p_cruza_room_id;

  return v_result;
end;
$$;

-- What someone holding the code may know before taking a seat. It only reads.
create function public.preview_cruza_room(p_room_code text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_room cruza_rooms%rowtype;
begin
  select * into v_room from cruza_rooms where room_code = p_room_code;
  if not found then
    raise exception 'CRUZA_ROOM_NOT_FOUND';
  end if;
  if v_room.status = 'CLOSED' or v_room.last_activity_at < now() - interval '24 hours' then
    raise exception 'CRUZA_ROOM_CLOSED';
  end if;
  return jsonb_build_object(
    'challenger', (
      select p.display_name from cruza_room_players p
      where p.cruza_room_id = v_room.cruza_room_id and p.side = 'HOME'
    ),
    'open', not exists (
      select 1 from cruza_room_players p
      where p.cruza_room_id = v_room.cruza_room_id and p.side = 'AWAY'
    ),
    'turnSeconds', v_room.turn_seconds
  );
end;
$$;

-- A crossword at random, for the SERVER: one the room has not played while any
-- is left, else any but its latest. Null when none is loaded.
create function public.pick_cruza_puzzle(p_cruza_room_id uuid default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_latest uuid;
  v_result jsonb;
begin
  select puzzle_id into v_latest from cruza_room_matches
  where cruza_room_id = p_cruza_room_id order by number desc limit 1;

  select jsonb_build_object(
    'id', z.puzzle_id, 'title', z.title, 'rows', z.grid_rows, 'cols', z.grid_cols, 'words', z.words)
  into v_result
  from cruza_puzzles z
  where z.active
  order by
    exists (select 1 from cruza_room_matches m
            where m.cruza_room_id = p_cruza_room_id and m.puzzle_id = z.puzzle_id),
    z.puzzle_id is not distinct from v_latest,
    random()
  limit 1;

  return v_result;
end;
$$;

-- Rooms nobody used for p_idle are erased: players and matches. The bare room
-- row stays, closed, so its code is never issued again.
create function public.purge_idle_cruza_rooms(p_idle interval default interval '24 hours')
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
    select r.cruza_room_id from cruza_rooms r
    where r.status <> 'CLOSED' and r.last_activity_at < now() - p_idle
    for update skip locked
  loop
    update cruza_rooms set status = 'CLOSED', closed_at = now() where cruza_room_id = v_room;
    delete from cruza_room_matches where cruza_room_id = v_room;
    delete from cruza_room_players where cruza_room_id = v_room;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: exact signatures, never the bare name.
-- ---------------------------------------------------------------------------

revoke execute on function public.cruza_lock_live_room(uuid) from public, anon, authenticated;
grant execute on function public.cruza_lock_live_room(uuid) to service_role;

revoke execute on function public.cruza_end_match(uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.cruza_end_match(uuid, uuid, text, text, timestamptz) to service_role;

revoke execute on function public.cruza_advance_room(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.cruza_advance_room(uuid, timestamptz) to service_role;

revoke execute on function public.cruza_open_match(uuid, uuid, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.cruza_open_match(uuid, uuid, text, text, text, timestamptz) to service_role;

revoke execute on function public.cruza_running_match(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.cruza_running_match(uuid, text, integer) to service_role;

revoke execute on function public.create_cruza_room_atomically(uuid, text, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.create_cruza_room_atomically(uuid, text, integer, text, text, text) to service_role;

revoke execute on function public.join_cruza_room_atomically(text, text, text, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.join_cruza_room_atomically(text, text, text, text, uuid, text, text, text) to service_role;

revoke execute on function public.play_cruza_turn_atomically(uuid, text, integer, integer, integer[], integer[], integer, integer, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.play_cruza_turn_atomically(uuid, text, integer, integer, integer[], integer[], integer, integer, text, text, text, boolean) to service_role;

revoke execute on function public.resign_cruza_match_atomically(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.resign_cruza_match_atomically(uuid, text, integer) to service_role;

revoke execute on function public.request_cruza_rematch_atomically(uuid, text, integer, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.request_cruza_rematch_atomically(uuid, text, integer, uuid, text, text, text) to service_role;

revoke execute on function public.read_cruza_room_atomically(uuid) from public, anon, authenticated;
grant execute on function public.read_cruza_room_atomically(uuid) to service_role;

revoke execute on function public.preview_cruza_room(text) from public, anon, authenticated;
grant execute on function public.preview_cruza_room(text) to service_role;

revoke execute on function public.pick_cruza_puzzle(uuid) from public, anon, authenticated;
grant execute on function public.pick_cruza_puzzle(uuid) to service_role;

revoke execute on function public.purge_idle_cruza_rooms(interval) from public, anon, authenticated;
grant execute on function public.purge_idle_cruza_rooms(interval) to service_role;

-- ---------------------------------------------------------------------------
-- Postcondition: the migration fails instead of leaving a gap.
-- ---------------------------------------------------------------------------

do $$
declare
  v_bad   text;
  v_names text[] := array[
    'cruza_lock_live_room',
    'cruza_end_match',
    'cruza_advance_room',
    'cruza_open_match',
    'cruza_running_match',
    'create_cruza_room_atomically',
    'join_cruza_room_atomically',
    'play_cruza_turn_atomically',
    'resign_cruza_match_atomically',
    'request_cruza_rematch_atomically',
    'read_cruza_room_atomically',
    'preview_cruza_room',
    'pick_cruza_puzzle',
    'purge_idle_cruza_rooms'];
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
      'public.cruza_puzzles'::regclass, 'public.cruza_rooms'::regclass,
      'public.cruza_room_players'::regclass, 'public.cruza_room_matches'::regclass)
  ) x
  where x.problem is not null;
  if v_bad is not null then
    raise exception 'cruza table boundary postcondition failed: %', v_bad;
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
    raise exception 'cruza function boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc
      where pronamespace = 'public'::regnamespace and proname = any (v_names)) <> cardinality(v_names) then
    raise exception 'cruza function boundary postcondition failed: unexpected number of functions';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanup of abandoned rooms (same scheduler as the duel's).
-- ---------------------------------------------------------------------------

create extension if not exists pg_cron;
select cron.schedule('cruza-idle-rooms-purge', '*/15 * * * *', 'select public.purge_idle_cruza_rooms();');

do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'cruza-idle-rooms-purge'
      and schedule = '*/15 * * * *'
      and active
      and command like '%public.purge_idle_cruza_rooms()%'
  ) then
    raise exception 'cruza purge postcondition failed: the scheduled job is missing or inactive';
  end if;
end;
$$;

commit;
