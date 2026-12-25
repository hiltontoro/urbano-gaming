begin;
-- Food, music and game types are now picked in order of preference; the first one is the favourite.
--   favorite_foods    the food ranking. Null until the person saves it.
--   other_food        the person's own «Otra» text. It gets its own column so that favorite_food can keep
--                     meaning «the favourite» for the older pages and functions.
--   picks_ordered_at  when the person last saved their order. Music and game types were already arrays, but
--                     the older page sent them in screen order, so until this is set their order means nothing.
-- Nothing is rewritten and the v1/v2 functions keep working, so this can be applied before the new page is
-- published. The only limit on picks becomes the number of options offered: the two at-most-5 checks of
-- 20261218010218 are replaced (no "if exists": an unexpected name must abort the whole migration).
alter table public.gaming_member_profile_preferences
 drop constraint gaming_member_profile_preferences_music_genres_check,
 drop constraint gaming_member_profile_preferences_game_categories_check,
 add constraint gaming_member_profile_preferences_music_genres_check check(cardinality(music_genres)<=9 and music_genres <@ array['pop','rock','reggaeton','latin','electronic','hip_hop','salsa_bachata','regional','other']::text[]),
 add constraint gaming_member_profile_preferences_game_categories_check check(cardinality(game_categories)<=9 and game_categories <@ array['trivia','sports','cards','strategy','racing','party','puzzle','action','other']::text[]),
 add column favorite_foods text[] null check(favorite_foods is null or (cardinality(favorite_foods)<=6 and favorite_foods <@ array['pizza','burgers','grill','sushi','honduran','other']::text[])),
 add column other_food text null check(other_food is null or char_length(btrim(other_food)) between 1 and 80),
 add column picks_ordered_at timestamptz null;

-- An older page can still save, and it sends music and game types in screen order. The v3 save marks its
-- own transaction; for any other save, the same selection keeps the order already stored. A selection that
-- did change is no longer an order the person chose, and a different single food makes the food ranking stale.
create function public.reset_gaming_member_pick_order() returns trigger language plpgsql set search_path='' as $$
begin
 if coalesce(current_setting('urbano.ranked_save',true),'')<>'on' then
  if new.music_genres<@old.music_genres and new.music_genres@>old.music_genres then new.music_genres:=old.music_genres; end if;
  if new.game_categories<@old.game_categories and new.game_categories@>old.game_categories then new.game_categories:=old.game_categories; end if;
 end if;
 if new.favorite_food is distinct from old.favorite_food and new.favorite_foods is not distinct from old.favorite_foods then
  new.favorite_foods:=null; new.other_food:=null;
 end if;
 if new.music_genres is distinct from old.music_genres or new.game_categories is distinct from old.game_categories then
  new.picks_ordered_at:=null;
 end if;
 return new;
end;
$$;
revoke all on function public.reset_gaming_member_pick_order() from public,anon,authenticated,service_role;
create trigger gaming_member_pick_order_reset before update on public.gaming_member_profile_preferences
 for each row execute function public.reset_gaming_member_pick_order();

-- Without a saved food ranking (none yet, or dropped above), it is derived from the single answer.
create function public.get_gaming_member_profile_preferences_v3(p_auth_user_id uuid)
returns table(display_name text,phone text,favorite_teams text[],favorite_foods text[],other_food text,favorite_food text,sex text,birth_date date,music_genres text[],game_categories text[],favorite_games text,revision integer,order_saved boolean)
language sql stable security definer set search_path='' as $$
 select b.display_name,b.phone,b.favorite_teams,
  coalesce(p.favorite_foods,case
   when nullif(btrim(b.favorite_food),'') is null then '{}'::text[]
   when lower(btrim(b.favorite_food)) in ('pizza','burgers','grill','sushi','honduran') then array[lower(btrim(b.favorite_food))]
   else array['other'] end),
  case
   when p.favorite_foods is not null then p.other_food
   when lower(btrim(coalesce(b.favorite_food,''))) in ('','pizza','burgers','grill','sushi','honduran') then null
   else b.favorite_food end,
  b.favorite_food,b.sex,b.birth_date,b.music_genres,b.game_categories,b.favorite_games,b.revision,
  p.picks_ordered_at is not null
 from public.get_gaming_member_profile_preferences_v2(p_auth_user_id) b
 join public.gaming_members m on m.auth_user_id=p_auth_user_id
 left join public.gaming_member_profile_preferences p on p.gaming_member_id=m.gaming_member_id;
$$;

-- v2 takes the member lock, checks the revision and validates the other fields, in this same transaction.
-- It receives the favourite food as the single answer: the first choice, or the person's text if that is
-- «Otra» (nothing if they wrote none). p_order_confirmed is true only when the person saves the preferences
-- themselves; saving just the account does not create a food ranking.
create function public.update_gaming_member_profile_preferences_v3(p_auth_user_id uuid,p_display_name text,p_phone text,p_favorite_teams text[],p_favorite_foods text[],p_other_food text,p_sex text,p_birth_date date,p_music_genres text[],p_game_categories text[],p_favorite_games text,p_revision integer,p_order_confirmed boolean)
returns table(display_name text,phone text,favorite_teams text[],favorite_foods text[],other_food text,favorite_food text,sex text,birth_date date,music_genres text[],game_categories text[],favorite_games text,revision integer,order_saved boolean)
language plpgsql security definer set search_path='' as $$
declare own_text text;
begin
 if p_favorite_foods is null or (select count(distinct f) from unnest(p_favorite_foods) f)<>cardinality(p_favorite_foods) then raise exception using errcode='22023',message='Invalid foods';end if;
 if 'other'=any(p_favorite_foods) then own_text:=nullif(btrim(p_other_food),''); end if;
 perform set_config('urbano.ranked_save','on',true);
 perform public.update_gaming_member_profile_preferences_v2(p_auth_user_id,p_display_name,p_phone,p_favorite_teams,
  case when p_favorite_foods[1]='other' then own_text else p_favorite_foods[1] end,
  p_sex,p_birth_date,p_music_genres,p_game_categories,p_favorite_games,p_revision);
 update public.gaming_member_profile_preferences p
  set favorite_foods=p_favorite_foods,other_food=own_text,
      picks_ordered_at=case when p_order_confirmed then clock_timestamp() else p.picks_ordered_at end
  from public.gaming_members m where m.gaming_member_id=p.gaming_member_id and m.auth_user_id=p_auth_user_id
   and (p_order_confirmed or p.favorite_foods is not null);
 return query select * from public.get_gaming_member_profile_preferences_v3(p_auth_user_id);
end;
$$;

revoke all on function public.get_gaming_member_profile_preferences_v3(uuid) from public,anon,authenticated,service_role;
revoke all on function public.update_gaming_member_profile_preferences_v3(uuid,text,text,text[],text[],text,text,date,text[],text[],text,integer,boolean) from public,anon,authenticated,service_role;
grant execute on function public.get_gaming_member_profile_preferences_v3(uuid) to service_role;
grant execute on function public.update_gaming_member_profile_preferences_v3(uuid,text,text,text[],text[],text,text,date,text[],text[],text,integer,boolean) to service_role;
commit;
