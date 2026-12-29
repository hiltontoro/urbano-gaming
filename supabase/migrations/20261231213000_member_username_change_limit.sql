begin;
-- Changing a username is deliberate now: once every 30 days, and the one that was left stays unavailable to everybody else
-- for 30 days, so that nobody can take it the next minute and pass for its former owner.
--   gaming_members.display_name_changed_at   when the account last changed its username in a way that counts (null: never)
--   gaming_reserved_display_names            the names somebody left not long ago, and until when nobody else may take each
--                                            (name_key is the comparable form: see gaming_display_name_key)
-- What does not count: writing the same name another way (capitals, accents), and leaving a name that today's rules would not
-- accept (spaces, accents, refused words, or one repeated from before names were unique). So the window that asks older
-- accounts for a new name keeps working, and using it does not spend their change. The database does not have the list of
-- refused words: the server says that a name is one of those by saving through
-- update_gaming_member_profile_preferences_required.
-- Nothing stored is rewritten. Apply right after publishing the server code that goes with it, not before: the new code
-- behaves as before until this is applied, while the old one, with this applied, would count the window's changes and could
-- not say why it refuses a second one.
-- By hand: to move a name whatever the limit says and without counting it, give display_name_changed_at a different value in
-- the same update. now() keeps that account on the new name for 30 days (moderation); a date older than that, such as
-- now() - interval '31 days', leaves it free to change again at once, back to the old name too (fixing a typo for them).
-- The new name has to be one that could be chosen today (say jugador_7): the 30 days only hold a name like that.
-- To free a reserved name, delete its rows from gaming_reserved_display_names.
-- If it stops with "lock timeout", something was using the member table: nothing changed, run it again.

set local lock_timeout = '5s'; -- never leave sign-ins queued behind this file

alter table public.gaming_members add column display_name_changed_at timestamptz null;

create table public.gaming_reserved_display_names (
  name_key text not null,
  gaming_member_id uuid not null references public.gaming_members (gaming_member_id) on delete cascade,
  reserved_until timestamptz not null,
  primary key (name_key, gaming_member_id)
);
alter table public.gaming_reserved_display_names enable row level security;
revoke all on table public.gaming_reserved_display_names from public, anon, authenticated;
grant select, insert, update, delete on table public.gaming_reserved_display_names to service_role;

-- The function of 20261224120000, with the two new rules. Everything it refused before it still refuses.
create or replace function public.set_gaming_member_display_name_key() returns trigger
language plpgsql security definer set search_path = '' as $$
declare left_key text;
begin
 if tg_op = 'UPDATE' then
  if new.display_name = old.display_name then return new; end if; -- the name is not changing
 elsif exists (select 1 from public.gaming_members m where m.auth_user_id = new.auth_user_id) then
  return new; -- this account already has a profile: the insert changes nothing (see create_gaming_member_atomically)
 end if;
 if new.display_name ~ '[\u202A-\u202E\u2066-\u2069]' then
  raise check_violation using message = 'DISPLAY_NAME_INVALID'; -- it turns the following text around
 end if;
 if tg_op = 'UPDATE' then
  -- The same name written another way takes nobody's name (this is all an older account with a repeated name may do).
  if public.gaming_display_name_key(new.display_name) = public.gaming_display_name_key(old.display_name) then return new; end if;
 end if;
 new.display_name_key := public.gaming_display_name_key(new.display_name);
 if new.display_name_key = '' then
  raise check_violation using message = 'DISPLAY_NAME_INVALID'; -- there is nothing in it to see
 end if;
 if exists (select 1 from public.gaming_members m
             where public.gaming_display_name_key(m.display_name) = new.display_name_key
               and m.gaming_member_id <> new.gaming_member_id)
    or exists (select 1 from public.gaming_reserved_display_names r -- left by somebody else not long ago
                where r.name_key = new.display_name_key
                  and r.gaming_member_id <> new.gaming_member_id
                  and r.reserved_until > now()) then
  raise unique_violation using message = 'DISPLAY_NAME_TAKEN';
 end if;
 if tg_op = 'UPDATE' then
  -- Counted only when the name being left is one that could be chosen today. The pattern is that of lib/gaming/nameRules.ts.
  if old.display_name_key is not null and old.display_name ~ '^(?!\.)(?!.*\.\.)(?!.*\.$)(?=.*[A-Za-z0-9])[A-Za-z0-9._]{3,30}$'
     and current_setting('urbano.required_rename', true) is distinct from 'on'
     and new.display_name_changed_at is not distinct from old.display_name_changed_at then
   if old.display_name_changed_at > now() - interval '30 days' then
    raise check_violation using message = 'DISPLAY_NAME_TOO_SOON';
   end if;
   new.display_name_changed_at := now();
  end if;
  -- The name left is kept for its former owner, unless another account still goes by it.
  left_key := public.gaming_display_name_key(old.display_name);
  if left_key <> '' and not exists (select 1 from public.gaming_members m
                                     where public.gaming_display_name_key(m.display_name) = left_key
                                       and m.gaming_member_id <> old.gaming_member_id) then
   insert into public.gaming_reserved_display_names (name_key, gaming_member_id, reserved_until)
   values (left_key, old.gaming_member_id, now() + interval '30 days')
   on conflict (name_key, gaming_member_id) do update set reserved_until = excluded.reserved_until;
  end if;
 end if;
 return new;
end $$;
revoke all on function public.set_gaming_member_display_name_key() from public, anon, authenticated;

-- Asked before an account is created: a name that was just left is not available either.
create or replace function public.is_gaming_display_name_available(p_display_name text) returns boolean
language sql stable security invoker set search_path = '' as $$
 select not exists (select 1 from public.gaming_members m
                     where public.gaming_display_name_key(m.display_name) = public.gaming_display_name_key(p_display_name))
    and not exists (select 1 from public.gaming_reserved_display_names r
                     where r.name_key = public.gaming_display_name_key(p_display_name) and r.reserved_until > now())
$$;
revoke all on function public.is_gaming_display_name_available(text) from public, anon, authenticated;
grant execute on function public.is_gaming_display_name_available(text) to service_role;

-- The window that asks for a new name also does it for a name today's word lists refuse. The server, which has the lists,
-- saves it through here: that change is neither held back nor counted. Same arguments and answer as _v3, which does the work.
create function public.update_gaming_member_profile_preferences_required(p_auth_user_id uuid,p_display_name text,p_phone text,p_favorite_teams text[],p_favorite_foods text[],p_other_food text,p_sex text,p_birth_date date,p_music_genres text[],p_game_categories text[],p_favorite_games text,p_revision integer,p_order_confirmed boolean)
returns table(display_name text,phone text,favorite_teams text[],favorite_foods text[],other_food text,favorite_food text,sex text,birth_date date,music_genres text[],game_categories text[],favorite_games text,revision integer,order_saved boolean)
language plpgsql security definer set search_path = '' as $$
begin
 perform set_config('urbano.required_rename', 'on', true); -- for this transaction only
 return query select * from public.update_gaming_member_profile_preferences_v3(p_auth_user_id,p_display_name,p_phone,
  p_favorite_teams,p_favorite_foods,p_other_food,p_sex,p_birth_date,p_music_genres,p_game_categories,p_favorite_games,
  p_revision,p_order_confirmed);
end $$;
revoke all on function public.update_gaming_member_profile_preferences_required(uuid,text,text,text[],text[],text,text,date,text[],text[],text,integer,boolean) from public, anon, authenticated, service_role;
grant execute on function public.update_gaming_member_profile_preferences_required(uuid,text,text,text[],text[],text,text,date,text[],text[],text,integer,boolean) to service_role;

notify pgrst, 'reload schema';
commit;
