import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { addPlayer, createMatch, submitSlips } from "../lib/papelitos/match";
import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import { PartyRoomError } from "../lib/party/partyRoom";
import { PartyService, PartyServiceError } from "../lib/party/service/partyService";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";

function setup(codes?: string[]) {
  const registry = new InMemoryRoomStore();
  const repo = new InMemoryPartyRepository(registry);
  const queue = codes ? [...codes] : null;
  const service = new PartyService({
    repo,
    newRoomCode: queue ? () => queue.shift() ?? "ZZZZZZ" : undefined,
  });
  return { registry, repo, service };
}

async function expectRoomError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e) => e instanceof PartyRoomError && e.code === code);
}
async function expectInvalidToken(p: Promise<unknown>) {
  await expect(p).rejects.toSatisfy((e) => e instanceof PartyServiceError && e.code === "INVALID_TOKEN");
}

describe("PartyService: creating and joining", () => {
  it("makes the creator the host and answers with a token that works", async () => {
    const { service } = setup();
    const entry = await service.createRoom({ displayName: "  Hosta  " });
    expect(entry.view.members).toEqual([
      { id: entry.memberId, displayName: "Hosta", isHost: true, isYou: true },
    ]);
    expect(entry.view.you).toEqual({ memberId: entry.memberId, isHost: true });
    expect(entry.view.status).toBe("OPEN");
    expect(entry.view.match).toBeNull();
    expect(entry.view.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(await service.getRoom(entry.token)).toEqual(entry.view);
  });

  it("retries a code that was already issued, and gives up after five collisions", async () => {
    const first = setup(["AAAAAA"]);
    await first.service.createRoom({ displayName: "Uno" });
    // Same registry, so the second room meets the issued code and takes the next one.
    const service = new PartyService({
      repo: first.repo,
      newRoomCode: (() => {
        const q = ["AAAAAA", "BBBBBB"];
        return () => q.shift()!;
      })(),
    });
    expect((await service.createRoom({ displayName: "Dos" })).view.code).toBe("BBBBBB");

    const stuck = new PartyService({ repo: first.repo, newRoomCode: () => "AAAAAA" });
    await expect(stuck.createRoom({ displayName: "Tres" })).rejects.toSatisfy(
      (e) => e instanceof PartyServiceError && e.code === "CODE_ALLOCATION_FAILED"
    );
  });

  it("lets people join with the code in any case and shows each person only what they may see", async () => {
    const { service } = setup(["ROOM42"]);
    const host = await service.createRoom({ displayName: "Hosta", accountId: null });
    const ana = await service.joinRoom({ roomCode: " room42 ", displayName: "Ana" });
    expect(ana.outcome).toBe("JOINED");
    expect(ana.token).not.toBe(host.token);
    expect(ana.view.you).toEqual({ memberId: ana.memberId, isHost: false });
    expect(ana.view.members.map((m) => [m.displayName, m.isHost, m.isYou])).toEqual([
      ["Hosta", true, false],
      ["Ana", false, true],
    ]);
    // The host sees Ana too, from their own side.
    expect((await service.getRoom(host.token)).members.map((m) => [m.displayName, m.isYou])).toEqual([
      ["Hosta", true],
      ["Ana", false],
    ]);
    const text = JSON.stringify(await service.getRoom(host.token));
    expect(text).not.toContain("accountId");
    expect(text).not.toContain(ana.token);
  });

  it("returns an account to its own seat with a new token, and the old device stops working", async () => {
    const { service } = setup(["ACCT22"]);
    await service.createRoom({ displayName: "Hosta" });
    const first = await service.joinRoom({ roomCode: "ACCT22", displayName: "Bruno", accountId: "acct-1" });
    const again = await service.joinRoom({ roomCode: "ACCT22", displayName: "Otro nombre", accountId: "acct-1" });
    expect(again.outcome).toBe("REJOINED");
    expect(again.memberId).toBe(first.memberId);
    expect(again.token).not.toBe(first.token);
    await expectInvalidToken(service.getRoom(first.token));
    expect((await service.getRoom(again.token)).you.memberId).toBe(first.memberId);
  });

  it("tells an account which seat it holds without touching it, so it can be asked before moving", async () => {
    const { service } = setup(["SEATQ2"]);
    const host = await service.createRoom({ displayName: "Hosta", accountId: "acct-h" });
    const ana = await service.joinRoom({ roomCode: "SEATQ2", displayName: "Ana", accountId: "acct-a" });
    const ask = (roomCode: string, accountId: string | null) => service.findAccountSeat({ roomCode, accountId });
    expect(await ask(" seatq2 ", "acct-h")).toEqual({ displayName: "Hosta" });
    expect(await ask("SEATQ2", "acct-other")).toBeNull();
    expect(await ask("SEATQ2", null)).toBeNull();
    expect(await ask("NOROOM", "acct-h")).toBeNull();
    expect((await service.getRoom(host.token)).you.memberId).toBe(host.memberId);

    await service.removeMember(host.token, ana.memberId);
    expect(await ask("SEATQ2", "acct-a")).toBeNull();
    await service.endSession(host.token);
    expect(await ask("SEATQ2", "acct-h")).toBeNull();
  });

  it("refuses bad names, taken names and unknown rooms with the room's own errors", async () => {
    const { service } = setup(["NAMES2"]);
    await expectRoomError(service.createRoom({ displayName: "   " }), "INVALID_NAME");
    await service.createRoom({ displayName: "Hosta" });
    await expectRoomError(service.joinRoom({ roomCode: "NAMES2", displayName: "hosta" }), "NAME_TAKEN");
    await expectRoomError(service.joinRoom({ roomCode: "NOROOM", displayName: "Ana" }), "ROOM_NOT_FOUND");
  });
});

describe("PartyService: tokens", () => {
  it("refuses anything that is not a live member token", async () => {
    const { service } = setup();
    await service.createRoom({ displayName: "Hosta" });
    for (const bad of [undefined, null, "", "x".repeat(201), 42, "not-a-token"]) {
      await expectInvalidToken(service.getRoom(bad));
    }
  });
});

describe("PartyService: ending the session (PR-4, PR-8)", () => {
  it("is for the host only, erases everyone's access and keeps only the code", async () => {
    const { service, registry } = setup(["END222"]);
    const host = await service.createRoom({ displayName: "Hosta" });
    const ana = await service.joinRoom({ roomCode: "END222", displayName: "Ana" });

    await expectRoomError(service.endSession(ana.token), "NOT_HOST");
    expect((await service.getRoom(host.token)).status).toBe("OPEN");

    expect(await service.endSession(host.token)).toEqual({ status: "CLOSED" });
    await expectInvalidToken(service.getRoom(host.token));
    await expectInvalidToken(service.getRoom(ana.token));
    await expectInvalidToken(service.endSession(host.token));
    await expectRoomError(service.joinRoom({ roomCode: "END222", displayName: "Tarde" }), "ROOM_CLOSED");
    expect(registry.findByRoomCode("END222")).not.toBeNull();
  });
});

describe("PartyService: removing a member and handing the host role over", () => {
  it("lets only the host remove, never the host, never a stranger", async () => {
    const { service } = setup(["REM333"]);
    const host = await service.createRoom({ displayName: "Hosta" });
    const ana = await service.joinRoom({ roomCode: "REM333", displayName: "Ana" });
    const bruno = await service.joinRoom({ roomCode: "REM333", displayName: "Bruno" });

    await expectRoomError(service.removeMember(ana.token, bruno.memberId), "NOT_HOST");
    await expectRoomError(service.removeMember(ana.token, ana.memberId), "NOT_HOST");
    await expectRoomError(service.removeMember(host.token, host.memberId), "NOT_HOST");
    await expectRoomError(service.removeMember(host.token, randomUUID()), "UNKNOWN_MEMBER");

    const view = await service.removeMember(host.token, bruno.memberId);
    expect(view.members.map((m) => m.displayName)).toEqual(["Hosta", "Ana"]);
    await expectInvalidToken(service.getRoom(bruno.token));
    // The freed name can be taken again.
    expect((await service.joinRoom({ roomCode: "REM333", displayName: "Bruno" })).outcome).toBe("JOINED");
  });

  it("takes a player out of the match being set up before removing the seat", async () => {
    const { service, repo } = setup(["SET444"]);
    const host = await service.createRoom({ displayName: "Hosta" });
    const ana = await service.joinRoom({ roomCode: "SET444", displayName: "Ana" });
    const room = (await repo.getRoomByCode("SET444"))!;
    const created = await repo.createMatch(
      createMatch({
        id: randomUUID(),
        roomId: room.id,
        host: { memberId: host.memberId, displayName: "Hosta" },
        now: Date.now(),
      })
    );
    await repo.saveMatch(
      created.match.id,
      created.version,
      addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" })
    );

    // The database refuses a seat that still belongs to a match; the service orders the two steps.
    const view = await service.removeMember(host.token, ana.memberId);
    expect(view.members.map((m) => m.displayName)).toEqual(["Hosta"]);
    const after = (await repo.getMatch(created.match.id))!.match;
    expect(after.players.map((p) => p.memberId)).not.toContain(ana.memberId);
    await expectInvalidToken(service.getRoom(ana.token));
  });

  it("never lets a non-host edit the match being set up, not even to leave it", async () => {
    const { service, repo } = setup(["GRD666"]);
    const host = await service.createRoom({ displayName: "Hosta" });
    const ana = await service.joinRoom({ roomCode: "GRD666", displayName: "Ana" });
    const bruno = await service.joinRoom({ roomCode: "GRD666", displayName: "Bruno" });
    const room = (await repo.getRoomByCode("GRD666"))!;
    const created = await repo.createMatch(
      createMatch({
        id: randomUUID(),
        roomId: room.id,
        host: { memberId: host.memberId, displayName: "Hosta" },
        now: Date.now(),
      })
    );
    let match = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
    match = addPlayer(match, { memberId: bruno.memberId, displayName: "Bruno" });
    const saved = await repo.saveMatch(created.match.id, created.version, match);

    await expectRoomError(service.removeMember(ana.token, bruno.memberId), "NOT_HOST");
    await expectRoomError(service.removeMember(ana.token, ana.memberId), "NOT_HOST");
    const unchanged = (await repo.getMatch(created.match.id))!;
    expect(unchanged.version).toBe(saved.version);
    expect(unchanged.match.players.map((p) => p.memberId).sort()).toEqual([host.memberId, ana.memberId, bruno.memberId].sort());
  });

  it("hands the host role over and the new host can act", async () => {
    const { service } = setup(["TRF555"]);
    const host = await service.createRoom({ displayName: "Hosta" });
    const ana = await service.joinRoom({ roomCode: "TRF555", displayName: "Ana" });

    await expectRoomError(service.transferHost(ana.token, ana.memberId), "NOT_HOST");
    const view = await service.transferHost(host.token, ana.memberId);
    expect(view.you.isHost).toBe(false);
    expect(view.members.find((m) => m.id === ana.memberId)!.isHost).toBe(true);
    expect((await service.getRoom(ana.token)).you.isHost).toBe(true);
    await expectRoomError(service.endSession(host.token), "NOT_HOST");
    expect(await service.endSession(ana.token)).toEqual({ status: "CLOSED" });
  });
});

describe("PartyService: moving a seat to a new device (PR-6)", () => {
  async function room(code: string) {
    const ctx = setup([code]);
    const host = await ctx.service.createRoom({ displayName: "Hosta" });
    const ana = await ctx.service.joinRoom({ roomCode: code, displayName: "Ana" });
    const bruno = await ctx.service.joinRoom({ roomCode: code, displayName: "Bruno" });
    return { ...ctx, host, ana, bruno };
  }

  it("lets only the host ask, hands the host a one-time code and never the member's token", async () => {
    const { service, host, ana, bruno } = await room("SEAT22");
    await expectRoomError(service.offerSeatRecovery(ana.token, bruno.memberId), "NOT_HOST");
    await expectRoomError(service.offerSeatRecovery(host.token, "not-an-id"), "UNKNOWN_MEMBER");
    const offer = await service.offerSeatRecovery(host.token, ana.memberId);
    expect(offer.memberId).toBe(ana.memberId);
    expect(offer.recoveryCode).not.toBe(ana.token);
    expect(offer.expiresAt).toBeGreaterThan(Date.now());
    // The code is not a member token: it opens nothing by itself.
    await expectInvalidToken(service.getRoom(offer.recoveryCode));
    expect((await service.getRoom(ana.token)).you.memberId).toBe(ana.memberId);
  });

  it("gives the new device the same seat once, and shuts the old device out", async () => {
    const { service, host, ana } = await room("SEAT33");
    const { recoveryCode } = await service.offerSeatRecovery(host.token, ana.memberId);
    const back = await service.claimSeat(recoveryCode);
    expect(back.memberId).toBe(ana.memberId);
    expect(back.view.you).toEqual({ memberId: ana.memberId, isHost: false });
    expect(back.token).not.toBe(ana.token);
    expect((await service.getRoom(back.token)).you.memberId).toBe(ana.memberId);
    await expectInvalidToken(service.getRoom(ana.token));
    await expectRoomError(service.claimSeat(recoveryCode), "RECOVERY_INVALID");
    for (const bad of [undefined, null, "", 5, "made-up"]) {
      await expectRoomError(service.claimSeat(bad), "RECOVERY_INVALID");
    }
  });

  it("erases what that player had written before the start, so a code never reveals slips", async () => {
    const { service, repo, host, ana, bruno } = await room("SEAT44");
    const stored = await repo.getRoomByCode("SEAT44");
    const created = await repo.createMatch(
      createMatch({
        id: randomUUID(),
        roomId: stored!.id,
        host: { memberId: host.memberId, displayName: "Hosta" },
        config: { slipsPerPlayer: 1 },
        now: Date.now(),
      })
    );
    let match = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
    match = addPlayer(match, { memberId: bruno.memberId, displayName: "Bruno" });
    match = submitSlips(match, ana.memberId, ["El secreto de Ana"]);
    match = submitSlips(match, bruno.memberId, ["El secreto de Bruno"]);
    await repo.saveMatch(created.match.id, created.version, match);

    const offer = await service.offerSeatRecovery(host.token, ana.memberId);
    // Asking for the code erases nothing: a mistaken tap costs nobody their slips.
    expect((await repo.getMatch(created.match.id))!.match.submissions[ana.memberId]).toEqual(["El secreto de Ana"]);
    await service.claimSeat(offer.recoveryCode);
    const after = (await repo.getMatch(created.match.id))!.match;
    expect(after.submissions[ana.memberId]).toBeUndefined();
    expect(after.submissions[bruno.memberId]).toEqual(["El secreto de Bruno"]);
    expect(after.players.map((p) => p.memberId)).toContain(ana.memberId);
  });

  it("hands out no token if that erasing fails", async () => {
    const { service, repo, host, ana } = await room("SEAT55");
    const stored = await repo.getRoomByCode("SEAT55");
    const created = await repo.createMatch(
      createMatch({
        id: randomUUID(),
        roomId: stored!.id,
        host: { memberId: host.memberId, displayName: "Hosta" },
        config: { slipsPerPlayer: 1 },
        now: Date.now(),
      })
    );
    let match = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
    match = submitSlips(match, ana.memberId, ["El secreto de Ana"]);
    await repo.saveMatch(created.match.id, created.version, match);
    const offer = await service.offerSeatRecovery(host.token, ana.memberId);
    vi.spyOn(repo, "saveMatch").mockRejectedValueOnce(new Error("database is away"));
    await expect(service.claimSeat(offer.recoveryCode)).rejects.toThrow("database is away");
    // The code is spent and the old device is out; the host asks for another one.
    await expectRoomError(service.claimSeat(offer.recoveryCode), "RECOVERY_INVALID");
    const again = await service.offerSeatRecovery(host.token, ana.memberId);
    await service.claimSeat(again.recoveryCode);
    expect((await repo.getMatch(created.match.id))!.match.submissions[ana.memberId]).toBeUndefined();
  });
});
