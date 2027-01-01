import { playerOrRefusal, type ResolvePlayer } from "../../gaming/playerAccount";
import type { ChessService } from "../service";
import { ChessError, type ChessErrorCode } from "../types";

/**
 * The HTTP face of chess. Transport only: the routes under app/api/chess are
 * one-line wrappers.
 *
 * Create and join need a signed-in account (lib/gaming/playerAccount.ts), which plays
 * under its own name. After that, the caller is whoever holds the token in
 * the X-Chess-Token header; it never travels in a URL. The same account can move
 * its seat to another phone or browser (…/seat).
 */

export const CHESS_TOKEN_HEADER = "x-chess-token";

export interface ChessHttpEnv {
  service: ChessService;
  /** The account behind create, join and the seat. */
  player: ResolvePlayer;
  logError?: (message: string, error: unknown) => void;
}

const ERROR_STATUS: Record<ChessErrorCode, number> = {
  INVALID_NAME: 400,
  INVALID_CLOCK: 400,
  INVALID_DRAW_ACTION: 400,
  INVALID_TOKEN: 401,
  ROOM_NOT_FOUND: 404,
  PLAYER_NOT_FOUND: 404,
  SEAT_NOT_FOUND: 404,
  NAME_TAKEN: 409,
  ROOM_CLOSED: 409,
  ROOM_FULL: 409,
  NOT_READY: 409,
  STALE_MATCH: 409,
  STALE_POSITION: 409,
  MATCH_IN_PROGRESS: 409,
  NOT_PLAYING: 409,
  NOT_YOUR_TURN: 409,
  ILLEGAL_MOVE: 409,
  NO_DRAW_OFFER: 409,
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

async function answer(env: ChessHttpEnv, operation: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ChessError) return jsonResponse({ error: err.code }, ERROR_STATUS[err.code]);
    (env.logError ?? ((message, error) => console.error(message, error)))(`${operation} failed`, err);
    return jsonResponse({ error: "UNEXPECTED" }, 500);
  }
}

async function withBody(
  env: ChessHttpEnv,
  operation: string,
  request: Request,
  run: (body: Record<string, unknown>) => Promise<Response>
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return jsonResponse({ error: "INVALID_BODY" }, 400);
  return answer(env, operation, () => run(body));
}

const tokenOf = (request: Request) => request.headers.get(CHESS_TOKEN_HEADER);

/** POST /api/chess/rooms { minutes }, signed in */
export async function createChessRoom(env: ChessHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "CREATE_CHESS_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.createRoom({ displayName: player.displayName, minutes: body.minutes });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/** GET /api/chess/rooms/[code] */
export async function previewChessRoom(env: ChessHttpEnv, roomCode: string): Promise<Response> {
  return answer(env, "PREVIEW_CHESS_ROOM", async () => jsonResponse(await env.service.preview(roomCode), 200));
}

/** POST /api/chess/rooms/[code]/join, signed in */
export async function joinChessRoom(env: ChessHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "JOIN_CHESS_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.joinRoom({ roomCode, displayName: player.displayName });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/**
 * POST /api/chess/rooms/[code]/seat, signed in: the seat this account holds in that room.
 *   {}             -> { seat: { side } }, or { seat: null }. Only reads.
 *   { take: true } -> { token, side, state }: the seat gets a new token and the old one stops working.
 * A POST even to ask: Next 14 keeps the database answers of a route that exports only GET.
 */
export async function chessRoomSeat(env: ChessHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "CHESS_ROOM_SEAT", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    // An older account whose name another account may carry too: that name proves nothing about a seat.
    const who = { roomCode, displayName: player.nameMayBeShared ? null : player.displayName };
    if (body.take !== true) return jsonResponse({ seat: await env.service.findSeat(who) }, 200);
    const entry = await env.service.takeSeat(who);
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 200);
  });
}

/** GET /api/chess/room */
export async function readChessRoom(env: ChessHttpEnv, request: Request): Promise<Response> {
  return answer(env, "READ_CHESS_ROOM", async () =>
    jsonResponse({ state: await env.service.read(tokenOf(request)) }, 200)
  );
}

/** POST /api/chess/room/move { matchNumber, from, to, promotion? } */
export async function playChessMove(env: ChessHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "PLAY_CHESS_MOVE", request, async (body) => {
    const move = { matchNumber: body.matchNumber, from: body.from, to: body.to, promotion: body.promotion };
    return jsonResponse({ state: await env.service.move(tokenOf(request), move) }, 200);
  });
}

/** POST /api/chess/room/resign { matchNumber } */
export async function resignChessMatch(env: ChessHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "RESIGN_CHESS_MATCH", request, async (body) =>
    jsonResponse({ state: await env.service.resign(tokenOf(request), { matchNumber: body.matchNumber }) }, 200)
  );
}

/** POST /api/chess/room/draw { matchNumber, action: "OFFER" | "ACCEPT" | "DECLINE" } */
export async function answerChessDraw(env: ChessHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "ANSWER_CHESS_DRAW", request, async (body) =>
    jsonResponse(
      { state: await env.service.draw(tokenOf(request), { matchNumber: body.matchNumber, action: body.action }) },
      200
    )
  );
}

/** POST /api/chess/room/rematch { matchNumber } */
export async function requestChessRematch(env: ChessHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "REQUEST_CHESS_REMATCH", request, async (body) =>
    jsonResponse({ state: await env.service.rematch(tokenOf(request), { matchNumber: body.matchNumber }) }, 200)
  );
}
