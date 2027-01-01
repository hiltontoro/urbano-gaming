import { randomUUID } from "node:crypto";

import { hashPlayerToken, newPlayerToken } from "../duel/playerToken";
import { cleanPlayerName, playerNameKey } from "../duel/rules";
import { DuelError } from "../duel/types";
import { RoomCodeRegistryCollisionError } from "../rooms/types";
import { generateRoomCode } from "../session/roomCode";
import type { RadarRepository, RadarSeat } from "./db/radarRepository";
import { projectPreview, projectRadar, type RadarPreviewView, type RadarView } from "./projection";
import { cleanForms } from "./rules";
import { RadarError, type RadarSide } from "./types";

/**
 * Radar's commands. Everything after create and join starts from a player's
 * token, never from a room or side the caller names, so a player can only ever
 * act as themselves. The one other way in is seat recovery, which goes by the
 * signed-in account's own name. Input is checked here; the rules are enforced by
 * the repository, atomically. Every answer is the caller's own view.
 */

const MAX_ROOM_CODE_RETRIES = 5;
const ROOM_CODE = /^[A-Z0-9]{1,12}$/;

export interface RadarServiceDeps {
  repo: RadarRepository;
  newRoomCode?: () => string;
  newId?: () => string;
  newToken?: () => string;
}

/** Who is asking for a seat back: the signed-in account's own name, and whether another account may carry it too. */
export interface RadarSeatClaim {
  roomCode: unknown;
  displayName: unknown;
  nameMayBeShared?: boolean;
}

export interface RadarEntry {
  /** Shown once. Only its hash is stored. */
  token: string;
  side: RadarSide;
  view: RadarView;
}

/** The same names the duel accepts. */
function playerName(raw: unknown): string {
  try {
    return cleanPlayerName(raw);
  } catch (err) {
    if (err instanceof DuelError) throw new RadarError("INVALID_NAME");
    throw err;
  }
}

function roomCodeOf(raw: unknown): string {
  const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!ROOM_CODE.test(code)) throw new RadarError("ROOM_NOT_FOUND");
  return code;
}

function smallInt(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= -1000 && raw <= 1_000_000;
}

export class RadarService {
  private readonly repo: RadarRepository;
  private readonly newRoomCode: () => string;
  private readonly newId: () => string;
  private readonly newToken: () => string;

  constructor(deps: RadarServiceDeps) {
    this.repo = deps.repo;
    this.newRoomCode = deps.newRoomCode ?? generateRoomCode;
    this.newId = deps.newId ?? (() => randomUUID());
    this.newToken = deps.newToken ?? newPlayerToken;
  }

  async createRoom(input: { displayName: unknown }): Promise<RadarEntry> {
    const displayName = playerName(input.displayName);
    const token = this.newToken();
    for (let attempt = 0; attempt < MAX_ROOM_CODE_RETRIES; attempt++) {
      const roomId = this.newId();
      try {
        await this.repo.createRoom({ roomId, roomCode: this.newRoomCode(), displayName, tokenHash: hashPlayerToken(token) });
      } catch (err) {
        if (err instanceof RoomCodeRegistryCollisionError) continue;
        throw err;
      }
      return { token, side: "HOME", view: await this.viewFor({ roomId, side: "HOME" }) };
    }
    throw new RadarError("CODE_ALLOCATION_FAILED");
  }

  /** For someone holding the link and no seat. Needs no token and changes nothing. */
  async preview(roomCode: unknown): Promise<RadarPreviewView> {
    return projectPreview(await this.repo.previewRoom(roomCodeOf(roomCode)));
  }

  async joinRoom(input: { roomCode: unknown; displayName: unknown }): Promise<RadarEntry> {
    const roomCode = roomCodeOf(input.roomCode);
    const displayName = playerName(input.displayName);
    const token = this.newToken();
    const { roomId } = await this.repo.joinRoom({ roomCode, displayName, tokenHash: hashPlayerToken(token) });
    return { token, side: "AWAY", view: await this.viewFor({ roomId, side: "AWAY" }) };
  }

  /** Seat recovery: the side this account holds in a live room, or null. Only reads. */
  async findSeat(claim: RadarSeatClaim): Promise<{ side: RadarSide } | null> {
    const held = await this.heldSeat(claim);
    return held ? { side: held.seat.side } : null;
  }

  /** Moves the account's seat to whoever asks: a new token, and the old one stops working. */
  async takeSeat(claim: RadarSeatClaim): Promise<RadarEntry> {
    const held = await this.heldSeat(claim);
    const token = this.newToken();
    if (!held || !(await this.repo.replaceSeatToken(held.seat, held.nameKey, hashPlayerToken(token)))) {
      throw new RadarError("SEAT_NOT_FOUND");
    }
    return { token, side: held.seat.side, view: await this.viewFor(held.seat) };
  }

  /**
   * A seat is this account's when it was taken under the account's name. A name another account may also carry proves nothing,
   * so it never holds a seat.
   */
  private async heldSeat(claim: RadarSeatClaim): Promise<{ seat: RadarSeat; nameKey: string } | null> {
    if (claim.nameMayBeShared) return null;
    let roomCode: string;
    let nameKey: string;
    try {
      roomCode = roomCodeOf(claim.roomCode);
      nameKey = playerNameKey(playerName(claim.displayName));
    } catch (err) {
      if (err instanceof RadarError) return null; // no seat can have been taken with such a code or name
      throw err;
    }
    const seat = await this.repo.findSeatByNameKey(roomCode, nameKey);
    return seat ? { seat, nameKey } : null;
  }

  async read(token: string | null): Promise<RadarView> {
    return this.viewFor(await this.seat(token));
  }

  async setup(token: string | null, input: { matchNumber: unknown; forms: unknown }): Promise<RadarView> {
    const seat = await this.seat(token);
    if (!smallInt(input.matchNumber)) throw new RadarError("STALE_MATCH");
    await this.repo.commitForms(seat.roomId, seat.side, input.matchNumber, cleanForms(input.forms));
    return this.viewFor(seat);
  }

  async fire(token: string | null, input: { matchNumber: unknown; row: unknown; col: unknown }): Promise<RadarView> {
    const seat = await this.seat(token);
    if (!smallInt(input.matchNumber)) throw new RadarError("STALE_MATCH");
    if (!smallInt(input.row) || !smallInt(input.col)) throw new RadarError("INVALID_CELL");
    await this.repo.fire(seat.roomId, seat.side, input.matchNumber, input.row, input.col);
    return this.viewFor(seat);
  }

  async rematch(token: string | null, input: { matchNumber: unknown }): Promise<RadarView> {
    const seat = await this.seat(token);
    if (!smallInt(input.matchNumber)) throw new RadarError("STALE_MATCH");
    await this.repo.requestRematch(seat.roomId, seat.side, input.matchNumber);
    return this.viewFor(seat);
  }

  private async seat(token: string | null): Promise<RadarSeat> {
    if (!token) throw new RadarError("INVALID_TOKEN");
    const seat = await this.repo.findSeatByTokenHash(hashPlayerToken(token));
    if (!seat) throw new RadarError("INVALID_TOKEN");
    return seat;
  }

  private async viewFor(seat: RadarSeat): Promise<RadarView> {
    return projectRadar(await this.repo.readRoom(seat.roomId), seat.side);
  }
}
