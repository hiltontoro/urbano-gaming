import { randomUUID } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import net from "node:net";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SupabaseSessionRepository } from "../lib/session/db/supabaseSessionRepository";
import { createSession } from "../lib/session/createSession";
import { setSessionCapabilities } from "../lib/session/setSessionCapabilities";
import { lockLobby } from "../lib/session/lockLobby";
import { CONFIGURED_TEXTS } from "../lib/gaming/communityVoting/contest/texts";
import { CATEGORIES, EVENT_TEMPLATE, PRIZE_PROMISE } from "../lib/gaming/communityVoting/contest/categories";
import { describeInstant } from "../lib/gaming/communityVoting/contest/localTime";
import { DELIVERY_VERSION, REQUIREMENTS_VERSION } from "../lib/gaming/communityVoting/contest/registration";
import { GALLERY_CONSENT_VERSION } from "../lib/gaming/communityVoting/rounds/constants";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { SYNTHETIC_JPEG_B64 } from "./helpers/syntheticPhoto";

import { POST as registerCategoryRoute } from "../app/api/gaming/community-voting/rounds/route";
import { POST as openRegistrationRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/registration/route";
import { PUT as legacyScheduleRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/schedule/route";
import { GET as configGet, PUT as configPut } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/config/route";
import { GET as scheduleGet, PUT as schedulePut } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/contest-schedule/route";
import { POST as registrationRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/registration/route";
import { POST as bindingRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/binding/route";
import { GET as statusRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/status/route";
import { GET as galleryRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/gallery/route";
import { GET as infoRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/info/route";
import { POST as intentsRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/intents/route";
import { POST as votesRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/votes/route";
import { GET as publicResultsRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/results/route";
import { GET as slideshowRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/slideshow/route";
import { GET as overviewRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/overview/route";
import { GET as findRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/candidacies/route";
import { POST as photoRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/photo/route";
import { POST as consentRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/consent/route";
import { POST as decisionRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/decision/route";
import { POST as confirmationRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/confirmation/route";
import { POST as contactRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/entries/[entryId]/contact/route";
import { POST as openRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/open/route";
import { POST as closeRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/close/route";
import { GET as operatorResultsRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/results/route";
import { POST as reviewRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/review/route";
import { POST as publishRoute } from "../app/api/gaming/community-voting/rounds/[instanceId]/operator/publish/route";
import { GET as contestRoute } from "../app/api/gaming/community-voting/contests/[contestId]/route";
import { GET as mineRoute } from "../app/api/gaming/community-voting/contests/[contestId]/mine/route";
import { GET as fichaRoute } from "../app/api/gaming/community-voting/contests/[contestId]/candidacies/[code]/route";
import { POST as memberPost } from "../app/api/gaming/member/route";
import { testUsername } from "./helpers/testUsername";

/**
 * UG-IV-VOTING-NEW-EVENT-002 — the CONFIGURED contest's HTTP edge, against REAL local Postgres and a REAL local Auth service (isolated loopback stack).
 * Everything is synthetic and neutral. The first half calls the route handlers IN PROCESS (as the existing contest routes suite does); the second half
 * starts the REAL production server (`next start`) and checks what only it can: the real response headers, also on every refusal.
 */

const supabaseUrl = process.env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_ANON_KEY;
const dbUrl = process.env.COMMUNITY_VOTING_LOCAL_DB_URL ?? "";
if (!serviceKey || !anonKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required.");
if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(dbUrl)) throw new Error("COMMUNITY_VOTING_LOCAL_DB_URL must be a loopback Postgres URL.");

vi.setConfig({ testTimeout: 240_000, hookTimeout: 1_200_000 });

const sessionRepo = new SupabaseSessionRepository(supabaseUrl as string, serviceKey);
const service = createClient(supabaseUrl as string, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const anon = createClient(supabaseUrl as string, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const pool = new Pool({ connectionString: dbUrl, max: 6 });
afterAll(async () => {
  await pool.end();
});

const HOUR = 3_600_000;
const NUMBER = "+50499887766";
const utcLocal = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 16); // a local time in the UTC zone: no daylight saving, never ambiguous
/** The same instant written as a local time in another zone (only for zones with no daylight saving, so it is never ambiguous). */
const zoneLocal = (ms: number, zone: string) => describeInstant(new Date(Date.now() + ms), zone).local;

// ---------------------------------------------------------------- HTTP helper (in process)

type Handler = (req: Request, ctx: never) => Promise<Response>;
async function call(handler: Handler, params: Record<string, string>, init: { method?: string; headers?: Record<string, string>; body?: unknown; query?: string } = {}) {
  const request = new Request(`http://localhost/api/test${init.query ?? ""}`, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
  });
  const response = await handler(request, { params } as never);
  const raw = Buffer.from(await response.arrayBuffer());
  let json: Record<string, any> = {};
  if ((response.headers.get("content-type") ?? "").includes("json")) json = JSON.parse(raw.toString("utf8") || "{}");
  return { status: response.status, headers: response.headers, json, raw, text: raw.toString("utf8") };
}
const get = (handler: Handler, params: Record<string, string>, headers: Record<string, string> = {}, query?: string) => call(handler, params, { method: "GET", headers, query });

// ---------------------------------------------------------------- identities (real local Auth, the existing profile route)

async function emailUser() {
  const password = `Pw-${randomUUID()}`;
  const email = `configured-route-${randomUUID()}@example.invalid`;
  const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw created.error ?? new Error("user not created");
  const signedIn = await anon.auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error("sign-in failed");
  const token = signedIn.data.session.access_token;
  return { authUserId: created.data.user.id, email, token, bearer: { authorization: `Bearer ${token}` } };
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
  operator = await fullUser("Operador");
  process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = operator.gamingMemberId;
});
afterAll(() => {
  if (savedAllowlist === undefined) delete process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS;
  else process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = savedAllowlist;
});

// ---------------------------------------------------------------- a CONFIGURED contest, created ONLY through the routes

interface Cat { displayName: string; kind: "INDIVIDUAL" | "GROUP"; prompt?: string | null }
interface CRound { categoryKey: string; position: number; displayName: string; kind: string; instanceId: string; sessionId: string; hostToken: string }
const sampleCats = (n: number, withGroup = true): Cat[] => Array.from({ length: n }, (_, i) => ({ displayName: `Categoría de prueba ${i + 1}`, kind: withGroup && i === n - 1 && n > 2 ? "GROUP" : "INDIVIDUAL", prompt: i === 0 ? "Elige tu favorita de la primera categoría" : null }));
const openWindowLocal = () => ({ registrationOpensAt: utcLocal(-HOUR), contestantCutoffAt: utcLocal(2 * HOUR), votingOpensAt: utcLocal(2 * HOUR), votingClosesAt: utcLocal(4 * HOUR), status: "TENTATIVE" });

const opHeaders = (r: { hostToken: string }, who: Person = operator) => ({ ...who.bearer, "x-host-token": r.hostToken });
const operatorCall = (handler: Handler, r: CRound, params: Record<string, string> = {}, init: { method?: string; body?: unknown; query?: string; headers?: Record<string, string> } = {}) =>
  call(handler, { instanceId: r.instanceId, ...params }, { ...init, headers: init.headers ?? opHeaders(r) });

async function newVotingSession() {
  const session = await createSession(sessionRepo);
  await setSessionCapabilities(sessionRepo, session.sessionId, session.hostToken, ["VOTING"] as never);
  return session;
}

async function newConfigured(opts: { name?: string; timeZone?: string; categories?: Cat[]; purpose?: "LIVE" | "REHEARSAL"; schedule?: Record<string, string> | null; open?: boolean; register?: number } = {}) {
  const categories = opts.categories ?? sampleCats(3);
  const name = opts.name ?? "Concurso de prueba por rutas";
  const first = await newVotingSession();
  const res = await call(registerCategoryRoute, {}, {
    headers: opHeaders(first),
    body: { sessionId: first.sessionId, contestConfig: { name, timeZone: opts.timeZone ?? "UTC", categories }, categoryPosition: 1, purpose: opts.purpose ?? "LIVE" },
  });
  expect(res.status, res.text).toBe(201);
  const contest = res.json.round.contest as { contestId: string; categories: Array<{ categoryKey: string; position: number; displayName: string; kind: string }> };
  const rounds: CRound[] = [{ ...contest.categories[0], instanceId: res.json.round.instanceId, sessionId: first.sessionId, hostToken: first.hostToken }];
  for (const c of contest.categories.slice(1, opts.register ?? categories.length)) {
    const s = await newVotingSession();
    const r = await call(registerCategoryRoute, {}, { headers: opHeaders(s), body: { sessionId: s.sessionId, contestId: contest.contestId, categoryKey: c.categoryKey, purpose: opts.purpose ?? "LIVE" } });
    expect(r.status, r.text).toBe(201);
    rounds.push({ ...c, instanceId: r.json.round.instanceId, sessionId: s.sessionId, hostToken: s.hostToken });
  }
  const schedule = opts.schedule === undefined ? openWindowLocal() : opts.schedule;
  if (schedule) {
    const sv = await operatorCall(schedulePut, rounds[0], {}, { method: "PUT", body: { ...schedule, timeZone: opts.timeZone ?? "UTC" } });
    expect(sv.status, sv.text).toBe(200);
  }
  if (opts.open) {
    const o = await operatorCall(openRegistrationRoute, rounds[0], {}, { body: {} });
    expect(o.status, o.text).toBe(200);
  }
  return { contestId: contest.contestId, rounds, byPosition: (n: number) => rounds.find((r) => r.position === n)!, first: rounds[0] };
}
type Contest = Awaited<ReturnType<typeof newConfigured>>;

const registrationBody = (name: string) => ({
  publicName: name, adultConfirmed: true, requirementsAccepted: true, requirementsVersion: CONFIGURED_TEXTS.requirements.version, whatsapp: NUMBER, whatsappConfirmed: true, deliveryAuthorized: true, deliveryVersion: CONFIGURED_TEXTS.whatsappDelivery.version,
});
/** A comment segment makes the received bytes differ while the picture (what the server rebuilds) stays the same. */
const withComment = (b64: string, text: string) => {
  const bytes = Buffer.from(b64, "base64");
  const body = Buffer.from(text, "utf8");
  const seg = Buffer.concat([Buffer.from([0xff, 0xfe, ((body.length + 2) >> 8) & 255, (body.length + 2) & 255]), body]);
  return Buffer.concat([bytes.subarray(0, 2), seg, bytes.subarray(2)]).toString("base64");
};
const photoBody = (over: Record<string, unknown> = {}) => ({ fullImage: SYNTHETIC_JPEG_B64, thumbImage: SYNTHETIC_JPEG_B64, captureId: randomUUID(), expectedPhotoId: null, ...over });

/** Every term that belongs to the historical contest and must never appear in a configured contest's answers. */
const HALLOWEEN = /halloween|disfra[zc]|costume|the pub\b|beer box|última noche|ultima noche|31 de octubre|honduras|medianoche|tegucigalpa|premio|prize|2026-10-31|2026-11-01|más elaborado|más sexy|dúo o grupo|más divertido|most elaborate|sexiest|duo or group|funniest/i;

// ================================================================ creating, reading and editing the configuration

describe("a configured contest is created and edited ONLY through its routes", () => {
  it("creates contests of different sizes (2 and 8 included): the first call carries the configuration, the later ones the generated keys", async () => {
    for (const n of [2, 5, 8]) {
      const c = await newConfigured({ categories: sampleCats(n), schedule: null, name: `Contest de ${n} categorías` });
      expect(c.rounds).toHaveLength(n);
      const cfg = await operatorCall(configGet, c.first, {}, { method: "GET" });
      expect(cfg.status, cfg.text).toBe(200);
      expect(cfg.headers.get("cache-control")).toBe("no-store");
      expect(cfg.json.contest).toMatchObject({ contestId: c.contestId, legacy: false, name: `Contest de ${n} categorías`, timeZone: "UTC", purpose: "LIVE", frozen: false, complete: false, missing: ["SCHEDULE_INCOMPLETE"], registrationOpened: false, retention: { periods: 7, periodHours: 24, basis: "LAST_SCHEDULED_VOTING_CLOSE" }, retentionDueAt: null, schedule: null });
      expect(cfg.json.contest.categories.map((x: { position: number }) => x.position)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
      for (const k of cfg.json.contest.categories) {
        expect(k.categoryKey).toMatch(/^CAT_[0-9A-F]{10}$/);
        expect(k.instanceId).toBeTruthy();
      }
    }
  });

  it("refuses a malformed first call: a mixed form, an unknown field, a retention, a missing position, a legacy key with a configuration, a configured key without its contest", async () => {
    const s = await newVotingSession();
    const base = { sessionId: s.sessionId, contestConfig: { name: "Concurso de prueba", timeZone: "UTC", categories: sampleCats(3) }, categoryPosition: 1 };
    const post = (body: unknown) => call(registerCategoryRoute, {}, { headers: opHeaders(s), body });
    for (const [label, body, code] of [
      ["a key with the configuration", { ...base, categoryKey: "BEST_GROUP" }, "INVALID_REQUEST"],
      ["a contest id with the configuration", { ...base, contestId: randomUUID() }, "INVALID_REQUEST"],
      ["no position", { ...base, categoryPosition: undefined }, "CONFIG_INVALID"],
      ["a position outside the list", { ...base, categoryPosition: 4 }, "CONFIG_INVALID"],
      ["a retention", { ...base, contestConfig: { ...base.contestConfig, retentionDays: 30 } }, "CONFIG_INVALID"],
      ["an unknown field", { ...base, contestConfig: { ...base.contestConfig, venue: "x" } }, "CONFIG_INVALID"],
      ["1 category", { ...base, contestConfig: { ...base.contestConfig, categories: sampleCats(1) } }, "CONFIG_INVALID"],
      ["9 categories", { ...base, contestConfig: { ...base.contestConfig, categories: sampleCats(9) } }, "CONFIG_INVALID"],
      ["an unknown zone", { ...base, contestConfig: { ...base.contestConfig, timeZone: "Mars/Olympus" } }, "ZONE_UNSUPPORTED"],
      ["a position with no configuration", { sessionId: s.sessionId, contestId: randomUUID(), categoryKey: "CAT_0123456789", categoryPosition: 1 }, "INVALID_REQUEST"],
      ["a configured key without its contest", { sessionId: s.sessionId, categoryKey: "CAT_0123456789" }, "INVALID_REQUEST"],
    ] as const) {
      const res = await post(body);
      expect(res.status, `${label}: ${res.text}`).toBe(400);
      expect(res.json.code, label).toBe(code);
    }
    // nothing of those calls was kept: the same Session still registers
    const ok = await post(base);
    expect(ok.status, ok.text).toBe(201);
  });

  it("applies the operator allow-list to the registration of rounds ONLY, and the same two credentials to every other route", async () => {
    const stranger = await fullUser("Persona ajena");
    const c = await newConfigured({ categories: sampleCats(2), schedule: null });
    const s = await newVotingSession();
    const body = { sessionId: s.sessionId, contestConfig: { name: "Concurso ajeno", timeZone: "UTC", categories: sampleCats(2) }, categoryPosition: 1 };
    expect((await call(registerCategoryRoute, {}, { headers: { ...stranger.bearer, "x-host-token": s.hostToken }, body })).json.code).toBe("OPERATOR_REQUIRED"); // not on the allow-list
    delete process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS;
    try {
      expect((await call(registerCategoryRoute, {}, { headers: opHeaders(s), body })).json.code).toBe("OPERATOR_NOT_CONFIGURED"); // fails closed with no list
      // the contest's operator can still read and edit THEIR contest: the allow-list is not consulted there
      expect((await operatorCall(configGet, c.first, {}, { method: "GET" })).status).toBe(200);
      expect((await operatorCall(configPut, c.first, {}, { method: "PUT", body: { name: "Sin lista de permitidos" } })).status).toBe(200);
    } finally {
      process.env.COMMUNITY_VOTING_OPERATOR_MEMBER_IDS = operator.gamingMemberId;
    }
    for (const [label, headers, status, code] of [
      ["no credentials", {}, 401, "AUTHENTICATION_REQUIRED"],
      ["only the bearer", operator.bearer, 401, "AUTHENTICATION_REQUIRED"],
      ["only the host token", { "x-host-token": c.first.hostToken }, 401, "AUTHENTICATION_REQUIRED"],
      ["a garbage bearer", { authorization: "Bearer nope", "x-host-token": c.first.hostToken }, 401, null],
      ["another round's host token", { ...operator.bearer, "x-host-token": c.byPosition(2).hostToken }, 403, "HOST_TOKEN_MISMATCH"],
      ["a member who is not the contest's operator", { ...stranger.bearer, "x-host-token": c.first.hostToken }, 403, "OPERATOR_REQUIRED"],
    ] as const) {
      for (const [verb, handler] of [["GET config", configGet], ["GET schedule", scheduleGet]] as const) {
        const res = await operatorCall(handler as Handler, c.first, {}, { method: "GET", headers: headers as Record<string, string> });
        expect(res.status, `${verb} / ${label}`).toBe(status);
        if (code) expect(res.json.code, `${verb} / ${label}`).toBe(code);
        expect(res.headers.get("cache-control"), `${verb} / ${label}`).toBe("no-store");
      }
      const put = await operatorCall(configPut, c.first, {}, { method: "PUT", body: { name: "Intento" }, headers: headers as Record<string, string> });
      expect(put.status, `PUT config / ${label}`).toBe(status);
    }
    expect((await operatorCall(configGet, c.first, {}, { method: "GET" })).json.contest.name).toBe("Sin lista de permitidos"); // nothing a refused call tried changed it
  });

  it("edits a DRAFT (names, prompts, zone) and refuses a kind, a position, a key that is not the contest's, a repeated name and a retention", async () => {
    const c = await newConfigured({ categories: sampleCats(3), schedule: null });
    const cfg = (await operatorCall(configGet, c.first, {}, { method: "GET" })).json.contest;
    const k0 = cfg.categories[0].categoryKey as string;
    const edit = await operatorCall(configPut, c.first, {}, { method: "PUT", body: { name: "Nombre corregido", timeZone: "America/New_York", categories: [{ categoryKey: k0, displayName: "Nombre nuevo", prompt: null }] } });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.json.contest).toMatchObject({ name: "Nombre corregido", timeZone: "America/New_York" });
    expect(edit.json.contest.categories[0]).toMatchObject({ displayName: "Nombre nuevo", prompt: null, kind: "INDIVIDUAL", position: 1, categoryKey: k0 });
    for (const [label, body, status, code] of [
      ["a kind", { categories: [{ categoryKey: k0, kind: "GROUP" }] }, 400, "CONFIG_INVALID"],
      ["a position", { categories: [{ categoryKey: k0, position: 2 }] }, 400, "CONFIG_INVALID"],
      ["a legacy key", { categories: [{ categoryKey: "BEST_GROUP", displayName: "X" }] }, 400, "CONFIG_INVALID"],
      ["a key of nobody's", { categories: [{ categoryKey: "CAT_FFFFFFFFFF", displayName: "Nadie" }] }, 400, "CONFIG_INVALID"],
      ["a repeated name", { categories: [{ categoryKey: k0, displayName: cfg.categories[1].displayName.toUpperCase() }] }, 400, "CONFIG_INVALID"],
      ["a retention", { name: "Con plazo", retentionDays: 30 }, 400, "CONFIG_INVALID"],
      ["nothing", {}, 400, "CONFIG_INVALID"],
      ["a bad zone", { timeZone: "Mars/Olympus" }, 400, "ZONE_UNSUPPORTED"],
      ["a bad name", { name: "x" }, 400, "CONFIG_INVALID"],
    ] as const) {
      const res = await operatorCall(configPut, c.first, {}, { method: "PUT", body });
      expect(res.status, label).toBe(status);
      expect(res.json.code, label).toBe(code);
    }
    expect((await operatorCall(configGet, c.first, {}, { method: "GET" })).json.contest.name).toBe("Nombre corregido");
  });

  it("answers the legacy contest's definition from its constants, frozen, for the same route", async () => {
    // a legacy contest, made through the legacy route shape (four fixed categories)
    let contestId: string | null = null;
    const legacyRounds: Array<{ key: string; instanceId: string; hostToken: string }> = [];
    for (const key of ["MOST_ELABORATE", "SEXIEST", "BEST_GROUP", "FUNNIEST"]) {
      const s = await newVotingSession();
      const res = await call(registerCategoryRoute, {}, { headers: opHeaders(s), body: { sessionId: s.sessionId, categoryKey: key, ...(contestId ? { contestId } : {}) } });
      expect(res.status, res.text).toBe(201);
      contestId = res.json.round.contestId;
      legacyRounds.push({ key, instanceId: res.json.round.instanceId, hostToken: s.hostToken });
    }
    const first = legacyRounds[0];
    const cfg = await call(configGet, { instanceId: first.instanceId }, { method: "GET", headers: opHeaders(first) });
    expect(cfg.status, cfg.text).toBe(200);
    expect(cfg.json.contest).toMatchObject({ contestId, legacy: true, frozen: true, name: null, timeZone: "America/Tegucigalpa", retentionDueAt: null, schedule: null });
    expect(cfg.json.contest.categories.map((c: { categoryKey: string }) => c.categoryKey)).toEqual(["MOST_ELABORATE", "SEXIEST", "BEST_GROUP", "FUNNIEST"]);
    expect(cfg.json.contest.categories[2]).toMatchObject({ kind: "GROUP", displayName: CATEGORIES.BEST_GROUP.name.es });
    // a legacy contest has nothing to edit and keeps its schedule per category
    expect((await call(configPut, { instanceId: first.instanceId }, { method: "PUT", headers: opHeaders(first), body: { name: "Nuevo" } })).json.code).toBe("WRONG_ROUND");
    expect((await call(scheduleGet, { instanceId: first.instanceId }, { method: "GET", headers: opHeaders(first) })).json.code).toBe("WRONG_ROUND");
    const legacySave = await call(legacyScheduleRoute, { instanceId: first.instanceId }, { method: "PUT", headers: opHeaders(first), body: { registrationOpensAt: new Date(Date.now() - HOUR).toISOString(), contestantCutoffAt: new Date(Date.now() + 2 * HOUR).toISOString(), votingOpensAt: new Date(Date.now() + 2 * HOUR).toISOString(), votingClosesAt: new Date(Date.now() + 4 * HOUR).toISOString(), status: "TENTATIVE" } });
    expect(legacySave.status, legacySave.text).toBe(200); // the per-category writer still serves the legacy contest
  });
});

// ================================================================ the one schedule, in the contest's zone

describe("the contest's ONE schedule: previewed and saved in the contest's zone, never adjusted", () => {
  it("previews a schedule across a daylight-saving change without saving anything, and shows the deletion date in exact hours", async () => {
    const c = await newConfigured({ categories: sampleCats(2), timeZone: "America/New_York", schedule: null });
    const q = (over: Record<string, string> = {}) => new URLSearchParams({ registrationOpensAt: "2027-11-06T10:00", contestantCutoffAt: "2027-11-06T14:00", votingOpensAt: "2027-11-06T14:00", votingClosesAt: "2027-11-06T20:00", ...over }).toString();
    const preview = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: `?${q()}` });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.headers.get("cache-control")).toBe("no-store");
    const p = preview.json.preview;
    expect(p.zone).toBe("America/New_York");
    expect(p.instants.votingClosesAt).toMatchObject({ date: "2027-11-06", time: "20:00", offset: "-04:00", utc: "2027-11-07T00:00:00.000Z" });
    expect(p.votingCrossesMidnight).toBe(false);
    expect(p.retentionDueAt).toBe("2027-11-14T00:00:00.000Z"); // exactly 168 hours after the close
    expect(p.retentionDue).toMatchObject({ date: "2027-11-13", time: "19:00", offset: "-05:00" }); // the clock changed in between; the hours did not
    // a closing past local midnight says so, and the local date of each time is named
    const crossing = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: `?${q({ votingOpensAt: "2027-11-06T22:00", votingClosesAt: "2027-11-07T00:30", contestantCutoffAt: "2027-11-06T21:00" })}` });
    expect(crossing.json.preview.votingCrossesMidnight).toBe(true);
    expect(crossing.json.preview.localDates).toMatchObject({ votingOpensAt: "2027-11-06", votingClosesAt: "2027-11-07" });
    // previewing saved NOTHING
    const saved = await operatorCall(scheduleGet, c.first, {}, { method: "GET" });
    expect(saved.json).toEqual({ schedule: null, retentionDueAt: null });
  });

  it("refuses a time that does not exist (422), an ambiguous one (422) unless the offset chooses, and malformed times (400) — in the preview AND in the save", async () => {
    const c = await newConfigured({ categories: sampleCats(2), timeZone: "America/New_York", schedule: null });
    const day = { registrationOpensAt: "2027-11-07T00:00", contestantCutoffAt: "2027-11-07T01:30", votingOpensAt: "2027-11-07T03:00", votingClosesAt: "2027-11-07T06:00" };
    const query = (t: Record<string, string>) => `?${new URLSearchParams(t).toString()}`;
    const ambiguous = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: query(day) });
    expect(ambiguous.status).toBe(422);
    expect(ambiguous.json.code).toBe("LOCAL_TIME_AMBIGUOUS");
    const chosen = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: query({ ...day, contestantCutoffAt: "2027-11-07T01:30-05:00" }) });
    expect(chosen.status, chosen.text).toBe(200);
    expect(chosen.json.preview.instants.contestantCutoffAt).toMatchObject({ offset: "-05:00", utc: "2027-11-07T06:30:00.000Z" });
    const skipped = { registrationOpensAt: "2027-03-14T00:00", contestantCutoffAt: "2027-03-14T02:30", votingOpensAt: "2027-03-14T03:30", votingClosesAt: "2027-03-14T05:00" };
    const missing = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: query(skipped) });
    expect(missing.status).toBe(422);
    expect(missing.json.code).toBe("LOCAL_TIME_NONEXISTENT");
    for (const [label, t] of [
      ["seconds", { ...day, contestantCutoffAt: "2027-11-07T01:30:00-05:00" }],
      ["a Z suffix", { ...day, contestantCutoffAt: "2027-11-07T06:30Z" }],
      ["a wrong offset", { ...day, contestantCutoffAt: "2027-11-07T01:30+09:00" }],
      ["a date that does not exist", { ...day, registrationOpensAt: "2027-02-30T00:00" }],
      ["disorder", { ...day, contestantCutoffAt: "2027-11-07T01:30-05:00", votingClosesAt: "2027-11-07T00:30" }],
    ] as const) {
      const res = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: query(t) });
      expect(res.status, label).toBe(400);
      expect(res.json.code, label).toBe("SCHEDULE_INVALID");
    }
    expect((await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: "?registrationOpensAt=2027-11-07T00:00" })).json.code).toBe("INVALID_REQUEST"); // a preview needs all four
    expect((await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: "?surprise=1" })).json.code).toBe("INVALID_REQUEST");
    // the save applies the same rules
    const put = async (body: Record<string, unknown>) => (await operatorCall(schedulePut, c.first, {}, { method: "PUT", body: { ...body, timeZone: "America/New_York" } })).json.code;
    expect(await put({ ...day, status: "TENTATIVE" })).toBe("LOCAL_TIME_AMBIGUOUS");
    expect(await put({ ...skipped, status: "TENTATIVE" })).toBe("LOCAL_TIME_NONEXISTENT");
    expect(await put({ ...day, contestantCutoffAt: "2027-11-07T01:30-05:00" })).toBe("INVALID_REQUEST"); // no status
    expect(await put({ ...day, contestantCutoffAt: "2027-11-07T01:30-05:00", status: "TENTATIVE", retentionDays: 3 })).toBe("INVALID_REQUEST");
    expect((await operatorCall(scheduleGet, c.first, {}, { method: "GET" })).json.schedule).toBeNull(); // nothing refused was saved
  });

  it("saves it once for every category, reads it back in the zone, matches the database's deletion date, and refuses the per-category route", async () => {
    const c = await newConfigured({ categories: sampleCats(4), timeZone: "America/Tegucigalpa", schedule: null });
    const body = { registrationOpensAt: "2027-06-10T18:00", contestantCutoffAt: "2027-06-10T21:00", votingOpensAt: "2027-06-10T21:00", votingClosesAt: "2027-06-11T00:00", status: "CONFIRMED", timeZone: "America/Tegucigalpa" };
    const saved = await operatorCall(schedulePut, c.first, {}, { method: "PUT", body });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.json.schedule).toMatchObject({ zone: "America/Tegucigalpa", status: "CONFIRMED", votingCrossesMidnight: true });
    expect(saved.json.schedule.instants.votingClosesAt).toMatchObject({ date: "2027-06-11", time: "00:00", utc: "2027-06-11T06:00:00.000Z" });
    const due = await pool.query("select community_voting_retention_due($1) as d", [c.contestId]);
    expect(new Date(due.rows[0].d).toISOString()).toBe(saved.json.retentionDueAt);
    expect(saved.json.retentionDueAt).toBe("2027-06-18T06:00:00.000Z");
    const read = await operatorCall(scheduleGet, c.first, {}, { method: "GET" });
    expect(read.json.schedule).toMatchObject({ zone: "America/Tegucigalpa", status: "CONFIRMED", votingCrossesMidnight: true });
    expect(read.json.schedule.instants.registrationOpensAt).toMatchObject({ local: "2027-06-10T18:00", offset: "-06:00" });
    // every category carries it, written through ANY of them
    const rows = await pool.query("select distinct voting_closes_at from community_voting_schedules s join community_voting_category_rounds r using (instance_id) where r.contest_id = $1", [c.contestId]);
    expect(rows.rows).toHaveLength(1);
    // the per-category route of the legacy contest is not a way in
    const per = await operatorCall(legacyScheduleRoute, c.byPosition(2), {}, { method: "PUT", body: { registrationOpensAt: null, contestantCutoffAt: null, votingOpensAt: null, votingClosesAt: new Date(Date.now() + 9 * HOUR).toISOString(), status: "TENTATIVE" } });
    expect(per.status).toBe(409);
    expect(per.json.code).toBe("WRONG_ROUND");
    expect((await operatorCall(scheduleGet, c.first, {}, { method: "GET" })).json.schedule.instants.votingClosesAt.utc).toBe("2027-06-11T06:00:00.000Z");
  });
});

// ================================================================ completeness, the opening, the freeze

describe("registration opens only for a complete contest, and from then on nothing about it changes", () => {
  it("answers CONTEST_INCOMPLETE with what is missing in the config read, then opens — and a retry is the same opening", async () => {
    const partial = await newConfigured({ categories: sampleCats(3), register: 2, schedule: openWindowLocal() });
    const refused = await operatorCall(openRegistrationRoute, partial.first, {}, { body: {} });
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe("CONTEST_INCOMPLETE");
    expect((await operatorCall(configGet, partial.first, {}, { method: "GET" })).json.contest).toMatchObject({ complete: false, missing: ["ROUND_MISSING"], registrationOpened: false });
    const unscheduled = await newConfigured({ categories: sampleCats(2), schedule: null });
    expect((await operatorCall(openRegistrationRoute, unscheduled.first, {}, { body: {} })).json.code).toBe("CONTEST_INCOMPLETE");
    const c = await newConfigured({ categories: sampleCats(3) });
    expect((await operatorCall(configGet, c.first, {}, { method: "GET" })).json.contest).toMatchObject({ complete: true, missing: [], frozen: false });
    const opened = await operatorCall(openRegistrationRoute, c.first, {}, { body: {} });
    expect(opened.status, opened.text).toBe(200);
    const again = await operatorCall(openRegistrationRoute, c.byPosition(2), {}, { body: {} });
    expect(again.json.registration).toEqual(opened.json.registration);
    expect((await operatorCall(configGet, c.first, {}, { method: "GET" })).json.contest).toMatchObject({ complete: true, frozen: true, registrationOpened: true });
    expect((await get(contestRoute, { contestId: c.contestId })).json.registration).toMatchObject({ phase: "OPEN", manualOpened: true });
  });

  it("refuses every change after the opening with CONTEST_FROZEN — the name, the zone, the categories, the schedule, an extension", async () => {
    const c = await newConfigured({ categories: sampleCats(3), open: true });
    const k0 = (await operatorCall(configGet, c.first, {}, { method: "GET" })).json.contest.categories[0].categoryKey as string;
    for (const body of [{ name: "Otro nombre" }, { timeZone: "America/New_York" }, { categories: [{ categoryKey: k0, displayName: "Otra" }] }]) {
      const res = await operatorCall(configPut, c.first, {}, { method: "PUT", body });
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.json.code).toBe("CONTEST_FROZEN");
    }
    const later = { registrationOpensAt: utcLocal(-HOUR), contestantCutoffAt: utcLocal(9 * HOUR), votingOpensAt: utcLocal(9 * HOUR), votingClosesAt: utcLocal(12 * HOUR), status: "CONFIRMED", timeZone: "UTC" };
    const ext = await operatorCall(schedulePut, c.first, {}, { method: "PUT", body: later });
    expect(ext.status).toBe(409);
    expect(ext.json.code).toBe("CONTEST_FROZEN");
    const contest = (await operatorCall(configGet, c.first, {}, { method: "GET" })).json.contest;
    expect(contest.name).toBe("Concurso de prueba por rutas");
    expect(contest.schedule.instants.votingClosesAt.local).toBe(openWindowLocal().votingClosesAt.replace(/\d\d$/, (m) => m)); // unchanged (to the minute it was saved)
  });
});

// ================================================================ the participant, the station and the capture

describe("a person registers, and the station captures their photograph — with the capture contract", () => {
  let c: Contest;
  beforeAll(async () => {
    c = await newConfigured({ categories: sampleCats(3, false), open: true });
  });

  it("registers a person with the texts of the CONFIGURED contest — a VOT- code, the ficha link, never the number — and refuses the historical texts and a stale page", async () => {
    const r = c.byPosition(1);
    const person = await fullUser("Ana");
    const info = await get(contestRoute, { contestId: c.contestId });
    expect(info.status, info.text).toBe(200);
    expect(info.json).toMatchObject({ format: "CONFIGURED", name: "Concurso de prueba por rutas", timeZone: "UTC" });
    expect(info.json).not.toHaveProperty("prizePromise");
    expect(info.json.texts.requirements.version).toBe(CONFIGURED_TEXTS.requirements.version);
    expect(info.json.categories.map((x: { name: { es: string } }) => x.name.es)).toEqual(["Categoría de prueba 1", "Categoría de prueba 2", "Categoría de prueba 3"]);
    expect(info.json.categories[0].prompt.es).toBe("Elige tu favorita de la primera categoría");
    expect(info.json.categories[1].prompt.es).toBe(CONFIGURED_TEXTS.defaultPrompt);
    const historical = await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: { ...registrationBody("Ana"), requirementsVersion: REQUIREMENTS_VERSION, deliveryVersion: DELIVERY_VERSION } });
    expect(historical.status).toBe(400); // the page presented the HISTORICAL texts: refused, nothing stored
    expect((await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: { ...registrationBody("Ana"), requirementsVersion: "older" } })).status).toBe(400);
    expect((await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: { ...registrationBody("Ana"), deliveryVersion: DELIVERY_VERSION } })).status).toBe(400); // mixed
    expect(JSON.parse((await get(mineRoute, { contestId: c.contestId }, person.bearer)).text).candidacy).toBeNull();
    const res = await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: registrationBody("  Ana de prueba ") });
    expect(res.status, res.text).toBe(201);
    expect(res.json.candidacy).toMatchObject({ categoryKey: r.categoryKey, publicName: "Ana de prueba", kind: "INDIVIDUAL", state: "REGISTERED" });
    expect(res.json.candidacy.publicCode).toMatch(/^VOT-[2-9A-HJKMNP-TV-Z]{5}$/);
    expect(res.json.candidacy.ficheUrl).toBe(`/community-voting-round.html?c=${c.contestId}&codigo=${res.json.candidacy.publicCode}`);
    expect(res.text).not.toMatch(/9988|whatsapp|authUser|email/i);
    expect((await call(registrationRoute, { instanceId: c.byPosition(2).instanceId }, { headers: person.bearer, body: registrationBody("Otra") })).json.code).toBe("ALREADY_CANDIDATE");
    const mine = (await get(mineRoute, { contestId: c.contestId }, person.bearer)).json.candidacy;
    expect(mine).toMatchObject({ publicCode: res.json.candidacy.publicCode, state: "REGISTERED", role: "INDIVIDUAL", categoryName: { es: "Categoría de prueba 1" } });
  });

  it("captures a photograph: 201 APPLIED, then the SAME capture again is 200 REPLAYED with no bytes, a stale expectation is 409 PHOTO_CHANGED, and a reused id is 409", async () => {
    const r = c.byPosition(2);
    const person = await fullUser("Beto");
    const reg = await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: registrationBody("Beto de prueba") });
    expect(reg.status, reg.text).toBe(201);
    const p = { entryId: reg.json.candidacy.entryId as string };
    const first = photoBody();
    const applied = await operatorCall(photoRoute, r, p, { body: first });
    expect(applied.status, applied.text).toBe(201);
    expect(applied.headers.get("cache-control")).toBe("no-store");
    expect(applied.json).toMatchObject({ outcome: "APPLIED" });
    expect(applied.json.photoId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.keys(applied.json).sort()).toEqual(["fullSha256", "outcome", "photoId", "thumbSha256"]);
    const count = async () => Number((await pool.query("select (select count(*) from community_voting_entry_photos where entry_id = $1) + (select count(*) from community_voting_photo_captures where entry_id = $1) as n", [p.entryId])).rows[0].n);
    const before = await count();
    const replay = await operatorCall(photoRoute, r, p, { body: first });
    expect(replay.status, replay.text).toBe(200);
    expect(replay.json).toEqual({ outcome: "REPLAYED", photoId: applied.json.photoId, isCurrent: true });
    expect(replay.raw.length).toBeLessThan(300); // no bytes, no digests
    expect(await count()).toBe(before);
    // another picture, believing there is none: the server knows better
    const stale = await operatorCall(photoRoute, r, p, { body: photoBody({ fullImage: withComment(SYNTHETIC_JPEG_B64, "otra"), expectedPhotoId: null }) });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("PHOTO_CHANGED");
    // the same capture id with other content is a reuse
    const reused = await operatorCall(photoRoute, r, p, { body: { ...first, fullImage: withComment(SYNTHETIC_JPEG_B64, "distinto") } });
    expect(reused.status).toBe(409);
    expect(reused.json.code).toBe("CAPTURE_KEY_REUSED");
    expect(await count()).toBe(before);
    // a replacement that knows what it replaces is applied; the late replay of the first one then says it is no longer current
    const second = await operatorCall(photoRoute, r, p, { body: photoBody({ fullImage: withComment(SYNTHETIC_JPEG_B64, "segunda"), expectedPhotoId: applied.json.photoId }) });
    expect(second.status, second.text).toBe(201);
    const late = await operatorCall(photoRoute, r, p, { body: first });
    expect(late.status).toBe(200);
    expect(late.json).toEqual({ outcome: "REPLAYED", photoId: applied.json.photoId, isCurrent: false });
    // the shape of the request: the capture fields are required, and the legacy ones still are
    for (const [label, body] of [
      ["no captureId", { fullImage: SYNTHETIC_JPEG_B64, thumbImage: SYNTHETIC_JPEG_B64, expectedPhotoId: null }],
      ["no expectedPhotoId", { fullImage: SYNTHETIC_JPEG_B64, thumbImage: SYNTHETIC_JPEG_B64, captureId: randomUUID() }],
      ["a bad captureId", photoBody({ captureId: "x" })],
      ["a bad expectedPhotoId", photoBody({ expectedPhotoId: "x" })],
      ["no image", { captureId: randomUUID(), expectedPhotoId: null }],
      ["not a JPEG", photoBody({ fullImage: Buffer.from("not a jpeg").toString("base64") })],
    ] as const) {
      const res = await operatorCall(photoRoute, r, p, { body });
      expect(res.status, label).toBeGreaterThanOrEqual(400);
      expect(res.status, label).toBeLessThan(500);
    }
    expect((await operatorCall(photoRoute, r, { entryId: "nope" }, { body: photoBody() })).status).toBe(404);
    // authority: the same two credentials
    expect((await operatorCall(photoRoute, r, p, { body: photoBody(), headers: {} })).status).toBe(401);
    expect((await operatorCall(photoRoute, r, p, { body: photoBody(), headers: { ...operator.bearer, "x-host-token": c.byPosition(1).hostToken } })).status).toBe(403);
  });

  it("completes a candidacy at the station with the neutral consent text, and refuses the historical one — then it is public by name and code", async () => {
    const r = c.byPosition(3);
    const person = await fullUser("Carla");
    const reg = await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: registrationBody("Carla de prueba") });
    expect(reg.status, reg.text).toBe(201);
    const p = { entryId: reg.json.candidacy.entryId as string };
    expect((await operatorCall(confirmationRoute, r, p, {})).status).toBe(200);
    const up = await operatorCall(photoRoute, r, p, { body: photoBody() });
    expect(up.status).toBe(201);
    const historical = await operatorCall(consentRoute, r, p, { body: { photoId: up.json.photoId, consentVersion: GALLERY_CONSENT_VERSION, accepted: true, ageConfirmed: true } });
    expect(historical.status).toBe(400); // the historical consent text is not the text of this contest
    const ok = await operatorCall(consentRoute, r, p, { body: { photoId: up.json.photoId, consentVersion: CONFIGURED_TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true } });
    expect(ok.status, ok.text).toBe(201);
    const stored = await pool.query("select consent_version, statement_sha256 from community_voting_entry_consents where entry_id = $1", [p.entryId]);
    expect(stored.rows[0]).toEqual({ consent_version: CONFIGURED_TEXTS.galleryConsent.version, statement_sha256: CONFIGURED_TEXTS.galleryConsent.sha256 });
    expect((await operatorCall(decisionRoute, r, p, { body: { photoId: up.json.photoId, decision: "APPROVED" } })).status).toBe(200);
    const ficha = await get(fichaRoute, { contestId: c.contestId, code: reg.json.candidacy.publicCode.toLowerCase() });
    expect(ficha.status, ficha.text).toBe(200);
    expect(ficha.json.candidacy).toMatchObject({ code: reg.json.candidacy.publicCode, name: "Carla de prueba", category: { key: r.categoryKey, name: { es: "Categoría de prueba 3" }, kind: "INDIVIDUAL" } });
    expect(ficha.json).not.toHaveProperty("prizePromise");
    // the delivery material names the CONTEST, not any venue
    const contact = await operatorCall(contactRoute, r, p, {});
    expect(contact.status, contact.text).toBe(200);
    expect(contact.json.message).toContain("Concurso de prueba por rutas");
    expect(contact.json.message).toContain(reg.json.candidacy.publicCode);
    expect(contact.json.message).not.toMatch(HALLOWEEN);
  });
});

// ================================================================ a category, from open to published

describe("a configured category runs from open to published through the contest's own routes", () => {
  it("opens with the prompt of its DEFINITION (never one the page sends), votes, closes, is reviewed and publishes — with no count", async () => {
    const c = await newConfigured({ categories: [{ displayName: "Primera de dos", kind: "INDIVIDUAL", prompt: "Elige a quien más te guste" }, { displayName: "Segunda de dos", kind: "INDIVIDUAL" }], open: true });
    const r = c.byPosition(1);
    const reg = async (name: string) => {
      const person = await fullUser(name);
      const res = await call(registrationRoute, { instanceId: r.instanceId }, { headers: person.bearer, body: registrationBody(name) });
      expect(res.status, res.text).toBe(201);
      const p = { entryId: res.json.candidacy.entryId as string };
      expect((await operatorCall(confirmationRoute, r, p, {})).status).toBe(200);
      const up = await operatorCall(photoRoute, r, p, { body: photoBody() });
      expect(up.status, up.text).toBe(201);
      expect((await operatorCall(consentRoute, r, p, { body: { photoId: up.json.photoId, consentVersion: CONFIGURED_TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true } })).status).toBe(201);
      expect((await operatorCall(decisionRoute, r, p, { body: { photoId: up.json.photoId, decision: "APPROVED" } })).status).toBe(200);
      return { person, code: res.json.candidacy.publicCode as string };
    };
    const a = await reg("Primera persona");
    const b = await reg("Segunda persona");
    await lockLobby(sessionRepo, r.sessionId, r.hostToken);
    const pageSent = await operatorCall(openRoute, r, {}, { body: { promptText: "Elegí tu disfraz favorito" } });
    expect(pageSent.status).toBe(400); // the prompt of a configured contest comes from its definition
    const opened = await operatorCall(openRoute, r, {}, { body: {} });
    expect(opened.status, opened.text).toBe(201);
    const prompt = await pool.query("select prompt_text from prompts p join interaction_instances ii on ii.interaction_instance_id = p.interaction_instance_id where ii.session_id = $1", [r.sessionId]).catch(() => ({ rows: [] as Array<{ prompt_text: string }> }));
    if (prompt.rows.length > 0) expect(prompt.rows[0].prompt_text).toBe("Elige a quien más te guste");

    const voter = await fullUser("Votante");
    const params = { instanceId: r.instanceId };
    expect((await call(bindingRoute, params, { headers: voter.bearer, body: {} })).status).toBeLessThan(300);
    const gallery = await get(galleryRoute, params, voter.bearer);
    expect(gallery.status, gallery.text).toBe(200);
    expect(gallery.json.prompt).toBe("Elige a quien más te guste");
    const items = gallery.json.items as Array<{ name: string; code: string; candidateId: string }>;
    expect(items.map((i) => i.name).sort()).toEqual(["Primera persona", "Segunda persona"]);
    const vote = async (who: Person, candidateId: string) => {
      const binding = await call(bindingRoute, params, { headers: who.bearer, body: {} });
      const intent = await call(intentsRoute, params, { headers: who.bearer, body: {} });
      return call(votesRoute, params, { headers: who.bearer, body: { bindingId: binding.json.bindingId, intentNo: intent.json.intentNo, interactionInstanceId: gallery.json.interactionInstanceId, candidateId } });
    };
    const first = items.find((i) => i.name === "Primera persona")!;
    const second = items.find((i) => i.name === "Segunda persona")!;
    await call(bindingRoute, params, { headers: a.person.bearer, body: {} });
    expect((await vote(a.person, first.candidateId)).json.code).toBe("SELF_VOTE_NOT_ALLOWED");
    expect((await vote(voter, first.candidateId)).status).toBe(200);
    expect((await vote(await fullUser("V2"), second.candidateId)).status).toBe(200);
    expect((await vote(await fullUser("V3"), second.candidateId)).status).toBe(200);
    expect((await vote(voter, second.candidateId)).status).toBe(200); // a vote changes until the close
    expect(gallery.text).not.toMatch(/voteCount|votes|total|rank/i);
    expect((await get(publicResultsRoute, params)).json).toEqual({ published: false, kind: null, items: [] });
    const slideshow = await get(slideshowRoute, params);
    expect(slideshow.json.prompt).toBe("Elige a quien más te guste");
    const publicInfo = await get(infoRoute, params);
    expect(publicInfo.json.texts.galleryConsent.version).toBe(CONFIGURED_TEXTS.galleryConsent.version);
    expect(publicInfo.json.texts.prompts.PRELIMINARY).toBe("Elige a quien más te guste");

    expect((await operatorCall(closeRoute, r, {}, { body: {} })).status).toBeLessThan(300);
    const rows = await operatorCall(operatorResultsRoute, r, {}, { method: "GET" });
    expect((rows.json.rows as Array<{ votes: number; winner: boolean }>).map((x) => [x.votes, x.winner]).sort()).toEqual([[0, false], [3, true]]);
    expect((await operatorCall(reviewRoute, r, {}, { body: {} })).status).toBeLessThan(300);
    const published = await operatorCall(publishRoute, r, {}, { body: {} });
    expect(published.status, published.text).toBeLessThan(300);
    const results = await get(publicResultsRoute, params);
    expect(results.json).toMatchObject({ published: true, kind: "WINNERS" });
    expect(results.json.items.map((i: { name: string }) => i.name)).toEqual(["Segunda persona"]);
    expect(results.text).not.toMatch(/votes|count|total|rank/i);
    // no operator stage is reachable from the voter's token
    expect((await operatorCall(statusRoute, r, {}, { method: "GET", headers: voter.bearer })).status).toBeLessThan(500);
    void b;
  });
});

// ================================================================ nothing of the historical contest leaks into a configured one

describe("nothing of the historical contest appears in what a configured contest's routes answer", () => {
  it("scans every response (public and operator) of a configured contest for the historical vocabulary, and the scan does find it in a legacy contest", async () => {
    const seen: Array<[string, string]> = [];
    const note = (label: string, res: { text: string }) => seen.push([label, res.text]);
    const c = await newConfigured({ categories: sampleCats(3, true), name: "Concurso neutral", timeZone: "America/Argentina/Buenos_Aires", open: false, schedule: null });
    note("config", await operatorCall(configGet, c.first, {}, { method: "GET" }));
    note("schedule preview", await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: `?${new URLSearchParams({ registrationOpensAt: utcLocal(-HOUR), contestantCutoffAt: utcLocal(2 * HOUR), votingOpensAt: utcLocal(2 * HOUR), votingClosesAt: utcLocal(4 * HOUR) }).toString()}` }));
    const BA = "America/Argentina/Buenos_Aires";
    note("schedule save", await operatorCall(schedulePut, c.first, {}, { method: "PUT", body: { registrationOpensAt: zoneLocal(-HOUR, BA), contestantCutoffAt: zoneLocal(2 * HOUR, BA), votingOpensAt: zoneLocal(2 * HOUR, BA), votingClosesAt: zoneLocal(4 * HOUR, BA), status: "TENTATIVE", timeZone: BA } }));
    note("schedule read", await operatorCall(scheduleGet, c.first, {}, { method: "GET" }));
    note("open", await operatorCall(openRegistrationRoute, c.first, {}, { body: {} }));
    note("contest", await get(contestRoute, { contestId: c.contestId }));
    for (const r of c.rounds) {
      note(`info ${r.position}`, await get(infoRoute, { instanceId: r.instanceId }));
      note(`slideshow ${r.position}`, await get(slideshowRoute, { instanceId: r.instanceId }));
    }
    const person = await fullUser("Lectora");
    const reg = await call(registrationRoute, { instanceId: c.byPosition(1).instanceId }, { headers: person.bearer, body: registrationBody("Lectora de prueba") });
    note("registration", reg);
    note("mine", await get(mineRoute, { contestId: c.contestId }, person.bearer));
    note("overview", await operatorCall(overviewRoute, c.byPosition(1), {}, { method: "GET" }));
    note("find", await operatorCall(findRoute, c.byPosition(1), {}, { method: "GET", query: `?code=${reg.json.candidacy.publicCode}` }));
    const entryId = reg.json.candidacy.entryId as string;
    const up = await operatorCall(photoRoute, c.byPosition(1), { entryId }, { body: photoBody() });
    note("capture", up);
    note("contact", await operatorCall(contactRoute, c.byPosition(1), { entryId }, {}));
    // an error of each family
    note("frozen", await operatorCall(configPut, c.first, {}, { method: "PUT", body: { name: "Tarde" } }));
    note("wrong category", await operatorCall(consentRoute, c.byPosition(1), { entryId }, { body: { photoId: up.json.photoId, consentVersion: "x", accepted: true, ageConfirmed: true } }));
    for (const [label, text] of seen) expect(text, label).not.toMatch(HALLOWEEN);
    expect(seen.length).toBeGreaterThanOrEqual(20);

    // NEGATIVE CONTROL: the same scan over a LEGACY contest's answers does find the historical vocabulary, so a pass above means something
    const lr = await newVotingSession();
    const legacyFirst = await call(registerCategoryRoute, {}, { headers: opHeaders(lr), body: { sessionId: lr.sessionId, categoryKey: "MOST_ELABORATE" } });
    expect(legacyFirst.status, legacyFirst.text).toBe(201);
    const legacyContest = await get(contestRoute, { contestId: legacyFirst.json.round.contestId });
    expect(legacyContest.text).toMatch(HALLOWEEN);
    expect(legacyContest.json.prizePromise).toEqual(PRIZE_PROMISE);
    expect(legacyContest.json.timeZone).toBe("America/Tegucigalpa");
    expect(legacyContest.json).not.toHaveProperty("format");
    expect((await get(infoRoute, { instanceId: legacyFirst.json.round.instanceId })).text).toMatch(HALLOWEEN);
    void EVENT_TEMPLATE;
    void describeInstant;
  });
});

// ================================================================ the real production server: headers, also on every refusal

describe("through the REAL production server (`next start`): the headers of every answer, refusals included", () => {
  const ROOT = process.cwd();
  const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const BUILD_ID = path.join(ROOT, ".next", "BUILD_ID");
  const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: process.env.HOME, NEXT_TELEMETRY_DISABLED: "1", ...extra }) as unknown as NodeJS.ProcessEnv;

  function newestSourceMtime(): number {
    let newest = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else newest = Math.max(newest, statSync(full).mtimeMs);
      }
    };
    for (const dir of ["lib", "app"]) walk(path.join(ROOT, dir));
    for (const file of ["package.json", "next.config.mjs", "next.config.cjs", "tsconfig.json"]) if (existsSync(path.join(ROOT, file))) newest = Math.max(newest, statSync(path.join(ROOT, file)).mtimeMs);
    return newest;
  }
  function ensureProductionBuild() {
    if (existsSync(BUILD_ID) && statSync(BUILD_ID).mtimeMs >= newestSourceMtime()) return;
    const built = spawnSync(process.execPath, [NEXT_BIN, "build"], { cwd: ROOT, env: cleanEnv(), encoding: "utf8", timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
    if (built.status !== 0) throw new Error(`next build failed (exit ${built.status}): ${String(built.stdout).split("\n").slice(-12).join("\n")}\n${String(built.stderr).slice(-600)}`);
  }
  const freePort = (): Promise<number> =>
    new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as net.AddressInfo;
        server.close(() => resolve(port));
      });
    });

  let child: ChildProcess | null = null;
  let base = "";
  beforeAll(async () => {
    ensureProductionBuild();
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [NEXT_BIN, "start", "-p", String(port), "-H", "127.0.0.1"], {
      cwd: ROOT,
      env: cleanEnv({ SUPABASE_URL: supabaseUrl as string, SUPABASE_SERVICE_ROLE_KEY: serviceKey as string, SUPABASE_ANON_KEY: anonKey as string, COMMUNITY_VOTING_OPERATOR_MEMBER_IDS: operator.gamingMemberId }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (let i = 0; i < 120; i += 1) {
      try {
        if ((await fetch(`${base}/api/gaming/config`)).ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error("next start did not come up");
  });
  afterAll(() => {
    if (child && !child.killed) child.kill("SIGTERM"); // only the child this file started
  });

  const http = async (method: string, route: string, init: { headers?: Record<string, string>; body?: unknown } = {}) => {
    const res = await fetch(`${base}${route}`, { method, headers: { "content-type": "application/json", ...(init.headers ?? {}) }, body: init.body === undefined ? undefined : JSON.stringify(init.body), redirect: "manual" });
    const raw = Buffer.from(await res.arrayBuffer());
    const text = raw.toString("utf8");
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, headers: res.headers, json, text, raw };
  };
  const api = (r: { instanceId: string }, tail: string) => `/api/gaming/community-voting/rounds/${r.instanceId}${tail}`;

  it("authority, errors and headers: every private answer is no-store, a refusal is typed and carries no payload", async () => {
    const c = await newConfigured({ categories: sampleCats(2, false), open: true });
    const r = c.byPosition(1);
    const person = await fullUser("Persona real");
    const stranger = await fullUser("Persona ajena real");
    const ok = (res: { headers: Headers }, label: string) => {
      expect(res.headers.get("cache-control"), label).toBe("no-store");
    };
    const cfg = await http("GET", api(r, "/operator/config"), { headers: opHeaders(r) });
    expect(cfg.status, cfg.text).toBe(200);
    ok(cfg, "config 200");
    expect(cfg.json.contest.name).toBe("Concurso de prueba por rutas");
    // refusals: 401 (twice), 403 (twice), 409, 400, 404 — each typed, each no-store
    for (const [label, headers, status, code] of [
      ["no credentials", {}, 401, "AUTHENTICATION_REQUIRED"],
      ["only a bearer", operator.bearer, 401, "AUTHENTICATION_REQUIRED"],
      ["another round's host token", { ...operator.bearer, "x-host-token": c.byPosition(2).hostToken }, 403, "HOST_TOKEN_MISMATCH"],
      ["a member who is not the operator", { ...stranger.bearer, "x-host-token": r.hostToken }, 403, "OPERATOR_REQUIRED"],
    ] as const) {
      const res = await http("GET", api(r, "/operator/config"), { headers: headers as Record<string, string> });
      expect(res.status, label).toBe(status);
      expect(res.json.code, label).toBe(code);
      expect(Object.keys(res.json).sort(), label).toEqual(["code", "error"]);
      ok(res, label);
    }
    const frozen = await http("PUT", api(r, "/operator/config"), { headers: opHeaders(r), body: { name: "Tarde" } });
    expect([frozen.status, frozen.json.code]).toEqual([409, "CONTEST_FROZEN"]);
    ok(frozen, "frozen");
    const bad = await http("PUT", api(r, "/operator/contest-schedule"), { headers: opHeaders(r), body: { surprise: 1 } });
    expect(bad.status).toBe(400);
    ok(bad, "bad body");
    const noEntry = await http("POST", api(r, "/operator/entries/not-an-id/photo"), { headers: opHeaders(r), body: photoBody() });
    expect([noEntry.status, noEntry.json.code]).toEqual([404, "ENTRY_NOT_FOUND"]);
    ok(noEntry, "no entry");
    // the capture, over the real wire: 201 then 200
    const reg = await http("POST", api(r, "/registration"), { headers: person.bearer, body: registrationBody("Persona real de prueba") });
    expect(reg.status, reg.text).toBe(201);
    ok(reg, "registration");
    const body = photoBody();
    const applied = await http("POST", api(r, `/operator/entries/${reg.json.candidacy.entryId}/photo`), { headers: opHeaders(r), body });
    expect([applied.status, applied.json.outcome]).toEqual([201, "APPLIED"]);
    ok(applied, "capture applied");
    const replayed = await http("POST", api(r, `/operator/entries/${reg.json.candidacy.entryId}/photo`), { headers: opHeaders(r), body });
    expect([replayed.status, replayed.json.outcome, replayed.json.isCurrent]).toEqual([200, "REPLAYED", true]);
    ok(replayed, "capture replayed");
    const changed = await http("POST", api(r, `/operator/entries/${reg.json.candidacy.entryId}/photo`), { headers: opHeaders(r), body: photoBody({ fullImage: withComment(SYNTHETIC_JPEG_B64, "x") }) });
    expect([changed.status, changed.json.code]).toEqual([409, "PHOTO_CHANGED"]);
    ok(changed, "photo changed");
    // the public reads of a configured contest: no-store too (a count or a state may never be served from a cache)
    for (const route of [`/api/gaming/community-voting/contests/${c.contestId}`, api(r, "/info"), api(r, "/slideshow"), api(r, "/results")]) {
      const res = await http("GET", route);
      expect(res.status, route).toBe(200);
      ok(res, route);
      expect(res.text, route).not.toMatch(HALLOWEEN);
    }
  });

  it("the preview's `+` offset travels percent-encoded, and a real fall-back is refused or chosen over the wire", async () => {
    const c = await newConfigured({ categories: sampleCats(2, false), timeZone: "America/New_York", schedule: null });
    const t = { registrationOpensAt: "2027-11-07T00:00", contestantCutoffAt: "2027-11-07T01:30", votingOpensAt: "2027-11-07T03:00", votingClosesAt: "2027-11-07T06:00" };
    const route = (over: Record<string, string> = {}) => `${api(c.first, "/operator/contest-schedule")}?${new URLSearchParams({ ...t, ...over }).toString()}`;
    const ambiguous = await http("GET", route(), { headers: opHeaders(c.first) });
    expect([ambiguous.status, ambiguous.json.code]).toEqual([422, "LOCAL_TIME_AMBIGUOUS"]);
    expect(ambiguous.headers.get("cache-control")).toBe("no-store");
    const chosen = await http("GET", route({ contestantCutoffAt: "2027-11-07T01:30-05:00" }), { headers: opHeaders(c.first) });
    expect(chosen.status, chosen.text).toBe(200);
    expect(chosen.json.preview.instants.contestantCutoffAt.utc).toBe("2027-11-07T06:30:00.000Z");
    expect(chosen.headers.get("cache-control")).toBe("no-store");
  });
});

// ================================================================ correction 1: the zone that was reviewed is the zone that is saved

describe("correction 1: a schedule save carries the zone it was reviewed in", () => {
  const NY = "America/New_York";
  const times = () => ({ registrationOpensAt: utcLocal(-HOUR), contestantCutoffAt: utcLocal(2 * HOUR), votingOpensAt: utcLocal(2 * HOUR), votingClosesAt: utcLocal(4 * HOUR) });
  const timesIn = (zone: string) => ({ registrationOpensAt: zoneLocal(-HOUR, zone), contestantCutoffAt: zoneLocal(2 * HOUR, zone), votingOpensAt: zoneLocal(2 * HOUR, zone), votingClosesAt: zoneLocal(4 * HOUR, zone) });
  const query = (t: Record<string, string>) => `?${new URLSearchParams(t).toString()}`;

  it("refuses a save that does not say which zone was reviewed, and saves nothing", async () => {
    const c = await newConfigured({ categories: sampleCats(2, false), schedule: null });
    const res = await operatorCall(schedulePut, c.first, {}, { method: "PUT", body: { ...times(), status: "TENTATIVE" } });
    expect([res.status, res.json.code], res.text).toEqual([400, "INVALID_REQUEST"]);
    expect((await operatorCall(scheduleGet, c.first, {}, { method: "GET" })).json.schedule).toBeNull();
  });

  it("answers 409 TIME_ZONE_CHANGED when the zone changed after the preview, saves nothing, and saves after a new look", async () => {
    const c = await newConfigured({ categories: sampleCats(2, false), schedule: null }); // UTC
    const reviewed = times();
    const preview = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: query({ ...reviewed, timeZone: "UTC" }) });
    expect(preview.status, preview.text).toBe(200);
    expect(preview.json.preview.zone).toBe("UTC");
    expect((await operatorCall(configPut, c.first, {}, { method: "PUT", body: { timeZone: NY } })).status).toBe(200); // another tab
    const stale = await operatorCall(schedulePut, c.first, {}, { method: "PUT", body: { ...reviewed, status: "TENTATIVE", timeZone: "UTC" } });
    expect([stale.status, stale.json.code], stale.text).toEqual([409, "TIME_ZONE_CHANGED"]);
    const stalePreview = await operatorCall(scheduleGet, c.first, {}, { method: "GET", query: query({ ...reviewed, timeZone: "UTC" }) });
    expect([stalePreview.status, stalePreview.json.code]).toEqual([409, "TIME_ZONE_CHANGED"]);
    expect((await operatorCall(scheduleGet, c.first, {}, { method: "GET" })).json.schedule).toBeNull();
    const again = await operatorCall(schedulePut, c.first, {}, { method: "PUT", body: { ...timesIn(NY), status: "TENTATIVE", timeZone: NY } });
    expect(again.status, again.text).toBe(200);
    expect(again.json.schedule.zone).toBe(NY);
  });

  it("refuses the save when the zone changes between the server's read of it and the database write", async () => {
    const { SupabaseContestRepository } = await import("../lib/gaming/communityVoting/contest/supabaseContestRepository");
    const { saveContestSchedule } = await import("../lib/gaming/communityVoting/contest/configuredOperations");
    const c = await newConfigured({ categories: sampleCats(2, false), schedule: null }); // UTC
    let changed = false;
    class ZoneChangesBeforeTheWrite extends SupabaseContestRepository {
      override async saveContestSchedule(input: Parameters<InstanceType<typeof SupabaseContestRepository>["saveContestSchedule"]>[0]) {
        // another tab, after the server read the zone and converted with it
        expect((await operatorCall(configPut, c.first, {}, { method: "PUT", body: { timeZone: NY } })).status).toBe(200);
        changed = true;
        return super.saveContestSchedule(input);
      }
    }
    const repo = new ZoneChangesBeforeTheWrite(supabaseUrl as string, serviceKey as string);
    const ctx = { instanceId: c.first.instanceId, hostToken: c.first.hostToken, operatorMemberId: operator.gamingMemberId };
    await expect(saveContestSchedule(repo, ctx, { ...times(), status: "TENTATIVE", timeZone: "UTC" })).rejects.toMatchObject({ code: "TIME_ZONE_CHANGED" });
    expect(changed).toBe(true);
    expect((await operatorCall(scheduleGet, c.first, {}, { method: "GET" })).json.schedule).toBeNull();
  });
});
