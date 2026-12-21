/**
 * Requests for access to the admin portal: who may ask, who may decide, and that an approval is also a grant. The same rules the SQL
 * functions enforce, here against the in-memory repository; the routes are driven with their authentication replaced.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessRequestError,
  InMemoryAccessRequestRepository,
  decideAccessRequest,
  parseReviewView,
  statusForAccessRequestError,
  submitAccessRequest,
  withdrawAccessRequest,
} from "@/lib/gaming/adminAccess/adminAccess";

const FIELDS = { contact: "ana@example.com", purpose: "Operar los partidos del fin de semana en el local.", duration: "Hasta fin de año" };
const code = async (promise: Promise<unknown>) => promise.then(() => "OK", (e) => (e instanceof AccessRequestError ? e.code : "OTHER"));

function world() {
  const repo = new InMemoryAccessRequestRepository();
  repo.authority.set("boss", new Set(["PRODUCT_GOVERNANCE"]));
  repo.names.set("ana", "Ana");
  return repo;
}

describe("asking for access", () => {
  it("stores a request as PENDING, with the text cleaned", async () => {
    const repo = world();
    const created = await submitAccessRequest(repo, "ana", { ...FIELDS, contact: "  ana\u0000@example.com \n", gamingMemberId: "boss", state: "APPROVED" });
    expect(created.state).toBe("PENDING");
    expect((await repo.latestFor("ana"))!.contact).toBe("ana @example.com");
    expect(repo.rows).toHaveLength(1);
  });

  it.each([
    ["contact too short", { contact: "a@" }],
    ["purpose too short", { purpose: "porque sí" }],
    ["duration missing", { duration: "" }],
    ["purpose too long", { purpose: "x".repeat(501) }],
    ["not text", { contact: 12345 }],
  ])("refuses %s", async (_name, change) => {
    expect(await code(submitAccessRequest(world(), "ana", { ...FIELDS, ...change }))).toBe("INVALID_REQUEST");
  });

  it("allows one open request per person, and a new one after withdrawing", async () => {
    const repo = world();
    const first = await submitAccessRequest(repo, "ana", FIELDS);
    expect(await code(submitAccessRequest(repo, "ana", FIELDS))).toBe("REQUEST_ALREADY_PENDING");
    await withdrawAccessRequest(repo, "ana", first.requestId);
    expect(await code(withdrawAccessRequest(repo, "ana", first.requestId))).toBe("REQUEST_NOT_PENDING");
    expect(await code(submitAccessRequest(repo, "ana", FIELDS))).toBe("OK");
  });

  it("is refused for an account that already holds any authority", async () => {
    const repo = world();
    repo.authority.set("beto", new Set(["CONSEQUENTIAL_FINALIZER"]));
    expect(await code(submitAccessRequest(repo, "beto", FIELDS))).toBe("ALREADY_HAS_AUTHORITY");
    expect(await code(submitAccessRequest(repo, "boss", FIELDS))).toBe("ALREADY_HAS_AUTHORITY");
  });

  it("only its author withdraws it", async () => {
    const repo = world();
    const { requestId } = await submitAccessRequest(repo, "ana", FIELDS);
    expect(await code(withdrawAccessRequest(repo, "beto", requestId))).toBe("REQUEST_NOT_FOUND");
    expect(await code(withdrawAccessRequest(repo, "ana", "not-an-id"))).toBe("REQUEST_NOT_FOUND");
    expect((await repo.latestFor("ana"))!.state).toBe("PENDING");
  });
});

describe("deciding", () => {
  async function pending(repo = world()) {
    return { repo, id: (await submitAccessRequest(repo, "ana", FIELDS)).requestId };
  }

  it("approving makes the author an operator, and records who decided", async () => {
    const { repo, id } = await pending();
    expect((await decideAccessRequest(repo, "boss", id, "APPROVE", null)).state).toBe("APPROVED");
    expect([...repo.authority.get("ana")!]).toEqual(["OPERATIONAL"]);
    expect((await repo.latestFor("ana"))!.state).toBe("APPROVED");
  });

  it("rejecting needs a reason and grants nothing", async () => {
    const { repo, id } = await pending();
    expect(await code(decideAccessRequest(repo, "boss", id, "REJECT", "  "))).toBe("REASON_REQUIRED");
    expect(repo.rows[0].state).toBe("PENDING");
    await decideAccessRequest(repo, "boss", id, "REJECT", "No es parte del equipo.");
    expect(repo.authority.has("ana")).toBe(false);
    expect((await repo.latestFor("ana"))!.decisionReason).toBe("No es parte del equipo.");
  });

  it("only a Product Governance holder decides: an operator or finalizer cannot", async () => {
    const { repo, id } = await pending();
    repo.authority.set("op", new Set(["OPERATIONAL"]));
    repo.authority.set("fin", new Set(["CONSEQUENTIAL_FINALIZER"]));
    for (const who of ["op", "fin", "nobody", "ana"]) expect(await code(decideAccessRequest(repo, who, id, "APPROVE", null))).toBe("GOVERNANCE_AUTHORITY_REQUIRED");
    expect(repo.authority.has("ana")).toBe(false);
  });

  it("nobody decides their own request, even a governor who asked", async () => {
    // A governor cannot ask (they hold authority), so the case is a request made before they were granted governance.
    const repo = world();
    const { requestId } = await submitAccessRequest(repo, "carla", FIELDS);
    repo.authority.set("carla", new Set(["PRODUCT_GOVERNANCE"]));
    expect(await code(decideAccessRequest(repo, "carla", requestId, "APPROVE", null))).toBe("SELF_REVIEW_FORBIDDEN");
    expect(repo.rows[0].state).toBe("PENDING");
  });

  it("a request is decided once", async () => {
    const { repo, id } = await pending();
    await decideAccessRequest(repo, "boss", id, "REJECT", "No.");
    expect(await code(decideAccessRequest(repo, "boss", id, "APPROVE", null))).toBe("REQUEST_NOT_PENDING");
    expect(repo.authority.has("ana")).toBe(false);
  });

  it("refuses a malformed decision or id before any lookup", async () => {
    const { repo, id } = await pending();
    expect(await code(decideAccessRequest(repo, "boss", id, "MAYBE", null))).toBe("INVALID_DECISION");
    expect(await code(decideAccessRequest(repo, "boss", "../x", "APPROVE", null))).toBe("REQUEST_NOT_FOUND");
    expect(await code(decideAccessRequest(repo, "boss", id, "REJECT", "x".repeat(501)))).toBe("REASON_REQUIRED");
  });

  it("lists open requests apart from the history, with the applicant's name", async () => {
    const { repo, id } = await pending();
    expect((await repo.list("PENDING")).map((r) => r.applicantDisplayName)).toEqual(["Ana"]);
    expect(await repo.list("HISTORY")).toEqual([]);
    await decideAccessRequest(repo, "boss", id, "REJECT", "No.");
    expect(await repo.list("PENDING")).toEqual([]);
    expect((await repo.list("HISTORY"))[0].state).toBe("REJECTED");
    expect(parseReviewView("HISTORY")).toBe("HISTORY");
    expect(parseReviewView("../x")).toBe("PENDING");
  });

  it("maps each refusal to a status", () => {
    const status = (c: AccessRequestError["code"]) => statusForAccessRequestError(new AccessRequestError(c, c));
    expect([status("INVALID_REQUEST"), status("GOVERNANCE_AUTHORITY_REQUIRED"), status("SELF_REVIEW_FORBIDDEN"), status("REQUEST_NOT_FOUND"), status("REQUEST_NOT_PENDING")]).toEqual([400, 403, 403, 404, 409]);
    expect(statusForAccessRequestError(new Error("x"))).toBeNull();
  });
});

// ---- the routes, with authentication replaced -------------------------------------------------------------------------------

const h = vi.hoisted(() => ({ repo: null as unknown, member: null as string | null, governance: null as string | null }));

vi.mock("@/lib/gaming/competitions/httpAuth", () => ({
  requireGamingMember: async () =>
    h.member ? { gamingMemberId: h.member } : { errorResponse: new Response(JSON.stringify({ error: "401" }), { status: 401 }) },
}));
vi.mock("@/lib/gaming/predictions/httpAuth", () => ({
  getSupabaseCredentials: () => ({ url: "http://x", serviceKey: "k" }),
  requirePlatformAuthorityHttp: async () =>
    h.governance ? { gamingMemberId: h.governance } : { errorResponse: new Response(JSON.stringify({ error: "403" }), { status: h.member ? 403 : 401 }) },
}));
vi.mock("@/lib/gaming/adminAccess/adminAccess", async (original) => {
  const actual = await original<typeof import("@/lib/gaming/adminAccess/adminAccess")>();
  return { ...actual, SupabaseAccessRequestRepository: class { constructor() { return h.repo as object; } } };
});

const call = (handler: (r: Request, c?: any) => Promise<Response>, method: string, body?: unknown, ctx?: unknown) =>
  handler(new Request("http://x/api", { method, body: body === undefined ? undefined : JSON.stringify(body) }), ctx);

describe("the routes", () => {
  beforeEach(() => {
    h.repo = world();
    h.member = null;
    h.governance = null;
  });

  it("every route refuses an unsigned caller", async () => {
    const root = await import("@/app/api/gaming/admin-access/route");
    const review = await import("@/app/api/gaming/admin-access/review/route");
    const decide = await import("@/app/api/gaming/admin-access/review/[requestId]/decide/route");
    const withdraw = await import("@/app/api/gaming/admin-access/[requestId]/withdraw/route");
    const id = { params: { requestId: "00000000-0000-4000-8000-000000000001" } };
    const statuses = [
      (await call(root.GET, "GET")).status,
      (await call(root.POST, "POST", FIELDS)).status,
      (await call(review.GET, "GET")).status,
      (await call(decide.POST, "POST", { decision: "APPROVE" }, id)).status,
      (await call(withdraw.POST, "POST", {}, id)).status,
    ];
    expect(statuses).toEqual([401, 401, 401, 401, 401]);
  });

  it("a member asks, sees their request, and an ordinary member cannot read or decide the queue", async () => {
    const root = await import("@/app/api/gaming/admin-access/route");
    const review = await import("@/app/api/gaming/admin-access/review/route");
    const decide = await import("@/app/api/gaming/admin-access/review/[requestId]/decide/route");
    h.member = "ana";
    const created = await call(root.POST, "POST", { ...FIELDS, gamingMemberId: "boss" });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const id = (await created.json()).request.requestId as string;
    expect(((await (await call(root.GET, "GET")).json()).request.state)).toBe("PENDING");
    expect((await call(root.POST, "POST", FIELDS)).status).toBe(409);
    expect((await call(root.POST, "POST", { ...FIELDS, purpose: "no" })).status).toBe(400);
    expect((await call(review.GET, "GET")).status).toBe(403);
    expect((await call(decide.POST, "POST", { decision: "APPROVE" }, { params: { requestId: id } })).status).toBe(403);
    expect(((h.repo as InMemoryAccessRequestRepository).authority.has("ana"))).toBe(false);
  });

  it("a governor lists the queue and decides; the caller's own id is the one used", async () => {
    const root = await import("@/app/api/gaming/admin-access/route");
    const review = await import("@/app/api/gaming/admin-access/review/route");
    const decide = await import("@/app/api/gaming/admin-access/review/[requestId]/decide/route");
    h.member = "ana";
    const id = (await (await call(root.POST, "POST", FIELDS)).json()).request.requestId as string;
    h.governance = "boss";
    const listed = await (await call(review.GET, "GET")).json();
    expect(listed.requests.map((r: { applicantDisplayName: string }) => r.applicantDisplayName)).toEqual(["Ana"]);
    expect((await call(decide.POST, "POST", { decision: "REJECT" }, { params: { requestId: id } })).status).toBe(400);
    const decided = await call(decide.POST, "POST", { decision: "APPROVE", decidedBy: "ana" }, { params: { requestId: id } });
    expect(decided.status).toBe(200);
    expect([...(h.repo as InMemoryAccessRequestRepository).authority.get("ana")!]).toEqual(["OPERATIONAL"]);
    expect((await call(decide.POST, "POST", { decision: "APPROVE" }, { params: { requestId: id } })).status).toBe(409);
  });

  it("nobody approves their own request through the route either", async () => {
    const root = await import("@/app/api/gaming/admin-access/route");
    const decide = await import("@/app/api/gaming/admin-access/review/[requestId]/decide/route");
    const repo = h.repo as InMemoryAccessRequestRepository;
    h.member = "carla";
    const id = (await (await call(root.POST, "POST", FIELDS)).json()).request.requestId as string;
    repo.authority.set("carla", new Set(["PRODUCT_GOVERNANCE"]));
    h.governance = "carla";
    expect((await call(decide.POST, "POST", { decision: "APPROVE" }, { params: { requestId: id } })).status).toBe(403);
    expect(repo.rows[0].state).toBe("PENDING");
  });
});

describe("the migration", () => {
  const sql = readFileSync("supabase/migrations/20261215120000_admin_access_requests.sql", "utf8");
  it("keeps the table and the functions to the server, and asks for operational access only", () => {
    expect(sql).toContain("enable row level security");
    expect(sql).toMatch(/revoke all on gaming_admin_access_requests from public, anon, authenticated/);
    expect(sql.match(/revoke all on function/g)).toHaveLength(3);
    expect(sql.match(/grant execute on function[^;]*to service_role/g)).toHaveLength(3);
    expect(sql).toContain("requested_class = 'OPERATIONAL'");
  });
  it("grants inside the decision and refuses a self-review and a decision by anyone but governance", () => {
    expect(sql).toMatch(/perform grant_platform_authority_atomically\(/);
    expect(sql).toContain("SELF_REVIEW_FORBIDDEN");
    expect(sql).toContain("authority_class = 'PRODUCT_GOVERNANCE'");
    expect(sql).toContain("where state = 'PENDING'"); // one open request per person
  });
});
