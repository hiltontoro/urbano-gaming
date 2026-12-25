begin;
-- A visible name belongs to one account, whatever its capital letters, accents or spacing («José» = «jose»; ñ stays ñ).
-- Characters nobody sees do not make a different name. A name made only of them is refused, and so is one that turns the text
-- around (it could be drawn as somebody else's).
--   display_name_key  the comparable form of display_name. It is set when an account is created or changes its name.
-- Accounts that already share a name keep it: only the oldest of each group gets the key, and nobody is renamed.
-- Nothing else is rewritten or dropped. Apply before publishing the code that asks for the name.

create function public.gaming_display_name_key(p_name text) returns text
language sql immutable strict set search_path = '' as $$
 select translate(
   lower(btrim(regexp_replace(normalize(regexp_replace(p_name, '[\u0001-\u0008\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]', '', 'g'), NFKC), '\s+', ' ', 'g'))),
   'áàäâãéèëêíìïîóòöôõúùüû', 'aaaaaeeeeiiiiooooouuuu')
$$;

alter table public.gaming_members add column display_name_key text null;

update public.gaming_members set display_name_key = public.gaming_display_name_key(display_name)
 where gaming_member_id in (
   select distinct on (public.gaming_display_name_key(display_name)) gaming_member_id
     from public.gaming_members
    order by public.gaming_display_name_key(display_name), created_at, gaming_member_id);

alter table public.gaming_members add constraint gaming_members_display_name_key_unique unique (display_name_key);
create index gaming_members_display_name_lookup on public.gaming_members (public.gaming_display_name_key(display_name));

-- The constraint settles two requests that arrive together; this check also covers the names of older accounts that
-- hold no key. security definer: it must see every account, whoever is writing.
create function public.set_gaming_member_display_name_key() returns trigger
language plpgsql security definer set search_path = '' as $$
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
               and m.gaming_member_id <> new.gaming_member_id) then
  raise unique_violation using message = 'DISPLAY_NAME_TAKEN';
 end if;
 return new;
end $$;
revoke all on function public.set_gaming_member_display_name_key() from public, anon, authenticated;

create trigger gaming_members_display_name_key before insert or update of display_name on public.gaming_members
 for each row execute function public.set_gaming_member_display_name_key();

-- Asked before an account is created, so that nobody is left with a half-made one over a name.
create function public.is_gaming_display_name_available(p_display_name text) returns boolean
language sql stable security invoker set search_path = '' as $$
 select not exists (select 1 from public.gaming_members m
                     where public.gaming_display_name_key(m.display_name) = public.gaming_display_name_key(p_display_name))
$$;
revoke all on function public.is_gaming_display_name_available(text) from public, anon, authenticated;
grant execute on function public.is_gaming_display_name_available(text) to service_role;

notify pgrst, 'reload schema';
commit;
