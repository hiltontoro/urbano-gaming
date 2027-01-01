import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import type { CruzaRepository } from "../../lib/cruza/db/cruzaRepository";
import { computeTurn, newOpening, otherSide } from "../../lib/cruza/rules";
import { CruzaError, type CruzaErrorCode, type CruzaPlacement, type CruzaPuzzle, type CruzaSide } from "../../lib/cruza/types";
import { hashPlayerToken, newPlayerToken } from "../../lib/duel/playerToken";
import { RoomCodeRegistryCollisionError } from "../../lib/rooms/types";

/**
 * The behavioral contract every CruzaRepository must keep. It runs against the
 * in-memory repository in `npm test` and against the real Postgres functions in
 * the Supabase contract suite, so the two copies of the rules cannot drift.
 *
 * Nothing here passes a time to the repository: the storage owns the clock.
 * The harness can only let time go by for a room.
 */
export interface CruzaHarness {
  repo: CruzaRepository;
  /** Loaded into the storage before the tests run: see cruzaSamplePuzzles. */
  puzzles: [CruzaPuzzle, CruzaPuzzle];
  /** As if `ms` had gone by for this room. */
  elapse(roomId: string, ms: number): Promise<void>;
  registryLookup(code: string): Promise<{ runtimeType: string; runtimeId: string } | null>;
}

export function cruzaCode(): string {
  return ("C" + randomUUID().replace(/-/g, "").toUpperCase()).slice(0, 9);
}

export function seatKeys() {
  const token = newPlayerToken();
  return { token, tokenHash: hashPlayerToken(token) };
}

/** Draws the first letter of the sorted bag each time, so hands are known. */
const first = () => 0;
const TURN = 60_000;
/** Cells and letters of the first sample puzzle, as `placed` reads them. */
export const placed = (...list: [number, string][]): CruzaPlacement[] => list.map(([cell, letter]) => ({ cell, letter }));

async function outcomeOf(promise: Promise<unknown>): Promise<"ok" | CruzaErrorCode> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CruzaError) return error.code;
    throw error;
  }
}

export function describeCruzaRepositoryContract(label: string, build: () => CruzaHarness): void {
  describe(`${label}: cruza repository contract`, () => {
    let h: CruzaHarness;
    let repo: CruzaRepository;
    let puzzle: CruzaPuzzle;

    beforeAll(() => {
      h = build();
      repo = h.repo;
      puzzle = h.puzzles[0];
    });

    async function open(turnSeconds = 60) {
      const roomId = randomUUID();
      const roomCode = cruzaCode();
      const home = seatKeys();
      await repo.createRoom({ roomId, roomCode, turnSeconds, displayName: "Ana", tokenHash: home.tokenHash });
      return { roomId, roomCode, home };
    }
    /** HOME starts with J L O O O, AWAY holds S S. */
    async function seated(starter: CruzaSide = "HOME") {
      const room = await open();
      await repo.joinRoom({ roomCode: room.roomCode, displayName: "Luis", tokenHash: seatKeys().tokenHash, opening: newOpening(puzzle, starter, first) });
      return room;
    }
    /** Seated, with the pause over. */
    async function playing(starter: CruzaSide = "HOME") {
      const room = await seated(starter);
      await h.elapse(room.roomId, 3_100);
      return room;
    }
    const read = async (roomId: string) => (await repo.readRoom(roomId)).room;
    const matchOf = async (roomId: string) => (await read(roomId)).match!;

    /** Sends a turn as the server would work it out from what is stored now. */
    async function send(roomId: string, letters: CruzaPlacement[]) {
      const match = await matchOf(roomId);
      const side = match.turn!;
      await repo.play(roomId, side, match.number, match.turnNumber, computeTurn(puzzle, match, side, letters, first));
    }
    const homeAll = placed([1, "O"], [2, "L"], [5, "J"], [9, "O"], [11, "O"]);

    it("creates a room with one seat and registers its code", async () => {
      const { roomId, roomCode, home } = await open(180);
      expect(await h.registryLookup(roomCode)).toEqual({ runtimeType: "CRUZA_ROOM", runtimeId: roomId });
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
      expect(await repo.previewRoom(roomCode)).toEqual({ challenger: "Ana", open: true, turnSeconds: 180 });
      const snapshot = await repo.readRoom(roomId);
      expect(snapshot.room).toMatchObject({ code: roomCode, turnSeconds: 180, status: "WAITING_OPPONENT", match: null });
      expect(snapshot.puzzle).toBeNull();
      expect(await outcomeOf(repo.resign(roomId, "HOME", 1))).toBe("NOT_READY");
      await expect(
        repo.createRoom({ roomId: randomUUID(), roomCode, turnSeconds: 60, displayName: "Otra", tokenHash: seatKeys().tokenHash })
      ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
    });

    it("seats one rival, refuses a third person and a repeated name, and starts the match as told after a pause", async () => {
      const { roomId, roomCode } = await open();
      const join = (displayName: string) =>
        repo.joinRoom({ roomCode, displayName, tokenHash: seatKeys().tokenHash, opening: newOpening(puzzle, "AWAY", first) });
      expect(await outcomeOf(join("ANA"))).toBe("NAME_TAKEN");
      expect(await outcomeOf(join("Luis"))).toBe("ok");
      expect(await outcomeOf(join("Eva"))).toBe("ROOM_FULL");
      expect((await repo.previewRoom(roomCode)).open).toBe(false);
      const { room, now, puzzle: stored } = await repo.readRoom(roomId);
      expect(stored).toEqual(puzzle);
      const match = room.match!;
      expect(room.status).toBe("PLAYING");
      expect(match).toMatchObject({
        number: 1,
        status: "PLAYING",
        puzzleId: puzzle.id,
        starter: "AWAY",
        filled: {},
        racks: { AWAY: "JLOOO", HOME: "SS" },
        scores: { HOME: 0, AWAY: 0 },
        missed: { HOME: 0, AWAY: 0 },
        turn: "AWAY",
        turnNumber: 1,
        last: null,
        winner: null,
        endReason: null,
      });
      expect(match.turnOpensAt!).toBeGreaterThan(now);
      expect(await outcomeOf(send(roomId, placed([1, "O"])))).toBe("NOT_YOUR_TURN");
      expect(
        await outcomeOf(repo.joinRoom({ roomCode: cruzaCode(), displayName: "x", tokenHash: seatKeys().tokenHash, opening: newOpening(puzzle, "HOME", first) }))
      ).toBe("ROOM_NOT_FOUND");
    });

    it("keeps the right letters, scores them and passes the turn", async () => {
      const { roomId } = await playing();
      // J and two O go where they belong; L does not go on the S.
      await send(roomId, placed([5, "J"], [1, "O"], [9, "O"], [0, "L"]));
      const match = await matchOf(roomId);
      expect(match.filled).toEqual({ "1": "HOME", "5": "HOME", "9": "HOME" });
      // OJO is complete: three letters and its three.
      expect(match.scores).toEqual({ HOME: 6, AWAY: 0 });
      expect(match.last).toEqual({ side: "HOME", cells: [5, 1, 9], words: [1], wrong: 1, points: 6, missed: false });
      // The wrong L stays; nothing new can be drawn because the rival holds both S.
      expect(match.racks).toEqual({ HOME: "LO", AWAY: "SS" });
      expect(match.turn).toBe("AWAY");
      expect(match.turnNumber).toBe(2);
    });

    it("refuses a turn out of turn, for another match or worked out from an old one", async () => {
      const { roomId } = await playing();
      const match = await matchOf(roomId);
      const turn = computeTurn(puzzle, match, "HOME", placed([5, "J"]), first);
      expect(await outcomeOf(repo.play(roomId, "AWAY", 1, 1, turn))).toBe("NOT_YOUR_TURN");
      expect(await outcomeOf(repo.play(roomId, "HOME", 2, 1, turn))).toBe("STALE_MATCH");
      expect(await outcomeOf(repo.play(roomId, "HOME", 1, 2, turn))).toBe("STALE_TURN");
      await repo.play(roomId, "HOME", 1, 1, turn);
      await send(roomId, []);
      expect(await outcomeOf(repo.play(roomId, "HOME", 1, 1, turn))).toBe("STALE_TURN");
      expect((await matchOf(roomId)).filled).toEqual({ "5": "HOME" });
    });

    it("ends when the last cell is filled and counts the win for whoever scored more", async () => {
      const { roomId } = await playing();
      await send(roomId, homeAll);
      let match = await matchOf(roomId);
      // Five right letters, OJO's three and the bonus for the whole hand.
      expect(match.scores).toEqual({ HOME: 13, AWAY: 0 });
      expect(match.racks).toEqual({ HOME: "", AWAY: "SS" });
      await send(roomId, placed([0, "S"], [10, "S"]));
      const room = await read(roomId);
      match = room.match!;
      expect(room.status).toBe("FINISHED");
      // Two letters, SOL and OSO.
      expect(match.scores).toEqual({ HOME: 13, AWAY: 8 });
      expect(match).toMatchObject({ status: "FINISHED", winner: "HOME", endReason: "FILLED", turn: null, turnOpensAt: null });
      expect(match.last).toMatchObject({ side: "AWAY", words: [0, 2], points: 8 });
      expect(match.racks).toEqual({ HOME: "", AWAY: "" });
      expect(room.players.map((p) => p.seriesWins)).toEqual([1, 0]);
      expect(await outcomeOf(repo.resign(roomId, "HOME", 1))).toBe("NOT_PLAYING");
    });

    it("skips whoever has no letter to place", async () => {
      const { roomId } = await playing();
      await send(roomId, homeAll);
      await send(roomId, placed([0, "S"]));
      // The last S is AWAY's, so there is nothing HOME could hold.
      let match = await matchOf(roomId);
      expect(match.racks).toEqual({ HOME: "", AWAY: "S" });
      expect(match.turn).toBe("AWAY");
      await h.elapse(roomId, TURN + 2_100);
      match = await matchOf(roomId);
      expect(match.missed).toEqual({ HOME: 0, AWAY: 1 });
      expect(match.turn).toBe("AWAY");
    });

    it("passes a turn that ran out, not a moment before, and forgets the misses of whoever plays", async () => {
      const { roomId } = await playing();
      await h.elapse(roomId, TURN - 2_000);
      expect((await matchOf(roomId)).turn).toBe("HOME");
      await h.elapse(roomId, 4_100);
      let snapshot = await repo.readRoom(roomId);
      let match = snapshot.room.match!;
      expect(match).toMatchObject({ turn: "AWAY", turnNumber: 2, missed: { HOME: 1, AWAY: 0 } });
      expect(match.last).toEqual({ side: "HOME", cells: [], words: [], wrong: 0, points: 0, missed: true });
      // The next turn opened when the last one ran out, not when somebody looked.
      expect(snapshot.now - match.turnOpensAt!).toBeGreaterThan(1_000);
      expect(snapshot.now - match.turnOpensAt!).toBeLessThan(20_000);
      await send(roomId, placed([0, "S"]));
      await send(roomId, placed([5, "J"]));
      snapshot = await repo.readRoom(roomId);
      match = snapshot.room.match!;
      expect(match.missed).toEqual({ HOME: 0, AWAY: 0 });
    });

    it("gives the match to the rival after three turns in a row lost by one player", async () => {
      const { roomId } = await playing();
      await h.elapse(roomId, 10 * 60_000);
      const room = await read(roomId);
      // HOME, AWAY, HOME, AWAY, HOME: the third one is HOME's.
      expect(room.match).toMatchObject({
        status: "FINISHED",
        winner: "AWAY",
        endReason: "ABANDONED",
        missed: { HOME: 3, AWAY: 2 },
        turnNumber: 5,
        turn: null,
      });
      expect(room.players.map((p) => p.seriesWins)).toEqual([0, 1]);
    });

    it("lets either one resign, even during the opening pause", async () => {
      const { roomId } = await seated();
      await repo.resign(roomId, "AWAY", 1);
      const room = await read(roomId);
      expect(room.match).toMatchObject({ status: "FINISHED", winner: "HOME", endReason: "RESIGN", turn: null });
      expect(room.players.map((p) => p.seriesWins)).toEqual([1, 0]);
      expect(await outcomeOf(repo.resign(roomId, "HOME", 1))).toBe("NOT_PLAYING");
    });

    it("plays again only when both ask, as the second request says", async () => {
      const { roomId } = await playing();
      const again = newOpening(h.puzzles[1], "AWAY", first);
      expect(await outcomeOf(repo.requestRematch(roomId, "HOME", 1, again))).toBe("MATCH_IN_PROGRESS");
      await send(roomId, placed([5, "J"]));
      await repo.resign(roomId, "HOME", 1);
      await repo.requestRematch(roomId, "HOME", 1, again);
      await repo.requestRematch(roomId, "HOME", 1, again);
      expect((await matchOf(roomId)).number).toBe(1);
      await repo.requestRematch(roomId, "AWAY", 1, again);
      const { room, puzzle: stored } = await repo.readRoom(roomId);
      expect(stored!.id).toBe(h.puzzles[1].id);
      expect(room.status).toBe("PLAYING");
      expect(room.match).toMatchObject({
        number: 2,
        starter: "AWAY",
        turn: "AWAY",
        turnNumber: 1,
        filled: {},
        racks: again.racks,
        scores: { HOME: 0, AWAY: 0 },
        last: null,
      });
      expect(room.players.map((p) => p.rematchRequested)).toEqual([false, false]);
      expect(room.players.find((p) => p.side === otherSide("HOME"))!.seriesWins).toBe(1);
      expect(await outcomeOf(repo.requestRematch(roomId, "AWAY", 1, again))).toBe("STALE_MATCH");
    });

    it("picks a loaded crossword, and for a room one it has not played", async () => {
      expect(await repo.pickPuzzle(null)).toMatchObject({ rows: expect.any(Number), words: expect.any(Array) });
      const { roomId } = await seated();
      for (let i = 0; i < 4; i++) expect((await repo.pickPuzzle(roomId))!.id).not.toBe(puzzle.id);
    });

    it("finds a seat by its name's key, and gives it another token only for that key", async () => {
      const { roomId, roomCode, home } = await open();
      expect(await repo.findSeatByName(roomCode, "ana")).toEqual({ roomId, side: "HOME" });
      expect(await repo.findSeatByName(roomCode, "luis")).toBeNull();
      expect(await repo.findSeatByName(cruzaCode(), "ana")).toBeNull();
      const away = seatKeys();
      await repo.joinRoom({ roomCode, displayName: "Luis", tokenHash: away.tokenHash, opening: newOpening(puzzle, "HOME", first) });
      expect(await repo.findSeatByName(roomCode, "luis")).toEqual({ roomId, side: "AWAY" });

      expect(await repo.replaceSeatToken({ roomId, side: "HOME" }, "luis", seatKeys().tokenHash)).toBe(false);
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
      const next = seatKeys();
      expect(await repo.replaceSeatToken({ roomId, side: "HOME" }, "ana", next.tokenHash)).toBe(true);
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toBeNull();
      expect(await repo.findSeatByTokenHash(next.tokenHash)).toEqual({ roomId, side: "HOME" });
      expect(await repo.findSeatByTokenHash(away.tokenHash)).toEqual({ roomId, side: "AWAY" });
    });

    it("has no seat to find in a room nobody used for a day", async () => {
      const { roomId, roomCode } = await open();
      expect(await repo.findSeatByName(roomCode, "ana")).not.toBeNull();
      await h.elapse(roomId, 24 * 60 * 60 * 1000 + 1_000);
      expect(await repo.findSeatByName(roomCode, "ana")).toBeNull();
    });

    it("closes a room nobody used for a day", async () => {
      const { roomId, roomCode } = await seated();
      await h.elapse(roomId, 24 * 60 * 60 * 1000 + 1_000);
      expect(await outcomeOf(repo.readRoom(roomId))).toBe("ROOM_CLOSED");
      expect(await outcomeOf(repo.previewRoom(roomCode))).toBe("ROOM_CLOSED");
    });
  });
}
