import { createHash } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import type { OperatorContext } from "../lib/gaming/communityVoting/rounds/types";
import { associate, consent, createGroup, createMember, newContest, openCategory, individuals, type CatRound } from "./helpers/categoryFixtures";
import { jpeg, newPerson, photoArgs, pool, q, repo, supabaseUrl, type Person } from "./helpers/roundsFixtures";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

/**
 * Private recovery of the CURRENT, still-pending photograph at the operator's station — the database's half, against real local Postgres.
 *
 * What is pinned here: the one read that returns a pending photograph's bytes (its THUMBNAIL only) is allowed exactly when (1) the verified
 * Gaming Member is the Instance's designated operator AND holds the Session's host token, (2) the preparation window is still open,
 * (3) the entry is a live candidacy of THIS category round, (4) the photograph asked for is the entry's current one, still pending review
 * (PENDING_CONSENT or PENDING_REVIEW), not hidden, with its bytes still stored. Every other post-authority situation answers the same
 * "nothing" so the answer is not an oracle, and each attempt is audited without the image, a contact or a credential.
 *
 * Everything is synthetic; the Community Voting rows are undeletable by design, so the throwaway database is the reset.
 */
requireLocalSupabase(supabaseUrl);
afterAll(async () => pool.end());

const THUMB_COLUMNS = ["r_content_type", "r_served", "r_thumb_b64", "r_thumb_sha256"];
const NOTHING = { r_served: false, r_content_type: null, r_thumb_b64: null, r_thumb_sha256: null };

let seed = 91_000;
const thumbOf = (s: number) => jpeg(s + 1000, 200);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** The database function, called exactly as the repository calls it. */
const readSql = (r: CatRound, entryId: string, photoId: string, ctx: OperatorContext = r.ctx) =>
  q("select * from read_community_voting_pending_photo($1, $2, $3, $4, $5)", [r.instanceId, ctx.hostToken, ctx.operatorMemberId, entryId, photoId]);
const read = (r: CatRound, entryId: string, photoId: string, ctx: OperatorContext = r.ctx) =>
  repo.readPendingPhotoThumbnail({ ...ctx, instanceId: r.instanceId, entryId, photoId });

/** A candidacy of the category with a freshly uploaded (so PENDING_CONSENT) photograph. */
async function pending(r: CatRound) {
  const entry = await repo.createRoundEntry(r.ctx);
  const s = seed++;
  const photo = await repo.uploadEntryPhoto({ ...r.ctx, entryId: entry.entryId, ...photoArgs(s) });
  return { entry, entryId: entry.entryId, photo, photoId: photo.photoId, seed: s };
}
async function consented(r: CatRound) {
  const c = await pending(r);
  await repo.recordEntryConsent({ ...r.ctx, entryId: c.entryId, photoId: c.photoId, ...consent });
  return c;
}
const stateOf = async (entryId: string) => (await q<{ m_state: string }>("select m_state from community_voting_entry_media($1)", [entryId]))[0]?.m_state;
const auditRows = (instanceId: string) =>
  q<{ operator_member_id: string; entry_id: string | null; detail: Record<string, unknown>; occurred_at: string }>(
    "select operator_member_id, entry_id, detail, occurred_at from community_voting_operator_actions where instance_id = $1 and action = 'READ_PENDING_PHOTO' order by occurred_at, action_id",
    [instanceId]
  );
const countOf = async (sql: string, params: unknown[]) => Number((await q<{ n: string }>(sql, params))[0].n);
const evidenceCounts = async (entryId: string) => ({
  consents: await countOf("select count(*) n from community_voting_entry_consents where entry_id = $1", [entryId]),
  decisions: await countOf("select count(*) n from community_voting_photo_decisions where entry_id = $1", [entryId]),
  bytesStored: await countOf("select count(*) n from community_voting_entry_photos where entry_id = $1 and thumb_bytes is not null", [entryId]),
});

/** Administrative simulation on the throwaway database only: the sanctioned code has no way to do these. Triggers are restored in the same transaction. */
async function adminTransaction(statements: Array<[string, unknown[]?]>, tables: string[]) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    for (const t of tables) await c.query(`alter table ${t} disable trigger user`);
    for (const [sql, params] of statements) await c.query(sql, params ?? []);
    for (const t of tables) await c.query(`alter table ${t} enable trigger user`);
    await c.query("commit");
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

describe("the thumbnail of the entry's current pending photograph — what is served, and only to whom", () => {
  it("serves the thumbnail of the SAME photograph in PENDING_CONSENT, again on a second read (reload, second device), and changes nothing", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const cand = await pending(r);
    expect(await stateOf(cand.entryId)).toBe("PENDING_CONSENT");
    const before = await evidenceCounts(cand.entryId);

    const first = await read(r, cand.entryId, cand.photoId);
    expect(first).not.toBeNull();
    expect(first?.photoId).toBe(cand.photoId);
    expect(first?.contentType).toBe("image/jpeg");
    expect(first?.bytes.equals(thumbOf(cand.seed))).toBe(true);
    expect(first?.sha256).toBe(cand.photo.thumbSha256);
    expect(sha(first?.bytes as Buffer)).toBe(cand.photo.thumbSha256);
    // The ORIGINAL is never what is served: not its bytes, not its digest.
    expect(first?.bytes.equals(jpeg(cand.seed, 2000))).toBe(false);
    expect(first?.sha256).not.toBe(cand.photo.fullSha256);

    const second = await read(r, cand.entryId, cand.photoId);
    expect(second?.bytes.equals(first?.bytes as Buffer)).toBe(true);
    expect(await evidenceCounts(cand.entryId)).toEqual({ ...before });
  });

  it("serves in PENDING_REVIEW without recording or implying any consent, approval or publication", async () => {
    const c = await newContest();
    const r = c.rounds.SEXIEST;
    const cand = await consented(r);
    expect(await stateOf(cand.entryId)).toBe("PENDING_REVIEW");
    const before = await evidenceCounts(cand.entryId);
    expect(before).toEqual({ consents: 1, decisions: 0, bytesStored: 1 });

    const got = await read(r, cand.entryId, cand.photoId);
    expect(got?.bytes.equals(thumbOf(cand.seed))).toBe(true);
    expect(await evidenceCounts(cand.entryId)).toEqual(before);
    expect(await stateOf(cand.entryId)).toBe("PENDING_REVIEW");
  });

  it("answers with the thumbnail columns and nothing else — no original, no contact, no identity", async () => {
    const c = await newContest();
    const r = c.rounds.FUNNIEST;
    const cand = await pending(r);
    const rows = await readSql(r, cand.entryId, cand.photoId);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(THUMB_COLUMNS);
    expect(rows[0].r_served).toBe(true);
    const asText = JSON.stringify(rows[0]);
    // (the synthetic JPEGs share their header, so only a slice from deep inside the original's body can tell the two apart)
    expect(asText).not.toContain(jpeg(cand.seed, 2000).toString("base64").slice(1500, 1564));
    expect(Buffer.from(String(rows[0].r_thumb_b64), "base64").equals(thumbOf(cand.seed))).toBe(true);
  });

  it("is never served once the photograph is decided: approved and rejected both answer nothing", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const approved = await consented(r);
    await repo.decideEntryPhoto({ ...r.ctx, entryId: approved.entryId, photoId: approved.photoId, decision: "APPROVED" });
    expect(await stateOf(approved.entryId)).toBe("APPROVED");
    expect(await read(r, approved.entryId, approved.photoId)).toBeNull();

    const rejected = await consented(r);
    await repo.decideEntryPhoto({ ...r.ctx, entryId: rejected.entryId, photoId: rejected.photoId, decision: "REJECTED" });
    expect(await read(r, rejected.entryId, rejected.photoId)).toBeNull();
    expect(await countOf("select count(*) n from community_voting_entry_photos where photo_id = $1 and thumb_bytes is null and bytes_deleted_reason = 'REJECTED'", [rejected.photoId])).toBe(1);
  });

  it("serves a group's photograph while the group is still PENDING_CONSENT (members must see it) and refuses a member's entry", async () => {
    const c = await newContest();
    const r = c.rounds.BEST_GROUP;
    const g = await createGroup(r);
    const s = seed++;
    const photo = await repo.uploadEntryPhoto({ ...r.ctx, entryId: g.entryId, ...photoArgs(s) });
    expect(await stateOf(g.entryId)).toBe("PENDING_CONSENT");
    expect((await read(r, g.entryId, photo.photoId))?.bytes.equals(thumbOf(s))).toBe(true);
    // The members have no photograph of their own: asking for one through a member's entry answers nothing.
    const m = await createMember(r, g.entryId);
    expect(await read(r, m.entryId, photo.photoId)).toBeNull();
  });
});

describe("authority — the verified member, the CURRENT designation of THIS category and the host credential, together", () => {
  it("refuses a wrong host token, a valid credential on the wrong account, a null account, an unknown instance — before anything is recorded", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const cand = await pending(r);
    const stranger: Person = await newPerson();
    const logged = (await auditRows(r.instanceId)).length;

    await expect(readSql(r, cand.entryId, cand.photoId, { ...r.ctx, hostToken: "not-the-token" })).rejects.toThrow(/HOST_TOKEN_MISMATCH/);
    // Knowing (or holding a restored copy of) the host token is not enough: the verified account must be the designated operator.
    await expect(readSql(r, cand.entryId, cand.photoId, { ...r.ctx, operatorMemberId: stranger.gamingMemberId as string })).rejects.toThrow(/CV_OPERATOR_REQUIRED/);
    await expect(readSql(r, cand.entryId, cand.photoId, { ...r.ctx, operatorMemberId: null as unknown as string })).rejects.toThrow(/CV_OPERATOR_REQUIRED/);
    await expect(
      q("select * from read_community_voting_pending_photo($1, $2, $3, $4, $5)", ["00000000-0000-4000-8000-0000000000aa", r.ctx.hostToken, r.ctx.operatorMemberId, cand.entryId, cand.photoId])
    ).rejects.toThrow(/CV_INSTANCE_NOT_FOUND/);
    expect((await auditRows(r.instanceId)).length).toBe(logged);
  });

  it("refuses the operator of ANOTHER contest, with their own or with this category's host token", async () => {
    const mine = await newContest();
    const r = mine.rounds.MOST_ELABORATE;
    const cand = await pending(r);
    const theirs = await newContest();
    const t = theirs.rounds.MOST_ELABORATE;

    await expect(readSql(r, cand.entryId, cand.photoId, t.ctx)).rejects.toThrow(/HOST_TOKEN_MISMATCH/);
    await expect(readSql(r, cand.entryId, cand.photoId, { ...r.ctx, operatorMemberId: t.ctx.operatorMemberId })).rejects.toThrow(/CV_OPERATOR_REQUIRED/);
    // ...and the designated operator is still served, so the refusals above are about authority, not about the data.
    expect((await readSql(r, cand.entryId, cand.photoId))[0].r_served).toBe(true);
  });

  it("follows the CURRENT designation per category: a revoked designation is refused at once, the others are untouched", async () => {
    const c = await newContest();
    const elaborate = c.rounds.MOST_ELABORATE;
    const sexiest = c.rounds.SEXIEST;
    const a = await pending(elaborate);
    const b = await pending(sexiest);
    const successor: Person = await newPerson();
    expect((await readSql(elaborate, a.entryId, a.photoId))[0].r_served).toBe(true);

    // No operation revokes or reassigns a designation (Instances are immutable), so the throwaway database is changed administratively.
    await adminTransaction(
      [["update community_voting_instances set operator_gaming_member_id = $2 where instance_id = $1", [elaborate.instanceId, successor.gamingMemberId]]],
      ["community_voting_instances"]
    );

    await expect(readSql(elaborate, a.entryId, a.photoId)).rejects.toThrow(/CV_OPERATOR_REQUIRED/);
    // The former operator, host token in hand, is refused for that category only...
    expect((await readSql(sexiest, b.entryId, b.photoId))[0].r_served).toBe(true);
    // ...and authority follows the designation, not the credential: the successor with the same host token is the one served now.
    const asSuccessor = { ...elaborate.ctx, operatorMemberId: successor.gamingMemberId as string };
    expect((await readSql(elaborate, a.entryId, a.photoId, asSuccessor))[0].r_served).toBe(true);
  });

  it("can be called by service_role only: not by anon, authenticated or PUBLIC", async () => {
    const rows = await q<{ role: string; allowed: boolean }>(
      `select r as role, has_function_privilege(r, 'read_community_voting_pending_photo(uuid,text,uuid,uuid,uuid)', 'execute') allowed from unnest(array['anon','authenticated','service_role']) r`
    );
    expect(Object.fromEntries(rows.map((x) => [x.role, x.allowed]))).toEqual({ anon: false, authenticated: false, service_role: true });
    const [pub] = await q<{ pub: boolean }>(
      `select exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') pub
         from pg_proc p where p.oid = 'read_community_voting_pending_photo(uuid,text,uuid,uuid,uuid)'::regprocedure`
    );
    expect(pub.pub).toBe(false);
  });
});

describe("the same 'nothing' for everything that is not an eligible current pending photograph", () => {
  it("does not reveal whether a foreign, withdrawn, replaced, hidden, decided or unknown candidacy exists", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const other = c.rounds.SEXIEST; // same contest, another category (another Instance)
    const elsewhere = (await newContest()).rounds.MOST_ELABORATE; // another contest

    const withdrawn = await pending(r);
    await repo.withdrawRoundCandidature({ ...r.ctx, entryId: withdrawn.entryId, reason: "synthetic", hidePhoto: false });
    const hidden = await pending(r);
    await repo.hideRoundPhoto({ ...r.ctx, entryId: hidden.entryId, reason: "synthetic" });
    const replaced = await pending(r);
    await repo.uploadEntryPhoto({ ...r.ctx, entryId: replaced.entryId, ...photoArgs(seed++) });
    const approved = await consented(r);
    await repo.decideEntryPhoto({ ...r.ctx, entryId: approved.entryId, photoId: approved.photoId, decision: "APPROVED" });
    const foreignSameContest = await pending(other);
    const foreignOtherContest = await pending(elsewhere);
    const memberOwner = await createGroup(c.rounds.BEST_GROUP);
    const member = await createMember(c.rounds.BEST_GROUP, memberOwner.entryId);
    const live = await pending(r);

    const cases: Array<[string, string, string]> = [
      ["withdrawn candidacy", withdrawn.entryId, withdrawn.photoId],
      ["hidden photograph", hidden.entryId, hidden.photoId],
      ["replaced photograph (the old id)", replaced.entryId, replaced.photoId],
      ["decided photograph", approved.entryId, approved.photoId],
      ["a candidacy of another category of this contest", foreignSameContest.entryId, foreignSameContest.photoId],
      ["a candidacy of another contest", foreignOtherContest.entryId, foreignOtherContest.photoId],
      ["a group member's entry", member.entryId, live.photoId],
      ["an entry id nobody has", "00000000-0000-4000-8000-0000000000e1", live.photoId],
      ["a photograph id nobody has", live.entryId, "00000000-0000-4000-8000-0000000000f1"],
      ["this entry with another entry's photograph", live.entryId, withdrawn.photoId],
    ];
    for (const [label, entryId, photoId] of cases) {
      const rows = await readSql(r, entryId, photoId);
      expect(rows, label).toEqual([NOTHING]);
      expect(await read(r, entryId, photoId), label).toBeNull();
    }
    // The control: the eligible one is served, so every 'nothing' above is a decision, not a broken call.
    expect((await readSql(r, live.entryId, live.photoId))[0].r_served).toBe(true);
    // A withdrawal keeps the bytes unless asked: the refusal is the withdrawal check, not the missing image.
    expect(await countOf("select count(*) n from community_voting_entry_photos where photo_id = $1 and thumb_bytes is not null", [withdrawn.photoId])).toBe(1);
    // The hidden photograph's bytes are erased by the privacy action itself.
    expect(await countOf("select count(*) n from community_voting_entry_photos where photo_id = $1 and thumb_bytes is null and bytes_deleted_reason = 'PRIVACY_REQUEST'", [hidden.photoId])).toBe(1);
  });
});

describe("a replaced photograph is never served, and consent/approval re-validate the current photograph on the server", () => {
  it("refuses the old id after a replacement, serves the new one, and refuses consent and approval aimed at the old one", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const first = await consented(r); // the old photo already has its consent
    const s2 = seed++;
    // "Another tab" replaces the photograph after the first was read.
    const gotFirst = await read(r, first.entryId, first.photoId);
    expect(gotFirst).not.toBeNull();
    const second = await repo.uploadEntryPhoto({ ...r.ctx, entryId: first.entryId, ...photoArgs(s2) });

    expect(await read(r, first.entryId, first.photoId)).toBeNull();
    expect((await read(r, first.entryId, second.photoId))?.bytes.equals(thumbOf(s2))).toBe(true);
    await expect(repo.decideEntryPhoto({ ...r.ctx, entryId: first.entryId, photoId: first.photoId, decision: "APPROVED" })).rejects.toMatchObject({ code: "PHOTO_REQUIRED" });
    await expect(repo.recordEntryConsent({ ...r.ctx, entryId: first.entryId, photoId: first.photoId, ...consent })).rejects.toMatchObject({ code: "PHOTO_REQUIRED" });
    // Nothing was approved by the stale attempt.
    expect(await countOf("select count(*) n from community_voting_photo_decisions where entry_id = $1", [first.entryId])).toBe(0);
  });

  it("never serves the requested photograph's bytes for another photograph, under concurrent replacement", async () => {
    const c = await newContest();
    const r = c.rounds.FUNNIEST;
    const cand = await pending(r);
    const s2 = seed++;
    const results = await Promise.all([
      ...Array.from({ length: 10 }, () => read(r, cand.entryId, cand.photoId)),
      repo.uploadEntryPhoto({ ...r.ctx, entryId: cand.entryId, ...photoArgs(s2) }),
      ...Array.from({ length: 10 }, () => read(r, cand.entryId, cand.photoId)),
    ]);
    for (const x of results) {
      if (x && "bytes" in x) {
        // A read is either answered with the photograph it asked for, as it was current at that instant, or with nothing.
        expect(x.photoId).toBe(cand.photoId);
        expect(x.bytes.equals(thumbOf(cand.seed))).toBe(true);
      }
    }
    expect(await read(r, cand.entryId, cand.photoId)).toBeNull();
  });
});

describe("the preparation window — closing, expiry, and a retention exception that must never open this read", () => {
  it("is refused once this category's voting deadline has passed, and again after the media retention date, whatever bytes remain", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const cand = await pending(r);
    expect((await read(r, cand.entryId, cand.photoId))?.photoId).toBe(cand.photoId);

    // Only this category's closing time moves into the past: retention for the CONTEST is not due yet.
    await q(
      "update community_voting_schedules set registration_opens_at=now()-interval '10 days',contestant_cutoff_at=now()-interval '9 days',voting_opens_at=now()-interval '9 days',voting_closes_at=now()-interval '8 days' where instance_id = $1",
      [r.instanceId]
    );
    expect(await read(r, cand.entryId, cand.photoId)).toBeNull();

    // Every category closed more than seven days ago and the cleanup has NOT run: the bytes are still stored (exactly what a retention
    // exception does), and the read is still closed. An exception keeps bytes; it never reopens the review station.
    const ids = Object.values(c.rounds).map((x) => x.instanceId);
    await q(
      "update community_voting_schedules set registration_opens_at=now()-interval '10 days',contestant_cutoff_at=now()-interval '9 days',voting_opens_at=now()-interval '9 days',voting_closes_at=now()-interval '8 days' where instance_id = any($1::uuid[])",
      [ids]
    );
    expect(await countOf("select count(*) n from community_voting_entry_photos where photo_id = $1 and thumb_bytes is not null", [cand.photoId])).toBe(1);
    expect(await read(r, cand.entryId, cand.photoId)).toBeNull();
    await q("select * from erase_expired_community_voting_media()");
    expect(await countOf("select count(*) n from community_voting_entry_photos where photo_id = $1 and thumb_bytes is null", [cand.photoId])).toBe(1);
    expect(await read(r, cand.entryId, cand.photoId)).toBeNull();
  });

  it("is refused once Voting has opened even if a pending photograph survives (defence in depth beyond the opening rules)", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    await individuals(r, 2);
    const straggler = await pending(r);
    // A candidacy that is still being prepared cannot be left out of the opening, so the sanctioned path withdraws it first.
    await repo.withdrawRoundCandidature({ ...r.ctx, entryId: straggler.entryId, reason: "synthetic", hidePhoto: false });
    await openCategory(r);
    expect(await read(r, straggler.entryId, straggler.photoId)).toBeNull();

    // Administratively un-withdraw it on the throwaway database: now only the preparation window can stop the read.
    await adminTransaction([["delete from community_voting_withdrawals where entry_id = $1", [straggler.entryId]]], ["community_voting_withdrawals"]);
    expect(await stateOf(straggler.entryId)).toBe("PENDING_CONSENT");
    expect(await countOf("select count(*) n from community_voting_entry_photos where photo_id = $1 and thumb_bytes is not null", [straggler.photoId])).toBe(1);
    expect(await countOf("select count(*) n from interaction_instances where session_id = $1", [r.session.sessionId])).toBeGreaterThan(0);
    expect(await read(r, straggler.entryId, straggler.photoId)).toBeNull();
  });
});

describe("the audit trail — who, which internal object, when, why and with what result; never the image, a contact or a credential", () => {
  it("records served and denied attempts and nothing that could rebuild the photograph or reach the person", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const cand = await pending(r);
    const t0 = Date.now();

    await read(r, cand.entryId, cand.photoId); // served
    await repo.uploadEntryPhoto({ ...r.ctx, entryId: cand.entryId, ...photoArgs(seed++) });
    await read(r, cand.entryId, cand.photoId); // denied: replaced
    await read(r, "00000000-0000-4000-8000-0000000000e2", cand.photoId); // denied: not an entry of this round

    const rows = await auditRows(r.instanceId);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.operator_member_id).toBe(r.ctx.operatorMemberId);
      expect(Math.abs(new Date(row.occurred_at).getTime() - t0)).toBeLessThan(60_000);
      expect(row.detail).toMatchObject({ purpose: "IN_PERSON_REVIEW", photoId: cand.photoId });
    }
    expect(rows.map((x) => x.detail.result)).toEqual(["SERVED", "DENIED", "DENIED"]);
    expect(rows[0].entry_id).toBe(cand.entryId);
    expect(rows[0].detail.reason).toBeUndefined();
    expect(rows[1].entry_id).toBe(cand.entryId);
    expect(typeof rows[1].detail.reason).toBe("string");
    // An entry that is not this round's is not recorded as one of its objects.
    expect(rows[2].entry_id).toBeNull();

    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(r.ctx.hostToken);
    expect(dump).not.toContain(thumbOf(cand.seed).toString("base64").slice(0, 48));
    expect(dump).not.toContain(jpeg(cand.seed, 2000).toString("base64").slice(0, 48));
    expect(dump).not.toMatch(/whatsapp|\+504|thumb|bytes|base64/i);
    for (const row of rows) expect(JSON.stringify(row.detail).length).toBeLessThan(400);
  });

  it("lists the new act in the operator's evidence like every other act (action and instant only)", async () => {
    const c = await newContest();
    const r = c.rounds.SEXIEST;
    const cand = await pending(r);
    await read(r, cand.entryId, cand.photoId);
    const [ev] = await q<{ ev: { operatorActions: Array<{ action: string; at: string }> } }>("select read_community_voting_round_evidence($1, $2, $3) ev", [r.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId]);
    const acts = ev.ev.operatorActions.filter((a) => a.action === "READ_PENDING_PHOTO");
    expect(acts).toHaveLength(1);
    expect(Object.keys(acts[0]).sort()).toEqual(["action", "at"]);
  });
});

describe("the public path stays closed to pending photographs", () => {
  it("serves neither the thumbnail nor the original of a PENDING_CONSENT or PENDING_REVIEW photograph, even for an associated candidate", async () => {
    const c = await newContest();
    const r = c.rounds.MOST_ELABORATE;
    const consentPending = await pending(r);
    await associate(r, consentPending.entryId, consentPending.entry.claimCode);
    const reviewPending = await consented(r);
    await associate(r, reviewPending.entryId, reviewPending.entry.claimCode);

    for (const cand of [consentPending, reviewPending]) {
      const [row] = await q<{ label: string; confirmed: boolean }>("select label, confirmed_binding_id is not null confirmed from community_voting_entries where entry_id = $1", [cand.entryId]);
      expect(row.confirmed).toBe(true);
      const alias = row.label.replace(/^#/, "");
      expect(await q("select * from read_community_voting_round_photo($1, $2, 'thumb')", [r.instanceId, alias])).toHaveLength(0);
      expect(await q("select * from read_community_voting_round_photo($1, $2, 'full')", [r.instanceId, alias])).toHaveLength(0);
    }
    // The control: once approved, the PUBLIC function serves it, so the refusals above are the state rule.
    await repo.decideEntryPhoto({ ...r.ctx, entryId: reviewPending.entryId, photoId: reviewPending.photoId, decision: "APPROVED" });
    const [approvedRow] = await q<{ label: string }>("select label from community_voting_entries where entry_id = $1", [reviewPending.entryId]);
    expect(await q("select * from read_community_voting_round_photo($1, $2, 'thumb')", [r.instanceId, approvedRow.label.replace(/^#/, "")])).toHaveLength(1);
  });
});
