import type { LineaGame, LineaPreview, LineaSide, LineaSnapshot } from "../types";

/**
 * The line games' persistence boundary, one for both games.
 *
 * Every command is one atomic step with the room locked, and every command and
 * read first brings the room up to the clock the storage itself keeps: no
 * caller ever passes a time in. Failures are LineaError, except a code already
 * issued to any runtime, which is RoomCodeRegistryCollisionError.
 *
 * Both implementations are held to __tests__/helpers/lineaRoomRepositoryContract.ts.
 */

export interface LineaSeat {
  roomId: string;
  side: LineaSide;
}

export interface LineaRepository {
  /** The room, its HOME player and its Room Registry row, together. */
  createRoom(input: { roomId: string; roomCode: string; game: LineaGame; displayName: string; tokenHash: string }): Promise<void>;
  /** For someone with the code and no seat. Only reads. */
  previewRoom(roomCode: string): Promise<LineaPreview>;
  /** Takes the AWAY seat and starts the first match. A third person is refused. */
  joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }>;
  findSeatByTokenHash(tokenHash: string): Promise<LineaSeat | null>;
  /**
   * The seat that name key holds in the room with that code, while the room is live (not closed, used within the
   * last day); otherwise null. Only reads.
   */
  findSeatByName(roomCode: string, nameKey: string): Promise<LineaSeat | null>;
  /** Gives that seat another token, if the name key still holds it, and says whether it did. The old one stops working. */
  replaceSeatToken(seat: LineaSeat, nameKey: string, tokenHash: string): Promise<boolean>;
  /** The server's picture: show a player projectLinea() of it. */
  readRoom(roomId: string): Promise<LineaSnapshot>;
  play(roomId: string, side: LineaSide, matchNumber: number, row: number, col: number): Promise<void>;
  requestRematch(roomId: string, side: LineaSide, matchNumber: number): Promise<void>;
  /** Erases rooms nobody has used for a day (their codes stay issued). Returns how many. */
  purgeIdleRooms(): Promise<number>;
}
