-- Migration: 20261230120000_duel_rooms_15_20_questions
-- URBANO Duel: whoever creates a duel may also choose 15 or 20 questions
-- (Founder, 2026-12-28).
--
-- It only widens what the database accepts, so apply it BEFORE publishing the
-- page that offers the new numbers. The bank loaded has at least 110 questions in
-- each category and the arithmetic has 30 operations, so 20 do not repeat.
--
-- The function is the one of 20261222120000 with the longer list; replacing it
-- keeps who may execute it, and the block below checks that.

begin;

alter table public.duel_rooms drop constraint duel_rooms_question_count_check;
alter table public.duel_rooms
  add constraint duel_rooms_question_count_check check (question_count in (5, 10, 15, 20));

create or replace function public.create_duel_room_atomically(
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
  if p_question_count is null or p_question_count not in (5, 10, 15, 20) then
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

do $$
declare
  v_create regprocedure := 'public.create_duel_room_atomically(uuid, text, text, text, text, text, integer)';
begin
  if has_function_privilege('anon', v_create, 'execute')
     or has_function_privilege('authenticated', v_create, 'execute')
     or not has_function_privilege('service_role', v_create, 'execute') then
    raise exception 'duel question counts postcondition failed: who may execute the create function changed';
  end if;
end;
$$;

commit;

-- One row, to see that it ran: the numbers the database now accepts.
select pg_get_constraintdef(oid) as preguntas_permitidas
from pg_constraint
where conrelid = 'public.duel_rooms'::regclass and conname = 'duel_rooms_question_count_check';
