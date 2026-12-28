import type { DuelPreview, DuelSide, DuelSnapshot } from "../types";

/**
 * The duel's persistence boundary, parallel to the Session and Poker Table
 * repositories and never merged with them (nor with the hosted Duel).
 *
 * Every command is one atomic step with the room locked, and every command and
 * read first brings the room up to the clock the storage itself keeps: no
 * caller ever passes a time in. Failures are DuelError, except a code already
 * issued to any runtime, which is RoomCodeRegistryCollisionError.
 *
 * Both implementations are held to __tests__/helpers/duelRoomRepositoryContract.ts.
 */

export interface DuelSeat {
  roomId: string;
  side: DuelSide;
}

export interface DuelRepository {
  /** Active questions per bank category. */
  activeQuestionCounts(): Promise<Map<string, number>>;

  /** The room, its HOME player and its Room Registry row, together. */
  createRoom(input: {
    roomId: string;
    roomCode: string;
    category: string;
    /** 5, 10, 15 or 20; anything else is refused (INVALID_QUESTION_COUNT). */
    questionCount: number;
    displayName: string;
    tokenHash: string;
  }): Promise<void>;

  /**
   * For someone with the code and no seat. Only reads: it moves no game along
   * and does not count as activity.
   */
  previewRoom(roomCode: string): Promise<DuelPreview>;

  /** Takes the AWAY seat. A third person is refused. */
  joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }>;

  findSeatByTokenHash(tokenHash: string): Promise<DuelSeat | null>;

  /**
   * The room, brought up to date. This is the server's own picture, with the
   * correct answers: show a player projectDuel() of it, never this.
   */
  readRoom(roomId: string): Promise<DuelSnapshot>;

  confirm(roomId: string, side: DuelSide): Promise<void>;
  submitAnswer(roomId: string, side: DuelSide, roundId: string, answer: number): Promise<void>;
  /**
   * HOME: `category` null keeps the current one; a different one replaces it and
   * withdraws AWAY's pending request. AWAY: `category` is the one agreed to
   * (null: the one just played) and must still be the room's.
   */
  requestRematch(roomId: string, side: DuelSide, matchNumber: number, category: string | null): Promise<void>;
  /** Once per player, question and room; repeating is harmless. */
  reportQuestion(roomId: string, side: DuelSide, roundId: string): Promise<void>;

  /** Erases rooms nobody has used for a day (their codes stay issued). Returns how many. */
  purgeIdleRooms(): Promise<number>;
}
