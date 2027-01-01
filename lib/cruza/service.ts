import { randomUUID } from "node:crypto";

import { hashPlayerToken, newPlayerToken } from "../duel/playerToken";
import { cleanPlayerName, playerNameKey } from "../duel/rules";
import { DuelError } from "../duel/types";
import { RoomCodeRegistryCollisionError } from "../rooms/types";
import { generateRoomCode } from "../session/roomCode";
import type { CruzaRepository, CruzaSeat } from "./db/cruzaRepository";
import { projectCruza, projectPreview, type CruzaPreviewView, type CruzaView } from "./projection";
import { CRUZA_RULES, computeTurn, newOpening, otherSide } from "./rules";
import { CruzaError, type CruzaPlacement, type CruzaPuzzle, type CruzaSide } from "./types";

/**
 * Cruza's commands. Everything after create and join starts from a player's
 * token, never from a room or side the caller names, so a player can only ever
 * act as themselves. A turn is worked out here, from the stored match and its
 * answers, and the repository stores it only if that turn is still the current
 * one.
 */

const MAX_ROOM_CODE_RETRIES = 5;
const ROOM_CODE = /^[A-Z0-9]{1,12}$/;
const LETTER = /^[A-ZÑ]$/;

export interface CruzaServiceDeps {
  repo: CruzaRepository;
  newRoomCode?: () => string;
  newId?: () => string;
  newToken?: () => string;
  random?: () => number;
}

export interface CruzaEntry {
  /** Shown once. Only its hash is stored. */
  token: string;
  side: CruzaSide;
  view: CruzaView;
}

/** The same names the duel accepts. */
function playerName(raw: unknown): string {
  try {
    return cleanPlayerName(raw);
  } catch (err) {
    if (err instanceof DuelError) throw new CruzaError("INVALID_NAME");
    throw err;
  }
}

function turnSecondsOf(raw: unknown): number {
  if (typeof raw !== "number" || !CRUZA_RULES.turnSeconds.includes(raw)) throw new CruzaError("INVALID_TIME");
  return raw;
}

function roomCodeOf(raw: unknown): string {
  const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!ROOM_CODE.test(code)) throw new CruzaError("ROOM_NOT_FOUND");
  return code;
}

function countOf(raw: unknown, code: "STALE_MATCH" | "STALE_TURN"): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > 1_000_000) throw new CruzaError(code);
  return raw;
}

function placementsOf(raw: unknown): CruzaPlacement[] {
  if (!Array.isArray(raw) || raw.length > CRUZA_RULES.handSize) throw new CruzaError("INVALID_LETTERS");
  return raw.map((one) => {
    const cell = (one as CruzaPlacement | null)?.cell;
    const letter = (one as CruzaPlacement | null)?.letter;
    if (typeof cell !== "number" || !Number.isInteger(cell) || cell < 0 || typeof letter !== "string" || !LETTER.test(letter)) {
      throw new CruzaError("INVALID_LETTERS");
    }
    return { cell, letter };
  });
}

export class CruzaService {
  private readonly repo: CruzaRepository;
  private readonly newRoomCode: () => string;
  private readonly newId: () => string;
  private readonly newToken: () => string;
  private readonly random: () => number;

  constructor(deps: CruzaServiceDeps) {
    this.repo = deps.repo;
    this.newRoomCode = deps.newRoomCode ?? generateRoomCode;
    this.newId = deps.newId ?? (() => randomUUID());
    this.newToken = deps.newToken ?? newPlayerToken;
    this.random = deps.random ?? (() => Math.random());
  }

  async createRoom(input: { displayName: unknown; turnSeconds: unknown }): Promise<CruzaEntry> {
    const displayName = playerName(input.displayName);
    const turnSeconds = turnSecondsOf(input.turnSeconds);
    // Better to say so now than after a friend has the link.
    await this.puzzle(null);
    const token = this.newToken();
    for (let attempt = 0; attempt < MAX_ROOM_CODE_RETRIES; attempt++) {
      const roomId = this.newId();
      try {
        await this.repo.createRoom({ roomId, roomCode: this.newRoomCode(), turnSeconds, displayName, tokenHash: hashPlayerToken(token) });
      } catch (err) {
        if (err instanceof RoomCodeRegistryCollisionError) continue;
        throw err;
      }
      return { token, side: "HOME", view: await this.viewFor({ roomId, side: "HOME" }) };
    }
    throw new CruzaError("CODE_ALLOCATION_FAILED");
  }

  /** For someone holding the link and no seat. Needs no token and changes nothing. */
  async preview(roomCode: unknown): Promise<CruzaPreviewView> {
    return projectPreview(await this.repo.previewRoom(roomCodeOf(roomCode)));
  }

  async joinRoom(input: { roomCode: unknown; displayName: unknown }): Promise<CruzaEntry> {
    const roomCode = roomCodeOf(input.roomCode);
    const displayName = playerName(input.displayName);
    const starter: CruzaSide = this.random() < 0.5 ? "HOME" : "AWAY";
    const opening = newOpening(await this.puzzle(null), starter, this.random);
    const token = this.newToken();
    const { roomId } = await this.repo.joinRoom({ roomCode, displayName, tokenHash: hashPlayerToken(token), opening });
    return { token, side: "AWAY", view: await this.viewFor({ roomId, side: "AWAY" }) };
  }

  /**
   * The seat an account holds in a live room: the one under its own name. Null, never an error, when it holds none,
   * and when no name is given, because another account may carry the same one. Only reads.
   */
  async findSeat(input: { roomCode: unknown; displayName: string | null }): Promise<{ side: CruzaSide } | null> {
    const held = await this.seatOfName(input);
    return held ? { side: held.seat.side } : null;
  }

  /** Moves that seat to whoever asks: a new token, and the previous one stops working. */
  async takeSeat(input: { roomCode: unknown; displayName: string | null }): Promise<CruzaEntry> {
    const held = await this.seatOfName(input);
    const token = this.newToken();
    if (!held || !(await this.repo.replaceSeatToken(held.seat, held.nameKey, hashPlayerToken(token)))) {
      throw new CruzaError("SEAT_NOT_FOUND");
    }
    return { token, side: held.seat.side, view: await this.viewFor(held.seat) };
  }

  async read(token: string | null): Promise<CruzaView> {
    return this.viewFor(await this.seat(token));
  }

  async play(
    token: string | null,
    input: { matchNumber: unknown; turnNumber: unknown; letters: unknown }
  ): Promise<CruzaView> {
    const seat = await this.seat(token);
    const matchNumber = countOf(input.matchNumber, "STALE_MATCH");
    const turnNumber = countOf(input.turnNumber, "STALE_TURN");
    const placements = placementsOf(input.letters);
    const { room, now, puzzle } = await this.repo.readRoom(seat.roomId);
    const match = room.match;
    // The repository checks whose turn it is again, atomically: here it only keeps the answers apart.
    if (!match || !puzzle) throw new CruzaError("NOT_READY");
    if (match.number !== matchNumber) throw new CruzaError("STALE_MATCH");
    if (match.status !== "PLAYING") throw new CruzaError("NOT_PLAYING");
    if (match.turn !== seat.side || now < match.turnOpensAt!) throw new CruzaError("NOT_YOUR_TURN");
    if (match.turnNumber !== turnNumber) throw new CruzaError("STALE_TURN");
    const turn = computeTurn(puzzle, match, seat.side, placements, this.random);
    await this.repo.play(seat.roomId, seat.side, matchNumber, turnNumber, turn);
    return this.viewFor(seat);
  }

  async resign(token: string | null, input: { matchNumber: unknown }): Promise<CruzaView> {
    const seat = await this.seat(token);
    await this.repo.resign(seat.roomId, seat.side, countOf(input.matchNumber, "STALE_MATCH"));
    return this.viewFor(seat);
  }

  async rematch(token: string | null, input: { matchNumber: unknown }): Promise<CruzaView> {
    const seat = await this.seat(token);
    const matchNumber = countOf(input.matchNumber, "STALE_MATCH");
    const { room } = await this.repo.readRoom(seat.roomId);
    if (!room.match) throw new CruzaError("NOT_READY");
    // A new crossword, and the other one starts. Used only if this is the second request.
    const opening = newOpening(await this.puzzle(seat.roomId), otherSide(room.match.starter), this.random);
    await this.repo.requestRematch(seat.roomId, seat.side, matchNumber, opening);
    return this.viewFor(seat);
  }

  private async puzzle(roomId: string | null): Promise<CruzaPuzzle> {
    const puzzle = await this.repo.pickPuzzle(roomId);
    if (!puzzle) throw new CruzaError("NO_PUZZLES");
    return puzzle;
  }

  private async seatOfName(input: { roomCode: unknown; displayName: string | null }): Promise<{ seat: CruzaSeat; nameKey: string } | null> {
    if (input.displayName === null) return null;
    let nameKey: string;
    let roomCode: string;
    try {
      // Cleaned as on the way in, so that it is the key the seat was taken with.
      nameKey = playerNameKey(playerName(input.displayName));
      roomCode = roomCodeOf(input.roomCode);
    } catch (err) {
      if (err instanceof CruzaError) return null;
      throw err;
    }
    const seat = await this.repo.findSeatByName(roomCode, nameKey);
    return seat ? { seat, nameKey } : null;
  }

  private async seat(token: string | null): Promise<CruzaSeat> {
    if (!token) throw new CruzaError("INVALID_TOKEN");
    const seat = await this.repo.findSeatByTokenHash(hashPlayerToken(token));
    if (!seat) throw new CruzaError("INVALID_TOKEN");
    return seat;
  }

  private async viewFor(seat: CruzaSeat): Promise<CruzaView> {
    return projectCruza(await this.repo.readRoom(seat.roomId), seat.side);
  }
}
