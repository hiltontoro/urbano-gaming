/**
 * Tables with history: every seat belongs to a signed-in URBANO Gaming member. Covers the domain (createTable, joinTable), the
 * in-memory repository, the two routes (create and join), the table state, and the calls the Supabase repository makes. The
 * SQL functions themselves need a real database (pokerSupabaseRepository.contract.test.ts).
 *
 * What is pinned here: at the DOMAIN an ordinary table is untouched (no account looked up unless a name is refused, no account
 * stored), and through the join ROUTE every table needs an account (Founder, 2026-12-27: nobody plays without one), which seats
 * under its own name; a table with history seats a member under the member's own name, gives a member who already sits their
 * own seat back, never lets one member hold two seats, and keeps two different members who share a name apart.
 */
import { randomUUID } from "crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { InMemoryGamingRepository } from "../lib/gaming/db/inMemoryGamingRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { startHand } from "../lib/gaming/poker/startHand";
import {
  PokerAccountRequiredError,
  PokerDisplayNameTakenError,
  PokerProfileIncompleteError,
  PokerSeatTakenError,
  PokerTableFullError,
} from "../lib/gaming/poker/types";
import type { PokerMemberIdentity } from "../lib/gaming/poker/types";
import { POST as joinRoute } from "../app/api/gaming/poker/tables/[identifier]/join/route";
import { POST as createRoute } from "../app/api/gaming/poker/tables/route";

const world = vi.hoisted(() => ({ repo: null as unknown, members: null as unknown }));
vi.mock("@/lib/gaming/poker/db/supabasePokerRepository", () => ({
  SupabasePokerRepository: function () {
    return world.repo;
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
// Opening a table needs a signed-in creator (the same rule as before); the owner record is not what is under test here.
vi.mock("@/lib/gaming/hostSignIn", () => ({
  signedInHost: async () => ({ authUserId: "creator-auth-user" }),
}));
vi.mock("@/lib/gaming/roomOwners", () => ({
  SupabaseRoomOwnerRepository: function () {
    return {};
  },
  recordRoomOwner: async () => undefined,
}));

const member = (id: string, name: string): PokerMemberIdentity => ({ status: "member", gamingMemberId: id, displayName: name });
const asMember = (id: string, name: string) => async (): Promise<PokerMemberIdentity> => member(id, name);

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-for-tests");
});

describe("opening a table", () => {
  it("is an ordinary table unless history is asked for with an explicit true", async () => {
    const repo = new InMemoryPokerRepository();
    expect((await createTable(repo)).recordsHistory).toBe(false);
    expect((await createTable(repo, { recordsHistory: false })).recordsHistory).toBe(false);
    expect((await createTable(repo, { recordsHistory: "yes" as unknown as boolean })).recordsHistory).toBe(false);
    expect((await createTable(repo, { recordsHistory: true })).recordsHistory).toBe(true);
  });

  it("the table state says whether the table keeps history", async () => {
    const repo = new InMemoryPokerRepository();
    const plain = await createTable(repo);
    const kept = await createTable(repo, { recordsHistory: true });
    expect((await getTableState(repo, plain.pokerTableId, plain.hostToken)).recordsHistory).toBe(false);
    expect((await getTableState(repo, kept.pokerTableId, kept.hostToken)).recordsHistory).toBe(true);
  });
});

describe("an ordinary table", () => {
  it("still seats guests by the name they typed, never asks who is calling and never stores an account", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    const resolveMember = vi.fn(async () => member("m1", "Should Not Be Used"));
    const seat = await joinTable(repo, table.roomCode, "Guest Ana", undefined, undefined, resolveMember);
    expect(resolveMember).not.toHaveBeenCalled();
    expect(seat.displayName).toBe("Guest Ana");
    // An ordinary table's answer keeps exactly the shape it always had.
    expect(Object.keys(seat).sort()).toEqual(["displayName", "participantToken", "pokerSeatId", "pokerTableId", "seatNumber", "stack"]);
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    expect(seats.map((s) => s.gamingMemberId)).toEqual([null]);
  });

  it("does not store an account even if one is offered to the repository", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await repo.joinTable({
      pokerTableId: table.pokerTableId,
      displayName: "Ana",
      normalizedDisplayName: "ana",
      participantToken: "t",
      gamingMemberId: "m1",
    });
    expect((await repo.listSeatsForTable(table.pokerTableId))[0].gamingMemberId).toBeNull();
  });

  it("without a typed name is refused as before (an empty name)", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await expect(joinTable(repo, table.roomCode, undefined)).rejects.toMatchObject({ name: "PokerEmptyDisplayNameError" });
  });
});

describe("an ordinary table, the same account coming back", () => {
  // A seat at an ordinary table is never tied to an account and its key lives only in the tab that took it: close the tab and the
  // seat is a stranger's, with the account's name on it. The page locks the name field to the account's own, so without this the
  // person could not get in at all.
  it("seats an account whose own name is already seated as «Name 2», «Name 3» …, and still ties the seat to nobody", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await joinTable(repo, table.roomCode, "Hilton"); // the seat whose key was lost
    const resolveMember = vi.fn(asMember("m1", "Hilton"));
    const first = await joinTable(repo, table.roomCode, "Hilton", undefined, undefined, resolveMember);
    const second = await joinTable(repo, table.roomCode, "hilton", undefined, undefined, resolveMember);
    expect([first.displayName, second.displayName]).toEqual(["Hilton 2", "hilton 3"]);
    expect(Object.keys(first).sort()).toEqual(["displayName", "participantToken", "pokerSeatId", "pokerTableId", "seatNumber", "stack"]);
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.gamingMemberId)).toEqual([null, null, null]);
    expect(first.stack).toBe(table.startingStack);
  });

  it("asks who is calling only because the name is refused anyway: never when it is free", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    const resolveMember = vi.fn(asMember("m1", "Hilton"));
    await joinTable(repo, table.roomCode, "Hilton", undefined, undefined, resolveMember);
    expect(resolveMember).not.toHaveBeenCalled();
    await joinTable(repo, table.roomCode, "Hilton", undefined, undefined, resolveMember);
    expect(resolveMember).toHaveBeenCalledTimes(1);
  });

  it("reads the account's name the way names are read, and cuts the number in without going over the limit", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    const long = "x".repeat(40);
    await joinTable(repo, table.roomCode, "JOSÉ");
    await joinTable(repo, table.roomCode, long);
    // the table refuses the very same letters; the account is recognised even though its name is spelled without the accent
    const accent = await joinTable(repo, table.roomCode, "JOSÉ", undefined, undefined, asMember("m1", "Jose"));
    const full = await joinTable(repo, table.roomCode, long, undefined, undefined, asMember("m2", `${long}${long}`));
    expect(accent.displayName).toBe("JOSÉ 2");
    expect(full.displayName).toHaveLength(40);
    expect(full.displayName.endsWith(" 2")).toBe(true);
  });

  it("goes on past a number that is taken too, up to the table's chairs", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    for (const name of ["Hilton", "Hilton 2", "Hilton 3", "Hilton 4"]) await joinTable(repo, table.roomCode, name);
    const seat = await joinTable(repo, table.roomCode, "Hilton", undefined, undefined, asMember("m1", "Hilton"));
    expect(seat.displayName).toBe("Hilton 5");
  });

  it("is only for the account's OWN name: a guest, another account's name, an unfinished profile or no account is still refused", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await joinTable(repo, table.roomCode, "Ana");
    const refused = (resolveMember?: () => Promise<PokerMemberIdentity>) => joinTable(repo, table.roomCode, "Ana", undefined, undefined, resolveMember);
    await expect(refused()).rejects.toBeInstanceOf(PokerDisplayNameTakenError);
    await expect(refused(async () => ({ status: "guest" }))).rejects.toBeInstanceOf(PokerDisplayNameTakenError);
    await expect(refused(async () => ({ status: "profile_incomplete" }))).rejects.toBeInstanceOf(PokerDisplayNameTakenError);
    await expect(refused(asMember("m2", "Beto"))).rejects.toBeInstanceOf(PokerDisplayNameTakenError); // typed Ana, but the account is Beto
    await expect(refused(async () => { throw new Error("the lookup failed"); })).rejects.toThrow("the lookup failed");
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(1);
  });

  it("hands the repository no account to tie the seat to, and passes any other failure straight on, at either kind of table", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await joinTable(repo, table.roomCode, "Hilton");
    const spy = vi.spyOn(repo, "joinTable");
    const seat = await joinTable(repo, table.roomCode, "Hilton", undefined, undefined, asMember("m1", "Hilton"));
    expect(seat.displayName).toBe("Hilton 2");
    expect(spy).toHaveBeenCalledTimes(2); // refused as «Hilton», seated as «Hilton 2»
    for (const [input] of spy.mock.calls) expect(input, "no account in the seat").not.toHaveProperty("gamingMemberId");
    // a failure that is not a taken name is the answer at once, whoever is asking
    spy.mockClear();
    spy.mockRejectedValueOnce(new Error("the database is down"));
    await expect(joinTable(repo, table.roomCode, "Hilton", undefined, undefined, asMember("m1", "Hilton"))).rejects.toThrow("the database is down");
    expect(spy).toHaveBeenCalledTimes(1);
    const history = await createTable(repo, { recordsHistory: true });
    spy.mockClear();
    spy.mockRejectedValueOnce(new Error("the database is down"));
    await expect(joinTable(repo, history.roomCode, undefined, undefined, undefined, asMember("m2", "Beto"))).rejects.toThrow("the database is down");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("changes nothing at a table with history, where the member's own seat comes back as it always did", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const a = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m1", "Hilton"));
    const again = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m1", "Hilton"));
    expect([a.displayName, again.displayName, again.pokerSeatId === a.pokerSeatId]).toEqual(["Hilton", "Hilton", true]);
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(1);
    // a second member with the same name is numbered as before, and the table asks who is calling once, not again for the name
    const lookup = vi.fn(asMember("m2", "Hilton"));
    const other = await joinTable(repo, table.roomCode, undefined, undefined, undefined, lookup);
    expect(other.displayName).toBe("Hilton 2");
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe("a table with history", () => {
  it("refuses a guest, and an account that has not finished its profile", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    await expect(joinTable(repo, table.roomCode, "Guest Ana")).rejects.toBeInstanceOf(PokerAccountRequiredError);
    await expect(joinTable(repo, table.roomCode, "Guest Ana", undefined, undefined, async () => ({ status: "guest" }))).rejects.toBeInstanceOf(
      PokerAccountRequiredError
    );
    await expect(
      joinTable(repo, table.roomCode, "Guest Ana", undefined, undefined, async () => ({ status: "invalid_token" }))
    ).rejects.toBeInstanceOf(PokerAccountRequiredError);
    await expect(
      joinTable(repo, table.roomCode, undefined, undefined, undefined, async () => ({ status: "profile_incomplete" }))
    ).rejects.toBeInstanceOf(PokerProfileIncompleteError);
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(0);
  });

  it("seats a member under the member's own name, whatever name was typed, and ties the seat to the account", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const seat = await joinTable(repo, table.roomCode, "Somebody Else", 2, undefined, asMember("m1", "Carlos Mejía"));
    expect(seat.displayName).toBe("Carlos Mejía");
    expect(seat.seatNumber).toBe(2);
    expect(seat.recovered).toBe(false);
    const [stored] = await repo.listSeatsForTable(table.pokerTableId);
    expect(stored.gamingMemberId).toBe("m1");
  });

  it("works with no typed name at all", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const seat = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m1", "Carlos"));
    expect(seat.displayName).toBe("Carlos");
  });

  it("gives a member who already sits their own seat back: same chair, same token, nothing added", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const first = await joinTable(repo, table.roomCode, undefined, 3, undefined, asMember("m1", "Carlos"));
    const again = await joinTable(repo, table.roomCode, undefined, 0, undefined, asMember("m1", "Carlos"));
    expect(again.pokerSeatId).toBe(first.pokerSeatId);
    expect(again.participantToken).toBe(first.participantToken);
    expect(again.seatNumber).toBe(3);
    expect(again.recovered).toBe(true);
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(1);
  });

  it("gives the seat back even when the table has filled up meanwhile", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true, maxSeats: 2 });
    const mine = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m1", "Ana"));
    await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m2", "Beto"));
    await expect(joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m3", "Cris"))).rejects.toBeInstanceOf(
      PokerTableFullError
    );
    const back = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m1", "Ana"));
    expect(back.participantToken).toBe(mine.participantToken);
  });

  it("keeps the chair rules: a taken chair is still taken", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    await joinTable(repo, table.roomCode, undefined, 1, undefined, asMember("m1", "Ana"));
    await expect(joinTable(repo, table.roomCode, undefined, 1, undefined, asMember("m2", "Beto"))).rejects.toBeInstanceOf(PokerSeatTakenError);
  });

  it("seats two different members who share a name, the second as «Name 2»", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const a = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m1", "Carlos"));
    const b = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m2", "carlos"));
    const c = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m3", "Carlos"));
    expect([a.displayName, b.displayName, c.displayName]).toEqual(["Carlos", "carlos 2", "Carlos 3"]);
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    expect(seats.map((s) => s.gamingMemberId)).toEqual(["m1", "m2", "m3"]);
  });

  it("cuts a very long profile name instead of locking the member out", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const seat = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m1", "x".repeat(80)));
    expect(seat.displayName).toHaveLength(40);
  });

  it("an ordinary table keeps refusing a second guest with the same name", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await joinTable(repo, table.roomCode, "Ana");
    await expect(joinTable(repo, table.roomCode, "ana")).rejects.toBeInstanceOf(PokerDisplayNameTakenError);
  });

  it("the repository itself refuses a join without a member", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const record = await repo.getTableById(table.pokerTableId);
    await expect(
      repo.joinTable({ pokerTableId: record!.pokerTableId, displayName: "Ana", normalizedDisplayName: "ana", participantToken: "t" })
    ).rejects.toBeInstanceOf(PokerAccountRequiredError);
  });
});

describe("the routes", () => {
  let members: InMemoryGamingRepository;
  let repo: InMemoryPokerRepository;

  async function signUp(name: string): Promise<{ token: string; gamingMemberId: string }> {
    const authUserId = randomUUID();
    const record = await members.createGamingMember(authUserId, name);
    return { token: `account-${authUserId}`, gamingMemberId: record.gamingMemberId };
  }

  const join = (roomCode: string, body: Record<string, unknown>, token?: string) =>
    joinRoute(
      new Request(`http://localhost/api/gaming/poker/tables/${roomCode}/join`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      }),
      { params: { identifier: roomCode } }
    );

  beforeEach(() => {
    members = new InMemoryGamingRepository();
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.members = members;
  });

  it("the creator opens a table with history by asking for it, and an ordinary one otherwise", async () => {
    const kept = await createRoute(
      new Request("http://localhost/api/gaming/poker/tables", { method: "POST", body: JSON.stringify({ recordsHistory: true }) })
    );
    expect(kept.status).toBe(201);
    expect((await kept.json()).recordsHistory).toBe(true);
    const plain = await createRoute(new Request("http://localhost/api/gaming/poker/tables", { method: "POST", body: "{}" }));
    expect((await plain.json()).recordsHistory).toBe(false);
    const sneaky = await createRoute(
      new Request("http://localhost/api/gaming/poker/tables", { method: "POST", body: JSON.stringify({ recordsHistory: "true" }) })
    );
    expect((await sneaky.json()).recordsHistory).toBe(false);
  });

  // Nobody sits down without an account, at any table (Founder, 2026-12-27): the route asks before it looks at anything else.
  it("every table's join answers 401 to a guest and to a bad token, and 403 to an unfinished profile, before it looks at the room or the body", async () => {
    const ordinary = await createTable(repo);
    const history = await createTable(repo, { recordsHistory: true });
    for (const table of [ordinary, history]) {
      const guest = await join(table.roomCode, { displayName: "Guest Ana" });
      expect(guest.status).toBe(401);
      expect(await guest.json()).toEqual({ code: "POKER_ACCOUNT_REQUIRED", error: "Sign in with your URBANO Gaming account to sit at this table." });
      for (const token of ["garbage-token", "stale.jwt.token"]) {
        expect((await join(table.roomCode, { displayName: "Guest Ana" }, token)).status, token).toBe(401);
      }
      const noProfile = await join(table.roomCode, { displayName: "Guest Ana" }, `account-${randomUUID()}`);
      expect(noProfile.status).toBe(403);
      expect((await noProfile.json()).code).toBe("POKER_PROFILE_INCOMPLETE");
      expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(0);
    }
    // not a bearer token at all
    const basic = await joinRoute(
      new Request("http://localhost/join", { method: "POST", headers: { authorization: "Basic abc" }, body: JSON.stringify({ displayName: "Ana" }) }),
      { params: { identifier: ordinary.roomCode } }
    );
    expect(basic.status).toBe(401);
    // a room that does not exist, and a body that is not JSON, are not looked at before the account
    expect((await join("ZZZZZZ", { displayName: "Ana" })).status).toBe(401);
    const broken = await joinRoute(new Request("http://localhost/join", { method: "POST", body: "{nope" }), { params: { identifier: ordinary.roomCode } });
    expect(broken.status).toBe(401);
    // and the same account, once signed in, gets the usual answers
    const ana = await signUp("Ana");
    expect((await join("ZZZZZZ", {}, ana.token)).status).toBe(404);
    const noJson = await joinRoute(
      new Request("http://localhost/join", { method: "POST", headers: { authorization: `Bearer ${ana.token}` }, body: "{nope" }),
      { params: { identifier: ordinary.roomCode } }
    );
    expect(noJson.status).toBe(400);
  });

  it("an ordinary table seats the account under its OWN name, whatever name the body carries, and ties the seat to nobody", async () => {
    const table = await createTable(repo);
    const ana = await signUp("Ana Pérez");
    const res = await join(table.roomCode, { displayName: "Somebody Else", seatNumber: 2 }, ana.token);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.displayName).toBe("Ana Pérez");
    expect(body.seatNumber).toBe(2);
    expect(Object.keys(body).sort()).toEqual(["displayName", "participantToken", "pokerSeatId", "pokerTableId", "seatNumber", "stack"]);
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => [s.displayName, s.gamingMemberId])).toEqual([["Ana Pérez", null]]);
    // no name in the body at all is just as good, and a name that is not even text is not a mistake any more
    const beto = await signUp("Beto");
    expect((await (await join(table.roomCode, {}, beto.token)).json()).displayName).toBe("Beto");
    const caro = await signUp("Caro");
    expect((await (await join(table.roomCode, { displayName: 7 }, caro.token)).json()).displayName).toBe("Caro");
  });

  it("an ordinary table cuts a long account name to what a seat holds", async () => {
    const table = await createTable(repo);
    const long = await signUp("L".repeat(60));
    const body = await (await join(table.roomCode, {}, long.token)).json();
    expect(body.displayName).toBe("L".repeat(40));
    // the same account coming back is still recognised by its cut name, and is numbered without going over the limit
    const again = await (await join(table.roomCode, {}, long.token)).json();
    expect(again.displayName).toHaveLength(40);
    expect(again.displayName.endsWith(" 2")).toBe(true);
  });

  it("an account whose seat lost its key (a closed tab) comes back to an ordinary table as «Name 2»", async () => {
    const table = await createTable(repo);
    const hilton = await signUp("Hilton");
    expect((await (await join(table.roomCode, {}, hilton.token)).json()).displayName).toBe("Hilton");
    const back = await join(table.roomCode, {}, hilton.token);
    expect(back.status).toBe(201);
    expect((await back.json()).displayName).toBe("Hilton 2");
  });

  it("the pages, and the Spanish, know the exact words the server refuses a guest with", () => {
    const words = new PokerAccountRequiredError().message;
    expect(words).toBe("Sign in with your URBANO Gaming account to sit at this table.");
    for (const file of ["public/participant.html", "public/poker-table.html", "public/sessionSpanish.js"]) {
      expect(readFileSync(path.join(process.cwd(), file), "utf8"), file).toContain(`"${words}"`);
    }
  });

  it("a table with history answers 401 to a guest and to a bad token, 403 to an unfinished profile", async () => {
    const table = await createTable(repo, { recordsHistory: true });
    const guest = await join(table.roomCode, { displayName: "Guest Ana" });
    expect(guest.status).toBe(401);
    expect((await guest.json()).code).toBe("POKER_ACCOUNT_REQUIRED");
    const bad = await join(table.roomCode, {}, "garbage-token");
    expect(bad.status).toBe(401);
    const noProfile = await join(table.roomCode, {}, `account-${randomUUID()}`);
    expect(noProfile.status).toBe(403);
    expect((await noProfile.json()).code).toBe("POKER_PROFILE_INCOMPLETE");
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(0);
  });

  it("a table with history seats a signed-in member by profile name, and answers the same member with the same seat", async () => {
    const table = await createTable(repo, { recordsHistory: true });
    const carlos = await signUp("Carlos Mejía");
    const first = await join(table.roomCode, { seatNumber: 4 }, carlos.token);
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({ displayName: "Carlos Mejía", seatNumber: 4, recovered: false });
    const second = await join(table.roomCode, { seatNumber: 1 }, carlos.token);
    expect(second.status).toBe(201);
    const secondBody = await second.json();
    expect(secondBody).toMatchObject({ pokerSeatId: firstBody.pokerSeatId, participantToken: firstBody.participantToken, seatNumber: 4, recovered: true });
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.gamingMemberId)).toEqual([carlos.gamingMemberId]);
  });

  it("once the first hand is dealt a new member is answered 409, and the member who sits there still gets their seat back", async () => {
    const table = await createTable(repo, { recordsHistory: true });
    const ana = await signUp("Ana");
    const ben = await signUp("Ben");
    const late = await signUp("Late");
    expect((await join(table.roomCode, {}, ana.token)).status).toBe(201);
    expect((await join(table.roomCode, {}, ben.token)).status).toBe(201);
    await startHand(repo, table.pokerTableId);
    const refused = await join(table.roomCode, {}, late.token);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/already started/);
    const back = await join(table.roomCode, {}, ana.token);
    expect(back.status).toBe(201);
    expect((await back.json()).recovered).toBe(true);
  });

  it("never sends a member id to anybody: not in the join answer, not in the table state", async () => {
    const table = await createTable(repo, { recordsHistory: true });
    const carlos = await signUp("Carlos");
    const body = await (await join(table.roomCode, {}, carlos.token)).json();
    expect(JSON.stringify(body)).not.toContain(carlos.gamingMemberId);
    const state = await getTableState(repo, table.pokerTableId, body.participantToken);
    expect(JSON.stringify(state)).not.toContain(carlos.gamingMemberId);
  });
});

describe("the Supabase repository's calls", () => {
  function fakeClient() {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const row = {
      poker_seat_id: "s1",
      poker_table_id: "t1",
      seat_number: 0,
      display_name: "Ana",
      normalized_display_name: "ana",
      participant_token: "tok",
      joined_at: "2026-12-22T00:00:00Z",
      stack: 1000,
    };
    const client = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return { data: fn === "join_poker_table_atomically" ? [row] : null, error: null };
      },
    };
    return { client, calls };
  }

  async function realRepo(client: unknown) {
    const actual = await vi.importActual<typeof import("../lib/gaming/poker/db/supabasePokerRepository")>(
      "../lib/gaming/poker/db/supabasePokerRepository"
    );
    const repo = new actual.SupabasePokerRepository("http://127.0.0.1:1", "synthetic-service-key");
    (repo as unknown as { client: unknown }).client = client;
    return repo;
  }

  const record = (recordsHistory: boolean) => ({
    pokerTableId: "t1",
    roomCode: "ABCDEF",
    hostToken: "h",
    maxSeats: 6,
    closedAt: null,
    createdAt: "2026-12-22T00:00:00Z",
    startingStack: 1000,
    smallBlind: 5,
    bigBlind: 10,
    recordsHistory,
    tournament: null,
    tournamentStartedAt: null,
  });

  it("creates an ordinary table with the seven arguments the database has always known, and a table with history with one more", async () => {
    const { client, calls } = fakeClient();
    const repo = await realRepo(client);
    await repo.createTable(record(false));
    await repo.createTable(record(true));
    expect(Object.keys(calls[0].args)).not.toContain("p_records_history");
    expect(calls[1].args.p_records_history).toBe(true);
  });

  it("joins an ordinary seat without the new argument, and a member's seat with it", async () => {
    const { client, calls } = fakeClient();
    const repo = await realRepo(client);
    const base = { pokerTableId: "t1", displayName: "Ana", normalizedDisplayName: "ana", participantToken: "tok" };
    await repo.joinTable(base);
    await repo.joinTable({ ...base, gamingMemberId: "m1" });
    expect(Object.keys(calls[0].args)).not.toContain("p_gaming_member_id");
    expect(calls[1].args.p_gaming_member_id).toBe("m1");
  });

  it("writes a finishing place only into a seat that has none yet, one seat at a time, and reads places back", async () => {
    const updates: Array<{ values: Record<string, unknown>; filters: Array<[string, string, unknown]> }> = [];
    const client = {
      from: (table: string) => {
        expect(table).toBe("poker_seats");
        const entry = { values: {} as Record<string, unknown>, filters: [] as Array<[string, string, unknown]> };
        const chain: Record<string, unknown> = {
          update: (values: Record<string, unknown>) => ((entry.values = values), updates.push(entry), chain),
          eq: (column: string, value: unknown) => (entry.filters.push(["eq", column, value]), chain),
          is: (column: string, value: unknown) => (entry.filters.push(["is", column, value]), chain),
          then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }),
        };
        return chain;
      },
    };
    const repo = await realRepo(client);
    await repo.recordStandings({
      pokerTableId: "t1",
      standings: [
        { seatNumber: 2, finishPlace: 3, bustedHandOrdinal: 4 },
        { seatNumber: 0, finishPlace: 1, bustedHandOrdinal: null },
      ],
    });
    expect(updates.map((u) => u.values)).toEqual([
      { finish_place: 3, busted_hand_ordinal: 4 },
      { finish_place: 1, busted_hand_ordinal: null },
    ]);
    for (const u of updates) {
      expect(u.filters).toContainEqual(["eq", "poker_table_id", "t1"]);
      expect(u.filters).toContainEqual(["is", "finish_place", null]);
    }
    expect(updates.map((u) => u.filters.find((f) => f[1] === "seat_number")![2])).toEqual([2, 0]);
  });

  it("a failed write is raised to the caller (the caller decides it must not matter)", async () => {
    const chain: Record<string, unknown> = {
      update: () => chain,
      eq: () => chain,
      is: () => chain,
      then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: new Error("database unavailable") }),
    };
    const repo = await realRepo({ from: () => chain });
    await expect(repo.recordStandings({ pokerTableId: "t1", standings: [{ seatNumber: 0, finishPlace: 1, bustedHandOrdinal: null }] })).rejects.toThrow(
      "database unavailable"
    );
  });
});
