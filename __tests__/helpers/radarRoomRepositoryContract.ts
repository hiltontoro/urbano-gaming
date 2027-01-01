import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { hashPlayerToken, newPlayerToken } from "../../lib/duel/playerToken";
import { playerNameKey } from "../../lib/duel/rules";
import type { RadarRepository } from "../../lib/radar/db/radarRepository";
import { RadarError, type RadarErrorCode, type RadarForm, type RadarSide } from "../../lib/radar/types";
import { RoomCodeRegistryCollisionError } from "../../lib/rooms/types";

/**
 * The behavioral contract every RadarRepository must keep. It runs against the
 * in-memory repository in `npm test` and against the real Postgres functions in
 * the Supabase contract suite, so the two copies of the rules cannot drift.
 *
 * Nothing here passes a time to the repository: the storage owns the clock.
 * The harness can only let time go by for a room.
 */
export interface RadarHarness {
  repo: RadarRepository;
  /** As if `ms` had gone by for this room. */
  elapse(roomId: string, ms: number): Promise<void>;
  registryLookup(code: string): Promise<{ runtimeType: string; runtimeId: string } | null>;
}

type Cell = { row: number; col: number };

/** A figure along a row. */
const along = (row: number, col: number, length: number): RadarForm => ({
  formId: `r${row}`,
  cells: Array.from({ length }, (_, i) => ({ row, col: col + i })),
});

/** One figure per row, from the left: rows 0, 2, 4 and 6 hold 2, 2, 3 and 4 cells. */
export const LAYOUT: RadarForm[] = [along(0, 0, 2), along(2, 0, 2), along(4, 0, 3), along(6, 0, 4)];
export const SHIP_CELLS: Cell[] = LAYOUT.flatMap((f) => f.cells);
/** Cells of LAYOUT's board with nothing in them. */
export const WATER: Cell[] = [1, 3, 5, 7].flatMap((row) => Array.from({ length: 8 }, (_, col) => ({ row, col })));

export function radarCode(): string {
  return ("R" + randomUUID().replace(/-/g, "").toUpperCase()).slice(0, 9);
}

export function seatKeys() {
  const token = newPlayerToken();
  return { token, tokenHash: hashPlayerToken(token) };
}

const other = (side: RadarSide): RadarSide => (side === "HOME" ? "AWAY" : "HOME");

async function outcomeOf(promise: Promise<unknown>): Promise<"ok" | RadarErrorCode> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof RadarError) return error.code;
    throw error;
  }
}

export function describeRadarRepositoryContract(label: string, build: () => RadarHarness): void {
  describe(`${label}: radar repository contract`, () => {
    let h: RadarHarness;
    let repo: RadarRepository;

    beforeAll(() => {
      h = build();
      repo = h.repo;
    });

    async function open(name = "Ana") {
      const roomId = randomUUID();
      const roomCode = radarCode();
      const home = seatKeys();
      await repo.createRoom({ roomId, roomCode, displayName: name, tokenHash: home.tokenHash });
      return { roomId, roomCode, home };
    }
    async function seated() {
      const room = await open();
      const away = seatKeys();
      await repo.joinRoom({ roomCode: room.roomCode, displayName: "Luis", tokenHash: away.tokenHash });
      return { ...room, away };
    }
    const read = async (roomId: string) => (await repo.readRoom(roomId)).room;
    const matchOf = async (roomId: string) => (await read(roomId)).match!;

    /** Both boards hidden and the first turn open. */
    async function playing() {
      const room = await seated();
      await repo.commitForms(room.roomId, "HOME", 1, LAYOUT);
      await repo.commitForms(room.roomId, "AWAY", 1, LAYOUT);
      await h.elapse(room.roomId, 3_100);
      const starter = (await matchOf(room.roomId)).turn!;
      return { ...room, starter };
    }
    const fire = (roomId: string, side: RadarSide, cell: Cell, match = 1) =>
      repo.fire(roomId, side, match, cell.row, cell.col);

    /** `winner` finds every figure while the other one only hits water. */
    async function playToEnd(roomId: string, winner: RadarSide, starter: RadarSide, match = 1) {
      let water = 0;
      if (starter !== winner) await fire(roomId, starter, WATER[water++], match);
      for (const [i, cell] of SHIP_CELLS.entries()) {
        await fire(roomId, winner, cell, match);
        if (i < SHIP_CELLS.length - 1) await fire(roomId, other(winner), WATER[water++], match);
      }
    }

    it("creates a room with one seat and registers its code as a Radar room", async () => {
      const { roomId, roomCode, home } = await open();
      expect(await h.registryLookup(roomCode)).toEqual({ runtimeType: "RADAR_ROOM", runtimeId: roomId });
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
      expect(await repo.previewRoom(roomCode)).toEqual({ challenger: "Ana", open: true });
      const room = await read(roomId);
      expect(room.status).toBe("WAITING_OPPONENT");
      expect(room.match).toBeNull();
      await expect(
        repo.createRoom({ roomId: randomUUID(), roomCode, displayName: "Otra", tokenHash: seatKeys().tokenHash })
      ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
    });

    it("seats one rival, refuses a third person and a repeated name, and opens the setup", async () => {
      const { roomId, roomCode } = await open();
      const join = (displayName: string) =>
        repo.joinRoom({ roomCode, displayName, tokenHash: seatKeys().tokenHash });
      expect(await outcomeOf(join("ANA"))).toBe("NAME_TAKEN");
      expect(await outcomeOf(join("Luis"))).toBe("ok");
      expect(await outcomeOf(join("Eva"))).toBe("ROOM_FULL");
      expect((await repo.previewRoom(roomCode)).open).toBe(false);
      const room = await read(roomId);
      expect(room.status).toBe("SETUP");
      expect(room.match!.number).toBe(1);
      expect(room.players.map((p) => [p.side, p.displayName])).toEqual([["HOME", "Ana"], ["AWAY", "Luis"]]);
      expect(await outcomeOf(repo.joinRoom({ roomCode: radarCode(), displayName: "x", tokenHash: seatKeys().tokenHash }))).toBe(
        "ROOM_NOT_FOUND"
      );
    });

    it("judges the layout itself and keeps the first one committed", async () => {
      const { roomId } = await seated();
      const commit = (forms: unknown, match = 1) => outcomeOf(repo.commitForms(roomId, "HOME", match, forms));
      expect(await commit(LAYOUT.slice(1))).toBe("INVALID_SETUP");
      expect(await commit([along(0, 0, 2), along(0, 1, 2), along(4, 0, 3), along(6, 0, 4)])).toBe("INVALID_SETUP");
      expect(await commit([along(0, 7, 2), along(2, 0, 2), along(4, 0, 3), along(6, 0, 4)])).toBe("INVALID_SETUP");
      expect(await commit(LAYOUT, 2)).toBe("STALE_MATCH");
      expect(await commit(LAYOUT)).toBe("ok");
      expect(await commit([...LAYOUT].reverse())).toBe("ok"); // the same layout, listed otherwise
      expect(await commit([along(1, 0, 2), along(2, 0, 2), along(4, 0, 3), along(6, 0, 4)])).toBe("SETUP_ALREADY_COMMITTED");
      const match = await matchOf(roomId);
      expect(match.status).toBe("SETUP");
      expect(match.forms.AWAY).toBeNull();
      expect(match.turn).toBeNull();
      expect(await outcomeOf(repo.fire(roomId, "HOME", 1, 0, 0))).toBe("NOT_PLAYING");
    });

    it("starts with the second layout, after a pause, with 60 seconds for the first turn", async () => {
      const { roomId } = await seated();
      await repo.commitForms(roomId, "HOME", 1, LAYOUT);
      await repo.commitForms(roomId, "AWAY", 1, LAYOUT);
      const { room, now } = await repo.readRoom(roomId);
      const match = room.match!;
      expect(room.status).toBe("PLAYING");
      expect(["HOME", "AWAY"]).toContain(match.turn);
      expect(match.turnOpensAt!).toBeGreaterThan(now);
      expect(match.turnClosesAt! - match.turnOpensAt!).toBe(60_000);
      expect(await outcomeOf(repo.fire(roomId, match.turn!, 1, 0, 0))).toBe("NOT_YOUR_TURN");
    });

    it("passes the turn after every shot and tells water, hit and figure found apart", async () => {
      const { roomId, starter } = await playing();
      const rival = other(starter);
      expect(await outcomeOf(fire(roomId, rival, WATER[0]))).toBe("NOT_YOUR_TURN");
      await fire(roomId, starter, { row: 0, col: 0 });
      expect((await matchOf(roomId)).turn).toBe(rival);
      await fire(roomId, rival, WATER[0]);
      expect(await outcomeOf(fire(roomId, starter, { row: 0, col: 0 }))).toBe("ALREADY_FIRED");
      expect(await outcomeOf(fire(roomId, starter, { row: 8, col: 0 }))).toBe("INVALID_CELL");
      expect(await outcomeOf(repo.fire(roomId, starter, 2, 0, 1))).toBe("STALE_MATCH");
      await fire(roomId, starter, { row: 0, col: 1 });
      expect((await matchOf(roomId)).shots.map((s) => [s.side, s.row, s.col, s.result])).toEqual([
        [starter, 0, 0, "HIT"],
        [rival, 1, 0, "MISS"],
        [starter, 0, 1, "SUNK"],
      ]);
    });

    it("ends when the eleventh cell is found, and counts the win", async () => {
      const { roomId, starter } = await playing();
      await playToEnd(roomId, "AWAY", starter);
      const room = await read(roomId);
      expect(room.status).toBe("FINISHED");
      expect(room.match).toMatchObject({ status: "FINISHED", winner: "AWAY", endReason: "CLEARED", turn: null });
      expect(room.players.map((p) => p.seriesWins)).toEqual([0, 1]);
      expect(await outcomeOf(fire(roomId, "HOME", WATER[20]))).toBe("NOT_PLAYING");
    });

    it("hands the turn over when one runs out, and forgets the miss once that player fires", async () => {
      const { roomId, starter } = await playing();
      const rival = other(starter);
      await h.elapse(roomId, 60_000 + 1_200);
      let match = await matchOf(roomId);
      expect(match.turn).toBe(rival);
      expect(match.missed[starter]).toBe(1);
      await fire(roomId, rival, WATER[0]);
      await fire(roomId, starter, WATER[0]);
      match = await matchOf(roomId);
      expect(match.missed).toEqual({ HOME: 0, AWAY: 0 });
    });

    it("loses the match to whoever lets three turns in a row go by", async () => {
      const { roomId, starter } = await playing();
      const rival = other(starter);
      for (let i = 0; i < 2; i++) {
        await h.elapse(roomId, 61_200); // the starter lets it go
        await fire(roomId, rival, WATER[i]);
      }
      expect((await matchOf(roomId)).missed[starter]).toBe(2);
      await h.elapse(roomId, 61_200);
      const room = await read(roomId);
      expect(room.match).toMatchObject({ status: "FINISHED", winner: rival, endReason: "FORFEIT" });
      expect(room.players.find((p) => p.side === rival)!.seriesWins).toBe(1);
    });

    it("voids a match nobody was there for", async () => {
      const { roomId } = await playing();
      await h.elapse(roomId, 10 * 60_000);
      const room = await read(roomId);
      expect(room.status).toBe("FINISHED");
      expect(room.match).toMatchObject({ status: "VOIDED", winner: null, endReason: "ABANDONED", turn: null });
      expect(room.players.map((p) => p.seriesWins)).toEqual([0, 0]);
    });

    it("plays again only when both ask, with fresh boards and the series kept", async () => {
      const { roomId, starter } = await playing();
      expect(await outcomeOf(repo.requestRematch(roomId, "HOME", 1))).toBe("MATCH_IN_PROGRESS");
      await playToEnd(roomId, "HOME", starter);
      await repo.requestRematch(roomId, "HOME", 1);
      await repo.requestRematch(roomId, "HOME", 1);
      expect((await matchOf(roomId)).number).toBe(1);
      await repo.requestRematch(roomId, "AWAY", 1);
      const room = await read(roomId);
      expect(room.status).toBe("SETUP");
      expect(room.match).toMatchObject({ number: 2, status: "SETUP", forms: { HOME: null, AWAY: null }, shots: [] });
      expect(room.players.map((p) => [p.seriesWins, p.rematchRequested])).toEqual([[1, false], [0, false]]);
      expect(await outcomeOf(repo.requestRematch(roomId, "AWAY", 1))).toBe("STALE_MATCH");
      expect(await outcomeOf(repo.commitForms(roomId, "HOME", 1, LAYOUT))).toBe("STALE_MATCH");
    });

    it("finds a seat by its player's name key, in a live room only", async () => {
      const { roomId, roomCode } = await seated();
      expect(await repo.findSeatByNameKey(roomCode, playerNameKey("ANA"))).toEqual({ roomId, side: "HOME" });
      expect(await repo.findSeatByNameKey(roomCode, playerNameKey("Luis"))).toEqual({ roomId, side: "AWAY" });
      expect(await repo.findSeatByNameKey(roomCode, playerNameKey("Eva"))).toBeNull();
      expect(await repo.findSeatByNameKey(radarCode(), playerNameKey("Ana"))).toBeNull();
      await h.elapse(roomId, 24 * 60 * 60 * 1000 + 60_000);
      expect(await repo.findSeatByNameKey(roomCode, playerNameKey("Ana"))).toBeNull();
    });

    it("reissues a seat's token only for the name that holds it, and the old one stops working", async () => {
      const { roomId, home, away } = await seated();
      const wrong = seatKeys();
      expect(await repo.replaceSeatToken({ roomId, side: "HOME" }, playerNameKey("Luis"), wrong.tokenHash)).toBe(false);
      expect(await repo.findSeatByTokenHash(wrong.tokenHash)).toBeNull();
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });

      const next = seatKeys();
      expect(await repo.replaceSeatToken({ roomId, side: "HOME" }, playerNameKey("Ana"), next.tokenHash)).toBe(true);
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toBeNull();
      expect(await repo.findSeatByTokenHash(next.tokenHash)).toEqual({ roomId, side: "HOME" });
      expect(await repo.findSeatByTokenHash(away.tokenHash)).toEqual({ roomId, side: "AWAY" });
    });

    it("closes a room nobody used for a day", async () => {
      const { roomId, roomCode } = await seated();
      await h.elapse(roomId, 24 * 60 * 60 * 1000 + 1_000);
      expect(await outcomeOf(repo.readRoom(roomId))).toBe("ROOM_CLOSED");
      expect(await outcomeOf(repo.previewRoom(roomCode))).toBe("ROOM_CLOSED");
    });
  });
}
