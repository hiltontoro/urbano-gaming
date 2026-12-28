import { playerOrRefusal, type ResolvePlayer } from "../../gaming/playerAccount";
import type { DuelService } from "../service";
import { DuelError, type DuelErrorCode } from "../types";

/**
 * The HTTP face of the duel. Transport only: read the request, call the
 * service, turn a typed failure into a status and a stable code the screens can
 * translate. The routes under app/api/duel are one-line wrappers, so all of
 * this is testable without a server.
 *
 * Create and join need a signed-in account (lib/gaming/playerAccount.ts), which plays
 * under its own name. After that, the caller is whoever holds the token in
 * the X-Duel-Token header; it never travels in a URL.
 */

export const DUEL_TOKEN_HEADER = "x-duel-token";

export interface DuelHttpEnv {
  service: DuelService;
  /** The account behind create and join. */
  player: ResolvePlayer;
  logError?: (message: string, error: unknown) => void;
}

const ERROR_STATUS: Record<DuelErrorCode, number> = {
  INVALID_NAME: 400,
  NAME_NOT_ALLOWED: 400,
  INVALID_CATEGORY: 400,
  INVALID_QUESTION_COUNT: 400,
  INVALID_ANSWER: 400,
  INVALID_TOKEN: 401,
  CATEGORY_CHANGED: 409,
  ROOM_NOT_FOUND: 404,
  PLAYER_NOT_FOUND: 404,
  ROUND_NOT_FOUND: 404,
  CATEGORY_UNAVAILABLE: 409,
  NAME_TAKEN: 409,
  ROOM_CLOSED: 409,
  ROOM_FULL: 409,
  NOT_READY: 409,
  MATCH_IN_PROGRESS: 409,
  STALE_MATCH: 409,
  ROUND_NOT_OPEN: 409,
  ROUND_CLOSED: 409,
  ALREADY_ANSWERED: 409,
  NOT_REPORTABLE: 409,
  CODE_ALLOCATION_FAILED: 503,
};

export function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

const fail = (code: string, status: number) => jsonResponse({ error: code }, status);

function errorResponse(env: DuelHttpEnv, operation: string, err: unknown): Response {
  if (err instanceof DuelError) return fail(err.code, ERROR_STATUS[err.code]);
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

const tokenOf = (request: Request) => request.headers.get(DUEL_TOKEN_HEADER);

/** GET /api/duel/categories */
export async function listCategories(env: DuelHttpEnv): Promise<Response> {
  try {
    return jsonResponse({ categories: await env.service.categories() }, 200);
  } catch (err) {
    return errorResponse(env, "LIST_DUEL_CATEGORIES", err);
  }
}

/** POST /api/duel/rooms { category, questionCount? }, signed in */
export async function createDuelRoom(env: DuelHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return fail(player.error, player.status);
    const entry = await env.service.createRoom({
      displayName: player.displayName,
      category: body.category,
      questionCount: body.questionCount,
    });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  } catch (err) {
    return errorResponse(env, "CREATE_DUEL_ROOM", err);
  }
}

/** GET /api/duel/rooms/[code]: no token; challenger, category, number of questions and whether there is room. */
export async function previewDuelRoom(env: DuelHttpEnv, roomCode: string): Promise<Response> {
  try {
    return jsonResponse(await env.service.preview(roomCode), 200);
  } catch (err) {
    return errorResponse(env, "PREVIEW_DUEL_ROOM", err);
  }
}

/** POST /api/duel/rooms/[code]/join, signed in */
export async function joinDuelRoom(env: DuelHttpEnv, request: Request, roomCode: string): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return fail(player.error, player.status);
    const entry = await env.service.joinRoom({ roomCode, displayName: player.displayName });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  } catch (err) {
    return errorResponse(env, "JOIN_DUEL_ROOM", err);
  }
}

/** GET /api/duel/room */
export async function readDuelRoom(env: DuelHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ state: await env.service.read(tokenOf(request)) }, 200);
  } catch (err) {
    return errorResponse(env, "READ_DUEL_ROOM", err);
  }
}

/** POST /api/duel/room/confirm */
export async function confirmDuel(env: DuelHttpEnv, request: Request): Promise<Response> {
  try {
    return jsonResponse({ state: await env.service.confirm(tokenOf(request)) }, 200);
  } catch (err) {
    return errorResponse(env, "CONFIRM_DUEL", err);
  }
}

/** POST /api/duel/room/answer { roundId, answer } */
export async function answerDuelRound(env: DuelHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const state = await env.service.answer(tokenOf(request), { roundId: body.roundId, answer: body.answer });
    return jsonResponse({ state }, 200);
  } catch (err) {
    return errorResponse(env, "ANSWER_DUEL_ROUND", err);
  }
}

/** POST /api/duel/room/rematch { matchNumber, category? } */
export async function requestDuelRematch(env: DuelHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    const state = await env.service.rematch(tokenOf(request), {
      matchNumber: body.matchNumber,
      category: body.category,
    });
    return jsonResponse({ state }, 200);
  } catch (err) {
    return errorResponse(env, "REQUEST_DUEL_REMATCH", err);
  }
}

/** POST /api/duel/room/report { roundId } */
export async function reportDuelQuestion(env: DuelHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return fail("INVALID_BODY", 400);
  try {
    await env.service.report(tokenOf(request), { roundId: body.roundId });
    return jsonResponse({ reported: true }, 200);
  } catch (err) {
    return errorResponse(env, "REPORT_DUEL_QUESTION", err);
  }
}
