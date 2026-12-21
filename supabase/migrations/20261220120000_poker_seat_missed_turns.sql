-- URBANO Poker v1.2: a player who stops playing sits out.
--
-- v1.1 plays a turn for a player whose time has run out (check, else fold), but a player who has left costs the table that whole
-- wait again on every hand. This column counts, per seat, the turns IN A ROW the server had to play for it. The code treats a seat
-- as away once the count reaches 2 (lib/gaming/poker/pokerRules.ts POKER_AWAY_AFTER_TIMEOUTS): it is then not dealt into the next
-- hands and its turns in a hand under way are played at once. A move of the player's own, or tapping "I'm back", sets it to 0.
--
-- Only the count is stored; "away" is derived from it, so the threshold can change in code without a data change and a stored flag
-- can never disagree with the count.
--
-- Nothing else changes: no function, no policy, no grant. The column belongs to poker_seats, which only service_role can touch
-- (20261208215947). The check at the end fails, and rolls everything back, rather than leave the column wrong or readable by a
-- client role.
--
-- Safe to apply before the code that uses it (nothing reads it yet), and the new code also runs against a database without it
-- (everybody counts as not away; the count simply cannot be saved). Apply it first for the rule to work.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.poker_seats
  add column if not exists missed_turns integer not null default 0
  constraint poker_seats_missed_turns_not_negative check (missed_turns >= 0);

do $$
declare
  v_col record;
begin
  select a.attnotnull as not_null, format_type(a.atttypid, a.atttypmod) as type_name,
         pg_get_expr(d.adbin, d.adrelid) as default_expr
    into v_col
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = 'public.poker_seats'::regclass and a.attname = 'missed_turns' and not a.attisdropped;

  if not found then
    raise exception 'POKER_MISSED_TURNS_MISSING';
  end if;
  if v_col.type_name <> 'integer' or v_col.not_null is not true or v_col.default_expr is distinct from '0' then
    raise exception 'POKER_MISSED_TURNS_WRONG_SHAPE';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.poker_seats'::regclass and conname = 'poker_seats_missed_turns_not_negative') then
    raise exception 'POKER_MISSED_TURNS_CHECK_MISSING';
  end if;
  if has_column_privilege('anon', 'public.poker_seats', 'missed_turns', 'select')
     or has_column_privilege('authenticated', 'public.poker_seats', 'missed_turns', 'select')
     or has_column_privilege('anon', 'public.poker_seats', 'missed_turns', 'update')
     or has_column_privilege('authenticated', 'public.poker_seats', 'missed_turns', 'update') then
    raise exception 'POKER_MISSED_TURNS_CLIENT_CAN_TOUCH';
  end if;
  if not has_column_privilege('service_role', 'public.poker_seats', 'missed_turns', 'update') then
    raise exception 'POKER_MISSED_TURNS_SERVICE_ROLE_CANNOT_UPDATE';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
