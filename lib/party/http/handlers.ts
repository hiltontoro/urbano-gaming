import { PapelitosError } from "../../papelitos/types";
import { MatchVersionConflictError } from "../db/partyRepository";
import { PartyRoomError, type PartyRoomErrorCode } from "../partyRoom";
import { PartyService, PartyServiceError } from "../service/partyService";

/**
 * The HTTP face of the Party Room (S3). Transport only: read the request, call
 * the service, turn a typed failure into a status and a stable code the
 * screens can translate. The routes under app/api/party are one-line wrappers,
 * so all of this is testable without a server.
 *
 * Two different credentials, never mixed:
 *  - Authorization: Bearer <URBANO account token>, only when creating or
 *    joining, to link the seat to an account (same rules as joining a Session);
 *  - X-Party-Token: the member token the room handed out, on everything else.
 */

export const PARTY_TOKEN_HEADER = "x-party-token";

/** Who the caller is as an URBANO account. A guest is not an error. */
export type AccountState =
  | { status: "guest" }
  | { status: "invalid_token" }
  | { status: "profile_incomplete" }
  | { status: "authenticated"; accountId: string; displayName: string };

export interface PartyHttpEnv {
  service: PartyService;
  resolveAccount(authorizationHeader: string | null): Promise<AccountState>;
  logError?: (message: string, error: unknown) => void;
}

const ROOM_ERROR_STATUS: Record<PartyRoomErrorCode, number> = {
  INVALID_NAME: 400,
  INVALID_MATCH_STATE: 400,
  NOT_HOST: 403,
  UNKNOWN_MEMBER: 404,
  ROOM_NOT_FOUND: 404,
  MATCH_NOT_FOUND: 404,
  NAME_TAKEN: 409,
  ROOM_CLOSED: 409,
  MATCH_IN_PROGRESS: 409,
  MATCH_ACTIVE: 409,
  MATCH_CLOSED: 409,
};

export function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

const fail = (code: string, status: number) => jsonResponse({ error: code }, status);

export function errorResponse(env: PartyHttpEnv, operation: string, err: unknown): Response {
  if (err instanceof PartyServiceError) {
    return fail(err.code, err.code === "INVALID_TOKEN" ? 401 : 503);
  }
  if (err instanceof PartyRoomError) return fail(err.code, ROOM_ERROR_STATUS[err.code]);
  if (err instanceof MatchVersionConflictError) return fail("MATCH_CHANGED", 409);
  if (err instanceof PapelitosError) return fail(err.code, 409);
  (env.logError ?? ((message, error) => console.error(message, error)))(`${operation} failed`, err);
  return fail("UNEXPECTED", 500);
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The account behind a create or join, or the response that refuses it. */
async function accountFor(
  env: PartyHttpEnv,
  request: Request,
  bodyName: unknown
): Promise<{ accountId: string | null; displayName: unknown } | Response> {
  const state = await env.resolveAccount(request.headers.get("authorization"));
  if (state.status === "invalid_token") return fail("INVALID_ACCOUNT_TOKEN", 401);
  if (state.status === "profile_incomplete") return fail("PROFILE_INCOMPLETE", 403);
  if (state.status === "guest") return { accountId: null, displayName: bodyName };
  const chosen = typeof bodyName === "string" && bodyName.trim().length > 0 ? bodyName : state.displayName;
  return { accountId: state.accountId, displayName: chosen };
}

/** POST /api/party/rooms */
export async function createRoom(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const who = await accountFor(env, request, body.displayName);
    if (who instanceof Response) return who;
    const entry = await env.service.createRoom(who);
    return jsonResponse({ memberId: entry.memberId, token: entry.token, room: entry.view }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_PARTY_ROOM", err);
  }
}

/** POST /api/party/rooms/[code]/join */
export async function joinRoom(env: PartyHttpEnv, request: Request, roomCode: string): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const who = await accountFor(env, request, body.displayName);
    if (who instanceof Response) return who;
    const entry = await env.service.joinRoom({ roomCode, ...who });
    return jsonResponse(
      { memberId: entry.memberId, token: entry.token, outcome: entry.outcome, room: entry.view },
      201
    );
  } catch (err) {
    return errorResponse(env, "JOIN_PARTY_ROOM", err);
  }
}

/** GET /api/party/room */
export async function readRoom(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ room: await env.service.getRoom(request.headers.get(PARTY_TOKEN_HEADER)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_PARTY_ROOM", err);
  }
}

/** DELETE /api/party/room: the host ends the session; everything is erased. */
export async function endSession(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse(await env.service.endSession(request.headers.get(PARTY_TOKEN_HEADER)), 200);
  } catch (err) {
    return errorResponse(env, "END_PARTY_SESSION", err);
  }
}

/** DELETE /api/party/room/members/[memberId] */
export async function removeMember(env: PartyHttpEnv, request: Request, memberId: string): Promise<Response> {
  try {
    const token = request.headers.get(PARTY_TOKEN_HEADER);
    return jsonResponse({ room: await env.service.removeMember(token, memberId) }, 200);
  } catch (err) {
    return errorResponse(env, "REMOVE_PARTY_MEMBER", err);
  }
}

/** POST /api/party/room/host { memberId } */
export async function transferHost(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body || typeof body.memberId !== "string") return fail("INVALID_BODY", 400);
  try {
    const token = request.headers.get(PARTY_TOKEN_HEADER);
    return jsonResponse({ room: await env.service.transferHost(token, body.memberId) }, 200);
  } catch (err) {
    return errorResponse(env, "TRANSFER_PARTY_HOST", err);
  }
}
