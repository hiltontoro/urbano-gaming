-- Migration: 20261231100000_sudoku_levels
-- URBANO Sudoku: its levels are saved with those of Towers, Rutas and Sumazo (puzzle_level_progress). The server puts the
-- numbers on the board again before saving a level; a phone never states a result. Nothing reads this for points, XP or
-- rewards.
--
-- It only widens one check constraint (adds 'sudoku'): no table, function, privilege or row changes, so it can be applied
-- before the new page is published. It needs 20261230130000_sumazo_solo.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.puzzle_level_progress drop constraint puzzle_level_progress_game_valid;
alter table public.puzzle_level_progress
  add constraint puzzle_level_progress_game_valid check (game in ('towers', 'rutas', 'sumazo', 'sudoku'));

commit;
