import { actInRoom, createRoom, errorResponse, isRehearsalEnabled, joinRoom, readRoom, readPhoto } from "./room";
import type { RoomStore } from "./room";

/**
 * HTTP for the Level 33 local rehearsal. Every route answers 404 unless
 * LEVEL33_REHEARSAL=1, so this code is inert wherever that is not set.
 */

const KEY = Symbol.for("urbano.level33.rehearsal.rooms");
function store(): RoomStore {
  const holder = globalThis as unknown as Record<symbol, RoomStore | undefined>;
  if (!holder[KEY]) holder[KEY] = new Map();
  return holder[KEY] as RoomStore;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await request.json();
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function guarded(run: () => Promise<Response> | Response): Promise<Response> {
  if (!isRehearsalEnabled()) return json({ error: "NOT_FOUND" }, 404);
  try {
    return await run();
  } catch (error) {
    const { status, code } = errorResponse(error);
    return json({ error: code }, status);
  }
}

const tokenOf = (request: Request): string | null => request.headers.get("x-level33-token");

export const handleCreate = (request: Request, now = Date.now()): Promise<Response> =>
  guarded(async () => json(createRoom(store(), (await body(request)).name, now), 201));

export const handleJoin = (request: Request, code: string): Promise<Response> =>
  guarded(async () => json(joinRoom(store(), code, (await body(request)).name), 201));

export const handleRead = (request: Request, code: string, now = Date.now()): Promise<Response> =>
  guarded(() => json(readRoom(store(), code, tokenOf(request), now)));

export const handleAct = (request: Request, code: string, now = Date.now()): Promise<Response> =>
  guarded(async () => {
    actInRoom(store(), code, tokenOf(request), await body(request), now);
    return json(readRoom(store(), code, tokenOf(request), now));
  });

export const handlePhoto = (request: Request, code: string, memberId: string): Promise<Response> =>
  guarded(() => json(readPhoto(store(), code, tokenOf(request), memberId)));
