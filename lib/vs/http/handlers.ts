import { NextGameService } from "../service";
import { NextGameError, VS_FAMILIES, type NextGameErrorCode, type VsFamily, type VsSeat } from "../types";

/**
 * The HTTP face of «Cambiar de juego». The caller is whoever holds the seat token of the finished room, sent with the
 * kind of room it belongs to; neither ever travels in a URL.
 */
export const VS_FAMILY_HEADER = "x-vs-family";
export const VS_TOKEN_HEADER = "x-vs-token";

export interface VsHttpEnv {
  service: NextGameService;
  /** The caller's seat, as their own game reads it. Throws that game's error for a token it does not know. */
  seat: (family: VsFamily, token: string | null) => Promise<VsSeat>;
  logError?: (message: string, error: unknown) => void;
}

const ERROR_STATUS: Record<NextGameErrorCode, number> = {
  INVALID_GAME: 400,
  INVALID_CODE: 400,
  INVALID_ANSWER: 400,
  NOT_FINISHED: 409,
  NO_OFFER: 409,
};

/** What the five games say for a seat or a room that is not there. */
const SEAT_STATUS: Record<string, number> = { INVALID_TOKEN: 401, ROOM_NOT_FOUND: 404, ROOM_CLOSED: 409 };

export function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function withSeat(
  env: VsHttpEnv,
  operation: string,
  request: Request,
  run: (seat: VsSeat) => Promise<unknown>
): Promise<Response> {
  const family = request.headers.get(VS_FAMILY_HEADER) as VsFamily;
  if (!VS_FAMILIES.includes(family)) return jsonResponse({ error: "INVALID_FAMILY" }, 400);
  try {
    const seat = await env.seat(family, request.headers.get(VS_TOKEN_HEADER));
    return jsonResponse(await run(seat), 200);
  } catch (err) {
    if (err instanceof NextGameError) return jsonResponse({ error: err.code }, ERROR_STATUS[err.code]);
    const code = String((err as { code?: unknown } | null)?.code ?? "");
    if (Object.prototype.hasOwnProperty.call(SEAT_STATUS, code)) return jsonResponse({ error: code }, SEAT_STATUS[code]);
    (env.logError ?? ((message, error) => console.error(message, error)))(`${operation} failed`, err);
    return jsonResponse({ error: "UNEXPECTED" }, 500);
  }
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function readNextGame(env: VsHttpEnv, request: Request): Promise<Response> {
  return withSeat(env, "READ_NEXT_GAME", request, (seat) => env.service.read(seat));
}

export async function proposeNextGame(env: VsHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return jsonResponse({ error: "INVALID_BODY" }, 400);
  return withSeat(env, "PROPOSE_NEXT_GAME", request, (seat) =>
    env.service.propose(seat, { toGame: body.toGame, toCode: body.toCode })
  );
}

export async function answerNextGame(env: VsHttpEnv, request: Request): Promise<Response> {
  const body = await readBody(request);
  if (!body) return jsonResponse({ error: "INVALID_BODY" }, 400);
  return withSeat(env, "ANSWER_NEXT_GAME", request, (seat) =>
    env.service.answer(seat, { toCode: body.toCode, accept: body.accept })
  );
}
