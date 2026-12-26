import type { ConfesionesView } from "../../confesiones/projection";
import { ConfesionesError, type ConfesionesErrorCode } from "../../confesiones/types";
import type { ImpostorView } from "../../impostor/projection";
import { ImpostorError, type ImpostorErrorCode } from "../../impostor/types";
import type { PizarrazoView } from "../../pizarrazo/projection";
import type { PuraPajaView } from "../../purapaja/projection";
import { PuraPajaError, type PuraPajaErrorCode } from "../../purapaja/types";
import type { SumazoView } from "../../sumazo/projection";
import { SumazoError, type SumazoErrorCode } from "../../sumazo/types";
import { PizarrazoError, type PizarrazoErrorCode } from "../../pizarrazo/types";
import type { MatchView } from "../../papelitos/projection";
import { PapelitosError, type PapelitosErrorCode } from "../../papelitos/types";
import { MatchVersionConflictError } from "../db/partyRepository";
import { PartyRoomError, type PartyRoomErrorCode } from "../partyRoom";
import type { ImpostorService } from "../service/impostorService";
import type { ConfesionesService } from "../service/confesionesService";
import type { PizarrazoService } from "../service/pizarrazoService";
import type { PuraPajaService } from "../service/puraPajaService";
import type { SumazoService } from "../service/sumazoService";
import type { PapelitosService } from "../service/papelitosService";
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
 * The one exception is claiming a seat (PR-6), where the caller's only
 * credential is the one-time code, sent in the body and never in a URL.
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
  papelitos: PapelitosService;
  impostor: ImpostorService;
  pizarrazo: PizarrazoService;
  confesiones: ConfesionesService;
  puraPaja: PuraPajaService;
  sumazo: SumazoService;
  resolveAccount(authorizationHeader: string | null): Promise<AccountState>;
  logError?: (message: string, error: unknown) => void;
}

const ROOM_ERROR_STATUS: Record<PartyRoomErrorCode, number> = {
  INVALID_NAME: 400,
  NAME_NOT_ALLOWED: 400,
  INVALID_MATCH_STATE: 400,
  NOT_HOST: 403,
  UNKNOWN_MEMBER: 404,
  ROOM_NOT_FOUND: 404,
  MATCH_NOT_FOUND: 404,
  NAME_TAKEN: 409,
  ROOM_FULL: 409,
  ROOM_CLOSED: 409,
  MATCH_IN_PROGRESS: 409,
  MATCH_ACTIVE: 409,
  MATCH_CLOSED: 409,
  RECOVERY_INVALID: 404,
};

// Anything not listed is a conflict with the state of the game: 409.
const GAME_ERROR_STATUS: Partial<Record<PapelitosErrorCode, number>> = {
  INVALID_CONFIG: 400,
  INVALID_NAME: 400,
  INVALID_SLIP: 400,
  WRONG_SLIP_COUNT: 400,
  DUPLICATE_OWN_SLIP: 400,
  INVALID_TEAMS: 400,
  NAME_NOT_ALLOWED: 400,
  NOT_HOST: 403,
  NOT_YOUR_TURN: 403,
  NOT_A_PLAYER: 403,
};

// Anything not listed is a conflict with the state of the game: 409.
const IMPOSTOR_ERROR_STATUS: Partial<Record<ImpostorErrorCode, number>> = {
  INVALID_PLAYERS: 400,
  INVALID_CONFIG: 400,
  INVALID_VOTE: 400,
  INVALID_GUESS: 400,
  NOT_HOST: 403,
  NOT_A_PLAYER: 403,
  PLAYER_OUT: 403,
  NOT_YOUR_GUESS: 403,
};

const PIZARRAZO_ERROR_STATUS: Partial<Record<PizarrazoErrorCode, number>> = {
  INVALID_TEAMS: 400,
  INVALID_CONFIG: 400,
  NOT_HOST: 403,
  NOT_YOUR_TURN: 403,
};

// Anything not listed is a conflict with the state of the game: 409.
const CONFESIONES_ERROR_STATUS: Partial<Record<ConfesionesErrorCode, number>> = {
  INVALID_PLAYERS: 400,
  INVALID_CONFIG: 400,
  INVALID_ANSWER: 400,
  NOT_HOST: 403,
  NOT_A_PLAYER: 403,
  PLAYER_OUT: 403,
};

const PURA_PAJA_ERROR_STATUS: Partial<Record<PuraPajaErrorCode, number>> = {
  INVALID_PLAYERS: 400,
  INVALID_STATEMENT: 400,
  REPEATED_STATEMENT: 400,
  INVALID_VOTE: 400,
  NOT_HOST: 403,
  NOT_A_PLAYER: 403,
  OWN_TURN: 403,
};

// Anything not listed is a conflict with the state of the game: 409.
const SUMAZO_ERROR_STATUS: Partial<Record<SumazoErrorCode, number>> = {
  INVALID_PLAYERS: 400,
  INVALID_MOVE: 400,
  NOT_HOST: 403,
  NOT_A_PLAYER: 403,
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
  if (err instanceof PapelitosError) return fail(err.code, GAME_ERROR_STATUS[err.code] ?? 409);
  if (err instanceof ImpostorError) return fail(err.code, IMPOSTOR_ERROR_STATUS[err.code] ?? 409);
  if (err instanceof PizarrazoError) return fail(err.code, PIZARRAZO_ERROR_STATUS[err.code] ?? 409);
  if (err instanceof ConfesionesError) return fail(err.code, CONFESIONES_ERROR_STATUS[err.code] ?? 409);
  if (err instanceof PuraPajaError) return fail(err.code, PURA_PAJA_ERROR_STATUS[err.code] ?? 409);
  if (err instanceof SumazoError) return fail(err.code, SUMAZO_ERROR_STATUS[err.code] ?? 409);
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
): Promise<{ accountId: string | null; displayName: unknown; accountName?: string } | Response> {
  const state = await env.resolveAccount(request.headers.get("authorization"));
  if (state.status === "invalid_token") return fail("INVALID_ACCOUNT_TOKEN", 401);
  if (state.status === "profile_incomplete") return fail("PROFILE_INCOMPLETE", 403);
  if (state.status === "guest") return { accountId: null, displayName: bodyName };
  const chosen = typeof bodyName === "string" && bodyName.trim().length > 0 ? bodyName : state.displayName;
  return { accountId: state.accountId, displayName: chosen, accountName: state.displayName };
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

/**
 * POST /api/party/rooms/[code]/seat: does the signed-in person already hold a seat there? The page asks before joining,
 * because joining again with the same account moves that seat. A POST although it only reads: Next 14 keeps the database
 * answers of a route that exports only GET.
 */
export async function findSeat(env: PartyHttpEnv, request: Request, roomCode: string): Promise<Response> {
  try {
    const who = await accountFor(env, request, undefined);
    if (who instanceof Response) return who;
    return jsonResponse({ seat: await env.service.findAccountSeat({ roomCode, accountId: who.accountId }) }, 200);
  } catch (err) {
    return errorResponse(env, "FIND_PARTY_SEAT", err);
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

/** POST /api/party/room/members/[memberId]/seat: the host asks for a one-time code (PR-6). */
export async function offerSeatRecovery(env: PartyHttpEnv, request: Request, memberId: string): Promise<Response> {
  try {
    const token = request.headers.get(PARTY_TOKEN_HEADER);
    return jsonResponse(await env.service.offerSeatRecovery(token, memberId), 201);
  } catch (err) {
    return errorResponse(env, "OFFER_SEAT_RECOVERY", err);
  }
}

/** POST /api/party/seats/claim { recoveryCode }: the new device takes the seat over. */
export async function claimSeat(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const entry = await env.service.claimSeat(body.recoveryCode);
    return jsonResponse({ memberId: entry.memberId, token: entry.token, room: entry.view }, 201);
  } catch (err) {
    return errorResponse(env, "CLAIM_PARTY_SEAT", err);
  }
}

/** GET /api/party/match: the room's latest match as this member may see it, or null. */
export async function readMatch(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ match: await env.papelitos.read(request.headers.get(PARTY_TOKEN_HEADER)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_MATCH", err);
  }
}

/** POST /api/party/match { hostPlays?, config? }: the host opens a match. */
export async function createPapelitosMatch(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const token = request.headers.get(PARTY_TOKEN_HEADER);
    const match = await env.papelitos.create(token, { hostPlays: body.hostPlays, config: body.config });
    return jsonResponse({ match }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_MATCH", err);
  }
}

type MatchCommand = (
  service: PapelitosService,
  token: string | null,
  body: Record<string, unknown>
) => Promise<MatchView>;

// A Map, so that a name like "constructor" is an unknown command and nothing else.
const MATCH_COMMANDS = new Map<string, MatchCommand>([
  ["config", (s, t, b) => s.configure(t, b.matchId, b.config)],
  ["join", (s, t, b) => s.join(t, b.matchId)],
  ["remove-player", (s, t, b) => s.removePlayer(t, b.matchId, b.memberId)],
  ["slips", (s, t, b) => s.submitSlips(t, b.matchId, b.slips)],
  ["teams-random", (s, t, b) => s.randomTeams(t, b.matchId, b.teamCount)],
  ["teams-manual", (s, t, b) => s.manualTeams(t, b.matchId, b.teams)],
  ["start", (s, t, b) => s.start(t, b.matchId)],
  ["cancel", (s, t, b) => s.cancel(t, b.matchId)],
  ["turn-start", (s, t, b) => s.startTurn(t, b.matchId, b.turnSeq)],
  ["guessed", (s, t, b) => s.guessed(t, b.matchId, b.slipId)],
  ["foul", (s, t, b) => s.foul(t, b.matchId, b.slipId)],
  ["undo", (s, t, b) => s.undo(t, b.matchId)],
  ["done", (s, t, b) => s.done(t, b.matchId, b.turnSeq)],
  ["skip", (s, t, b) => s.skip(t, b.matchId, b.turnSeq)],
]);

export const MATCH_COMMAND_NAMES: readonly string[] = [...MATCH_COMMANDS.keys()];

/** POST /api/party/match/[command] { matchId, ... }: answers with the caller's new view. */
export async function matchCommand(env: PartyHttpEnv, request: Request, command: string): Promise<Response> {
  const run = MATCH_COMMANDS.get(command);
  if (!run) return fail("UNKNOWN_COMMAND", 404);
  const body = await readBody(request);
  if (!body || typeof body.matchId !== "string") return fail("INVALID_BODY", 400);
  try {
    const match = await run(env.papelitos, request.headers.get(PARTY_TOKEN_HEADER), body);
    return jsonResponse({ match }, 200);
  } catch (err) {
    // Never the request body here: it can carry somebody's secret slips.
    return errorResponse(env, `MATCH_${command.toUpperCase()}`, err);
  }
}

/** GET /api/party/impostor: the room's latest Impostor match as this member may see it, or null. */
export async function readImpostor(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ match: await env.impostor.read(request.headers.get(PARTY_TOKEN_HEADER)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_IMPOSTOR", err);
  }
}

/** POST /api/party/impostor { playerIds?, impostorCount?, categories? }: deals a match. */
export async function createImpostor(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const token = request.headers.get(PARTY_TOKEN_HEADER);
    const match = await env.impostor.create(token, {
      playerIds: body.playerIds,
      impostorCount: body.impostorCount,
      categories: body.categories,
    });
    return jsonResponse({ match }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_IMPOSTOR", err);
  }
}

type ImpostorCommand = (
  service: ImpostorService,
  token: string | null,
  body: Record<string, unknown>
) => Promise<ImpostorView>;

const IMPOSTOR_COMMANDS = new Map<string, ImpostorCommand>([
  ["open-vote", (s, t, b) => s.openVote(t, b.matchId, b.round)],
  ["vote", (s, t, b) => s.vote(t, b.matchId, b.voteSeq, b.targetId)],
  ["close-vote", (s, t, b) => s.closeVote(t, b.matchId, b.voteSeq)],
  ["guess", (s, t, b) => s.guess(t, b.matchId, b.wordId)],
  ["skip-guess", (s, t, b) => s.skipGuess(t, b.matchId)],
  ["cancel", (s, t, b) => s.cancel(t, b.matchId)],
]);

export const IMPOSTOR_COMMAND_NAMES: readonly string[] = [...IMPOSTOR_COMMANDS.keys()];

/** POST /api/party/impostor/[command] { matchId, ... }: answers with the caller's new view. */
export async function impostorCommand(env: PartyHttpEnv, request: Request, command: string): Promise<Response> {
  const run = IMPOSTOR_COMMANDS.get(command);
  if (!run) return fail("UNKNOWN_COMMAND", 404);
  const body = await readBody(request);
  if (!body || typeof body.matchId !== "string") return fail("INVALID_BODY", 400);
  try {
    const match = await run(env.impostor, request.headers.get(PARTY_TOKEN_HEADER), body);
    return jsonResponse({ match }, 200);
  } catch (err) {
    // Never the request body here: it can carry a secret ballot.
    return errorResponse(env, `IMPOSTOR_${command.toUpperCase()}`, err);
  }
}

/** GET /api/party/pizarrazo: the room's latest Pizarrazo match as this member may see it, or null. */
export async function readPizarrazo(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ match: await env.pizarrazo.read(request.headers.get(PARTY_TOKEN_HEADER)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_PIZARRAZO", err);
  }
}

/** POST /api/party/pizarrazo { teams, turnSeconds?, turnsPerTeam? }: starts a match. */
export async function createPizarrazo(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const token = request.headers.get(PARTY_TOKEN_HEADER);
    const match = await env.pizarrazo.create(token, {
      teams: body.teams,
      turnSeconds: body.turnSeconds,
      turnsPerTeam: body.turnsPerTeam,
    });
    return jsonResponse({ match }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_PIZARRAZO", err);
  }
}

type PizarrazoCommand = (
  service: PizarrazoService,
  token: string | null,
  body: Record<string, unknown>
) => Promise<PizarrazoView>;

const PIZARRAZO_COMMANDS = new Map<string, PizarrazoCommand>([
  ["start", (s, t, b) => s.start(t, b.matchId, b.turnSeq)],
  ["guessed", (s, t, b) => s.guessed(t, b.matchId, b.turnSeq, b.wordId)],
  ["undo", (s, t, b) => s.undo(t, b.matchId, b.turnSeq, b.wordId)],
  ["end", (s, t, b) => s.end(t, b.matchId, b.turnSeq)],
  ["cancel", (s, t, b) => s.cancel(t, b.matchId)],
]);

export const PIZARRAZO_COMMAND_NAMES: readonly string[] = [...PIZARRAZO_COMMANDS.keys()];

/** POST /api/party/pizarrazo/[command] { matchId, ... }: answers with the caller's new view. */
export async function pizarrazoCommand(env: PartyHttpEnv, request: Request, command: string): Promise<Response> {
  const run = PIZARRAZO_COMMANDS.get(command);
  if (!run) return fail("UNKNOWN_COMMAND", 404);
  const body = await readBody(request);
  if (!body || typeof body.matchId !== "string") return fail("INVALID_BODY", 400);
  try {
    const match = await run(env.pizarrazo, request.headers.get(PARTY_TOKEN_HEADER), body);
    return jsonResponse({ match }, 200);
  } catch (err) {
    return errorResponse(env, `PIZARRAZO_${command.toUpperCase()}`, err);
  }
}

/** GET /api/party/confesiones: the room's latest Confesiones match as this member may see it, or null. */
export async function readConfesiones(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ match: await env.confesiones.read(request.headers.get(PARTY_TOKEN_HEADER)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_CONFESIONES", err);
  }
}

/** POST /api/party/confesiones { playerIds?, level? }: deals a match. */
export async function createConfesiones(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const token = request.headers.get(PARTY_TOKEN_HEADER);
    const match = await env.confesiones.create(token, { playerIds: body.playerIds, level: body.level });
    return jsonResponse({ match }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_CONFESIONES", err);
  }
}

type ConfesionesCommand = (
  service: ConfesionesService,
  token: string | null,
  body: Record<string, unknown>
) => Promise<ConfesionesView>;

const CONFESIONES_COMMANDS = new Map<string, ConfesionesCommand>([
  ["answer", (s, t, b) => s.answer(t, b.matchId, b.seq, b.answer)],
  ["time-up", (s, t, b) => s.timeUp(t, b.matchId)],
  ["reveal", (s, t, b) => s.reveal(t, b.matchId, b.seq)],
  ["next", (s, t, b) => s.next(t, b.matchId, b.seq, b.level)],
  ["cancel", (s, t, b) => s.cancel(t, b.matchId)],
]);

export const CONFESIONES_COMMAND_NAMES: readonly string[] = [...CONFESIONES_COMMANDS.keys()];

/** POST /api/party/confesiones/[command] { matchId, ... }: answers with the caller's new view. */
export async function confesionesCommand(env: PartyHttpEnv, request: Request, command: string): Promise<Response> {
  const run = CONFESIONES_COMMANDS.get(command);
  if (!run) return fail("UNKNOWN_COMMAND", 404);
  const body = await readBody(request);
  if (!body || typeof body.matchId !== "string") return fail("INVALID_BODY", 400);
  try {
    const match = await run(env.confesiones, request.headers.get(PARTY_TOKEN_HEADER), body);
    return jsonResponse({ match }, 200);
  } catch (err) {
    // Never the request body here: it can carry a secret answer.
    return errorResponse(env, `CONFESIONES_${command.toUpperCase().replace("-", "_")}`, err);
  }
}

// ----- URBANO Pura Paja ------------------------------------------------------

/** GET /api/party/pura-paja: the latest match as the member holding the token may see it, or null. */
export async function readPuraPaja(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ match: await env.puraPaja.read(request.headers.get(PARTY_TOKEN_HEADER)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_PURA_PAJA", err);
  }
}

/** POST /api/party/pura-paja { playerIds? }: deals a match. */
export async function createPuraPaja(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const match = await env.puraPaja.create(request.headers.get(PARTY_TOKEN_HEADER), { playerIds: body.playerIds });
    return jsonResponse({ match }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_PURA_PAJA", err);
  }
}

type PuraPajaCommand = (service: PuraPajaService, token: string | null, body: Record<string, unknown>) => Promise<PuraPajaView>;

const PURA_PAJA_COMMANDS = new Map<string, PuraPajaCommand>([
  ["write", (s, t, b) => s.write(t, b.matchId, { truth1: b.truth1, truth2: b.truth2, lie: b.lie })],
  ["start", (s, t, b) => s.start(t, b.matchId)],
  ["vote", (s, t, b) => s.vote(t, b.matchId, b.seq, b.choice)],
  ["reveal", (s, t, b) => s.reveal(t, b.matchId, b.seq)],
  ["next", (s, t, b) => s.next(t, b.matchId, b.seq)],
  ["skip", (s, t, b) => s.skip(t, b.matchId, b.seq)],
  ["end", (s, t, b) => s.end(t, b.matchId, b.seq)],
  ["cancel", (s, t, b) => s.cancel(t, b.matchId)],
]);

export const PURA_PAJA_COMMAND_NAMES: readonly string[] = [...PURA_PAJA_COMMANDS.keys()];

/** POST /api/party/pura-paja/[command] { matchId, ... }: answers with the caller's new view. */
export async function puraPajaCommand(env: PartyHttpEnv, request: Request, command: string): Promise<Response> {
  const run = PURA_PAJA_COMMANDS.get(command);
  if (!run) return fail("UNKNOWN_COMMAND", 404);
  const body = await readBody(request);
  if (!body || typeof body.matchId !== "string") return fail("INVALID_BODY", 400);
  try {
    const match = await run(env.puraPaja, request.headers.get(PARTY_TOKEN_HEADER), body);
    return jsonResponse({ match }, 200);
  } catch (err) {
    // Never the request body here: it can carry what somebody wrote, or a secret vote.
    return errorResponse(env, `PURA_PAJA_${command.toUpperCase()}`, err);
  }
}

// ----- URBANO Sumazo ---------------------------------------------------------

/** GET /api/party/sumazo: the latest match as the member holding the token may see it, or null. */
export async function readSumazo(env: PartyHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ match: await env.sumazo.read(request.headers.get(PARTY_TOKEN_HEADER)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_SUMAZO", err);
  }
}

/** POST /api/party/sumazo { playerIds? }: deals a match and opens its first round. */
export async function createSumazo(env: PartyHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const match = await env.sumazo.create(request.headers.get(PARTY_TOKEN_HEADER), { playerIds: body.playerIds });
    return jsonResponse({ match }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_SUMAZO", err);
  }
}

type SumazoCommand = (service: SumazoService, token: string | null, body: Record<string, unknown>) => Promise<SumazoView>;

const SUMAZO_COMMANDS = new Map<string, SumazoCommand>([
  ["play", (s, t, b) => s.play(t, b.matchId, b.round, b.moves)],
  ["next", (s, t, b) => s.next(t, b.matchId, b.round)],
  ["end", (s, t, b) => s.end(t, b.matchId, b.round)],
  ["cancel", (s, t, b) => s.cancel(t, b.matchId)],
]);

export const SUMAZO_COMMAND_NAMES: readonly string[] = [...SUMAZO_COMMANDS.keys()];

/** POST /api/party/sumazo/[command] { matchId, ... }: answers with the caller's new view. */
export async function sumazoCommand(env: PartyHttpEnv, request: Request, command: string): Promise<Response> {
  const run = SUMAZO_COMMANDS.get(command);
  if (!run) return fail("UNKNOWN_COMMAND", 404);
  const body = await readBody(request);
  if (!body || typeof body.matchId !== "string") return fail("INVALID_BODY", 400);
  try {
    const match = await run(env.sumazo, request.headers.get(PARTY_TOKEN_HEADER), body);
    return jsonResponse({ match }, 200);
  } catch (err) {
    return errorResponse(env, `SUMAZO_${command.toUpperCase()}`, err);
  }
}
