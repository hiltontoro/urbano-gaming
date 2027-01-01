import { playerNameKey } from "../../duel/rules";
import { InMemoryRoomStore } from "../../rooms/db/inMemoryRoomRepository";
import {
  CHESS_RULES,
  advanceRoom,
  answerDraw,
  assertLive,
  createRoomState,
  joinRoomState,
  play,
  requestRematch,
  resign,
  roomData,
  type ChessRoomState,
} from "../rules";
import {
  ChessError,
  type ChessDrawAction,
  type ChessPreview,
  type ChessSide,
  type ChessSnapshot,
  type ComputedMove,
} from "../types";
import type { ChessRepository, ChessSeat } from "./chessRepository";

export interface InMemoryChessOptions {
  /** The storage's clock, in epoch milliseconds. */
  now?: () => number;
  random?: () => number;
}

/**
 * The model of the database, for tests. Each method body runs without yielding,
 * so it is as atomic as a locked transaction, and a command that fails leaves
 * the room as it was.
 */
export class InMemoryChessRepository implements ChessRepository {
  private rooms = new Map<string, ChessRoomState>();
  private seats = new Map<string, ChessSeat>();
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    private readonly registry: InMemoryRoomStore = new InMemoryRoomStore(),
    options: InMemoryChessOptions = {}
  ) {
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
  }

  async createRoom(input: { roomId: string; roomCode: string; minutes: number; displayName: string; tokenHash: string }): Promise<void> {
    this.registry.register(input.roomCode, "CHESS_ROOM", input.roomId);
    this.rooms.set(
      input.roomId,
      createRoomState({ id: input.roomId, code: input.roomCode, minutes: input.minutes, displayName: input.displayName, now: this.now() })
    );
    this.seats.set(input.tokenHash, { roomId: input.roomId, side: "HOME" });
  }

  async previewRoom(roomCode: string): Promise<ChessPreview> {
    const state = this.byCode(roomCode);
    assertLive(state, this.now());
    return { challenger: state.players[0].displayName, open: state.players.length === 1, minutes: state.minutes };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }> {
    const state = this.byCode(input.roomCode);
    joinRoomState(state, input.displayName, playerNameKey, this.now(), { random: this.random });
    this.seats.set(input.tokenHash, { roomId: state.id, side: "AWAY" });
    return { roomId: state.id };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<ChessSeat | null> {
    const seat = this.seats.get(tokenHash);
    return seat ? { ...seat } : null;
  }

  async findSeatByName(roomCode: string, nameKey: string): Promise<ChessSeat | null> {
    const record = this.registry.findByRoomCode(roomCode);
    const state = record?.runtimeType === "CHESS_ROOM" ? this.rooms.get(record.runtimeId) : undefined;
    // The rule of assertLive: a room nobody used for a day holds no seats.
    if (!state || state.lastActivityAt < this.now() - CHESS_RULES.idleMs) return null;
    const player = state.players.find((p) => playerNameKey(p.displayName) === nameKey);
    return player ? { roomId: state.id, side: player.side } : null;
  }

  async replaceSeatToken(seat: ChessSeat, nameKey: string, tokenHash: string): Promise<boolean> {
    const player = this.rooms.get(seat.roomId)?.players.find((p) => p.side === seat.side);
    if (!player || playerNameKey(player.displayName) !== nameKey) return false;
    for (const [hash, held] of this.seats) if (held.roomId === seat.roomId && held.side === seat.side) this.seats.delete(hash);
    this.seats.set(tokenHash, { roomId: seat.roomId, side: seat.side });
    return true;
  }

  async readRoom(roomId: string): Promise<ChessSnapshot> {
    const { state, now } = this.live(roomId);
    return { now, room: roomData(state) };
  }

  async play(roomId: string, side: ChessSide, matchNumber: number, ply: number, move: ComputedMove): Promise<void> {
    const { state, now } = this.live(roomId);
    play(state, side, matchNumber, ply, move, now);
  }

  async resign(roomId: string, side: ChessSide, matchNumber: number): Promise<void> {
    const { state, now } = this.live(roomId);
    resign(state, side, matchNumber, now);
  }

  async answerDraw(roomId: string, side: ChessSide, matchNumber: number, action: ChessDrawAction): Promise<void> {
    const { state, now } = this.live(roomId);
    answerDraw(state, side, matchNumber, action, now);
  }

  async requestRematch(roomId: string, side: ChessSide, matchNumber: number): Promise<void> {
    const { state, now } = this.live(roomId);
    requestRematch(state, side, matchNumber, now);
  }

  async purgeIdleRooms(): Promise<number> {
    const limit = this.now() - CHESS_RULES.idleMs;
    let erased = 0;
    for (const [id, state] of this.rooms) {
      if (state.lastActivityAt >= limit) continue;
      this.rooms.delete(id);
      for (const [hash, seat] of this.seats) if (seat.roomId === id) this.seats.delete(hash);
      erased += 1;
    }
    return erased;
  }

  private byCode(roomCode: string): ChessRoomState {
    const record = this.registry.findByRoomCode(roomCode);
    if (!record || record.runtimeType !== "CHESS_ROOM") throw new ChessError("ROOM_NOT_FOUND");
    const state = this.rooms.get(record.runtimeId);
    if (!state) throw new ChessError("ROOM_CLOSED");
    return state;
  }

  private live(roomId: string): { state: ChessRoomState; now: number } {
    const state = this.rooms.get(roomId);
    if (!state) throw new ChessError("ROOM_NOT_FOUND");
    const now = this.now();
    assertLive(state, now);
    advanceRoom(state, now);
    return { state, now };
  }
}
