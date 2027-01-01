import type { ComputedTurn, CruzaOpening, CruzaPreview, CruzaPuzzle, CruzaSide, CruzaSnapshot } from "../types";

/**
 * Cruza's persistence boundary.
 *
 * Every command is one atomic step with the room locked, and every command and
 * read first brings the room up to the clock the storage itself keeps: no caller
 * ever passes a time in. Failures are CruzaError, except a code already issued to
 * any runtime, which is RoomCodeRegistryCollisionError.
 *
 * Both implementations are held to __tests__/helpers/cruzaRoomRepositoryContract.ts.
 */

export interface CruzaSeat {
  roomId: string;
  side: CruzaSide;
}

export interface CruzaRepository {
  /** The room, its HOME player and its Room Registry row, together. */
  createRoom(input: { roomId: string; roomCode: string; turnSeconds: number; displayName: string; tokenHash: string }): Promise<void>;
  /** For someone with the code and no seat. Only reads. */
  previewRoom(roomCode: string): Promise<CruzaPreview>;
  /** Takes the AWAY seat and starts the first match as `opening` says. A third person is refused. */
  joinRoom(input: { roomCode: string; displayName: string; tokenHash: string; opening: CruzaOpening }): Promise<{ roomId: string }>;
  findSeatByTokenHash(tokenHash: string): Promise<CruzaSeat | null>;
  /** The seat under that name key in a room that is still live; null otherwise. Only reads. */
  findSeatByName(roomCode: string, nameKey: string): Promise<CruzaSeat | null>;
  /** Gives that seat another token, if the name key still holds it, and says whether it did. The old one stops working. */
  replaceSeatToken(seat: CruzaSeat, nameKey: string, tokenHash: string): Promise<boolean>;
  /** The server's picture, answers included: show a player projectCruza() of it. */
  readRoom(roomId: string): Promise<CruzaSnapshot>;
  /**
   * Stores a turn the server worked out from the match as it was at `turnNumber`.
   * STALE_TURN if the match has moved on since.
   */
  play(roomId: string, side: CruzaSide, matchNumber: number, turnNumber: number, turn: ComputedTurn): Promise<void>;
  resign(roomId: string, side: CruzaSide, matchNumber: number): Promise<void>;
  /** Both must ask; the second request opens the next match as its `opening` says. */
  requestRematch(roomId: string, side: CruzaSide, matchNumber: number, opening: CruzaOpening): Promise<void>;
  /**
   * A crossword at random: one `roomId` has not played while any is left, else
   * any but its latest. Null when none is loaded.
   */
  pickPuzzle(roomId: string | null): Promise<CruzaPuzzle | null>;
  /** Erases rooms nobody has used for a day (their codes stay issued). Returns how many. */
  purgeIdleRooms(): Promise<number>;
}
