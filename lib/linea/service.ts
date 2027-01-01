import { randomUUID } from "node:crypto";

import { hashPlayerToken, newPlayerToken } from "../duel/playerToken";
import { cleanPlayerName, playerNameKey } from "../duel/rules";
import { DuelError } from "../duel/types";
import { RoomCodeRegistryCollisionError } from "../rooms/types";
import { generateRoomCode } from "../session/roomCode";
import type { LineaRepository, LineaSeat } from "./db/lineaRepository";
import { projectPreview, projectLinea, type LineaPreviewView, type LineaView } from "./projection";
import { LINEA_BOARDS } from "./rules";
import { LineaError, type LineaGame, type LineaSide } from "./types";

/**
 * The line games' commands. Everything after create and join starts from a player's
 * token, never from a room or side the caller names, so a player can only ever
 * act as themselves. Input is checked here; the rules are enforced by the
 * repository, atomically. Every answer is the caller's own view.
 */

const MAX_ROOM_CODE_RETRIES = 5;
const ROOM_CODE = /^[A-Z0-9]{1,12}$/;

export interface LineaServiceDeps {
  repo: LineaRepository;
  newRoomCode?: () => string;
  newId?: () => string;
  newToken?: () => string;
}

export interface LineaEntry {
  /** Shown once. Only its hash is stored. */
  token: string;
  side: LineaSide;
  view: LineaView;
}

/** The same names the duel accepts. */
function playerName(raw: unknown): string {
  try {
    return cleanPlayerName(raw);
  } catch (err) {
    if (err instanceof DuelError) throw new LineaError("INVALID_NAME");
    throw err;
  }
}

function gameOf(raw: unknown): LineaGame {
  if (typeof raw !== "string" || !Object.prototype.hasOwnProperty.call(LINEA_BOARDS, raw)) throw new LineaError("INVALID_GAME");
  return raw as LineaGame;
}

function roomCodeOf(raw: unknown): string {
  const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!ROOM_CODE.test(code)) throw new LineaError("ROOM_NOT_FOUND");
  return code;
}

function smallInt(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= -1000 && raw <= 1_000_000;
}

export class LineaService {
  private readonly repo: LineaRepository;
  private readonly newRoomCode: () => string;
  private readonly newId: () => string;
  private readonly newToken: () => string;

  constructor(deps: LineaServiceDeps) {
    this.repo = deps.repo;
    this.newRoomCode = deps.newRoomCode ?? generateRoomCode;
    this.newId = deps.newId ?? (() => randomUUID());
    this.newToken = deps.newToken ?? newPlayerToken;
  }

  async createRoom(input: { displayName: unknown; game: unknown }): Promise<LineaEntry> {
    const displayName = playerName(input.displayName);
    const game = gameOf(input.game);
    const token = this.newToken();
    for (let attempt = 0; attempt < MAX_ROOM_CODE_RETRIES; attempt++) {
      const roomId = this.newId();
      try {
        await this.repo.createRoom({ roomId, roomCode: this.newRoomCode(), game, displayName, tokenHash: hashPlayerToken(token) });
      } catch (err) {
        if (err instanceof RoomCodeRegistryCollisionError) continue;
        throw err;
      }
      return { token, side: "HOME", view: await this.viewFor({ roomId, side: "HOME" }) };
    }
    throw new LineaError("CODE_ALLOCATION_FAILED");
  }

  /** For someone holding the link and no seat. Needs no token and changes nothing. */
  async preview(roomCode: unknown): Promise<LineaPreviewView> {
    return projectPreview(await this.repo.previewRoom(roomCodeOf(roomCode)));
  }

  async joinRoom(input: { roomCode: unknown; displayName: unknown }): Promise<LineaEntry> {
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
  async findSeat(input: { roomCode: unknown; displayName: string | null }): Promise<{ side: LineaSide } | null> {
    const held = await this.seatOfName(input);
    return held ? { side: held.seat.side } : null;
  }

  /** Moves that seat to whoever asks: a new token, and the previous one stops working. */
  async takeSeat(input: { roomCode: unknown; displayName: string | null }): Promise<LineaEntry> {
    const held = await this.seatOfName(input);
    const token = this.newToken();
    if (!held || !(await this.repo.replaceSeatToken(held.seat, held.nameKey, hashPlayerToken(token)))) {
      throw new LineaError("SEAT_NOT_FOUND");
    }
    return { token, side: held.seat.side, view: await this.viewFor(held.seat) };
  }

  async read(token: string | null): Promise<LineaView> {
    return this.viewFor(await this.seat(token));
  }

  async move(token: string | null, input: { matchNumber: unknown; row: unknown; col: unknown }): Promise<LineaView> {
    const seat = await this.seat(token);
    if (!smallInt(input.matchNumber)) throw new LineaError("STALE_MATCH");
    // 4 en línea sends no row: the piece falls.
    const row = input.row === undefined || input.row === null ? 0 : input.row;
    if (!smallInt(row) || !smallInt(input.col)) throw new LineaError("INVALID_CELL");
    await this.repo.play(seat.roomId, seat.side, input.matchNumber, row, input.col);
    return this.viewFor(seat);
  }

  async rematch(token: string | null, input: { matchNumber: unknown }): Promise<LineaView> {
    const seat = await this.seat(token);
    if (!smallInt(input.matchNumber)) throw new LineaError("STALE_MATCH");
    await this.repo.requestRematch(seat.roomId, seat.side, input.matchNumber);
    return this.viewFor(seat);
  }

  private async seatOfName(input: { roomCode: unknown; displayName: string | null }): Promise<{ seat: LineaSeat; nameKey: string } | null> {
    if (input.displayName === null) return null;
    let nameKey: string;
    let roomCode: string;
    try {
      // Cleaned as on the way in, so that it is the key the seat was taken with.
      nameKey = playerNameKey(playerName(input.displayName));
      roomCode = roomCodeOf(input.roomCode);
    } catch (err) {
      if (err instanceof LineaError) return null;
      throw err;
    }
    const seat = await this.repo.findSeatByName(roomCode, nameKey);
    return seat ? { seat, nameKey } : null;
  }

  private async seat(token: string | null): Promise<LineaSeat> {
    if (!token) throw new LineaError("INVALID_TOKEN");
    const seat = await this.repo.findSeatByTokenHash(hashPlayerToken(token));
    if (!seat) throw new LineaError("INVALID_TOKEN");
    return seat;
  }

  private async viewFor(seat: LineaSeat): Promise<LineaView> {
    return projectLinea(await this.repo.readRoom(seat.roomId), seat.side);
  }
}
