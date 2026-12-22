/** "Mis salas": an account lists and closes only the rooms it opened, and the record never stands in the way of opening one. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { closeMyRoom } from "@/lib/gaming/myRooms";
import { listedExperience, recordRoomOwner, type RoomOwnerRepository, type RoomRef } from "@/lib/gaming/roomOwners";
import { createTable } from "@/lib/gaming/poker/createTable";
import { joinTable } from "@/lib/gaming/poker/joinTable";
import { startHand } from "@/lib/gaming/poker/startHand";
import { InMemoryPokerRepository } from "@/lib/gaming/poker/db/inMemoryPokerRepository";
import { createSession } from "@/lib/session/createSession";
import { InMemorySessionRepository } from "@/lib/session/db/inMemorySessionRepository";
import { setSessionCapabilities } from "@/lib/session/setSessionCapabilities";

function ownersDouble(): RoomOwnerRepository {
  const rows = new Map<string, string>();
  const key = (room: RoomRef) => room.kind + ":" + room.id;
  return {
    record: async (room, user) => void rows.set(key(room), user),
    owner: async (room) => rows.get(key(room)) ?? null,
    openRooms: async () => [],
  };
}
const world = () => ({ owners: ownersDouble(), sessions: new InMemorySessionRepository(), poker: new InMemoryPokerRepository() });

async function session(repos: ReturnType<typeof world>, capability: string, owner: string): Promise<RoomRef> {
  const created = await createSession(repos.sessions);
  await setSessionCapabilities(repos.sessions, created.sessionId, created.hostToken, [capability]);
  const room = { kind: "SESSION" as const, id: created.sessionId };
  await repos.owners.record(room, owner);
  return room;
}

describe("my rooms", () => {
  it("closes my own session and table, and answers the same for anyone else's", async () => {
    const repos = world();
    const trivia = await session(repos, "TRIVIA", "ana");
    const table = { kind: "POKER_TABLE" as const, id: (await createTable(repos.poker)).pokerTableId };
    await repos.owners.record(table, "ana");

    for (const room of [trivia, table]) expect(await closeMyRoom(repos, "beto", room)).toBe("NOT_FOUND");
    expect((await repos.sessions.getSessionById(trivia.id))!.state).not.toBe("SESSION_COMPLETE");
    expect((await repos.poker.getTableById(table.id))!.closedAt).toBeNull();

    for (const room of [trivia, table]) expect(await closeMyRoom(repos, "ana", room)).toBe("CLOSED");
    expect((await repos.sessions.getSessionById(trivia.id))!.state).toBe("SESSION_COMPLETE");
    expect((await repos.poker.getTableById(table.id))!.closedAt).not.toBeNull();
    expect(await closeMyRoom(repos, "ana", trivia)).toBe("CLOSED"); // closing twice is not an error
  });

  it("closes my own table in the middle of a hand too: the way to end a table from another phone when somebody stopped playing", async () => {
    const repos = world();
    const created = await createTable(repos.poker);
    for (const name of ["Ana", "Beto"]) await joinTable(repos.poker, created.roomCode, name);
    await startHand(repos.poker, created.pokerTableId);
    const table = { kind: "POKER_TABLE" as const, id: created.pokerTableId };
    await repos.owners.record(table, "ana");

    expect(await closeMyRoom(repos, "beto", table)).toBe("NOT_FOUND");
    expect((await repos.poker.getTableById(table.id))!.closedAt).toBeNull();
    expect(await closeMyRoom(repos, "ana", table)).toBe("CLOSED");
    expect((await repos.poker.getTableById(table.id))!.closedAt).not.toBeNull();
  });

  it("never closes a session of another kind, such as a voting contest", async () => {
    const repos = world();
    const voting = await session(repos, "VOTING", "ana");
    expect(await closeMyRoom(repos, "ana", voting)).toBe("NOT_FOUND");
    expect((await repos.sessions.getSessionById(voting.id))!.state).not.toBe("SESSION_COMPLETE");
    expect(["TRIVIA", "QUIZ", "DUEL"].map((c) => listedExperience([c]))).toEqual(["TRIVIA", "QUIZ", "DUEL"]);
    expect(listedExperience(["VOTING"])).toBeNull();
  });

  it("a record that cannot be written does not fail the room", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...ownersDouble(), record: async () => Promise.reject(Object.assign(new Error("no table"), { code: "PGRST205" })) };
    await expect(recordRoomOwner(broken, { kind: "SESSION", id: "x" }, "ana")).resolves.toBeUndefined();
    log.mockRestore();
  });

  it("the table is for the server only", () => {
    const sql = readFileSync("supabase/migrations/20261214210000_room_owners.sql", "utf8");
    expect(sql).toContain("enable row level security");
    expect(sql).toContain("revoke all on gaming_room_owners from public, anon, authenticated;");
    expect(sql).not.toMatch(/create policy|\bdrop\b|alter table (?!gaming_room_owners)/i);
  });
});
