import { randomUUID } from "node:crypto";

import { hashPlayerToken, newPlayerToken } from "../duel/playerToken";
import { cleanPlayerName, playerNameKey } from "../duel/rules";
import { DuelError } from "../duel/types";
import { RoomCodeRegistryCollisionError } from "../rooms/types";
import { generateRoomCode } from "../session/roomCode";
import type { ChessRepository, ChessSeat } from "./db/chessRepository";
import { squareIndex, type PromotionPiece } from "./engine";
import { projectChess, projectPreview, type ChessPreviewView, type ChessView } from "./projection";
import { CHESS_RULES, computeMove } from "./rules";
import { ChessError, type ChessDrawAction, type ChessSide, type MoveInput } from "./types";

/**
 * Chess's commands. Everything after create and join starts from a player's
 * token, never from a room or side the caller names, so a player can only ever
 * act as themselves. A move is worked out here, from the stored position, and the
 * repository stores it only if that position is still the current one.
 */

const MAX_ROOM_CODE_RETRIES = 5;
const ROOM_CODE = /^[A-Z0-9]{1,12}$/;
const DRAW_ACTIONS: ChessDrawAction[] = ["OFFER", "ACCEPT", "DECLINE"];

export interface ChessServiceDeps {
  repo: ChessRepository;
  newRoomCode?: () => string;
  newId?: () => string;
  newToken?: () => string;
}

export interface ChessEntry {
  /** Shown once. Only its hash is stored. */
  token: string;
  side: ChessSide;
  view: ChessView;
}

/** The same names the duel accepts. */
function playerName(raw: unknown): string {
  try {
    return cleanPlayerName(raw);
  } catch (err) {
    if (err instanceof DuelError) throw new ChessError("INVALID_NAME");
    throw err;
  }
}

function minutesOf(raw: unknown): number {
  if (typeof raw !== "number" || !CHESS_RULES.minutes.includes(raw)) throw new ChessError("INVALID_CLOCK");
  return raw;
}

function roomCodeOf(raw: unknown): string {
  const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!ROOM_CODE.test(code)) throw new ChessError("ROOM_NOT_FOUND");
  return code;
}

function matchNumberOf(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > 1_000_000) throw new ChessError("STALE_MATCH");
  return raw;
}

function moveOf(input: { from: unknown; to: unknown; promotion: unknown }): MoveInput {
  const from = typeof input.from === "string" ? squareIndex(input.from) : -1;
  const to = typeof input.to === "string" ? squareIndex(input.to) : -1;
  const promotion = input.promotion === undefined || input.promotion === null ? null : input.promotion;
  if (from < 0 || to < 0 || (promotion !== null && !["q", "r", "b", "n"].includes(promotion as string))) {
    throw new ChessError("ILLEGAL_MOVE");
  }
  return { from, to, promotion: promotion as PromotionPiece | null };
}

export class ChessService {
  private readonly repo: ChessRepository;
  private readonly newRoomCode: () => string;
  private readonly newId: () => string;
  private readonly newToken: () => string;

  constructor(deps: ChessServiceDeps) {
    this.repo = deps.repo;
    this.newRoomCode = deps.newRoomCode ?? generateRoomCode;
    this.newId = deps.newId ?? (() => randomUUID());
    this.newToken = deps.newToken ?? newPlayerToken;
  }

  async createRoom(input: { displayName: unknown; minutes: unknown }): Promise<ChessEntry> {
    const displayName = playerName(input.displayName);
    const minutes = minutesOf(input.minutes);
    const token = this.newToken();
    for (let attempt = 0; attempt < MAX_ROOM_CODE_RETRIES; attempt++) {
      const roomId = this.newId();
      try {
        await this.repo.createRoom({ roomId, roomCode: this.newRoomCode(), minutes, displayName, tokenHash: hashPlayerToken(token) });
      } catch (err) {
        if (err instanceof RoomCodeRegistryCollisionError) continue;
        throw err;
      }
      return { token, side: "HOME", view: await this.viewFor({ roomId, side: "HOME" }) };
    }
    throw new ChessError("CODE_ALLOCATION_FAILED");
  }

  /** For someone holding the link and no seat. Needs no token and changes nothing. */
  async preview(roomCode: unknown): Promise<ChessPreviewView> {
    return projectPreview(await this.repo.previewRoom(roomCodeOf(roomCode)));
  }

  async joinRoom(input: { roomCode: unknown; displayName: unknown }): Promise<ChessEntry> {
    const roomCode = roomCodeOf(input.roomCode);
    const displayName = playerName(input.displayName);
    const token = this.newToken();
    const { roomId } = await this.repo.joinRoom({ roomCode, displayName, tokenHash: hashPlayerToken(token) });
    return { token, side: "AWAY", view: await this.viewFor({ roomId, side: "AWAY" }) };
  }

  /**
   * The seat an account's name holds in a live room, or null: for someone who opens their own game on another phone or
   * browser. Only reads. `displayName` is null when the name cannot prove whose seat it is.
   */
  async findSeat(input: { roomCode: unknown; displayName: string | null }): Promise<{ side: ChessSide } | null> {
    const held = await this.seatOfName(input);
    return held ? { side: held.seat.side } : null;
  }

  /** Moves that seat to whoever asks: a new token, and the previous one stops working. */
  async takeSeat(input: { roomCode: unknown; displayName: string | null }): Promise<ChessEntry> {
    const held = await this.seatOfName(input);
    const token = this.newToken();
    if (!held || !(await this.repo.replaceSeatToken(held.seat, held.nameKey, hashPlayerToken(token)))) {
      throw new ChessError("SEAT_NOT_FOUND");
    }
    return { token, side: held.seat.side, view: await this.viewFor(held.seat) };
  }

  async read(token: string | null): Promise<ChessView> {
    return this.viewFor(await this.seat(token));
  }

  async move(
    token: string | null,
    input: { matchNumber: unknown; from: unknown; to: unknown; promotion?: unknown }
  ): Promise<ChessView> {
    const seat = await this.seat(token);
    const matchNumber = matchNumberOf(input.matchNumber);
    const wanted = moveOf({ from: input.from, to: input.to, promotion: input.promotion });
    const { room, now } = await this.repo.readRoom(seat.roomId);
    const match = room.match;
    // The repository checks all of this again, atomically: here it only keeps the answers apart.
    if (!match) throw new ChessError("NOT_READY");
    if (match.number !== matchNumber) throw new ChessError("STALE_MATCH");
    if (match.status !== "PLAYING") throw new ChessError("NOT_PLAYING");
    if (match.turn !== seat.side || now < match.turnOpensAt!) throw new ChessError("NOT_YOUR_TURN");
    await this.repo.play(seat.roomId, seat.side, matchNumber, match.moves.length, computeMove(match, seat.side, wanted));
    return this.viewFor(seat);
  }

  async resign(token: string | null, input: { matchNumber: unknown }): Promise<ChessView> {
    const seat = await this.seat(token);
    await this.repo.resign(seat.roomId, seat.side, matchNumberOf(input.matchNumber));
    return this.viewFor(seat);
  }

  async draw(token: string | null, input: { matchNumber: unknown; action: unknown }): Promise<ChessView> {
    const seat = await this.seat(token);
    const matchNumber = matchNumberOf(input.matchNumber);
    const action = input.action as ChessDrawAction;
    if (!DRAW_ACTIONS.includes(action)) throw new ChessError("INVALID_DRAW_ACTION");
    await this.repo.answerDraw(seat.roomId, seat.side, matchNumber, action);
    return this.viewFor(seat);
  }

  async rematch(token: string | null, input: { matchNumber: unknown }): Promise<ChessView> {
    const seat = await this.seat(token);
    await this.repo.requestRematch(seat.roomId, seat.side, matchNumberOf(input.matchNumber));
    return this.viewFor(seat);
  }

  private async seatOfName(input: { roomCode: unknown; displayName: string | null }): Promise<{ seat: ChessSeat; nameKey: string } | null> {
    if (input.displayName === null) return null;
    let nameKey: string;
    let roomCode: string;
    try {
      // Cleaned as on the way in, so that it is the key the seat was taken with.
      nameKey = playerNameKey(playerName(input.displayName));
      roomCode = roomCodeOf(input.roomCode);
    } catch (err) {
      if (err instanceof ChessError) return null;
      throw err;
    }
    const seat = await this.repo.findSeatByName(roomCode, nameKey);
    return seat ? { seat, nameKey } : null;
  }

  private async seat(token: string | null): Promise<ChessSeat> {
    if (!token) throw new ChessError("INVALID_TOKEN");
    const seat = await this.repo.findSeatByTokenHash(hashPlayerToken(token));
    if (!seat) throw new ChessError("INVALID_TOKEN");
    return seat;
  }

  private async viewFor(seat: ChessSeat): Promise<ChessView> {
    return projectChess(await this.repo.readRoom(seat.roomId), seat.side);
  }
}
