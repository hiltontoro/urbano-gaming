import type { ConfesionesMatch } from "../../confesiones/types";
import type { ImpostorMatch } from "../../impostor/types";
import type { Match } from "../../papelitos/types";
import type { PizarrazoMatch } from "../../pizarrazo/types";
import type { PuraPajaMatch } from "../../purapaja/types";
import type { SumazoMatch } from "../../sumazo/types";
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

/** PR-6: how long the one-time code for moving a seat works. The database uses the same five minutes. */
export const SEAT_RECOVERY_TTL_MS = 5 * 60 * 1000;

/** A match as it is stored, with the version the next save must name. */
export interface StoredMatch {
  match: Match;
  version: number;
}

/** The same for an Impostor match. */
export interface StoredImpostorMatch {
  match: ImpostorMatch;
  version: number;
}

/** The same for a Pizarrazo match. */
export interface StoredPizarrazoMatch {
  match: PizarrazoMatch;
  version: number;
}

/** The same for a Confesiones match. */
export interface StoredConfesionesMatch {
  match: ConfesionesMatch;
  version: number;
}

/** The same for a Pura Paja match. */
export interface StoredPuraPajaMatch {
  match: PuraPajaMatch;
  version: number;
}

/** The same for a Sumazo match. */
export interface StoredSumazoMatch {
  match: SumazoMatch;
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

  /**
   * PR-6. The host asks for a one-time code, stored as a hash, so that a
   * member's seat can move to a new device. Nothing about the seat changes
   * until the code is claimed; asking again replaces it.
   */
  issueSeatRecovery(
    roomId: string,
    actorMemberId: string,
    memberId: string,
    recoveryHash: string
  ): Promise<{ expiresAt: number }>;
  /**
   * PR-6. Spends the code: the seat takes this token and the old one stops
   * working. Unknown, spent, replaced, expired, removed and ended codes are
   * one and the same refusal (RECOVERY_INVALID). Handing the host role over,
   * or the account coming back by itself, cancels pending codes.
   */
  claimSeat(recoveryHash: string, tokenHash: string): Promise<TokenOwner>;

  /** PR-4. */
  removeMember(roomId: string, actorMemberId: string, memberId: string): Promise<PartyRoom>;
  /** PR-4. Also hands over the host role of the match being set up or played. */
  transferHost(roomId: string, actorMemberId: string, newHostMemberId: string): Promise<PartyRoom>;
  /** PR-4. */
  closeRoom(roomId: string, actorMemberId: string): Promise<PartyRoom>;

  /**
   * PR-7. A new match, in setup, owned by the room's current host. Here and in
   * saveMatch, everyone listed as a player of a match in setup must still be a
   * member of the room, so removing someone can never race them back in.
   */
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

  /**
   * An Impostor match starts already being played. Only the room's current host
   * may create it, with no other match of any game on, and every player must be
   * a member. It replaces the last result, whichever game that was.
   */
  createImpostorMatch(match: ImpostorMatch, actorMemberId: string): Promise<StoredImpostorMatch>;
  /** The room's most recent Impostor match, if its last game was Impostor. */
  getLatestImpostorMatch(roomId: string): Promise<StoredImpostorMatch | null>;
  /** Like saveMatch: one winner per version, and a finished match is final. */
  saveImpostorMatch(matchId: string, expectedVersion: number, next: ImpostorMatch): Promise<StoredImpostorMatch>;

  /** The same three steps for Pizarrazo, with the same rules as Impostor's. */
  createPizarrazoMatch(match: PizarrazoMatch, actorMemberId: string): Promise<StoredPizarrazoMatch>;
  getLatestPizarrazoMatch(roomId: string): Promise<StoredPizarrazoMatch | null>;
  savePizarrazoMatch(matchId: string, expectedVersion: number, next: PizarrazoMatch): Promise<StoredPizarrazoMatch>;

  /** The same three steps for Confesiones, with the same rules as Impostor's. */
  createConfesionesMatch(match: ConfesionesMatch, actorMemberId: string): Promise<StoredConfesionesMatch>;
  getLatestConfesionesMatch(roomId: string): Promise<StoredConfesionesMatch | null>;
  saveConfesionesMatch(matchId: string, expectedVersion: number, next: ConfesionesMatch): Promise<StoredConfesionesMatch>;

  /** The same three steps for Pura Paja, with the same rules as Impostor's. */
  createPuraPajaMatch(match: PuraPajaMatch, actorMemberId: string): Promise<StoredPuraPajaMatch>;
  getLatestPuraPajaMatch(roomId: string): Promise<StoredPuraPajaMatch | null>;
  savePuraPajaMatch(matchId: string, expectedVersion: number, next: PuraPajaMatch): Promise<StoredPuraPajaMatch>;

  /** The same three steps for Sumazo, with the same rules as Impostor's. */
  createSumazoMatch(match: SumazoMatch, actorMemberId: string): Promise<StoredSumazoMatch>;
  getLatestSumazoMatch(roomId: string): Promise<StoredSumazoMatch | null>;
  saveSumazoMatch(matchId: string, expectedVersion: number, next: SumazoMatch): Promise<StoredSumazoMatch>;
}

/** Another command saved this match first; reload and run the command again. */
export class MatchVersionConflictError extends Error {
  constructor() {
    super("The match changed while this command was running.");
    this.name = "MatchVersionConflictError";
  }
}
