import { cleanName, errorResponse, isRehearsalEnabled, RoomError } from "./room";
import { InMemoryLevel33RoomRepository } from "../rooms/inMemoryRepository";
import { Level33RoomService } from "../rooms/service";
import { SupabaseLevel33RoomRepository } from "../rooms/supabaseRepository";
import { playerOrRefusal, supabasePlayerResolver, type ResolvePlayer } from "../../gaming/playerAccount";

/**
 * HTTP for the Level 33 rooms. Every route answers 404 unless the rooms are
 * switched on: LEVEL33_REHEARSAL=1 keeps them in this process's memory (local
 * rehearsal), LEVEL33_ROOMS=database keeps them in Supabase. With neither,
 * this code is inert.
 *
 * Creating and joining a room takes a signed-in URBANO account, and the member
 * carries its username: no name is read from the request. Everything after
 * that is governed by the room's own token, as before. The member also keeps
 * the account's id, on the server only, so that the same account can move its
 * seat to another phone.
 */

/** The account behind a request. Where there is no account service, nobody has one. */
const accountPlayers: ResolvePlayer = async (authorizationHeader) => {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return { status: "sign_in_required" };
  return supabasePlayerResolver(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)(authorizationHeader);
};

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

export const handleCreate = (request: Request, now = Date.now(), players: ResolvePlayer = accountPlayers): Promise<Response> =>
  guarded(async (rooms) => {
    const player = await playerOrRefusal(players, request);
    if ("error" in player) return json({ error: player.error }, player.status);
    const sent = await body(request);
    return json(await rooms.create(player.displayName, request.headers.get("x-level33-owner"), sent.replace === true, now, player.accountId), 201);
  });

/**
 * A player who left and comes back on the same phone takes their own seat again, also after the game started: the phone
 * sends the token it kept, and the seat has to carry this account's username.
 */
async function ownSeat(rooms: Level33RoomService, code: string, token: string | null, name: string, now: number) {
  if (!token) return null;
  try {
    const view = await rooms.read(code, token, now);
    if (view.you.name.toLocaleLowerCase() !== cleanName(name).toLocaleLowerCase()) return null;
    return { code: view.code, memberId: view.you.id, token };
  } catch (error) {
    if (error instanceof RoomError && error.code === "UNAUTHORIZED") return null; // the token is not of this room
    throw error;
  }
}

export const handleJoin = (request: Request, code: string, now = Date.now(), players: ResolvePlayer = accountPlayers): Promise<Response> =>
  guarded(async (rooms) => {
    const player = await playerOrRefusal(players, request);
    if ("error" in player) return json({ error: player.error }, player.status);
    const seat = await ownSeat(rooms, code, tokenOf(request), player.displayName, now);
    if (seat) return json(seat, 201);
    // an account that is already in from another phone is told so (SEAT_ELSEWHERE); { take: true } moves its seat here
    const take = (await body(request)).take === true;
    try {
      return json(await rooms.join(code, player.displayName, now, player.accountId, take), 201);
    } catch (error) {
      // an older account may share its username with another one: then a taken name does not say it is this person
      if (player.nameMayBeShared && error instanceof RoomError && error.code === "NAME_TAKEN") return json({ error: "NAME_SHARED" }, 409);
      throw error;
    }
  });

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
