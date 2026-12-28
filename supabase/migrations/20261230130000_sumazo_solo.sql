-- Migration: 20261230130000_sumazo_solo
-- URBANO Sumazo for one player: its levels are saved with Towers' and Rutas' (puzzle_level_progress), and each signed-in
-- Gaming Member keeps their best endless game in a table of its own.
--
-- The server works both out by playing the moves again; a phone never states a result. Nothing reads this for points, XP or
-- rewards.
--
-- Containment: the new table has row level security with no policy, every client role revoked and service_role granted; the
-- function's EXECUTE is revoked from public/anon/authenticated and granted to service_role. Deleting a member deletes their
-- rows. It widens one check constraint (adds 'sumazo') and creates one table and one function; no row changes, so it can be
-- applied before the new pages are published. It needs 20261227140000_puzzle_level_progress.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.puzzle_level_progress drop constraint puzzle_level_progress_game_valid;
alter table public.puzzle_level_progress
  add constraint puzzle_level_progress_game_valid check (game in ('towers', 'rutas', 'sumazo'));

create table public.solo_score_records (
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  game text not null,
  best_score integer not null,
  best_tile integer not null,
  updated_at timestamptz not null default now(),

  primary key (gaming_member_id, game),
  constraint solo_score_records_game_valid check (game in ('sumazo')),
  constraint solo_score_records_score_positive check (best_score > 0),
  constraint solo_score_records_tile_positive check (best_tile > 0)
);

alter table public.solo_score_records enable row level security;
revoke all on table public.solo_score_records from public, anon, authenticated;
grant select, insert, update, delete on table public.solo_score_records to service_role;

create function public.record_solo_score(
  p_gaming_member_id uuid,
  p_game text,
  p_score integer,
  p_tile integer
)
returns void
language sql
security invoker
set search_path = public
as $$
  insert into public.solo_score_records as known (gaming_member_id, game, best_score, best_tile)
  values (p_gaming_member_id, p_game, p_score, p_tile)
  on conflict (gaming_member_id, game)
  do update set best_score = greatest(known.best_score, excluded.best_score),
                best_tile = greatest(known.best_tile, excluded.best_tile),
                updated_at = now();
$$;

revoke execute on function public.record_solo_score(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.record_solo_score(uuid, text, integer, integer) to service_role;

notify pgrst, 'reload schema';

commit;
