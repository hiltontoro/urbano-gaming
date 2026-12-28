-- Migration: 20261227140000_puzzle_level_progress
-- URBANO Towers and URBANO Rutas: the levels each signed-in Gaming Member has solved, so they can go on another day.
--
-- One row per member, game and level; solving it again keeps the fewest moves. The list of levels itself is code
-- (public/niveles/*.json), not data here. Nothing reads this for points, XP or rewards.
--
-- Containment: row level security with no policy, every client role revoked, service_role granted, and the function's
-- EXECUTE revoked from public/anon/authenticated and granted to service_role. Deleting a member deletes their rows.
-- Additive only: it creates one table and one function and changes nothing that exists, so it can be applied before the
-- new pages are published.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.puzzle_level_progress (
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  game text not null,
  level_id text not null,
  best_moves integer not null,
  solved_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  primary key (gaming_member_id, game, level_id),
  constraint puzzle_level_progress_game_valid check (game in ('towers', 'rutas')),
  constraint puzzle_level_progress_level_length check (char_length(level_id) between 1 and 40),
  constraint puzzle_level_progress_moves_positive check (best_moves > 0)
);

alter table public.puzzle_level_progress enable row level security;
revoke all on table public.puzzle_level_progress from public, anon, authenticated;
grant select, insert, update, delete on table public.puzzle_level_progress to service_role;

create function public.record_puzzle_level_solved(
  p_gaming_member_id uuid,
  p_game text,
  p_level_id text,
  p_moves integer
)
returns void
language sql
security invoker
set search_path = public
as $$
  insert into public.puzzle_level_progress as known (gaming_member_id, game, level_id, best_moves)
  values (p_gaming_member_id, p_game, p_level_id, p_moves)
  on conflict (gaming_member_id, game, level_id)
  do update set best_moves = least(known.best_moves, excluded.best_moves), updated_at = now();
$$;

revoke execute on function public.record_puzzle_level_solved(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.record_puzzle_level_solved(uuid, text, text, integer) to service_role;

notify pgrst, 'reload schema';

commit;
