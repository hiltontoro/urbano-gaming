import type { ChessDrawAction, ChessPreview, ChessSide, ChessSnapshot, ComputedMove } from "../types";

/**
 * Chess's persistence boundary.
 *
 * Every command is one atomic step with the room locked, and every command and
 * read first brings the room up to the clock the storage itself keeps: no
 * caller ever passes a time in. Failures are ChessError, except a code already
 * issued to any runtime, which is RoomCodeRegistryCollisionError.
 *
 * Both implementations are held to __tests__/helpers/chessRoomRepositoryContract.ts.
 */

export interface ChessSeat {
  roomId: string;
  side: ChessSide;
}

export interface ChessRepository {
  /** The room, its HOME player and its Room Registry row, together. */
  createRoom(input: { roomId: string; roomCode: string; minutes: number; displayName: string; tokenHash: string }): Promise<void>;
  /** For someone with the code and no seat. Only reads. */
  previewRoom(roomCode: string): Promise<ChessPreview>;
  /** Takes the AWAY seat and starts the first match. A third person is refused. */
  joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }>;
  findSeatByTokenHash(tokenHash: string): Promise<ChessSeat | null>;
  /**
   * The seat that name key holds in the room with that code, while the room is live (not closed, used within the
   * last day); otherwise null. Only reads.
   */
  findSeatByName(roomCode: string, nameKey: string): Promise<ChessSeat | null>;
  /** Gives that seat another token, if the name key still holds it, and says whether it did. The old one stops working. */
  replaceSeatToken(seat: ChessSeat, nameKey: string, tokenHash: string): Promise<boolean>;
  /** The server's picture: show a player projectChess() of it. */
  readRoom(roomId: string): Promise<ChessSnapshot>;
  /**
   * Stores a move the server worked out from the position after `ply` half moves.
   * STALE_POSITION if the match has moved on since.
   */
  play(roomId: string, side: ChessSide, matchNumber: number, ply: number, move: ComputedMove): Promise<void>;
  resign(roomId: string, side: ChessSide, matchNumber: number): Promise<void>;
  answerDraw(roomId: string, side: ChessSide, matchNumber: number, action: ChessDrawAction): Promise<void>;
  requestRematch(roomId: string, side: ChessSide, matchNumber: number): Promise<void>;
  /** Erases rooms nobody has used for a day (their codes stay issued). Returns how many. */
  purgeIdleRooms(): Promise<number>;
}
