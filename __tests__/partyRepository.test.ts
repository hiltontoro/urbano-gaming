import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { addPlayer, createMatch, startMatch, submitSlips, assignTeamsManual } from "../lib/papelitos/match";
import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import { InMemoryRoomRepository, InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { RoomCodeRegistryCollisionError } from "../lib/rooms/types";
import { hashMemberToken, newMemberToken } from "../lib/party/memberToken";
import { describePartyRepositoryContract } from "./helpers/partyRepositoryContract";

describePartyRepositoryContract("in-memory", () => {
  const registry = new InMemoryRoomStore();
  const rooms = new InMemoryRoomRepository(registry);
  const repo = new InMemoryPartyRepository(registry);
  return {
    repo,
    async expireSeatRecovery(memberId) {
      repo.expireSeatRecovery(memberId);
    },
    async registryLookup(code) {
      const row = await rooms.findByRoomCode(code);
      return row ? { runtimeType: row.runtimeType, runtimeId: row.runtimeId } : null;
    },
    async occupyCode(code) {
      registry.register(code, "SESSION", randomUUID());
    },
    async newAccountId() {
      return randomUUID();
    },
  };
});

describe("in-memory only: the clock and the abandoned-match purge", () => {
  it("cancels a match nobody touched for the idle time, erases its texts, and leaves fresh and finished ones alone", async () => {
    let now = 1_800_000_000_000;
    const repo = new InMemoryPartyRepository(new InMemoryRoomStore(), () => now);

    async function room(name: string) {
      const token = newMemberToken();
      const memberId = randomUUID();
      const roomId = randomUUID();
      await repo.createRoom({
        roomId,
        roomCode: "Q" + randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase(),
        memberId,
        displayName: name,
        accountId: null,
        tokenHash: hashMemberToken(token),
      });
      return { roomId, hostId: memberId };
    }

    function started(roomId: string, hostId: string): ReturnType<typeof startMatch> {
      const ids = [hostId, randomUUID(), randomUUID(), randomUUID()];
      let m = createMatch({
        id: randomUUID(),
        roomId,
        host: { memberId: hostId, displayName: "Host" },
        config: { slipsPerPlayer: 1 },
        now,
      });
      ids.slice(1).forEach((id, i) => {
        m = addPlayer(m, { memberId: id, displayName: `P${i}` });
      });
      m = assignTeamsManual(m, hostId, { teams: [{ memberIds: [ids[0], ids[1]] }, { memberIds: [ids[2], ids[3]] }] });
      ids.forEach((id, i) => {
        m = submitSlips(m, id, [`Palabra ${i}`]);
      });
      return startMatch(m, hostId, now);
    }

    const stale = await room("Vieja");
    const staleMatch = await repo.createMatch(createMatch({ id: randomUUID(), roomId: stale.roomId, host: { memberId: stale.hostId, displayName: "Vieja" }, now }));
    const playing = started(stale.roomId, stale.hostId);
    await repo.saveMatch(staleMatch.match.id, 1, { ...playing, id: staleMatch.match.id });

    const day = 24 * 60 * 60 * 1000;
    now += day + 1;

    const fresh = await room("Nueva");
    const freshMatch = await repo.createMatch(createMatch({ id: randomUUID(), roomId: fresh.roomId, host: { memberId: fresh.hostId, displayName: "Nueva" }, now }));

    expect(repo.purgeAbandonedMatches(day)).toBe(1);

    const purged = await repo.getMatch(staleMatch.match.id);
    expect(purged!.match.status).toBe("CANCELLED");
    expect(purged!.match.slips).toEqual([]);
    expect(purged!.match.submissions).toEqual({});
    expect(purged!.match.turn).toBeNull();
    expect(purged!.match.finishedAt).toBe(now);
    expect(purged!.version).toBe(3);
    expect(JSON.stringify(purged!.match)).not.toContain("Palabra");
    expect((await repo.getMatch(freshMatch.match.id))!.match.status).toBe("SETUP");
    // Running it again changes nothing: a cancelled match is not touched twice.
    expect(repo.purgeAbandonedMatches(day)).toBe(0);
    expect((await repo.getMatch(staleMatch.match.id))!.version).toBe(3);
  });

  it("ends and erases a room nobody touched for the idle time, keeping only its code (PR-8)", async () => {
    let now = 1_800_000_000_000;
    const registry = new InMemoryRoomStore();
    const repo = new InMemoryPartyRepository(registry, () => now);
    const day = 24 * 60 * 60 * 1000;

    async function open(name: string) {
      const token = newMemberToken();
      const memberId = randomUUID();
      const roomId = randomUUID();
      const roomCode = "I" + randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
      await repo.createRoom({ roomId, roomCode, memberId, displayName: name, accountId: null, tokenHash: hashMemberToken(token) });
      return { roomId, roomCode, memberId, tokenHash: hashMemberToken(token) };
    }

    const stale = await open("Vieja");
    const staleMatch = await repo.createMatch(
      createMatch({ id: randomUUID(), roomId: stale.roomId, host: { memberId: stale.memberId, displayName: "Vieja" }, now })
    );
    const played = await open("Jugada");
    const joined = await open("Unida");

    now += day + 1;
    // Touched after the others went quiet: a match saved, and a person who joined.
    await repo.createMatch(
      createMatch({ id: randomUUID(), roomId: played.roomId, host: { memberId: played.memberId, displayName: "Jugada" }, now })
    );
    const late = newMemberToken();
    await repo.joinRoom({
      roomCode: joined.roomCode,
      memberId: randomUUID(),
      displayName: "Tarde",
      accountId: null,
      tokenHash: hashMemberToken(late),
    });
    const fresh = await open("Fresca");

    expect(repo.purgeIdleRooms(day)).toBe(1);

    const gone = await repo.getRoom(stale.roomId);
    expect(gone!.status).toBe("CLOSED");
    expect(gone!.members).toEqual([]);
    expect(gone!.hostMemberId).toBeNull();
    expect(gone!.activeMatch).toBeNull();
    expect(await repo.getMatch(staleMatch.match.id)).toBeNull();
    expect(await repo.findMemberByTokenHash(stale.tokenHash)).toBeNull();
    expect(registry.findByRoomCode(stale.roomCode)).not.toBeNull();

    for (const alive of [played, joined, fresh]) {
      expect((await repo.getRoom(alive.roomId))!.status, alive.roomCode).toBe("OPEN");
    }
    // Running it again changes nothing.
    expect(repo.purgeIdleRooms(day)).toBe(0);
  });

  it("shares one code registry: a Session's code cannot be reused by a Party Room", async () => {
    const registry = new InMemoryRoomStore();
    const repo = new InMemoryPartyRepository(registry);
    registry.register("ABC123", "SESSION", randomUUID());
    const token = newMemberToken();
    await expect(
      repo.createRoom({
        roomId: randomUUID(),
        roomCode: "ABC123",
        memberId: randomUUID(),
        displayName: "Hosta",
        accountId: null,
        tokenHash: hashMemberToken(token),
      })
    ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
    expect(await repo.getRoomByCode("ABC123")).toBeNull();
  });
});

describe("in-memory only: found by the pre-publication review", () => {
  it("cancelling an abandoned match does not count as somebody touching the room (PR-8)", async () => {
    let now = 1_800_000_000_000;
    const repo = new InMemoryPartyRepository(new InMemoryRoomStore(), () => now);
    const hour = 60 * 60 * 1000;
    const day = 24 * hour;
    const roomId = randomUUID();
    const memberId = randomUUID();
    const roomCode = "V" + randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
    await repo.createRoom({ roomId, roomCode, memberId, displayName: "Ana", accountId: null, tokenHash: hashMemberToken(newMemberToken()) });
    await repo.createMatch(createMatch({ id: randomUUID(), roomId, host: { memberId, displayName: "Ana" }, now }));
    now += 10 * hour;
    await repo.joinRoom({ roomCode, memberId: randomUUID(), displayName: "Beto", accountId: null, tokenHash: hashMemberToken(newMemberToken()) });
    now += 14 * hour + 1; // a day after the last match save
    expect(repo.purgeAbandonedMatches(day)).toBe(1);
    expect(repo.purgeIdleRooms(day)).toBe(0);
    now += 10 * hour; // a day after the last person arrived
    expect(repo.purgeIdleRooms(day)).toBe(1);
  });
});
