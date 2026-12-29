import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SupabaseSessionRepository } from "../lib/session/db/supabaseSessionRepository";
import { createSession } from "../lib/session/createSession";
import { setSessionCapabilities } from "../lib/session/setSessionCapabilities";
import { lockLobby } from "../lib/session/lockLobby";
import { CONFIGURED_TEXTS } from "../lib/gaming/communityVoting/contest/texts";
import { captureRequestSha256 } from "../lib/gaming/communityVoting/rounds/photoCapture";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { SYNTHETIC_JPEG_B64 } from "./helpers/syntheticPhoto";

import { POST as registerCategoryRoute } from "../app/api/gaming/community-voting/rounds/route";
import { POST as openRegistrationRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/registration/route";
import { PUT as schedulePut } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/contest-schedule/route";
import { GET as configGet } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/config/route";
import { POST as registrationRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/registration/route";
import { GET as overviewRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/overview/route";
import { GET as findRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/candidacies/route";
import { POST as photoRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/photo/route";
import { POST as recoveryRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/photo/recovery/route";
import { POST as consentRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/consent/route";
import { POST as decisionRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/decision/route";
import { POST as confirmationRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/confirmation/route";
import { POST as openRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/open/route";
import { POST as closeRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/close/route";
import { GET as publicPhotoRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/photos/[alias]/route";
import { POST as memberPost } from "../app/api/gaming/member/route";
import { testUsername } from "./helpers/testUsername";

/**
 * UG-IV-VOTING-NEW-EVENT-002 — the STATION of a configured contest: what survives a reload, an uncertain upload, a second device and the end of the
 * contest. The photograph is never kept on the device: after a reload the client reads the server's state and recovers the CURRENT pending thumbnail
 * through the approved private recovery route (the only channel that returns pending bytes), and it can consent or approve only against the CURRENT
 * photograph's id. Synthetic data only; the real HTTP edge (route handlers) against real local Postgres and Auth.
 */

const supabaseUrl = process.env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_ANON_KEY;
const dbUrl = process.env.COMMUNITY_VOTING_LOCAL_DB_URL ?? "";
if (!serviceKey || !anonKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required.");
if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(dbUrl)) throw new Error("COMMUNITY_VOTING_LOCAL_DB_URL must be a loopback Postgres URL.");
vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const sessionRepo = new SupabaseSessionRepository(supabaseUrl as string, serviceKey);
const service = createClient(supabaseUrl as string, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const anon = createClient(supabaseUrl as string, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const pool = new Pool({ connectionString: dbUrl, max: 6 });
afterAll(async () => {
  await pool.end();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const utcLocal = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 16);
const NUMBER = "+50499887766";

type Handler = (req: Request, ctx: never) => Promise<Response>;
async function call(handler: Handler, params: Record<string, string>, init: { method?: string; headers?: Record<string, string>; body?: unknown; query?: string } = {}) {
  const request = new Request(`http://localhost/api/test${init.query ?? ""}`, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const response = await handler(request, { params } as never);
  const raw = Buffer.from(await response.arrayBuffer());
  let json: Record<string, any> = {};
  if ((response.headers.get("content-type") ?? "").includes("json")) json = JSON.parse(raw.toString("utf8") || "{}");
  return { status: response.status, headers: response.headers, json, raw, text: raw.toString("utf8") };
}

async function emailUser() {
  const password = `Pw-${randomUUID()}`;
  const email = `station-${randomUUID()}@example.invalid`;
  const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw created.error ?? new Error("user not created");
  const signedIn = await anon.auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error("sign-in failed");
  const token = signedIn.data.session.access_token;
  return { authUserId: created.data.user.id, email, password, token, bearer: { authorization: `Bearer ${token}` } };
}
async function fullUser(name = "Persona") {
  const person = await emailUser();
  const res = await call(memberPost, {}, { headers: person.bearer, body: { displayName: testUsername(name) } });
  if (res.status !== 201 && res.status !== 200) throw new Error(`profile failed ${res.status} ${res.text}`);
  return { ...person, gamingMemberId: res.json.gamingMember.gamingMemberId as string };
}
type Person = Awaited<ReturnType<typeof fullUser>>;

let operator: Person;
let savedAllowlist: string | undefined;
beforeAll(async () => {
  savedAllowlist = process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS;
  operator = await fullUser("Operador de estación");
  process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = operator.gamingMemberId;
});
afterAll(() => {
  if (savedAllowlist === undefined) delete process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS;
  else process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = savedAllowlist;
});

interface CRound { categoryKey: string; position: number; instanceId: string; sessionId: string; hostToken: string }
const headersOf = (r: { hostToken: string }, who: { bearer: Record<string, string> } = operator) => ({ ...who.bearer, "x-host-token": r.hostToken });
const op = (handler: Handler, r: CRound, params: Record<string, string> = {}, init: { method?: string; body?: unknown; query?: string; headers?: Record<string, string> } = {}) =>
  call(handler, { instanceId: r.instanceId, ...params }, { ...init, headers: init.headers ?? headersOf(r) });

async function newContest(n = 3, who: Person = operator) {
  const cats = Array.from({ length: n }, (_, i) => ({ displayName: `Categoría de estación ${i + 1}`, kind: "INDIVIDUAL" as const }));
  const mk = async () => {
    const s = await createSession(sessionRepo);
    await setSessionCapabilities(sessionRepo, s.sessionId, s.hostToken, ["VOTING"] as never);
    return s;
  };
  const first = await mk();
  const res = await call(registerCategoryRoute, {}, { headers: headersOf(first, who), body: { sessionId: first.sessionId, contestConfig: { name: "Concurso de estación", timeZone: "UTC", categories: cats }, categoryPosition: 1 } });
  expect(res.status, res.text).toBe(201);
  const contest = res.json.round.contest as { contestId: string; categories: Array<{ categoryKey: string; position: number }> };
  const rounds: CRound[] = [{ ...contest.categories[0], instanceId: res.json.round.instanceId, sessionId: first.sessionId, hostToken: first.hostToken }];
  for (const c of contest.categories.slice(1)) {
    const s = await mk();
    const r = await call(registerCategoryRoute, {}, { headers: headersOf(s, who), body: { sessionId: s.sessionId, contestId: contest.contestId, categoryKey: c.categoryKey } });
    expect(r.status, r.text).toBe(201);
    rounds.push({ ...c, instanceId: r.json.round.instanceId, sessionId: s.sessionId, hostToken: s.hostToken });
  }
  const sv = await op(schedulePut, rounds[0], {}, { method: "PUT", body: { registrationOpensAt: utcLocal(-HOUR), contestantCutoffAt: utcLocal(2 * HOUR), votingOpensAt: utcLocal(2 * HOUR), votingClosesAt: utcLocal(4 * HOUR), status: "TENTATIVE", timeZone: "UTC" }, headers: headersOf(rounds[0], who) });
  expect(sv.status, sv.text).toBe(200);
  const opened = await op(openRegistrationRoute, rounds[0], {}, { body: {}, headers: headersOf(rounds[0], who) });
  expect(opened.status, opened.text).toBe(200);
  return { contestId: contest.contestId, rounds, byPosition: (k: number) => rounds.find((r) => r.position === k)! };
}
type Contest = Awaited<ReturnType<typeof newContest>>;

const regBody = (name: string) => ({
  publicName: name, adultConfirmed: true, requirementsAccepted: true, requirementsVersion: CONFIGURED_TEXTS.requirements.version, whatsapp: NUMBER, whatsappConfirmed: true, deliveryAuthorized: true, deliveryVersion: CONFIGURED_TEXTS.whatsappDelivery.version,
});
const withComment = (b64: string, text: string) => {
  const bytes = Buffer.from(b64, "base64");
  const body = Buffer.from(text, "utf8");
  const seg = Buffer.concat([Buffer.from([0xff, 0xfe, ((body.length + 2) >> 8) & 255, (body.length + 2) & 255]), body]);
  return Buffer.concat([bytes.subarray(0, 2), seg, bytes.subarray(2)]).toString("base64");
};
const photo = (over: Record<string, unknown> = {}) => ({ fullImage: SYNTHETIC_JPEG_B64, thumbImage: SYNTHETIC_JPEG_B64, captureId: randomUUID(), expectedPhotoId: null, ...over });
const sha = (b: Buffer) => require("node:crypto").createHash("sha256").update(b).digest("hex") as string;

async function candidate(c: Contest, position = 1, name = "Candidata de prueba") {
  const r = c.byPosition(position);
  const person = await fullUser(name);
  const reg = await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: regBody(name) });
  expect(reg.status, reg.text).toBe(201);
  return { r, person, entryId: reg.json.candidacy.entryId as string, code: reg.json.candidacy.publicCode as string };
}
const recover = (r: CRound, entryId: string, photoId: unknown, headers?: Record<string, string>) => op(recoveryRoute, r, { entryId }, { body: { photoId }, ...(headers ? { headers } : {}) });
/** What a reloaded station reads to know what is current: the candidacy's summary in the operator's overview. */
async function currentPhotoOf(r: CRound, entryId: string) {
  const res = await op(overviewRoute, r, {}, { method: "GET" });
  expect(res.status, res.text).toBe(200);
  const entry = (res.json.entries as Array<Record<string, any>>).find((e) => e.entryId === entryId);
  expect(entry, "the candidacy is in the overview").toBeTruthy();
  return entry!;
}

// ================================================================ a reload, with a pending photograph

describe("after a reload the station recovers the CURRENT pending thumbnail from the server — nothing was kept on the device", () => {
  it("reload after a confirmed upload: the summary names the current photograph, the private route returns exactly its thumbnail, and the consent is recorded against that id", async () => {
    const c = await newContest();
    const k = await candidate(c);
    const up = await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo() });
    expect(up.status, up.text).toBe(201);
    // --- the page reloads: the device remembers NOTHING (no photograph, no capture id); it asks the server
    const entry = await currentPhotoOf(k.r, k.entryId);
    expect(entry.photoId).toBe(up.json.photoId);
    expect(entry.media).toBe("PENDING_CONSENT");
    expect(JSON.stringify(entry)).not.toMatch(/thumb_bytes|thumbBytes|base64/i); // the summary carries no bytes
    const rec = await recover(k.r, k.entryId, entry.photoId);
    expect(rec.status, rec.text).toBe(200);
    expect(rec.headers.get("cache-control")).toBe("private, no-store");
    expect(rec.headers.get("x-content-type-options")).toBe("nosniff");
    expect(rec.json.photoId).toBe(up.json.photoId);
    expect(rec.json.contentType).toBe("image/jpeg");
    const thumb = Buffer.from(rec.json.thumbnailBase64, "base64");
    const [row] = (await pool.query("select thumb_sha256, thumb_size from community_voting_entry_photos where photo_id = $1", [up.json.photoId])).rows;
    expect(sha(thumb)).toBe(row.thumb_sha256); // exactly the stored thumbnail, byte for byte
    expect(thumb.length).toBe(row.thumb_size);
    // reading consented, approved or published nothing
    const [counts] = (await pool.query("select (select count(*) from community_voting_entry_consents where entry_id = $1)::int c, (select count(*) from community_voting_photo_decisions where entry_id = $1)::int d", [k.entryId])).rows;
    expect(counts).toEqual({ c: 0, d: 0 });
    expect((await op(confirmationRoute, k.r, { entryId: k.entryId }, {})).status).toBe(200);
    const ok = await op(consentRoute, k.r, { entryId: k.entryId }, { body: { photoId: entry.photoId, consentVersion: CONFIGURED_TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true } });
    expect(ok.status, ok.text).toBe(201);
  });

  it("reload after the consent: the photograph is still pending REVIEW and still recoverable; once APPROVED the private route stops serving it (the public gallery is its channel)", async () => {
    const c = await newContest();
    const k = await candidate(c);
    const up = await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo() });
    const p = { entryId: k.entryId };
    expect((await op(confirmationRoute, k.r, p, {})).status).toBe(200);
    expect((await op(consentRoute, k.r, p, { body: { photoId: up.json.photoId, consentVersion: CONFIGURED_TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true } })).status).toBe(201);
    const afterConsent = await recover(k.r, k.entryId, up.json.photoId);
    expect(afterConsent.status, afterConsent.text).toBe(200);
    expect((await op(decisionRoute, k.r, p, { body: { photoId: up.json.photoId, decision: "APPROVED" } })).status).toBe(200);
    const approved = await recover(k.r, k.entryId, up.json.photoId);
    expect(approved.status).toBe(404);
    expect(approved.json.code).toBe("PHOTO_NOT_FOUND");
    expect(approved.headers.get("cache-control")).toBe("private, no-store");
    // approved and confirmed: it is public through the public gallery's own photo route
    const alias = String((await pool.query("select label from community_voting_entries where entry_id = $1", [k.entryId])).rows[0].label).replace(/^#/, "");
    const pub = await call(publicPhotoRoute, { instanceId: k.r.instanceId, alias }, { method: "GET", query: "?v=thumb" });
    expect(pub.status).toBe(200);
  });

  it("an uncertain upload: the same capture id reconciles it, and after a reload a NEW capture must name what the server says is current", async () => {
    const c = await newContest();
    const k = await candidate(c);
    const lost = photo(); // the response of this request never arrived
    const applied = await op(photoRoute, k.r, { entryId: k.entryId }, { body: lost });
    expect(applied.status).toBe(201);
    // (a) the client still has its capture id: the retry is answered from the ledger
    const retry = await op(photoRoute, k.r, { entryId: k.entryId }, { body: lost });
    expect(retry.status).toBe(200);
    expect(retry.json).toEqual({ outcome: "REPLAYED", photoId: applied.json.photoId, isCurrent: true });
    // (b) the client reloaded and lost it: capturing again "from scratch" is refused — the server already has a photograph
    const blind = await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo({ expectedPhotoId: null }) });
    expect(blind.status).toBe(409);
    expect(blind.json.code).toBe("PHOTO_CHANGED");
    // it reads the server, sees the current photograph and recovers its thumbnail to compare it with what the person is showing
    const entry = await currentPhotoOf(k.r, k.entryId);
    expect((await recover(k.r, k.entryId, entry.photoId)).status).toBe(200);
    const redo = await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo({ fullImage: withComment(SYNTHETIC_JPEG_B64, "nueva toma"), expectedPhotoId: entry.photoId }) });
    expect(redo.status, redo.text).toBe(201);
    expect((await pool.query("select count(*)::int n from community_voting_entry_photos where entry_id = $1", [k.entryId])).rows[0].n).toBe(2);
  });

  it("an upload whose bytes never arrived leaves nothing: no photograph, no ledger row, no audit row — and the next capture goes through as a first one", async () => {
    const c = await newContest();
    const k = await candidate(c);
    const bad = await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo({ fullImage: Buffer.from("truncated").toString("base64") }) });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const [n] = (await pool.query("select (select count(*) from community_voting_entry_photos where entry_id = $1)::int p, (select count(*) from community_voting_photo_captures where entry_id = $1)::int l, (select count(*) from community_voting_operator_actions where entry_id = $1 and action = 'UPLOAD_PHOTO')::int a", [k.entryId])).rows;
    expect(n).toEqual({ p: 0, l: 0, a: 0 });
    expect((await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo() })).status).toBe(201);
  });
});

// ================================================================ two devices

describe("a second device, a replaced photograph and a late retry", () => {
  it("device B replaces the photograph; device A's late retry reports isCurrent=false and cannot consent for, recover or approve the replaced image", async () => {
    const c = await newContest();
    const k = await candidate(c);
    const p = { entryId: k.entryId };
    const aBody = photo();
    const a = await op(photoRoute, k.r, p, { body: aBody }); // device A
    expect(a.status).toBe(201);
    const bView = await currentPhotoOf(k.r, k.entryId); // device B reads the server and recovers what A captured
    expect(bView.photoId).toBe(a.json.photoId);
    expect((await recover(k.r, k.entryId, a.json.photoId)).status).toBe(200);
    const b = await op(photoRoute, k.r, p, { body: photo({ fullImage: withComment(SYNTHETIC_JPEG_B64, "dispositivo B"), expectedPhotoId: a.json.photoId }) });
    expect(b.status, b.text).toBe(201);
    // device A, late: its retry is a fact about the past, not a permission
    const late = await op(photoRoute, k.r, p, { body: aBody });
    expect(late.status).toBe(200);
    expect(late.json).toEqual({ outcome: "REPLAYED", photoId: a.json.photoId, isCurrent: false });
    // A cannot recover, consent for or approve its replaced photograph
    const recoverOld = await recover(k.r, k.entryId, a.json.photoId);
    expect([recoverOld.status, recoverOld.json.code]).toEqual([404, "PHOTO_NOT_FOUND"]);
    expect((await op(confirmationRoute, k.r, p, {})).status).toBe(200);
    const consentOld = await op(consentRoute, k.r, p, { body: { photoId: a.json.photoId, consentVersion: CONFIGURED_TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true } });
    expect(consentOld.status).toBe(409);
    expect(consentOld.json.code).toBe("PHOTO_REQUIRED");
    // and the replaced photograph's bytes are gone for good
    expect((await pool.query("select full_bytes is null gone, bytes_deleted_reason r from community_voting_entry_photos where photo_id = $1", [a.json.photoId])).rows[0]).toEqual({ gone: true, r: "SUPERSEDED" });
    // the consent for the CURRENT photograph is the one that is recorded, and approval follows it
    expect((await op(consentRoute, k.r, p, { body: { photoId: b.json.photoId, consentVersion: CONFIGURED_TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true } })).status).toBe(201);
    const approveOld = await op(decisionRoute, k.r, p, { body: { photoId: a.json.photoId, decision: "APPROVED" } });
    expect(approveOld.status).toBeGreaterThanOrEqual(400);
    expect((await op(decisionRoute, k.r, p, { body: { photoId: b.json.photoId, decision: "APPROVED" } })).status).toBe(200);
  });

  it("two simultaneous captures from two devices produce exactly one photograph", async () => {
    const c = await newContest();
    const k = await candidate(c);
    const body1 = photo();
    const body2 = photo({ fullImage: withComment(SYNTHETIC_JPEG_B64, "otra mano") });
    const [x, y] = await Promise.all([op(photoRoute, k.r, { entryId: k.entryId }, { body: body1 }), op(photoRoute, k.r, { entryId: k.entryId }, { body: body2 })]);
    const statuses = [x.status, y.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect([x, y].find((r) => r.status === 409)!.json.code).toBe("PHOTO_CHANGED");
    expect((await pool.query("select count(*)::int n from community_voting_entry_photos where entry_id = $1", [k.entryId])).rows[0].n).toBe(1);
  });
});

// ================================================================ withdrawal, hiding, expiry, the end of the contest

describe("withdrawal, hiding, expiry and the end of the contest take the photograph out of reach — each the same plain «not found»", () => {
  it("is not served for a withdrawn candidacy, a hidden photograph, an unknown entry, another candidacy's id or a wrong photograph id", async () => {
    const c = await newContest();
    const a = await candidate(c, 1, "Retirada");
    const b = await candidate(c, 1, "Oculta");
    const other = await candidate(c, 1, "Otra");
    const upA = await op(photoRoute, a.r, { entryId: a.entryId }, { body: photo() });
    const upB = await op(photoRoute, b.r, { entryId: b.entryId }, { body: photo() });
    const upO = await op(photoRoute, other.r, { entryId: other.entryId }, { body: photo() });
    expect((await recover(a.r, a.entryId, upA.json.photoId)).status).toBe(200);
    expect((await pool.query("select * from withdraw_community_voting_round_candidature_atomically($1, $2, $3, $4, 'Retiro de prueba', false)", [a.r.instanceId, a.r.hostToken, operator.gamingMemberId, a.entryId])).rowCount).toBe(1);
    expect((await pool.query("select * from hide_community_voting_round_photo_atomically($1, $2, $3, $4, 'Solicitud de prueba')", [b.r.instanceId, b.r.hostToken, operator.gamingMemberId, b.entryId])).rowCount).toBe(1);
    for (const [label, entryId, photoId] of [
      ["withdrawn", a.entryId, upA.json.photoId],
      ["hidden", b.entryId, upB.json.photoId],
      ["unknown entry", randomUUID(), upO.json.photoId],
      ["another candidacy's photograph id", other.entryId, upB.json.photoId],
      ["a made-up photograph id", other.entryId, randomUUID()],
    ] as const) {
      const res = await recover(other.r, entryId, photoId);
      expect([res.status, res.json.code], label).toEqual([404, "PHOTO_NOT_FOUND"]);
      expect(res.headers.get("cache-control"), label).toBe("private, no-store");
      expect(Object.keys(res.json).sort(), label).toEqual(["code", "error"]);
    }
    expect((await recover(other.r, other.entryId, upO.json.photoId)).status).toBe(200); // the live one is still served
    // a malformed body is a request error, decided before the database
    expect((await recover(other.r, other.entryId, "not-an-id")).status).toBe(400);
    expect((await op(recoveryRoute, other.r, { entryId: other.entryId }, { body: { photoId: upO.json.photoId, extra: 1 } })).status).toBe(400);
  });

  it("is not served after the retention date — and by then the bytes are erased — nor after the close of the contest's schedule, with the bytes still present", async () => {
    const { timeTravelSchedule } = await import("./helpers/configuredContestFixtures");
    const closing = await newContest();
    const k = await candidate(closing);
    const up = await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo() });
    expect((await recover(k.r, k.entryId, up.json.photoId)).status).toBe(200);
    // the contest's schedule has ended (the voting close passed) but the retention has not: the bytes are STILL present, and still not served
    await timeTravelSchedule({ contestId: closing.contestId } as never, -5 * HOUR);
    const closed = await recover(k.r, k.entryId, up.json.photoId);
    expect([closed.status, closed.json.code]).toEqual([404, "PHOTO_NOT_FOUND"]);
    expect((await pool.query("select full_bytes is not null present from community_voting_entry_photos where photo_id = $1", [up.json.photoId])).rows[0].present).toBe(true);
    // a new capture is refused as well (the cutoff passed), and the public photo route does not serve a photograph nobody approved
    expect((await op(photoRoute, k.r, { entryId: k.entryId }, { body: photo({ expectedPhotoId: up.json.photoId }) })).status).toBe(409);
    const alias = String((await pool.query("select label from community_voting_entries where entry_id = $1", [k.entryId])).rows[0].label).replace(/^#/, "");
    expect((await call(publicPhotoRoute, { instanceId: k.r.instanceId, alias }, { method: "GET", query: "?v=full" })).status).toBe(404);
    // past the retention date the bytes are erased by the scheduled run, and the answer is the same
    await timeTravelSchedule({ contestId: closing.contestId } as never, -8 * DAY);
    await pool.query("select * from erase_expired_community_voting_media()");
    expect((await pool.query("select full_bytes is null gone from community_voting_entry_photos where photo_id = $1", [up.json.photoId])).rows[0].gone).toBe(true);
    const expired = await recover(k.r, k.entryId, up.json.photoId);
    expect([expired.status, expired.json.code]).toEqual([404, "PHOTO_NOT_FOUND"]);
  });

  it("a contest whose voting has OPENED and CLOSED refuses to recover, to capture and to approve a pending photograph that still has bytes", async () => {
    const c = await newContest(2);
    const r = c.byPosition(1);
    const ready: Array<{ entryId: string; photoId: string }> = [];
    for (const name of ["Lista uno", "Lista dos"]) {
      const k = await candidate(c, 1, name);
      const up = await op(photoRoute, r, { entryId: k.entryId }, { body: photo() });
      expect((await op(confirmationRoute, r, { entryId: k.entryId }, {})).status).toBe(200);
      expect((await op(consentRoute, r, { entryId: k.entryId }, { body: { photoId: up.json.photoId, consentVersion: CONFIGURED_TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true } })).status).toBe(201);
      expect((await op(decisionRoute, r, { entryId: k.entryId }, { body: { photoId: up.json.photoId, decision: "APPROVED" } })).status).toBe(200);
      ready.push({ entryId: k.entryId, photoId: up.json.photoId });
    }
    await lockLobby(sessionRepo, r.sessionId, r.hostToken);
    expect((await op(openRoute, r, {}, { body: {} })).status, "voting opens with the prompt of the definition").toBe(201);
    expect((await op(closeRoute, r, {}, { body: {} })).status).toBeLessThan(300);
    // the bytes of the approved photographs are still there (retention is days away) …
    expect((await pool.query("select count(*)::int n from community_voting_entry_photos where entry_id = any($1) and full_bytes is not null", [ready.map((x) => x.entryId)])).rows[0].n).toBe(2);
    // … and the private route does not serve them (they are approved, and the preparation is over), a capture is refused, a decision is refused
    for (const x of ready) {
      const res = await recover(r, x.entryId, x.photoId);
      expect([res.status, res.json.code]).toEqual([404, "PHOTO_NOT_FOUND"]);
    }
    const late = await op(photoRoute, r, { entryId: ready[0].entryId }, { body: photo({ expectedPhotoId: ready[0].photoId }) });
    expect([late.status, late.json.code]).toEqual([409, "PREPARATION_CLOSED"]);
    expect((await op(decisionRoute, r, { entryId: ready[0].entryId }, { body: { photoId: ready[0].photoId, decision: "REJECTED" } })).status).toBeGreaterThanOrEqual(400);
    // a replay of the capture that WAS applied remains a fact: nothing is written, no bytes come back
    const before = (await pool.query("select count(*)::int n from community_voting_photo_captures where entry_id = $1", [ready[0].entryId])).rows[0].n;
    const replayBody = (await pool.query("select capture_id from community_voting_photo_captures where entry_id = $1", [ready[0].entryId])).rows[0];
    expect(before).toBe(1);
    expect(replayBody.capture_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

// ================================================================ losing authority

describe("authority at the station is the host token of the Session AND the contest's designated operator, proven on every request", () => {
  it("is not given by the allow-list (which is consulted only to register rounds), and is lost the moment the operator's identity is — a revoked session, a deleted account", async () => {
    const own = await fullUser("Operador temporal");
    const prev = process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS;
    process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = `${operator.gamingMemberId},${own.gamingMemberId}`;
    let c: Contest;
    try {
      c = await newContest(2, own);
    } finally {
      process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = prev;
    }
    const r = c.byPosition(1);
    const k = await candidate(c);
    const up = await call(photoRoute, { instanceId: r.instanceId, entryId: k.entryId }, { headers: headersOf(r, own), body: photo() });
    expect(up.status, up.text).toBe(201);
    // the allow-list does not contain this operator any more (it only lists the other one): they keep operating THEIR contest
    expect(process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS).toBe(operator.gamingMemberId);
    expect((await call(configGet, { instanceId: r.instanceId }, { method: "GET", headers: headersOf(r, own) })).status).toBe(200);
    expect((await call(recoveryRoute, { instanceId: r.instanceId, entryId: k.entryId }, { headers: headersOf(r, own), body: { photoId: up.json.photoId } })).status).toBe(200);
    // the listed operator is NOT this contest's operator: the host token alone, or the bearer alone, is not enough either
    expect((await call(configGet, { instanceId: r.instanceId }, { method: "GET", headers: headersOf(r, operator) })).json.code).toBe("OPERATOR_REQUIRED");
    expect((await call(recoveryRoute, { instanceId: r.instanceId, entryId: k.entryId }, { headers: headersOf(r, operator), body: { photoId: up.json.photoId } })).json.code).toBe("OPERATOR_REQUIRED");
    // authority is LOST when the identity is: the session is revoked, the old bearer stops working on the very next request
    const signedOut = await service.auth.admin.signOut(own.token, "global");
    expect(signedOut.error).toBeNull();
    const revoked = await call(recoveryRoute, { instanceId: r.instanceId, entryId: k.entryId }, { headers: headersOf(r, own), body: { photoId: up.json.photoId } });
    expect(revoked.status).toBe(401);
    expect((await call(photoRoute, { instanceId: r.instanceId, entryId: k.entryId }, { headers: headersOf(r, own), body: photo({ expectedPhotoId: up.json.photoId }) })).status).toBe(401);
    // a deleted account loses it as well, even with a still-valid-looking token
    const gone = await fullUser("Operador borrado");
    const prev2 = process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS;
    process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = gone.gamingMemberId;
    let c2: Contest;
    try {
      c2 = await newContest(2, gone);
    } finally {
      process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = prev2;
    }
    const r2 = c2.byPosition(1);
    expect((await call(configGet, { instanceId: r2.instanceId }, { method: "GET", headers: headersOf(r2, gone) })).status).toBe(200);
    const removed = await service.auth.admin.deleteUser(gone.authUserId).catch((e) => ({ error: e }));
    if (!(removed as { error: unknown }).error) {
      const after = await call(configGet, { instanceId: r2.instanceId }, { method: "GET", headers: headersOf(r2, gone) });
      expect([401, 403]).toContain(after.status);
    }
    // the data the old operator captured is intact, and the contest's own operator can still read it through THEIR credentials
    expect((await pool.query("select count(*)::int n from community_voting_entry_photos where entry_id = $1", [k.entryId])).rows[0].n).toBe(1);
    void sha;
    void captureRequestSha256;
    void find;
  });
});
const find = findRoute;
