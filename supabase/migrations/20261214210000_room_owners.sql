-- URBANO Gaming: which account opened each room or table, so that person can list and close them from the admin portal.
--
-- One new table. Nothing that already exists is changed, and no row is backfilled: rooms opened before this have no owner and are not listed.
-- Only the server reads and writes it (service_role). The browser never touches it: row level security on, no policy, no privilege for the
-- public roles.

create table if not exists gaming_room_owners (
  room_kind    text        not null check (room_kind in ('SESSION', 'POKER_TABLE')),
  room_id      uuid        not null,
  auth_user_id uuid        not null,
  created_at   timestamptz not null default now(),
  primary key (room_kind, room_id)
);

create index if not exists gaming_room_owners_by_user on gaming_room_owners (auth_user_id, created_at desc);

alter table gaming_room_owners enable row level security;
revoke all on gaming_room_owners from public, anon, authenticated;
grant select, insert on gaming_room_owners to service_role;
