import { describe, expect, it } from "vitest";

import {
  attachMatch,
  closePartyRoom,
  createPartyRoom,
  findMember,
  joinPartyRoom,
  PartyRoomError,
  removeMember,
  syncMatchStatus,
  transferHost,
} from "../lib/party/partyRoom";
import type { PartyRoom } from "../lib/party/partyRoom";
import {
  addPlayer,
  assignTeamsRandom,
  cancelMatch,
  closeReview,
  createMatch,
  markGuessed,
  startMatch,
  startTurn,
  submitSlips,
} from "../lib/papelitos/match";
import type { Match } from "../lib/papelitos/types";

const T0 = 1_800_000_000_000;

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `expected ${code}`).toBeInstanceOf(PartyRoomError);
  expect((thrown as PartyRoomError).code).toBe(code);
}

function room(memberCount = 1): PartyRoom {
  let r = createPartyRoom({ id: "room-1", code: "ABC123", host: { memberId: "m1", displayName: "Host" }, now: T0 });
  for (let i = 2; i <= memberCount; i += 1) {
    r = joinPartyRoom(r, { memberId: `m${i}`, displayName: `Member ${i}`, now: T0 + i });
  }
  return r;
}

describe("Party Room membership (PR-2 to PR-5)", () => {
  it("starts open with the host as its first member", () => {
    const r = room();
    expect(r).toMatchObject({ status: "OPEN", code: "ABC123", hostMemberId: "m1", activeMatch: null });
    expect(r.members).toEqual([
      { id: "m1", displayName: "Host", accountId: null, joinedAt: T0, removedAt: null },
    ]);
  });

  it("members join with a clean, unique display name", () => {
    let r = room();
    r = joinPartyRoom(r, { memberId: "m2", displayName: "  Ana   María ", now: T0 + 1 });
    expect(findMember(r, "m2")!.displayName).toBe("Ana María");
    expectCode(() => joinPartyRoom(r, { memberId: "m3", displayName: "ana maría", now: T0 + 2 }), "NAME_TAKEN");
    expectCode(() => joinPartyRoom(r, { memberId: "m3", displayName: "   ", now: T0 + 2 }), "INVALID_NAME");
    expectCode(() => joinPartyRoom(r, { memberId: "m3", displayName: "x".repeat(41), now: T0 + 2 }), "INVALID_NAME");
    // A lone surrogate half cannot be stored as JSON in Postgres, so it never gets that far.
    expectCode(() => joinPartyRoom(r, { memberId: "m3", displayName: "An\ud83da", now: T0 + 2 }), "INVALID_NAME");
    expect(findMember(joinPartyRoom(r, { memberId: "m3", displayName: "Zoe 😀", now: T0 + 2 }), "m3")!.displayName).toBe("Zoe 😀");
  });

  it("an account that is already a member re-enters without a duplicate", () => {
    let r = createPartyRoom({
      id: "room-1",
      code: "ABC123",
      host: { memberId: "m1", displayName: "Host", accountId: "acct-1" },
      now: T0,
    });
    r = joinPartyRoom(r, { memberId: "m2", displayName: "Ana", accountId: "acct-2", now: T0 + 1 });
    const again = joinPartyRoom(r, { memberId: "m9", displayName: "Ana again", accountId: "acct-2", now: T0 + 2 });
    expect(again.members).toHaveLength(2);
    expect(again).toEqual(r);
  });

  it("a closed room accepts nobody and keeps nothing: no members, no host, no match (PR-8)", () => {
    const closed = closePartyRoom(room(2), "m1");
    expect(closed.status).toBe("CLOSED");
    expect(closed.members).toEqual([]);
    expect(closed.hostMemberId).toBeNull();
    expect(closed.activeMatch).toBeNull();
    expect(closed.code).toBe("ABC123");
    expectCode(() => joinPartyRoom(closed, { memberId: "m3", displayName: "Late", now: T0 + 9 }), "ROOM_CLOSED");
    // Ending a room that already ended is harmless, whoever asks.
    expect(closePartyRoom(closed, "m1")).toEqual(closed);
    expect(closePartyRoom(closed, "stranger")).toEqual(closed);
    // Nobody can act on it any more.
    expectCode(() => transferHost(closed, "m1", "m2"), "NOT_HOST");
    expectCode(() => removeMember(closed, "m1", "m2", T0 + 9), "NOT_HOST");
  });

  it("only the host closes, removes members or hands over the role", () => {
    const r = room(3);
    expectCode(() => closePartyRoom(r, "m2"), "NOT_HOST");
    expectCode(() => removeMember(r, "m2", "m3", T0 + 5), "NOT_HOST");
    expectCode(() => transferHost(r, "m2", "m3"), "NOT_HOST");
  });

  it("the host role moves to another member and the new host has the power", () => {
    let r = room(3);
    r = transferHost(r, "m1", "m2");
    expect(r.hostMemberId).toBe("m2");
    expectCode(() => closePartyRoom(r, "m1"), "NOT_HOST");
    expect(closePartyRoom(r, "m2").status).toBe("CLOSED");
    expectCode(() => transferHost(r, "m2", "ghost"), "UNKNOWN_MEMBER");
  });

  it("removing a member keeps history and frees their name; the host cannot be removed", () => {
    let r = room(3);
    r = removeMember(r, "m1", "m3", T0 + 10);
    expect(findMember(r, "m3")).toBeUndefined();
    expect(r.members.find((m) => m.id === "m3")!.removedAt).toBe(T0 + 10);
    r = joinPartyRoom(r, { memberId: "m4", displayName: "Member 3", now: T0 + 11 });
    expect(findMember(r, "m4")).toBeDefined();
    expectCode(() => removeMember(r, "m1", "m1", T0 + 12), "NOT_HOST");
    expectCode(() => removeMember(r, "m1", "ghost", T0 + 12), "UNKNOWN_MEMBER");
  });
});

describe("Party Room and its match (PR-3, PR-7)", () => {
  it("one match in setup or playing at a time", () => {
    let r = room(2);
    r = attachMatch(r, "m1", { id: "match-1", game: "PAPELITOS" });
    expect(r.activeMatch).toEqual({ id: "match-1", game: "PAPELITOS", status: "SETUP" });
    expectCode(() => attachMatch(r, "m1", { id: "match-2", game: "PAPELITOS" }), "MATCH_ACTIVE");
    expectCode(() => attachMatch(room(2), "m2", { id: "match-1", game: "PAPELITOS" }), "NOT_HOST");
    r = syncMatchStatus(r, "match-1", "PLAYING");
    expectCode(() => attachMatch(r, "m1", { id: "match-2", game: "PAPELITOS" }), "MATCH_ACTIVE");
    r = syncMatchStatus(r, "match-1", "FINISHED");
    expect(attachMatch(r, "m1", { id: "match-2", game: "PAPELITOS" }).activeMatch!.id).toBe("match-2");
  });

  it("nobody joins while a match is playing; people may join during setup and between matches", () => {
    let r = attachMatch(room(2), "m1", { id: "match-1", game: "PAPELITOS" });
    r = joinPartyRoom(r, { memberId: "m3", displayName: "During setup", now: T0 + 3 });
    r = syncMatchStatus(r, "match-1", "PLAYING");
    expectCode(() => joinPartyRoom(r, { memberId: "m4", displayName: "Too late", now: T0 + 4 }), "MATCH_IN_PROGRESS");
    expectCode(() => removeMember(r, "m1", "m3", T0 + 5), "MATCH_IN_PROGRESS");
    r = syncMatchStatus(r, "match-1", "FINISHED");
    r = joinPartyRoom(r, { memberId: "m4", displayName: "Between matches", now: T0 + 6 });
    expect(findMember(r, "m4")).toBeDefined();
  });

  it("a cancelled match also reopens the door", () => {
    let r = attachMatch(room(2), "m1", { id: "match-1", game: "PAPELITOS" });
    r = syncMatchStatus(r, "match-1", "PLAYING");
    r = syncMatchStatus(r, "match-1", "CANCELLED");
    expect(joinPartyRoom(r, { memberId: "m3", displayName: "After cancel", now: T0 + 7 }).members).toHaveLength(3);
  });

  it("the host can end the session at any time, even mid-game, and the match goes with it", () => {
    let r = attachMatch(room(2), "m1", { id: "match-1", game: "PAPELITOS" });
    expect(closePartyRoom(r, "m1").activeMatch).toBeNull();
    r = syncMatchStatus(r, "match-1", "PLAYING");
    const closed = closePartyRoom(r, "m1");
    expect(closed.status).toBe("CLOSED");
    expect(closed.activeMatch).toBeNull();
    expect(closed.members).toEqual([]);
    expectCode(() => closePartyRoom(r, "m2"), "NOT_HOST");
  });

  it("ignores a status update for some other match", () => {
    const r = attachMatch(room(2), "m1", { id: "match-1", game: "PAPELITOS" });
    expect(syncMatchStatus(r, "other", "PLAYING").activeMatch!.status).toBe("SETUP");
  });

  it("never mutates the room it is given", () => {
    const r = room(2);
    const snapshot = JSON.stringify(r);
    attachMatch(r, "m1", { id: "x", game: "PAPELITOS" });
    joinPartyRoom(r, { memberId: "m9", displayName: "Zed", now: T0 + 1 });
    transferHost(r, "m1", "m2");
    removeMember(r, "m1", "m2", T0 + 2);
    closePartyRoom(r, "m1");
    expect(JSON.stringify(r)).toBe(snapshot);
  });
});

describe("a group plays one match, then another, without rejoining", () => {
  /** Wires the room to a match the way the later service layer will. */
  function newMatch(r: PartyRoom, id: string): { room: PartyRoom; match: Match } {
    let attached = attachMatch(r, r.hostMemberId!, { id, game: "PAPELITOS" });
    let match = createMatch({
      id,
      roomId: attached.id,
      host: { memberId: attached.hostMemberId!, displayName: findMember(attached, attached.hostMemberId!)!.displayName },
      config: { slipsPerPlayer: 2 },
      now: T0,
    });
    for (const member of attached.members.filter((m) => m.removedAt === null && m.id !== attached.hostMemberId!)) {
      match = addPlayer(match, { memberId: member.id, displayName: member.displayName });
    }
    match = assignTeamsRandom(match, attached.hostMemberId!, { teamCount: 2 }, { rng: () => 0.4 });
    for (const player of match.players) {
      match = submitSlips(match, player.memberId, [`${id} ${player.memberId} one`, `${id} ${player.memberId} two`]);
    }
    attached = syncMatchStatus(attached, id, "SETUP");
    return { room: attached, match };
  }

  function playOut(match: Match): Match {
    const deps = { rng: () => 0, newId: (() => { let n = 0; return () => `s-${(n += 1)}`; })() };
    let m = startMatch(match, match.hostMemberId, T0, deps);
    let now = T0 + 1000;
    let guard = 0;
    while (m.status === "PLAYING") {
      guard += 1;
      expect(guard).toBeLessThan(300);
      const turn = m.turn!;
      m = startTurn(m, turn.playerId, turn.seq, now, deps);
      while (m.turn!.phase === "RUNNING") {
        now += 10;
        m = markGuessed(m, turn.playerId, m.turn!.currentSlipId!, now, deps);
      }
      m = closeReview(m, turn.playerId, turn.seq, now + 1);
      now += 1000;
    }
    return m;
  }

  it("keeps the same members, lets a newcomer in between games, and refuses entry mid-game", () => {
    let r = room(5);
    let { room: r1, match: a } = newMatch(r, "match-a");
    r = syncMatchStatus(r1, "match-a", "PLAYING");
    expectCode(() => joinPartyRoom(r, { memberId: "late", displayName: "Latecomer", now: T0 + 50 }), "MATCH_IN_PROGRESS");

    a = playOut(a);
    expect(a.status).toBe("FINISHED");
    r = syncMatchStatus(r, "match-a", "FINISHED");

    r = joinPartyRoom(r, { memberId: "m6", displayName: "Newcomer", now: T0 + 60 });
    const { room: r2, match: b } = newMatch(r, "match-b");
    expect(b.players.map((p) => p.memberId)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
    expect(r2.members.filter((m) => m.removedAt === null)).toHaveLength(6);
    expect(r2.code).toBe("ABC123");
    expect(playOut(b).status).toBe("FINISHED");
  });

  it("a cancelled match leaves the group intact for another", () => {
    const r = room(4);
    const { room: r1, match } = newMatch(r, "match-a");
    const cancelled = cancelMatch(match, r1.hostMemberId!, T0 + 5);
    const reopened = syncMatchStatus(r1, "match-a", cancelled.status);
    expect(attachMatch(reopened, "m1", { id: "match-b", game: "PAPELITOS" }).members).toHaveLength(4);
  });
});

describe("found by the pre-publication review", () => {
  const fresh = () => createPartyRoom({ id: "r", code: "CODE22", host: { memberId: "h", displayName: "Host" }, now: T0 });

  it("holds at most twenty-four people at once, and still lets an account back in when full", () => {
    let room = fresh();
    room = joinPartyRoom(room, { memberId: "a", displayName: "Cuenta", accountId: "acc-1", now: T0 });
    for (let i = room.members.length; i < 24; i += 1) {
      room = joinPartyRoom(room, { memberId: `m${i}`, displayName: `P${i}`, now: T0 });
    }
    expectCode(() => joinPartyRoom(room, { memberId: "x", displayName: "Uno más", now: T0 }), "ROOM_FULL");
    expect(joinPartyRoom(room, { memberId: "y", displayName: "Cuenta", accountId: "acc-1", now: T0 }).members).toHaveLength(24);
    const afterRemoval = removeMember(room, "h", "m5", T0);
    expect(joinPartyRoom(afterRemoval, { memberId: "x", displayName: "Uno más", now: T0 }).members).toHaveLength(25);
  });

  it("cannot be tricked into a second person who looks the same", () => {
    for (const twin of ["Host\u200b", "\u202eHost", "Ho\u00adst"]) {
      expectCode(() => joinPartyRoom(fresh(), { memberId: "z", displayName: twin, now: T0 }), "NAME_TAKEN");
    }
    expectCode(() => joinPartyRoom(fresh(), { memberId: "z", displayName: "\u200b", now: T0 }), "INVALID_NAME");
    const composed = joinPartyRoom(fresh(), { memberId: "j", displayName: "José", now: T0 });
    expectCode(
      () => joinPartyRoom(composed, { memberId: "k", displayName: "José".normalize("NFD"), now: T0 }),
      "NAME_TAKEN"
    );
  });
});
