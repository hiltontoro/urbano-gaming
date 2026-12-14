-- Migration: 20261214160000_party_game_matches_pizarrazo
-- URBANO Pizarrazo, the third Party Room minigame (Product/Pizarrazo_Minigame.md).
--
-- It keeps its matches in `party_game_matches`, whose functions already work
-- for any game. The only change is the list of games the table accepts. Apply
-- this BEFORE deploying the code that creates a Pizarrazo match: the code
-- already deployed keeps working with it.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table public.party_game_matches
  drop constraint party_game_matches_game_check,
  add constraint party_game_matches_game_check check (game in ('IMPOSTOR', 'PIZARRAZO'));

commit;
