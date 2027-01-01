import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { hashPlayerToken, newPlayerToken } from "../../lib/duel/playerToken";
import type { LineaRepository } from "../../lib/linea/db/lineaRepository";
import { LineaError, type LineaErrorCode, type LineaGame, type LineaSide } from "../../lib/linea/types";
import { RoomCodeRegistryCollisionError } from "../../lib/rooms/types";

/**
 * The behavioral contract every LineaRepository must keep. It runs against the
 * in-memory repository in `npm test` and against the real Postgres functions in
 * the Supabase contract suite, so the two copies of the rules cannot drift.
 *
 * Nothing here passes a time to the repository: the storage owns the clock.
 * The harness can only let time go by for a room.
 */
export interface LineaHarness {
  repo: LineaRepository;
  /** As if `ms` had gone by for this room. */
  elapse(roomId: string, ms: number): Promise<void>;
  registryLookup(code: string): Promise<{ runtimeType: string; runtimeId: string } | null>;
}

/** [row, col]. */
type Cell = [number, number];

export function lineaCode(): string {
  return ("L" + randomUUID().replace(/-/g, "").toUpperCase()).slice(0, 9);
}

export function seatKeys() {
  const token = newPlayerToken();
  return { token, tokenHash: hashPlayerToken(token) };
}

const other = (side: LineaSide): LineaSide => (side === "HOME" ? "AWAY" : "HOME");

async function outcomeOf(promise: Promise<unknown>): Promise<"ok" | LineaErrorCode> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof LineaError) return error.code;
    throw error;
  }
}

/** A full Tic Tac Toe with no line: the starter takes the 1st, 3rd, 5th… */
const TICTACTOE_DRAW: Cell[] = [[0, 0], [0, 1], [0, 2], [1, 1], [1, 0], [1, 2], [2, 1], [2, 0], [2, 2]];

export function describeLineaRepositoryContract(label: string, build: () => LineaHarness): void {
  describe(`${label}: line games repository contract`, () => {
    let h: LineaHarness;
    let repo: LineaRepository;

    beforeAll(() => {
      h = build();
      repo = h.repo;
    });

    async function open(game: LineaGame = "TICTACTOE") {
      const roomId = randomUUID();
      const roomCode = lineaCode();
      const home = seatKeys();
      await repo.createRoom({ roomId, roomCode, game, displayName: "Ana", tokenHash: home.tokenHash });
      return { roomId, roomCode, home };
    }
    async function seated(game: LineaGame = "TICTACTOE") {
      const room = await open(game);
      await repo.joinRoom({ roomCode: room.roomCode, displayName: "Luis", tokenHash: seatKeys().tokenHash });
      return room;
    }
    const read = async (roomId: string) => (await repo.readRoom(roomId)).room;
    const matchOf = async (roomId: string) => (await read(roomId)).match!;

    /** Seated, with the first turn open. */
    async function playing(game: LineaGame = "TICTACTOE") {
      const room = await seated(game);
      await h.elapse(room.roomId, 3_100);
      const starter = (await matchOf(room.roomId)).turn!;
      return { ...room, starter };
    }
    const play = (roomId: string, side: LineaSide, [row, col]: Cell, match = 1) =>
      repo.play(roomId, side, match, row, col);
    /** Plays the cells in order, starting with `first` and taking turns. */
    async function sequence(roomId: string, first: LineaSide, cells: Cell[], match = 1) {
      for (const [i, cell] of cells.entries()) await play(roomId, i % 2 ? other(first) : first, cell, match);
    }
    /** `first` fills the top row. */
    const topRow: Cell[] = [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2]];

    it("creates a room of one game with one seat and registers its code", async () => {
      const { roomId, roomCode, home } = await open("FOUR");
      expect(await h.registryLookup(roomCode)).toEqual({ runtimeType: "LINEA_ROOM", runtimeId: roomId });
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
      expect(await repo.previewRoom(roomCode)).toEqual({ game: "FOUR", challenger: "Ana", open: true });
      const room = await read(roomId);
      expect(room).toMatchObject({ game: "FOUR", status: "WAITING_OPPONENT", match: null });
      expect(await outcomeOf(repo.play(roomId, "HOME", 1, 0, 0))).toBe("NOT_READY");
      await expect(
        repo.createRoom({ roomId: randomUUID(), roomCode, game: "FOUR", displayName: "Otra", tokenHash: seatKeys().tokenHash })
      ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
    });

    it("seats one rival, refuses a third person and a repeated name, and starts after a pause", async () => {
      const { roomId, roomCode } = await open();
      const join = (displayName: string) => repo.joinRoom({ roomCode, displayName, tokenHash: seatKeys().tokenHash });
      expect(await outcomeOf(join("ANA"))).toBe("NAME_TAKEN");
      expect(await outcomeOf(join("Luis"))).toBe("ok");
      expect(await outcomeOf(join("Eva"))).toBe("ROOM_FULL");
      expect((await repo.previewRoom(roomCode)).open).toBe(false);
      const { room, now } = await repo.readRoom(roomId);
      const match = room.match!;
      expect(room.status).toBe("PLAYING");
      expect(match).toMatchObject({ number: 1, status: "PLAYING", moves: [], winner: null, endReason: null });
      expect(match.turn).toBe(match.first);
      expect(match.turnOpensAt!).toBeGreaterThan(now);
      expect(match.turnClosesAt! - match.turnOpensAt!).toBe(60_000);
      expect(await outcomeOf(play(roomId, match.turn!, [0, 0]))).toBe("NOT_YOUR_TURN");
      expect(
        await outcomeOf(repo.joinRoom({ roomCode: lineaCode(), displayName: "x", tokenHash: seatKeys().tokenHash }))
      ).toBe("ROOM_NOT_FOUND");
    });

    it("takes turns and refuses a taken or impossible cell", async () => {
      const { roomId, starter } = await playing();
      const rival = other(starter);
      expect(await outcomeOf(play(roomId, rival, [0, 0]))).toBe("NOT_YOUR_TURN");
      await play(roomId, starter, [1, 1]);
      expect((await matchOf(roomId)).turn).toBe(rival);
      expect(await outcomeOf(play(roomId, rival, [1, 1]))).toBe("CELL_TAKEN");
      expect(await outcomeOf(play(roomId, rival, [3, 0]))).toBe("INVALID_CELL");
      expect(await outcomeOf(play(roomId, rival, [0, 3]))).toBe("INVALID_CELL");
      expect(await outcomeOf(play(roomId, rival, [0, 0], 2))).toBe("STALE_MATCH");
      await play(roomId, rival, [0, 0]);
      expect((await matchOf(roomId)).moves).toEqual([
        { side: starter, row: 1, col: 1 },
        { side: rival, row: 0, col: 0 },
      ]);
    });

    it("ends on three in a row and counts the win", async () => {
      const { roomId, starter } = await playing();
      await sequence(roomId, starter, topRow);
      const room = await read(roomId);
      expect(room.status).toBe("FINISHED");
      expect(room.match).toMatchObject({ status: "FINISHED", winner: starter, endReason: "LINE", turn: null });
      expect(room.players.find((p) => p.side === starter)!.seriesWins).toBe(1);
      expect(await outcomeOf(play(roomId, other(starter), [2, 2]))).toBe("NOT_PLAYING");
    });

    it("sees a diagonal that the last piece completes in the middle", async () => {
      const { roomId, starter } = await playing();
      await sequence(roomId, starter, [[0, 2], [0, 0], [2, 0], [0, 1], [1, 1]]);
      expect(await matchOf(roomId)).toMatchObject({ winner: starter, endReason: "LINE" });
    });

    it("calls a full board with no line a draw, with no winner", async () => {
      const { roomId, starter } = await playing();
      await sequence(roomId, starter, TICTACTOE_DRAW);
      const room = await read(roomId);
      expect(room.status).toBe("FINISHED");
      expect(room.match).toMatchObject({ status: "FINISHED", winner: null, endReason: "DRAW", turn: null });
      expect(room.players.map((p) => p.seriesWins)).toEqual([0, 0]);
    });

    it("drops each piece to the lowest free row of its column in 4 en línea", async () => {
      const { roomId, starter } = await playing("FOUR");
      // The row sent is ignored.
      for (let i = 0; i < 6; i++) await play(roomId, i % 2 ? other(starter) : starter, [0, 2]);
      expect((await matchOf(roomId)).moves.map((m) => m.row)).toEqual([5, 4, 3, 2, 1, 0]);
      expect(await outcomeOf(play(roomId, starter, [0, 2]))).toBe("CELL_TAKEN");
      expect(await outcomeOf(play(roomId, starter, [0, 7]))).toBe("INVALID_CELL");
    });

    it("needs four, not three, in 4 en línea", async () => {
      const { roomId, starter } = await playing("FOUR");
      const bottom: Cell[] = [[5, 0], [4, 0], [5, 1], [4, 1], [5, 3], [4, 3]];
      await sequence(roomId, starter, bottom);
      expect((await matchOf(roomId)).status).toBe("PLAYING");
      await play(roomId, starter, [5, 2]);
      expect(await matchOf(roomId)).toMatchObject({ winner: starter, endReason: "LINE" });
    });

    it("hands the turn over when one runs out, and forgets the miss once that player plays", async () => {
      const { roomId, starter } = await playing();
      const rival = other(starter);
      await h.elapse(roomId, 61_200);
      let match = await matchOf(roomId);
      expect(match.turn).toBe(rival);
      expect(match.missed[starter]).toBe(1);
      await play(roomId, rival, [0, 0]);
      await play(roomId, starter, [1, 1]);
      match = await matchOf(roomId);
      expect(match.missed).toEqual({ HOME: 0, AWAY: 0 });
    });

    it("loses the match to whoever lets three turns in a row go by", async () => {
      const { roomId, starter } = await playing();
      const rival = other(starter);
      for (const cell of [[0, 0], [1, 1]] as Cell[]) {
        await h.elapse(roomId, 61_200); // the starter lets it go
        await play(roomId, rival, cell);
      }
      expect((await matchOf(roomId)).missed[starter]).toBe(2);
      await h.elapse(roomId, 61_200);
      expect(await matchOf(roomId)).toMatchObject({ status: "FINISHED", winner: rival, endReason: "FORFEIT" });
    });

    it("voids a match nobody was there for", async () => {
      const { roomId } = await playing();
      await h.elapse(roomId, 10 * 60_000);
      const room = await read(roomId);
      expect(room.status).toBe("FINISHED");
      expect(room.match).toMatchObject({ status: "VOIDED", winner: null, endReason: "ABANDONED", turn: null });
      expect(room.players.map((p) => p.seriesWins)).toEqual([0, 0]);
    });

    it("plays again only when both ask, and the other one starts", async () => {
      const { roomId, starter } = await playing();
      expect(await outcomeOf(repo.requestRematch(roomId, "HOME", 1))).toBe("MATCH_IN_PROGRESS");
      await sequence(roomId, starter, topRow);
      await repo.requestRematch(roomId, "HOME", 1);
      await repo.requestRematch(roomId, "HOME", 1);
      expect((await matchOf(roomId)).number).toBe(1);
      await repo.requestRematch(roomId, "AWAY", 1);
      let room = await read(roomId);
      expect(room.status).toBe("PLAYING");
      expect(room.match).toMatchObject({ number: 2, first: other(starter), turn: other(starter), moves: [] });
      expect(room.players.map((p) => p.rematchRequested)).toEqual([false, false]);
      expect(room.players.find((p) => p.side === starter)!.seriesWins).toBe(1);
      expect(await outcomeOf(repo.requestRematch(roomId, "AWAY", 1))).toBe("STALE_MATCH");
      // …and after that one, the first again.
      await h.elapse(roomId, 3_100);
      await sequence(roomId, other(starter), topRow, 2);
      await repo.requestRematch(roomId, "HOME", 2);
      await repo.requestRematch(roomId, "AWAY", 2);
      room = await read(roomId);
      expect(room.match).toMatchObject({ number: 3, first: starter });
    });

    it("closes a room nobody used for a day", async () => {
      const { roomId, roomCode } = await seated();
      await h.elapse(roomId, 24 * 60 * 60 * 1000 + 1_000);
      expect(await outcomeOf(repo.readRoom(roomId))).toBe("ROOM_CLOSED");
      expect(await outcomeOf(repo.previewRoom(roomCode))).toBe("ROOM_CLOSED");
    });

    it("finds the seat a name key holds in the room of a code, and no other", async () => {
      const { roomId, roomCode } = await seated();
      const elsewhere = await open();
      expect(await repo.findSeatByName(roomCode, "ana")).toEqual({ roomId, side: "HOME" });
      expect(await repo.findSeatByName(roomCode, "luis")).toEqual({ roomId, side: "AWAY" });
      expect(await repo.findSeatByName(roomCode, "eva")).toBeNull();
      expect(await repo.findSeatByName(roomCode, "Ana")).toBeNull(); // it takes the key, not the name as written
      expect(await repo.findSeatByName(elsewhere.roomCode, "luis")).toBeNull();
      expect(await repo.findSeatByName(lineaCode(), "ana")).toBeNull();
    });

    it("moves a seat to a new token only for the name key that holds it", async () => {
      const { roomId, roomCode, home } = await open();
      const away = seatKeys();
      await repo.joinRoom({ roomCode, displayName: "Luis", tokenHash: away.tokenHash });
      const next = seatKeys();
      expect(await repo.replaceSeatToken({ roomId, side: "AWAY" }, "ana", next.tokenHash)).toBe(false);
      expect(await repo.replaceSeatToken({ roomId: randomUUID(), side: "AWAY" }, "luis", next.tokenHash)).toBe(false);
      expect(await repo.findSeatByTokenHash(away.tokenHash)).toEqual({ roomId, side: "AWAY" });
      expect(await repo.findSeatByTokenHash(next.tokenHash)).toBeNull();

      expect(await repo.replaceSeatToken({ roomId, side: "AWAY" }, "luis", next.tokenHash)).toBe(true);
      expect(await repo.findSeatByTokenHash(away.tokenHash)).toBeNull();
      expect(await repo.findSeatByTokenHash(next.tokenHash)).toEqual({ roomId, side: "AWAY" });
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
    });

    it("holds no seat in a room nobody used for a day", async () => {
      const { roomId, roomCode } = await seated();
      expect(await repo.findSeatByName(roomCode, "ana")).not.toBeNull();
      await h.elapse(roomId, 24 * 60 * 60 * 1000 + 1_000);
      expect(await repo.findSeatByName(roomCode, "ana")).toBeNull();
      expect(await repo.findSeatByName(roomCode, "ana")).toBeNull(); // and asking did not bring it back to life
    });
  });
}
