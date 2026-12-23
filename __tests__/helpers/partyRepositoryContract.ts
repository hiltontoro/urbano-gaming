import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { cancelImpostorMatch, createImpostorMatch, openVote } from "../../lib/impostor/match";
import { cancelConfesionesMatch, createConfesionesMatch, submitAnswer as confess } from "../../lib/confesiones/match";
import { cancelPuraPajaMatch, createPuraPajaMatch, startTurns, writeStatements } from "../../lib/purapaja/match";
import { cancelSumazoMatch, createSumazoMatch, playMoves } from "../../lib/sumazo/match";
import { isAdjacent } from "../../lib/sumazo/board";
import { createPizarrazoMatch, endTurn as endPizarrazoTurn } from "../../lib/pizarrazo/match";
import type { ImpostorMatch } from "../../lib/impostor/types";
import {
  addPlayer,
  assignTeamsManual,
  cancelMatch,
  closeReview,
  createMatch,
  markGuessed,
  removePlayer,
  scoreboard,
  startMatch,
  startTurn,
  submitSlips,
  tick,
} from "../../lib/papelitos/match";
import type { Match } from "../../lib/papelitos/types";
import {
  MatchVersionConflictError,
  type PartyRepository,
} from "../../lib/party/db/partyRepository";
import { PartyRoomError, type PartyRoomErrorCode } from "../../lib/party/partyRoom";
import { hashMemberToken, newMemberToken } from "../../lib/party/memberToken";
import { RoomCodeRegistryCollisionError } from "../../lib/rooms/types";

/**
 * The behavioral contract every PartyRepository must keep. It runs against
 * the in-memory repository in `npm test` and against the real Postgres
 * functions in the Supabase contract suite, so the two cannot drift: if the
 * database ever behaves differently from the model the rules were tested on,
 * this is where it shows.
 */
export interface PartyHarness {
  repo: PartyRepository;
  /** What the Room Registry answers for a code, or null when it is unknown. */
  registryLookup(code: string): Promise<{ runtimeType: string; runtimeId: string } | null>;
  /** Issues the code to another runtime (a Session) so a Party Room can collide with it. */
  occupyCode(code: string): Promise<void>;
  /** A real account to link a seat to (a foreign key in Postgres). */
  newAccountId(): Promise<string>;
  /** Makes a member's pending seat code old enough to have expired. */
  expireSeatRecovery(memberId: string): Promise<void>;
}

const NOW = () => Date.now();

function roomCode(): string {
  return ("P" + randomUUID().replace(/-/g, "").toUpperCase()).slice(0, 9);
}

function seat(name: string, accountId: string | null = null) {
  const token = newMemberToken();
  return { memberId: randomUUID(), displayName: name, accountId, token, tokenHash: hashMemberToken(token) };
}

async function expectRoomError(promise: Promise<unknown>, code: PartyRoomErrorCode): Promise<void> {
  const settled = await promise.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error })
  );
  expect(settled.ok, `expected ${code} but the call succeeded`).toBe(false);
  if (settled.ok) return;
  expect(settled.error, `expected ${code}`).toBeInstanceOf(PartyRoomError);
  expect((settled.error as PartyRoomError).code).toBe(code);
}

export function describePartyRepositoryContract(label: string, build: () => Promise<PartyHarness> | PartyHarness): void {
  describe(`${label}: Party Room repository contract`, () => {
    let h: PartyHarness;
    let repo: PartyRepository;

    async function openRoom(hostName = "Hosta") {
      h ??= await build();
      repo = h.repo;
      const host = seat(hostName);
      const roomId = randomUUID();
      const code = roomCode();
      const room = await repo.createRoom({
        roomId,
        roomCode: code,
        memberId: host.memberId,
        displayName: host.displayName,
        accountId: null,
        tokenHash: host.tokenHash,
      });
      return { room, roomId, code, host };
    }

    async function join(code: string, name: string, accountId: string | null = null) {
      const s = seat(name, accountId);
      const result = await repo.joinRoom({
        roomCode: code,
        memberId: s.memberId,
        displayName: s.displayName,
        accountId,
        tokenHash: s.tokenHash,
      });
      return { ...s, result };
    }

    function setupMatch(roomId: string, hostId: string, extra: { hostPlays?: boolean } = {}): Match {
      return createMatch({
        id: randomUUID(),
        roomId,
        host: { memberId: hostId, displayName: "Hosta" },
        hostPlays: extra.hostPlays ?? true,
        config: { slipsPerPlayer: 2 },
        now: NOW(),
      });
    }

    /** A started match with the host and three more people, two slips each. */
    function startedMatch(roomId: string, hostId: string, others: string[]): Match {
      let m = setupMatch(roomId, hostId);
      others.forEach((id, i) => {
        m = addPlayer(m, { memberId: id, displayName: `Jugador ${i + 1}` });
      });
      const ids = [hostId, ...others];
      m = assignTeamsManual(m, hostId, {
        teams: [{ memberIds: [ids[0], ids[1]] }, { memberIds: [ids[2], ids[3]] }],
      });
      ids.forEach((id, i) => {
        m = submitSlips(m, id, [`Secreto ${i}a`, `Secreto ${i}b`]);
      });
      return startMatch(m, hostId, NOW());
    }

    // ----- createRoom ------------------------------------------------------

    describe("createRoom", () => {
      it("creates an open room with the host as its only member, no match, registered as a PARTY_ROOM", async () => {
        const { room, roomId, code, host } = await openRoom("Hosta");
        expect(room.id).toBe(roomId);
        expect(room.code).toBe(code);
        expect(room.status).toBe("OPEN");
        expect(room.hostMemberId).toBe(host.memberId);
        expect(room.activeMatch).toBeNull();
        expect(room.members).toHaveLength(1);
        expect(room.members[0]).toMatchObject({
          id: host.memberId,
          displayName: "Hosta",
          accountId: null,
          removedAt: null,
        });
        expect(await h.registryLookup(code)).toEqual({ runtimeType: "PARTY_ROOM", runtimeId: roomId });
        expect(await repo.getRoom(roomId)).toEqual(room);
        expect(await repo.getRoomByCode(code)).toEqual(room);
      });

      it("returns null for a room or a code that does not exist", async () => {
        h ??= await build();
        repo = h.repo;
        expect(await repo.getRoom(randomUUID())).toBeNull();
        expect(await repo.getRoomByCode(roomCode())).toBeNull();
      });

      it("resolves the host's token hash to the host, and keeps no usable token", async () => {
        const { roomId, host } = await openRoom();
        expect(await repo.findMemberByTokenHash(host.tokenHash)).toEqual({
          roomId,
          memberId: host.memberId,
        });
        // The raw token is not a hash: asking with it finds nothing.
        expect(await repo.findMemberByTokenHash(host.token)).toBeNull();
      });

      it("links an account host to its account", async () => {
        h ??= await build();
        repo = h.repo;
        const accountId = await h.newAccountId();
        const host = seat("Cuenta", accountId);
        const room = await repo.createRoom({
          roomId: randomUUID(),
          roomCode: roomCode(),
          memberId: host.memberId,
          displayName: "Cuenta",
          accountId,
          tokenHash: host.tokenHash,
        });
        expect(room.members[0].accountId).toBe(accountId);
      });

      it("refuses a code already issued to another runtime, and leaves nothing behind", async () => {
        h ??= await build();
        repo = h.repo;
        const code = roomCode();
        await h.occupyCode(code);
        const host = seat("Hosta");
        const roomId = randomUUID();
        await expect(
          repo.createRoom({
            roomId,
            roomCode: code,
            memberId: host.memberId,
            displayName: "Hosta",
            accountId: null,
            tokenHash: host.tokenHash,
          })
        ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
        expect(await repo.getRoom(roomId)).toBeNull();
        expect(await repo.findMemberByTokenHash(host.tokenHash)).toBeNull();
      });

      it("refuses a code already issued to another Party Room", async () => {
        const { code } = await openRoom();
        const other = seat("Otra");
        const roomId = randomUUID();
        await expect(
          repo.createRoom({
            roomId,
            roomCode: code,
            memberId: other.memberId,
            displayName: "Otra",
            accountId: null,
            tokenHash: other.tokenHash,
          })
        ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
        expect(await repo.getRoom(roomId)).toBeNull();
      });
    });

    // ----- joinRoom --------------------------------------------------------

    describe("joinRoom (PR-2, PR-3)", () => {
      it("adds a guest, in join order, and resolves their token", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const bruno = await join(code, "Bruno");
        expect(ana.result.outcome).toBe("JOINED");
        expect(ana.result.memberId).toBe(ana.memberId);
        expect(bruno.result.room.members.map((m) => m.displayName)).toEqual(["Hosta", "Ana", "Bruno"]);
        expect(await repo.findMemberByTokenHash(ana.tokenHash)).toEqual({ roomId, memberId: ana.memberId });
        expect(host.memberId).toBe((await repo.getRoom(roomId))!.hostMemberId);
      });

      it("refuses a name another member holds, ignoring case", async () => {
        const { code } = await openRoom("Hosta");
        await join(code, "Ana");
        await expectRoomError(join(code, "ana"), "NAME_TAKEN");
        await expectRoomError(join(code, "HOSTA"), "NAME_TAKEN");
      });

      it("refuses an unknown code", async () => {
        h ??= await build();
        repo = h.repo;
        await expectRoomError(join(roomCode(), "Ana"), "ROOM_NOT_FOUND");
      });

      it("refuses everyone once the room is closed", async () => {
        const { roomId, code, host } = await openRoom();
        await repo.closeRoom(roomId, host.memberId);
        await expectRoomError(join(code, "Ana"), "ROOM_CLOSED");
      });

      it("refuses new people while a match is being played, and lets them in again afterwards", async () => {
        const { roomId, code, host } = await openRoom();
        const others = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        expect(created.version).toBe(1);

        // In setup, new people still join.
        const early = await join(code, "Diego");
        expect(early.result.outcome).toBe("JOINED");

        const started = startedMatch(roomId, host.memberId, others.map((o) => o.memberId));
        await repo.saveMatch(created.match.id, 1, { ...started, id: created.match.id });
        await expectRoomError(join(code, "Elena"), "MATCH_IN_PROGRESS");

        const cancelled = cancelMatch({ ...started, id: created.match.id }, host.memberId, NOW());
        await repo.saveMatch(created.match.id, 2, cancelled);
        const late = await join(code, "Elena");
        expect(late.result.outcome).toBe("JOINED");
      });

      it("returns the same seat to an account that comes back, rotating the token, even mid-game", async () => {
        const { roomId, code, host } = await openRoom();
        const accountId = await h.newAccountId();
        const first = await join(code, "Cuenta", accountId);
        const b = await join(code, "Bruno");
        const c = await join(code, "Carla");
        expect(first.result.outcome).toBe("JOINED");

        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = startedMatch(roomId, host.memberId, [first.memberId, b.memberId, c.memberId]);
        await repo.saveMatch(created.match.id, 1, { ...started, id: created.match.id });

        // A new device: another name field, another token, the same person.
        const back = seat("Otro nombre", accountId);
        const result = await repo.joinRoom({
          roomCode: code,
          memberId: back.memberId,
          displayName: "Otro nombre",
          accountId,
          tokenHash: back.tokenHash,
        });
        expect(result.outcome).toBe("REJOINED");
        expect(result.memberId).toBe(first.memberId);
        expect(result.room.members.filter((m) => m.accountId === accountId)).toHaveLength(1);
        expect(await repo.findMemberByTokenHash(back.tokenHash)).toEqual({
          roomId,
          memberId: first.memberId,
        });
        // The old phone's token no longer opens the seat.
        expect(await repo.findMemberByTokenHash(first.tokenHash)).toBeNull();
      });

      it("lets only one of two simultaneous joins with the same name in", async () => {
        const { code } = await openRoom();
        const settled = await Promise.allSettled([join(code, "Zoe"), join(code, "zoe")]);
        expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
        const rejected = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
        expect(rejected.reason).toBeInstanceOf(PartyRoomError);
        expect((rejected.reason as PartyRoomError).code).toBe("NAME_TAKEN");
      });
    });

    // ----- moving a seat to a new device -----------------------------------

    describe("seat recovery (PR-6)", () => {
      const secret = () => {
        const token = newMemberToken();
        return { token, hash: hashMemberToken(token) };
      };

      it("is asked for by the host only, for a member of the room only", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const bruno = await join(code, "Bruno");
        const other = await openRoom();
        await expectRoomError(
          repo.issueSeatRecovery(roomId, ana.memberId, bruno.memberId, secret().hash),
          "NOT_HOST"
        );
        await expectRoomError(
          repo.issueSeatRecovery(roomId, host.memberId, randomUUID(), secret().hash),
          "UNKNOWN_MEMBER"
        );
        await expectRoomError(
          repo.issueSeatRecovery(roomId, host.memberId, other.host.memberId, secret().hash),
          "UNKNOWN_MEMBER"
        );
        await repo.removeMember(roomId, host.memberId, bruno.memberId);
        await expectRoomError(
          repo.issueSeatRecovery(roomId, host.memberId, bruno.memberId, secret().hash),
          "UNKNOWN_MEMBER"
        );
        await expectRoomError(
          repo.issueSeatRecovery(randomUUID(), host.memberId, ana.memberId, secret().hash),
          "ROOM_NOT_FOUND"
        );
      });

      it("moves the seat once: the new token works, the old one and the spent code do not", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const recovery = secret();
        const before = Date.now();
        const { expiresAt } = await repo.issueSeatRecovery(roomId, host.memberId, ana.memberId, recovery.hash);
        expect(expiresAt).toBeGreaterThan(before + 4 * 60 * 1000);
        expect(expiresAt).toBeLessThan(before + 6 * 60 * 1000);
        // Asking for a code changes nothing yet.
        expect(await repo.findMemberByTokenHash(ana.tokenHash)).toEqual({ roomId, memberId: ana.memberId });

        const next = secret();
        expect(await repo.claimSeat(recovery.hash, next.hash)).toEqual({ roomId, memberId: ana.memberId });
        expect(await repo.findMemberByTokenHash(next.hash)).toEqual({ roomId, memberId: ana.memberId });
        expect(await repo.findMemberByTokenHash(ana.tokenHash)).toBeNull();
        // The same person, in the same seat: nobody was added.
        expect((await repo.getRoom(roomId))!.members.map((m) => m.displayName)).toEqual(["Hosta", "Ana"]);
        await expectRoomError(repo.claimSeat(recovery.hash, secret().hash), "RECOVERY_INVALID");
        expect(await repo.findMemberByTokenHash(next.hash)).not.toBeNull();
      });

      it("works while a match is being played, which is when it matters", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = startedMatch(roomId, host.memberId, people.map((p) => p.memberId));
        await repo.saveMatch(created.match.id, 1, { ...started, id: created.match.id });
        const recovery = secret();
        await repo.issueSeatRecovery(roomId, host.memberId, people[0].memberId, recovery.hash);
        expect((await repo.claimSeat(recovery.hash, secret().hash)).memberId).toBe(people[0].memberId);
      });

      it("keeps only the latest code of a member, and lets two members have their own", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const bruno = await join(code, "Bruno");
        const first = secret();
        const second = secret();
        const brunos = secret();
        await repo.issueSeatRecovery(roomId, host.memberId, ana.memberId, first.hash);
        await repo.issueSeatRecovery(roomId, host.memberId, bruno.memberId, brunos.hash);
        await repo.issueSeatRecovery(roomId, host.memberId, ana.memberId, second.hash);
        await expectRoomError(repo.claimSeat(first.hash, secret().hash), "RECOVERY_INVALID");
        expect((await repo.claimSeat(second.hash, secret().hash)).memberId).toBe(ana.memberId);
        expect((await repo.claimSeat(brunos.hash, secret().hash)).memberId).toBe(bruno.memberId);
      });

      it("refuses an unknown code and an expired one", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        await expectRoomError(repo.claimSeat(secret().hash, secret().hash), "RECOVERY_INVALID");
        const recovery = secret();
        await repo.issueSeatRecovery(roomId, host.memberId, ana.memberId, recovery.hash);
        await h.expireSeatRecovery(ana.memberId);
        await expectRoomError(repo.claimSeat(recovery.hash, secret().hash), "RECOVERY_INVALID");
        expect(await repo.findMemberByTokenHash(ana.tokenHash)).not.toBeNull();
      });

      it("dies with the seat, with the session, with the host role and with the account's own return", async () => {
        // Removed member.
        const a = await openRoom();
        const gone = await join(a.code, "Ana");
        const c1 = secret();
        await repo.issueSeatRecovery(a.roomId, a.host.memberId, gone.memberId, c1.hash);
        await repo.removeMember(a.roomId, a.host.memberId, gone.memberId);
        await expectRoomError(repo.claimSeat(c1.hash, secret().hash), "RECOVERY_INVALID");

        // Ended session.
        const b = await openRoom();
        const ana = await join(b.code, "Ana");
        const c2 = secret();
        await repo.issueSeatRecovery(b.roomId, b.host.memberId, ana.memberId, c2.hash);
        await repo.closeRoom(b.roomId, b.host.memberId);
        await expectRoomError(repo.claimSeat(c2.hash, secret().hash), "RECOVERY_INVALID");

        // The host role moved: a former host keeps no way into anyone's seat.
        const c = await openRoom();
        const next = await join(c.code, "Ana");
        const c3 = secret();
        await repo.issueSeatRecovery(c.roomId, c.host.memberId, next.memberId, c3.hash);
        await repo.transferHost(c.roomId, c.host.memberId, next.memberId);
        await expectRoomError(repo.claimSeat(c3.hash, secret().hash), "RECOVERY_INVALID");

        // The account came back by itself.
        const d = await openRoom();
        const accountId = await h.newAccountId();
        const first = await join(d.code, "Cuenta", accountId);
        const c4 = secret();
        await repo.issueSeatRecovery(d.roomId, d.host.memberId, first.memberId, c4.hash);
        const back = await join(d.code, "Cuenta", accountId);
        expect(back.result.outcome).toBe("REJOINED");
        await expectRoomError(repo.claimSeat(c4.hash, secret().hash), "RECOVERY_INVALID");
        expect(await repo.findMemberByTokenHash(back.tokenHash)).not.toBeNull();
      });

      it("lets only one of two simultaneous claims of the same code win", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const recovery = secret();
        await repo.issueSeatRecovery(roomId, host.memberId, ana.memberId, recovery.hash);
        const one = secret();
        const two = secret();
        const settled = await Promise.allSettled([
          repo.claimSeat(recovery.hash, one.hash),
          repo.claimSeat(recovery.hash, two.hash),
        ]);
        expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
        const rejected = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
        expect((rejected.reason as PartyRoomError).code).toBe("RECOVERY_INVALID");
        const working = [await repo.findMemberByTokenHash(one.hash), await repo.findMemberByTokenHash(two.hash)];
        expect(working.filter(Boolean)).toHaveLength(1);
      });
    });

    // ----- removeMember ----------------------------------------------------

    describe("how many fit in a room", () => {
      it("takes twenty-four people, refuses the next, and frees the place of someone removed", async () => {
        const { roomId, code, host } = await openRoom();
        let last = await join(code, "Persona 1");
        for (let i = 2; i < 24; i += 1) last = await join(code, `Persona ${i}`);
        await expectRoomError(join(code, "Una más"), "ROOM_FULL");
        expect((await repo.getRoom(roomId))!.members).toHaveLength(24);
        await repo.removeMember(roomId, host.memberId, last.memberId);
        expect((await join(code, "Una más")).result.outcome).toBe("JOINED");
      });
    });

    describe("removeMember (PR-4)", () => {
      it("lets only the host remove someone, frees their name and ends their token", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const bruno = await join(code, "Bruno");

        await expectRoomError(repo.removeMember(roomId, ana.memberId, bruno.memberId), "NOT_HOST");

        const room = await repo.removeMember(roomId, host.memberId, ana.memberId);
        const removed = room.members.find((m) => m.id === ana.memberId)!;
        expect(removed.removedAt).not.toBeNull();
        expect(await repo.findMemberByTokenHash(ana.tokenHash)).toBeNull();
        // The name is free again, for anyone.
        const again = await join(code, "ana");
        expect(again.result.outcome).toBe("JOINED");
      });

      it("refuses to remove the host, someone unknown, or an already removed member", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        await expectRoomError(repo.removeMember(roomId, host.memberId, host.memberId), "NOT_HOST");
        await expectRoomError(repo.removeMember(roomId, host.memberId, randomUUID()), "UNKNOWN_MEMBER");
        await repo.removeMember(roomId, host.memberId, ana.memberId);
        await expectRoomError(repo.removeMember(roomId, host.memberId, ana.memberId), "UNKNOWN_MEMBER");
      });

      it("refuses while a match is being played", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = startedMatch(roomId, host.memberId, people.map((p) => p.memberId));
        await repo.saveMatch(created.match.id, 1, { ...started, id: created.match.id });
        await expectRoomError(
          repo.removeMember(roomId, host.memberId, people[0].memberId),
          "MATCH_IN_PROGRESS"
        );
      });

      it("keeps a player of the match being set up in the room until the match lets them go", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const withAna = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
        const saved = await repo.saveMatch(created.match.id, 1, withAna);

        await expectRoomError(repo.removeMember(roomId, host.memberId, ana.memberId), "MATCH_ACTIVE");

        const withoutAna = removePlayer(saved.match, host.memberId, ana.memberId);
        await repo.saveMatch(created.match.id, saved.version, withoutAna);
        const room = await repo.removeMember(roomId, host.memberId, ana.memberId);
        expect(room.members.find((m) => m.id === ana.memberId)!.removedAt).not.toBeNull();
      });
    });

    // ----- transferHost ----------------------------------------------------

    describe("transferHost (PR-4)", () => {
      it("hands the room to another member; the old host loses the role", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const room = await repo.transferHost(roomId, host.memberId, ana.memberId);
        expect(room.hostMemberId).toBe(ana.memberId);
        await expectRoomError(repo.closeRoom(roomId, host.memberId), "NOT_HOST");
        await expectRoomError(repo.transferHost(roomId, host.memberId, host.memberId), "NOT_HOST");
        const closed = await repo.closeRoom(roomId, ana.memberId);
        expect(closed.status).toBe("CLOSED");
      });

      it("refuses a stranger as actor and a removed or unknown member as new host", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const bruno = await join(code, "Bruno");
        await expectRoomError(repo.transferHost(roomId, ana.memberId, bruno.memberId), "NOT_HOST");
        await expectRoomError(repo.transferHost(roomId, host.memberId, randomUUID()), "UNKNOWN_MEMBER");
        await repo.removeMember(roomId, host.memberId, bruno.memberId);
        await expectRoomError(repo.transferHost(roomId, host.memberId, bruno.memberId), "UNKNOWN_MEMBER");
      });

      it("hands over the match being played in the same step, and bumps its version", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = startedMatch(roomId, host.memberId, people.map((p) => p.memberId));
        const saved = await repo.saveMatch(created.match.id, 1, { ...started, id: created.match.id });

        await repo.transferHost(roomId, host.memberId, people[0].memberId);
        const after = await repo.getMatch(created.match.id);
        expect(after!.match.hostMemberId).toBe(people[0].memberId);
        expect(after!.version).toBe(saved.version + 1);
        // Only the host key moved; the game itself is untouched.
        expect({ ...after!.match, hostMemberId: host.memberId }).toEqual(saved.match);
      });

      it("does not touch a match that already ended", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const cancelled = cancelMatch(created.match, host.memberId, NOW());
        const saved = await repo.saveMatch(created.match.id, 1, cancelled);
        await repo.transferHost(roomId, host.memberId, ana.memberId);
        const after = await repo.getMatch(created.match.id);
        expect(after!.version).toBe(saved.version);
        expect(after!.match.hostMemberId).toBe(host.memberId);
      });
    });

    // ----- closeRoom -------------------------------------------------------

    describe("closeRoom (PR-4, PR-8: nothing is kept)", () => {
      it("is for the host only", async () => {
        const { roomId, code } = await openRoom();
        const ana = await join(code, "Ana");
        await expectRoomError(repo.closeRoom(roomId, ana.memberId), "NOT_HOST");
        expect((await repo.getRoom(roomId))!.status).toBe("OPEN");
      });

      it("ends the session at any time, even mid-game, and erases members, match and tokens, keeping only the code", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = { ...startedMatch(roomId, host.memberId, people.map((p) => p.memberId)), id: created.match.id };
        await repo.saveMatch(created.match.id, 1, started);
        expect((await repo.getRoom(roomId))!.activeMatch!.status).toBe("PLAYING");

        const closed = await repo.closeRoom(roomId, host.memberId);
        expect(closed.status).toBe("CLOSED");
        expect(closed.members).toEqual([]);
        expect(closed.hostMemberId).toBeNull();
        expect(closed.activeMatch).toBeNull();
        expect(closed.code).toBe(code);
        expect(await repo.getRoom(roomId)).toEqual(closed);

        expect(await repo.getMatch(created.match.id)).toBeNull();
        expect(await repo.getLatestMatch(roomId)).toBeNull();
        for (const who of [host, ...people]) {
          expect(await repo.findMemberByTokenHash(who.tokenHash), who.displayName).toBeNull();
        }
        // The code stays issued: it is never handed out again.
        expect((await h.registryLookup(code))!.runtimeType).toBe("PARTY_ROOM");
        const other = seat("Otra");
        await expect(
          repo.createRoom({
            roomId: randomUUID(),
            roomCode: code,
            memberId: other.memberId,
            displayName: "Otra",
            accountId: null,
            tokenHash: other.tokenHash,
          })
        ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
      });

      it("accepts nobody afterwards, and ending it again is harmless", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        await repo.closeRoom(roomId, host.memberId);
        // Whoever asks, a second end changes nothing.
        expect((await repo.closeRoom(roomId, host.memberId)).status).toBe("CLOSED");
        expect((await repo.closeRoom(roomId, ana.memberId)).status).toBe("CLOSED");
        await expectRoomError(join(code, "Bruno"), "ROOM_CLOSED");
        await expectRoomError(repo.createMatch(setupMatch(roomId, host.memberId)), "ROOM_CLOSED");
        await expectRoomError(repo.transferHost(roomId, host.memberId, ana.memberId), "NOT_HOST");
        await expectRoomError(repo.removeMember(roomId, host.memberId, ana.memberId), "NOT_HOST");
      });

      it("refuses an unknown room", async () => {
        h ??= await build();
        repo = h.repo;
        await expectRoomError(repo.closeRoom(randomUUID(), randomUUID()), "ROOM_NOT_FOUND");
      });
    });

    // ----- matches ---------------------------------------------------------

    describe("createMatch (PR-7)", () => {
      it("stores a match in setup at version 1, exactly as given, and points the room at it", async () => {
        const { roomId, host } = await openRoom();
        const match = setupMatch(roomId, host.memberId);
        const stored = await repo.createMatch(match);
        expect(stored.version).toBe(1);
        expect(stored.match).toEqual(match);
        expect(await repo.getMatch(match.id)).toEqual({ match, version: 1 });
        expect(await repo.getLatestMatch(roomId)).toEqual({ match, version: 1 });
        expect((await repo.getRoom(roomId))!.activeMatch).toEqual({
          id: match.id,
          game: "PAPELITOS",
          status: "SETUP",
        });
      });

      it("returns null for matches that do not exist", async () => {
        const { roomId } = await openRoom();
        expect(await repo.getMatch(randomUUID())).toBeNull();
        expect(await repo.getLatestMatch(roomId)).toBeNull();
      });

      it("belongs to the room's host, and only they can open one", async () => {
        const { roomId, code } = await openRoom();
        const ana = await join(code, "Ana");
        await expectRoomError(repo.createMatch(setupMatch(roomId, ana.memberId)), "NOT_HOST");
        expect(await repo.getLatestMatch(roomId)).toBeNull();
      });

      it("allows one active match per room, and a new one once the last has ended", async () => {
        const { roomId, host } = await openRoom();
        const first = await repo.createMatch(setupMatch(roomId, host.memberId));
        await expectRoomError(repo.createMatch(setupMatch(roomId, host.memberId)), "MATCH_ACTIVE");

        await repo.saveMatch(first.match.id, 1, cancelMatch(first.match, host.memberId, NOW()));
        const second = await repo.createMatch(setupMatch(roomId, host.memberId));
        expect((await repo.getLatestMatch(roomId))!.match.id).toBe(second.match.id);
        // No history (PR-8): the new match replaced the last result.
        expect(await repo.getMatch(first.match.id)).toBeNull();
      });

      it("lets only one of two simultaneous creations win", async () => {
        const { roomId, host } = await openRoom();
        const settled = await Promise.allSettled([
          repo.createMatch(setupMatch(roomId, host.memberId)),
          repo.createMatch(setupMatch(roomId, host.memberId)),
        ]);
        expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
        const rejected = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
        expect((rejected.reason as PartyRoomError).code).toBe("MATCH_ACTIVE");
      });

      it("refuses a match that is not in setup, for a room that does not exist, or with the wrong shape", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const started = startedMatch(roomId, host.memberId, people.map((p) => p.memberId));
        await expectRoomError(repo.createMatch(started), "INVALID_MATCH_STATE");
        await expectRoomError(repo.createMatch(setupMatch(randomUUID(), host.memberId)), "ROOM_NOT_FOUND");
        const jarInSetup = { ...setupMatch(roomId, host.memberId), slips: started.slips };
        await expectRoomError(repo.createMatch(jarInSetup), "INVALID_MATCH_STATE");
        expect(await repo.getLatestMatch(roomId)).toBeNull();
      });
    });

    describe("saveMatch", () => {
      it("saves the next state, one version at a time, and reads it back identically", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const withAna = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
        const saved = await repo.saveMatch(created.match.id, 1, withAna);
        expect(saved.version).toBe(2);
        expect(saved.match).toEqual(withAna);
        expect(await repo.getMatch(created.match.id)).toEqual({ match: withAna, version: 2 });
      });

      it("refuses a save based on a version somebody already replaced, and keeps the winner's state", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const winner = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
        await repo.saveMatch(created.match.id, 1, winner);
        const late = { ...created.match, config: { ...created.match.config, topic: "tarde" } };
        await expect(repo.saveMatch(created.match.id, 1, late)).rejects.toBeInstanceOf(
          MatchVersionConflictError
        );
        expect((await repo.getMatch(created.match.id))!.match).toEqual(winner);
      });

      it("lets only one of two simultaneous saves of the same version win", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const bruno = await join(code, "Bruno");
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const a = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
        const b = addPlayer(created.match, { memberId: bruno.memberId, displayName: "Bruno" });
        const settled = await Promise.allSettled([
          repo.saveMatch(created.match.id, 1, a),
          repo.saveMatch(created.match.id, 1, b),
        ]);
        expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
        const rejected = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
        expect(rejected.reason).toBeInstanceOf(MatchVersionConflictError);
        const stored = await repo.getMatch(created.match.id);
        expect(stored!.version).toBe(2);
        const winner = settled.find((s) => s.status === "fulfilled") as PromiseFulfilledResult<{ match: Match }>;
        expect(stored!.match).toEqual(winner.value.match);
      });

      it("refuses an unknown match", async () => {
        const { roomId, host } = await openRoom();
        const unknownId = randomUUID();
        await expectRoomError(
          repo.saveMatch(unknownId, 1, { ...setupMatch(roomId, host.memberId), id: unknownId }),
          "MATCH_NOT_FOUND"
        );
      });

      it("treats a finished or cancelled match as final", async () => {
        const { roomId, host } = await openRoom();
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const cancelled = cancelMatch(created.match, host.memberId, NOW());
        await repo.saveMatch(created.match.id, 1, cancelled);
        await expectRoomError(
          repo.saveMatch(created.match.id, 2, { ...cancelled, config: { ...cancelled.config, topic: "x" } }),
          "MATCH_CLOSED"
        );
        expect((await repo.getMatch(created.match.id))!.version).toBe(2);
      });

      it("never lets a started match go back to setup", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = { ...startedMatch(roomId, host.memberId, people.map((p) => p.memberId)), id: created.match.id };
        await repo.saveMatch(created.match.id, 1, started);
        await expectRoomError(
          repo.saveMatch(created.match.id, 2, { ...started, status: "SETUP", slips: [] }),
          "INVALID_MATCH_STATE"
        );
      });

      it("refuses a state that belongs to another match or another room", async () => {
        const { roomId, host } = await openRoom();
        const other = await openRoom();
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        await expectRoomError(
          repo.saveMatch(created.match.id, 1, { ...created.match, id: randomUUID() }),
          "INVALID_MATCH_STATE"
        );
        await expectRoomError(
          repo.saveMatch(created.match.id, 1, { ...created.match, roomId: other.roomId }),
          "INVALID_MATCH_STATE"
        );
        expect((await repo.getMatch(created.match.id))!.version).toBe(1);
      });

      it("refuses to store slip texts or authorship where they must not exist (SL-5, SL-6)", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = { ...startedMatch(roomId, host.memberId, people.map((p) => p.memberId)), id: created.match.id };
        const playing = await repo.saveMatch(created.match.id, 1, started);

        // A started match holding raw authorship.
        await expectRoomError(
          repo.saveMatch(created.match.id, playing.version, {
            ...started,
            submissions: { [host.memberId]: ["Secreto"] },
          }),
          "INVALID_MATCH_STATE"
        );
        // A finished match that still holds the jar.
        await expectRoomError(
          repo.saveMatch(created.match.id, playing.version, {
            ...started,
            status: "FINISHED",
            finishedAt: NOW(),
          }),
          "INVALID_MATCH_STATE"
        );
        // A cancelled match that still holds the jar.
        await expectRoomError(
          repo.saveMatch(created.match.id, playing.version, {
            ...started,
            status: "CANCELLED",
            finishedAt: NOW(),
          }),
          "INVALID_MATCH_STATE"
        );
        expect((await repo.getMatch(created.match.id))!.version).toBe(playing.version);
      });

      it("keeps no slip text anywhere once a match is cancelled (SL-6)", async () => {
        const { roomId, code, host } = await openRoom();
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const started = { ...startedMatch(roomId, host.memberId, people.map((p) => p.memberId)), id: created.match.id };
        const playing = await repo.saveMatch(created.match.id, 1, started);
        expect(JSON.stringify(playing.match)).toContain("Secreto");

        await repo.saveMatch(created.match.id, playing.version, cancelMatch(started, host.memberId, NOW()));
        const stored = await repo.getMatch(created.match.id);
        expect(stored!.match.status).toBe("CANCELLED");
        expect(JSON.stringify(stored!.match)).not.toContain("Secreto");
      });
    });

    describe("players of a match in setup are members of the room", () => {
      it("refuses a stranger, a removed member or another room's member as a player", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const other = await openRoom();
        await repo.removeMember(roomId, host.memberId, ana.memberId);

        const base = setupMatch(roomId, host.memberId);
        await expectRoomError(
          repo.createMatch(addPlayer(base, { memberId: ana.memberId, displayName: "Ana" })),
          "UNKNOWN_MEMBER"
        );
        expect(await repo.getLatestMatch(roomId)).toBeNull();

        const created = await repo.createMatch(base);
        for (const memberId of [ana.memberId, randomUUID(), other.host.memberId]) {
          await expectRoomError(
            repo.saveMatch(created.match.id, 1, addPlayer(created.match, { memberId, displayName: "Nadie" })),
            "UNKNOWN_MEMBER"
          );
        }
        expect((await repo.getMatch(created.match.id))!.version).toBe(1);
      });

      it("cannot be raced: removing someone and joining them to the game never both happen", async () => {
        const { roomId, code, host } = await openRoom();
        const ana = await join(code, "Ana");
        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const withAna = addPlayer(created.match, { memberId: ana.memberId, displayName: "Ana" });
        await Promise.allSettled([
          repo.removeMember(roomId, host.memberId, ana.memberId),
          repo.saveMatch(created.match.id, 1, withAna),
        ]);
        const stillMember = (await repo.getRoom(roomId))!.members.some(
          (m) => m.id === ana.memberId && m.removedAt === null
        );
        const playing = (await repo.getMatch(created.match.id))!.match.players.some(
          (p) => p.memberId === ana.memberId
        );
        expect(playing && !stillMember).toBe(false);
      });
    });

    // ----- a whole game, saved after every command -------------------------

    describe("a whole game through the repository", () => {
      it("plays three rounds saving after every command, finishes with no slip text kept, then a second match opens in the same room", async () => {
        const { roomId, code, host } = await openRoom("Hosta");
        const people = [await join(code, "Ana"), await join(code, "Bruno"), await join(code, "Carla")];

        const created = await repo.createMatch(setupMatch(roomId, host.memberId));
        const matchId = created.match.id;
        let version = created.version;
        const persist = async (next: Match): Promise<Match> => {
          const saved = await repo.saveMatch(matchId, version, next);
          version = saved.version;
          // What was stored is what the engine produced, nothing more or less.
          expect((await repo.getMatch(matchId))!.match).toEqual(next);
          return saved.match;
        };

        let m = created.match;
        for (const [i, p] of people.entries()) {
          m = await persist(addPlayer(m, { memberId: p.memberId, displayName: `Jugador ${i + 1}` }));
        }
        const ids = [host.memberId, ...people.map((p) => p.memberId)];
        m = await persist(
          assignTeamsManual(m, host.memberId, {
            teams: [{ memberIds: [ids[0], ids[1]] }, { memberIds: [ids[2], ids[3]] }],
          })
        );
        for (const [i, id] of ids.entries()) {
          m = await persist(submitSlips(m, id, [`Secreto ${i}a`, `Secreto ${i}b`]));
        }
        // Authorship is stored while the match is being set up, as the game needs.
        expect(JSON.stringify((await repo.getMatch(matchId))!.match)).toContain("Secreto 0a");

        m = await persist(startMatch(m, host.memberId, NOW()));
        expect((await repo.getRoom(roomId))!.activeMatch!.status).toBe("PLAYING");
        // Started: no authorship; the jar exists.
        expect((await repo.getMatch(matchId))!.match.submissions).toEqual({});
        expect((await repo.getMatch(matchId))!.match.slips).toHaveLength(8);

        let now = NOW() + 1000;
        let guard = 0;
        while (m.status === "PLAYING") {
          guard += 1;
          if (guard > 200) throw new Error("the match did not finish");
          const turn = m.turn!;
          m = await persist(startTurn(m, turn.playerId, turn.seq, now));
          // Three guesses per turn, then the clock runs out: both ways a turn ends are saved.
          for (let i = 0; i < 3 && m.turn!.phase === "RUNNING"; i += 1) {
            now += 400;
            m = await persist(markGuessed(m, turn.playerId, m.turn!.currentSlipId!, now));
          }
          if (m.turn!.phase === "RUNNING") {
            now = m.turn!.endsAt! + 10;
            m = await persist(tick(m, now));
          }
          now += 1;
          m = await persist(closeReview(m, turn.playerId, turn.seq, now));
          now += 1000;
        }

        expect(m.status).toBe("FINISHED");
        const totals = scoreboard(m).reduce((sum, t) => sum + t.total, 0);
        expect(totals).toBe(24); // 8 slips, three rounds
        const finished = await repo.getMatch(matchId);
        expect(finished!.match.status).toBe("FINISHED");
        expect(finished!.match.slips).toEqual([]);
        expect(JSON.stringify(finished!.match)).not.toContain("Secreto");
        expect((await repo.getRoom(roomId))!.activeMatch!.status).toBe("FINISHED");

        // The same group plays again in the same room.
        const joinedAfter = await join(code, "Diego");
        expect(joinedAfter.result.outcome).toBe("JOINED");
        // The result stays visible until something replaces it...
        expect((await repo.getMatch(matchId))!.match.status).toBe("FINISHED");
        const second = await repo.createMatch(setupMatch(roomId, host.memberId));
        expect((await repo.getLatestMatch(roomId))!.match.id).toBe(second.match.id);
        // ...and starting another match erases it: nothing is kept as history (PR-8).
        expect(await repo.getMatch(matchId)).toBeNull();
      });
    });

    // ----- Impostor, the second game (party_game_matches) --------------------

    describe("Impostor matches", () => {
      async function table() {
        const opened = await openRoom("Hosta");
        const ana = await join(opened.code, "Ana");
        const beto = await join(opened.code, "Beto");
        const players = [
          { memberId: opened.host.memberId, displayName: "Hosta" },
          { memberId: ana.memberId, displayName: "Ana" },
          { memberId: beto.memberId, displayName: "Beto" },
        ];
        const deal = (): ImpostorMatch =>
          createImpostorMatch({ id: randomUUID(), roomId: opened.roomId, players, now: NOW() });
        return { ...opened, ana, beto, players, deal };
      }

      it("starts already being played and is what the room is playing", async () => {
        const t = await table();
        const match = t.deal();
        const stored = await repo.createImpostorMatch(match, t.host.memberId);
        expect(stored.version).toBe(1);
        expect((await repo.getRoom(t.roomId))!.activeMatch).toEqual({ id: match.id, game: "IMPOSTOR", status: "PLAYING" });
        expect((await repo.getLatestImpostorMatch(t.roomId))!.match).toEqual(match);
        expect(await repo.getLatestMatch(t.roomId)).toBeNull();
      });

      it("is created only by whoever runs the room, with members of the room", async () => {
        const t = await table();
        await expectRoomError(repo.createImpostorMatch(t.deal(), t.ana.memberId), "NOT_HOST");
        const stranger = createImpostorMatch({
          id: randomUUID(),
          roomId: t.roomId,
          players: [...t.players.slice(0, 2), { memberId: randomUUID(), displayName: "Nadie" }],
          now: NOW(),
        });
        await expectRoomError(repo.createImpostorMatch(stranger, t.host.memberId), "UNKNOWN_MEMBER");
        expect((await repo.getRoom(t.roomId))!.activeMatch).toBeNull();
      });

      it("keeps one match on per room, whichever game it is", async () => {
        const t = await table();
        await repo.createImpostorMatch(t.deal(), t.host.memberId);
        await expectRoomError(repo.createImpostorMatch(t.deal(), t.host.memberId), "MATCH_ACTIVE");
        await expectRoomError(repo.createMatch(setupMatch(t.roomId, t.host.memberId)), "MATCH_ACTIVE");

        const other = await table();
        await repo.createMatch(setupMatch(other.roomId, other.host.memberId));
        await expectRoomError(repo.createImpostorMatch(other.deal(), other.host.memberId), "MATCH_ACTIVE");
      });

      it("lets exactly one of two simultaneous starts win", async () => {
        const t = await table();
        const results = await Promise.allSettled([
          repo.createImpostorMatch(t.deal(), t.host.memberId),
          repo.createMatch(setupMatch(t.roomId, t.host.memberId)),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      });

      it("lets nobody join or be removed while it is played, and everybody afterwards", async () => {
        const t = await table();
        const match = t.deal();
        await repo.createImpostorMatch(match, t.host.memberId);
        await expectRoomError(join(t.code, "Tarde").then(() => undefined), "MATCH_IN_PROGRESS");
        await expectRoomError(repo.removeMember(t.roomId, t.host.memberId, t.beto.memberId), "MATCH_IN_PROGRESS");

        await repo.saveImpostorMatch(match.id, 1, cancelImpostorMatch(match, { memberId: t.host.memberId, isHost: true }, NOW()));
        expect((await join(t.code, "Tarde")).result.outcome).toBe("JOINED");
        await repo.removeMember(t.roomId, t.host.memberId, t.beto.memberId);
      });

      it("saves one winner per version, and a finished match is final", async () => {
        const t = await table();
        const match = t.deal();
        await repo.createImpostorMatch(match, t.host.memberId);
        const host = { memberId: t.host.memberId, isHost: true };
        const voting = openVote(match, host, 1);
        expect((await repo.saveImpostorMatch(match.id, 1, voting)).version).toBe(2);
        await expect(repo.saveImpostorMatch(match.id, 1, voting)).rejects.toBeInstanceOf(MatchVersionConflictError);

        const cancelled = cancelImpostorMatch(voting, host, NOW());
        await repo.saveImpostorMatch(match.id, 2, cancelled);
        await expectRoomError(repo.saveImpostorMatch(match.id, 3, voting), "MATCH_CLOSED");
        expect((await repo.getLatestImpostorMatch(t.roomId))!.match.status).toBe("CANCELLED");

        const ghost = t.deal();
        await expectRoomError(repo.saveImpostorMatch(ghost.id, 1, ghost), "MATCH_NOT_FOUND");
      });

      it("keeps only the last result, whichever game comes next (PR-8)", async () => {
        const t = await table();
        const host = { memberId: t.host.memberId, isHost: true };
        const first = t.deal();
        await repo.createImpostorMatch(first, t.host.memberId);
        await repo.saveImpostorMatch(first.id, 1, cancelImpostorMatch(first, host, NOW()));

        const papelitos = setupMatch(t.roomId, t.host.memberId);
        await repo.createMatch(papelitos);
        expect(await repo.getLatestImpostorMatch(t.roomId)).toBeNull();
        expect((await repo.getRoom(t.roomId))!.activeMatch!.game).toBe("PAPELITOS");

        await repo.saveMatch(papelitos.id, 1, cancelMatch(papelitos, t.host.memberId, NOW()));
        await repo.createImpostorMatch(t.deal(), t.host.memberId);
        expect(await repo.getMatch(papelitos.id)).toBeNull();
        expect((await repo.getRoom(t.roomId))!.activeMatch!.game).toBe("IMPOSTOR");
      });

      it("is erased when the session ends", async () => {
        const t = await table();
        await repo.createImpostorMatch(t.deal(), t.host.memberId);
        await repo.closeRoom(t.roomId, t.host.memberId);
        expect(await repo.getLatestImpostorMatch(t.roomId)).toBeNull();
        expect((await repo.getRoom(t.roomId))!.activeMatch).toBeNull();
      });
    });

    // ----- Pizarrazo, the third game (party_game_matches) -------------------

    describe("Pizarrazo matches", () => {
      async function table() {
        const opened = await openRoom("Hosta");
        const ids = [opened.host.memberId];
        for (const name of ["Ana", "Beto", "Carla"]) ids.push((await join(opened.code, name)).memberId);
        const members = ids.map((memberId, i) => ({ memberId, displayName: `P${i}` }));
        const deal = () =>
          createPizarrazoMatch({
            id: randomUUID(),
            roomId: opened.roomId,
            members,
            teams: [ids.slice(0, 2), ids.slice(2)],
            turnsPerTeam: 1,
            now: NOW(),
          });
        return { ...opened, deal };
      }

      it("is created, read, saved by version and final once finished", async () => {
        const t = await table();
        const match = t.deal();
        await repo.createPizarrazoMatch(match, t.host.memberId);
        expect((await repo.getRoom(t.roomId))!.activeMatch).toEqual({ id: match.id, game: "PIZARRAZO", status: "PLAYING" });
        expect((await repo.getLatestPizarrazoMatch(t.roomId))!.match).toEqual(match);
        expect(await repo.getLatestImpostorMatch(t.roomId)).toBeNull();

        const who = { memberId: t.host.memberId, isHost: true };
        const second = endPizarrazoTurn(match, who, 1, NOW());
        expect((await repo.savePizarrazoMatch(match.id, 1, second)).version).toBe(2);
        await expect(repo.savePizarrazoMatch(match.id, 1, second)).rejects.toBeInstanceOf(MatchVersionConflictError);
        const over = endPizarrazoTurn(second, who, 2, NOW());
        await repo.savePizarrazoMatch(match.id, 2, over);
        expect((await repo.getLatestPizarrazoMatch(t.roomId))!.match.status).toBe("FINISHED");
        await expectRoomError(repo.savePizarrazoMatch(match.id, 3, over), "MATCH_CLOSED");

        // The next match replaces the result.
        const next = t.deal();
        await repo.createPizarrazoMatch(next, t.host.memberId);
        expect((await repo.getLatestPizarrazoMatch(t.roomId))!.match.id).toBe(next.id);
        await expectRoomError(repo.createMatch(setupMatch(t.roomId, t.host.memberId)), "MATCH_ACTIVE");
      });
    });

    // ----- Confesiones, the fourth game (party_game_matches) ----------------

    describe("Confesiones matches", () => {
      async function table() {
        const opened = await openRoom("Hosta");
        const ids = [opened.host.memberId];
        for (const name of ["Ana", "Beto"]) ids.push((await join(opened.code, name)).memberId);
        const players = ids.map((memberId, i) => ({ memberId, displayName: `P${i}` }));
        const deal = () => createConfesionesMatch({ id: randomUUID(), roomId: opened.roomId, players, level: 2, now: NOW() });
        return { ...opened, ids, deal };
      }

      it("is created, read, saved by version and final once finished", async () => {
        const t = await table();
        const match = t.deal();
        await repo.createConfesionesMatch(match, t.host.memberId);
        expect((await repo.getRoom(t.roomId))!.activeMatch).toEqual({ id: match.id, game: "CONFESIONES", status: "PLAYING" });
        expect((await repo.getLatestConfesionesMatch(t.roomId))!.match).toEqual(match);
        expect(await repo.getLatestPizarrazoMatch(t.roomId)).toBeNull();
        expect(await repo.getLatestImpostorMatch(t.roomId)).toBeNull();

        // What the stored document keeps is exactly what the engine made, answers included: they are secret only on the wire.
        const first = confess(match, { memberId: t.ids[0], isHost: true }, { seq: 1, answer: "YES" }, NOW());
        expect((await repo.saveConfesionesMatch(match.id, 1, first)).version).toBe(2);
        await expect(repo.saveConfesionesMatch(match.id, 1, first)).rejects.toBeInstanceOf(MatchVersionConflictError);
        expect((await repo.getLatestConfesionesMatch(t.roomId))!.match.open!.answers).toEqual({ [t.ids[0]]: "YES" });

        let current = first;
        let version = 2;
        for (const id of t.ids.slice(1)) {
          current = confess(current, { memberId: id, isHost: false }, { seq: 1, answer: "NO" }, NOW());
          await repo.saveConfesionesMatch(match.id, version++, current);
        }
        expect((await repo.getLatestConfesionesMatch(t.roomId))!.match.last).toMatchObject({ seq: 1, yesIds: [t.ids[0]] });

        // A match that is still running blocks every other match, of any game.
        await expectRoomError(repo.createConfesionesMatch(t.deal(), t.host.memberId), "MATCH_ACTIVE");
        await expectRoomError(repo.createMatch(setupMatch(t.roomId, t.host.memberId)), "MATCH_ACTIVE");

        // Once it is closed the next match replaces the result, and the closed one accepts no more changes.
        const cancelled = cancelConfesionesMatch(current, { memberId: t.host.memberId, isHost: true }, NOW());
        await repo.saveConfesionesMatch(match.id, version, cancelled);
        expect((await repo.getLatestConfesionesMatch(t.roomId))!.match.status).toBe("CANCELLED");
        await expectRoomError(repo.saveConfesionesMatch(match.id, version + 1, cancelled), "MATCH_CLOSED");
        const next = t.deal();
        await repo.createConfesionesMatch(next, t.host.memberId);
        expect((await repo.getLatestConfesionesMatch(t.roomId))!.match.id).toBe(next.id);
      });
    });

    // ----- Pura Paja, the fifth game (party_game_matches) -------------------

    describe("Pura Paja matches", () => {
      async function table() {
        const opened = await openRoom("Hosta");
        const ids = [opened.host.memberId];
        for (const name of ["Ana", "Beto"]) ids.push((await join(opened.code, name)).memberId);
        const players = ids.map((memberId, i) => ({ memberId, displayName: `P${i}` }));
        const deal = () => createPuraPajaMatch({ id: randomUUID(), roomId: opened.roomId, players, now: NOW() });
        return { ...opened, ids, deal };
      }

      it("is created, read, saved by version and final once finished", async () => {
        const t = await table();
        const host = { memberId: t.host.memberId, isHost: true };
        const match = t.deal();
        await repo.createPuraPajaMatch(match, t.host.memberId);
        expect((await repo.getRoom(t.roomId))!.activeMatch).toEqual({ id: match.id, game: "PURA_PAJA", status: "PLAYING" });
        expect((await repo.getLatestPuraPajaMatch(t.roomId))!.match).toEqual(match);
        expect(await repo.getLatestConfesionesMatch(t.roomId)).toBeNull();
        expect(await repo.getLatestImpostorMatch(t.roomId)).toBeNull();

        // Accents, emoji and markup come back exactly as the engine made them.
        const first = writeStatements(match, host, { truth1: "Canté en Perú 🎤", truth2: '<b>"ojo"</b>', lie: "Ñandú" });
        expect((await repo.savePuraPajaMatch(match.id, 1, first)).version).toBe(2);
        await expect(repo.savePuraPajaMatch(match.id, 1, first)).rejects.toBeInstanceOf(MatchVersionConflictError);
        const second = writeStatements(first, { memberId: t.ids[1], isHost: false }, { truth1: "a", truth2: "b", lie: "c" });
        await repo.savePuraPajaMatch(match.id, 2, second);
        const turns = startTurns(second, host);
        await repo.savePuraPajaMatch(match.id, 3, turns);
        expect((await repo.getLatestPuraPajaMatch(t.roomId))!.match).toEqual(turns);

        // A match that is still running blocks every other match, of any game.
        await expectRoomError(repo.createPuraPajaMatch(t.deal(), t.host.memberId), "MATCH_ACTIVE");
        await expectRoomError(repo.createMatch(setupMatch(t.roomId, t.host.memberId)), "MATCH_ACTIVE");

        // Once it is closed the next match replaces the result, and the closed one accepts no more changes.
        const cancelled = cancelPuraPajaMatch(turns, host, NOW());
        await repo.savePuraPajaMatch(match.id, 4, cancelled);
        expect((await repo.getLatestPuraPajaMatch(t.roomId))!.match.status).toBe("CANCELLED");
        await expectRoomError(repo.savePuraPajaMatch(match.id, 5, cancelled), "MATCH_CLOSED");
        const next = t.deal();
        await repo.createPuraPajaMatch(next, t.host.memberId);
        expect((await repo.getLatestPuraPajaMatch(t.roomId))!.match.id).toBe(next.id);
      });
    });

    // ----- Sumazo, the sixth game (party_game_matches) -----------------------

    describe("Sumazo matches", () => {
      async function table() {
        const opened = await openRoom("Hosta");
        const ids = [opened.host.memberId, (await join(opened.code, "Ana")).memberId];
        const players = ids.map((memberId, i) => ({ memberId, displayName: `P${i}` }));
        const deal = () => createSumazoMatch({ id: randomUUID(), roomId: opened.roomId, players, now: NOW() });
        return { ...opened, ids, deal };
      }

      it("is created, read, saved by version and final once finished", async () => {
        const t = await table();
        const host = { memberId: t.host.memberId, isHost: true };
        const match = t.deal();
        await repo.createSumazoMatch(match, t.host.memberId);
        expect((await repo.getRoom(t.roomId))!.activeMatch).toEqual({ id: match.id, game: "SUMAZO", status: "PLAYING" });
        expect((await repo.getLatestSumazoMatch(t.roomId))!.match).toEqual(match);
        expect(await repo.getLatestPuraPajaMatch(t.roomId)).toBeNull();
        expect(await repo.getLatestImpostorMatch(t.roomId)).toBeNull();

        // One real move: two equal numbers side by side on the board that was dealt.
        const { cells } = match.round!;
        let move: [number, number] | null = null;
        for (let a = 0; a < 25 && !move; a++) for (let b = 0; b < 25; b++) if (isAdjacent(a, b) && cells[a] === cells[b]) move = [a, b];
        const played = playMoves(match, host, { round: 1, moves: [move] }, match.round!.startsAt);
        expect((await repo.saveSumazoMatch(match.id, 1, played)).version).toBe(2);
        await expect(repo.saveSumazoMatch(match.id, 1, played)).rejects.toBeInstanceOf(MatchVersionConflictError);
        expect((await repo.getLatestSumazoMatch(t.roomId))!.match).toEqual(played);

        // A match that is still running blocks every other match, of any game.
        await expectRoomError(repo.createSumazoMatch(t.deal(), t.host.memberId), "MATCH_ACTIVE");
        await expectRoomError(repo.createMatch(setupMatch(t.roomId, t.host.memberId)), "MATCH_ACTIVE");

        // Once it is closed the next match replaces the result, and the closed one accepts no more changes.
        const cancelled = cancelSumazoMatch(played, host, NOW());
        await repo.saveSumazoMatch(match.id, 2, cancelled);
        expect((await repo.getLatestSumazoMatch(t.roomId))!.match.status).toBe("CANCELLED");
        await expectRoomError(repo.saveSumazoMatch(match.id, 3, cancelled), "MATCH_CLOSED");
        const next = t.deal();
        await repo.createSumazoMatch(next, t.host.memberId);
        expect((await repo.getLatestSumazoMatch(t.roomId))!.match.id).toBe(next.id);
      });
    });
  });
}
