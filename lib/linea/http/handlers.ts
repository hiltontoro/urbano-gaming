import { playerOrRefusal, type ResolvePlayer } from "../../gaming/playerAccount";
import type { LineaService } from "../service";
import { LineaError, type LineaErrorCode } from "../types";

/**
 * The HTTP face of the line games. Transport only: the routes under
 * app/api/linea are one-line wrappers.
 *
 * Create and join need a signed-in account (lib/gaming/playerAccount.ts), which plays
 * under its own name. After that, the caller is whoever holds the token in
 * the X-Linea-Token header; it never travels in a URL. The same account can move
 * its seat to another phone or browser (…/seat).
 */

export const LINEA_TOKEN_HEADER = "x-linea-token";

export interface LineaHttpEnv {
  service: LineaService;
  /** The account behind create and join. */
  player: ResolvePlayer;
  logError?: (message: string, error: unknown) => void;
}

const ERROR_STATUS: Record<LineaErrorCode, number> = {
  INVALID_NAME: 400,
  INVALID_GAME: 400,
  INVALID_CELL: 400,
  INVALID_TOKEN: 401,
  ROOM_NOT_FOUND: 404,
  PLAYER_NOT_FOUND: 404,
  SEAT_NOT_FOUND: 404,
  NAME_TAKEN: 409,
  ROOM_CLOSED: 409,
  ROOM_FULL: 409,
  NOT_READY: 409,
  STALE_MATCH: 409,
  MATCH_IN_PROGRESS: 409,
  NOT_PLAYING: 409,
  NOT_YOUR_TURN: 409,
  CELL_TAKEN: 409,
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

async function answer(env: LineaHttpEnv, operation: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof LineaError) return jsonResponse({ error: err.code }, ERROR_STATUS[err.code]);
    (env.logError ?? ((message, error) => console.error(message, error)))(`${operation} failed`, err);
    return jsonResponse({ error: "UNEXPECTED" }, 500);
  }
}

async function withBody(
  env: LineaHttpEnv,
  operation: string,
  request: Request,
  run: (body: Record<string, unknown>) => Promise<Response>
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return jsonResponse({ error: "INVALID_BODY" }, 400);
  return answer(env, operation, () => run(body));
}

const tokenOf = (request: Request) => request.headers.get(LINEA_TOKEN_HEADER);

/** POST /api/linea/rooms { game }, signed in */
export async function createLineaRoom(env: LineaHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "CREATE_LINEA_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.createRoom({ displayName: player.displayName, game: body.game });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/** GET /api/linea/rooms/[code] */
export async function previewLineaRoom(env: LineaHttpEnv, roomCode: string): Promise<Response> {
  return answer(env, "PREVIEW_LINEA_ROOM", async () => jsonResponse(await env.service.preview(roomCode), 200));
}

/** POST /api/linea/rooms/[code]/join, signed in */
export async function joinLineaRoom(env: LineaHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "JOIN_LINEA_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.joinRoom({ roomCode, displayName: player.displayName });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/**
 * POST /api/linea/rooms/[code]/seat, signed in: the seat this account holds in that room.
 *   {}             -> { seat: { side } }, or { seat: null }. Only reads.
 *   { take: true } -> { token, side, state }: the seat gets a new token and the old one stops working.
 */
export async function lineaRoomSeat(env: LineaHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "LINEA_ROOM_SEAT", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    // An older account whose name another account may carry too: that name proves nothing about a seat.
    const who = { roomCode, displayName: player.nameMayBeShared ? null : player.displayName };
    if (body.take !== true) return jsonResponse({ seat: await env.service.findSeat(who) }, 200);
    const entry = await env.service.takeSeat(who);
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 200);
  });
}

/** GET /api/linea/room */
export async function readLineaRoom(env: LineaHttpEnv, request: Request): Promise<Response> {
  return answer(env, "READ_LINEA_ROOM", async () =>
    jsonResponse({ state: await env.service.read(tokenOf(request)) }, 200)
  );
}

/** POST /api/linea/room/move { matchNumber, row?, col } */
export async function playLineaMove(env: LineaHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "PLAY_LINEA_MOVE", request, async (body) =>
    jsonResponse(
      { state: await env.service.move(tokenOf(request), { matchNumber: body.matchNumber, row: body.row, col: body.col }) },
      200
    )
  );
}

/** POST /api/linea/room/rematch { matchNumber } */
export async function requestLineaRematch(env: LineaHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "REQUEST_LINEA_REMATCH", request, async (body) =>
    jsonResponse({ state: await env.service.rematch(tokenOf(request), { matchNumber: body.matchNumber }) }, 200)
  );
}
