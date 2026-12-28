/**
 * Five chairs, picked by the player: the chair rules in the domain and the in-memory repository, the public seats read,
 * the creator's chair and RESUME, the routes, and the calls the Supabase repository makes. The SQL function itself needs a
 * real database (pokerSupabaseRepository.contract.test.ts).
 */
import { randomUUID } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { startHand } from "../lib/gaming/poker/startHand";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { InMemoryGamingRepository } from "../lib/gaming/db/inMemoryGamingRepository";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { getTableSeats } from "../lib/gaming/poker/getTableSeats";
import {
  NotYourTurnError,
  PokerDisplayNameTakenError,
  PokerInvalidSeatError,
  PokerSeatTakenError,
  PokerTableFullError,
  PokerTableNotFoundError,
} from "../lib/gaming/poker/types";
import type { JoinPokerTableResult, StartPokerHandResult } from "../lib/gaming/poker/types";
import { POST as joinRoute } from "../app/api/gaming/poker/tables/[identifier]/join/route";
import * as seatsRoute from "../app/api/gaming/poker/tables/[identifier]/seats/route";
import { GET as stateRoute } from "../app/api/gaming/poker/tables/[identifier]/route";
import { POST as handRoute } from "../app/api/gaming/poker/tables/[identifier]/hand/route";
import * as resumeRoute from "../app/api/gaming/poker/tables/[identifier]/resume/route";
import { POST as actionRoute } from "../app/api/gaming/poker/tables/[identifier]/action/route";

/** owners: "KIND:id" to the account that opened it. Account tokens that verify are "account-<authUserId>". */
const world = vi.hoisted(() => ({ repo: null as unknown, owners: new Map<string, string>(), members: null as unknown, tokens: new Map<string, string>() }));
vi.mock("@/lib/gaming/poker/db/supabasePokerRepository", () => ({
  SupabasePokerRepository: function () {
    return world.repo;
  },
}));
vi.mock("@/lib/gaming/roomOwners", () => ({
  SupabaseRoomOwnerRepository: function () {
    return { owner: async (room: { kind: string; id: string }) => world.owners.get(`${room.kind}:${room.id}`) ?? null };
  },
}));
vi.mock("@/lib/gaming/db/supabaseGamingRepository", () => ({
  SupabaseGamingRepository: function () {
    return world.members;
  },
}));
vi.mock("@/lib/gaming/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/gaming/auth")>()),
  SupabaseAuthUserVerifier: function () {
    return {
      verifyAccessToken: async (token: string) => (token.startsWith("account-") ? { authUserId: token.slice(8) } : null),
    };
  },
}));

type Repo = InMemoryPokerRepository;

/** An account with that name, and the token that signs in as it: nobody sits down at a table without one. */
async function accountFor(name: string): Promise<string> {
  const known = world.tokens.get(name); // display names are unique among accounts: the same name is the same account
  if (known) return known;
  const authUserId = randomUUID();
  await (world.members as InMemoryGamingRepository).createGamingMember(authUserId, name);
  world.tokens.set(name, `account-${authUserId}`);
  return `account-${authUserId}`;
}

/** Creates a table and seats one player per [name, chair]; an undefined chair means "no chair asked for". */
async function seated(repo: Repo, picks: Array<[string, number?]>) {
  const table = await createTable(repo);
  const players: JoinPokerTableResult[] = [];
  for (const [name, chair] of picks) players.push(await joinTable(repo, table.roomCode, name, chair));
  return { table, players };
}

/** Everyone checks or calls until the hand is over. Returns the chairs in the order they acted. */
async function playPassively(
  repo: Repo,
  pokerTableId: string,
  hand: StartPokerHandResult,
  players: JoinPokerTableResult[]
): Promise<number[]> {
  const order: number[] = [];
  let actor = hand.currentActorSeatNumber;
  while (actor !== null && order.length < 40) {
    const player = players.find((p) => p.seatNumber === actor)!;
    const state = await getTableState(repo, pokerTableId, player.participantToken);
    const result = await applyPlayerAction(repo, {
      pokerHandId: hand.pokerHandId,
      seatNumber: actor,
      actionType: state.myLegalActions!.canCheck ? "CHECK" : "CALL",
      amount: null,
      idempotencyKey: randomUUID(),
    });
    order.push(actor);
    if (result.showdownReached || result.handOver) break;
    actor = result.currentActorSeatNumber;
  }
  return order;
}

async function totalChips(repo: Repo, pokerTableId: string): Promise<number> {
  return (await repo.listSeatsForTable(pokerTableId)).reduce((sum, seat) => sum + seat.stack, 0);
}

describe("sparse chairs 0, 2 and 4", () => {
  it("rotates the button, posts the blinds and takes turns around the taken chairs over several hands", async () => {
    const repo = new InMemoryPokerRepository();
    const { table, players } = await seated(repo, [["Ana", 0], ["Beto", 2], ["Caro", 4]]);
    expect(players.map((p) => p.seatNumber)).toEqual([0, 2, 4]);

    // [dealer, small blind, big blind, dealing order, turns: pre-flop then flop, turn and river]
    const expected: Array<[number, number, number, number[], number[]]> = [
      [0, 2, 4, [2, 4, 0], [0, 2, 4, 2, 4, 0, 2, 4, 0, 2, 4, 0]],
      [2, 4, 0, [4, 0, 2], [2, 4, 0, 4, 0, 2, 4, 0, 2, 4, 0, 2]],
      [4, 0, 2, [0, 2, 4], [4, 0, 2, 0, 2, 4, 0, 2, 4, 0, 2, 4]],
      [0, 2, 4, [2, 4, 0], [0, 2, 4, 2, 4, 0, 2, 4, 0, 2, 4, 0]],
    ];
    for (const [dealer, smallBlind, bigBlind, dealt, turns] of expected) {
      const hand = await startHand(repo, table.pokerTableId);
      expect(hand.dealerSeatNumber).toBe(dealer);
      expect(hand.smallBlindSeatNumber).toBe(smallBlind);
      expect(hand.bigBlindSeatNumber).toBe(bigBlind);
      expect(hand.dealtSeatNumbers).toEqual(dealt);
      expect(await playPassively(repo, table.pokerTableId, hand, players)).toEqual(turns);
      expect((await repo.getHandById(hand.pokerHandId))!.street).toBe("COMPLETE");
      expect(await totalChips(repo, table.pokerTableId)).toBe(3000);
    }
  });

  it("a lower chair taken after higher ones is listed in chair order and plays from its place in the next hand", async () => {
    const repo = new InMemoryPokerRepository();
    const { table, players } = await seated(repo, [["Dana", 4], ["Caro", 2]]);
    const first = await startHand(repo, table.pokerTableId);
    expect(first.dealerSeatNumber).toBe(2);

    const ana = await joinTable(repo, table.roomCode, "Ana", 0);
    await playPassively(repo, table.pokerTableId, first, players);

    const second = await startHand(repo, table.pokerTableId);
    expect(second.dealerSeatNumber).toBe(4);
    expect(second.dealtSeatNumbers).toEqual([0, 2, 4]);
    // The v1 rule: a newcomer does not wait for the big blind, it takes whatever its chair gives it.
    expect(second.smallBlindSeatNumber).toBe(0);
    expect(second.bigBlindSeatNumber).toBe(2);

    const state = await getTableState(repo, table.pokerTableId, ana.participantToken);
    expect(state.seats.map((s) => [s.seatNumber, s.displayName])).toEqual([[0, "Ana"], [2, "Caro"], [4, "Dana"]]);
    expect(state.myHoleCards).toHaveLength(2);
  });

  it("sitting down mid-hand between two dealt chairs leaves that hand untouched and joins the next one", async () => {
    const repo = new InMemoryPokerRepository();
    const { table, players } = await seated(repo, [["Ana", 0], ["Beto", 2], ["Caro", 4]]);
    const hand = await startHand(repo, table.pokerTableId);
    const cards = async () =>
      Promise.all(players.map(async (p) => (await getTableState(repo, table.pokerTableId, p.participantToken)).myHoleCards));
    const before = await cards();

    const dani = await joinTable(repo, table.roomCode, "Dani", 1);
    const state = await getTableState(repo, table.pokerTableId, dani.participantToken);
    expect(state.myHoleCards).toBeNull();
    expect(state.myLegalActions).toBeNull();
    expect(state.seats.find((s) => s.seatNumber === 1)!.inCurrentHand).toBe(false);
    expect(await cards()).toEqual(before);
    await expect(
      applyPlayerAction(repo, { pokerHandId: hand.pokerHandId, seatNumber: 1, actionType: "FOLD", amount: null, idempotencyKey: randomUUID() })
    ).rejects.toBeInstanceOf(NotYourTurnError);

    const turns = await playPassively(repo, table.pokerTableId, hand, players);
    expect(turns).toEqual([0, 2, 4, 2, 4, 0, 2, 4, 0, 2, 4, 0]);

    const next = await startHand(repo, table.pokerTableId);
    expect(next.dealerSeatNumber).toBe(1);
    expect(next.dealtSeatNumbers).toEqual([2, 4, 0, 1]);
    expect(next.smallBlindSeatNumber).toBe(2);
    expect(next.bigBlindSeatNumber).toBe(4);
    expect(next.currentActorSeatNumber).toBe(0);
  });
});

describe("picking a chair", () => {
  it("refuses a chair that is taken and seats nobody", async () => {
    const repo = new InMemoryPokerRepository();
    const { table } = await seated(repo, [["Ana", 3]]);
    await expect(joinTable(repo, table.roomCode, "Beto", 3)).rejects.toBeInstanceOf(PokerSeatTakenError);
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(1);
  });

  it.each([-1, 6, 7, 1.5, Number.NaN])("refuses chair %s, which does not exist, and seats nobody", async (chair) => {
    const repo = new InMemoryPokerRepository();
    const { table } = await seated(repo, []);
    await expect(joinTable(repo, table.roomCode, "Ana", chair)).rejects.toBeInstanceOf(PokerInvalidSeatError);
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(0);
  });

  it("the repository refuses a chair that does not exist even without the domain check", async () => {
    const repo = new InMemoryPokerRepository();
    const { table } = await seated(repo, []);
    await expect(
      repo.joinTable({ pokerTableId: table.pokerTableId, displayName: "Ana", normalizedDisplayName: "ana", participantToken: "t", seatNumber: 6 })
    ).rejects.toBeInstanceOf(PokerInvalidSeatError);
  });

  it("keeps the name rule when a free chair is picked", async () => {
    const repo = new InMemoryPokerRepository();
    const { table } = await seated(repo, [["Ana", 0]]);
    await expect(joinTable(repo, table.roomCode, "ana", 1)).rejects.toBeInstanceOf(PokerDisplayNameTakenError);
  });

  it("two picks of one chair at the same time seat exactly one player", async () => {
    const repo = new InMemoryPokerRepository();
    const { table } = await seated(repo, []);
    const results = await Promise.allSettled([
      joinTable(repo, table.roomCode, "Ana", 2),
      joinTable(repo, table.roomCode, "Beto", 2),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(PokerSeatTakenError);
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.seatNumber)).toEqual([2]);
  });

  it("with no chair asked for, fills the lowest free one, gaps included", async () => {
    const repo = new InMemoryPokerRepository();
    const { table, players } = await seated(repo, [["Ana", 4], ["Beto", 1], ["Caro"], ["Dani"], ["Eli"], ["Fede"]]);
    expect(players.map((p) => p.seatNumber)).toEqual([4, 1, 0, 2, 3, 5]);
    await expect(joinTable(repo, table.roomCode, "Gigi")).rejects.toBeInstanceOf(PokerTableFullError);
  });
});

describe("six at a table", () => {
  it("is the default and the maximum", async () => {
    const repo = new InMemoryPokerRepository();
    expect((await createTable(repo)).maxSeats).toBe(6);
    await expect(createTable(repo, { maxSeats: 7 })).rejects.toThrow("Poker table max seats must be an integer between 2 and 6.");
  });

  it("rejects the seventh player, with or without a chair", async () => {
    const repo = new InMemoryPokerRepository();
    const { table } = await seated(repo, [["Ana"], ["Beto"], ["Caro"], ["Dani"], ["Eli"], ["Fede"]]);
    await expect(joinTable(repo, table.roomCode, "Gigi")).rejects.toBeInstanceOf(PokerTableFullError);
    await expect(joinTable(repo, table.roomCode, "Gigi", 0)).rejects.toBeInstanceOf(PokerTableFullError);
  });

  it("a smaller table still offers all six chairs but only as many players as it allows", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { maxSeats: 2 });
    await joinTable(repo, table.roomCode, "Ana", 5);
    await joinTable(repo, table.roomCode, "Beto", 3);
    await expect(joinTable(repo, table.roomCode, "Caro", 0)).rejects.toBeInstanceOf(PokerTableFullError);
  });

  it("holds for a table whose own limit is lower, and never goes past six whatever a stored table says", async () => {
    const repo = new InMemoryPokerRepository();
    const { table } = await seated(repo, []);
    const stored = (await repo.getTableById(table.pokerTableId))!;
    stored.maxSeats = 3;
    for (const name of ["Ana", "Beto", "Caro"]) await joinTable(repo, table.roomCode, name);
    await expect(joinTable(repo, table.roomCode, "Dani")).rejects.toBeInstanceOf(PokerTableFullError);
    expect((await getTableSeats(repo, table.roomCode)).maxSeats).toBe(3);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).maxSeats).toBe(3);
    stored.maxSeats = 9; // not a value the database allows; the rule still holds
    expect((await getTableSeats(repo, table.roomCode)).maxSeats).toBe(6);
  });
});

describe("the chairs before sitting down", () => {
  it("gives the chairs and names and nothing else, also during a hand", async () => {
    const repo = new InMemoryPokerRepository();
    const { table, players } = await seated(repo, [["Caro", 4], ["Ana", 0]]);
    await startHand(repo, table.pokerTableId);

    const view = await getTableSeats(repo, ` ${table.roomCode.toLowerCase()} `);
    expect(view).toStrictEqual({
      maxSeats: 6,
      seats: [
        { seatNumber: 0, displayName: "Ana" },
        { seatNumber: 4, displayName: "Caro" },
      ],
    });
    const json = JSON.stringify(view);
    for (const secret of [table.hostToken, table.pokerTableId, ...players.flatMap((p) => [p.participantToken, p.pokerSeatId])]) {
      expect(json).not.toContain(secret);
    }
  });

  it("is not there for an unknown or closed table", async () => {
    const repo = new InMemoryPokerRepository();
    await expect(getTableSeats(repo, "ZZZZZZ")).rejects.toBeInstanceOf(PokerTableNotFoundError);
    const { table } = await seated(repo, [["Ana"]]);
    await closeTable(repo, table.pokerTableId);
    await expect(getTableSeats(repo, table.roomCode)).rejects.toBeInstanceOf(PokerTableNotFoundError);
  });
});

describe("the seats and join routes", () => {
  let repo: Repo;

  beforeEach(() => {
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.members = new InMemoryGamingRepository();
    world.tokens = new Map();
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const at = (roomCode: string) => ({ params: { identifier: roomCode } });
  const seatsOf = (roomCode: string) => seatsRoute.GET(new Request("http://localhost/seats"), at(roomCode));
  // Every join is made by an account, which takes the name of the one typed (the seat carries the account's own name).
  const join = async (roomCode: string, body: Record<string, unknown>) => {
    const token = await accountFor(typeof body.displayName === "string" ? body.displayName : "Player");
    const res = await joinRoute(
      new Request("http://localhost/join", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }),
      at(roomCode)
    );
    return { status: res.status, json: await res.json() };
  };

  it("answers the seats without a token, never cached", async () => {
    const { table } = await seated(repo, [["Ana", 2]]);
    const res = await seatsOf(table.roomCode);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toStrictEqual({ maxSeats: 6, seats: [{ seatNumber: 2, displayName: "Ana" }] });
    expect(seatsRoute.dynamic).toBe("force-dynamic");
  });

  it("answers 404 for an unknown or closed table", async () => {
    expect((await seatsOf("ZZZZZZ")).status).toBe(404);
    const { table } = await seated(repo, []);
    await closeTable(repo, table.pokerTableId);
    const res = await seatsOf(table.roomCode);
    expect(res.status).toBe(404);
    expect(await res.json()).toStrictEqual({ error: "No poker table exists for this id." });
  });

  it("seats the player in the picked chair, or in the lowest free one when none is sent", async () => {
    const { table } = await seated(repo, []);
    expect(await join(table.roomCode, { displayName: "Ana", seatNumber: 3 })).toMatchObject({ status: 201, json: { seatNumber: 3 } });
    expect(await join(table.roomCode, { displayName: "Beto" })).toMatchObject({ status: 201, json: { seatNumber: 0 } });
    expect(await join(table.roomCode, { displayName: "Caro", seatNumber: null })).toMatchObject({ status: 201, json: { seatNumber: 1 } });
  });

  it("answers 409 for a taken chair and 400 for one that does not exist", async () => {
    const { table } = await seated(repo, [["Ana", 0]]);
    expect(await join(table.roomCode, { displayName: "Beto", seatNumber: 0 })).toEqual({
      status: 409,
      json: { error: "That seat is already taken." },
    });
    for (const seatNumber of [6, -1, 2.5, "2", true, {}]) {
      expect(await join(table.roomCode, { displayName: "Beto", seatNumber })).toEqual({
        status: 400,
        json: { error: "That seat does not exist at this table." },
      });
    }
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(1);
  });
});

describe("the creator's chair", () => {
  let repo: Repo;

  beforeEach(() => {
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.members = new InMemoryGamingRepository();
    world.tokens = new Map();
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const hostChairs = async (pokerTableId: string) =>
    (await repo.listSeatsForTable(pokerTableId)).filter((s) => s.isHost).map((s) => s.seatNumber);
  const join = async (roomCode: string, body: Record<string, unknown>) => {
    const token = await accountFor(typeof body.displayName === "string" ? body.displayName : "Player");
    const res = await joinRoute(
      new Request("http://localhost/join", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }),
      { params: { identifier: roomCode } }
    );
    return { status: res.status, json: await res.json() };
  };

  it("is marked only for this table's own host token, and a wrong one is ignored", async () => {
    const other = await createTable(repo);
    const table = await createTable(repo);
    for (const [name, hostToken] of [["Ana", "wrong"], ["Beto", other.hostToken], ["Caro", 7], ["Dani", null]] as const) {
      expect((await join(table.roomCode, { displayName: name, hostToken })).status).toBe(201);
    }
    expect(await hostChairs(table.pokerTableId)).toEqual([]);

    const mine = await join(table.roomCode, { displayName: "Eli", seatNumber: 4, hostToken: table.hostToken });
    expect(mine.status).toBe(201);
    expect(Object.keys(mine.json).sort()).toEqual(["displayName", "participantToken", "pokerSeatId", "pokerTableId", "seatNumber", "stack"]);
    expect(await hostChairs(table.pokerTableId)).toEqual([4]);
  });

  it("is one per table: a second ask seats the player unmarked", async () => {
    const table = await createTable(repo);
    await joinTable(repo, table.roomCode, "Ana", 1, table.hostToken);
    const second = await joinTable(repo, table.roomCode, "Beto", 0, table.hostToken);
    expect(second.seatNumber).toBe(0);
    expect(await hostChairs(table.pokerTableId)).toEqual([1]);
  });

  it("is not told to anyone in the seats or table views", async () => {
    const table = await createTable(repo);
    const ana = await joinTable(repo, table.roomCode, "Ana", 1, table.hostToken);
    const views = [
      await getTableSeats(repo, table.roomCode),
      await getTableState(repo, table.pokerTableId, ana.participantToken),
      await getTableState(repo, table.pokerTableId, table.hostToken),
    ];
    for (const view of views) {
      expect(JSON.stringify(view)).not.toMatch(/isHost|is_host|hostToken|participantToken/);
    }
  });
});

describe("the hand route", () => {
  let repo: Repo;

  beforeEach(() => {
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.members = new InMemoryGamingRepository();
    world.tokens = new Map();
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const deal = async (pokerTableId: string, token: string, body?: string) => {
    const res = await handRoute(
      new Request("http://localhost/hand", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }),
      { params: { identifier: pokerTableId } }
    );
    return { status: res.status, json: await res.json() };
  };

  it.each([undefined, "", "null", "{}"])("deals with the body %j", async (body) => {
    const { table } = await seated(repo, [["Ana"], ["Beto"]]);
    expect(await deal(table.pokerTableId, table.hostToken, body)).toMatchObject({ status: 200, json: { dealerSeatNumber: 0 } });
  });

  it("takes the host's first dealer, and refuses an empty chair or a broken body", async () => {
    const { table } = await seated(repo, [["Ana"], ["Beto"]]);
    expect(await deal(table.pokerTableId, table.hostToken, JSON.stringify({ dealerSeatNumber: 3 }))).toEqual({
      status: 400,
      json: { error: "Pick a seated player to deal first." },
    });
    expect((await deal(table.pokerTableId, table.hostToken, "{")).status).toBe(400);
    expect(await deal(table.pokerTableId, table.hostToken, JSON.stringify({ dealerSeatNumber: 1 }))).toMatchObject({
      status: 200,
      json: { dealerSeatNumber: 1 },
    });
  });

  it("answers a player 403 until 30 seconds after the hand, then deals, and tells the wait in the table state", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { table, players } = await seated(repo, [["Ana"], ["Beto"]]);
    const refused = { status: 403, json: { error: "The host can still deal the next hand." } };
    expect(await deal(table.pokerTableId, players[1].participantToken)).toEqual(refused);
    expect((await deal(table.pokerTableId, "stranger")).status).toBe(403);
    expect((await deal(randomUUID(), players[1].participantToken)).status).toBe(404);

    const { json: hand } = await deal(table.pokerTableId, table.hostToken);
    await applyPlayerAction(repo, {
      pokerHandId: hand.pokerHandId, seatNumber: hand.currentActorSeatNumber, actionType: "FOLD", amount: null, idempotencyKey: randomUUID(),
    });
    const wait = async () => {
      const res = await stateRoute(
        new Request("http://localhost/state", { headers: { authorization: `Bearer ${players[1].participantToken}` } }),
        { params: { identifier: table.pokerTableId } }
      );
      return (await res.json()).continueAvailableInMs;
    };
    expect(await wait()).toBe(30_000);
    expect(await deal(table.pokerTableId, players[1].participantToken)).toEqual(refused);

    vi.setSystemTime(Date.now() + 30_000);
    expect(await wait()).toBe(0);
    expect(await deal(table.pokerTableId, players[1].participantToken)).toMatchObject({ status: 200, json: { handOrdinal: 2 } });
  });
});

describe("the action route", () => {
  let repo: Repo;

  beforeEach(() => {
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.members = new InMemoryGamingRepository();
    world.tokens = new Map();
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const act = async (pokerTableId: string, token: string, pokerHandId: string) => {
    const res = await actionRoute(
      new Request("http://localhost/action", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ pokerHandId, actionType: "FOLD", idempotencyKey: randomUUID() }),
      }),
      { params: { identifier: pokerTableId } }
    );
    return { status: res.status, json: await res.json() };
  };

  it("never lets the same chair of another table act on this table's hand", async () => {
    // The state now carries the seconds left on the turn, so "nothing changed" is only meaningful at one fixed moment.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T15:00:00.000Z"));
    const here = await seated(repo, [["Ana", 2], ["Beto", 4]]);
    const hand = await startHand(repo, here.table.pokerTableId);
    const actor = here.players.find((p) => p.seatNumber === hand.currentActorSeatNumber)!;
    const elsewhere = await seated(repo, [["Mallory", actor.seatNumber]]);
    const before = await getTableState(repo, here.table.pokerTableId, actor.participantToken);

    const refused = await act(elsewhere.table.pokerTableId, elsewhere.players[0].participantToken, hand.pokerHandId);
    // Exactly what a hand that does not exist answers.
    expect(refused).toEqual(await act(elsewhere.table.pokerTableId, elsewhere.players[0].participantToken, randomUUID()));
    expect(refused.status).toBe(404);
    expect(await getTableState(repo, here.table.pokerTableId, actor.participantToken)).toEqual(before);

    expect((await act(here.table.pokerTableId, actor.participantToken, hand.pokerHandId)).status).toBe(200);
  });

  afterEach(() => {
    vi.useRealTimers();
  });
});

describe("resume on another phone", () => {
  let repo: Repo;

  beforeEach(() => {
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.owners.clear();
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const notYours = { status: 404, json: { error: "You have no open table with that id." } };
  const resume = async (pokerTableId: string, token?: string) => {
    const res = await resumeRoute.POST(
      new Request("http://localhost/resume", { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {} }),
      { params: { identifier: pokerTableId } }
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    return { status: res.status, json: await res.json() };
  };
  async function owned() {
    const table = await createTable(repo);
    world.owners.set(`POKER_TABLE:${table.pokerTableId}`, "maya");
    return table;
  }

  it("gives the owner the host token, and no seat until the creator has sat down", async () => {
    const table = await owned();
    await joinTable(repo, table.roomCode, "Ana", 0);
    expect(await resume(table.pokerTableId, "account-maya")).toStrictEqual({
      status: 200,
      json: { pokerTableId: table.pokerTableId, roomCode: table.roomCode, hostToken: table.hostToken, seat: null },
    });
    expect(resumeRoute.dynamic).toBe("force-dynamic");
  });

  it("gives the creator's own seat back with its token, not another player's", async () => {
    const table = await owned();
    await joinTable(repo, table.roomCode, "Ana", 0);
    const mine = await joinTable(repo, table.roomCode, "Maya", 3, table.hostToken);
    expect((await resume(table.pokerTableId, "account-maya")).json.seat).toStrictEqual(mine);
  });

  it("asks an unsigned or unknown account to sign in", async () => {
    const table = await owned();
    for (const token of [undefined, "bad", table.hostToken]) {
      expect(await resume(table.pokerTableId, token)).toMatchObject({ status: 401, json: { code: "SIGN_IN_REQUIRED" } });
    }
  });

  it("answers the same for somebody else's, an unknown and a closed table", async () => {
    const table = await owned();
    expect(await resume(table.pokerTableId, "account-sam")).toEqual(notYours);
    expect(await resume(randomUUID(), "account-maya")).toEqual(notYours);
    expect(await resume("not-an-id", "account-maya")).toEqual(notYours);

    const unrecorded = await createTable(repo);
    world.owners.set(`SESSION:${unrecorded.pokerTableId}`, "maya");
    expect(await resume(unrecorded.pokerTableId, "account-maya")).toEqual(notYours);

    await closeTable(repo, table.pokerTableId);
    expect(await resume(table.pokerTableId, "account-maya")).toEqual(notYours);
  });
});

describe("the call to join_poker_table_atomically", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function realRepository() {
    const actual = await vi.importActual<typeof import("../lib/gaming/poker/db/supabasePokerRepository")>(
      "../lib/gaming/poker/db/supabasePokerRepository"
    );
    return new actual.SupabasePokerRepository("http://127.0.0.1:1", "synthetic-service-key");
  }

  function answer(status: number, body: unknown): Array<Record<string, unknown>> {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    });
    return sent;
  }

  const input = { pokerTableId: randomUUID(), displayName: "Ana", normalizedDisplayName: "ana", participantToken: "t" };
  const row = { poker_seat_id: "s", poker_table_id: "p", seat_number: 0, display_name: "Ana", stack: 1000 };

  it("sends p_is_host only for the creator's chair", async () => {
    const repo = await realRepository();
    const sent = answer(200, [row]);
    await repo.joinTable({ ...input, isHost: false });
    await repo.joinTable({ ...input, isHost: true });
    expect(sent[0]).not.toHaveProperty("p_is_host");
    expect(sent[1].p_is_host).toBe(true);
  });

  it("sends p_seat_number only when a chair was asked for, chair 0 included", async () => {
    const repo = await realRepository();
    const sent = answer(200, [row]);
    await repo.joinTable(input);
    await repo.joinTable({ ...input, seatNumber: 0 });
    expect(Object.keys(sent[0]).sort()).toEqual([
      "p_display_name", "p_joined_at", "p_normalized_display_name", "p_participant_token", "p_poker_seat_id", "p_poker_table_id",
    ]);
    expect(sent[1].p_seat_number).toBe(0);
  });

  it.each([
    ["P0001", "POKER_SEAT_TAKEN: that seat is already taken", PokerSeatTakenError],
    ["P0001", "POKER_SEAT_INVALID: that seat does not exist at this table", PokerInvalidSeatError],
    ["23505", 'duplicate key value violates unique constraint "poker_seats_table_seat_unique"', PokerSeatTakenError],
  ])("translates %s %s", async (code, message, errorClass) => {
    const repo = await realRepository();
    answer(400, { code, message });
    await expect(repo.joinTable({ ...input, seatNumber: 1 })).rejects.toBeInstanceOf(errorClass);
  });
});
