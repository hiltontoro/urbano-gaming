import { randomUUID } from "node:crypto";

import { RoomCodeRegistryCollisionError } from "../rooms/types";
import { generateRoomCode } from "../session/roomCode";
import { findCategory, offeredCategories, type DuelCategory } from "./categories";
import type { DuelRepository, DuelSeat } from "./db/duelRepository";
import { hashPlayerToken, newPlayerToken } from "./playerToken";
import { projectDuel, projectPreview, type DuelPreviewView, type DuelView } from "./projection";
import { DEFAULT_QUESTION_COUNT, assertQuestionCount, cleanPlayerName } from "./rules";
import { DuelError, type DuelSide } from "./types";

/**
 * The duel's commands. Everything after create and join starts from a player's
 * token, never from a room or side the caller names, so a player can only ever
 * act as themselves. Input is checked here; the rules are enforced by the
 * repository, atomically. Every answer is the caller's own view.
 */

const MAX_ROOM_CODE_RETRIES = 5;
const MAX_INT = 2_147_483_647;
const ROOM_CODE = /^[A-Z0-9]{1,12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DuelServiceDeps {
  repo: DuelRepository;
  newRoomCode?: () => string;
  newId?: () => string;
  newToken?: () => string;
}

export interface DuelEntry {
  /** Shown once. Only its hash is stored. */
  token: string;
  side: DuelSide;
  view: DuelView;
}

function categoryKey(raw: unknown): string {
  const category = findCategory(raw);
  if (!category) throw new DuelError("INVALID_CATEGORY");
  return category.key;
}

function roomCodeOf(raw: unknown): string {
  const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!ROOM_CODE.test(code)) throw new DuelError("ROOM_NOT_FOUND");
  return code;
}

function roundIdOf(raw: unknown): string {
  if (typeof raw !== "string" || !UUID.test(raw)) throw new DuelError("ROUND_NOT_FOUND");
  return raw.toLowerCase();
}

function isInt32(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= -MAX_INT - 1 && raw <= MAX_INT;
}

export class DuelService {
  private readonly repo: DuelRepository;
  private readonly newRoomCode: () => string;
  private readonly newId: () => string;
  private readonly newToken: () => string;

  constructor(deps: DuelServiceDeps) {
    this.repo = deps.repo;
    this.newRoomCode = deps.newRoomCode ?? generateRoomCode;
    this.newId = deps.newId ?? (() => randomUUID());
    this.newToken = deps.newToken ?? newPlayerToken;
  }

  /** What can be chosen right now. */
  async categories(): Promise<DuelCategory[]> {
    return offeredCategories(await this.repo.activeQuestionCounts()).map(({ key, label }) => ({ key, label }));
  }

  /** `questionCount` left out means the default; anything else must be one of the offered numbers. */
  async createRoom(input: { displayName: unknown; category: unknown; questionCount?: unknown }): Promise<DuelEntry> {
    const displayName = cleanPlayerName(input.displayName);
    const category = categoryKey(input.category);
    const questionCount = input.questionCount === undefined ? DEFAULT_QUESTION_COUNT : input.questionCount;
    assertQuestionCount(questionCount);
    const token = this.newToken();
    for (let attempt = 0; attempt < MAX_ROOM_CODE_RETRIES; attempt++) {
      const roomId = this.newId();
      try {
        await this.repo.createRoom({
          roomId,
          roomCode: this.newRoomCode(),
          category,
          questionCount,
          displayName,
          tokenHash: hashPlayerToken(token),
        });
      } catch (err) {
        if (err instanceof RoomCodeRegistryCollisionError) continue;
        throw err;
      }
      return { token, side: "HOME", view: await this.viewFor({ roomId, side: "HOME" }) };
    }
    throw new DuelError("CODE_ALLOCATION_FAILED");
  }

  /** For someone holding the link and no seat. Needs no token and changes nothing. */
  async preview(roomCode: unknown): Promise<DuelPreviewView> {
    return projectPreview(await this.repo.previewRoom(roomCodeOf(roomCode)));
  }

  async joinRoom(input: { roomCode: unknown; displayName: unknown }): Promise<DuelEntry> {
    const roomCode = roomCodeOf(input.roomCode);
    const displayName = cleanPlayerName(input.displayName);
    const token = this.newToken();
    const { roomId } = await this.repo.joinRoom({ roomCode, displayName, tokenHash: hashPlayerToken(token) });
    return { token, side: "AWAY", view: await this.viewFor({ roomId, side: "AWAY" }) };
  }

  async read(token: string | null): Promise<DuelView> {
    return this.viewFor(await this.seat(token));
  }

  async confirm(token: string | null): Promise<DuelView> {
    const seat = await this.seat(token);
    await this.repo.confirm(seat.roomId, seat.side);
    return this.viewFor(seat);
  }

  async answer(token: string | null, input: { roundId: unknown; answer: unknown }): Promise<DuelView> {
    const seat = await this.seat(token);
    const roundId = roundIdOf(input.roundId);
    if (!isInt32(input.answer)) throw new DuelError("INVALID_ANSWER");
    await this.repo.submitAnswer(seat.roomId, seat.side, roundId, input.answer);
    return this.viewFor(seat);
  }

  async rematch(token: string | null, input: { matchNumber: unknown; category?: unknown }): Promise<DuelView> {
    const seat = await this.seat(token);
    if (!isInt32(input.matchNumber)) throw new DuelError("STALE_MATCH");
    const category = input.category === undefined || input.category === null ? null : categoryKey(input.category);
    await this.repo.requestRematch(seat.roomId, seat.side, input.matchNumber, category);
    return this.viewFor(seat);
  }

  async report(token: string | null, input: { roundId: unknown }): Promise<void> {
    const seat = await this.seat(token);
    await this.repo.reportQuestion(seat.roomId, seat.side, roundIdOf(input.roundId));
  }

  private async seat(token: string | null): Promise<DuelSeat> {
    if (!token) throw new DuelError("INVALID_TOKEN");
    const seat = await this.repo.findSeatByTokenHash(hashPlayerToken(token));
    if (!seat) throw new DuelError("INVALID_TOKEN");
    return seat;
  }

  private async viewFor(seat: DuelSeat): Promise<DuelView> {
    return projectDuel(await this.repo.readRoom(seat.roomId), seat.side);
  }
}
