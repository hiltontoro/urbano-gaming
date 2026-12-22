-- One named Founder exception only. No bulk import or client grants.
create table public.gaming_member_badge_awards (
  award_id uuid primary key default gen_random_uuid(),
  auth_user_id uuid references auth.users(id) on delete set null,
  badge_key text not null check (badge_key = 'finca8-golazo-2026'),
  granted_at timestamptz not null default clock_timestamp(),
  granted_by_auth_user_id uuid references auth.users(id) on delete set null,
  grant_source text not null check (grant_source = 'founder_individual_exception'),
  grant_authorization_key text not null unique check (grant_authorization_key = 'finca8-owner-20261217'),
  unique (auth_user_id, badge_key)
);
comment on table public.gaming_member_badge_awards is 'Private commemorative ledger. Single-use authorization survives account deletion without its identity. No XP, permissions, money or Lifestyle rights.';
alter table public.gaming_member_badge_awards enable row level security;
revoke all on table public.gaming_member_badge_awards from public, anon, authenticated, service_role;
grant select, insert on table public.gaming_member_badge_awards to service_role;
create index gaming_member_badge_awards_grant_actor_idx on public.gaming_member_badge_awards(granted_by_auth_user_id);
