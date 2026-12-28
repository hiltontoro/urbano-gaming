import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { MATH_CATEGORY_KEY } from "../../lib/duel/categories";
import type { DuelRepository } from "../../lib/duel/db/duelRepository";
import { hashPlayerToken, newPlayerToken } from "../../lib/duel/playerToken";
import { DuelError, type DuelErrorCode, type DuelRound, type DuelSide, type DuelSnapshot } from "../../lib/duel/types";
import { RoomCodeRegistryCollisionError } from "../../lib/rooms/types";
import { evaluateStatement, suddenDeathForm } from "./duelMathStatements";

/**
 * The behavioral contract every DuelRepository must keep. It runs against the
 * in-memory repository in `npm test` and against the real Postgres functions in
 * the Supabase contract suite, so the two copies of the rules cannot drift.
 *
 * Nothing here passes a time to the repository: the storage owns the clock.
 * The harness can only let time go by for a room.
 *
 * Every question is invented.
 */
export interface DuelHarness {
  repo: DuelRepository;
  /**
   * Puts `count` fictitious questions in the bank under a category nobody else
   * uses and returns its key. In each, the correct option starts with "Cierta".
   */
  seedCategory(count: number): Promise<string>;
  /**
   * The same with a picture for each question and the very same words for all: the correct option "Cierta N"
   * goes with the picture whose name has the number N.
   */
  seedImageCategory(count: number): Promise<string>;
  /** As if `ms` had gone by for this room. */
  elapse(roomId: string, ms: number): Promise<void>;
  registryLookup(code: string): Promise<{ runtimeType: string; runtimeId: string } | null>;
  /** Issues the code to another runtime, so a duel room can collide with it. */
  occupyCode(code: string): Promise<void>;
  reportCount(roomId: string): Promise<number>;
}

/** A little past an instant, so a request that takes a moment is still on the intended side of it. */
const NUDGE = 60;

export function duelCode(): string {
  return ("Q" + randomUUID().replace(/-/g, "").toUpperCase()).slice(0, 9);
}

export function seatKeys() {
  const token = newPlayerToken();
  return { token, tokenHash: hashPlayerToken(token) };
}

export function liveRoundOf(snapshot: DuelSnapshot): DuelRound {
  const round = snapshot.room.match?.rounds.find((r) => r.resolvedAt === null);
  if (!round) throw new Error("no round is waiting or open");
  return round;
}

export const wrongAnswer = (round: DuelRound) => (round.correctAnswer + 1) % 4;

async function outcomeOf(promise: Promise<unknown>): Promise<"ok" | DuelErrorCode> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof DuelError) return error.code;
    throw error;
  }
}

export function describeDuelRepositoryContract(label: string, build: () => Promise<DuelHarness> | DuelHarness): void {
  describe(`${label}: duel repository contract`, () => {
    let h: DuelHarness;
    let repo: DuelRepository;
    /** Plenty of questions, shared by the tests that do not care which. */
    let category: string;

    beforeAll(async () => {
      h = await build();
      repo = h.repo;
      category = await h.seedCategory(40);
    });

    const expectRefusal = async (promise: Promise<unknown>, code: DuelErrorCode) => {
      expect(await outcomeOf(promise)).toBe(code);
    };

    async function create(options: { category?: string; name?: string; code?: string; questionCount?: number } = {}) {
      const roomId = randomUUID();
      const code = options.code ?? duelCode();
      const home = seatKeys();
      await repo.createRoom({
        roomId,
        roomCode: code,
        category: options.category ?? category,
        questionCount: options.questionCount ?? 5,
        displayName: options.name ?? "Local Ficticia",
        tokenHash: home.tokenHash,
      });
      return { roomId, code, home };
    }

    async function pair(options: { category?: string; questionCount?: number } = {}) {
      const room = await create(options);
      const away = seatKeys();
      await repo.joinRoom({ roomCode: room.code, displayName: "Visita Ficticia", tokenHash: away.tokenHash });
      return { ...room, away };
    }

    async function started(options: { category?: string; questionCount?: number } = {}) {
      const room = await pair(options);
      await repo.confirm(room.roomId, "HOME");
      await repo.confirm(room.roomId, "AWAY");
      return room;
    }

    const read = (roomId: string) => repo.readRoom(roomId);

    /** Lets time go by until the waiting round is open, and returns it. */
    async function openRound(roomId: string): Promise<DuelRound> {
      let snapshot = await read(roomId);
      const round = liveRoundOf(snapshot);
      if (snapshot.now < round.opensAt) {
        await h.elapse(roomId, round.opensAt - snapshot.now + NUDGE);
        snapshot = await read(roomId);
      }
      return liveRoundOf(snapshot);
    }

    /** Lets time go by until the open round's time and grace are over. */
    async function expire(roomId: string): Promise<void> {
      const snapshot = await read(roomId);
      await h.elapse(roomId, liveRoundOf(snapshot).closesAt + 1000 - snapshot.now + NUDGE);
    }

    type Move = "right" | "wrong" | "silent";

    async function playRound(roomId: string, home: Move, away: Move): Promise<DuelSnapshot> {
      const round = await openRound(roomId);
      for (const [side, move] of [["HOME", home], ["AWAY", away]] as Array<[DuelSide, Move]>) {
        if (move === "silent") continue;
        await repo.submitAnswer(roomId, side, round.id, move === "right" ? round.correctAnswer : wrongAnswer(round));
      }
      if (home === "silent" || away === "silent") await expire(roomId);
      return read(roomId);
    }

    async function playRounds(roomId: string, moves: Array<[Move, Move]>): Promise<DuelSnapshot> {
      let snapshot = await read(roomId);
      for (const [home, away] of moves) snapshot = await playRound(roomId, home, away);
      return snapshot;
    }

    /** HOME takes it 5-0. */
    const finishedMatch = (roomId: string) =>
      playRounds(roomId, Array.from({ length: 5 }, () => ["right", "wrong"] as [Move, Move]));

    // -----------------------------------------------------------------------
    describe("creating and joining", () => {
      it("creates the room with its HOME player and registers the code", async () => {
        const { roomId, code, home } = await create();
        const { room } = await read(roomId);
        expect(room).toMatchObject({ id: roomId, code, category, status: "WAITING_OPPONENT", match: null });
        expect(room.players).toEqual([
          { side: "HOME", displayName: "Local Ficticia", confirmed: false, rematchRequested: false, seriesWins: 0 },
        ]);
        expect(await h.registryLookup(code)).toEqual({ runtimeType: "DUEL_ROOM", runtimeId: roomId });
        expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
        expect(await repo.findSeatByTokenHash(seatKeys().tokenHash)).toBeNull();
      });

      it("leaves nothing behind when the code was already issued to another runtime", async () => {
        const code = duelCode();
        await h.occupyCode(code);
        const home = seatKeys();
        await expect(
          repo.createRoom({
            roomId: randomUUID(), roomCode: code, category, questionCount: 5, displayName: "A", tokenHash: home.tokenHash,
          })
        ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
        expect(await repo.findSeatByTokenHash(home.tokenHash)).toBeNull();
        expect((await h.registryLookup(code))?.runtimeType).toBe("SESSION");
      });

      it("offers a category only from ten active questions", async () => {
        const nine = await h.seedCategory(9);
        const ten = await h.seedCategory(10);
        await expectRefusal(create({ category: nine }), "CATEGORY_UNAVAILABLE");
        expect(await outcomeOf(create({ category: ten }))).toBe("ok");
        const counts = await repo.activeQuestionCounts();
        expect(counts.get(nine)).toBe(9);
        expect(counts.get(ten)).toBe(10);
      });

      it("gives the AWAY seat once, and refuses a third person", async () => {
        const { roomId, code, away } = await pair();
        const { room } = await read(roomId);
        expect(room.status).toBe("CONFIRMING");
        expect(room.players.map((p) => p.side)).toEqual(["HOME", "AWAY"]);
        expect(await repo.findSeatByTokenHash(away.tokenHash)).toEqual({ roomId, side: "AWAY" });
        const third = seatKeys();
        await expectRefusal(
          repo.joinRoom({ roomCode: code, displayName: "Tercera", tokenHash: third.tokenHash }),
          "ROOM_FULL"
        );
        expect(await repo.findSeatByTokenHash(third.tokenHash)).toBeNull();
      });

      it("refuses the same name whatever its case, and an unknown code", async () => {
        const { code } = await create({ name: "Ñandú Veloz" });
        await expectRefusal(
          repo.joinRoom({ roomCode: code, displayName: "ñANDÚ vELOZ", tokenHash: seatKeys().tokenHash }),
          "NAME_TAKEN"
        );
        await expectRefusal(
          repo.joinRoom({ roomCode: duelCode(), displayName: "Nadie", tokenHash: seatKeys().tokenHash }),
          "ROOM_NOT_FOUND"
        );
      });

      it("lets exactly one of two people arriving at once take the seat", async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const { roomId, code } = await create();
          const outcomes = await Promise.all(
            ["Primera", "Segunda"].map((name) =>
              outcomeOf(repo.joinRoom({ roomCode: code, displayName: name, tokenHash: seatKeys().tokenHash }))
            )
          );
          expect([...outcomes].sort()).toEqual(["ROOM_FULL", "ok"]);
          expect((await read(roomId)).room.players).toHaveLength(2);
        }
      });
    });

    // -----------------------------------------------------------------------
    describe("looking before joining", () => {
      it("shows the challenger, the category and whether there is room, and nothing else", async () => {
        const { code } = await create({ name: "Retadora Ficticia" });
        expect(await repo.previewRoom(code)).toEqual(
          { challenger: "Retadora Ficticia", category, questionCount: 5, open: true }
        );
        await repo.joinRoom({ roomCode: code, displayName: "Visita Ficticia", tokenHash: seatKeys().tokenHash });
        expect(await repo.previewRoom(code)).toEqual(
          { challenger: "Retadora Ficticia", category, questionCount: 5, open: false }
        );
        await expectRefusal(repo.previewRoom(duelCode()), "ROOM_NOT_FOUND");
      });

      it("is not activity, and shows nothing of a room that expired or was erased", async () => {
        const { roomId, code } = await create();
        await h.elapse(roomId, 23 * 60 * 60 * 1000);
        expect((await repo.previewRoom(code)).open).toBe(true);
        await h.elapse(roomId, 2 * 60 * 60 * 1000);
        await expectRefusal(repo.previewRoom(code), "ROOM_CLOSED");
        await repo.purgeIdleRooms();
        await expectRefusal(repo.previewRoom(code), "ROOM_CLOSED");
      });
    });

    // -----------------------------------------------------------------------
    describe("confirming", () => {
      it("waits for the rival before anybody can confirm", async () => {
        const { roomId } = await create();
        await expectRefusal(repo.confirm(roomId, "HOME"), "NOT_READY");
      });

      it("starts when both have confirmed, with round 1 opening three seconds later", async () => {
        const { roomId } = await pair();
        await repo.confirm(roomId, "HOME");
        await repo.confirm(roomId, "HOME"); // twice is harmless
        let snapshot = await read(roomId);
        expect(snapshot.room.status).toBe("CONFIRMING");
        expect(snapshot.room.players.map((p) => p.confirmed)).toEqual([true, false]);
        expect(snapshot.room.match).toBeNull();

        await repo.confirm(roomId, "AWAY");
        await repo.confirm(roomId, "AWAY"); // and after the match started too
        snapshot = await read(roomId);
        expect(snapshot.room.status).toBe("PLAYING");
        const match = snapshot.room.match!;
        expect(match).toMatchObject({ number: 1, status: "PLAYING", score: { HOME: 0, AWAY: 0 }, winner: null });
        expect(match.rounds).toHaveLength(1);
        const round = match.rounds[0];
        expect(round).toMatchObject({ number: 1, phase: "STANDARD", answerType: "CHOICE", resolvedAt: null, answers: [] });
        expect(round.closesAt - round.opensAt).toBe(15_000);
        expect(round.opensAt - snapshot.now).toBeGreaterThan(0);
        expect(round.opensAt - snapshot.now).toBeLessThanOrEqual(3_000);
        expect(round.options).toHaveLength(4);
        expect(round.options![round.correctAnswer].startsWith("Cierta")).toBe(true);
      });

      it("starts one match when both confirm at once", async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const { roomId } = await pair();
          await Promise.all([repo.confirm(roomId, "HOME"), repo.confirm(roomId, "AWAY")]);
          const { room } = await read(roomId);
          expect(room.match?.number).toBe(1);
          expect(room.match?.rounds).toHaveLength(1);
        }
      });
    });

    // -----------------------------------------------------------------------
    describe("the time window", () => {
      it("refuses an answer before the round opens", async () => {
        const { roomId } = await started();
        const round = liveRoundOf(await read(roomId));
        await expectRefusal(repo.submitAnswer(roomId, "HOME", round.id, 0), "ROUND_NOT_OPEN");
        expect(liveRoundOf(await read(roomId)).answers).toEqual([]);
      });

      it("accepts an answer inside the one-second network grace", async () => {
        const { roomId } = await started();
        const round = await openRound(roomId);
        const { now } = await read(roomId);
        // Just after the clock ran out: nearly the whole second is left for a slow machine to deliver the answer.
        await h.elapse(roomId, round.closesAt - now + 50);
        expect(await outcomeOf(repo.submitAnswer(roomId, "HOME", round.id, round.correctAnswer))).toBe("ok");
        expect(liveRoundOf(await read(roomId)).answers).toEqual([
          { side: "HOME", value: expect.any(Number), correct: true },
        ]);
      });

      it("refuses an answer after the grace, and resolves the round at the game's own time", async () => {
        const { roomId } = await started();
        const round = await openRound(roomId);
        await expire(roomId);
        await expectRefusal(repo.submitAnswer(roomId, "HOME", round.id, round.correctAnswer), "ROUND_CLOSED");

        const snapshot = await read(roomId);
        const [first, second] = snapshot.room.match!.rounds;
        expect(first.answers).toEqual([]);
        expect(first.resolvedAt).toBe(first.closesAt + 1_000);
        expect(second.opensAt).toBe(first.resolvedAt! + 4_000);
        expect(second.resolvedAt).toBeNull();
        expect(snapshot.room.match!.score).toEqual({ HOME: 0, AWAY: 0 });
      });

      it("resolves one round once when two reads find it expired at the same time", async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const { roomId } = await started();
          const round = await openRound(roomId);
          await repo.submitAnswer(roomId, "HOME", round.id, round.correctAnswer);
          await expire(roomId);
          const snapshots = await Promise.all([read(roomId), read(roomId)]);
          for (const { room } of snapshots) {
            expect(room.match!.rounds).toHaveLength(2);
            expect(room.match!.score).toEqual({ HOME: 1, AWAY: 0 });
          }
          expect(snapshots[0].room.match!.rounds[1].id).toBe(snapshots[1].room.match!.rounds[1].id);
        }
      });
    });

    // -----------------------------------------------------------------------
    describe("answering", () => {
      it("takes one answer per player and round, and keeps the first", async () => {
        const { roomId } = await started();
        const round = await openRound(roomId);
        await repo.submitAnswer(roomId, "HOME", round.id, wrongAnswer(round));
        await expectRefusal(repo.submitAnswer(roomId, "HOME", round.id, round.correctAnswer), "ALREADY_ANSWERED");
        expect(liveRoundOf(await read(roomId)).answers).toEqual([
          { side: "HOME", value: wrongAnswer(round), correct: false },
        ]);
      });

      it("takes one of two answers sent at once by the same player", async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const { roomId } = await started();
          const round = await openRound(roomId);
          const outcomes = await Promise.all(
            [round.correctAnswer, wrongAnswer(round)].map((value) =>
              outcomeOf(repo.submitAnswer(roomId, "HOME", round.id, value))
            )
          );
          expect([...outcomes].sort()).toEqual(["ALREADY_ANSWERED", "ok"]);
          expect(liveRoundOf(await read(roomId)).answers).toHaveLength(1);
        }
      });

      it("does not move the score until the round is resolved", async () => {
        const { roomId } = await started();
        const round = await openRound(roomId);
        await repo.submitAnswer(roomId, "AWAY", round.id, round.correctAnswer);
        const { room } = await read(roomId);
        expect(room.match!.score).toEqual({ HOME: 0, AWAY: 0 });
        expect(room.match!.rounds).toHaveLength(1);
      });

      it("resolves as soon as both have answered, and opens the next round four seconds later", async () => {
        const { roomId } = await started();
        const round = await openRound(roomId);
        await repo.submitAnswer(roomId, "HOME", round.id, round.correctAnswer);
        await repo.submitAnswer(roomId, "AWAY", round.id, wrongAnswer(round));
        const snapshot = await read(roomId);
        const [first, second] = snapshot.room.match!.rounds;
        expect(first.resolvedAt).not.toBeNull();
        expect(first.resolvedAt!).toBeLessThan(first.closesAt);
        expect(second.number).toBe(2);
        expect(second.opensAt).toBe(first.resolvedAt! + 4_000);
        expect(second.opensAt).toBeGreaterThan(snapshot.now);
        expect(snapshot.room.match!.score).toEqual({ HOME: 1, AWAY: 0 });
      });

      it("counts two answers sent at once, resolving the round a single time", async () => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const { roomId } = await started();
          const round = await openRound(roomId);
          await Promise.all(
            (["HOME", "AWAY"] as DuelSide[]).map((side) => repo.submitAnswer(roomId, side, round.id, round.correctAnswer))
          );
          const { room } = await read(roomId);
          expect(room.match!.rounds).toHaveLength(2);
          expect(room.match!.rounds[0].answers.map((a) => a.side)).toEqual(["HOME", "AWAY"]);
          expect(room.match!.score).toEqual({ HOME: 1, AWAY: 1 });
        }
      });

      it("refuses an option that does not exist, a round that does not, and another room's round", async () => {
        const mine = await started();
        const other = await started();
        const round = await openRound(mine.roomId);
        const foreign = await openRound(other.roomId);
        for (const value of [-1, 4]) {
          await expectRefusal(repo.submitAnswer(mine.roomId, "HOME", round.id, value), "INVALID_ANSWER");
        }
        await expectRefusal(repo.submitAnswer(mine.roomId, "HOME", randomUUID(), 0), "ROUND_NOT_FOUND");
        await expectRefusal(repo.submitAnswer(mine.roomId, "HOME", foreign.id, 0), "ROUND_NOT_FOUND");
        expect(liveRoundOf(await read(other.roomId)).answers).toEqual([]);
      });
    });

    // -----------------------------------------------------------------------
    describe("deciding a match", () => {
      it("plays five rounds, one point per right answer", async () => {
        const { roomId } = await started();
        const { room } = await playRounds(roomId, [
          ["right", "wrong"],
          ["right", "right"],
          ["wrong", "wrong"],
          ["right", "wrong"],
          ["wrong", "right"],
        ]);
        expect(room.status).toBe("FINISHED");
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME", score: { HOME: 3, AWAY: 2 } });
        expect(room.match!.rounds.map((r) => [r.number, r.phase])).toEqual(
          [1, 2, 3, 4, 5].map((n) => [n, "STANDARD"])
        );
        expect(room.players.map((p) => p.seriesWins)).toEqual([1, 0]);
      });

      it("goes to sudden death on a tie, until one is right when the other is not", async () => {
        const { roomId } = await started();
        let { room } = await playRounds(roomId, Array.from({ length: 5 }, () => ["right", "right"] as [Move, Move]));
        expect(room.match!.status).toBe("PLAYING");
        expect(liveRoundOf({ now: 0, room })).toMatchObject({ number: 6, phase: "SUDDEN_DEATH" });

        ({ room } = await playRounds(roomId, [["right", "right"], ["wrong", "wrong"]]));
        expect(room.match!.status).toBe("PLAYING");
        expect(room.match!.score).toEqual({ HOME: 6, AWAY: 6 });

        ({ room } = await playRound(roomId, "wrong", "right"));
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "AWAY", score: { HOME: 6, AWAY: 7 } });
        expect(room.match!.rounds.map((r) => r.phase).slice(5)).toEqual(Array(3).fill("SUDDEN_DEATH"));
        expect(room.players.map((p) => p.seriesWins)).toEqual([0, 1]);
      });

      it("counts silence as a miss: whoever stays wins", async () => {
        const { roomId } = await started();
        const { room } = await playRounds(roomId, [
          ["right", "silent"],
          ["wrong", "silent"],
          ["wrong", "silent"],
          ["wrong", "silent"],
          ["wrong", "silent"],
        ]);
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME", score: { HOME: 1, AWAY: 0 } });
      });

      it("voids a match when neither answers two rounds in a row", async () => {
        const { roomId } = await started();
        let { room } = await playRounds(roomId, [["right", "wrong"], ["silent", "silent"]]);
        expect(room.match!.status).toBe("PLAYING");
        ({ room } = await playRound(roomId, "silent", "silent"));
        expect(room.status).toBe("FINISHED");
        expect(room.match).toMatchObject({ status: "VOIDED", winner: null });
        expect(room.match!.rounds).toHaveLength(3);
        expect(room.match!.rounds.every((r) => r.resolvedAt !== null)).toBe(true);
        expect(room.players.map((p) => p.seriesWins)).toEqual([0, 0]);
      });

      it("does not void for silent rounds that are not in a row", async () => {
        const { roomId } = await started();
        const { room } = await playRounds(roomId, [
          ["silent", "silent"],
          ["right", "wrong"],
          ["silent", "silent"],
          ["wrong", "wrong"],
          ["silent", "silent"],
        ]);
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME", score: { HOME: 1, AWAY: 0 } });
      });

      it("catches up on its own timeline when both left: voided after two rounds, however late anyone looks", async () => {
        const { roomId } = await started();
        await h.elapse(roomId, 60 * 60 * 1000);
        const { room } = await read(roomId);
        expect(room.match).toMatchObject({ status: "VOIDED", winner: null });
        const [first, second] = room.match!.rounds;
        expect(room.match!.rounds).toHaveLength(2);
        expect(first.resolvedAt).toBe(first.closesAt + 1_000);
        expect(second.opensAt).toBe(first.resolvedAt! + 4_000);
        expect(second.resolvedAt).toBe(second.closesAt + 1_000);
      });
    });

    // -----------------------------------------------------------------------
    describe("rematch", () => {
      it("needs both players, after the match is over, naming that match", async () => {
        const { roomId } = await started();
        await expectRefusal(repo.requestRematch(roomId, "HOME", 1, null), "MATCH_IN_PROGRESS");
        await finishedMatch(roomId);

        await expectRefusal(repo.requestRematch(roomId, "HOME", 2, null), "STALE_MATCH");
        await repo.requestRematch(roomId, "AWAY", 1, null);
        await repo.requestRematch(roomId, "AWAY", 1, null); // asking twice is still one of two
        let { room } = await read(roomId);
        expect(room.status).toBe("FINISHED");
        expect(room.players.map((p) => p.rematchRequested)).toEqual([false, true]);

        await repo.requestRematch(roomId, "HOME", 1, null);
        const snapshot = await read(roomId);
        room = snapshot.room;
        expect(room.status).toBe("PLAYING");
        expect(room.match).toMatchObject({ number: 2, status: "PLAYING", score: { HOME: 0, AWAY: 0 }, category });
        expect(room.players.map((p) => p.rematchRequested)).toEqual([false, false]);
        expect(room.players.map((p) => p.seriesWins)).toEqual([1, 0]);
        expect(liveRoundOf(snapshot).opensAt).toBeGreaterThan(snapshot.now);
        // A late repeat of the old request cannot ask for a third match.
        await expectRefusal(repo.requestRematch(roomId, "HOME", 1, null), "STALE_MATCH");
      });

      it("lets only HOME change the category, to one that is offered", async () => {
        const next = await h.seedCategory(10);
        const tooSmall = await h.seedCategory(3);
        const { roomId } = await started();
        await finishedMatch(roomId);
        await expectRefusal(repo.requestRematch(roomId, "AWAY", 1, next), "CATEGORY_CHANGED");
        await expectRefusal(repo.requestRematch(roomId, "HOME", 1, tooSmall), "CATEGORY_UNAVAILABLE");
        let { room } = await read(roomId);
        expect(room.category).toBe(category);
        expect(room.players.map((p) => p.rematchRequested)).toEqual([false, false]);

        await repo.requestRematch(roomId, "HOME", 1, next);
        ({ room } = await read(roomId));
        expect(room.category).toBe(next);
        expect(room.match!.category).toBe(category); // the match that was played keeps its own
        await repo.requestRematch(roomId, "AWAY", 1, next);
        ({ room } = await read(roomId));
        expect(room.match).toMatchObject({ number: 2, category: next });
      });

      it("withdraws AWAY's pending request when HOME changes the category, until AWAY agrees to the new one", async () => {
        const next = await h.seedCategory(10);
        const { roomId } = await started();
        await finishedMatch(roomId);
        await repo.requestRematch(roomId, "AWAY", 1, category);
        await repo.requestRematch(roomId, "HOME", 1, next);
        let { room } = await read(roomId);
        expect(room.status).toBe("FINISHED");
        expect(room.match!.number).toBe(1);
        expect(room.category).toBe(next);
        expect(room.players.map((p) => p.rematchRequested)).toEqual([true, false]);

        // A screen that still shows the old category cannot agree for its owner.
        await expectRefusal(repo.requestRematch(roomId, "AWAY", 1, null), "CATEGORY_CHANGED");
        await expectRefusal(repo.requestRematch(roomId, "AWAY", 1, category), "CATEGORY_CHANGED");
        ({ room } = await read(roomId));
        expect(room.players.map((p) => p.rematchRequested)).toEqual([true, false]);

        await repo.requestRematch(roomId, "AWAY", 1, next);
        ({ room } = await read(roomId));
        expect(room.status).toBe("PLAYING");
        expect(room.match).toMatchObject({ number: 2, category: next });
      });

      it("keeps AWAY's request when HOME names the category the room already has", async () => {
        const { roomId } = await started();
        await finishedMatch(roomId);
        await repo.requestRematch(roomId, "AWAY", 1, null);
        await repo.requestRematch(roomId, "HOME", 1, category);
        expect((await read(roomId)).room.match).toMatchObject({ number: 2, status: "PLAYING", category });
      });

      it("never starts a category AWAY did not see, even when change and agreement cross", async () => {
        const next = await h.seedCategory(10);
        for (let attempt = 0; attempt < 5; attempt++) {
          const { roomId } = await started();
          await finishedMatch(roomId);
          const [change, agreement] = await Promise.all([
            outcomeOf(repo.requestRematch(roomId, "HOME", 1, next)),
            outcomeOf(repo.requestRematch(roomId, "AWAY", 1, category)),
          ]);
          expect(change).toBe("ok");
          expect(["ok", "CATEGORY_CHANGED"]).toContain(agreement);
          const { room } = await read(roomId);
          expect(room.match).toMatchObject({ number: 1, category });
          expect(room.category).toBe(next);
          expect(room.players.map((p) => p.rematchRequested)).toEqual([true, false]);
        }
      });

      it("starts a single match when both ask at once", async () => {
        const { roomId } = await started();
        await finishedMatch(roomId);
        await Promise.all([
          repo.requestRematch(roomId, "HOME", 1, null),
          repo.requestRematch(roomId, "AWAY", 1, null),
        ]);
        const { room } = await read(roomId);
        expect(room.match?.number).toBe(2);
        expect(room.match?.rounds).toHaveLength(1);
      });

      it("is also open after a voided match", async () => {
        const { roomId } = await started();
        await h.elapse(roomId, 10 * 60 * 1000);
        expect((await read(roomId)).room.match?.status).toBe("VOIDED");
        await repo.requestRematch(roomId, "HOME", 1, null);
        await repo.requestRematch(roomId, "AWAY", 1, null);
        expect((await read(roomId)).room.match).toMatchObject({ number: 2, status: "PLAYING" });
      });
    });

    // -----------------------------------------------------------------------
    describe("which question is asked", () => {
      it("repeats none within the room, rematches included, then reuses the one used longest ago", async () => {
        const ten = await h.seedCategory(10);
        const { roomId } = await started({ category: ten });
        const asked: string[] = [];
        for (let match = 1; match <= 2; match++) {
          const { room } = await finishedMatch(roomId);
          asked.push(...room.match!.rounds.map((r) => r.questionId!));
          await repo.requestRematch(roomId, "HOME", match, null);
          await repo.requestRematch(roomId, "AWAY", match, null);
        }
        expect(new Set(asked).size).toBe(10);

        const { room } = await finishedMatch(roomId);
        // The third match starts over in the order they were first used.
        expect(room.match!.rounds.map((r) => r.questionId)).toEqual(asked.slice(0, 5));
      });

      it("shuffles the options and remembers where the right one went", async () => {
        const positions: number[] = [];
        for (let match = 0; match < 4; match++) {
          const { roomId } = await started();
          const { room } = await finishedMatch(roomId);
          for (const round of room.match!.rounds) {
            expect(round.options![round.correctAnswer].startsWith("Cierta")).toBe(true);
            expect(round.options!.filter((o) => o.startsWith("Falsa"))).toHaveLength(3);
            positions.push(round.correctAnswer);
          }
        }
        expect(new Set(positions).size).toBeGreaterThan(1);
      });

      it("offers the mix whenever the whole bank has ten", async () => {
        const { roomId } = await started({ category: "sorprendeme" });
        const { room } = await read(roomId);
        expect(room.match).toMatchObject({ category: "sorprendeme", status: "PLAYING" });
        expect(room.match!.rounds[0].questionId).not.toBeNull();
      });
    });

    // -----------------------------------------------------------------------
    // The values are random, so these check properties: what is stored is what the operation on
    // screen gives, it fits 32 bits, and the right answer is not in the room's picture early.
    describe("arithmetic rounds (matematicas)", () => {
      const MATH = MATH_CATEGORY_KEY;
      const checkedRound = (round: DuelRound) => {
        expect(round.answerType).toBe("NUMBER");
        expect(round.options).toBeNull();
        expect(round.questionId).toBeNull();
        expect(Number.isInteger(round.correctAnswer)).toBe(true);
        expect(Math.abs(round.correctAnswer)).toBeLessThanOrEqual(2_147_483_647);
        // What is stored is what the operation on screen gives.
        expect(evaluateStatement(round.prompt), round.prompt).toBe(round.correctAnswer);
      };

      it("is created and started without any question of the bank behind it", async () => {
        const { roomId } = await started({ category: MATH });
        const { room } = await read(roomId);
        expect(room).toMatchObject({ category: MATH, status: "PLAYING" });
        expect(room.match).toMatchObject({ category: MATH, status: "PLAYING" });
        checkedRound(room.match!.rounds[0]);
      });

      it("asks five different operations, each with the answer it gives, and scores a typed number", async () => {
        const { roomId } = await started({ category: MATH });
        const { room } = await playRounds(roomId, [
          ["right", "wrong"],
          ["right", "right"],
          ["wrong", "wrong"],
          ["right", "wrong"],
          ["wrong", "right"],
        ]);
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME", score: { HOME: 3, AWAY: 2 } });
        const rounds = room.match!.rounds;
        rounds.forEach(checkedRound);
        expect(new Set(rounds.map((r) => r.prompt)).size).toBe(5);
        expect(rounds.map((r) => r.phase)).toEqual(Array(5).fill("STANDARD"));
        // The answer is whatever number was written: the first round's two answers.
        expect(rounds[0].answers.map((a) => [a.side, a.correct])).toEqual([["HOME", true], ["AWAY", false]]);
        expect(rounds[0].answers[0].value).toBe(rounds[0].correctAnswer);
      });

      it("goes to sudden death on a tie, with a generated operation of the hosted forms each time", async () => {
        const { roomId } = await started({ category: MATH });
        let { room } = await playRounds(roomId, Array.from({ length: 5 }, () => ["right", "right"] as [Move, Move]));
        expect(liveRoundOf({ now: 0, room })).toMatchObject({ number: 6, phase: "SUDDEN_DEATH" });
        ({ room } = await playRounds(roomId, [["right", "right"], ["wrong", "wrong"]]));
        ({ room } = await playRound(roomId, "right", "wrong"));
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME", score: { HOME: 7, AWAY: 6 } });
        const sudden = room.match!.rounds.slice(5);
        expect(sudden).toHaveLength(3);
        for (const round of sudden) {
          checkedRound(round);
          expect(round.phase).toBe("SUDDEN_DEATH");
          expect(suddenDeathForm(round.prompt), round.prompt).not.toBeNull();
        }
        expect(new Set(sudden.map((r) => r.prompt)).size).toBe(3);
      });

      it("refuses a number that does not fit in 32 bits, and takes the edges of it", async () => {
        const { roomId } = await started({ category: MATH });
        const round = await openRound(roomId);
        for (const value of [2_147_483_648, -2_147_483_649, 99_999_999_999]) {
          await expectRefusal(repo.submitAnswer(roomId, "HOME", round.id, value), "INVALID_ANSWER");
        }
        expect(liveRoundOf(await read(roomId)).answers).toEqual([]);
        await repo.submitAnswer(roomId, "HOME", round.id, 2_147_483_647);
        await repo.submitAnswer(roomId, "AWAY", round.id, -2_147_483_648);
        const { room } = await read(roomId);
        expect(room.match!.rounds[0].answers).toEqual([
          { side: "HOME", value: 2_147_483_647, correct: false },
          { side: "AWAY", value: -2_147_483_648, correct: false },
        ]);
      });

      it("takes any number, even one that is never right, and the right one is right", async () => {
        const { roomId } = await started({ category: MATH });
        const round = await openRound(roomId);
        await repo.submitAnswer(roomId, "HOME", round.id, -7);
        await repo.submitAnswer(roomId, "AWAY", round.id, round.correctAnswer);
        const answers = (await read(roomId)).room.match!.rounds[0].answers;
        expect(answers.map((a) => a.correct)).toEqual([false, true]);
      });

      it("has no question to report", async () => {
        const { roomId } = await started({ category: MATH });
        const round = await openRound(roomId);
        await expectRefusal(repo.reportQuestion(roomId, "HOME", round.id), "NOT_REPORTABLE");
        expect(await h.reportCount(roomId)).toBe(0);
      });

      it("does not repeat an operation within the room, rematches included, then reuses the one used longest ago", async () => {
        const { roomId } = await started({ category: MATH });
        const asked: string[] = [];
        for (let match = 1; match <= 6; match++) {
          const { room } = await finishedMatch(roomId);
          asked.push(...room.match!.rounds.map((r) => r.prompt));
          await repo.requestRematch(roomId, "HOME", match, null);
          await repo.requestRematch(roomId, "AWAY", match, null);
        }
        // Thirty operations in the fixture, thirty rounds: every one was asked once.
        expect(asked).toHaveLength(30);
        expect(new Set(asked).size).toBe(30);
        const { room } = await finishedMatch(roomId);
        expect(room.match!.rounds.map((r) => r.prompt)).toEqual(asked.slice(0, 5));
      });

      it("changes between the arithmetic and the questions, in both directions, through a rematch", async () => {
        const { roomId } = await started({ category: MATH });
        await finishedMatch(roomId);

        // Arithmetic -> the mix: HOME asks, AWAY sees it and agrees.
        await repo.requestRematch(roomId, "HOME", 1, "sorprendeme");
        await expectRefusal(repo.requestRematch(roomId, "AWAY", 1, MATH), "CATEGORY_CHANGED");
        await repo.requestRematch(roomId, "AWAY", 1, "sorprendeme");
        let { room } = await read(roomId);
        expect(room.match).toMatchObject({ number: 2, category: "sorprendeme", status: "PLAYING" });
        expect(room.match!.rounds[0]).toMatchObject({ answerType: "CHOICE" });
        expect(room.match!.rounds[0].questionId).not.toBeNull();
        expect(room.match!.rounds[0].options).toHaveLength(4);

        // The mix -> arithmetic.
        await finishedMatch(roomId);
        await repo.requestRematch(roomId, "HOME", 2, MATH);
        await repo.requestRematch(roomId, "AWAY", 2, MATH);
        ({ room } = await read(roomId));
        expect(room.match).toMatchObject({ number: 3, category: MATH, status: "PLAYING" });
        checkedRound(room.match!.rounds[0]);
        // The earlier matches keep what they asked.
        expect(room.players.map((p) => p.seriesWins)).toEqual([2, 0]);
      });

      it("never lets the mix draw the arithmetic, nor the arithmetic a question", async () => {
        const mix = await started({ category: "sorprendeme" });
        const { room: mixRoom } = await finishedMatch(mix.roomId);
        for (const round of mixRoom.match!.rounds) {
          expect(round.answerType).toBe("CHOICE");
          expect(round.questionId).not.toBeNull();
        }
        const math = await started({ category: MATH });
        const { room: mathRoom } = await finishedMatch(math.roomId);
        for (const round of mathRoom.match!.rounds) expect(round.questionId).toBeNull();
      });
    });

    // -----------------------------------------------------------------------
    describe("how many questions", () => {
      const ties = (n: number) => Array.from({ length: n }, () => ["right", "right"] as [Move, Move]);
      const decided = (n: number) => Array.from({ length: n }, () => ["right", "wrong"] as [Move, Move]);
      const EXTRAS: Array<[Move, Move]> = [["right", "right"], ["wrong", "wrong"], ["right", "wrong"]];

      it("is kept by the room and shown to whoever holds the code", async () => {
        for (const questionCount of [5, 10, 15, 20]) {
          const { roomId, code } = await create({ questionCount });
          expect((await read(roomId)).room.questionCount).toBe(questionCount);
          expect((await repo.previewRoom(code)).questionCount).toBe(questionCount);
        }
      });

      it("is one of those offered and nothing else, leaving nothing behind", async () => {
        for (const questionCount of [0, 1, 4, 6, 9, 11, 16, 25, -5, null]) {
          const code = duelCode();
          const home = seatKeys();
          await expectRefusal(
            repo.createRoom({
              roomId: randomUUID(), roomCode: code, category, questionCount: questionCount as number,
              displayName: "A", tokenHash: home.tokenHash,
            }),
            "INVALID_QUESTION_COUNT"
          );
          expect(await repo.findSeatByTokenHash(home.tokenHash)).toBeNull();
          expect(await h.registryLookup(code)).toBeNull();
        }
      });

      it("plays ten standard questions before anything is decided", async () => {
        const { roomId } = await started({ questionCount: 10 });
        let { room } = await playRounds(roomId, decided(5));
        // Five up with five to go: the match goes on.
        expect(room.match).toMatchObject({ status: "PLAYING", score: { HOME: 5, AWAY: 0 } });
        expect(liveRoundOf({ now: 0, room })).toMatchObject({ number: 6, phase: "STANDARD" });
        ({ room } = await playRounds(roomId, decided(5)));
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME", score: { HOME: 10, AWAY: 0 } });
        expect(room.match!.rounds.map((r) => [r.number, r.phase])).toEqual(
          Array.from({ length: 10 }, (_, i) => [i + 1, "STANDARD"])
        );
      });

      it("never runs out, sudden death included, with only the minimum of ten questions", async () => {
        const ten = await h.seedCategory(10);
        const { roomId } = await started({ category: ten, questionCount: 10 });
        let { room } = await playRounds(roomId, ties(10));
        expect(room.match!.status).toBe("PLAYING");
        expect(liveRoundOf({ now: 0, room })).toMatchObject({ number: 11, phase: "SUDDEN_DEATH" });
        ({ room } = await playRounds(roomId, EXTRAS));
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME" });
        const asked = room.match!.rounds.map((r) => r.questionId);
        expect(asked).toHaveLength(13);
        expect(new Set(asked.slice(0, 10)).size).toBe(10);
        // All ten seen: the extra ones ask again, the one used longest ago first.
        expect(asked.slice(10)).toEqual(asked.slice(0, 3));
      });

      it("never runs out of arithmetic either", async () => {
        const { roomId } = await started({ category: MATH_CATEGORY_KEY, questionCount: 10 });
        let { room } = await playRounds(roomId, ties(10));
        expect(liveRoundOf({ now: 0, room })).toMatchObject({ number: 11, phase: "SUDDEN_DEATH" });
        ({ room } = await playRounds(roomId, EXTRAS));
        expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME" });
        const rounds = room.match!.rounds;
        expect(rounds).toHaveLength(13);
        expect(new Set(rounds.slice(0, 10).map((r) => r.prompt)).size).toBe(10);
        for (const round of rounds) expect(evaluateStatement(round.prompt), round.prompt).toBe(round.correctAnswer);
        for (const round of rounds.slice(10)) expect(suddenDeathForm(round.prompt), round.prompt).not.toBeNull();
      });

      it("is kept by every rematch, a change of category included", async () => {
        const next = await h.seedCategory(10);
        const { roomId, code } = await started({ questionCount: 10 });
        await playRounds(roomId, decided(10));

        await repo.requestRematch(roomId, "HOME", 1, null);
        await repo.requestRematch(roomId, "AWAY", 1, null);
        let { room } = await playRounds(roomId, decided(5));
        expect(room.questionCount).toBe(10);
        expect(room.match).toMatchObject({ number: 2, status: "PLAYING" });
        ({ room } = await playRounds(roomId, decided(5)));
        expect(room.match).toMatchObject({ number: 2, status: "FINISHED" });

        await repo.requestRematch(roomId, "HOME", 2, next);
        expect((await repo.previewRoom(code)).questionCount).toBe(10);
        await repo.requestRematch(roomId, "AWAY", 2, next);
        ({ room } = await playRounds(roomId, decided(5)));
        expect(room.questionCount).toBe(10);
        expect(room.match).toMatchObject({ number: 3, category: next, status: "PLAYING" });
      });
    });

    // -----------------------------------------------------------------------
    describe("questions with a picture", () => {
      it("hands each round the picture of the very question it asks, though they all read the same", async () => {
        const pictured = await h.seedImageCategory(10);
        const { roomId } = await started({ category: pictured });
        const { room } = await finishedMatch(roomId);
        const rounds = room.match!.rounds;
        expect(new Set(rounds.map((r) => r.prompt)).size).toBe(1);
        expect(new Set(rounds.map((r) => r.questionId)).size).toBe(5);
        expect(new Set(rounds.map((r) => r.image)).size).toBe(5);
        for (const round of rounds) {
          const number = Number(/^figura(\d{4})\.svg$/.exec(round.image!)![1]);
          expect(round.options![round.correctAnswer]).toBe(`Cierta ${number}`);
        }
      });

      it("gives a question of words and an arithmetic round no picture", async () => {
        for (const played of [category, MATH_CATEGORY_KEY]) {
          const { roomId } = await started({ category: played });
          const { room } = await finishedMatch(roomId);
          expect(room.match!.rounds.map((r) => r.image)).toEqual(Array(5).fill(null));
        }
      });
    });

    // -----------------------------------------------------------------------
    describe("reporting a question", () => {
      it("counts once per player, only for a round that player was shown", async () => {
        const mine = await started();
        const other = await started();
        const pending = liveRoundOf(await read(mine.roomId));
        await expectRefusal(repo.reportQuestion(mine.roomId, "HOME", pending.id), "ROUND_NOT_FOUND");

        const round = await openRound(mine.roomId);
        await repo.reportQuestion(mine.roomId, "HOME", round.id);
        await repo.reportQuestion(mine.roomId, "HOME", round.id);
        expect(await h.reportCount(mine.roomId)).toBe(1);
        await repo.reportQuestion(mine.roomId, "AWAY", round.id);
        expect(await h.reportCount(mine.roomId)).toBe(2);

        await expectRefusal(repo.reportQuestion(other.roomId, "HOME", round.id), "ROUND_NOT_FOUND");
        expect(await h.reportCount(other.roomId)).toBe(0);
        // Reporting changes nothing in the game.
        expect(liveRoundOf(await read(mine.roomId)).answers).toEqual([]);
      });
    });

    // -----------------------------------------------------------------------
    describe("abandoned rooms", () => {
      it("stops working after a day without activity, is erased, and keeps its code issued", async () => {
        const { roomId, code, home } = await started();
        const fresh = await pair();
        await h.elapse(roomId, 24 * 60 * 60 * 1000 + 60_000);
        await expectRefusal(read(roomId), "ROOM_CLOSED");
        await expectRefusal(repo.confirm(roomId, "HOME"), "ROOM_CLOSED");
        await expectRefusal(
          repo.joinRoom({ roomCode: code, displayName: "Tarde", tokenHash: seatKeys().tokenHash }),
          "ROOM_CLOSED"
        );

        await repo.purgeIdleRooms();
        expect(await repo.findSeatByTokenHash(home.tokenHash)).toBeNull();
        await expectRefusal(read(roomId), "ROOM_CLOSED");
        expect(await h.registryLookup(code)).toEqual({ runtimeType: "DUEL_ROOM", runtimeId: roomId });
        await expect(
          repo.createRoom({
            roomId: randomUUID(), roomCode: code, category, questionCount: 5, displayName: "A", tokenHash: seatKeys().tokenHash,
          })
        ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
        // A room in use is left alone.
        expect((await read(fresh.roomId)).room.status).toBe("CONFIRMING");
      });

      it("does not count a read as activity", async () => {
        const { roomId } = await pair();
        await h.elapse(roomId, 23 * 60 * 60 * 1000);
        expect((await read(roomId)).room.status).toBe("CONFIRMING");
        await h.elapse(roomId, 2 * 60 * 60 * 1000);
        await expectRefusal(read(roomId), "ROOM_CLOSED");
      });
    });
  });
}
