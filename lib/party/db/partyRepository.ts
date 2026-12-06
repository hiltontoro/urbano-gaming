import type { Match } from "../../papelitos/types";
import type { PartyRoom } from "../partyRoom";

/**
 * Party Room's own persistence boundary (ADR-038), parallel to the Session
 * and Poker Table repositories and never merged with either.
 *
 * Every method that changes something is one atomic step: either all of it
 * is saved or none of it. The rules (who may join, who is the host, how a
 * match plays) live in lib/party/partyRoom.ts and lib/papelitos/match.ts;
 * this boundary only guarantees what a database must guarantee for them:
 * races have one winner, a code is issued once, and nothing half-saved is
 * ever visible. Both implementations are held to the same contract suite
 * (__tests__/helpers/partyRepositoryContract.ts).
 *
 * Failures are typed: PartyRoomError for room rules, PapelitosError is not
 * thrown here (the engine runs before a save), RoomCodeRegistryCollisionError
 * when the code was already issued to any runtime, and
 * MatchVersionConflictError when another command saved first.
 */

/** A match as it is stored, with the version the next save must name. */
export interface StoredMatch {
  match: Match;
  version: number;
}

export type JoinOutcome = "JOINED" | "REJOINED";

export interface JoinResult {
  room: PartyRoom;
  memberId: string;
  /** REJOINED: the same account came back; its seat is kept and the token rotated. */
  outcome: JoinOutcome;
}

/** Who a token belongs to. Removed members no longer resolve. */
export interface TokenOwner {
  roomId: string;
  memberId: string;
}

export interface PartyRepository {
  /** Creates the room, its host member and its Room Registry row together. */
  createRoom(input: {
    roomId: string;
    roomCode: string;
    memberId: string;
    displayName: string;
    accountId: string | null;
    tokenHash: string;
  }): Promise<PartyRoom>;

  /** PR-2, PR-3. The seat's token is stored as a hash, never as the token. */
  joinRoom(input: {
    roomCode: string;
    memberId: string;
    displayName: string;
    accountId: string | null;
    tokenHash: string;
  }): Promise<JoinResult>;

  getRoom(roomId: string): Promise<PartyRoom | null>;
  getRoomByCode(roomCode: string): Promise<PartyRoom | null>;
  findMemberByTokenHash(tokenHash: string): Promise<TokenOwner | null>;

  /** PR-4. */
  removeMember(roomId: string, actorMemberId: string, memberId: string): Promise<PartyRoom>;
  /** PR-4. Also hands over the host role of the match being set up or played. */
  transferHost(roomId: string, actorMemberId: string, newHostMemberId: string): Promise<PartyRoom>;
  /** PR-4. */
  closeRoom(roomId: string, actorMemberId: string): Promise<PartyRoom>;

  /** PR-7. A new match, in setup, owned by the room's current host. */
  createMatch(match: Match): Promise<StoredMatch>;
  getMatch(matchId: string): Promise<StoredMatch | null>;
  /** The room's most recent match (the active one, or the last that ended). */
  getLatestMatch(roomId: string): Promise<StoredMatch | null>;
  /**
   * Saves the state the engine produced from `expectedVersion`. One winner
   * per version: a second save naming the same version fails with
   * MatchVersionConflictError and the caller reloads and decides again.
   */
  saveMatch(matchId: string, expectedVersion: number, next: Match): Promise<StoredMatch>;
}

/** Another command saved this match first; reload and run the command again. */
export class MatchVersionConflictError extends Error {
  constructor() {
    super("The match changed while this command was running.");
    this.name = "MatchVersionConflictError";
  }
}
