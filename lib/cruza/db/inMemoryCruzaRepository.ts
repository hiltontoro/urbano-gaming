import { playerNameKey } from "../../duel/rules";
import { InMemoryRoomStore } from "../../rooms/db/inMemoryRoomRepository";
import {
  CRUZA_RULES,
  advanceRoom,
  assertLive,
  createRoomState,
  joinRoomState,
  play,
  requestRematch,
  resign,
  roomData,
  type CruzaRoomState,
} from "../rules";
import {
  CruzaError,
  type ComputedTurn,
  type CruzaOpening,
  type CruzaPreview,
  type CruzaPuzzle,
  type CruzaSide,
  type CruzaSnapshot,
} from "../types";
import type { CruzaRepository, CruzaSeat } from "./cruzaRepository";

export interface InMemoryCruzaOptions {
  /** The storage's clock, in epoch milliseconds. */
  now?: () => number;
  random?: () => number;
  puzzles?: CruzaPuzzle[];
}

/**
 * The model of the database, for tests. Each method body runs without yielding,
 * so it is as atomic as a locked transaction, and a command that fails leaves the
 * room as it was.
 */
export class InMemoryCruzaRepository implements CruzaRepository {
  private rooms = new Map<string, CruzaRoomState>();
  private seats = new Map<string, CruzaSeat>();
  private readonly puzzles: CruzaPuzzle[];
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    private readonly registry: InMemoryRoomStore = new InMemoryRoomStore(),
    options: InMemoryCruzaOptions = {}
  ) {
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
    this.puzzles = options.puzzles ?? [];
  }

  async createRoom(input: { roomId: string; roomCode: string; turnSeconds: number; displayName: string; tokenHash: string }): Promise<void> {
    this.registry.register(input.roomCode, "CRUZA_ROOM", input.roomId);
    this.rooms.set(
      input.roomId,
      createRoomState({ id: input.roomId, code: input.roomCode, turnSeconds: input.turnSeconds, displayName: input.displayName, now: this.now() })
    );
    this.seats.set(input.tokenHash, { roomId: input.roomId, side: "HOME" });
  }

  async previewRoom(roomCode: string): Promise<CruzaPreview> {
    const state = this.byCode(roomCode);
    assertLive(state, this.now());
    return { challenger: state.players[0].displayName, open: state.players.length === 1, turnSeconds: state.turnSeconds };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string; opening: CruzaOpening }): Promise<{ roomId: string }> {
    const state = this.byCode(input.roomCode);
    joinRoomState(state, input.displayName, playerNameKey, this.now(), input.opening);
    this.seats.set(input.tokenHash, { roomId: state.id, side: "AWAY" });
    return { roomId: state.id };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<CruzaSeat | null> {
    const seat = this.seats.get(tokenHash);
    return seat ? { ...seat } : null;
  }

  async findSeatByName(roomCode: string, nameKey: string): Promise<CruzaSeat | null> {
    const record = this.registry.findByRoomCode(roomCode);
    const state = record?.runtimeType === "CRUZA_ROOM" ? this.rooms.get(record.runtimeId) : undefined;
    // The rule of assertLive: a room nobody used for a day holds no seats.
    if (!state || state.lastActivityAt < this.now() - CRUZA_RULES.idleMs) return null;
    const player = state.players.find((p) => playerNameKey(p.displayName) === nameKey);
    return player ? { roomId: state.id, side: player.side } : null;
  }

  async replaceSeatToken(seat: CruzaSeat, nameKey: string, tokenHash: string): Promise<boolean> {
    const player = this.rooms.get(seat.roomId)?.players.find((p) => p.side === seat.side);
    if (!player || playerNameKey(player.displayName) !== nameKey) return false;
    for (const [hash, held] of this.seats) if (held.roomId === seat.roomId && held.side === seat.side) this.seats.delete(hash);
    this.seats.set(tokenHash, { roomId: seat.roomId, side: seat.side });
    return true;
  }

  async readRoom(roomId: string): Promise<CruzaSnapshot> {
    const { state, now } = this.live(roomId);
    const puzzle = this.puzzles.find((p) => p.id === state.match?.puzzleId) ?? null;
    return { now, room: roomData(state), puzzle };
  }

  async play(roomId: string, side: CruzaSide, matchNumber: number, turnNumber: number, turn: ComputedTurn): Promise<void> {
    const { state, now } = this.live(roomId);
    play(state, side, matchNumber, turnNumber, turn, now);
  }

  async resign(roomId: string, side: CruzaSide, matchNumber: number): Promise<void> {
    const { state, now } = this.live(roomId);
    resign(state, side, matchNumber, now);
  }

  async requestRematch(roomId: string, side: CruzaSide, matchNumber: number, opening: CruzaOpening): Promise<void> {
    const { state, now } = this.live(roomId);
    requestRematch(state, side, matchNumber, now, opening);
  }

  async pickPuzzle(roomId: string | null): Promise<CruzaPuzzle | null> {
    const history = (roomId && this.rooms.get(roomId)?.history) || [];
    let pool = this.puzzles.filter((p) => !history.includes(p.id));
    if (!pool.length) pool = this.puzzles.filter((p) => p.id !== history[history.length - 1]);
    if (!pool.length) pool = this.puzzles;
    return pool.length ? pool[Math.floor(this.random() * pool.length)] : null;
  }

  async purgeIdleRooms(): Promise<number> {
    const limit = this.now() - CRUZA_RULES.idleMs;
    let erased = 0;
    for (const [id, state] of this.rooms) {
      if (state.lastActivityAt >= limit) continue;
      this.rooms.delete(id);
      for (const [hash, seat] of this.seats) if (seat.roomId === id) this.seats.delete(hash);
      erased += 1;
    }
    return erased;
  }

  private byCode(roomCode: string): CruzaRoomState {
    const record = this.registry.findByRoomCode(roomCode);
    if (!record || record.runtimeType !== "CRUZA_ROOM") throw new CruzaError("ROOM_NOT_FOUND");
    const state = this.rooms.get(record.runtimeId);
    if (!state) throw new CruzaError("ROOM_CLOSED");
    return state;
  }

  private live(roomId: string): { state: CruzaRoomState; now: number } {
    const state = this.rooms.get(roomId);
    if (!state) throw new CruzaError("ROOM_NOT_FOUND");
    const now = this.now();
    assertLive(state, now);
    advanceRoom(state, now);
    return { state, now };
  }
}
