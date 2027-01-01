import { playerOrRefusal, type ResolvePlayer } from "../../gaming/playerAccount";
import type { CruzaService } from "../service";
import { CruzaError, type CruzaErrorCode } from "../types";

/**
 * The HTTP face of Cruza. Transport only: the routes under app/api/cruza are
 * one-line wrappers.
 *
 * Create and join need a signed-in account (lib/gaming/playerAccount.ts), which plays
 * under its own name. After that, the caller is whoever holds the token in
 * the X-Cruza-Token header; it never travels in a URL.
 */

export const CRUZA_TOKEN_HEADER = "x-cruza-token";

export interface CruzaHttpEnv {
  service: CruzaService;
  /** The account behind create and join. */
  player: ResolvePlayer;
  logError?: (message: string, error: unknown) => void;
}

const ERROR_STATUS: Record<CruzaErrorCode, number> = {
  INVALID_NAME: 400,
  INVALID_TIME: 400,
  INVALID_LETTERS: 400,
  INVALID_TOKEN: 401,
  ROOM_NOT_FOUND: 404,
  PLAYER_NOT_FOUND: 404,
  SEAT_NOT_FOUND: 404,
  NAME_TAKEN: 409,
  ROOM_CLOSED: 409,
  ROOM_FULL: 409,
  NOT_READY: 409,
  STALE_MATCH: 409,
  STALE_TURN: 409,
  MATCH_IN_PROGRESS: 409,
  NOT_PLAYING: 409,
  NOT_YOUR_TURN: 409,
  NO_PUZZLES: 503,
  CODE_ALLOCATION_FAILED: 503,
};

export function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function answer(env: CruzaHttpEnv, operation: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof CruzaError) return jsonResponse({ error: err.code }, ERROR_STATUS[err.code]);
    (env.logError ?? ((message, error) => console.error(message, error)))(`${operation} failed`, err);
    return jsonResponse({ error: "UNEXPECTED" }, 500);
  }
}

async function withBody(
  env: CruzaHttpEnv,
  operation: string,
  request: Request,
  run: (body: Record<string, unknown>) => Promise<Response>
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return jsonResponse({ error: "INVALID_BODY" }, 400);
  return answer(env, operation, () => run(body));
}

const tokenOf = (request: Request) => request.headers.get(CRUZA_TOKEN_HEADER);

/** POST /api/cruza/rooms { turnSeconds }, signed in */
export async function createCruzaRoom(env: CruzaHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "CREATE_CRUZA_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.createRoom({ displayName: player.displayName, turnSeconds: body.turnSeconds });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/** GET /api/cruza/rooms/[code] */
export async function previewCruzaRoom(env: CruzaHttpEnv, roomCode: string): Promise<Response> {
  return answer(env, "PREVIEW_CRUZA_ROOM", async () => jsonResponse(await env.service.preview(roomCode), 200));
}

/** POST /api/cruza/rooms/[code]/join, signed in */
export async function joinCruzaRoom(env: CruzaHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "JOIN_CRUZA_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.joinRoom({ roomCode, displayName: player.displayName });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/**
 * POST /api/cruza/rooms/[code]/seat, signed in: the seat this account holds in that room.
 *   {}             -> { seat: { side } }, or { seat: null }. Only reads.
 *   { take: true } -> { token, side, state }: the seat gets a new token and the old one stops working.
 */
export async function cruzaRoomSeat(env: CruzaHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "CRUZA_ROOM_SEAT", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    // An older account whose name another account may carry too: that name proves nothing about a seat.
    const who = { roomCode, displayName: player.nameMayBeShared ? null : player.displayName };
    if (body.take !== true) return jsonResponse({ seat: await env.service.findSeat(who) }, 200);
    const entry = await env.service.takeSeat(who);
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 200);
  });
}

/** GET /api/cruza/room */
export async function readCruzaRoom(env: CruzaHttpEnv, request: Request): Promise<Response> {
  return answer(env, "READ_CRUZA_ROOM", async () =>
    jsonResponse({ state: await env.service.read(tokenOf(request)) }, 200)
  );
}

/** POST /api/cruza/room/play { matchNumber, turnNumber, letters: [{ cell, letter }] } */
export async function playCruzaTurn(env: CruzaHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "PLAY_CRUZA_TURN", request, async (body) => {
    const turn = { matchNumber: body.matchNumber, turnNumber: body.turnNumber, letters: body.letters };
    return jsonResponse({ state: await env.service.play(tokenOf(request), turn) }, 200);
  });
}

/** POST /api/cruza/room/resign { matchNumber } */
export async function resignCruzaMatch(env: CruzaHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "RESIGN_CRUZA_MATCH", request, async (body) =>
    jsonResponse({ state: await env.service.resign(tokenOf(request), { matchNumber: body.matchNumber }) }, 200)
  );
}

/** POST /api/cruza/room/rematch { matchNumber } */
export async function requestCruzaRematch(env: CruzaHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "REQUEST_CRUZA_REMATCH", request, async (body) =>
    jsonResponse({ state: await env.service.rematch(tokenOf(request), { matchNumber: body.matchNumber }) }, 200)
  );
}
