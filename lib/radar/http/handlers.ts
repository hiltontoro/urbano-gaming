import { playerOrRefusal, type ResolvePlayer } from "../../gaming/playerAccount";
import type { RadarService } from "../service";
import { RadarError, type RadarErrorCode } from "../types";

/**
 * The HTTP face of Radar. Transport only, as in the duel: the routes under
 * app/api/radar are one-line wrappers, so all of this is testable without a
 * server.
 *
 * Create and join need a signed-in account (lib/gaming/playerAccount.ts), which plays
 * under its own name. After that, the caller is whoever holds the token in
 * the X-Radar-Token header; it never travels in a URL.
 */

export const RADAR_TOKEN_HEADER = "x-radar-token";

export interface RadarHttpEnv {
  service: RadarService;
  /** The account behind create and join. */
  player: ResolvePlayer;
  logError?: (message: string, error: unknown) => void;
}

const ERROR_STATUS: Record<RadarErrorCode, number> = {
  INVALID_NAME: 400,
  INVALID_SETUP: 400,
  INVALID_CELL: 400,
  INVALID_TOKEN: 401,
  ROOM_NOT_FOUND: 404,
  PLAYER_NOT_FOUND: 404,
  SEAT_NOT_FOUND: 404,
  NAME_TAKEN: 409,
  ROOM_CLOSED: 409,
  ROOM_FULL: 409,
  NOT_READY: 409,
  SETUP_ALREADY_COMMITTED: 409,
  STALE_MATCH: 409,
  MATCH_IN_PROGRESS: 409,
  NOT_PLAYING: 409,
  NOT_YOUR_TURN: 409,
  ALREADY_FIRED: 409,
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

async function answer(env: RadarHttpEnv, operation: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof RadarError) return jsonResponse({ error: err.code }, ERROR_STATUS[err.code]);
    (env.logError ?? ((message, error) => console.error(message, error)))(`${operation} failed`, err);
    return jsonResponse({ error: "UNEXPECTED" }, 500);
  }
}

async function withBody(
  env: RadarHttpEnv,
  operation: string,
  request: Request,
  run: (body: Record<string, unknown>) => Promise<Response>
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return jsonResponse({ error: "INVALID_BODY" }, 400);
  return answer(env, operation, () => run(body));
}

const tokenOf = (request: Request) => request.headers.get(RADAR_TOKEN_HEADER);

/** POST /api/radar/rooms, signed in */
export async function createRadarRoom(env: RadarHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "CREATE_RADAR_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.createRoom({ displayName: player.displayName });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/** GET /api/radar/rooms/[code] */
export async function previewRadarRoom(env: RadarHttpEnv, roomCode: string): Promise<Response> {
  return answer(env, "PREVIEW_RADAR_ROOM", async () => jsonResponse(await env.service.preview(roomCode), 200));
}

/** POST /api/radar/rooms/[code]/join, signed in */
export async function joinRadarRoom(env: RadarHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "JOIN_RADAR_ROOM", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const entry = await env.service.joinRoom({ roomCode, displayName: player.displayName });
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 201);
  });
}

/**
 * POST /api/radar/rooms/[code]/seat, signed in: seat recovery, for a game opened on another phone or browser.
 * {} says whether the account holds a seat in that live room ({ seat: { side } } or { seat: null }) and changes nothing; it is
 * a POST because Next 14 may keep a GET's answer. { take: true } moves the seat here: { token, side, state }.
 */
export async function radarSeat(env: RadarHttpEnv, request: Request, roomCode: string): Promise<Response> {
  return withBody(env, "RADAR_SEAT", request, async (body) => {
    const player = await playerOrRefusal(env.player, request);
    if ("error" in player) return jsonResponse({ error: player.error }, player.status);
    const claim = { roomCode, displayName: player.displayName, nameMayBeShared: player.nameMayBeShared };
    if (body.take !== true) return jsonResponse({ seat: await env.service.findSeat(claim) }, 200);
    const entry = await env.service.takeSeat(claim);
    return jsonResponse({ token: entry.token, side: entry.side, state: entry.view }, 200);
  });
}

/** GET /api/radar/room */
export async function readRadarRoom(env: RadarHttpEnv, request: Request): Promise<Response> {
  return answer(env, "READ_RADAR_ROOM", async () =>
    jsonResponse({ state: await env.service.read(tokenOf(request)) }, 200)
  );
}

/** POST /api/radar/room/setup { matchNumber, forms } */
export async function setupRadarBoard(env: RadarHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "SETUP_RADAR_BOARD", request, async (body) =>
    jsonResponse(
      { state: await env.service.setup(tokenOf(request), { matchNumber: body.matchNumber, forms: body.forms }) },
      200
    )
  );
}

/** POST /api/radar/room/fire { matchNumber, row, col } */
export async function fireRadarShot(env: RadarHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "FIRE_RADAR_SHOT", request, async (body) =>
    jsonResponse(
      {
        state: await env.service.fire(tokenOf(request), {
          matchNumber: body.matchNumber,
          row: body.row,
          col: body.col,
        }),
      },
      200
    )
  );
}

/** POST /api/radar/room/rematch { matchNumber } */
export async function requestRadarRematch(env: RadarHttpEnv, request: Request): Promise<Response> {
  return withBody(env, "REQUEST_RADAR_REMATCH", request, async (body) =>
    jsonResponse({ state: await env.service.rematch(tokenOf(request), { matchNumber: body.matchNumber }) }, 200)
  );
}
