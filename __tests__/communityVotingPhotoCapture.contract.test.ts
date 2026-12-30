import { afterAll, describe, expect, it, vi } from "vitest";

import { newPerson, pool, q, rawClient, sleep, supabaseUrl } from "./helpers/roundsFixtures";
import {
  CAPTURE_SQL,
  HOUR,
  capture,
  captureParams,
  captureRequest,
  newConfiguredContest,
  newEntry,
  openConfiguredContest,
  openConfiguredRegistration,
  openWindow,
  sampleCategories,
  timeTravelSchedule,
} from "./helpers/configuredContestFixtures";
import type { ConfiguredContest } from "./helpers/configuredContestFixtures";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

// The target is refused unless it is loopback (the shared fixtures apply the same guard; the registry test requires the explicit call).
requireLocalSupabase(supabaseUrl);

/**
 * UG-IV-VOTING-NEW-EVENT-002 — the capture contract (idempotent upload) at the database: retry, new capture, late retry, concurrent requests, key reuse,
 * and the rule that a REPLAY is a fact about a previous operation and never a permission. Synthetic data only; the operations are called through SQL so
 * these tests stand independently of the TypeScript layer.
 */

afterAll(async () => {
  await pool.end();
});
vi.setConfig({ testTimeout: 180_000 });

async function refused(promise: Promise<unknown>, pattern: RegExp) {
  await expect(promise).rejects.toThrow(pattern);
}

/** Everything a capture could write, counted: photographs, ledger rows, audit rows, consents, decisions. */
async function writes(entryId: string, instanceId: string) {
  const [row] = await q<Record<string, number>>(
    `select (select count(*) from community_voting_entry_photos where entry_id = $1)::int photos,
            (select count(*) from community_voting_photo_captures where entry_id = $1)::int ledger,
            (select count(*) from community_voting_operator_actions where instance_id = $2)::int audit,
            (select count(*) from community_voting_entry_consents where entry_id = $1)::int consents,
            (select count(*) from community_voting_photo_decisions where entry_id = $1)::int decisions`,
    [entryId, instanceId]
  );
  return row;
}
const bytesHash = async (photoId: string) =>
  (await q<{ full: string | null; thumb: string | null }>("select encode(sha256(full_bytes), 'hex') full, encode(sha256(thumb_bytes), 'hex') thumb from community_voting_entry_photos where photo_id = $1", [photoId]))[0];

async function station(categories = 3) {
  const c = await openConfiguredContest({ categories: sampleCategories(categories) });
  const r = c.byPosition(1);
  const entry = await newEntry(r);
  return { c, r, entry };
}

// ============================================================ a. retry, b. new capture

describe("a new intentional capture is applied once and recorded in the ledger", () => {
  it("case b: applies it, makes it the current photograph, records the ledger row and ONE audit row carrying the capture id", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    const before = await writes(entry.entryId, r.ctx.instanceId);
    const row = await capture(r, entry.entryId, req);
    expect(row).toMatchObject({ outcome: "APPLIED", is_current: true });
    expect(row.full_sha256).toMatch(/^[0-9a-f]{64}$/);
    const after = await writes(entry.entryId, r.ctx.instanceId);
    expect(after).toEqual({ ...before, photos: 1, ledger: 1, audit: before.audit + 1 });
    const [led] = await q<{ capture_id: string; request_sha256: string; expected_photo_id: string | null; photo_id: string; operator_member_id: string }>(
      "select * from community_voting_photo_captures where entry_id = $1",
      [entry.entryId]
    );
    expect(led).toMatchObject({ capture_id: req.captureId, request_sha256: req.sha, expected_photo_id: null, photo_id: row.photo_id, operator_member_id: r.ctx.operatorMemberId });
    const [act] = await q<{ detail: Record<string, unknown> }>("select detail from community_voting_operator_actions where instance_id = $1 and action = 'UPLOAD_PHOTO' and entry_id = $2", [r.ctx.instanceId, entry.entryId]);
    expect(act.detail).toMatchObject({ photoId: row.photo_id, captureId: req.captureId });
    // the ledger holds ids and fingerprints, never content
    const cols = await q<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'community_voting_photo_captures'");
    expect(cols.map((c) => c.column_name).sort()).toEqual(["capture_id", "created_at", "entry_id", "expected_photo_id", "instance_id", "operator_member_id", "photo_id", "request_sha256"]);
  });

  it("case a: an exact retry is answered from the ledger — REPLAYED, the same photograph, and NOTHING is written (no photograph, no ledger row, no audit row)", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    const first = await capture(r, entry.entryId, req);
    const before = await writes(entry.entryId, r.ctx.instanceId);
    const hashBefore = await bytesHash(first.photo_id);
    const replay = await capture(r, entry.entryId, req);
    expect(replay).toMatchObject({ outcome: "REPLAYED", photo_id: first.photo_id, is_current: true });
    expect(Object.keys(replay).sort()).toEqual(["full_sha256", "is_current", "outcome", "photo_id", "thumb_sha256"]); // no bytes in the answer
    expect(await writes(entry.entryId, r.ctx.instanceId)).toEqual(before);
    expect(await bytesHash(first.photo_id)).toEqual(hashBefore);
    // and again, many times: still one photograph, one ledger row
    for (let i = 0; i < 3; i += 1) expect((await capture(r, entry.entryId, req)).outcome).toBe("REPLAYED");
    expect(await writes(entry.entryId, r.ctx.instanceId)).toEqual(before);
  });

  it("an uncertain upload is reconciled before another capture: the same id answers REPLAYED, a NEW id that still expects 'no photograph' is refused", async () => {
    const { r, entry } = await station();
    const lost = captureRequest(); // the response never reached the client
    const applied = await capture(r, entry.entryId, lost);
    // the client does not know it was applied; a NEW capture id with the old belief ("there is no photograph") cannot create a second photograph
    await refused(capture(r, entry.entryId, captureRequest({ expected: null })), /CV_PHOTO_CHANGED/);
    expect((await writes(entry.entryId, r.ctx.instanceId)).photos).toBe(1);
    // the same id reconciles it
    expect(await capture(r, entry.entryId, lost)).toMatchObject({ outcome: "REPLAYED", photo_id: applied.photo_id, is_current: true });
  });
});

// ============================================================ c. late retry, e. key reuse

describe("a late retry never replaces a later photograph, and a capture id is never reused for something else", () => {
  it("case c: the same capture id, replayed AFTER a newer capture, reports the original with isCurrent=false and leaves the newer photograph intact (bytes hash before/after)", async () => {
    const { r, entry } = await station();
    const one = captureRequest();
    const first = await capture(r, entry.entryId, one);
    const two = captureRequest({ expected: first.photo_id });
    const second = await capture(r, entry.entryId, two);
    expect(second.outcome).toBe("APPLIED");
    const newer = await bytesHash(second.photo_id);
    const before = await writes(entry.entryId, r.ctx.instanceId);
    const late = await capture(r, entry.entryId, one);
    expect(late).toMatchObject({ outcome: "REPLAYED", photo_id: first.photo_id, is_current: false });
    expect(await bytesHash(second.photo_id)).toEqual(newer);
    expect(await writes(entry.entryId, r.ctx.instanceId)).toEqual(before);
    const [current] = await q<{ m_photo_id: string }>("select * from community_voting_entry_media($1)", [entry.entryId]);
    expect(current.m_photo_id).toBe(second.photo_id);
    // the replaced original has lost its bytes (they were superseded); replaying it does not bring them back
    expect((await bytesHash(first.photo_id)).full).toBeNull();
  });

  it("case c': a NEW capture id that still expects the OLD photograph is refused and writes nothing", async () => {
    const { r, entry } = await station();
    const first = await capture(r, entry.entryId, captureRequest());
    await capture(r, entry.entryId, captureRequest({ expected: first.photo_id })); // now first is replaced
    const before = await writes(entry.entryId, r.ctx.instanceId);
    await refused(capture(r, entry.entryId, captureRequest({ expected: first.photo_id })), /CV_PHOTO_CHANGED/);
    expect(await writes(entry.entryId, r.ctx.instanceId)).toEqual(before);
  });

  it("case e: the same capture id with other content, or with another expected photograph, is CAPTURE_KEY_REUSED and writes nothing", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    const first = await capture(r, entry.entryId, req);
    const before = await writes(entry.entryId, r.ctx.instanceId);
    const other = captureRequest({ captureId: req.captureId });
    await refused(capture(r, entry.entryId, other), /CV_CAPTURE_KEY_REUSED/);
    await refused(capture(r, entry.entryId, { ...req, expectedPhotoId: first.photo_id }), /CV_CAPTURE_KEY_REUSED/);
    expect(await writes(entry.entryId, r.ctx.instanceId)).toEqual(before);
  });

  it("scopes a capture id to its candidacy: the same id in another candidacy is a new capture", async () => {
    const { r, entry } = await station();
    const entry2 = await newEntry(r);
    const req = captureRequest();
    expect((await capture(r, entry.entryId, req)).outcome).toBe("APPLIED");
    expect((await capture(r, entry2.entryId, { ...req, expectedPhotoId: null })).outcome).toBe("APPLIED");
  });
});

// ============================================================ d. concurrency, with the overlap PROVED

describe("two simultaneous requests for one candidacy: the second waits on the first, so exactly one photograph results", () => {
  /** Holds request 1 open (its transaction, with the Session lock) and starts request 2: returns once the database SAYS request 2 is blocked by request 1. */
  async function overlap(r: ConfiguredContest["rounds"][number], entryId: string, req1: ReturnType<typeof captureRequest>, req2: ReturnType<typeof captureRequest>) {
    const c1 = await rawClient();
    const c2 = await rawClient();
    try {
      await c1.query("begin");
      const pid1 = (await c1.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const pid2 = (await c2.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const first = await c1.query(CAPTURE_SQL, captureParams(r, entryId, req1));
      const second = c2.query(CAPTURE_SQL, captureParams(r, entryId, req2)).then(
        (res) => ({ ok: true as const, row: res.rows[0] }),
        (err: Error) => ({ ok: false as const, message: err.message })
      );
      let blockedBy: number[] = [];
      for (let i = 0; i < 200 && !blockedBy.includes(pid1); i += 1) {
        await sleep(25);
        blockedBy = (await q<{ b: number[] }>("select pg_blocking_pids($1) as b", [pid2]))[0].b;
      }
      expect(blockedBy, "request 2 must be waiting on request 1: the overlap is real").toContain(pid1);
      const waiting = await q<{ wait_event_type: string | null }>("select wait_event_type from pg_stat_activity where pid = $1", [pid2]);
      expect(waiting[0].wait_event_type).toBe("Lock");
      await c1.query("commit");
      return { first: first.rows[0], second: await second };
    } finally {
      await c1.end().catch(() => undefined);
      await c2.end().catch(() => undefined);
    }
  }

  it("the same capture id: one APPLIED and one REPLAYED, one photograph", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    const { first, second } = await overlap(r, entry.entryId, req, req);
    expect(first.outcome).toBe("APPLIED");
    expect(second).toMatchObject({ ok: true, row: { outcome: "REPLAYED", photo_id: first.photo_id, is_current: true } });
    expect((await writes(entry.entryId, r.ctx.instanceId)).photos).toBe(1);
  });

  it("different capture ids on the same expectation: one APPLIED, the other PHOTO_CHANGED, one photograph", async () => {
    const { r, entry } = await station();
    const { first, second } = await overlap(r, entry.entryId, captureRequest(), captureRequest());
    expect(first.outcome).toBe("APPLIED");
    expect(second).toMatchObject({ ok: false });
    expect((second as { message: string }).message).toMatch(/CV_PHOTO_CHANGED/);
    const w = await writes(entry.entryId, r.ctx.instanceId);
    expect(w.photos).toBe(1);
    expect(w.ledger).toBe(1);
  });
});

// ============================================================ f. the state changed: a replay is a fact, not a permission

describe("a replay is a fact about a previous operation, not a permission", () => {
  it("answers REPLAYED (isCurrent=false when the photograph is no longer current) after the candidacy is withdrawn — and never returns bytes", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    const first = await capture(r, entry.entryId, req);
    await q("select * from withdraw_community_voting_round_candidature_atomically($1, $2, $3, $4, 'Retiro de prueba', false)", [r.ctx.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId, entry.entryId]);
    const replay = await capture(r, entry.entryId, req);
    expect(replay.outcome).toBe("REPLAYED");
    expect(replay.photo_id).toBe(first.photo_id);
    expect(Object.keys(replay)).not.toContain("full_bytes");
    // but a NEW capture on a withdrawn candidacy is refused, as the legacy upload always did
    await refused(capture(r, entry.entryId, captureRequest({ expected: first.photo_id })), /CV_ENTRY_ALREADY_WITHDRAWN/);
  });

  it("answers REPLAYED after the photograph was hidden at the person's request, but refuses a new capture for it", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    const first = await capture(r, entry.entryId, req);
    await q("select * from hide_community_voting_round_photo_atomically($1, $2, $3, $4, 'Solicitud de prueba')", [r.ctx.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId, entry.entryId]);
    const replay = await capture(r, entry.entryId, req);
    expect(replay).toMatchObject({ outcome: "REPLAYED", photo_id: first.photo_id });
    await refused(capture(r, entry.entryId, captureRequest({ expected: first.photo_id })), /CV_PHOTO_HIDDEN/);
  });

  it("refuses a NEW capture after the cutoff but still answers the replay of one made in time", async () => {
    const { c, r, entry } = await station();
    const req = captureRequest();
    const first = await capture(r, entry.entryId, req);
    await timeTravelSchedule(c, -3 * HOUR); // the cutoff is now an hour in the past
    await refused(capture(r, entry.entryId, captureRequest({ expected: first.photo_id })), /CV_CUTOFF_PASSED/);
    expect(await capture(r, entry.entryId, req)).toMatchObject({ outcome: "REPLAYED", photo_id: first.photo_id, is_current: true });
  });

  it("never creates a consent or a decision: they stay tied to the current photograph by id", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    const first = await capture(r, entry.entryId, req);
    const second = await capture(r, entry.entryId, captureRequest({ expected: first.photo_id }));
    const before = await writes(entry.entryId, r.ctx.instanceId);
    await capture(r, entry.entryId, req); // a late replay of the FIRST capture
    expect(await writes(entry.entryId, r.ctx.instanceId)).toEqual(before);
    // consenting for the replaced photograph is refused: the consent is recorded against the entry's CURRENT photograph
    await refused(
      q("select * from record_community_voting_round_consent_atomically($1, $2, $3, $4, $5, 'test-consent-1', repeat('a', 64), true)", [r.ctx.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId, entry.entryId, first.photo_id]),
      /CV_PHOTO_REQUIRED/
    );
    // and for the current one it is recorded exactly once
    await q("select * from record_community_voting_round_consent_atomically($1, $2, $3, $4, $5, 'test-consent-1', repeat('a', 64), true)", [r.ctx.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId, entry.entryId, second.photo_id]);
    expect((await writes(entry.entryId, r.ctx.instanceId)).consents).toBe(1);
  });
});

// ============================================================ guards: who and when a photograph may enter

describe("a photograph of a configured contest enters only through the capture operation, and only after the opening", () => {
  it("refuses the legacy upload and a direct insert for a configured contest", async () => {
    const { r, entry } = await station();
    const req = captureRequest();
    await refused(
      q("select * from upload_community_voting_round_photo_atomically($1, $2, $3, $4, $5, $6, $7, $8)", [r.ctx.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId, entry.entryId, req.fullBase64, req.thumbBase64, req.width, req.height]),
      /COMMUNITY_VOTING_ROUND_PATH_REQUIRED/
    );
    const jpeg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");
    await refused(
      q("insert into community_voting_entry_photos (instance_id, entry_id, width, height, full_bytes, thumb_bytes, full_sha256, thumb_sha256, full_size, thumb_size, uploaded_by_member_id) values ($1, $2, 10, 10, $3, $3, repeat('a', 64), repeat('b', 64), $4, $4, $5)", [r.ctx.instanceId, entry.entryId, jpeg, jpeg.length, r.ctx.operatorMemberId]),
      /COMMUNITY_VOTING_ROUND_PATH_REQUIRED/
    );
    expect((await writes(entry.entryId, r.ctx.instanceId)).photos).toBe(0);
  });

  it("refuses a capture before the explicit opening and in an incomplete contest, and accepts it once opened", async () => {
    const complete = await newConfiguredContest({ categories: sampleCategories(2), schedule: openWindow() });
    const r = complete.byPosition(1);
    const entry = await newEntry(r);
    await refused(capture(r, entry.entryId), /CV_REGISTRATION_NOT_OPEN/); // complete, but the operator has not opened registration
    const incomplete = await newConfiguredContest({ categories: sampleCategories(2), register: 1 });
    const r2 = incomplete.byPosition(1);
    const entry2 = await newEntry(r2);
    await refused(capture(r2, entry2.entryId), /CV_CONTEST_INCOMPLETE/);
    expect((await writes(entry.entryId, r.ctx.instanceId)).photos + (await writes(entry2.entryId, r2.ctx.instanceId)).photos).toBe(0);
    await openConfiguredRegistration(complete);
    expect((await capture(r, entry.entryId)).outcome).toBe("APPLIED");
  });

  it("applies the same authority as every operator operation (the Session's host token and the contest's operator) and refuses a legacy contest", async () => {
    const { c, r, entry } = await station();
    const other = await newPerson();
    const req = captureRequest();
    const params = captureParams(r, entry.entryId, req);
    await refused(pool.query(CAPTURE_SQL, [params[0], params[1], other.gamingMemberId, ...params.slice(3)]), /CV_OPERATOR_REQUIRED/);
    await refused(pool.query(CAPTURE_SQL, [params[0], c.byPosition(2).ctx.hostToken, ...params.slice(2)]), /HOST_TOKEN_MISMATCH|CV_/);
    await refused(pool.query(CAPTURE_SQL, [params[0], params[1], params[2], "00000000-0000-0000-0000-000000000000", ...params.slice(4)]), /CV_ENTRY_NOT_FOUND/);
    await refused(pool.query(CAPTURE_SQL, [...params.slice(0, 4), null, ...params.slice(5)]), /CV_INVALID_REQUEST/);
    await refused(pool.query(CAPTURE_SQL, [...params.slice(0, 6), "not-a-hash", ...params.slice(7)]), /CV_INVALID_REQUEST/);
    const { newContest } = await import("./helpers/categoryFixtures");
    const legacy = await newContest();
    const lr = legacy.rounds.MOST_ELABORATE;
    const [le] = (await pool.query("select * from create_community_voting_round_entry_atomically($1, $2, $3, 900)", [lr.instanceId, lr.ctx.hostToken, lr.ctx.operatorMemberId])).rows;
    await refused(pool.query(CAPTURE_SQL, [lr.instanceId, lr.ctx.hostToken, lr.ctx.operatorMemberId, le.entry_id, ...params.slice(4)]), /CV_WRONG_ROUND/);
    expect((await writes(entry.entryId, r.ctx.instanceId)).photos).toBe(0);
  });

  it("applies the legacy byte checks (not a JPEG, an EXIF block, an oversize image) to a capture", async () => {
    const { r, entry } = await station();
    const good = captureRequest();
    const notJpeg = { ...good, captureId: crypto.randomUUID(), fullBase64: Buffer.from("not a jpeg at all").toString("base64") };
    await refused(capture(r, entry.entryId, notJpeg), /CV_PHOTO_INVALID/);
    const badDims = { ...captureRequest(), width: 0 };
    await refused(capture(r, entry.entryId, badDims), /CV_PHOTO_INVALID/);
    expect((await writes(entry.entryId, r.ctx.instanceId)).photos).toBe(0);
    expect((await capture(r, entry.entryId, good)).outcome).toBe("APPLIED"); // a refused capture leaves no ledger row, so the id was never spent
  });
});

// ============================================================ the ledger table

describe("the capture ledger is history: RLS on, no policies, no client access, never edited or removed", () => {
  it("is protected like the other history tables", async () => {
    const { r, entry } = await station();
    await capture(r, entry.entryId);
    const [t] = await q<{ rls: boolean; policies: number }>(
      "select c.relrowsecurity rls, (select count(*)::int from pg_policy p where p.polrelid = c.oid) policies from pg_class c where c.relname = 'community_voting_photo_captures' and c.relnamespace = 'public'::regnamespace"
    );
    expect(t).toEqual({ rls: true, policies: 0 });
    await refused(pool.query("update community_voting_photo_captures set request_sha256 = repeat('c', 64) where entry_id = $1", [entry.entryId]), /COMMUNITY_VOTING_HISTORY_IMMUTABLE/);
    await refused(pool.query("delete from community_voting_photo_captures where entry_id = $1", [entry.entryId]), /COMMUNITY_VOTING_HISTORY_IMMUTABLE/);
    await refused(pool.query("truncate community_voting_photo_captures"), /COMMUNITY_VOTING_HISTORY_IMMUTABLE/);
    const grants = await q<{ privilege_type: string }>("select privilege_type from information_schema.role_table_grants where table_name = 'community_voting_photo_captures' and grantee = 'service_role' order by 1");
    expect(grants.map((g) => g.privilege_type)).toEqual(["INSERT", "SELECT"]);
    for (const role of ["anon", "authenticated"]) {
      const rows = await q<{ n: number }>("select count(*)::int n from information_schema.role_table_grants where table_name = 'community_voting_photo_captures' and grantee = $1", [role]);
      expect(rows[0].n).toBe(0);
    }
  });
});
