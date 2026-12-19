-- Private, optional profile details. No marketing consent or phone verification is inferred.
begin;
create table public.gaming_member_profile_preferences (
 gaming_member_id uuid primary key references public.gaming_members(gaming_member_id) on delete cascade,
 phone text null check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$'),
 favorite_team text null check (favorite_team is null or char_length(btrim(favorite_team)) between 1 and 80),
 favorite_food text null check (favorite_food is null or char_length(btrim(favorite_food)) between 1 and 80),
 sex text null check(sex in ('female','male','other','prefer_not_to_say')),
 age integer null check(age between 0 and 120),
 age_reported_at timestamptz null,
 music_genres text[] not null default '{}' check(cardinality(music_genres)<=5 and music_genres <@ array['pop','rock','reggaeton','latin','electronic','hip_hop','salsa_bachata','regional','other']::text[]),
 game_categories text[] not null default '{}' check(cardinality(game_categories)<=5 and game_categories <@ array['trivia','sports','cards','strategy','racing','party','puzzle','action','other']::text[]),
 favorite_games text null check(favorite_games is null or char_length(btrim(favorite_games)) between 1 and 160),
 revision integer not null default 1 check(revision > 0),
 updated_at timestamptz not null default clock_timestamp()
);
alter table public.gaming_member_profile_preferences enable row level security;
revoke all on public.gaming_member_profile_preferences from public, anon, authenticated, service_role;
-- Only the server may call these functions, after validating the current Auth user.
create function public.get_gaming_member_profile_preferences(p_auth_user_id uuid)
returns table(display_name text, phone text, favorite_team text, favorite_food text, sex text, age integer, age_reported_at timestamptz, music_genres text[], game_categories text[], favorite_games text, revision integer)
language sql stable security definer set search_path = '' as $$
 select m.display_name, p.phone, p.favorite_team, p.favorite_food, p.sex, p.age, p.age_reported_at, coalesce(p.music_genres,'{}'), coalesce(p.game_categories,'{}'), p.favorite_games, coalesce(p.revision,0)
 from public.gaming_members m left join public.gaming_member_profile_preferences p using(gaming_member_id)
 where m.auth_user_id=p_auth_user_id;
$$;
create function public.update_gaming_member_profile_preferences(p_auth_user_id uuid, p_display_name text, p_phone text, p_favorite_team text, p_favorite_food text, p_sex text, p_age integer, p_music_genres text[], p_game_categories text[], p_favorite_games text, p_revision integer)
returns table(display_name text, phone text, favorite_team text, favorite_food text, sex text, age integer, age_reported_at timestamptz, music_genres text[], game_categories text[], favorite_games text, revision integer)
language plpgsql security definer set search_path = '' as $$
declare member_id uuid; current_revision integer;
begin
 if p_display_name is null or char_length(btrim(p_display_name)) not between 1 and 40 or p_display_name ~ '[[:cntrl:]]' then raise exception using errcode='22023', message='Invalid profile'; end if;
 if p_revision is null or p_revision < 0 then raise exception using errcode='22023',message='Invalid revision'; end if;
 select m.gaming_member_id into member_id from public.gaming_members m where m.auth_user_id=p_auth_user_id for update;
 if member_id is null then raise exception using errcode='P0002',message='Profile required'; end if;
 select p.revision into current_revision from public.gaming_member_profile_preferences p where p.gaming_member_id=member_id;
 if coalesce(current_revision,0) <> p_revision then raise exception using errcode='40001',message='Profile changed'; end if;
 update public.gaming_members set display_name=btrim(p_display_name) where gaming_member_id=member_id;
 insert into public.gaming_member_profile_preferences(gaming_member_id,phone,favorite_team,favorite_food,sex,age,age_reported_at,music_genres,game_categories,favorite_games,revision)
 values(member_id,nullif(btrim(p_phone),''),nullif(btrim(p_favorite_team),''),nullif(btrim(p_favorite_food),''),p_sex,p_age,case when p_age is not null then clock_timestamp() end,p_music_genres,p_game_categories,nullif(btrim(p_favorite_games),''),p_revision+1)
 on conflict(gaming_member_id) do update set phone=excluded.phone,favorite_team=excluded.favorite_team,favorite_food=excluded.favorite_food,sex=excluded.sex,age=excluded.age,age_reported_at=case when gaming_member_profile_preferences.age is not distinct from excluded.age then gaming_member_profile_preferences.age_reported_at else excluded.age_reported_at end,music_genres=excluded.music_genres,game_categories=excluded.game_categories,favorite_games=excluded.favorite_games,revision=excluded.revision,updated_at=clock_timestamp();
 return query select * from public.get_gaming_member_profile_preferences(p_auth_user_id);
end;
$$;
revoke all on function public.get_gaming_member_profile_preferences(uuid) from public,anon,authenticated,service_role;
revoke all on function public.update_gaming_member_profile_preferences(uuid,text,text,text,text,text,integer,text[],text[],text,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_gaming_member_profile_preferences(uuid) to service_role;
grant execute on function public.update_gaming_member_profile_preferences(uuid,text,text,text,text,text,integer,text[],text[],text,integer) to service_role;

-- A separate private bucket for profile photos, never game avatars or event photographs.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('urbano-member-profile-photos','urbano-member-profile-photos',false,262144,array['image/jpeg']);
-- Restrictive policy also protects this bucket when older permissive client policies exist.
-- Other buckets pass this predicate unchanged; service_role continues to use its server bypass.
create policy urbano_profile_photos_server_only on storage.objects as restrictive
for all to anon,authenticated
using (bucket_id <> 'urbano-member-profile-photos')
with check (bucket_id <> 'urbano-member-profile-photos');

commit;
