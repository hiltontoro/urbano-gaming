import { playerNameKey } from "../../duel/rules";
import { InMemoryRoomStore } from "../../rooms/db/inMemoryRoomRepository";
import {
  RADAR_RULES,
  advanceRoom,
  assertLive,
  cleanForms,
  commitForms,
  createRoomState,
  fire,
  joinRoomState,
  requestRematch,
  roomData,
  type RadarRoomState,
} from "../rules";
import { RadarError, type RadarPreview, type RadarSide, type RadarSnapshot } from "../types";
import type { RadarRepository, RadarSeat } from "./radarRepository";

export interface InMemoryRadarOptions {
  /** The storage's clock, in epoch milliseconds. */
  now?: () => number;
  random?: () => number;
}

/**
 * The model of the database, for tests. Each method body runs without yielding,
 * so it is as atomic as a locked transaction, and a command that fails leaves
 * the room as it was.
 */
export class InMemoryRadarRepository implements RadarRepository {
  private rooms = new Map<string, RadarRoomState>();
  private seats = new Map<string, RadarSeat>();
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    private readonly registry: InMemoryRoomStore = new InMemoryRoomStore(),
    options: InMemoryRadarOptions = {}
  ) {
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
  }

  async createRoom(input: { roomId: string; roomCode: string; displayName: string; tokenHash: string }): Promise<void> {
    this.registry.register(input.roomCode, "RADAR_ROOM", input.roomId);
    this.rooms.set(
      input.roomId,
      createRoomState({ id: input.roomId, code: input.roomCode, displayName: input.displayName, now: this.now() })
    );
    this.seats.set(input.tokenHash, { roomId: input.roomId, side: "HOME" });
  }

  async previewRoom(roomCode: string): Promise<RadarPreview> {
    const state = this.byCode(roomCode);
    assertLive(state, this.now());
    return { challenger: state.players[0].displayName, open: state.players.length === 1 };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }> {
    const state = this.byCode(input.roomCode);
    joinRoomState(state, input.displayName, playerNameKey, this.now());
    this.seats.set(input.tokenHash, { roomId: state.id, side: "AWAY" });
    return { roomId: state.id };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<RadarSeat | null> {
    const seat = this.seats.get(tokenHash);
    return seat ? { ...seat } : null;
  }

  async readRoom(roomId: string): Promise<RadarSnapshot> {
    const { state, now } = this.live(roomId);
    return { now, room: roomData(state) };
  }

  async commitForms(roomId: string, side: RadarSide, matchNumber: number, forms: unknown): Promise<void> {
    const { state, now } = this.live(roomId);
    cleanForms(forms);
    commitForms(state, side, matchNumber, forms, now, { random: this.random });
  }

  async fire(roomId: string, side: RadarSide, matchNumber: number, row: number, col: number): Promise<void> {
    const { state, now } = this.live(roomId);
    fire(state, side, matchNumber, row, col, now);
  }

  async requestRematch(roomId: string, side: RadarSide, matchNumber: number): Promise<void> {
    const { state, now } = this.live(roomId);
    requestRematch(state, side, matchNumber, now);
  }

  async purgeIdleRooms(): Promise<number> {
    const limit = this.now() - RADAR_RULES.idleMs;
    let erased = 0;
    for (const [id, state] of this.rooms) {
      if (state.lastActivityAt >= limit) continue;
      this.rooms.delete(id);
      for (const [hash, seat] of this.seats) if (seat.roomId === id) this.seats.delete(hash);
      erased += 1;
    }
    return erased;
  }

  private byCode(roomCode: string): RadarRoomState {
    const record = this.registry.findByRoomCode(roomCode);
    if (!record || record.runtimeType !== "RADAR_ROOM") throw new RadarError("ROOM_NOT_FOUND");
    const state = this.rooms.get(record.runtimeId);
    if (!state) throw new RadarError("ROOM_CLOSED");
    return state;
  }

  private live(roomId: string): { state: RadarRoomState; now: number } {
    const state = this.rooms.get(roomId);
    if (!state) throw new RadarError("ROOM_NOT_FOUND");
    const now = this.now();
    assertLive(state, now);
    advanceRoom(state, now);
    return { state, now };
  }
}
