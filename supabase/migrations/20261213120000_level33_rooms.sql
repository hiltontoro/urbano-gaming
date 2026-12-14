-- Migration: 20261213120000_level33_rooms
-- URBANO Level 33 rooms (founder, 2026-12-13).
--
-- A room is ONE jsonb document (members, settings, game) plus its selfies. The
-- game rules live in one place (lib/level33) and are never re-implemented in
-- SQL. What the database guarantees instead:
--   * server-only access, from the first instant;
--   * one winner per version (compare-and-swap), so two phones cannot overwrite
--     each other;
--   * one open room per owner;
--   * closing erases the document and every selfie in the same transaction, and
--     a closed row can never hold either again;
--   * a room nobody closed is erased by a scheduled job 48 hours after opening.
-- The closed row keeps only its code, which is never issued again.
--
-- Nothing that already exists is changed. Level 33 codes are not in the Room
-- Registry (public.rooms) yet.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table public.level33_rooms (
  room_id    uuid primary key,
  room_code  text not null,
  status     text not null default 'OPEN',
  -- SHA-256 of the key that opened the room; null once closed.
  owner_key  text null,
  version    integer not null default 1,
  document   jsonb null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  closed_at  timestamptz null,

  constraint level33_rooms_status_check check (status in ('OPEN', 'CLOSED')),
  constraint level33_rooms_code_check check (room_code ~ '^[A-Z0-9]{6}$'),
  constraint level33_rooms_open_check
    check ((status = 'OPEN') = (document is not null and owner_key is not null and closed_at is null)),
  constraint level33_rooms_closed_is_empty_check
    check (status = 'OPEN' or (document is null and owner_key is null and closed_at is not null)),
  constraint level33_rooms_document_check
    check (document is null or (jsonb_typeof(document) = 'object' and pg_column_size(document) <= 1000000)),
  constraint level33_rooms_owner_length_check check (owner_key is null or char_length(owner_key) = 64),
  constraint level33_rooms_lifetime_check check (expires_at <= created_at + interval '49 hours')
);

create unique index level33_rooms_room_code_unique on public.level33_rooms (room_code);
create unique index level33_rooms_one_open_per_owner on public.level33_rooms (owner_key) where status = 'OPEN';
create index level33_rooms_expiry_idx on public.level33_rooms (expires_at) where status = 'OPEN';

create table public.level33_room_photos (
  room_id   uuid not null references public.level33_rooms (room_id) on delete cascade,
  photo_key text not null,
  taken_at  bigint not null,
  image     text not null,
  primary key (room_id, photo_key),

  constraint level33_room_photos_key_length_check check (char_length(photo_key) between 1 and 80),
  constraint level33_room_photos_image_check
    check (char_length(image) <= 200000 and image like 'data:image/jpeg;base64,%')
);

alter table public.level33_rooms enable row level security;
alter table public.level33_room_photos enable row level security;

revoke all on table public.level33_rooms, public.level33_room_photos from public, anon, authenticated;
grant select, insert, update, delete on table public.level33_rooms, public.level33_room_photos to service_role;

-- Saves the next state if, and only if, nobody saved since the version the
-- caller read, and the room is still open. Pictures change in the same
-- transaction, so none is left behind by a lost race.
create function public.save_level33_room_atomically(
  p_room_id          uuid,
  p_expected_version integer,
  p_document         jsonb,
  p_put_photos       jsonb,
  p_delete_photos    text[]
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  update level33_rooms
  set document = p_document, version = version + 1
  where room_id = p_room_id and status = 'OPEN' and version = p_expected_version;
  if not found then
    return false;
  end if;

  delete from level33_room_photos
  where room_id = p_room_id and photo_key = any (p_delete_photos);

  insert into level33_room_photos (room_id, photo_key, taken_at, image)
  select p_room_id, p.value ->> 'key', (p.value ->> 'takenAt')::bigint, p.value ->> 'image'
  from jsonb_array_elements(p_put_photos) as p(value);
  return true;
end;
$$;

-- Erases everything a room held. The row lock makes a save that is in flight
-- either land before the erasure or find the room closed. Twice is harmless.
create function public.close_level33_room_atomically(p_room_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  update level33_rooms
  set status = 'CLOSED', closed_at = now(), owner_key = null, document = null, version = version + 1
  where room_id = p_room_id and status = 'OPEN';
  delete from level33_room_photos where room_id = p_room_id;
end;
$$;

create function public.purge_expired_level33_rooms()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room  uuid;
  v_count integer := 0;
begin
  for v_room in
    select room_id from level33_rooms
    where status = 'OPEN' and expires_at <= now()
    for update skip locked
  loop
    perform close_level33_room_atomically(v_room);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function public.save_level33_room_atomically(uuid, integer, jsonb, jsonb, text[])
  from public, anon, authenticated;
grant execute on function public.save_level33_room_atomically(uuid, integer, jsonb, jsonb, text[]) to service_role;
revoke execute on function public.close_level33_room_atomically(uuid) from public, anon, authenticated;
grant execute on function public.close_level33_room_atomically(uuid) to service_role;
revoke execute on function public.purge_expired_level33_rooms() from public, anon, authenticated;
grant execute on function public.purge_expired_level33_rooms() to service_role;

-- pg_cron runs inside Postgres: no HTTP, no credentials, no public cleanup door.
create extension if not exists pg_cron;
select cron.schedule('level33-expired-rooms-purge', '*/15 * * * *', 'select public.purge_expired_level33_rooms();');

-- The migration fails instead of leaving a gap: tables closed, functions not
-- executable by a client role, and the purge actually scheduled.
do $$
declare
  v_bad text;
begin
  select string_agg(c.relname, ', ') into v_bad
  from pg_class c
  where c.oid in ('public.level33_rooms'::regclass, 'public.level33_room_photos'::regclass)
    and (not c.relrowsecurity
      or exists (select 1 from pg_policy p where p.polrelid = c.oid)
      or has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')
      or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete,truncate,references,trigger')
      or has_any_column_privilege('anon', c.oid, 'select,insert,update,references')
      or has_any_column_privilege('authenticated', c.oid, 'select,insert,update,references')
      or not has_table_privilege('service_role', c.oid, 'select,insert,update,delete'));
  if v_bad is not null then
    raise exception 'level33 table boundary postcondition failed: %', v_bad;
  end if;

  if (select count(*) from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('save_level33_room_atomically', 'close_level33_room_atomically', 'purge_expired_level33_rooms')
        and not has_function_privilege('anon', p.oid, 'execute')
        and not has_function_privilege('authenticated', p.oid, 'execute')
        and has_function_privilege('service_role', p.oid, 'execute')) <> 3 then
    raise exception 'level33 function boundary postcondition failed';
  end if;

  if not exists (
    select 1 from cron.job
    where jobname = 'level33-expired-rooms-purge' and active
      and command like '%public.purge_expired_level33_rooms()%'
  ) then
    raise exception 'level33 purge postcondition failed: the scheduled job is missing or inactive';
  end if;
end;
$$;

commit;
