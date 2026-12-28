-- Migration: 20261228140000_daily_word
-- URBANO Palabra: the word of each day, and what each signed-in Gaming Member tried on it.
--
-- daily_words holds one word per day, chosen at random the first time the day is played, so the public source code does
-- not tell anybody today's word. daily_word_plays holds at most six tries per member and day; the streak is read from it.
-- Nothing reads either table for points, XP or rewards.
--
-- Containment: row level security with no policy, every client role revoked, service_role granted, and the function's
-- EXECUTE revoked from public/anon/authenticated and granted to service_role. Deleting a member deletes their rows.
-- Additive only: it creates two tables and one function and changes nothing that exists, so it can be applied before the
-- new page is published.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.daily_words (
  day date primary key,
  word text not null,
  chosen_at timestamptz not null default now(),
  constraint daily_words_length check (char_length(word) = 5)
);

create table public.daily_word_plays (
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  day date not null references public.daily_words (day),
  guesses text[] not null default '{}',
  solved boolean not null default false,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  primary key (gaming_member_id, day),
  constraint daily_word_plays_tries check (cardinality(guesses) <= 6)
);

alter table public.daily_words enable row level security;
alter table public.daily_word_plays enable row level security;
revoke all on table public.daily_words, public.daily_word_plays from public, anon, authenticated;
grant select, insert, update, delete on table public.daily_words, public.daily_word_plays to service_role;

-- One try. Answers with the row after it, or with no row when it cannot be added (over, or already tried). The update
-- takes the row's lock, so two taps at once cannot spend two tries on the same word or go past six.
create function public.add_daily_word_guess(
  p_gaming_member_id uuid,
  p_day date,
  p_guess text,
  p_solved boolean
)
returns setof public.daily_word_plays
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into public.daily_word_plays (gaming_member_id, day)
  values (p_gaming_member_id, p_day)
  on conflict (gaming_member_id, day) do nothing;

  return query
  update public.daily_word_plays as play
     set guesses = play.guesses || p_guess, solved = p_solved, updated_at = now()
   where play.gaming_member_id = p_gaming_member_id
     and play.day = p_day
     and not play.solved
     and cardinality(play.guesses) < 6
     and not (p_guess = any (play.guesses))
  returning play.*;
end;
$$;

revoke execute on function public.add_daily_word_guess(uuid, date, text, boolean) from public, anon, authenticated;
grant execute on function public.add_daily_word_guess(uuid, date, text, boolean) to service_role;

notify pgrst, 'reload schema';

commit;
