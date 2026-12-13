import { errorResponse, isRehearsalEnabled } from "./room";
import { InMemoryLevel33RoomRepository } from "../rooms/inMemoryRepository";
import { Level33RoomService } from "../rooms/service";
import { SupabaseLevel33RoomRepository } from "../rooms/supabaseRepository";

/**
 * HTTP for the Level 33 rooms. Every route answers 404 unless the rooms are
 * switched on: LEVEL33_REHEARSAL=1 keeps them in this process's memory (local
 * rehearsal), LEVEL33_ROOMS=database keeps them in Supabase. With neither,
 * this code is inert.
 */

const KEY = Symbol.for("urbano.level33.room-repository");
function service(): Level33RoomService | null {
  if (isRehearsalEnabled()) {
    const holder = globalThis as unknown as Record<symbol, InMemoryLevel33RoomRepository | undefined>;
    if (!holder[KEY]) holder[KEY] = new InMemoryLevel33RoomRepository();
    return new Level33RoomService(holder[KEY] as InMemoryLevel33RoomRepository);
  }
  const { LEVEL33_ROOMS, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (LEVEL33_ROOMS !== "database" || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null;
  return new Level33RoomService(new SupabaseLevel33RoomRepository(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY));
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

async function guarded(run: (rooms: Level33RoomService) => Promise<Response>): Promise<Response> {
  const rooms = service();
  if (!rooms) return json({ error: "NOT_FOUND" }, 404);
  try {
    return await run(rooms);
  } catch (error) {
    const { status, code, room } = errorResponse(error);
    return json(room ? { error: code, room } : { error: code }, status);
  }
}

const tokenOf = (request: Request): string | null => request.headers.get("x-level33-token");

export const handleCreate = (request: Request, now = Date.now()): Promise<Response> =>
  guarded(async (rooms) => {
    const sent = await body(request);
    return json(await rooms.create(sent.name, request.headers.get("x-level33-owner"), sent.replace === true, now), 201);
  });

export const handleJoin = (request: Request, code: string, now = Date.now()): Promise<Response> =>
  guarded(async (rooms) => json(await rooms.join(code, (await body(request)).name, now), 201));

export const handleRead = (request: Request, code: string, now = Date.now()): Promise<Response> =>
  guarded(async (rooms) => json(await rooms.read(code, tokenOf(request), now)));

export const handleAct = (request: Request, code: string, now = Date.now()): Promise<Response> =>
  guarded(async (rooms) => {
    await rooms.act(code, tokenOf(request), await body(request), now);
    return json(await rooms.read(code, tokenOf(request), now));
  });

export const handleClose = (request: Request, code: string, now = Date.now()): Promise<Response> =>
  guarded(async (rooms) => {
    await rooms.close(code, tokenOf(request), now);
    return json({ closed: true });
  });

export const handlePhoto = (request: Request, code: string, id: string, now = Date.now()): Promise<Response> =>
  guarded(async (rooms) => json(await rooms.photo(code, tokenOf(request), id, now)));
