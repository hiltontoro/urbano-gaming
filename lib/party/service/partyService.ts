import { randomUUID } from "node:crypto";

import { generateRoomCode } from "../../session/roomCode";
import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import { isPlayer, removePlayer } from "../../papelitos/match";
import { MatchVersionConflictError, type PartyRepository } from "../db/partyRepository";
import { hashMemberToken, newMemberToken } from "../memberToken";
import { PartyRoomError, cleanMemberName, findMember, type PartyRoom } from "../partyRoom";

/**
 * Party Room lifecycle commands (S3a): create, join, read, end the session,
 * remove a member and hand the host role over. Every command except create and
 * join starts from a member's token, never from an id the caller names, so a
 * member can only ever act as themselves.
 *
 * The rules live in lib/party/partyRoom.ts and the database; this layer only
 * orders the steps that span two of them (a player must leave the match being
 * set up before the seat is removed) and decides what a member may see.
 */

const MAX_ROOM_CODE_RETRIES = 5;
const MAX_MATCH_SAVE_ATTEMPTS = 3;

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
}

/** What one member may know about a room. Never account ids, never anybody's token. */
export interface PartyRoomView {
  code: string;
  status: PartyRoom["status"];
  you: { memberId: string; isHost: boolean };
  members: Array<{ id: string; displayName: string; isHost: boolean; isYou: boolean }>;
  /** Only the kind and state of the latest match; its content comes from the match view. */
  match: { game: "PAPELITOS"; status: "SETUP" | "PLAYING" | "FINISHED" | "CANCELLED" } | null;
}

export interface PartyEntry {
  view: PartyRoomView;
  memberId: string;
  /** Shown once. Only its hash is stored. */
  token: string;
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

  constructor(deps: PartyServiceDeps) {
    this.repo = deps.repo;
    this.newRoomCode = deps.newRoomCode ?? generateRoomCode;
    this.newId = deps.newId ?? randomUUID;
    this.newToken = deps.newToken ?? newMemberToken;
  }

  /** Creates a room; the caller becomes its host. accountId is the verified Gaming Member id, or null for a guest. */
  async createRoom(input: { displayName: unknown; accountId?: string | null }): Promise<PartyEntry> {
    const displayName = cleanMemberName(input.displayName);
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
  }): Promise<PartyEntry & { outcome: "JOINED" | "REJOINED" }> {
    const token = this.newToken();
    const result = await this.repo.joinRoom({
      roomCode: String(input.roomCode ?? "").trim().toUpperCase(),
      memberId: this.newId(),
      displayName: cleanMemberName(input.displayName),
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
      await this.leaveMatchInSetup(room.id, memberId, targetMemberId);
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

  private async leaveMatchInSetup(roomId: string, hostId: string, targetMemberId: string): Promise<void> {
    for (let attempt = 0; attempt < MAX_MATCH_SAVE_ATTEMPTS; attempt++) {
      const stored = await this.repo.getLatestMatch(roomId);
      if (!stored || stored.match.status !== "SETUP" || !isPlayer(stored.match, targetMemberId)) return;
      try {
        await this.repo.saveMatch(stored.match.id, stored.version, removePlayer(stored.match, hostId, targetMemberId));
        return;
      } catch (err) {
        if (err instanceof MatchVersionConflictError) continue;
        throw err;
      }
    }
    throw new MatchVersionConflictError();
  }
}
