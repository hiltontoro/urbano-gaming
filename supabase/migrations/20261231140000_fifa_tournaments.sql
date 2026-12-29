-- URBANO Gaming: FIFA (1 v 1) tournaments, direct elimination — sign-up under one code, a random draw, scores by the organizer.
--
--   fifa_tournaments          one tournament: who organizes it and how many may sign up.
--   fifa_tournament_entries   one row per signed-up member; draw_position is written by the draw.
--   fifa_report_photos        the photos of final scores, deleted 30 days after the tournament.
--   fifa_gamertags            each account's console and gamertag, to find an opponent.
--   fifa_tournament_reports   what a player says a match ended as, with the path of the photo that proves it.
--   fifa_tournament_results   one row per played match. The bracket itself follows from these two (lib/gaming/fifa/bracket.ts).
--
-- Every write takes a lock on the tournament and moves its version, so a draw or a score decided on an old picture is refused.
-- Server only: row level security is on with no policy, and no client role may read, write or call anything.
--
-- Safe to apply before or after the code: nothing that exists today reads or writes these objects.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.fifa_tournaments (
  tournament_id uuid primary key,
  code text not null unique,
  host_auth_user_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  player_limit integer not null check (player_limit between 2 and 64),
  drawn boolean not null default false,
  version integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists fifa_tournaments_host_idx on public.fifa_tournaments (host_auth_user_id, created_at desc);

create table if not exists public.fifa_tournament_entries (
  tournament_id uuid not null references public.fifa_tournaments (tournament_id) on delete cascade,
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  display_name text not null,
  registered_at timestamptz not null default now(),
  draw_position integer check (draw_position >= 1),
  primary key (tournament_id, gaming_member_id)
);

create table if not exists public.fifa_tournament_results (
  tournament_id uuid not null references public.fifa_tournaments (tournament_id) on delete cascade,
  round integer not null check (round >= 1),
  match_number integer not null check (match_number >= 1),
  goals_a integer not null check (goals_a between 0 and 99),
  goals_b integer not null check (goals_b between 0 and 99),
  penalties_a integer check (penalties_a between 0 and 99),
  penalties_b integer check (penalties_b between 0 and 99),
  recorded_at timestamptz not null default now(),
  primary key (tournament_id, round, match_number),
  -- Penalties exactly when the goals are level, and they decide.
  check ((goals_a <> goals_b and penalties_a is null and penalties_b is null)
      or (goals_a = goals_b and penalties_a is not null and penalties_b is not null and penalties_a <> penalties_b))
);

create table if not exists public.fifa_tournament_reports (
  tournament_id uuid not null references public.fifa_tournaments (tournament_id) on delete cascade,
  round integer not null check (round >= 1),
  match_number integer not null check (match_number >= 1),
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  opponent_member_id uuid not null,
  goals_a integer not null check (goals_a between 0 and 99),
  goals_b integer not null check (goals_b between 0 and 99),
  penalties_a integer check (penalties_a between 0 and 99),
  penalties_b integer check (penalties_b between 0 and 99),
  photo_path text not null,
  created_at timestamptz not null default now(),
  primary key (tournament_id, round, match_number, gaming_member_id),
  check ((goals_a <> goals_b and penalties_a is null and penalties_b is null)
      or (goals_a = goals_b and penalties_a is not null and penalties_b is not null and penalties_a <> penalties_b))
);

alter table public.fifa_tournament_reports enable row level security;

create table if not exists public.fifa_gamertags (
  gaming_member_id uuid primary key references public.gaming_members (gaming_member_id) on delete cascade,
  platform text not null check (platform in ('PS5', 'XBOX')),
  gamertag text not null check (char_length(gamertag) between 1 and 24),
  updated_at timestamptz not null default now()
);
alter table public.fifa_gamertags enable row level security;
revoke all on public.fifa_gamertags from public, anon, authenticated;
grant select, insert, update, delete on public.fifa_gamertags to service_role;
alter table public.fifa_tournaments enable row level security;
alter table public.fifa_tournament_entries enable row level security;
alter table public.fifa_tournament_results enable row level security;
revoke all on public.fifa_tournaments, public.fifa_tournament_entries, public.fifa_tournament_reports, public.fifa_tournament_results
  from public, anon, authenticated;
grant select, insert, update, delete
  on public.fifa_tournaments, public.fifa_tournament_entries, public.fifa_tournament_reports, public.fifa_tournament_results
  to service_role;

create or replace function public.register_fifa_tournament(p_tournament_id uuid, p_gaming_member_id uuid, p_display_name text)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_drawn boolean;
  v_limit integer;
begin
  select drawn, player_limit into v_drawn, v_limit
    from fifa_tournaments where tournament_id = p_tournament_id for update;
  if not found then
    raise exception 'FIFA_TOURNAMENT_NOT_FOUND';
  end if;
  if exists (select 1 from fifa_tournament_entries
              where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id) then
    return;
  end if;
  if v_drawn then
    raise exception 'FIFA_TOURNAMENT_CLOSED';
  end if;
  if (select count(*) from fifa_tournament_entries where tournament_id = p_tournament_id) >= v_limit then
    raise exception 'FIFA_TOURNAMENT_FULL';
  end if;
  insert into fifa_tournament_entries (tournament_id, gaming_member_id, display_name)
  values (p_tournament_id, p_gaming_member_id, p_display_name);
  update fifa_tournaments set version = version + 1 where tournament_id = p_tournament_id;
end;
$$;

create or replace function public.unregister_fifa_tournament(p_tournament_id uuid, p_gaming_member_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_drawn boolean;
begin
  select drawn into v_drawn from fifa_tournaments where tournament_id = p_tournament_id for update;
  if not found then
    raise exception 'FIFA_TOURNAMENT_NOT_FOUND';
  end if;
  if v_drawn then
    raise exception 'FIFA_TOURNAMENT_CLOSED';
  end if;
  delete from fifa_tournament_entries where tournament_id = p_tournament_id and gaming_member_id = p_gaming_member_id;
  update fifa_tournaments set version = version + 1 where tournament_id = p_tournament_id;
end;
$$;

create or replace function public.draw_fifa_tournament(p_tournament_id uuid, p_version integer, p_member_ids jsonb)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform 1 from fifa_tournaments
    where tournament_id = p_tournament_id and version = p_version and not drawn for update;
  if not found then
    return false;
  end if;
  update fifa_tournament_entries e set draw_position = d.position
    from jsonb_array_elements_text(p_member_ids) with ordinality as d(member_id, position)
   where e.tournament_id = p_tournament_id and e.gaming_member_id = d.member_id::uuid;
  update fifa_tournaments set drawn = true, version = version + 1 where tournament_id = p_tournament_id;
  return true;
end;
$$;

create or replace function public.save_fifa_result(
  p_tournament_id uuid,
  p_version integer,
  p_round integer,
  p_match integer,
  p_goals_a integer,
  p_goals_b integer,
  p_penalties_a integer,
  p_penalties_b integer
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform 1 from fifa_tournaments
    where tournament_id = p_tournament_id and version = p_version and drawn for update;
  if not found then
    return false;
  end if;
  insert into fifa_tournament_results (tournament_id, round, match_number, goals_a, goals_b, penalties_a, penalties_b)
  values (p_tournament_id, p_round, p_match, p_goals_a, p_goals_b, p_penalties_a, p_penalties_b)
  on conflict (tournament_id, round, match_number) do update
    set goals_a = excluded.goals_a, goals_b = excluded.goals_b,
        penalties_a = excluded.penalties_a, penalties_b = excluded.penalties_b, recorded_at = now();
  update fifa_tournaments set version = version + 1 where tournament_id = p_tournament_id;
  return true;
end;
$$;

create or replace function public.save_fifa_report(
  p_tournament_id uuid,
  p_version integer,
  p_round integer,
  p_match integer,
  p_gaming_member_id uuid,
  p_opponent_member_id uuid,
  p_goals_a integer,
  p_goals_b integer,
  p_penalties_a integer,
  p_penalties_b integer,
  p_photo_path text,
  p_confirm boolean
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform 1 from fifa_tournaments
    where tournament_id = p_tournament_id and version = p_version and drawn for update;
  if not found then
    return false;
  end if;
  insert into fifa_tournament_reports (tournament_id, round, match_number, gaming_member_id, opponent_member_id,
                                       goals_a, goals_b, penalties_a, penalties_b, photo_path)
  values (p_tournament_id, p_round, p_match, p_gaming_member_id, p_opponent_member_id,
          p_goals_a, p_goals_b, p_penalties_a, p_penalties_b, p_photo_path)
  on conflict (tournament_id, round, match_number, gaming_member_id) do update
    set opponent_member_id = excluded.opponent_member_id, goals_a = excluded.goals_a, goals_b = excluded.goals_b,
        penalties_a = excluded.penalties_a, penalties_b = excluded.penalties_b,
        photo_path = excluded.photo_path, created_at = now();
  if p_confirm then
    insert into fifa_tournament_results (tournament_id, round, match_number, goals_a, goals_b, penalties_a, penalties_b)
    values (p_tournament_id, p_round, p_match, p_goals_a, p_goals_b, p_penalties_a, p_penalties_b)
    on conflict (tournament_id, round, match_number) do update
      set goals_a = excluded.goals_a, goals_b = excluded.goals_b,
          penalties_a = excluded.penalties_a, penalties_b = excluded.penalties_b, recorded_at = now();
  end if;
  update fifa_tournaments set version = version + 1 where tournament_id = p_tournament_id;
  return true;
end;
$$;

revoke execute on function public.save_fifa_report(uuid, integer, integer, integer, uuid, uuid, integer, integer, integer, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.save_fifa_report(uuid, integer, integer, integer, uuid, uuid, integer, integer, integer, integer, text, boolean) to service_role;
revoke execute on function public.register_fifa_tournament(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.unregister_fifa_tournament(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.draw_fifa_tournament(uuid, integer, jsonb) from public, anon, authenticated;
revoke execute on function public.save_fifa_result(uuid, integer, integer, integer, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.register_fifa_tournament(uuid, uuid, text) to service_role;
grant execute on function public.unregister_fifa_tournament(uuid, uuid) to service_role;
grant execute on function public.draw_fifa_tournament(uuid, integer, jsonb) to service_role;
grant execute on function public.save_fifa_result(uuid, integer, integer, integer, integer, integer, integer, integer) to service_role;

-- --- Checks: fail, and roll everything back, rather than leave anything open to a client role ----------------------------------

-- The photos of final scores live in the database, so that a scheduled job can delete them: 30 days after the final is
-- played, or, for a tournament that never finishes, 30 days after its last result or photo.
create table if not exists public.fifa_report_photos (
  photo_path text primary key,
  tournament_id uuid not null references public.fifa_tournaments (tournament_id) on delete cascade,
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  content bytea not null check (octet_length(content) between 1 and 1048576),
  created_at timestamptz not null default now()
);
alter table public.fifa_report_photos enable row level security;
revoke all on public.fifa_report_photos from public, anon, authenticated;
grant select, delete on public.fifa_report_photos to service_role;

-- The path is "<tournament>/<round>-<match>/<member>-<random>.jpg".
create or replace function public.save_fifa_photo(p_path text, p_data text)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into fifa_report_photos (photo_path, tournament_id, gaming_member_id, content)
  values (p_path, split_part(p_path, '/', 1)::uuid, left(split_part(p_path, '/', 3), 36)::uuid, decode(p_data, 'base64'));
$$;
create or replace function public.read_fifa_photo(p_path text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select encode(content, 'base64') from fifa_report_photos where photo_path = p_path;
$$;
revoke all on function public.save_fifa_photo(text, text), public.read_fifa_photo(text) from public, anon, authenticated;
grant execute on function public.save_fifa_photo(text, text), public.read_fifa_photo(text) to service_role;

create or replace function public.purge_expired_fifa_photos()
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare gone integer;
begin
  delete from fifa_report_photos p using (
    select t.tournament_id,
      -- The final is the match of the last round: 2 players have 1 round, 3 or 4 have 2, and so on.
      (select r.recorded_at from fifa_tournament_results r
        where r.tournament_id = t.tournament_id and r.match_number = 1
          and r.round = (select ceil(log(2, count(*)::numeric) - 0.000001)::integer
                           from fifa_tournament_entries e where e.tournament_id = t.tournament_id)) as final_at,
      greatest(
        (select max(r.recorded_at) from fifa_tournament_results r where r.tournament_id = t.tournament_id),
        (select max(f.created_at) from fifa_report_photos f where f.tournament_id = t.tournament_id)) as last_at
    from fifa_tournaments t
  ) done
  where done.tournament_id = p.tournament_id
    and coalesce(done.final_at, done.last_at) + interval '30 days' <= clock_timestamp();
  get diagnostics gone = row_count;
  return gone;
end;
$$;
revoke all on function public.purge_expired_fifa_photos() from public, anon, authenticated, service_role;

create extension if not exists pg_cron;
select cron.schedule('fifa-photo-thirty-day-retention', '37 * * * *', 'select public.purge_expired_fifa_photos()');

do $$
declare
  v_function regprocedure;
  v_table text;
begin
  foreach v_function in array array[
    'public.register_fifa_tournament(uuid, uuid, text)'::regprocedure,
    'public.unregister_fifa_tournament(uuid, uuid)'::regprocedure,
    'public.draw_fifa_tournament(uuid, integer, jsonb)'::regprocedure,
    'public.save_fifa_result(uuid, integer, integer, integer, integer, integer, integer, integer)'::regprocedure,
    'public.save_fifa_report(uuid, integer, integer, integer, uuid, uuid, integer, integer, integer, integer, text, boolean)'::regprocedure
  ] loop
    if has_function_privilege('anon', v_function, 'execute') or has_function_privilege('authenticated', v_function, 'execute') then
      raise exception 'FIFA_CLIENT_CAN_EXECUTE %', v_function;
    end if;
  end loop;
  foreach v_table in array array['public.fifa_tournaments', 'public.fifa_tournament_entries', 'public.fifa_tournament_reports', 'public.fifa_tournament_results', 'public.fifa_gamertags', 'public.fifa_report_photos'] loop
    if has_table_privilege('anon', v_table, 'select, insert, update, delete')
       or has_table_privilege('authenticated', v_table, 'select, insert, update, delete') then
      raise exception 'FIFA_CLIENT_CAN_REACH %', v_table;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
