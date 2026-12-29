-- «Cambiar de juego»: after a 1-vs-1 match, one player proposes another game and the other accepts it.
--
-- One row per finished room that proposed something (room codes are never issued twice). It holds no token and no
-- account: only which code proposes, which side, which game and the code of the room it leads to. Rows are forgotten
-- after two hours and swept after a day by the next proposal.
--
-- Containment: row level security with no policy, every client role revoked, service_role granted, in THIS migration.
-- Nothing else is created or changed: no function and no column of any game.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table public.vs_next_games (
  from_code         text        primary key check (from_code ~ '^[A-Z0-9]{1,12}$'),
  from_match_number integer     not null check (from_match_number > 0),
  from_side         text        not null check (from_side in ('HOME', 'AWAY')),
  to_game           text        not null check (to_game in ('quiz', 'radar', 'tictactoe', 'cuatro', 'ajedrez', 'cruza')),
  to_code           text        not null check (to_code ~ '^[A-Z0-9]{1,12}$'),
  status            text        not null default 'PENDING' check (status in ('PENDING', 'ACCEPTED', 'DECLINED')),
  created_at        timestamptz not null default now(),
  answered_at       timestamptz null
);

alter table public.vs_next_games enable row level security;
revoke all on table public.vs_next_games from public, anon, authenticated;
grant select, insert, update, delete on table public.vs_next_games to service_role;

commit;

select 'vs_next_games lista' as resultado;
