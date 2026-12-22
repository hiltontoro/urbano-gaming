-- Migration: 20261215120000_duel_rooms_without_host
-- Host-less 1-vs-1 quiz duel: engine and persistence.
--
-- A duel room is one Room Registry code, two players at most (HOME created it,
-- AWAY joined with the code) and a series of matches. The platform knows every
-- correct answer, checks, scores and declares the winner; nobody hosts. This
-- does not touch the hosted Duel (duels, duel_responses, duel_math_*), which
-- stays exactly as it is.
--
-- Two categories are not bank categories. `sorprendeme` mixes every active
-- question of the bank. `matematicas` asks generated arithmetic (the hosted
-- Math Duel's operations and difficulty, copied into duel_math_fixture and
-- duel_math_sudden_death): it is always offered, its rounds are answered with
-- a number, and they have no bank question. The generation lives here because
-- the next round opens inside duel_advance_room, in the same transaction.
--
-- Time belongs to the database. Every function that reads or changes a room
-- first locks the room row, then brings it up to date with the clock
-- (duel_advance_room): expired rounds are resolved and the next one opened, in
-- the same transaction. No background job moves a game along. The one
-- scheduled job only erases rooms nobody has used for a day.
--
-- The same rules are written once more in lib/duel/rules.ts for the in-memory
-- repository; __tests__/helpers/duelRoomRepositoryContract.ts holds both to
-- one behaviour. Change them together.
--
--   countdown before round 1   3 s      standard rounds        5 or 10 (the creator's choice)
--   a round stays open        15 s      network grace          1 s
--   pause before next round    4 s      idle room expires     24 h
--   a category is offered with at least 10 active questions (matematicas always)
--
-- A match cannot run out of questions, however long it goes: once the room has
-- seen every active question of the category, the one used longest ago is asked
-- again, and the arithmetic of sudden death is generated.
--
-- A bank question may carry a picture: only its file name is stored (the file is
-- served from public/duel/img/), and the name must be opaque, 8 to 64 lowercase
-- letters and digits with at least one digit, then .svg, .png or .webp. The same
-- shape is written in lib/duel/images.ts and public/duelo.js.
--
-- Containment: row level security with no policy, every client role revoked,
-- service_role granted, and every function's EXECUTE revoked from
-- public/anon/authenticated and granted to service_role, all in THIS
-- migration, so no window exists where a client role can reach any of it.
--
-- It is dated after 20261208215947_restrict_poker_server_objects_to_service_role
-- so that it applies in order on a database that already has that file.
--
-- This migration also widens `rooms` with a nullable duel_room_id and replaces
-- the check rooms_exactly_one_runtime. It runs after
-- 20261208170000_party_rooms_and_papelitos_matches, which replaced that same
-- check, so the one here lists all four runtime columns. A later runtime must
-- list every column again.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- The question bank. Content is loaded from a private file by
-- scripts/loadDuelQuestions.ts; no question is part of this repository.
create table public.duel_questions (
  question_id   uuid primary key default gen_random_uuid(),
  -- A category key (lib/duel/categories.ts). Only the shape is checked here,
  -- so adding a category never needs a schema change.
  category      text not null,
  prompt        text not null,
  options       jsonb not null,
  correct_index integer not null,
  active        boolean not null default true,
  -- File name of the question's picture, or none.
  image         text null,
  created_at    timestamptz not null default now(),

  constraint duel_questions_category_check check (category ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- The mix and the arithmetic are not bank categories.
  constraint duel_questions_reserved_category_check check (category not in ('sorprendeme', 'matematicas')),
  constraint duel_questions_prompt_check check (char_length(prompt) between 1 and 300),
  constraint duel_questions_options_check check (
    case when jsonb_typeof(options) = 'array'
      then jsonb_array_length(options) = 4
           and not jsonb_path_exists(options, '$[*] ? (@.type() != "string")')
      else false
    end
  ),
  constraint duel_questions_correct_index_check check (correct_index between 0 and 3),
  constraint duel_questions_image_check check (
    image is null or (image ~ '^[a-z0-9]{8,64}\.(svg|png|webp)$' and image ~ '[0-9]')
  )
);

-- What makes two questions the same one. Many share their words and differ by
-- their picture; two without a picture and with the same words are one.
create unique index duel_questions_identity_unique
  on public.duel_questions (category, prompt, image) nulls not distinct;
create index duel_questions_active_category_idx on public.duel_questions (category) where active;

create table public.duel_rooms (
  duel_room_id     uuid primary key default gen_random_uuid(),
  room_code        text not null,
  -- The category the NEXT match will use; each match keeps its own.
  category         text not null,
  -- Questions per match before sudden death: chosen at creation, kept by every rematch.
  question_count   integer not null default 5,
  status           text not null default 'WAITING_OPPONENT',
  created_at       timestamptz not null default now(),
  -- Moved by commands only, never by reads: a screen left open does not keep a room alive.
  last_activity_at timestamptz not null default now(),
  closed_at        timestamptz null,

  constraint duel_rooms_status_check
    check (status in ('WAITING_OPPONENT', 'CONFIRMING', 'PLAYING', 'FINISHED', 'CLOSED')),
  constraint duel_rooms_category_check check (category ~ '^[a-z][a-z0-9_]{0,39}$'),
  constraint duel_rooms_question_count_check check (question_count in (5, 10)),
  constraint duel_rooms_closed_at_check check ((status = 'CLOSED') = (closed_at is not null))
);

create unique index duel_rooms_room_code_unique on public.duel_rooms (room_code);
create index duel_rooms_idle_idx on public.duel_rooms (last_activity_at) where status <> 'CLOSED';

create table public.duel_room_players (
  duel_room_id         uuid not null references public.duel_rooms (duel_room_id) on delete cascade,
  -- The primary key on (room, side) is what makes a third player impossible.
  side                 text not null,
  display_name         text not null,
  -- Computed by the application (the same function the in-memory model uses)
  -- so both always agree on what "the same name" means.
  display_name_key     text not null,
  -- SHA-256 of the player's opaque token; the token itself is never stored.
  token_hash           text not null,
  confirmed_at         timestamptz null,
  rematch_requested_at timestamptz null,
  series_wins          integer not null default 0,
  joined_at            timestamptz not null default now(),

  primary key (duel_room_id, side),
  constraint duel_room_players_side_check check (side in ('HOME', 'AWAY')),
  constraint duel_room_players_name_length_check check (char_length(display_name) between 1 and 40),
  constraint duel_room_players_name_key_length_check check (char_length(display_name_key) between 1 and 160),
  constraint duel_room_players_token_hash_length_check check (char_length(token_hash) between 32 and 128),
  constraint duel_room_players_series_wins_check check (series_wins >= 0)
);

create unique index duel_room_players_name_unique on public.duel_room_players (duel_room_id, display_name_key);
create unique index duel_room_players_token_hash_unique on public.duel_room_players (token_hash);

create table public.duel_room_matches (
  match_id     uuid primary key default gen_random_uuid(),
  duel_room_id uuid not null references public.duel_rooms (duel_room_id) on delete cascade,
  number       integer not null,
  category     text not null,
  status       text not null default 'PLAYING',
  home_score   integer not null default 0,
  away_score   integer not null default 0,
  winner       text null,
  started_at   timestamptz not null,
  finished_at  timestamptz null,

  constraint duel_room_matches_number_check check (number >= 1),
  constraint duel_room_matches_status_check check (status in ('PLAYING', 'FINISHED', 'VOIDED')),
  constraint duel_room_matches_winner_check check (winner is null or winner in ('HOME', 'AWAY')),
  constraint duel_room_matches_winner_iff_finished_check check ((status = 'FINISHED') = (winner is not null)),
  constraint duel_room_matches_finished_at_check check ((status = 'PLAYING') = (finished_at is null)),
  constraint duel_room_matches_score_check check (home_score >= 0 and away_score >= 0)
);

create unique index duel_room_matches_number_unique on public.duel_room_matches (duel_room_id, number);
create unique index duel_room_matches_one_playing_per_room
  on public.duel_room_matches (duel_room_id) where status = 'PLAYING';

-- A round keeps its own copy of what was asked: the prompt, the options as they
-- were shuffled and which one is correct. Editing the bank never rewrites a
-- game. answer_type NUMBER (no options, correct_answer is the number itself,
-- no bank question) is what the generated arithmetic challenges use.
create table public.duel_room_rounds (
  round_id       uuid primary key default gen_random_uuid(),
  match_id       uuid not null references public.duel_room_matches (match_id) on delete cascade,
  duel_room_id   uuid not null references public.duel_rooms (duel_room_id) on delete cascade,
  number         integer not null,
  phase          text not null,
  answer_type    text not null,
  question_id    uuid null references public.duel_questions (question_id) on delete set null,
  prompt         text not null,
  options        jsonb null,
  -- The round's own copy of the question's picture.
  image          text null,
  -- CHOICE: index into options. NUMBER: the number.
  correct_answer integer not null,
  opens_at       timestamptz not null,
  closes_at      timestamptz not null,
  resolved_at    timestamptz null,

  constraint duel_room_rounds_number_check check (number >= 1),
  constraint duel_room_rounds_phase_check check (phase in ('STANDARD', 'SUDDEN_DEATH')),
  constraint duel_room_rounds_answer_type_check check (answer_type in ('CHOICE', 'NUMBER')),
  constraint duel_room_rounds_window_check check (closes_at > opens_at),
  constraint duel_room_rounds_shape_check check (
    case answer_type
      when 'CHOICE' then
        case when jsonb_typeof(options) = 'array'
          then correct_answer >= 0 and correct_answer < jsonb_array_length(options)
          else false
        end
      else options is null
    end
  ),
  -- A generated challenge has no question of the bank behind it.
  constraint duel_room_rounds_number_has_no_question_check check (answer_type = 'CHOICE' or question_id is null),
  constraint duel_room_rounds_image_check check (
    image is null
    or (answer_type = 'CHOICE' and image ~ '^[a-z0-9]{8,64}\.(svg|png|webp)$' and image ~ '[0-9]')
  )
);

create unique index duel_room_rounds_number_unique on public.duel_room_rounds (match_id, number);
create unique index duel_room_rounds_one_open_per_match
  on public.duel_room_rounds (match_id) where resolved_at is null;
create index duel_room_rounds_room_question_idx on public.duel_room_rounds (duel_room_id, question_id);

create table public.duel_room_answers (
  round_id    uuid not null references public.duel_room_rounds (round_id) on delete cascade,
  side        text not null,
  answer      integer not null,
  is_correct  boolean not null,
  answered_at timestamptz not null,

  -- One answer per player and round.
  primary key (round_id, side),
  constraint duel_room_answers_side_check check (side in ('HOME', 'AWAY'))
);

-- Reports are about questions, so they outlive the room they came from.
create table public.duel_question_reports (
  report_id    uuid primary key default gen_random_uuid(),
  question_id  uuid not null references public.duel_questions (question_id) on delete cascade,
  duel_room_id uuid null references public.duel_rooms (duel_room_id) on delete set null,
  side         text not null,
  created_at   timestamptz not null default now(),

  constraint duel_question_reports_side_check check (side in ('HOME', 'AWAY'))
);

create unique index duel_question_reports_once_per_player
  on public.duel_question_reports (question_id, duel_room_id, side);

-- ---------------------------------------------------------------------------
-- Room Registry: one more runtime type
-- ---------------------------------------------------------------------------

alter table public.rooms
  add column duel_room_id uuid null references public.duel_rooms (duel_room_id) on delete cascade;

alter table public.rooms
  drop constraint rooms_exactly_one_runtime,
  add constraint rooms_exactly_one_runtime
    check (num_nonnulls(session_id, poker_table_id, party_room_id, duel_room_id) = 1);

create index rooms_duel_room_id_idx on public.rooms (duel_room_id) where duel_room_id is not null;

-- ---------------------------------------------------------------------------
-- Containment: server-only, from the first instant
-- ---------------------------------------------------------------------------

alter table public.duel_questions enable row level security;
alter table public.duel_rooms enable row level security;
alter table public.duel_room_players enable row level security;
alter table public.duel_room_matches enable row level security;
alter table public.duel_room_rounds enable row level security;
alter table public.duel_room_answers enable row level security;
alter table public.duel_question_reports enable row level security;

revoke all on table
  public.duel_questions, public.duel_rooms, public.duel_room_players, public.duel_room_matches,
  public.duel_room_rounds, public.duel_room_answers, public.duel_question_reports
  from public, anon, authenticated;
grant select, insert, update, delete on table
  public.duel_questions, public.duel_rooms, public.duel_room_players, public.duel_room_matches,
  public.duel_room_rounds, public.duel_room_answers, public.duel_question_reports
  to service_role;

-- ---------------------------------------------------------------------------
-- Internal steps. Callers already hold the room lock.
-- ---------------------------------------------------------------------------

create function public.duel_category_is_offered(p_category text)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select p_category = 'matematicas'
    or (
      select count(*) >= 10
      from duel_questions q
      where q.active and (p_category = 'sorprendeme' or q.category = p_category)
    );
$$;

-- Locks the room, refuses one that is gone or idle for a day, and returns the
-- time read AFTER the lock was granted, so commands on a room never go back in
-- time with respect to each other.
create function public.duel_lock_live_room(p_duel_room_id uuid)
returns timestamptz
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room duel_rooms%rowtype;
  v_now  timestamptz;
begin
  select * into v_room from duel_rooms where duel_room_id = p_duel_room_id for update;
  if not found then
    raise exception 'DUEL_ROOM_NOT_FOUND';
  end if;
  v_now := clock_timestamp();
  if v_room.status = 'CLOSED' or v_room.last_activity_at < v_now - interval '24 hours' then
    raise exception 'DUEL_ROOM_CLOSED';
  end if;
  return v_now;
end;
$$;

-- The hosted Math Duel's standard operations (lib/session/mathDuelFixture.ts),
-- with the same wording and answers: "a little tricky" integer arithmetic a
-- person can do in fifteen seconds without a calculator, division always exact.
-- The five standard rounds draw from here. lib/duel/mathRounds.ts holds the
-- same list for the in-memory repository, and __tests__/duelMathParity.test.ts
-- checks the two lists, the hosted one and every answer against each other.
create function public.duel_math_fixture()
returns table (prompt text, answer integer)
language sql
immutable
security invoker
set search_path = public
as $$
  select f.prompt, f.answer
  from (values
    ('14 × 6', 84),
    ('23 + 58', 81),
    ('144 ÷ 12', 12),
    ('9 × 9 − 17', 64),
    ('37 + 26 + 15', 78),
    ('100 − 63', 37),
    ('7 × 13', 91),
    ('8² − 5²', 39),
    ('156 ÷ 4', 39),
    ('12 × 11 − 40', 92),
    ('6 × 7 + 8 × 3', 66),
    ('225 ÷ 15', 15),
    ('19 + 24 × 2', 67),
    ('13²', 169),
    ('84 − 29', 55),
    ('15 × 4 − 18', 42),
    ('72 ÷ 8 + 11', 20),
    ('9 × 12', 108),
    ('48 + 37 − 22', 63),
    ('16 × 5', 80),
    ('11² − 21', 100),
    ('132 ÷ 6', 22),
    ('27 + 15 × 3', 72),
    ('17 × 6 − 30', 72),
    ('9 × 9 + 9', 90),
    ('210 ÷ 7', 30),
    ('45 − 18 + 26', 53),
    ('14 × 8', 112),
    ('6³ ÷ 4', 54),
    ('33 + 29 + 18', 80)
  ) as f(prompt, answer);
$$;

-- One sudden-death operation, from the hosted Math Duel's five templates over
-- their own bounded ranges (multiplication, addition, subtraction, exact
-- division and a product minus a number). Sudden death has no cap, so it
-- cannot come from a finite list.
create function public.duel_math_sudden_death()
returns table (prompt text, answer integer)
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_a integer;
  v_b integer;
  v_c integer;
begin
  case floor(random() * 5)::integer
    when 0 then
      v_a := 12 + floor(random() * 76)::integer;
      v_b := 2 + floor(random() * 11)::integer;
      return query select format('%s × %s', v_a, v_b), v_a * v_b;
    when 1 then
      v_a := 20 + floor(random() * 180)::integer;
      v_b := 10 + floor(random() * 90)::integer;
      return query select format('%s + %s', v_a, v_b), v_a + v_b;
    when 2 then
      v_a := 50 + floor(random() * 150)::integer;
      v_b := 5 + floor(random() * (v_a - 4))::integer;
      return query select format('%s − %s', v_a, v_b), v_a - v_b;
    when 3 then
      v_b := 2 + floor(random() * 11)::integer;
      v_c := 4 + floor(random() * 20)::integer; -- the quotient
      return query select format('%s ÷ %s', v_b * v_c, v_b), v_c;
    else
      v_a := 6 + floor(random() * 15)::integer;
      v_b := 6 + floor(random() * 15)::integer;
      v_c := 2 + floor(random() * 20)::integer;
      return query select format('%s × %s − %s', v_a, v_b, v_c), v_a * v_b - v_c;
  end case;
end;
$$;

-- Opens the next round. The category `matematicas` generates an arithmetic
-- challenge: the standard rounds draw an operation the room has not seen (once
-- all have been seen, the one used longest ago), sudden death generates one
-- the match has not had. Any other category draws a bank question the room has
-- not seen, or the one used longest ago, shuffles its options and stores them
-- with the round. Returns false when the bank has no active question for the
-- category.
create function public.duel_open_round(
  p_duel_room_id uuid,
  p_match_id     uuid,
  p_category     text,
  p_number       integer,
  p_opens_at     timestamptz
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_question duel_questions%rowtype;
  v_standard integer;
  v_phase    text;
  v_options  jsonb;
  v_correct  integer;
  v_prompt   text;
  v_answer   integer;
  v_tries    integer := 0;
begin
  select question_count into v_standard from duel_rooms where duel_room_id = p_duel_room_id;
  v_phase := case when p_number <= v_standard then 'STANDARD' else 'SUDDEN_DEATH' end;

  if p_category = 'matematicas' then
    if v_phase = 'STANDARD' then
      select f.prompt, f.answer into v_prompt, v_answer
      from duel_math_fixture() f
      order by (
        select max(r.opens_at) from duel_room_rounds r
        where r.duel_room_id = p_duel_room_id and r.answer_type = 'NUMBER' and r.prompt = f.prompt
      ) asc nulls first, random()
      limit 1;
    else
      loop
        select s.prompt, s.answer into v_prompt, v_answer from duel_math_sudden_death() s;
        v_tries := v_tries + 1;
        exit when v_tries >= 50 or not exists (
          select 1 from duel_room_rounds r where r.match_id = p_match_id and r.prompt = v_prompt
        );
      end loop;
    end if;

    insert into duel_room_rounds (
      match_id, duel_room_id, number, phase, answer_type, question_id,
      prompt, options, correct_answer, opens_at, closes_at
    )
    values (
      p_match_id, p_duel_room_id, p_number, v_phase, 'NUMBER', null,
      v_prompt, null, v_answer, p_opens_at, p_opens_at + interval '15 seconds'
    );
    return true;
  end if;

  select q.* into v_question
  from duel_questions q
  where q.active and (p_category = 'sorprendeme' or q.category = p_category)
  order by (
    select max(r.opens_at) from duel_room_rounds r
    where r.duel_room_id = p_duel_room_id and r.question_id = q.question_id
  ) asc nulls first, random()
  limit 1;
  if not found then
    return false;
  end if;

  select jsonb_agg(s.value order by s.position),
         (max(s.position) filter (where s.original = v_question.correct_index))::integer
  into v_options, v_correct
  from (
    select o.value,
           o.ordinality - 1 as original,
           row_number() over (order by random()) - 1 as position
    from jsonb_array_elements(v_question.options) with ordinality as o(value, ordinality)
  ) s;

  insert into duel_room_rounds (
    match_id, duel_room_id, number, phase, answer_type, question_id,
    prompt, options, image, correct_answer, opens_at, closes_at
  )
  values (
    p_match_id, p_duel_room_id, p_number, v_phase, 'CHOICE', v_question.question_id,
    v_question.prompt, v_options, v_question.image, v_correct, p_opens_at, p_opens_at + interval '15 seconds'
  );
  return true;
end;
$$;

-- Brings the playing match up to the clock. A round is resolved when both have
-- answered or when its time and the network grace are over, at that instant of
-- the game's own timeline, not at the moment somebody happened to look.
create function public.duel_advance_room(p_duel_room_id uuid, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_match       duel_room_matches%rowtype;
  v_round       duel_room_rounds%rowtype;
  v_answers     integer;
  v_home        boolean;
  v_away        boolean;
  v_last_answer timestamptz;
  v_resolved    timestamptz;
  v_home_score  integer;
  v_away_score  integer;
  v_winner      text;
  v_void        boolean;
  v_standard    integer;
begin
  select question_count into v_standard from duel_rooms where duel_room_id = p_duel_room_id;

  loop
    select * into v_match from duel_room_matches
    where duel_room_id = p_duel_room_id and status = 'PLAYING';
    exit when not found;

    select * into v_round from duel_room_rounds
    where match_id = v_match.match_id and resolved_at is null;
    exit when not found;

    select count(*),
           coalesce(bool_or(a.side = 'HOME' and a.is_correct), false),
           coalesce(bool_or(a.side = 'AWAY' and a.is_correct), false),
           max(a.answered_at)
    into v_answers, v_home, v_away, v_last_answer
    from duel_room_answers a
    where a.round_id = v_round.round_id;

    if v_answers = 2 then
      v_resolved := v_last_answer;
    elsif p_now > v_round.closes_at + interval '1 second' then
      v_resolved := v_round.closes_at + interval '1 second';
    else
      exit;
    end if;

    update duel_room_rounds set resolved_at = v_resolved where round_id = v_round.round_id;

    update duel_room_matches
    set home_score = home_score + v_home::integer,
        away_score = away_score + v_away::integer
    where match_id = v_match.match_id
    returning home_score, away_score into v_home_score, v_away_score;

    -- Neither player answered in two rounds in a row: no result.
    v_void := v_answers = 0
      and v_round.number > 1
      and not exists (
        select 1
        from duel_room_answers a
        join duel_room_rounds r on r.round_id = a.round_id
        where r.match_id = v_match.match_id and r.number = v_round.number - 1
      );

    v_winner := null;
    if not v_void then
      if (v_round.phase = 'STANDARD' and v_round.number >= v_standard and v_home_score <> v_away_score)
         or (v_round.phase = 'SUDDEN_DEATH' and v_home <> v_away) then
        v_winner := case when v_home_score > v_away_score then 'HOME' else 'AWAY' end;
      elsif duel_open_round(
              p_duel_room_id, v_match.match_id, v_match.category,
              v_round.number + 1, v_resolved + interval '4 seconds') then
        continue;
      else
        v_void := true; -- the bank has nothing left to ask in this category
      end if;
    end if;

    update duel_room_matches
    set status = case when v_winner is null then 'VOIDED' else 'FINISHED' end,
        winner = v_winner,
        finished_at = v_resolved
    where match_id = v_match.match_id;

    update duel_room_players
    set series_wins = series_wins + case when side = v_winner then 1 else 0 end,
        rematch_requested_at = null
    where duel_room_id = p_duel_room_id;

    update duel_rooms set status = 'FINISHED' where duel_room_id = p_duel_room_id;
  end loop;
end;
$$;

create function public.duel_start_match(p_duel_room_id uuid, p_now timestamptz)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_category text;
  v_number   integer;
  v_match    uuid;
begin
  select category into v_category from duel_rooms where duel_room_id = p_duel_room_id;
  select coalesce(max(number), 0) + 1 into v_number
  from duel_room_matches where duel_room_id = p_duel_room_id;

  insert into duel_room_matches (duel_room_id, number, category, started_at)
  values (p_duel_room_id, v_number, v_category, p_now)
  returning match_id into v_match;

  if not duel_open_round(p_duel_room_id, v_match, v_category, 1, p_now + interval '3 seconds') then
    raise exception 'DUEL_CATEGORY_UNAVAILABLE';
  end if;

  update duel_rooms set status = 'PLAYING' where duel_room_id = p_duel_room_id;
  update duel_room_players set rematch_requested_at = null where duel_room_id = p_duel_room_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Commands. Each failure is a named exception the repository translates.
-- ---------------------------------------------------------------------------

-- Room, HOME player and registry row in one transaction. A code already issued
-- to any runtime fails on a unique index and leaves nothing behind.
create function public.create_duel_room_atomically(
  p_duel_room_id     uuid,
  p_room_code        text,
  p_category         text,
  p_display_name     text,
  p_display_name_key text,
  p_token_hash       text,
  p_question_count   integer
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if p_question_count is null or p_question_count not in (5, 10) then
    raise exception 'DUEL_INVALID_QUESTION_COUNT';
  end if;
  if not duel_category_is_offered(p_category) then
    raise exception 'DUEL_CATEGORY_UNAVAILABLE';
  end if;

  insert into duel_rooms (duel_room_id, room_code, category, question_count)
  values (p_duel_room_id, p_room_code, p_category, p_question_count);

  insert into duel_room_players (duel_room_id, side, display_name, display_name_key, token_hash)
  values (p_duel_room_id, 'HOME', p_display_name, p_display_name_key, p_token_hash);

  insert into rooms (room_code, duel_room_id) values (p_room_code, p_duel_room_id);
end;
$$;

create function public.join_duel_room_atomically(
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
  select duel_room_id into v_room_id from duel_rooms where room_code = p_room_code;
  if not found then
    raise exception 'DUEL_ROOM_NOT_FOUND';
  end if;
  -- The lock is what lets two people arriving at once produce one rival.
  v_now := duel_lock_live_room(v_room_id);

  if exists (select 1 from duel_room_players where duel_room_id = v_room_id and side = 'AWAY') then
    raise exception 'DUEL_ROOM_FULL';
  end if;
  if exists (
    select 1 from duel_room_players
    where duel_room_id = v_room_id and display_name_key = p_display_name_key
  ) then
    raise exception 'DUEL_NAME_TAKEN';
  end if;

  insert into duel_room_players (duel_room_id, side, display_name, display_name_key, token_hash)
  values (v_room_id, 'AWAY', p_display_name, p_display_name_key, p_token_hash);

  update duel_rooms set status = 'CONFIRMING', last_activity_at = v_now where duel_room_id = v_room_id;
  return v_room_id;
end;
$$;

-- The first match starts when both have confirmed. Confirming twice is harmless.
create function public.confirm_duel_player_atomically(p_duel_room_id uuid, p_side text)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now       timestamptz;
  v_status    text;
  v_confirmed timestamptz;
begin
  v_now := duel_lock_live_room(p_duel_room_id);
  perform duel_advance_room(p_duel_room_id, v_now);

  select confirmed_at into v_confirmed from duel_room_players
  where duel_room_id = p_duel_room_id and side = p_side;
  if not found then
    raise exception 'DUEL_PLAYER_NOT_FOUND';
  end if;
  if v_confirmed is not null then
    return;
  end if;

  select status into v_status from duel_rooms where duel_room_id = p_duel_room_id;
  if v_status <> 'CONFIRMING' then
    raise exception 'DUEL_NOT_READY';
  end if;

  update duel_room_players set confirmed_at = v_now
  where duel_room_id = p_duel_room_id and side = p_side;
  update duel_rooms set last_activity_at = v_now where duel_room_id = p_duel_room_id;

  if (select count(*) from duel_room_players
      where duel_room_id = p_duel_room_id and confirmed_at is not null) = 2 then
    perform duel_start_match(p_duel_room_id, v_now);
  end if;
end;
$$;

-- One answer per player and round, only while the round is open (plus the
-- network grace). Whether it is correct is decided here and stays here until
-- the round is resolved.
create function public.submit_duel_room_answer_atomically(
  p_duel_room_id uuid,
  p_side         text,
  p_round_id     uuid,
  p_answer       integer
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now   timestamptz;
  v_round duel_room_rounds%rowtype;
begin
  v_now := duel_lock_live_room(p_duel_room_id);
  perform duel_advance_room(p_duel_room_id, v_now);

  if not exists (select 1 from duel_room_players where duel_room_id = p_duel_room_id and side = p_side) then
    raise exception 'DUEL_PLAYER_NOT_FOUND';
  end if;

  select * into v_round from duel_room_rounds
  where round_id = p_round_id and duel_room_id = p_duel_room_id;
  if not found then
    raise exception 'DUEL_ROUND_NOT_FOUND';
  end if;
  if exists (select 1 from duel_room_answers where round_id = p_round_id and side = p_side) then
    raise exception 'DUEL_ALREADY_ANSWERED';
  end if;
  if v_round.resolved_at is not null or v_now > v_round.closes_at + interval '1 second' then
    raise exception 'DUEL_ROUND_CLOSED';
  end if;
  if v_now < v_round.opens_at then
    raise exception 'DUEL_ROUND_NOT_OPEN';
  end if;
  if p_answer is null
     or (v_round.answer_type = 'CHOICE'
         and (p_answer < 0 or p_answer >= jsonb_array_length(v_round.options))) then
    raise exception 'DUEL_INVALID_ANSWER';
  end if;

  insert into duel_room_answers (round_id, side, answer, is_correct, answered_at)
  values (p_round_id, p_side, p_answer, p_answer = v_round.correct_answer, v_now);
  update duel_rooms set last_activity_at = v_now where duel_room_id = p_duel_room_id;

  -- Resolves the round at once when this was the second answer.
  perform duel_advance_room(p_duel_room_id, v_now);
end;
$$;

-- Both must ask. Only HOME chooses a different category, and doing so withdraws
-- a request AWAY had already made: AWAY agrees again, to what AWAY can now see.
-- AWAY's request therefore names the category it agrees to (none means the one
-- of the match just played) and is refused when that is no longer the room's.
-- The request names the match it follows, so a late repeat cannot start another.
create function public.request_duel_rematch_atomically(
  p_duel_room_id uuid,
  p_side         text,
  p_match_number integer,
  p_category     text
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now      timestamptz;
  v_match    duel_room_matches%rowtype;
  v_category text;
begin
  v_now := duel_lock_live_room(p_duel_room_id);
  perform duel_advance_room(p_duel_room_id, v_now);

  if not exists (select 1 from duel_room_players where duel_room_id = p_duel_room_id and side = p_side) then
    raise exception 'DUEL_PLAYER_NOT_FOUND';
  end if;

  select * into v_match from duel_room_matches
  where duel_room_id = p_duel_room_id order by number desc limit 1;
  if not found then
    raise exception 'DUEL_NOT_READY';
  end if;
  if v_match.number is distinct from p_match_number then
    raise exception 'DUEL_STALE_MATCH';
  end if;
  if v_match.status = 'PLAYING' then
    raise exception 'DUEL_MATCH_IN_PROGRESS';
  end if;

  select category into v_category from duel_rooms where duel_room_id = p_duel_room_id;
  if p_side = 'HOME' then
    if p_category is not null and p_category <> v_category then
      if not duel_category_is_offered(p_category) then
        raise exception 'DUEL_CATEGORY_UNAVAILABLE';
      end if;
      update duel_rooms set category = p_category where duel_room_id = p_duel_room_id;
      update duel_room_players set rematch_requested_at = null
      where duel_room_id = p_duel_room_id and side = 'AWAY';
    end if;
  elsif coalesce(p_category, v_match.category) <> v_category then
    raise exception 'DUEL_CATEGORY_CHANGED';
  end if;

  update duel_room_players set rematch_requested_at = coalesce(rematch_requested_at, v_now)
  where duel_room_id = p_duel_room_id and side = p_side;
  update duel_rooms set last_activity_at = v_now where duel_room_id = p_duel_room_id;

  if (select count(*) from duel_room_players
      where duel_room_id = p_duel_room_id and rematch_requested_at is not null) = 2 then
    perform duel_start_match(p_duel_room_id, v_now);
  end if;
end;
$$;

-- A player flags the question of a round they have already been shown.
create function public.report_duel_question_atomically(
  p_duel_room_id uuid,
  p_side         text,
  p_round_id     uuid
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now   timestamptz;
  v_round duel_room_rounds%rowtype;
begin
  v_now := duel_lock_live_room(p_duel_room_id);
  perform duel_advance_room(p_duel_room_id, v_now);

  if not exists (select 1 from duel_room_players where duel_room_id = p_duel_room_id and side = p_side) then
    raise exception 'DUEL_PLAYER_NOT_FOUND';
  end if;

  select * into v_round from duel_room_rounds
  where round_id = p_round_id and duel_room_id = p_duel_room_id;
  if not found or v_now < v_round.opens_at then
    raise exception 'DUEL_ROUND_NOT_FOUND';
  end if;
  if v_round.question_id is null then
    raise exception 'DUEL_NOT_REPORTABLE';
  end if;

  insert into duel_question_reports (question_id, duel_room_id, side)
  values (v_round.question_id, p_duel_room_id, p_side)
  on conflict (question_id, duel_room_id, side) do nothing;
end;
$$;

-- Brings the room up to date and returns everything about its latest match, for
-- the SERVER. It holds the correct answers and both players' choices: what a
-- player may see is decided by lib/duel/projection.ts and nowhere else.
create function public.read_duel_room_atomically(p_duel_room_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_now    timestamptz;
  v_result jsonb;
begin
  v_now := duel_lock_live_room(p_duel_room_id);
  perform duel_advance_room(p_duel_room_id, v_now);

  select jsonb_build_object(
    'now', floor(extract(epoch from v_now) * 1000)::bigint,
    'room', jsonb_build_object(
      'id', r.duel_room_id,
      'code', r.room_code,
      'category', r.category,
      'questionCount', r.question_count,
      'status', r.status,
      'players', (
        select jsonb_agg(jsonb_build_object(
          'side', p.side,
          'displayName', p.display_name,
          'confirmed', p.confirmed_at is not null,
          'rematchRequested', p.rematch_requested_at is not null,
          'seriesWins', p.series_wins
        ) order by p.side desc) -- HOME, then AWAY
        from duel_room_players p where p.duel_room_id = r.duel_room_id
      ),
      'match', (
        select jsonb_build_object(
          'number', m.number,
          'category', m.category,
          'status', m.status,
          'score', jsonb_build_object('HOME', m.home_score, 'AWAY', m.away_score),
          'winner', m.winner,
          'rounds', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', d.round_id,
              'number', d.number,
              'phase', d.phase,
              'answerType', d.answer_type,
              'questionId', d.question_id,
              'prompt', d.prompt,
              'options', d.options,
              'image', d.image,
              'correctAnswer', d.correct_answer,
              'opensAt', floor(extract(epoch from d.opens_at) * 1000)::bigint,
              'closesAt', floor(extract(epoch from d.closes_at) * 1000)::bigint,
              'resolvedAt', floor(extract(epoch from d.resolved_at) * 1000)::bigint,
              'answers', coalesce((
                select jsonb_agg(jsonb_build_object(
                  'side', a.side, 'value', a.answer, 'correct', a.is_correct
                ) order by a.side desc)
                from duel_room_answers a where a.round_id = d.round_id
              ), '[]'::jsonb)
            ) order by d.number)
            from duel_room_rounds d where d.match_id = m.match_id
          ), '[]'::jsonb)
        )
        from duel_room_matches m
        where m.duel_room_id = r.duel_room_id
        order by m.number desc
        limit 1
      )
    )
  )
  into v_result
  from duel_rooms r
  where r.duel_room_id = p_duel_room_id;

  return v_result;
end;
$$;

-- What someone holding the code may know before taking a seat: who is
-- challenging, in which category, with how many questions and whether the other
-- seat is still free, and nothing else. It only reads: no lock, no advance, no sign of activity.
create function public.preview_duel_room(p_room_code text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_room duel_rooms%rowtype;
begin
  select * into v_room from duel_rooms where room_code = p_room_code;
  if not found then
    raise exception 'DUEL_ROOM_NOT_FOUND';
  end if;
  if v_room.status = 'CLOSED' or v_room.last_activity_at < now() - interval '24 hours' then
    raise exception 'DUEL_ROOM_CLOSED';
  end if;
  return jsonb_build_object(
    'challenger', (
      select p.display_name from duel_room_players p
      where p.duel_room_id = v_room.duel_room_id and p.side = 'HOME'
    ),
    'category', v_room.category,
    'questionCount', v_room.question_count,
    'open', not exists (
      select 1 from duel_room_players p
      where p.duel_room_id = v_room.duel_room_id and p.side = 'AWAY'
    )
  );
end;
$$;

create function public.count_duel_questions_by_category()
returns table (category text, active_questions integer)
language sql
stable
security invoker
set search_path = public
as $$
  select q.category, count(*)::integer
  from duel_questions q
  where q.active
  group by q.category;
$$;

-- Rooms nobody used for p_idle are erased: players, matches, rounds and
-- answers. The bare room row stays, closed, so its code is never issued again
-- (Room Registry: codes are not reused). Rooms mid-command are skipped.
create function public.purge_idle_duel_rooms(p_idle interval default interval '24 hours')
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
    select r.duel_room_id from duel_rooms r
    where r.status <> 'CLOSED' and r.last_activity_at < now() - p_idle
    for update skip locked
  loop
    update duel_rooms set status = 'CLOSED', closed_at = now() where duel_room_id = v_room;
    delete from duel_room_matches where duel_room_id = v_room; -- rounds and answers cascade
    delete from duel_room_players where duel_room_id = v_room;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: exact signatures, never the bare name.
-- ---------------------------------------------------------------------------

revoke execute on function public.duel_category_is_offered(text) from public, anon, authenticated;
grant execute on function public.duel_category_is_offered(text) to service_role;

revoke execute on function public.duel_lock_live_room(uuid) from public, anon, authenticated;
grant execute on function public.duel_lock_live_room(uuid) to service_role;

revoke execute on function public.duel_math_fixture() from public, anon, authenticated;
grant execute on function public.duel_math_fixture() to service_role;

revoke execute on function public.duel_math_sudden_death() from public, anon, authenticated;
grant execute on function public.duel_math_sudden_death() to service_role;

revoke execute on function public.duel_open_round(uuid, uuid, text, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.duel_open_round(uuid, uuid, text, integer, timestamptz) to service_role;

revoke execute on function public.duel_advance_room(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.duel_advance_room(uuid, timestamptz) to service_role;

revoke execute on function public.duel_start_match(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.duel_start_match(uuid, timestamptz) to service_role;

revoke execute on function public.create_duel_room_atomically(uuid, text, text, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.create_duel_room_atomically(uuid, text, text, text, text, text, integer)
  to service_role;

revoke execute on function public.join_duel_room_atomically(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.join_duel_room_atomically(text, text, text, text) to service_role;

revoke execute on function public.confirm_duel_player_atomically(uuid, text) from public, anon, authenticated;
grant execute on function public.confirm_duel_player_atomically(uuid, text) to service_role;

revoke execute on function public.submit_duel_room_answer_atomically(uuid, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.submit_duel_room_answer_atomically(uuid, text, uuid, integer)
  to service_role;

revoke execute on function public.request_duel_rematch_atomically(uuid, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.request_duel_rematch_atomically(uuid, text, integer, text) to service_role;

revoke execute on function public.report_duel_question_atomically(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.report_duel_question_atomically(uuid, text, uuid) to service_role;

revoke execute on function public.read_duel_room_atomically(uuid) from public, anon, authenticated;
grant execute on function public.read_duel_room_atomically(uuid) to service_role;

revoke execute on function public.preview_duel_room(text) from public, anon, authenticated;
grant execute on function public.preview_duel_room(text) to service_role;

revoke execute on function public.count_duel_questions_by_category() from public, anon, authenticated;
grant execute on function public.count_duel_questions_by_category() to service_role;

revoke execute on function public.purge_idle_duel_rooms(interval) from public, anon, authenticated;
grant execute on function public.purge_idle_duel_rooms(interval) to service_role;

-- ---------------------------------------------------------------------------
-- Postcondition: the migration fails instead of leaving a gap.
-- ---------------------------------------------------------------------------

do $$
declare
  v_bad   text;
  v_names text[] := array[
    'duel_category_is_offered', 'duel_lock_live_room', 'duel_math_fixture', 'duel_math_sudden_death',
    'duel_open_round', 'duel_advance_room',
    'duel_start_match', 'create_duel_room_atomically', 'join_duel_room_atomically',
    'confirm_duel_player_atomically', 'submit_duel_room_answer_atomically',
    'request_duel_rematch_atomically', 'report_duel_question_atomically', 'read_duel_room_atomically',
    'preview_duel_room', 'count_duel_questions_by_category', 'purge_idle_duel_rooms'];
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
      'public.duel_questions'::regclass, 'public.duel_rooms'::regclass,
      'public.duel_room_players'::regclass, 'public.duel_room_matches'::regclass,
      'public.duel_room_rounds'::regclass, 'public.duel_room_answers'::regclass,
      'public.duel_question_reports'::regclass)
  ) x
  where x.problem is not null;
  if v_bad is not null then
    raise exception 'duel room table boundary postcondition failed: %', v_bad;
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
    raise exception 'duel room function boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc
      where pronamespace = 'public'::regnamespace and proname = any (v_names)) <> cardinality(v_names) then
    raise exception 'duel room function boundary postcondition failed: unexpected number of functions';
  end if;

  -- The room is created with its number of questions, and no other way.
  if to_regprocedure('public.create_duel_room_atomically(uuid, text, text, text, text, text, integer)') is null then
    raise exception 'duel room function boundary postcondition failed: create does not take the number of questions';
  end if;

  -- The guards on stored values, each validated: 5 or 10 questions, opaque picture names, one identity per question.
  if (select count(*) from pg_constraint
      where convalidated and contype = 'c' and (conrelid, conname) in (
        ('public.duel_rooms'::regclass, 'duel_rooms_question_count_check'),
        ('public.duel_questions'::regclass, 'duel_questions_image_check'),
        ('public.duel_room_rounds'::regclass, 'duel_room_rounds_image_check'))) <> 3 then
    raise exception 'duel room postcondition failed: a value constraint is missing';
  end if;
  if not exists (
    select 1 from pg_index
    where indexrelid = 'public.duel_questions_identity_unique'::regclass
      and indisunique and indnullsnotdistinct and indisvalid
  ) then
    raise exception 'duel room postcondition failed: the question identity index is not as expected';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cleanup of abandoned rooms. Anyone can create one without an account, so
-- something must erase them. pg_cron runs inside Postgres: no HTTP, no
-- provider credential, no public cleanup endpoint.
-- ---------------------------------------------------------------------------

create extension if not exists pg_cron;
select cron.schedule('duel-idle-rooms-purge', '*/15 * * * *', 'select public.purge_idle_duel_rooms();');

do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'duel-idle-rooms-purge'
      and schedule = '*/15 * * * *'
      and active
      and command like '%public.purge_idle_duel_rooms()%'
  ) then
    raise exception 'duel room purge postcondition failed: the scheduled job is missing or inactive';
  end if;
end;
$$;

commit;
