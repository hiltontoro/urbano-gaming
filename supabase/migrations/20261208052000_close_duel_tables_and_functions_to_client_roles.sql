-- Migration: close_duel_tables_and_functions_to_client_roles
--
-- The four Duel tables below were created (0128, 0138, 0139) without row
-- level security or any privilege statement, and the Duel functions without
-- an EXECUTE statement. Built from this repository alone, a database
-- therefore lets the browser-public `anon` key read and write those tables,
-- correct answers included, and call those functions.
--
-- Duel data is read and written only by server code with the service role
-- (lib/session/db/supabaseSessionRepository.ts). This applies the posture
-- the Pulse tables and functions already declare (0165-0167,
-- 20260916010956): RLS on with no policy, no client-role privilege, and the
-- server role granted explicitly.
--
-- Permissions only: no table definition, row, function body or policy
-- changes. Every statement is a no-op where it already holds, so a database
-- that already has RLS on these tables accepts it.
--
-- Every function is named by its EXACT signature, including the older
-- four-argument submit_math_duel_answer_atomically overload (0141) that
-- still exists beside the five-argument one. Re-creating any of these with
-- DROP + CREATE would restore the default grants.
--
-- Append-only: this file never edits the migrations that created the objects.

alter table public.duels enable row level security;
revoke all on table public.duels from public, anon, authenticated;
grant select, insert, update, delete on table public.duels to service_role;

alter table public.duel_responses enable row level security;
revoke all on table public.duel_responses from public, anon, authenticated;
grant select, insert, update, delete on table public.duel_responses to service_role;

alter table public.duel_math_challenges enable row level security;
revoke all on table public.duel_math_challenges from public, anon, authenticated;
grant select, insert, update, delete on table public.duel_math_challenges to service_role;

alter table public.duel_math_responses enable row level security;
revoke all on table public.duel_math_responses from public, anon, authenticated;
grant select, insert, update, delete on table public.duel_math_responses to service_role;

revoke execute on function public.start_duel_atomically(uuid, text, uuid, uuid, text, jsonb, integer)
  from public, anon, authenticated;
grant execute on function public.start_duel_atomically(uuid, text, uuid, uuid, text, jsonb, integer)
  to service_role;

revoke execute on function public.submit_duel_response_atomically(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.submit_duel_response_atomically(uuid, text, integer)
  to service_role;

revoke execute on function public.resolve_duel_atomically(uuid, text)
  from public, anon, authenticated;
grant execute on function public.resolve_duel_atomically(uuid, text)
  to service_role;

revoke execute on function public.resolve_duel_exceptionally_atomically(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.resolve_duel_exceptionally_atomically(uuid, text, text, text)
  to service_role;

revoke execute on function public.start_math_duel_atomically(uuid, text, uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.start_math_duel_atomically(uuid, text, uuid, uuid, jsonb)
  to service_role;

revoke execute on function public.submit_math_duel_answer_atomically(uuid, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.submit_math_duel_answer_atomically(uuid, text, integer, integer)
  to service_role;

revoke execute on function public.submit_math_duel_answer_atomically(uuid, text, integer, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.submit_math_duel_answer_atomically(uuid, text, integer, integer, jsonb)
  to service_role;
