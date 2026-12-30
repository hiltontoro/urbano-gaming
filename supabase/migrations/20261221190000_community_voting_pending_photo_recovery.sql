-- Private recovery of the CURRENT, still-pending photograph at the operator's station (post-Halloween access).
--
-- Why. The bytes of a pending photograph could only ever be seen by the page that took it: the one public read serves APPROVED photographs and nothing
-- else. After a reload, or on another device, the operator had nothing in front of them to review, and the only way forward with the person still there
-- was to discard the photograph and take another. This migration adds ONE read, for the Instance's designated operator only, that returns the
-- THUMBNAIL of an entry's current photograph while it is still pending review, and the audit act that records each attempt.
--
-- What it is not. It changes no retention rule, no voting rule, no public consent and no lifecycle, and it neither redefines nor widens the public
-- photograph read (read_community_voting_round_photo). Reading never consents, approves, rejects, hides or publishes anything: its only write is the
-- audit row. Serving bytes proves nothing about anyone having looked at them, so no table records a "viewed" fact.
--
-- Who. The same proof every operator act already needs, made by the same helper (community_voting_authorize_operator): the verified Gaming Member,
-- the Instance's CURRENT designated operator and the Session's host token, together. Knowing a code, or holding a restored copy of the credentials,
-- is not enough. A failed proof raises exactly as it does for every other operator read and records nothing.
--
-- When. Only while the preparation is open: Voting has not opened for the category, its closing time is configured and still ahead, and the contest's
-- media retention has not ended. Those three are checked on their own, so a retention exception that keeps BYTES past the retention date (it changes what
-- is stored, never whether this station may look) cannot reopen the read: this function does not consult it and community_voting_retention_due is untouched.
--
-- What. Exactly the thumbnail of the entry's current photograph, and only when that photograph is the one the caller named, is PENDING_CONSENT or
-- PENDING_REVIEW, is not hidden, belongs to a live (not withdrawn) candidacy of THIS round, and still has its bytes. The entry, its photograph and
-- the answer come from ONE statement, so what is checked is what is served. A group member's entry has no photograph of its own and is not served.
--
-- How it answers. "Served" or "nothing". Every refusal after authority is the very same "nothing", so the reply is no oracle for whether a foreign,
-- withdrawn, hidden, replaced, decided or closed candidacy exists; the internal reason is kept only in the audit row (never returned).

-- ---------------------------------------------------------------------------------------
-- The operator's audit trail learns the new act (the list of values only grows)
-- ---------------------------------------------------------------------------------------

alter table community_voting_operator_actions drop constraint community_voting_operator_actions_values;
alter table community_voting_operator_actions add constraint community_voting_operator_actions_values check (action in (
  'REGISTER_INSTANCE', 'SET_SCHEDULE', 'CREATE_ENTRY', 'REMOVE_ENTRY', 'UPLOAD_PHOTO', 'RECORD_CONSENT', 'APPROVE_PHOTO',
  'REJECT_PHOTO', 'CONFIRM_ASSOCIATION', 'OPEN_VOTING', 'CLOSE_VOTING', 'WITHDRAW_CANDIDATURE', 'HIDE_PHOTO',
  'SELECT_FINALISTS', 'PREPARE_FINAL', 'REVIEW_RESULTS', 'PUBLISH_RESULTS', 'RECORD_PROMO_CONSENT',
  'RECORD_POLICY_APPROVAL', 'RESOLVE_FOLLOWUP_TASK', 'CONFIGURE_GEOFENCE',
  'LIST_CONTEST', 'UNLIST_CONTEST',
  'CONFIRM_REGISTRATION', 'READ_CONTACT', 'MARK_DELIVERED', 'CORRECT_NAME',
  'READ_PENDING_PHOTO'
));

-- ---------------------------------------------------------------------------------------
-- The read
-- ---------------------------------------------------------------------------------------

create function read_community_voting_pending_photo(
  p_instance_id uuid,
  p_host_token text,
  p_operator_member_id uuid,
  p_entry_id uuid,
  p_photo_id uuid
)
returns table (r_served boolean, r_content_type text, r_thumb_b64 text, r_thumb_sha256 text)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_session_id uuid;
  v_reason text;
  v_in_round boolean;
  v_withdrawn boolean;
  v_current uuid;
  v_state text;
  v_hidden boolean;
  v_type text;
  v_thumb bytea;
  v_sha text;
begin
  -- Authority first, and a read: no Session lock, so a polling operator screen never delays a vote. A failed proof raises and records nothing.
  select o.o_session_id into v_session_id
  from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, false) o;
  perform community_voting_require_category_round(p_instance_id);

  -- The entry and its CURRENT photograph, in one statement: what is checked below is what is served below. Only an entry of THIS round that is not a
  -- group member's (members have no photograph of their own) is found; for anything else every target is null.
  select true,
         exists (select 1 from community_voting_withdrawals w where w.entry_id = e.entry_id),
         m.m_photo_id, m.m_state, m.m_hidden,
         p.content_type, p.thumb_bytes, p.thumb_sha256
    into v_in_round, v_withdrawn, v_current, v_state, v_hidden, v_type, v_thumb, v_sha
  from community_voting_entries e
  left join lateral community_voting_entry_media(e.entry_id) m on true
  left join community_voting_entry_photos p on p.photo_id = m.m_photo_id
  where e.entry_id = p_entry_id
    and e.instance_id = p_instance_id
    and e.entry_kind <> 'GROUP_MEMBER';

  -- The first reason that applies, in a fixed order. It is for the audit row only.
  if exists (select 1 from interaction_instances ii where ii.session_id = v_session_id) then
    v_reason := 'PREPARATION_CLOSED';
  elsif not community_voting_deadline_open(community_voting_round_deadline(p_instance_id), clock_timestamp()) then
    v_reason := 'CLOSED';
  elsif exists (
    select 1 from community_voting_category_rounds r
    where r.instance_id = p_instance_id and community_voting_retention_due(r.contest_id) <= clock_timestamp()
  ) then
    v_reason := 'RETENTION_ENDED';
  elsif v_in_round is not true then
    v_reason := 'ENTRY_NOT_AVAILABLE';
  elsif v_withdrawn then
    v_reason := 'WITHDRAWN';
  elsif v_current is null then
    v_reason := 'NO_PHOTO';
  elsif v_hidden then
    v_reason := 'HIDDEN';
  elsif p_photo_id is null or v_current is distinct from p_photo_id then
    v_reason := 'NOT_CURRENT';
  elsif v_state is null or v_state not in ('PENDING_CONSENT', 'PENDING_REVIEW') then
    v_reason := 'NOT_PENDING';
  elsif v_thumb is null then
    v_reason := 'NO_BYTES';
  end if;

  -- One audit row per attempt: who, which internal object, when (occurred_at), why and with what result. The entry id is recorded as the round's own
  -- object only when it IS one; otherwise the id the caller typed is kept as a bounded fact. Never the image, a contact, a token or free text.
  perform community_voting_log_operator_action(
    p_instance_id, p_operator_member_id, 'READ_PENDING_PHOTO',
    case when v_in_round is true then p_entry_id else null end,
    jsonb_strip_nulls(jsonb_build_object(
      'photoId', p_photo_id,
      'purpose', 'IN_PERSON_REVIEW',
      'result', case when v_reason is null then 'SERVED' else 'DENIED' end,
      'reason', v_reason,
      'requestedEntryId', case when v_in_round is true then null else p_entry_id end
    ))
  );

  if v_reason is not null then
    return query select false, null::text, null::text, null::text;
    return;
  end if;

  return query select true, v_type, encode(v_thumb, 'base64'), v_sha;
end;
$$;

-- Created under this project's standing default-privilege rule (EXECUTE to PUBLIC, anon and authenticated), so it is revoked in the SAME migration
-- that creates it (ENGINEERING_PATTERNS.md, 0126). service_role is the one caller: the server, after it has verified the bearer.
revoke execute on function read_community_voting_pending_photo(uuid, text, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function read_community_voting_pending_photo(uuid, text, uuid, uuid, uuid) to service_role;
