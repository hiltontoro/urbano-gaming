/**
 * Requests for access to the admin portal. A signed-in member with no platform authority asks for OPERATIONAL authority (the only
 * class a form can ask for); an active Product Governance holder approves or rejects, never their own request. Approving grants the
 * authority inside the same database transaction as the decision (decide_admin_access_request_atomically).
 *
 * The database is the boundary: this file checks the shape of a request so a malformed one never reaches it, and translates the
 * database's named refusals into errors a route can answer with.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type AccessRequestState = "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
export type AccessDecision = "APPROVE" | "REJECT";
export type ReviewView = "PENDING" | "HISTORY";

export interface AccessRequest {
  requestId: string;
  state: AccessRequestState;
  contact: string;
  purpose: string;
  duration: string;
  submittedAt: string;
  decidedAt: string | null;
  decisionReason: string | null;
}
/** What a reviewer sees: the request and who sent it. */
export interface ReviewedRequest extends AccessRequest {
  applicantDisplayName: string;
}

export class AccessRequestError extends Error {
  constructor(
    readonly code:
      | "INVALID_REQUEST"
      | "ALREADY_HAS_AUTHORITY"
      | "REQUEST_ALREADY_PENDING"
      | "REQUEST_NOT_FOUND"
      | "REQUEST_NOT_PENDING"
      | "INVALID_DECISION"
      | "REASON_REQUIRED"
      | "GOVERNANCE_AUTHORITY_REQUIRED"
      | "SELF_REVIEW_FORBIDDEN",
    message: string
  ) {
    super(message);
  }
}

const STATUS: Record<AccessRequestError["code"], number> = {
  INVALID_REQUEST: 400,
  INVALID_DECISION: 400,
  REASON_REQUIRED: 400,
  GOVERNANCE_AUTHORITY_REQUIRED: 403,
  SELF_REVIEW_FORBIDDEN: 403,
  REQUEST_NOT_FOUND: 404,
  ALREADY_HAS_AUTHORITY: 409,
  REQUEST_ALREADY_PENDING: 409,
  REQUEST_NOT_PENDING: 409,
};
export const statusForAccessRequestError = (err: unknown): number | null => (err instanceof AccessRequestError ? STATUS[err.code] : null);

const MESSAGES: Record<AccessRequestError["code"], string> = {
  INVALID_REQUEST: "Check the contact, the reason and the duration, and try again.",
  INVALID_DECISION: "The decision must be APPROVE or REJECT.",
  REASON_REQUIRED: "A rejection needs a reason.",
  GOVERNANCE_AUTHORITY_REQUIRED: "Only an administrator who governs the product may decide.",
  SELF_REVIEW_FORBIDDEN: "Nobody decides their own request.",
  REQUEST_NOT_FOUND: "That request does not exist.",
  ALREADY_HAS_AUTHORITY: "This account already has administrative access.",
  REQUEST_ALREADY_PENDING: "You already have a request waiting for review.",
  REQUEST_NOT_PENDING: "That request is no longer open.",
};
export const messageForAccessRequestError = (err: AccessRequestError) => MESSAGES[err.code];

export interface AccessRequestRepository {
  submit(memberId: string, fields: { contact: string; purpose: string; duration: string }): Promise<{ requestId: string; state: AccessRequestState; submittedAt: string }>;
  withdraw(memberId: string, requestId: string): Promise<void>;
  decide(deciderId: string, requestId: string, decision: AccessDecision, reason: string | null): Promise<{ requestId: string; state: AccessRequestState; decidedAt: string }>;
  /** The member's most recent request, or null. */
  latestFor(memberId: string): Promise<AccessRequest | null>;
  list(view: ReviewView): Promise<ReviewedRequest[]>;
}

// ---- the service: shape checks, then the repository -------------------------------------------------------------------------

const clean = (value: unknown) => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "");
const between = (text: string, min: number, max: number) => text.length >= min && text.length <= max;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refuse = (code: AccessRequestError["code"]) => new AccessRequestError(code, MESSAGES[code]);

export async function submitAccessRequest(repo: AccessRequestRepository, memberId: string, body: Record<string, unknown>) {
  const contact = clean(body.contact);
  const purpose = clean(body.purpose);
  const duration = clean(body.duration);
  if (!between(contact, 3, 120) || !between(purpose, 20, 500) || !between(duration, 2, 80)) throw refuse("INVALID_REQUEST");
  return repo.submit(memberId, { contact, purpose, duration });
}

export async function withdrawAccessRequest(repo: AccessRequestRepository, memberId: string, requestId: string) {
  if (!UUID.test(requestId)) throw refuse("REQUEST_NOT_FOUND");
  return repo.withdraw(memberId, requestId);
}

export async function decideAccessRequest(repo: AccessRequestRepository, deciderId: string, requestId: string, decision: unknown, reason: unknown) {
  if (decision !== "APPROVE" && decision !== "REJECT") throw refuse("INVALID_DECISION");
  if (!UUID.test(requestId)) throw refuse("REQUEST_NOT_FOUND");
  const text = clean(reason);
  if (decision === "REJECT" && !text) throw refuse("REASON_REQUIRED");
  if (text.length > 500) throw refuse("REASON_REQUIRED");
  return repo.decide(deciderId, requestId, decision, text || null);
}

export const parseReviewView = (value: string | null): ReviewView => (value === "HISTORY" ? "HISTORY" : "PENDING");

// ---- in-memory repository (tests) -------------------------------------------------------------------------------------------

interface Row extends AccessRequest {
  memberId: string;
}

/** The same rules as the SQL functions, for the behavioural tests. */
export class InMemoryAccessRequestRepository implements AccessRequestRepository {
  rows: Row[] = [];
  /** member id -> display name, and the authority each member holds. */
  names = new Map<string, string>();
  authority = new Map<string, Set<string>>();
  private seq = 0;
  private clock = 0;

  private hasGovernance = (id: string) => this.authority.get(id)?.has("PRODUCT_GOVERNANCE") ?? false;
  private now = () => new Date(Date.UTC(2026, 11, 15, 12, 0, this.clock++)).toISOString();

  async submit(memberId: string, fields: { contact: string; purpose: string; duration: string }) {
    if ((this.authority.get(memberId)?.size ?? 0) > 0) throw refuse("ALREADY_HAS_AUTHORITY");
    if (this.rows.some((row) => row.memberId === memberId && row.state === "PENDING")) throw refuse("REQUEST_ALREADY_PENDING");
    const row: Row = {
      memberId,
      requestId: `00000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`,
      state: "PENDING",
      contact: fields.contact,
      purpose: fields.purpose,
      duration: fields.duration,
      submittedAt: this.now(),
      decidedAt: null,
      decisionReason: null,
    };
    this.rows.push(row);
    return { requestId: row.requestId, state: row.state, submittedAt: row.submittedAt };
  }

  async withdraw(memberId: string, requestId: string) {
    const row = this.rows.find((r) => r.requestId === requestId && r.memberId === memberId);
    if (!row) throw refuse("REQUEST_NOT_FOUND");
    if (row.state !== "PENDING") throw refuse("REQUEST_NOT_PENDING");
    row.state = "WITHDRAWN";
  }

  async decide(deciderId: string, requestId: string, decision: AccessDecision, reason: string | null) {
    if (!this.hasGovernance(deciderId)) throw refuse("GOVERNANCE_AUTHORITY_REQUIRED");
    const row = this.rows.find((r) => r.requestId === requestId);
    if (!row) throw refuse("REQUEST_NOT_FOUND");
    if (row.memberId === deciderId) throw refuse("SELF_REVIEW_FORBIDDEN");
    if (row.state !== "PENDING") throw refuse("REQUEST_NOT_PENDING");
    if (decision === "APPROVE") {
      const held = this.authority.get(row.memberId) ?? new Set<string>();
      held.add("OPERATIONAL");
      this.authority.set(row.memberId, held);
    }
    row.state = decision === "APPROVE" ? "APPROVED" : "REJECTED";
    row.decidedAt = this.now();
    row.decisionReason = reason;
    return { requestId, state: row.state, decidedAt: row.decidedAt };
  }

  async latestFor(memberId: string) {
    const mine = this.rows.filter((r) => r.memberId === memberId);
    const row = mine[mine.length - 1];
    return row ? this.view(row) : null;
  }

  async list(view: ReviewView) {
    return this.rows
      .filter((r) => (view === "PENDING" ? r.state === "PENDING" : r.state !== "PENDING"))
      .map((r) => ({ ...this.view(r), applicantDisplayName: this.names.get(r.memberId) ?? "" }));
  }

  private view(row: Row): AccessRequest {
    const { memberId: _member, ...request } = row;
    return request;
  }
}

// ---- Supabase repository ----------------------------------------------------------------------------------------------------

type Columns = {
  request_id: string;
  state: AccessRequestState;
  contact: string;
  purpose: string;
  duration_text: string;
  submitted_at: string;
  decided_at: string | null;
  decision_reason: string | null;
};
const COLUMNS = "request_id, state, contact, purpose, duration_text, submitted_at, decided_at, decision_reason";
const toRequest = (row: Columns): AccessRequest => ({
  requestId: row.request_id,
  state: row.state,
  contact: row.contact,
  purpose: row.purpose,
  duration: row.duration_text,
  submittedAt: row.submitted_at,
  decidedAt: row.decided_at,
  decisionReason: row.decision_reason,
});

function translate(error: { code?: string; message?: string }): Error {
  if (error.code === "P0001" && typeof error.message === "string") {
    const named = (Object.keys(STATUS) as AccessRequestError["code"][]).find((code) => error.message!.includes(code + ":") || error.message!.startsWith(code));
    if (named) return refuse(named);
    if (error.message.includes("INVALID_ADMIN_ACCESS_REQUEST")) return refuse("INVALID_REQUEST");
  }
  // The one-open-request index, if two submissions race past the check.
  if (error.code === "23505") return refuse("REQUEST_ALREADY_PENDING");
  return Object.assign(new Error("ADMIN_ACCESS_REQUEST_FAILED"), { code: error.code });
}

export class SupabaseAccessRequestRepository implements AccessRequestRepository {
  private client: SupabaseClient;
  constructor(url: string, serviceKey: string) {
    // no-store: who may do what is read live, never from Next's data cache.
    this.client = createClient(url, serviceKey, {
      auth: { persistSession: false },
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit) },
    });
  }

  private async call(name: string, args: Record<string, unknown>) {
    const { data, error } = await this.client.rpc(name, args);
    if (error) throw translate(error);
    return (Array.isArray(data) ? data[0] : data) as Record<string, string>;
  }

  async submit(memberId: string, fields: { contact: string; purpose: string; duration: string }) {
    const row = await this.call("submit_admin_access_request_atomically", {
      p_gaming_member_id: memberId,
      p_contact: fields.contact,
      p_purpose: fields.purpose,
      p_duration: fields.duration,
    });
    return { requestId: row.request_id, state: row.state as AccessRequestState, submittedAt: row.submitted_at };
  }

  async withdraw(memberId: string, requestId: string) {
    await this.call("withdraw_admin_access_request_atomically", { p_gaming_member_id: memberId, p_request_id: requestId });
  }

  async decide(deciderId: string, requestId: string, decision: AccessDecision, reason: string | null) {
    const row = await this.call("decide_admin_access_request_atomically", {
      p_deciding_gaming_member_id: deciderId,
      p_request_id: requestId,
      p_decision: decision,
      p_reason: reason,
    });
    return { requestId: row.request_id, state: row.state as AccessRequestState, decidedAt: row.decided_at };
  }

  async latestFor(memberId: string) {
    const { data, error } = await this.client
      .from("gaming_admin_access_requests")
      .select(COLUMNS)
      .eq("gaming_member_id", memberId)
      .order("submitted_at", { ascending: false })
      .limit(1);
    if (error) throw translate(error);
    const row = (data ?? [])[0] as Columns | undefined;
    return row ? toRequest(row) : null;
  }

  async list(view: ReviewView) {
    let query = this.client.from("gaming_admin_access_requests").select(COLUMNS + ", gaming_member_id").order("submitted_at", { ascending: false }).limit(200);
    query = view === "PENDING" ? query.eq("state", "PENDING") : query.neq("state", "PENDING");
    const { data, error } = await query;
    if (error) throw translate(error);
    const rows = (data ?? []) as unknown as Array<Columns & { gaming_member_id: string }>;
    const names = new Map<string, string>();
    const ids = [...new Set(rows.map((row) => row.gaming_member_id))];
    if (ids.length) {
      const members = await this.client.from("gaming_members").select("gaming_member_id, display_name").in("gaming_member_id", ids);
      if (members.error) throw translate(members.error);
      for (const member of members.data ?? []) names.set(member.gaming_member_id, member.display_name ?? "");
    }
    return rows.map((row) => ({ ...toRequest(row), applicantDisplayName: names.get(row.gaming_member_id) ?? "" }));
  }
}
