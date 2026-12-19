begin;
-- Keep historical ages/single-team values; never invent a birth date from an age.
alter table public.gaming_member_profile_preferences
 add column birth_date date null check(birth_date is null or (birth_date >= date '1900-01-01' and birth_date <= (clock_timestamp() at time zone 'America/Tegucigalpa')::date)),
 add column favorite_teams text[] null check(favorite_teams is null or cardinality(favorite_teams)<=10);
create function public.get_gaming_member_profile_preferences_v2(p_auth_user_id uuid)
returns table(display_name text,phone text,favorite_teams text[],favorite_food text,sex text,birth_date date,music_genres text[],game_categories text[],favorite_games text,revision integer)
language sql stable security definer set search_path='' as $$
 select m.display_name,p.phone,coalesce(p.favorite_teams,case when nullif(btrim(p.favorite_team),'') is null then '{}'::text[] else array[p.favorite_team] end),p.favorite_food,p.sex,p.birth_date,coalesce(p.music_genres,'{}'),coalesce(p.game_categories,'{}'),p.favorite_games,coalesce(p.revision,0)
 from public.gaming_members m left join public.gaming_member_profile_preferences p using(gaming_member_id) where m.auth_user_id=p_auth_user_id;
$$;
create function public.update_gaming_member_profile_preferences_v2(p_auth_user_id uuid,p_display_name text,p_phone text,p_favorite_teams text[],p_favorite_food text,p_sex text,p_birth_date date,p_music_genres text[],p_game_categories text[],p_favorite_games text,p_revision integer)
returns table(display_name text,phone text,favorite_teams text[],favorite_food text,sex text,birth_date date,music_genres text[],game_categories text[],favorite_games text,revision integer)
language plpgsql security definer set search_path='' as $$
declare member_id uuid; current_revision integer;
begin
 if p_display_name is null or char_length(btrim(p_display_name)) not between 1 and 40 or p_display_name ~ '[[:cntrl:]]' then raise exception using errcode='22023',message='Invalid name';end if;
 if p_revision is null or p_revision<0 then raise exception using errcode='22023',message='Invalid revision';end if;
 if p_favorite_teams is null or cardinality(p_favorite_teams)>10 or exists(select 1 from unnest(p_favorite_teams) t where t is null or char_length(btrim(t)) not between 1 and 80 or t ~ '[[:cntrl:]]') or (select count(distinct lower(btrim(t))) from unnest(p_favorite_teams) t)<>cardinality(p_favorite_teams) then raise exception using errcode='22023',message='Invalid teams';end if;
 select m.gaming_member_id into member_id from public.gaming_members m where m.auth_user_id=p_auth_user_id for update;
 if member_id is null then raise exception using errcode='P0002',message='Profile required';end if;
 select p.revision into current_revision from public.gaming_member_profile_preferences p where p.gaming_member_id=member_id;
 if coalesce(current_revision,0)<>p_revision then raise exception using errcode='40001',message='Profile changed';end if;
 update public.gaming_members set display_name=btrim(p_display_name) where gaming_member_id=member_id;
 insert into public.gaming_member_profile_preferences(gaming_member_id,phone,favorite_team,favorite_teams,favorite_food,sex,birth_date,music_genres,game_categories,favorite_games,revision)
 values(member_id,nullif(btrim(p_phone),''),p_favorite_teams[1],p_favorite_teams,nullif(btrim(p_favorite_food),''),p_sex,p_birth_date,p_music_genres,p_game_categories,nullif(btrim(p_favorite_games),''),p_revision+1)
 on conflict(gaming_member_id) do update set phone=excluded.phone,favorite_team=excluded.favorite_team,favorite_teams=excluded.favorite_teams,favorite_food=excluded.favorite_food,sex=excluded.sex,birth_date=excluded.birth_date,music_genres=excluded.music_genres,game_categories=excluded.game_categories,favorite_games=excluded.favorite_games,revision=excluded.revision,updated_at=clock_timestamp();
 return query select * from public.get_gaming_member_profile_preferences_v2(p_auth_user_id);
end;
$$;
revoke all on function public.get_gaming_member_profile_preferences_v2(uuid) from public,anon,authenticated,service_role;
revoke all on function public.update_gaming_member_profile_preferences_v2(uuid,text,text,text[],text,text,date,text[],text[],text,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_gaming_member_profile_preferences_v2(uuid) to service_role;
grant execute on function public.update_gaming_member_profile_preferences_v2(uuid,text,text,text[],text,text,date,text[],text[],text,integer) to service_role;
commit;
