/**
 * URBANO Poker: leaving a table before its first hand, and who may open a tournament table.
 *
 *  1. A seated player can take their own seat away until the table deals its first hand: the chair is free for the next player.
 *     Only the seat's own token works (the creator's host token is not a seat), a table that has ended or has dealt answers 409,
 *     and the seat stays.
 *  2. Only a competition organizer may open a TOURNAMENT table (Competitions' own answer, asked only when a tournament is
 *     requested): anyone else is refused before anything is created, and an ordinary table never asks Competitions anything.
 *
 * Run against the in-memory repository and the real routes; the database function itself (the lock it takes, its privileges) needs
 * a real database: pokerLeaveTableSupabaseRepository.contract.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { startHand } from "../lib/gaming/poker/startHand";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { leaveTable } from "../lib/gaming/poker/leaveTable";
import { mayOpenTournamentTable, TOURNAMENT_ORGANIZER_MESSAGE } from "../lib/gaming/poker/tournamentOrganizer";
import {
  NotEnoughSeatedPlayersError,
  PokerSeatLockedError,
  PokerTableAccessDeniedError,
  PokerTableClosedError,
  PokerTableNotFoundError,
} from "../lib/gaming/poker/types";
import type { PokerMemberIdentity } from "../lib/gaming/poker/types";
import { POST as leaveRoute } from "../app/api/gaming/poker/tables/[identifier]/leave/route";
import { POST as createRoute } from "../app/api/gaming/poker/tables/route";

const world = vi.hoisted(() => ({
  repo: null as unknown,
  signedIn: true,
  member: "m-organizer" as string | null,
  organizers: new Set<string>(),
  asked: [] as string[],
}));
vi.mock("@/lib/gaming/poker/db/supabasePokerRepository", () => ({
  SupabasePokerRepository: function () {
    return world.repo;
  },
}));
vi.mock("@/lib/gaming/hostSignIn", async () => {
  const { NextResponse } = await import("next/server");
  return {
    signedInHost: async () =>
      world.signedIn
        ? { authUserId: "auth-1" }
        : { refusal: NextResponse.json({ error: "Sign in to open a room.", code: "SIGN_IN_REQUIRED" }, { status: 401 }) },
  };
});
vi.mock("@/lib/gaming/roomOwners", () => ({
  recordRoomOwner: async () => {},
  SupabaseRoomOwnerRepository: function () {},
}));
vi.mock("@/lib/gaming/competitions/httpAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/gaming/competitions/httpAuth")>()),
  requireGamingMember: async () => (world.member ? { gamingMemberId: world.member } : { errorResponse: new Response(null, { status: 401 }) }),
  buildCompetitionsRepo: () => ({ listCompetitions: async () => [] }),
}));
vi.mock("@/lib/gaming/competitions/administration", () => ({
  hasOrganizerAccess: async (_repo: unknown, memberId: string) => {
    world.asked.push(memberId);
    return world.organizers.has(memberId);
  },
}));

type Repo = InMemoryPokerRepository;
let repo: Repo;

beforeEach(() => {
  repo = new InMemoryPokerRepository();
  world.repo = repo;
  world.signedIn = true;
  world.member = "m-organizer";
  world.organizers = new Set(["m-organizer"]);
  world.asked = [];
  vi.stubEnv("SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  vi.stubEnv("COMPETITIONS_SCHEMA_READY", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const member = (id: string, name: string): PokerMemberIdentity => ({ status: "member", gamingMemberId: id, displayName: name });
const seatNumbers = async (pokerTableId: string) => (await repo.listSeatsForTable(pokerTableId)).map((s) => s.seatNumber);
const leaveRequest = (token: string | null) =>
  new Request("http://poker.test/leave", { method: "POST", headers: token === null ? {} : { authorization: `Bearer ${token}` } });
const asRoute = (pokerTableId: string) => ({ params: { identifier: pokerTableId } });
const createRequest = (body: unknown) =>
  new Request("http://poker.test/tables", { method: "POST", headers: { authorization: "Bearer account-token", "content-type": "application/json" }, body: JSON.stringify(body) });

describe("leaving a table before its first hand", () => {
  it("takes the player's own seat away and frees its chair for the next player", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana");
    const beto = await joinTable(repo, table.roomCode, "Beto");
    expect([ana.seatNumber, beto.seatNumber]).toEqual([0, 1]);

    await expect(leaveTable(repo, table.pokerTableId, ana.participantToken)).resolves.toEqual({ seatNumber: 0 });
    expect(await seatNumbers(table.pokerTableId)).toEqual([1]);
    const state = await getTableState(repo, table.pokerTableId, beto.participantToken);
    expect(state.seats.map((s) => s.displayName)).toEqual(["Beto"]);

    // the chair and the name are free again
    const again = await joinTable(repo, table.roomCode, "Ana", 0);
    expect(again.seatNumber).toBe(0);
    expect(again.participantToken).not.toBe(ana.participantToken);
  });

  it("takes away only that one seat, however many others there are", async () => {
    const table = await createTable(repo);
    const seats = [] as Awaited<ReturnType<typeof joinTable>>[];
    for (const name of ["Ana", "Beto", "Caro", "Dani"]) seats.push(await joinTable(repo, table.roomCode, name));
    await leaveTable(repo, table.pokerTableId, seats[2].participantToken);
    expect(await seatNumbers(table.pokerTableId)).toEqual([0, 1, 3]);
  });

  it("only the seat's own token works: nobody else's, not the creator's key, not an empty one", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana");
    for (const token of [table.hostToken, "not-a-token", "", "   ", ana.participantToken + "x"]) {
      await expect(leaveTable(repo, table.pokerTableId, token)).rejects.toBeInstanceOf(PokerTableAccessDeniedError);
    }
    expect(await seatNumbers(table.pokerTableId)).toEqual([0]);
    // the token of a seat at ANOTHER table holds no seat here
    const other = await createTable(repo);
    const zoe = await joinTable(repo, other.roomCode, "Zoe");
    await expect(leaveTable(repo, table.pokerTableId, zoe.participantToken)).rejects.toBeInstanceOf(PokerTableAccessDeniedError);
    expect(await seatNumbers(other.pokerTableId)).toEqual([0]);
  });

  it("is refused once the first hand is dealt, and the seat stays", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana");
    await joinTable(repo, table.roomCode, "Beto");
    await startHand(repo, table.pokerTableId);
    await expect(leaveTable(repo, table.pokerTableId, ana.participantToken)).rejects.toBeInstanceOf(PokerSeatLockedError);
    expect(await seatNumbers(table.pokerTableId)).toEqual([0, 1]);
  });

  it("is refused at a table that has ended, and for a table that does not exist", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana");
    await closeTable(repo, table.pokerTableId);
    await expect(leaveTable(repo, table.pokerTableId, ana.participantToken)).rejects.toBeInstanceOf(PokerTableClosedError);
    await expect(leaveTable(repo, "00000000-0000-4000-8000-000000000000", ana.participantToken)).rejects.toBeInstanceOf(PokerTableNotFoundError);
  });

  it("a deal that raced the leave is answered by the deal's own rule: not enough players, nothing half-dealt", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana");
    await joinTable(repo, table.roomCode, "Beto");
    await leaveTable(repo, table.pokerTableId, ana.participantToken);
    await expect(startHand(repo, table.pokerTableId)).rejects.toBeInstanceOf(NotEnoughSeatedPlayersError);
    expect(await repo.getMostRecentHandForTable(table.pokerTableId)).toBeNull();
    // with a second player the table deals as ever
    await joinTable(repo, table.roomCode, "Caro");
    await expect(startHand(repo, table.pokerTableId)).resolves.toMatchObject({ street: "PRE_FLOP" });
  });

  it("at a table with history the member's seat goes, and the member may sit down again (in another chair)", async () => {
    const table = await createTable(repo, { recordsHistory: true });
    const ana = await joinTable(repo, table.roomCode, undefined, 2, undefined, async () => member("m-ana", "Ana"));
    expect(ana.seatNumber).toBe(2);
    await leaveTable(repo, table.pokerTableId, ana.participantToken);
    expect(await seatNumbers(table.pokerTableId)).toEqual([]);
    const back = await joinTable(repo, table.roomCode, undefined, 4, undefined, async () => member("m-ana", "Ana"));
    expect(back.seatNumber).toBe(4);
    expect(await seatNumbers(table.pokerTableId)).toEqual([4]);
  });
});

describe("POST /api/gaming/poker/tables/[identifier]/leave", () => {
  it("answers 200 with the chair that is free, and the seat is gone", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana");
    const res = await leaveRoute(leaveRequest(ana.participantToken), asRoute(table.pokerTableId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ seatNumber: 0 });
    expect(await seatNumbers(table.pokerTableId)).toEqual([]);
  });

  it("answers 401 without a token, 403 for a token that holds no seat, 404 for no table", async () => {
    const table = await createTable(repo);
    await joinTable(repo, table.roomCode, "Ana");
    expect((await leaveRoute(leaveRequest(null), asRoute(table.pokerTableId))).status).toBe(401);
    expect((await leaveRoute(leaveRequest(table.hostToken), asRoute(table.pokerTableId))).status).toBe(403);
    expect((await leaveRoute(leaveRequest("whatever"), asRoute("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    expect(await seatNumbers(table.pokerTableId)).toEqual([0]);
  });

  it("answers 409 SEAT_LOCKED once a hand is dealt and 409 TABLE_CLOSED at a table that ended", async () => {
    const dealt = await createTable(repo);
    const ana = await joinTable(repo, dealt.roomCode, "Ana");
    await joinTable(repo, dealt.roomCode, "Beto");
    await startHand(repo, dealt.pokerTableId);
    const locked = await leaveRoute(leaveRequest(ana.participantToken), asRoute(dealt.pokerTableId));
    expect([locked.status, (await locked.json()).code]).toEqual([409, "SEAT_LOCKED"]);

    const over = await createTable(repo);
    const zoe = await joinTable(repo, over.roomCode, "Zoe");
    await closeTable(repo, over.pokerTableId);
    const closed = await leaveRoute(leaveRequest(zoe.participantToken), asRoute(over.pokerTableId));
    expect([closed.status, (await closed.json()).code]).toEqual([409, "TABLE_CLOSED"]);
  });

  it("says plainly that leaving is not available yet when the database does not have its function", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana");
    vi.spyOn(repo, "leaveSeat").mockRejectedValue({ code: "PGRST202", message: "Could not find the function public.leave_poker_table_atomically" });
    const res = await leaveRoute(leaveRequest(ana.participantToken), asRoute(table.pokerTableId));
    expect([res.status, (await res.json()).error]).toEqual([503, "Leaving a table is not available yet."]);
    expect(await seatNumbers(table.pokerTableId)).toEqual([0]);
  });
});

describe("who may open a tournament table (the rule)", () => {
  const checks = (over: Partial<Parameters<typeof mayOpenTournamentTable>[0]> = {}) => ({
    competitionsReady: true,
    resolveMemberId: vi.fn(async () => "m1" as string | null),
    isOrganizer: vi.fn(async () => true),
    ...over,
  });

  it("lets an organizer through, after asking Competitions about that very member", async () => {
    const c = checks();
    expect(await mayOpenTournamentTable(c)).toEqual({ allowed: true });
    expect(c.isOrganizer).toHaveBeenCalledWith("m1");
  });

  it("refuses a member who organizes nothing, and anybody with no member account, with the organizer message", async () => {
    for (const c of [checks({ isOrganizer: vi.fn(async () => false) }), checks({ resolveMemberId: vi.fn(async () => null) })]) {
      expect(await mayOpenTournamentTable(c)).toEqual({ allowed: false, status: 403, error: TOURNAMENT_ORGANIZER_MESSAGE, code: "ORGANIZER_REQUIRED" });
    }
  });

  it("asks nothing and refuses while Competitions is not switched on", async () => {
    const c = checks({ competitionsReady: false });
    expect(await mayOpenTournamentTable(c)).toMatchObject({ allowed: false, status: 503, code: "TOURNAMENTS_UNAVAILABLE" });
    expect(c.resolveMemberId).not.toHaveBeenCalled();
    expect(c.isOrganizer).not.toHaveBeenCalled();
  });

  it("refuses when the question itself fails, and for any answer that is not exactly true", async () => {
    const down = new Error("db down");
    expect(await mayOpenTournamentTable(checks({ resolveMemberId: vi.fn(async () => { throw down; }) }))).toMatchObject({ allowed: false, status: 503 });
    expect(await mayOpenTournamentTable(checks({ isOrganizer: vi.fn(async () => { throw down; }) }))).toMatchObject({ allowed: false, status: 503 });
    expect(await mayOpenTournamentTable(checks({ isOrganizer: vi.fn(async () => "yes" as unknown as boolean) }))).toMatchObject({ allowed: false, status: 403 });
  });
});

describe("POST /api/gaming/poker/tables — tournament tables are for organizers", () => {
  it("creates the tournament table for an organizer", async () => {
    const spy = vi.spyOn(repo, "createTable");
    const res = await createRoute(createRequest({ tournament: { preset: "quick" } }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await repo.getTableById(body.pokerTableId))!.tournament).not.toBeNull();
    expect(world.asked).toEqual(["m-organizer"]);
  });

  it("refuses a member who is not an organizer, before anything is created", async () => {
    world.organizers = new Set();
    const spy = vi.spyOn(repo, "createTable");
    const res = await createRoute(createRequest({ tournament: { preset: "quick" } }));
    expect([res.status, (await res.json()).code]).toEqual([403, "ORGANIZER_REQUIRED"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses an account that has no member profile yet", async () => {
    world.member = null;
    const spy = vi.spyOn(repo, "createTable");
    const res = await createRoute(createRequest({ tournament: {} }));
    expect(res.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses every tournament table while Competitions is off on this server", async () => {
    vi.stubEnv("COMPETITIONS_SCHEMA_READY", "");
    const spy = vi.spyOn(repo, "createTable");
    const res = await createRoute(createRequest({ tournament: {} }));
    expect([res.status, (await res.json()).code]).toEqual([503, "TOURNAMENTS_UNAVAILABLE"]);
    expect(spy).not.toHaveBeenCalled();
    expect(world.asked).toEqual([]);
  });

  it("still needs a signed-in account first (401), organizer or not", async () => {
    world.signedIn = false;
    expect((await createRoute(createRequest({ tournament: {} }))).status).toBe(401);
  });

  it("never asks Competitions for an ordinary table or one with history, whoever opens it, whatever the server's Competitions switch", async () => {
    world.organizers = new Set();
    vi.stubEnv("COMPETITIONS_SCHEMA_READY", "");
    for (const body of [{}, { recordsHistory: true }, { tournament: null }, { maxSeats: 4, startingStack: 500 }]) {
      const res = await createRoute(createRequest(body));
      expect(res.status).toBe(201);
    }
    expect(world.asked).toEqual([]);
  });
});
