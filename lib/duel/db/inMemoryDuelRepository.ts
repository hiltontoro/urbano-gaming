import { randomUUID } from "node:crypto";

import { InMemoryRoomStore } from "../../rooms/db/inMemoryRoomRepository";
import {
  DUEL_RULES,
  advanceRoom,
  assertLive,
  assertQuestionCount,
  confirmPlayer,
  createRoomState,
  isCategoryOffered,
  joinRoomState,
  reportableRound,
  requestRematch,
  roomData,
  submitAnswer,
  type BankQuestion,
  type RoomState,
  type RuleDeps,
} from "../rules";
import { DuelError, type DuelPreview, type DuelSide, type DuelSnapshot } from "../types";
import type { DuelRepository, DuelSeat } from "./duelRepository";

export interface InMemoryDuelOptions {
  /** The storage's clock, in epoch milliseconds. */
  now?: () => number;
  newId?: () => string;
  random?: () => number;
}

export interface QuestionReport {
  questionId: string;
  roomId: string;
  side: DuelSide;
}

/**
 * The model of the database, for tests. Each method body runs without yielding,
 * so it is as atomic as a locked transaction, and a command that fails leaves
 * the room as it was.
 */
export class InMemoryDuelRepository implements DuelRepository {
  private rooms = new Map<string, RoomState>();
  private seats = new Map<string, DuelSeat>();
  private questions: BankQuestion[] = [];
  readonly reports: QuestionReport[] = [];
  private readonly now: () => number;
  private readonly deps: RuleDeps;

  constructor(
    private readonly registry: InMemoryRoomStore = new InMemoryRoomStore(),
    options: InMemoryDuelOptions = {}
  ) {
    this.now = options.now ?? (() => Date.now());
    this.deps = {
      bank: () => this.questions,
      newId: options.newId ?? (() => randomUUID()),
      random: options.random ?? (() => Math.random()),
    };
  }

  /** Seeding for tests. */
  addQuestions(questions: Array<Omit<BankQuestion, "id" | "active"> & { id?: string; active?: boolean }>): void {
    for (const question of questions) {
      this.questions.push({ ...question, id: question.id ?? this.deps.newId(), active: question.active ?? true });
    }
  }

  setQuestionActive(questionId: string, active: boolean): void {
    this.questions = this.questions.map((q) => (q.id === questionId ? { ...q, active } : q));
  }

  /**
   * For tests: as if `ms` had gone by for one room alone, by moving everything
   * it remembers into the past. The database harness does exactly this.
   */
  rewind(roomId: string, ms: number): void {
    const state = this.room(roomId);
    this.save({
      ...state,
      lastActivityAt: state.lastActivityAt - ms,
      matches: state.matches.map((match) => ({
        ...match,
        rounds: match.rounds.map((round) => ({
          ...round,
          opensAt: round.opensAt - ms,
          closesAt: round.closesAt - ms,
          resolvedAt: round.resolvedAt === null ? null : round.resolvedAt - ms,
          answers: round.answers.map((answer) => ({ ...answer, answeredAt: answer.answeredAt - ms })),
        })),
      })),
    });
  }

  private room(roomId: string): RoomState {
    const state = this.rooms.get(roomId);
    if (!state) throw new DuelError("ROOM_NOT_FOUND");
    return state;
  }

  private save(state: RoomState): void {
    this.rooms.set(state.id, state);
  }

  async activeQuestionCounts(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const q of this.questions) {
      if (q.active) counts.set(q.category, (counts.get(q.category) ?? 0) + 1);
    }
    return counts;
  }

  async createRoom(input: {
    roomId: string;
    roomCode: string;
    category: string;
    questionCount: number;
    displayName: string;
    tokenHash: string;
  }): Promise<void> {
    assertQuestionCount(input.questionCount);
    if (!isCategoryOffered(this.questions, input.category)) throw new DuelError("CATEGORY_UNAVAILABLE");
    if (this.seats.has(input.tokenHash)) throw new Error("duplicate token hash");
    this.registry.register(input.roomCode, "DUEL_ROOM", input.roomId);
    this.save(
      createRoomState({
        id: input.roomId,
        code: input.roomCode,
        category: input.category,
        questionCount: input.questionCount,
        displayName: input.displayName,
        now: this.now(),
      })
    );
    this.seats.set(input.tokenHash, { roomId: input.roomId, side: "HOME" });
  }

  async previewRoom(roomCode: string): Promise<DuelPreview> {
    const state = [...this.rooms.values()].find((r) => r.code === roomCode);
    if (!state) throw new DuelError("ROOM_NOT_FOUND");
    assertLive(state, this.now());
    return {
      challenger: state.players.find((p) => p.side === "HOME")!.displayName,
      category: state.category,
      questionCount: state.questionCount,
      open: !state.players.some((p) => p.side === "AWAY"),
    };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }> {
    const state = [...this.rooms.values()].find((r) => r.code === input.roomCode);
    if (!state) throw new DuelError("ROOM_NOT_FOUND");
    if (this.seats.has(input.tokenHash)) throw new Error("duplicate token hash");
    this.save(joinRoomState(state, input.displayName, this.now()));
    this.seats.set(input.tokenHash, { roomId: state.id, side: "AWAY" });
    return { roomId: state.id };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<DuelSeat | null> {
    const seat = this.seats.get(tokenHash);
    return seat ? { ...seat } : null;
  }

  async readRoom(roomId: string): Promise<DuelSnapshot> {
    const now = this.now();
    const state = this.room(roomId);
    assertLive(state, now);
    const next = advanceRoom(state, now, this.deps);
    this.save(next);
    return { now, room: roomData(next) };
  }

  async confirm(roomId: string, side: DuelSide): Promise<void> {
    this.save(confirmPlayer(this.room(roomId), side, this.now(), this.deps));
  }

  async submitAnswer(roomId: string, side: DuelSide, roundId: string, answer: number): Promise<void> {
    this.save(submitAnswer(this.room(roomId), side, roundId, answer, this.now(), this.deps));
  }

  async requestRematch(roomId: string, side: DuelSide, matchNumber: number, category: string | null): Promise<void> {
    this.save(requestRematch(this.room(roomId), side, matchNumber, category, this.now(), this.deps));
  }

  async reportQuestion(roomId: string, side: DuelSide, roundId: string): Promise<void> {
    const now = this.now();
    const state = this.room(roomId);
    assertLive(state, now);
    const next = advanceRoom(state, now, this.deps);
    const round = reportableRound(next, side, roundId, now);
    this.save(next);
    const questionId = round.questionId!;
    if (!this.reports.some((r) => r.questionId === questionId && r.roomId === roomId && r.side === side)) {
      this.reports.push({ questionId, roomId, side });
    }
  }

  async purgeIdleRooms(): Promise<number> {
    const now = this.now();
    let purged = 0;
    for (const state of this.rooms.values()) {
      if (state.status === "CLOSED" || state.lastActivityAt >= now - DUEL_RULES.idleRoomMs) continue;
      this.save({ ...state, status: "CLOSED", players: [], matches: [] });
      for (const [hash, seat] of this.seats) {
        if (seat.roomId === state.id) this.seats.delete(hash);
      }
      purged += 1;
    }
    return purged;
  }
}
