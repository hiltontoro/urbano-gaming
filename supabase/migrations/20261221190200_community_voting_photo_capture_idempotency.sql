-- Photo capture with an idempotency contract (UG-IV-VOTING-NEW-EVENT-002).
--
-- WHY. At the station the operator photographs a candidate on a phone. A mobile connection drops, a page reloads, a tap is repeated, two tabs send the
-- same picture: without a contract the database cannot tell "the same capture, sent again" from "a new capture". Each capture is now identified by a
-- CAPTURE id the client invents once per intentional capture, and it says which photograph it believes is the current one (the "expected" photograph).
-- The server remembers every applied capture in a ledger and answers a repeat from the ledger, writing nothing.
--
-- WHAT. A ledger of applied captures (ids and fingerprints only, never bytes), the idempotent upload, and the rule that a photograph of a CONFIGURED
-- contest enters only through that upload. The legacy upload keeps working, unchanged, for legacy contests.
--
-- THE CONTRACT (the order is fixed; one place decides each case):
--   1. authority and the Session lock, then the contest row FOR SHARE, then the candidacy (the locking contract of the configured-contest migration);
--   2. a LEDGER lookup by (entry, capture id):
--        same fingerprint and same expected photograph  -> a REPLAY: answered from the ledger, WITHOUT writing anything, WITHOUT bytes, WITHOUT an audit
--                                                          row, whatever the state is now (see "a replay is a fact, not a permission" below);
--        same capture id with another fingerprint or another expected photograph -> CV_CAPTURE_KEY_REUSED;
--   3. a NEW capture: the same state guards as the legacy upload (Voting not opened, candidacy not withdrawn, photograph not hidden, cutoff), then
--      "the expected photograph is still the current one" (else CV_PHOTO_CHANGED), then the same byte checks, then it is applied and recorded.
--
-- A REPLAY IS A FACT, NOT A PERMISSION. It reports what a previous operation did ({outcome REPLAYED, photoId, isCurrent}); it never returns bytes,
-- never reopens preparation, never writes, and never makes a replaced image valid: isCurrent is true only while that photograph is still the
-- candidacy's newest AND still has its bytes. What the operator may do NOW is decided by the operations that act on the current photograph (consent,
-- decision, recovery), each of which looks at the current photograph by id.

begin;

create table community_voting_photo_captures (
  entry_id           uuid not null,
  capture_id         uuid not null,
  instance_id        uuid not null,
  -- SHA-256 of the two uploaded renditions, decoded, each preceded by its length in 8 bytes (computed by the server BEFORE it re-encodes them)
  request_sha256     text not null,
  -- the photograph the client believed was current when it captured (null: there was none)
  expected_photo_id  uuid null references community_voting_entry_photos (photo_id) on delete restrict,
  photo_id           uuid not null references community_voting_entry_photos (photo_id) on delete restrict,
  operator_member_id uuid not null references gaming_members (gaming_member_id) on delete restrict,
  created_at         timestamptz not null default clock_timestamp(),

  constraint community_voting_photo_captures_pk primary key (entry_id, capture_id),
  constraint community_voting_photo_captures_entry_fkey
    foreign key (entry_id, instance_id) references community_voting_entries (entry_id, instance_id) on delete restrict,
  constraint community_voting_photo_captures_photo_unique unique (photo_id),
  constraint community_voting_photo_captures_sha check (request_sha256 ~ '^[0-9a-f]{64}$')
);

alter table community_voting_photo_captures enable row level security;
revoke all on community_voting_photo_captures from public, anon, authenticated, service_role;
grant select, insert on community_voting_photo_captures to service_role;

-- History: an applied capture is never edited or removed, and the retention erasure does not touch it (it holds ids and fingerprints, no content).
create trigger community_voting_photo_captures_immutable before update or delete on community_voting_photo_captures
  for each row execute function community_voting_reject_history_loss();
create trigger community_voting_photo_captures_no_truncate before truncate on community_voting_photo_captures
  for each statement execute function community_voting_reject_history_loss();

-- ---------------------------------------------------------------------------------------
-- A photograph of a configured contest enters only through the capture operation
-- ---------------------------------------------------------------------------------------
create function community_voting_guard_capture_path()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_contest uuid;
begin
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = new.instance_id;
  if v_contest is null or not exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest) then
    return new;   -- legacy and non-category photographs: the legacy path, unchanged
  end if;
  if current_setting('urbano.community_voting_capture', true) is distinct from new.entry_id::text then
    raise exception 'COMMUNITY_VOTING_ROUND_PATH_REQUIRED: a photograph of a configured contest is captured only through its capture operation'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger community_voting_entry_photos_capture_path before insert on community_voting_entry_photos
  for each row execute function community_voting_guard_capture_path();

-- ---------------------------------------------------------------------------------------
-- The idempotent upload
-- ---------------------------------------------------------------------------------------
create function upload_community_voting_round_photo_idempotent_atomically(
  p_instance_id uuid,
  p_host_token text,
  p_operator_member_id uuid,
  p_entry_id uuid,
  p_capture_id uuid,
  p_expected_photo_id uuid,
  p_request_sha256 text,
  p_full_b64 text,
  p_thumb_b64 text,
  p_width integer,
  p_height integer
)
returns table (outcome text, photo_id uuid, full_sha256 text, thumb_sha256 text, is_current boolean)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_session_id uuid;
  v_contest uuid;
  v_cutoff timestamptz;
  v_cap community_voting_photo_captures%rowtype;
  v_current uuid;
  v_full bytea;
  v_thumb bytea;
  v_photo_id uuid;
  v_full_sha text;
  v_thumb_sha text;
begin
  -- 1. Authority and the Session lock; the contest FOR SHARE (a concurrent change of the contest cannot slip between this check and the insert);
  --    then the candidacy. The Session is always taken before the contest and the contest before the candidacy: no ordering can form a cycle.
  select o.o_session_id into v_session_id
  from community_voting_authorize_operator(p_instance_id, p_host_token, p_operator_member_id, true) o;
  perform community_voting_require_category_round(p_instance_id);
  select cr.contest_id into v_contest from community_voting_category_rounds cr where cr.instance_id = p_instance_id;
  if not exists (select 1 from community_voting_contest_configs k where k.contest_id = v_contest) then
    raise exception 'CV_WRONG_ROUND: the capture contract applies to a configured contest; a legacy contest uses the legacy upload'
      using errcode = 'P0001';
  end if;
  perform 1 from community_voting_contests c where c.contest_id = v_contest for share;

  if p_capture_id is null or p_request_sha256 is null or p_request_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'CV_INVALID_REQUEST: a capture needs its capture id and the fingerprint of its content'
      using errcode = 'P0001';
  end if;

  perform 1 from community_voting_entries e where e.entry_id = p_entry_id and e.instance_id = p_instance_id for update;
  if not found then
    raise exception 'CV_ENTRY_NOT_FOUND: this ballot has no such entry'
      using errcode = 'P0001';
  end if;

  -- 2. The ledger.
  select * into v_cap from community_voting_photo_captures pc where pc.entry_id = p_entry_id and pc.capture_id = p_capture_id;
  if found then
    if v_cap.request_sha256 is distinct from p_request_sha256 or v_cap.expected_photo_id is distinct from p_expected_photo_id then
      raise exception 'CV_CAPTURE_KEY_REUSED: this capture id was already used for a different capture'
        using errcode = 'P0001';
    end if;
    -- A replay: a fact about a previous operation. No bytes, no write, no audit row, whatever the state is now.
    select m.m_photo_id into v_current from community_voting_entry_media(p_entry_id) m;
    return query
      select 'REPLAYED'::text, p.photo_id, p.full_sha256, p.thumb_sha256, (v_current is not distinct from p.photo_id and p.bytes_deleted_at is null)
      from community_voting_entry_photos p
      where p.photo_id = v_cap.photo_id;
    return;
  end if;

  -- 3. A new capture. The legacy upload's state guards, in the legacy order.
  if exists (select 1 from interaction_instances ii where ii.session_id = v_session_id) then
    raise exception 'CV_PREPARATION_CLOSED: Voting has opened; the ballot can no longer change'
      using errcode = 'P0001';
  end if;
  if exists (select 1 from community_voting_withdrawals w where w.entry_id = p_entry_id) then
    raise exception 'CV_ENTRY_ALREADY_WITHDRAWN: this entry has been withdrawn'
      using errcode = 'P0001';
  end if;
  if exists (select 1 from community_voting_photo_privacy_actions pa where pa.entry_id = p_entry_id) then
    raise exception 'CV_PHOTO_HIDDEN: this person asked for their photograph to be hidden; no new photograph can be added'
      using errcode = 'P0001';
  end if;
  select s.contestant_cutoff_at into v_cutoff from community_voting_schedules s where s.instance_id = p_instance_id;
  if v_cutoff is not null and not community_voting_deadline_open(v_cutoff, clock_timestamp()) then
    raise exception 'CV_CUTOFF_PASSED: the photograph cutoff has passed'
      using errcode = 'P0001';
  end if;

  -- The photograph the client based this capture on must still be the current one.
  select m.m_photo_id into v_current from community_voting_entry_media(p_entry_id) m;
  if p_expected_photo_id is distinct from v_current then
    raise exception 'CV_PHOTO_CHANGED: the current photograph is not the one this capture was based on'
      using errcode = 'P0001';
  end if;

  begin
    v_full := decode(coalesce(p_full_b64, ''), 'base64');
    v_thumb := decode(coalesce(p_thumb_b64, ''), 'base64');
  exception when others then
    raise exception 'CV_PHOTO_INVALID: the photograph could not be decoded'
      using errcode = 'P0001';
  end;

  -- Backstop for the server-side sanitizer: both renditions must be bounded JPEG streams carrying no EXIF block.
  if p_width is null or p_height is null or p_width not between 1 and 4000 or p_height not between 1 and 4000
     or length(v_full) not between 4 and 1500000 or length(v_thumb) not between 4 and 150000
     or substring(v_full from 1 for 2) <> '\xffd8'::bytea or substring(v_full from length(v_full) - 1 for 2) <> '\xffd9'::bytea
     or substring(v_thumb from 1 for 2) <> '\xffd8'::bytea or substring(v_thumb from length(v_thumb) - 1 for 2) <> '\xffd9'::bytea
     or position('\x457869660000'::bytea in v_full) > 0 or position('\x457869660000'::bytea in v_thumb) > 0 then
    raise exception 'CV_PHOTO_INVALID: the photograph is not an acceptable metadata-free JPEG'
      using errcode = 'P0001';
  end if;

  v_full_sha := encode(sha256(v_full), 'hex');
  v_thumb_sha := encode(sha256(v_thumb), 'hex');

  -- A new photograph supersedes the previous ones: their bytes are erased now (their records remain).
  update community_voting_entry_photos
  set full_bytes = null, thumb_bytes = null, bytes_deleted_at = now(), bytes_deleted_reason = 'SUPERSEDED'
  where community_voting_entry_photos.entry_id = p_entry_id and community_voting_entry_photos.bytes_deleted_at is null;

  perform set_config('urbano.community_voting_capture', p_entry_id::text, true);
  insert into community_voting_entry_photos (
    instance_id, entry_id, width, height, full_bytes, thumb_bytes, full_sha256, thumb_sha256, full_size, thumb_size, uploaded_by_member_id
  )
  values (
    p_instance_id, p_entry_id, p_width, p_height, v_full, v_thumb, v_full_sha, v_thumb_sha, length(v_full), length(v_thumb), p_operator_member_id
  )
  returning community_voting_entry_photos.photo_id into v_photo_id;
  perform set_config('urbano.community_voting_capture', '', true);

  insert into community_voting_photo_captures (entry_id, capture_id, instance_id, request_sha256, expected_photo_id, photo_id, operator_member_id)
  values (p_entry_id, p_capture_id, p_instance_id, p_request_sha256, p_expected_photo_id, v_photo_id, p_operator_member_id);

  perform community_voting_log_operator_action(
    p_instance_id, p_operator_member_id, 'UPLOAD_PHOTO', p_entry_id,
    jsonb_build_object('photoId', v_photo_id, 'fullSize', length(v_full), 'fullSha256', v_full_sha, 'captureId', p_capture_id)
  );

  return query select 'APPLIED'::text, v_photo_id, v_full_sha, v_thumb_sha, true;
end;
$$;

-- Access: service_role only, like every other function of the module.
revoke all on function community_voting_guard_capture_path() from public, anon, authenticated;
revoke all on function upload_community_voting_round_photo_idempotent_atomically(uuid, text, uuid, uuid, uuid, uuid, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function community_voting_guard_capture_path() to service_role;
grant execute on function upload_community_voting_round_photo_idempotent_atomically(uuid, text, uuid, uuid, uuid, uuid, text, text, text, integer, integer) to service_role;

commit;
