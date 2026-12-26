import { randomUUID } from "node:crypto";

import { hasBlockedWord, isKeptName } from "../../gaming/nameRules";
import { generateRoomCode } from "../../session/roomCode";
import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import { forgetSlips, isPlayer, removePlayer } from "../../papelitos/match";
import type { Match } from "../../papelitos/types";
import type { PartyRepository } from "../db/partyRepository";
import { hashMemberToken, newMemberToken } from "../memberToken";
import { PartyRoomError, accountSeat, cleanMemberName, findMember, type PartyGame, type PartyRoom } from "../partyRoom";
import { saveWithRetry, type RetryPause } from "./matchRetry";

/**
 * Party Room lifecycle commands (S3): create, join, read, end the session,
 * remove a member, hand the host role over and move a seat to a new device.
 * Every command except create, join and claiming a seat starts from a member's
 * token, never from an id the caller names, so a member can only ever act as
 * themselves.
 *
 * The rules live in lib/party/partyRoom.ts and the database; this layer only
 * orders the steps that span two of them (a player must leave the match being
 * set up before the seat is removed) and decides what a member may see.
 */

const MAX_ROOM_CODE_RETRIES = 5;

export type PartyServiceErrorCode = "INVALID_TOKEN" | "CODE_ALLOCATION_FAILED";

export class PartyServiceError extends Error {
  readonly code: PartyServiceErrorCode;

  constructor(code: PartyServiceErrorCode) {
    super(code);
    this.name = "PartyServiceError";
    this.code = code;
  }
}

export interface PartyServiceDeps {
  repo: PartyRepository;
  newRoomCode?: () => string;
  newId?: () => string;
  newToken?: () => string;
  pause?: RetryPause;
}

/** What one member may know about a room. Never account ids, never anybody's token. */
export interface PartyRoomView {
  code: string;
  status: PartyRoom["status"];
  you: { memberId: string; isHost: boolean };
  members: Array<{ id: string; displayName: string; isHost: boolean; isYou: boolean }>;
  /** Only the kind and state of the latest match; its content comes from the match view. */
  match: { game: PartyGame; status: "SETUP" | "PLAYING" | "FINISHED" | "CANCELLED" } | null;
}

export interface PartyEntry {
  view: PartyRoomView;
  memberId: string;
  /** Shown once. Only its hash is stored. */
  token: string;
}

/** PR-6: what the host shows to the person who needs their seat back. */
export interface SeatRecoveryOffer {
  memberId: string;
  /** Shown once. Only its hash is stored. Works once. */
  recoveryCode: string;
  expiresAt: number;
}

export function viewRoom(room: PartyRoom, viewerMemberId: string): PartyRoomView {
  return {
    code: room.code,
    status: room.status,
    you: { memberId: viewerMemberId, isHost: room.hostMemberId === viewerMemberId },
    members: room.members
      .filter((m) => m.removedAt === null)
      .map((m) => ({
        id: m.id,
        displayName: m.displayName,
        isHost: m.id === room.hostMemberId,
        isYou: m.id === viewerMemberId,
      })),
    match: room.activeMatch ? { game: room.activeMatch.game, status: room.activeMatch.status } : null,
  };
}

export class PartyService {
  private readonly repo: PartyRepository;
  private readonly newRoomCode: () => string;
  private readonly newId: () => string;
  private readonly newToken: () => string;
  private readonly pause: RetryPause | undefined;

  constructor(deps: PartyServiceDeps) {
    this.repo = deps.repo;
    this.newRoomCode = deps.newRoomCode ?? generateRoomCode;
    this.newId = deps.newId ?? randomUUID;
    this.newToken = deps.newToken ?? newMemberToken;
    this.pause = deps.pause;
  }

  /** Creates a room; the caller becomes its host. accountId is the verified Gaming Member id, or null for a guest. */
  async createRoom(input: { displayName: unknown; accountId?: string | null; accountName?: string | null }): Promise<PartyEntry> {
    const displayName = cleanMemberName(input.displayName);
    if (hasBlockedWord(displayName) && !isKeptName(displayName, input.accountName)) throw new PartyRoomError("NAME_NOT_ALLOWED");
    for (let attempt = 0; attempt < MAX_ROOM_CODE_RETRIES; attempt++) {
      const memberId = this.newId();
      const token = this.newToken();
      try {
        const room = await this.repo.createRoom({
          roomId: this.newId(),
          roomCode: this.newRoomCode(),
          memberId,
          displayName,
          accountId: input.accountId ?? null,
          tokenHash: hashMemberToken(token),
        });
        return { view: viewRoom(room, memberId), memberId, token };
      } catch (err) {
        if (err instanceof RoomCodeRegistryCollisionError) continue;
        throw err;
      }
    }
    throw new PartyServiceError("CODE_ALLOCATION_FAILED");
  }

  /**
   * PR-2, PR-3. An account that is already in the room gets its seat back with
   * a new token (the old device stops working); a guest always takes a new seat.
   */
  async joinRoom(input: {
    roomCode: string;
    displayName: unknown;
    accountId?: string | null;
    accountName?: string | null;
  }): Promise<PartyEntry & { outcome: "JOINED" | "REJOINED" }> {
    const token = this.newToken();
    const displayName = cleanMemberName(input.displayName);
    // Refused for a new seat only: an account that already holds one gets it back, with the name it has there.
    // Nor is the name the account already has, typed or filled in.
    if (
      hasBlockedWord(displayName) &&
      !isKeptName(displayName, input.accountName) &&
      !(await this.findAccountSeat({ roomCode: input.roomCode, accountId: input.accountId ?? null }))
    ) {
      throw new PartyRoomError("NAME_NOT_ALLOWED");
    }
    const result = await this.repo.joinRoom({
      roomCode: String(input.roomCode ?? "").trim().toUpperCase(),
      memberId: this.newId(),
      displayName,
      accountId: input.accountId ?? null,
      tokenHash: hashMemberToken(token),
    });
    return {
      view: viewRoom(result.room, result.memberId),
      memberId: result.memberId,
      token,
      outcome: result.outcome,
    };
  }

  /**
   * The seat a signed-in account already holds in that room, so the page can ask before moving it. It only reads:
   * nothing joins, moves or changes. A guest, an unknown code or a closed room hold none.
   */
  async findAccountSeat(input: { roomCode: unknown; accountId: string | null }): Promise<{ displayName: string } | null> {
    if (input.accountId === null) return null;
    const room = await this.repo.getRoomByCode(String(input.roomCode ?? "").trim().toUpperCase());
    const seat = room ? accountSeat(room, input.accountId) : undefined;
    return seat ? { displayName: seat.displayName } : null;
  }

  /** Resolves a token to its member and room. A closed room has no members left, so its tokens never resolve. */
  async authenticate(token: unknown): Promise<{ room: PartyRoom; memberId: string }> {
    if (typeof token !== "string" || token.length === 0) {
      throw new PartyServiceError("INVALID_TOKEN");
    }
    const owner = await this.repo.findMemberByTokenHash(hashMemberToken(token));
    if (!owner) throw new PartyServiceError("INVALID_TOKEN");
    const room = await this.repo.getRoom(owner.roomId);
    if (!room || room.status !== "OPEN" || !findMember(room, owner.memberId)) {
      throw new PartyServiceError("INVALID_TOKEN");
    }
    return { room, memberId: owner.memberId };
  }

  async getRoom(token: unknown): Promise<PartyRoomView> {
    const { room, memberId } = await this.authenticate(token);
    return viewRoom(room, memberId);
  }

  /** PR-4, PR-8. The host ends the session at any time; everything is erased. */
  async endSession(token: unknown): Promise<{ status: "CLOSED" }> {
    const { room, memberId } = await this.authenticate(token);
    await this.repo.closeRoom(room.id, memberId);
    return { status: "CLOSED" };
  }

  /**
   * PR-4. The host removes a member who is not playing. A player of the match
   * being set up leaves that match first: the database refuses to remove a seat
   * that still belongs to a match.
   */
  async removeMember(token: unknown, targetMemberId: string): Promise<PartyRoomView> {
    const { room, memberId } = await this.authenticate(token);
    // Checked before touching the match, so a non-host can never edit it.
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    if (targetMemberId === room.hostMemberId) {
      throw new PartyRoomError("NOT_HOST", "the host cannot be removed; hand the role over first");
    }
    if (!findMember(room, targetMemberId)) throw new PartyRoomError("UNKNOWN_MEMBER");

    if (room.activeMatch?.status === "SETUP") {
      await this.editMatchInSetup(room.id, targetMemberId, (match) => removePlayer(match, memberId, targetMemberId));
    }
    const next = await this.repo.removeMember(room.id, memberId, targetMemberId);
    return viewRoom(next, memberId);
  }

  /** PR-4. Hands the host role to another member; the match being set up or played follows. */
  async transferHost(token: unknown, newHostMemberId: string): Promise<PartyRoomView> {
    const { room, memberId } = await this.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    // Checked here so an id that is not even a member id never reaches the database.
    if (!findMember(room, newHostMemberId)) throw new PartyRoomError("UNKNOWN_MEMBER");
    const next = await this.repo.transferHost(room.id, memberId, newHostMemberId);
    return viewRoom(next, memberId);
  }

  /**
   * PR-6. The host asks for a one-time code for a member who lost their phone.
   * The host never receives that member's token.
   */
  async offerSeatRecovery(token: unknown, targetMemberId: string): Promise<SeatRecoveryOffer> {
    const { room, memberId } = await this.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    if (!findMember(room, targetMemberId)) throw new PartyRoomError("UNKNOWN_MEMBER");
    const recoveryCode = this.newToken();
    const { expiresAt } = await this.repo.issueSeatRecovery(
      room.id,
      memberId,
      targetMemberId,
      hashMemberToken(recoveryCode)
    );
    return { memberId: targetMemberId, recoveryCode, expiresAt };
  }

  /**
   * PR-6. The new device presents the code and takes over the seat; the old
   * device stops working. Before the new token is handed out, anything that
   * player had written for a match not yet started is erased (VI-2), so nobody
   * can read another person's slips by asking for their code.
   */
  async claimSeat(recoveryCode: unknown): Promise<PartyEntry> {
    if (typeof recoveryCode !== "string" || recoveryCode.length === 0) {
      throw new PartyRoomError("RECOVERY_INVALID");
    }
    const token = this.newToken();
    const seat = await this.repo.claimSeat(hashMemberToken(recoveryCode), hashMemberToken(token));
    await this.editMatchInSetup(seat.roomId, seat.memberId, (match) => forgetSlips(match, seat.memberId));
    const room = await this.repo.getRoom(seat.roomId);
    if (!room || !findMember(room, seat.memberId)) throw new PartyRoomError("RECOVERY_INVALID");
    return { view: viewRoom(room, seat.memberId), memberId: seat.memberId, token };
  }

  /** Applies a change to the match being set up, only while this member plays in it. */
  private async editMatchInSetup(roomId: string, memberId: string, change: (match: Match) => Match): Promise<void> {
    await saveWithRetry(
      this.repo,
      async () => {
        const stored = await this.repo.getLatestMatch(roomId);
        return stored && stored.match.status === "SETUP" && isPlayer(stored.match, memberId) ? stored : null;
      },
      change,
      this.pause
    );
  }
}
