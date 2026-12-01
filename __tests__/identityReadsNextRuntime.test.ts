/**
 * Identity, profile and authority reads through a real Next production build and its real runtime (`next build` + `next start`),
 * against an in-process double of Supabase Auth and PostgREST on loopback. No provider, no Docker, no real data.
 *
 * Why this cannot be a unit test: whether a server read is stored or answered from a cache is decided by Next's patched fetch and its
 * Data Cache, which only a built, running server has. The double records every request it receives, so each answer is tied to the live
 * reads that produced it, and it changes underneath the running server — a session is rejected, a profile appears, changes or goes,
 * an authority class is granted or withdrawn, a dependency fails — with no cache clearing, and no restart except where a test restarts
 * on purpose.
 *
 * Run it explicitly: npx vitest run __tests__/identityReadsNextRuntime.test.ts
 * It builds the app (into .next, keeping .next/cache) with the double's address. The double's port must be free
 * (IDENTITY_RUNTIME_DOUBLE_PORT, default 47631) and is fixed on purpose: it is part of every cache key, so entries left on disk by an
 * earlier build run on the same port are exactly the ones this build would find if it looked.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ROOT = process.cwd();
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const FETCH_CACHE = path.join(ROOT, ".next", "cache", "fetch-cache");
const DOUBLE_PORT = Number(process.env.IDENTITY_RUNTIME_DOUBLE_PORT ?? "47631");
const SERVICE_KEY = "synthetic-service-key";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 900_000 });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function uuid(label: string): string {
  const h = createHash("sha256").update(label).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const NOW = new Date().toISOString();
const NEXT_WEEK = new Date(Date.now() + 7 * 86_400_000).toISOString();

// ------------------------------------------------------------------------------------------------ the synthetic world

type Dependency = "auth" | "profile" | "authority";
type Failure = "500" | "503" | "drop" | "garbage";

const world = {
  tokens: new Map<string, string>(), // access token -> the auth user Auth says it belongs to; absent = rejected
  members: new Map<string, string>(), // auth user -> Gaming Member
  names: new Map<string, string>(), // Gaming Member -> display name
  grants: new Map<string, string[]>(), // Gaming Member -> active platform authority classes
  failing: new Map<Dependency, Failure>(),
};

interface Person {
  token: string;
  userId: string;
  memberId: string;
}

function person(key: string, options: { profile?: boolean; grants?: string[] } = {}): Person {
  const p = { token: `synthetic-token-${key}`, userId: uuid(`user:${key}`), memberId: uuid(`member:${key}`) };
  world.tokens.set(p.token, p.userId);
  if (options.profile === false) world.members.delete(p.userId);
  else world.members.set(p.userId, p.memberId);
  world.names.set(p.memberId, `Member ${key}`);
  world.grants.set(p.memberId, [...(options.grants ?? [])]);
  return p;
}
const rejectSession = (p: Person) => world.tokens.delete(p.token);
/** A string only that member's data carries, so an answer shows whose data it is. */
const ownedBy = (memberId: string) => `owner:${memberId}`;

// ------------------------------------------------------------------------------------------------ the double

interface Hit {
  kind: Dependency | "data" | "write";
  target: string;
  members: string[];
}
const hits: Hit[] = [];
const matchOwner = new Map<string, string>();

const COMPETITION = uuid("competition");
const INSTANCE = uuid("instance");
const ACTIVATION = uuid("activation");

function rows(url: URL, method: string, body: Record<string, unknown>): unknown[] {
  const target = url.pathname.replace("/rest/v1/", "");
  const eq = (name: string) => (url.searchParams.get(name) ?? "").replace(/^eq\./, "");
  const list = (name: string) => (url.searchParams.get(name) ?? "").replace(/^in\.\(|\)$/g, "").split(",").map((v) => v.replace(/"/g, ""));
  if (target === "gaming_members") {
    if (url.searchParams.has("auth_user_id")) {
      const userId = eq("auth_user_id");
      const memberId = world.members.get(userId);
      return memberId ? [{ gaming_member_id: memberId, auth_user_id: userId, display_name: world.names.get(memberId) ?? "Member", created_at: NOW }] : [];
    }
    return list("gaming_member_id").map((id) => ({ gaming_member_id: id, display_name: world.names.get(id) ?? "Member" }));
  }
  if (target === "authority_grants") {
    const held = world.grants.get(eq("gaming_member_id")) ?? [];
    const asked = url.searchParams.has("authority_class") ? held.filter((c) => c === eq("authority_class")) : held;
    return asked.map((c) => ({ authority_grant_id: uuid(`grant:${c}`), authority_class: c }));
  }
  if (target === "teams" && method === "POST") return [{ team_id: uuid("team"), name: body.name, created_at: NOW }];
  if (target === "predictions") {
    if (url.searchParams.has("match_id")) return [];
    const memberId = eq("gaming_member_id");
    const matchId = uuid(`match:${memberId}`);
    matchOwner.set(matchId, memberId);
    return [{ prediction_id: uuid(`prediction:${memberId}`), match_id: matchId, gaming_member_id: memberId, venue_activation_id: ACTIVATION, predicted_home_score: 1, predicted_away_score: 0, prediction_contract: "COMPLETE_COUNT_V1", geo_verified_at: NOW, measured_distance_meters: 1, reported_accuracy_meters: null, geo_eligible: true, created_at: NOW, updated_at: NOW }];
  }
  if (target === "matches") {
    return list("match_id").filter((id) => matchOwner.has(id)).map((id) => ({ match_id: id, home_team_id: uuid("home"), away_team_id: uuid("away"), competition: ownedBy(matchOwner.get(id) as string), kickoff_at: NEXT_WEEK, cancelled_at: null, activity_classification: "OFFICIAL", xp_eligible: false, prediction_contract: "COMPLETE_COUNT_V1", created_at: NOW }));
  }
  if (target === "competitions") return [{ competition_id: COMPETITION, public_code: "SYNTH", activity_key: "FOOTBALL_5V5", name: "Synthetic competition", organizer_gaming_member_id: uuid("organizer"), state: "PUBLISHED", cancelled_reason: null, created_at: NOW, published_at: NOW }];
  if (target === "competition_registrations" && url.searchParams.has("gaming_member_id")) {
    return [{ competition_registration_id: ownedBy(eq("gaming_member_id")), competition_id: COMPETITION, gaming_member_id: eq("gaming_member_id"), is_adult_self_attested: true, registered_at: NOW }];
  }
  const application = { public_code: "SYNTH", state: "PENDING", city_area: "x", playing_fields: 1, venue_description: "x", expected_window: "x", expected_team_count: 4, submitted_at: NOW };
  if (target === "rpc/get_host_status") return [{ ...application, venue_name: ownedBy(String(body.p_gaming_member_id)) }];
  if (target === "rpc/list_host_applications_for_review") return [{ ...application, venue_name: "x", applicant_display_name: ownedBy(String(body.p_reviewer_gaming_member_id)) }];
  if (target === "rpc/find_community_voting_candidacy_by_code") {
    return [{ entry_id: uuid("entry"), instance_id: INSTANCE, category_key: "FUNNIEST", entry_kind: "INDIVIDUAL", public_code: "HAL-ABCDE", public_name: ownedBy(String(body.p_operator_member_id)), self_registered: true, has_whatsapp: false, delivery_status: null, withdrawn: false }];
  }
  return [];
}

function handle(req: http.IncomingMessage, res: http.ServerResponse, raw: string): void {
  const url = new URL(req.url ?? "/", "http://double.invalid");
  const method = req.method ?? "GET";
  const target = url.pathname.replace("/rest/v1/", "");
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const kind: Hit["kind"] =
    url.pathname === "/auth/v1/user" ? "auth"
    : target === "gaming_members" && url.searchParams.has("auth_user_id") ? "profile"
    : target === "authority_grants" ? "authority"
    : method !== "GET" && !target.startsWith("rpc/") ? "write"
    : "data";
  const filtered = (value: string) => value.replace(/^eq\./, "").replace(/^in\.\(|\)$/g, "").split(",").map((v) => v.replace(/"/g, ""));
  const members = [
    ...[...url.searchParams].filter(([name]) => name.endsWith("gaming_member_id")).flatMap(([, value]) => filtered(value)),
    ...Object.entries(body).filter(([name]) => name.endsWith("member_id")).map(([, value]) => String(value)),
  ];
  hits.push({ kind, target, members });

  const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
  };
  const failure = kind === "auth" || kind === "profile" || kind === "authority" ? world.failing.get(kind) : undefined;
  if (failure === "500") return send(500, { message: "synthetic failure" });
  if (failure === "503") return send(503, { message: "synthetic failure" }, { "retry-after": "0" });
  if (failure === "garbage") return send(200, "{not json");
  if (failure === "drop") return void req.socket.destroy();

  if (kind === "auth") {
    const userId = world.tokens.get((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
    if (!userId) return send(401, { code: 401, error_code: "bad_jwt", msg: "rejected (synthetic)" });
    return send(200, { id: userId, aud: "authenticated", role: "authenticated", email: "member@example.test", email_confirmed_at: NOW, phone: "", app_metadata: {}, user_metadata: {}, created_at: NOW });
  }
  const found = rows(url, method, body);
  if ((req.headers.accept ?? "").includes("vnd.pgrst.object")) {
    return found.length === 1 ? send(200, found[0]) : send(406, { code: "PGRST116", details: `The result contains ${found.length} rows`, message: "JSON object requested, multiple (or no) rows returned" });
  }
  return send(method === "POST" && !target.startsWith("rpc/") ? 201 : 200, found);
}

// ------------------------------------------------------------------------------------------------ the build and the server

const appEnv = () =>
  ({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    NEXT_TELEMETRY_DISABLED: "1",
    SUPABASE_URL: `http://127.0.0.1:${DOUBLE_PORT}`,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    BECOME_A_HOST_SCHEMA_READY: "true",
    COMPETITIONS_SCHEMA_READY: "true",
  }) as unknown as NodeJS.ProcessEnv;

let double: http.Server;
let app: ChildProcess | null = null;
let appPort = 0;
let appOutput = "";

function runNext(args: string[]): ChildProcess {
  const child = spawn(process.execPath, [NEXT_BIN, ...args], { cwd: ROOT, env: appEnv(), stdio: ["ignore", "pipe", "pipe"] });
  const collect = (chunk: Buffer) => {
    appOutput = (appOutput + chunk.toString()).slice(-20_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  return child;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer().once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

async function startApp(): Promise<void> {
  appPort = await freePort();
  app = runNext(["start", "-H", "127.0.0.1", "-p", String(appPort)]);
  for (let attempt = 0; attempt < 300; attempt++) {
    if (app.exitCode !== null) break;
    try {
      await fetch(`http://127.0.0.1:${appPort}/api/gaming/leaderboard`); // closed by default: reads nothing
      return;
    } catch {
      await sleep(200);
    }
  }
  throw new Error(`next start did not answer:\n${appOutput.slice(-4000)}`);
}

async function stopApp(): Promise<void> {
  const child = app;
  app = null;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  await exited;
  clearTimeout(timer);
}

// ------------------------------------------------------------------------------------------------ the Data Cache on disk

interface CacheEntry {
  sha256: string;
  path: string;
  userId: string | null;
}

function cacheEntries(): Map<string, CacheEntry> {
  const entries = new Map<string, CacheEntry>();
  if (!existsSync(FETCH_CACHE)) return entries;
  for (const file of readdirSync(FETCH_CACHE)) {
    const bytes = readFileSync(path.join(FETCH_CACHE, file));
    const entry: CacheEntry = { sha256: createHash("sha256").update(bytes).digest("hex"), path: "?", userId: null };
    try {
      const data = (JSON.parse(bytes.toString()) as { data: { url: string; body: string } }).data;
      entry.path = new URL(data.url).pathname;
      if (entry.path === "/auth/v1/user") entry.userId = (JSON.parse(Buffer.from(data.body, "base64").toString()) as { id?: string }).id ?? null;
    } catch {
      // not a fetch entry: its bytes are still compared
    }
    entries.set(file, entry);
  }
  return entries;
}

let entriesAtStart = new Map<string, CacheEntry>();

beforeAll(async () => {
  entriesAtStart = cacheEntries();
  double = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => handle(req, res, raw));
  });
  await new Promise<void>((resolve, reject) => {
    double.once("error", (error) => reject(new Error(`the double needs port ${DOUBLE_PORT} (IDENTITY_RUNTIME_DOUBLE_PORT): ${error.message}`)));
    double.listen(DOUBLE_PORT, "127.0.0.1", () => resolve());
  });
  const build = runNext(["build"]);
  const code = await new Promise<number | null>((resolve) => build.once("exit", resolve));
  if (code !== 0) throw new Error(`next build failed (${code}):\n${appOutput.slice(-4000)}`);
  await startApp();
});

afterAll(async () => {
  await stopApp();
  double?.closeAllConnections();
  await new Promise<void>((resolve) => (double?.listening ? double.close(() => resolve()) : resolve()));
});

// ------------------------------------------------------------------------------------------------ requests and expectations

interface Answer {
  status: number;
  text: string;
  auth: number;
  profile: number;
  authority: number;
  data: string[];
  writes: string[];
  members: string[];
}

async function call(url: string, p: Person | null, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Answer> {
  const from = hits.length;
  const response = await fetch(`http://127.0.0.1:${appPort}${url}`, {
    method: init.method ?? "GET",
    headers: { ...(p ? { authorization: `Bearer ${p.token}` } : {}), ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await response.text();
  const seen = hits.slice(from);
  const count = (kind: Hit["kind"]) => seen.filter((hit) => hit.kind === kind).length;
  return {
    status: response.status,
    text,
    auth: count("auth"),
    profile: count("profile"),
    authority: count("authority"),
    data: seen.filter((hit) => hit.kind === "data").map((hit) => hit.target),
    writes: seen.filter((hit) => hit.kind === "write").map((hit) => hit.target),
    members: [...new Set(seen.flatMap((hit) => hit.members))],
  };
}

interface Route {
  name: string;
  url: string;
  grants?: string[];
  headers?: Record<string, string>;
  /** The admin access hint answers from the authority read alone. */
  answersFromAuthority?: boolean;
  /** What a verified session without a Gaming Member profile gets (401 unless the route says otherwise). */
  statusWithoutProfile?: 403;
}

const ROUTES: Route[] = [
  { name: "predictions/participations", url: "/api/gaming/predictions/participations" },
  { name: "host/status", url: "/api/gaming/host/status" },
  { name: "host/review", url: "/api/gaming/host/review", grants: ["PRODUCT_GOVERNANCE"] },
  { name: "competitions/[competitionId]", url: `/api/gaming/competitions/${COMPETITION}` },
  { name: "predictions/admin/access", url: "/api/gaming/predictions/admin/access", grants: ["OPERATIONAL"], answersFromAuthority: true },
  { name: "community-voting operator/candidacies", url: `/api/gaming/community-voting/rounds/${INSTANCE}/operator/candidacies?code=HAL-ABCDE`, headers: { "x-host-token": "synthetic-host-token" }, statusWithoutProfile: 403 },
];
const PARTICIPATIONS = ROUTES[0];
const HOST_STATUS = ROUTES[1];
const ACCESS = ROUTES[4];
const QUALIFICATIONS = `/api/gaming/predictions/admin/qualifications?venueActivationId=${ACTIVATION}`;
const TEAMS = "/api/gaming/predictions/admin/teams";

const ask = (route: Route, p: Person | null) => call(route.url, p, { headers: route.headers });

function expectServed(answer: Answer, route: Route, p: Person, memberId = p.memberId): void {
  expect({ status: answer.status, auth: answer.auth, profile: answer.profile }, answer.text.slice(0, 200)).toEqual({ status: 200, auth: 1, profile: 1 });
  expect(answer.members.filter((id) => id !== memberId)).toEqual([]); // no read names another member
  if (route.answersFromAuthority) {
    expect(answer.authority).toBe(1);
    expect(JSON.parse(answer.text)).toEqual({ access: true, classes: route.grants });
  } else {
    expect(answer.data.length).toBeGreaterThan(0);
    expect(answer.text).toContain(ownedBy(memberId));
  }
}

function expectRefused(answer: Answer, p: Person): void {
  expect({ status: answer.status, auth: answer.auth, profile: answer.profile, authority: answer.authority, data: answer.data, writes: answer.writes }).toEqual({ status: 401, auth: 1, profile: 0, authority: 0, data: [], writes: [] });
  expect(answer.text).not.toContain(ownedBy(p.memberId));
}

// ------------------------------------------------------------------------------------------------ the checks

const rejected = new Map<string, Person>();

describe("a session is checked with Auth on every request", () => {
  it("refuses a rejected session even if an entry for it is already on disk", async () => {
    const p = person(`route:${PARTICIPATIONS.name}`);
    rejectSession(p);
    const onDisk = [...entriesAtStart.values()].some((entry) => entry.userId === p.userId);
    console.log(`[data cache] entries on disk at start: ${entriesAtStart.size}; one for this session: ${onDisk ? "yes" : "no"}`);
    expectRefused(await ask(PARTICIPATIONS, p), p);
  });

  it.each(ROUTES)("$name serves a valid session and, once Auth rejects it, answers 401 reading nothing", async (route) => {
    const p = person(`route:${route.name}`, { grants: route.grants });
    expectServed(await ask(route, p), route, p);
    rejectSession(p);
    rejected.set(route.name, p);
    expectRefused(await ask(route, p), p);
  });

  it("does not let a check made for one route answer for another", async () => {
    const p = person("across-routes");
    expect((await ask(HOST_STATUS, p)).status).toBe(200);
    rejectSession(p);
    expectRefused(await ask(PARTICIPATIONS, p), p);
  });

  it("still refuses those sessions after the server restarts", async () => {
    await stopApp();
    await startApp();
    for (const route of ROUTES) expectRefused(await ask(route, rejected.get(route.name) as Person), rejected.get(route.name) as Person);
    const fresh = person("after-restart");
    expectServed(await ask(PARTICIPATIONS, fresh), PARTICIPATIONS, fresh);
  });
});

describe("authority is read on every request", () => {
  const access = async (p: Person) => {
    const answer = await ask(ACCESS, p);
    return { status: answer.status, classes: answer.status === 200 ? (JSON.parse(answer.text) as { classes: string[] }).classes : null };
  };
  const reads = async (p: Person) => [(await call(QUALIFICATIONS, p)).status, (await call(TEAMS, p)).status];
  const createTeam = (p: Person) => call(TEAMS, p, { method: "POST", body: { name: "Synthetic team" } });

  it("shows a grant and a withdrawal on the next request, and keeps each operation's own class", async () => {
    const p = person("authority");
    expect(await access(p)).toEqual({ status: 403, classes: null });
    expect(await reads(p)).toEqual([403, 403]);

    world.grants.set(p.memberId, ["CONSEQUENTIAL_FINALIZER"]);
    expect(await access(p)).toEqual({ status: 200, classes: ["CONSEQUENTIAL_FINALIZER"] });
    expect(await reads(p)).toEqual([200, 200]);
    const wrongClass = await createTeam(p);
    expect({ status: wrongClass.status, writes: wrongClass.writes }).toEqual({ status: 403, writes: [] }); // classes are not hierarchical

    world.grants.set(p.memberId, ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER"]);
    expect(await access(p)).toEqual({ status: 200, classes: ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER"] });
    const created = await createTeam(p);
    expect({ status: created.status, writes: created.writes }).toEqual({ status: 201, writes: ["teams"] });

    world.grants.set(p.memberId, []);
    expect(await access(p)).toEqual({ status: 403, classes: null });
    expect(await reads(p)).toEqual([403, 403]);
    const withdrawn = await createTeam(p);
    expect({ status: withdrawn.status, writes: withdrawn.writes }).toEqual({ status: 403, writes: [] });
  });

  it("keeps teams and qualifications closed to no session, a member without grants and a rejected session", async () => {
    for (const url of [QUALIFICATIONS, TEAMS]) {
      const anonymous = await call(url, null);
      expect({ status: anonymous.status, auth: anonymous.auth, data: anonymous.data }).toEqual({ status: 401, auth: 0, data: [] });
    }
    const p = person("authority-controls");
    expect(await reads(p)).toEqual([403, 403]);
    world.grants.set(p.memberId, ["OPERATIONAL"]);
    expect(await reads(p)).toEqual([200, 200]);
    rejectSession(p);
    for (const url of [QUALIFICATIONS, TEAMS]) expectRefused(await call(url, p), p);
  });
});

describe("the profile is read on every request", () => {
  it.each(ROUTES)("$name needs a session, and stops serving on the request after the profile is removed", async (route) => {
    const anonymous = await ask(route, null);
    expect({ status: anonymous.status, auth: anonymous.auth, profile: anonymous.profile, authority: anonymous.authority, data: anonymous.data }).toEqual({ status: 401, auth: 0, profile: 0, authority: 0, data: [] });

    const p = person(`removed:${route.name}`, { grants: route.grants });
    expectServed(await ask(route, p), route, p);
    world.members.delete(p.userId);
    const answer = await ask(route, p);
    expect({ status: answer.status, auth: answer.auth, profile: answer.profile, authority: answer.authority, data: answer.data }).toEqual({ status: route.statusWithoutProfile ?? 401, auth: 1, profile: 1, authority: 0, data: [] });
    expect(answer.text).not.toContain(ownedBy(p.memberId));
  });

  it("shows a profile that is created, renamed, linked to another member or removed", async () => {
    const p = person("profile", { profile: false });
    for (const route of [PARTICIPATIONS, HOST_STATUS]) {
      const answer = await ask(route, p);
      expect({ status: answer.status, profile: answer.profile, data: answer.data }).toEqual({ status: 401, profile: 1, data: [] });
    }

    world.members.set(p.userId, p.memberId);
    for (const route of [PARTICIPATIONS, HOST_STATUS]) expectServed(await ask(route, p), route, p);
    const displayName = async () => (JSON.parse((await call("/api/gaming/member", p)).text) as { gamingMember: { displayName: string } }).gamingMember.displayName;
    expect(await displayName()).toBe("Member profile");
    world.names.set(p.memberId, "Renamed member");
    expect(await displayName()).toBe("Renamed member");

    const other = uuid("member:profile-linked-elsewhere");
    world.members.set(p.userId, other);
    const moved = await ask(PARTICIPATIONS, p);
    expectServed(moved, PARTICIPATIONS, p, other);
    expect(moved.text).not.toContain(ownedBy(p.memberId));

    world.members.delete(p.userId);
    for (const route of [PARTICIPATIONS, ACCESS]) {
      const answer = await ask(route, p);
      expect({ status: answer.status, profile: answer.profile, authority: answer.authority, data: answer.data }).toEqual({ status: 401, profile: 1, authority: 0, data: [] });
    }
  });
});

describe("accounts stay apart", () => {
  it.each(ROUTES.filter((route) => !route.answersFromAuthority))("$name answers each account with its own data", async (route) => {
    const a = person(`apart-a:${route.name}`, { grants: route.grants });
    const b = person(`apart-b:${route.name}`, { grants: route.grants });
    expectServed(await ask(route, a), route, a);
    const forB = await ask(route, b);
    expectServed(forB, route, b);
    expect(forB.text).not.toContain(ownedBy(a.memberId));
    rejectSession(a);
    expectRefused(await ask(route, a), a);
    expectServed(await ask(route, b), route, b);
  });

  it("does not lend one account's authority to another", async () => {
    const holder = person("apart-holder", { grants: ["OPERATIONAL"] });
    const other = person("apart-other");
    for (const url of [ACCESS.url, QUALIFICATIONS, TEAMS]) {
      expect((await call(url, holder)).status).toBe(200);
      expect((await call(url, other)).status).toBe(403);
    }
  });
});

describe("a failing dependency refuses, and nothing stored stands in for it", () => {
  const FAILURES: Failure[] = ["500", "503", "drop", "garbage"];

  it.each(ROUTES)("$name refuses while Auth fails and while the profile read fails, then recovers", async (route) => {
    const p = person(`failing:${route.name}`, { grants: route.grants });
    expectServed(await ask(route, p), route, p); // a good answer exists before anything fails
    for (const dependency of ["auth", "profile"] as const) {
      for (const failure of FAILURES) {
        world.failing.set(dependency, failure);
        const answer = await ask(route, p);
        world.failing.clear();
        const label = `${route.name}: ${dependency} ${failure}`;
        expect({ status: answer.status, data: answer.data, authority: answer.authority }, label).toEqual({ status: dependency === "auth" ? 401 : 500, data: [], authority: 0 });
        if (dependency === "auth") expect(answer.profile, label).toBe(0);
        expect(answer.text, label).not.toContain(ownedBy(p.memberId));
      }
    }
    expectServed(await ask(route, p), route, p);
  });

  it("refuses every authority-gated operation while the authority read fails, then recovers", async () => {
    const p = person("failing-authority", { grants: ["OPERATIONAL"] });
    const operations = [
      () => call(ACCESS.url, p),
      () => call(QUALIFICATIONS, p),
      () => call(TEAMS, p),
      () => call(TEAMS, p, { method: "POST", body: { name: "Synthetic team" } }),
    ];
    for (const operation of operations.slice(0, 3)) expect((await operation()).status).toBe(200);
    for (const failure of FAILURES) {
      world.failing.set("authority", failure);
      for (const [index, operation] of operations.entries()) {
        const answer = await operation();
        expect({ status: answer.status, data: answer.data, writes: answer.writes }, `operation ${index}: authority ${failure}`).toEqual({ status: 500, data: [], writes: [] });
      }
      world.failing.clear();
    }
    for (const operation of operations.slice(0, 3)) expect((await operation()).status).toBe(200);
  });
});

describe("nothing about identity is left in the Data Cache", () => {
  it("adds no entry and leaves the ones it found as they were", async () => {
    await stopApp();
    const now = cacheEntries();
    const added = [...now.keys()].filter((file) => !entriesAtStart.has(file)).map((file) => now.get(file)?.path);
    const changed = [...entriesAtStart.keys()].filter((file) => now.get(file)?.sha256 !== entriesAtStart.get(file)?.sha256);
    console.log(`[data cache] entries at start: ${entriesAtStart.size}; at the end: ${now.size}; added: ${added.length}; changed or removed: ${changed.length}`);
    expect(added).toEqual([]);
    expect(changed).toEqual([]);
  });
});
