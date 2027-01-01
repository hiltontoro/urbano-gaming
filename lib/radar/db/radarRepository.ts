import type { RadarPreview, RadarSide, RadarSnapshot } from "../types";

/**
 * Radar's persistence boundary, parallel to the duel's and never merged with it
 * (nor with the hosted Pulse).
 *
 * Every command is one atomic step with the room locked, and every command and
 * read first brings the room up to the clock the storage itself keeps: no
 * caller ever passes a time in. Failures are RadarError, except a code already
 * issued to any runtime, which is RoomCodeRegistryCollisionError.
 *
 * Both implementations are held to __tests__/helpers/radarRoomRepositoryContract.ts.
 */

export interface RadarSeat {
  roomId: string;
  side: RadarSide;
}

export interface RadarRepository {
  /** The room, its HOME player and its Room Registry row, together. */
  createRoom(input: { roomId: string; roomCode: string; displayName: string; tokenHash: string }): Promise<void>;
  /** For someone with the code and no seat. Only reads. */
  previewRoom(roomCode: string): Promise<RadarPreview>;
  /** Takes the AWAY seat and opens the first match's setup. A third person is refused. */
  joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }>;
  findSeatByTokenHash(tokenHash: string): Promise<RadarSeat | null>;
  /**
   * Seat recovery: the seat under this name key in that room, if the room is live (not closed, used within the last day);
   * null otherwise. Only reads.
   */
  findSeatByNameKey(roomCode: string, nameKey: string): Promise<RadarSeat | null>;
  /**
   * Gives that seat a new token, so the old one stops working. The write is scoped by room, side and name key; false when it
   * changed no row. Call it only for a seat findSeatByNameKey just returned.
   */
  replaceSeatToken(seat: RadarSeat, nameKey: string, tokenHash: string): Promise<boolean>;
  /** The server's own picture, with both boards: show a player projectRadar() of it, never this. */
  readRoom(roomId: string): Promise<RadarSnapshot>;
  /** `forms` is judged here, by the storage. */
  commitForms(roomId: string, side: RadarSide, matchNumber: number, forms: unknown): Promise<void>;
  fire(roomId: string, side: RadarSide, matchNumber: number, row: number, col: number): Promise<void>;
  requestRematch(roomId: string, side: RadarSide, matchNumber: number): Promise<void>;
  /** Erases rooms nobody has used for a day (their codes stay issued). Returns how many. */
  purgeIdleRooms(): Promise<number>;
}
