import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import type { ChessRepository } from "../../lib/chess/db/chessRepository";
import { START_FEN, START_KEY, squareIndex, type PromotionPiece } from "../../lib/chess/engine";
import { computeMove } from "../../lib/chess/rules";
import { ChessError, type ChessErrorCode, type ChessSide, type ComputedMove } from "../../lib/chess/types";
import { hashPlayerToken, newPlayerToken } from "../../lib/duel/playerToken";
import { RoomCodeRegistryCollisionError } from "../../lib/rooms/types";

/**
 * The behavioral contract every ChessRepository must keep. It runs against the
 * in-memory repository in `npm test` and against the real Postgres functions in
 * the Supabase contract suite, so the two copies of the rules cannot drift.
 *
 * Nothing here passes a time to the repository: the storage owns the clock.
 * The harness can only let time go by for a room.
 */
export interface ChessHarness {
  repo: ChessRepository;
  /** As if `ms` had gone by for this room. */
  elapse(roomId: string, ms: number): Promise<void>;
  registryLookup(code: string): Promise<{ runtimeType: string; runtimeId: string } | null>;
}

export function chessCode(): string {
  return ("A" + randomUUID().replace(/-/g, "").toUpperCase()).slice(0, 9);
}

export function seatKeys() {
  const token = newPlayerToken();
  return { token, tokenHash: hashPlayerToken(token) };
}

const other = (side: ChessSide): ChessSide => (side === "HOME" ? "AWAY" : "HOME");
const TEN_MINUTES = 600_000;

async function outcomeOf(promise: Promise<unknown>): Promise<"ok" | ChessErrorCode> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof ChessError) return error.code;
    throw error;
  }
}

export function describeChessRepositoryContract(label: string, build: () => ChessHarness): void {
  describe(`${label}: chess repository contract`, () => {
    let h: ChessHarness;
    let repo: ChessRepository;

    beforeAll(() => {
      h = build();
      repo = h.repo;
    });

    async function open(minutes = 10) {
      const roomId = randomUUID();
      const roomCode = chessCode();
      const home = seatKeys();
      await repo.createRoom({ roomId, roomCode, minutes, displayName: "Ana", tokenHash: home.tokenHash });
      return { roomId, roomCode, home };
    }
    async function seated(minutes = 10) {
      const room = await open(minutes);
      await repo.joinRoom({ roomCode: room.roomCode, displayName: "Luis", tokenHash: seatKeys().tokenHash });
      return room;
    }
    const read = async (roomId: string) => (await repo.readRoom(roomId)).room;
    const matchOf = async (roomId: string) => (await read(roomId)).match!;

    /** Seated, with the pause over: white may move. */
    async function playing(minutes = 10) {
      const room = await seated(minutes);
      await h.elapse(room.roomId, 3_100);
      const white = (await matchOf(room.roomId)).white;
      return { ...room, white, black: other(white) };
    }
    /** The move as the server would work it out from what is stored now. */
    async function worked(roomId: string, uci: string): Promise<{ side: ChessSide; ply: number; number: number; move: ComputedMove }> {
      const match = await matchOf(roomId);
      const side = match.turn!;
      const move = computeMove(match, side, {
        from: squareIndex(uci.slice(0, 2)),
        to: squareIndex(uci.slice(2, 4)),
        promotion: (uci.slice(4) || null) as PromotionPiece | null,
      });
      return { side, ply: match.moves.length, number: match.number, move };
    }
    async function moves(roomId: string, list: string) {
      for (const uci of list.split(" ")) {
        const w = await worked(roomId, uci);
        await repo.play(roomId, w.side, w.number, w.ply, w.move);
      }
    }

    it("creates a room with one seat and registers its code", async () => {
      const { roomId, roomCode, home } = await open(15);
      expect(await h.registryLookup(roomCode)).toEqual({ runtimeType: "CHESS_ROOM", runtimeId: roomId });
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
      expect(await repo.previewRoom(roomCode)).toEqual({ challenger: "Ana", open: true, minutes: 15 });
      expect(await read(roomId)).toMatchObject({ minutes: 15, status: "WAITING_OPPONENT", match: null });
      expect(await outcomeOf(repo.resign(roomId, "HOME", 1))).toBe("NOT_READY");
      await expect(
        repo.createRoom({ roomId: randomUUID(), roomCode, minutes: 5, displayName: "Otra", tokenHash: seatKeys().tokenHash })
      ).rejects.toBeInstanceOf(RoomCodeRegistryCollisionError);
    });

    it("seats one rival, refuses a third person and a repeated name, and lets white move after a pause", async () => {
      const { roomId, roomCode } = await open(5);
      const join = (displayName: string) => repo.joinRoom({ roomCode, displayName, tokenHash: seatKeys().tokenHash });
      expect(await outcomeOf(join("ANA"))).toBe("NAME_TAKEN");
      expect(await outcomeOf(join("Luis"))).toBe("ok");
      expect(await outcomeOf(join("Eva"))).toBe("ROOM_FULL");
      expect((await repo.previewRoom(roomCode)).open).toBe(false);
      const { room, now } = await repo.readRoom(roomId);
      const match = room.match!;
      expect(room.status).toBe("PLAYING");
      expect(match).toMatchObject({
        number: 1,
        status: "PLAYING",
        fen: START_FEN,
        moves: [],
        seen: [START_KEY],
        clockMs: { HOME: 300_000, AWAY: 300_000 },
        canMate: { HOME: true, AWAY: true },
        drawOfferedBy: null,
        winner: null,
        endReason: null,
      });
      expect(match.turn).toBe(match.white);
      expect(match.turnOpensAt!).toBeGreaterThan(now);
      const early = await worked(roomId, "e2e4");
      expect(await outcomeOf(repo.play(roomId, early.side, 1, 0, early.move))).toBe("NOT_YOUR_TURN");
      expect(
        await outcomeOf(repo.joinRoom({ roomCode: chessCode(), displayName: "x", tokenHash: seatKeys().tokenHash }))
      ).toBe("ROOM_NOT_FOUND");
    });

    it("stores the move and passes the turn: each one's first costs no time, and from then on the mover pays", async () => {
      const { roomId, white, black } = await playing();
      const full = { HOME: TEN_MINUTES, AWAY: TEN_MINUTES };
      await h.elapse(roomId, 10_000);
      await moves(roomId, "e2e4");
      let match = await matchOf(roomId);
      expect(match.moves).toEqual(["e2e4"]);
      expect(match.fen).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1");
      expect(match.seen).toHaveLength(1); // a pawn move: nothing before it can come back
      expect(match.turn).toBe(black);
      expect(match.clockMs).toEqual(full);
      await h.elapse(roomId, 10_000);
      await moves(roomId, "e7e5");
      expect((await matchOf(roomId)).clockMs).toEqual(full);
      await h.elapse(roomId, 10_000);
      await moves(roomId, "g1f3");
      match = await matchOf(roomId);
      expect(match.clockMs[white]).toBeLessThanOrEqual(TEN_MINUTES - 10_000);
      expect(match.clockMs[white]).toBeGreaterThan(TEN_MINUTES - 30_000);
      expect(match.clockMs[black]).toBe(TEN_MINUTES);
      await h.elapse(roomId, 10_000);
      await moves(roomId, "b8c6");
      expect((await matchOf(roomId)).clockMs[black]).toBeLessThanOrEqual(TEN_MINUTES - 10_000);
    });

    it("lets no flag fall until both have made their first move", async () => {
      const { roomId, black } = await playing(5);
      await h.elapse(roomId, 60 * 60_000);
      expect((await matchOf(roomId)).status).toBe("PLAYING");
      await moves(roomId, "e2e4");
      await h.elapse(roomId, 60 * 60_000);
      expect(await matchOf(roomId)).toMatchObject({ status: "PLAYING", turn: black, clockMs: { HOME: 300_000, AWAY: 300_000 } });
      await moves(roomId, "e7e5");
      await h.elapse(roomId, 5 * 60_000 + 2_000);
      expect(await matchOf(roomId)).toMatchObject({ status: "FINISHED", winner: black, endReason: "TIMEOUT" });
    });

    it("refuses a move out of turn, for another match or worked out from an old position", async () => {
      const { roomId, black } = await playing();
      const first = await worked(roomId, "g1f3");
      expect(await outcomeOf(repo.play(roomId, black, 1, 0, first.move))).toBe("NOT_YOUR_TURN");
      expect(await outcomeOf(repo.play(roomId, first.side, 2, 0, first.move))).toBe("STALE_MATCH");
      await repo.play(roomId, first.side, 1, 0, first.move);
      await moves(roomId, "g8f6");
      expect(await outcomeOf(repo.play(roomId, first.side, 1, 0, first.move))).toBe("STALE_POSITION");
      expect((await matchOf(roomId)).moves).toEqual(["g1f3", "g8f6"]);
    });

    it("ends on checkmate, stops the clocks and counts the win", async () => {
      const { roomId, black } = await playing();
      await moves(roomId, "f2f3 e7e5 g2g4 d8h4");
      const room = await read(roomId);
      expect(room.status).toBe("FINISHED");
      expect(room.match).toMatchObject({ status: "FINISHED", winner: black, endReason: "CHECKMATE", turn: null, turnOpensAt: null });
      expect(room.players.find((p) => p.side === black)!.seriesWins).toBe(1);
      expect(await outcomeOf(repo.resign(roomId, black, 1))).toBe("NOT_PLAYING");
      await h.elapse(roomId, 60 * 60_000);
      expect((await matchOf(roomId)).clockMs).toEqual(room.match!.clockMs);
    });

    it("draws the third time a position stands", async () => {
      const { roomId } = await playing();
      await moves(roomId, "g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1");
      expect((await matchOf(roomId)).status).toBe("PLAYING");
      await moves(roomId, "f6g8");
      const room = await read(roomId);
      expect(room.match).toMatchObject({ status: "FINISHED", winner: null, endReason: "REPETITION" });
      expect(room.players.map((p) => p.seriesWins)).toEqual([0, 0]);
    });

    it("takes the match from whoever runs out of time, not a moment before", async () => {
      const { roomId, white, black } = await playing();
      await moves(roomId, "e2e4 e7e5");
      await h.elapse(roomId, TEN_MINUTES - 30_000);
      expect((await matchOf(roomId)).status).toBe("PLAYING");
      await h.elapse(roomId, 31_200);
      const match = await matchOf(roomId);
      expect(match).toMatchObject({ status: "FINISHED", winner: black, endReason: "TIMEOUT", turn: null });
      expect(match.clockMs[white]).toBe(0);
      expect(match.clockMs[black]).toBe(TEN_MINUTES);
    });

    it("draws on time when the other one has nothing left to mate with", async () => {
      const { roomId, white, black } = await playing();
      await moves(roomId, "e2e4");
      const w = await worked(roomId, "e7e5");
      const bare = { ...w.move, canMate: { [white]: true, [black]: false } as Record<ChessSide, boolean> };
      await repo.play(roomId, black, 1, 1, bare);
      await h.elapse(roomId, TEN_MINUTES + 2_000);
      expect(await matchOf(roomId)).toMatchObject({ status: "FINISHED", winner: null, endReason: "TIMEOUT_MATERIAL" });
    });

    it("lets either one resign, even while waiting for the other", async () => {
      const { roomId } = await seated();
      const white = (await matchOf(roomId)).white;
      await h.elapse(roomId, 60_000);
      await repo.resign(roomId, other(white), 1);
      const room = await read(roomId);
      expect(room.match).toMatchObject({ status: "FINISHED", winner: white, endReason: "RESIGN" });
      // No clock had started: stopping the game takes nothing off either one.
      expect(room.match!.clockMs).toEqual({ HOME: TEN_MINUTES, AWAY: TEN_MINUTES });
      expect(room.players.find((p) => p.side === white)!.seriesWins).toBe(1);
    });

    it("agrees a draw only when one offers and the other accepts", async () => {
      const { roomId, white, black } = await playing();
      expect(await outcomeOf(repo.answerDraw(roomId, black, 1, "ACCEPT"))).toBe("NO_DRAW_OFFER");
      await repo.answerDraw(roomId, white, 1, "OFFER");
      await repo.answerDraw(roomId, white, 1, "OFFER");
      expect((await matchOf(roomId)).drawOfferedBy).toBe(white);
      expect(await outcomeOf(repo.answerDraw(roomId, white, 1, "ACCEPT"))).toBe("NO_DRAW_OFFER");
      await repo.answerDraw(roomId, black, 1, "DECLINE");
      expect((await matchOf(roomId)).drawOfferedBy).toBeNull();
      await repo.answerDraw(roomId, white, 1, "OFFER");
      // Offering to someone who offered is accepting.
      await repo.answerDraw(roomId, black, 1, "OFFER");
      expect(await matchOf(roomId)).toMatchObject({ status: "FINISHED", winner: null, endReason: "AGREEMENT", drawOfferedBy: null });
    });

    it("drops an offer when the rival moves instead, and keeps it through one's own move", async () => {
      const { roomId, white, black } = await playing();
      await repo.answerDraw(roomId, black, 1, "OFFER");
      await moves(roomId, "e2e4"); // white's move turns it down
      expect((await matchOf(roomId)).drawOfferedBy).toBeNull();
      await repo.answerDraw(roomId, black, 1, "OFFER");
      await moves(roomId, "e7e5"); // black's own move keeps it
      expect((await matchOf(roomId)).drawOfferedBy).toBe(black);
      await repo.answerDraw(roomId, white, 1, "ACCEPT");
      expect((await matchOf(roomId)).endReason).toBe("AGREEMENT");
    });

    it("plays again only when both ask, with the colours swapped and full clocks", async () => {
      const { roomId, white, black } = await playing(5);
      expect(await outcomeOf(repo.requestRematch(roomId, "HOME", 1))).toBe("MATCH_IN_PROGRESS");
      await moves(roomId, "e2e4");
      await repo.resign(roomId, black, 1);
      await repo.requestRematch(roomId, "HOME", 1);
      await repo.requestRematch(roomId, "HOME", 1);
      expect((await matchOf(roomId)).number).toBe(1);
      await repo.requestRematch(roomId, "AWAY", 1);
      const room = await read(roomId);
      expect(room.status).toBe("PLAYING");
      expect(room.match).toMatchObject({
        number: 2,
        white: black,
        turn: black,
        fen: START_FEN,
        moves: [],
        clockMs: { HOME: 300_000, AWAY: 300_000 },
      });
      expect(room.players.map((p) => p.rematchRequested)).toEqual([false, false]);
      expect(room.players.find((p) => p.side === white)!.seriesWins).toBe(1);
      expect(await outcomeOf(repo.requestRematch(roomId, "AWAY", 1))).toBe("STALE_MATCH");
    });

    it("finds the seat a name key holds, without touching it", async () => {
      const { roomId, roomCode, home } = await open();
      const away = seatKeys();
      await repo.joinRoom({ roomCode, displayName: "Luis", tokenHash: away.tokenHash });
      expect(await repo.findSeatByName(roomCode, "ana")).toEqual({ roomId, side: "HOME" });
      expect(await repo.findSeatByName(roomCode, "luis")).toEqual({ roomId, side: "AWAY" });
      expect(await repo.findSeatByName(roomCode, "eva")).toBeNull();
      expect(await repo.findSeatByName(chessCode(), "ana")).toBeNull();
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toEqual({ roomId, side: "HOME" });
      expect(await repo.findSeatByTokenHash(away.tokenHash)).toEqual({ roomId, side: "AWAY" });
    });

    it("gives that seat a new token for its own name only, and the old one stops working", async () => {
      const { roomId, roomCode, home } = await open();
      const away = seatKeys();
      await repo.joinRoom({ roomCode, displayName: "Luis", tokenHash: away.tokenHash });
      const next = seatKeys();
      expect(await repo.replaceSeatToken({ roomId, side: "HOME" }, "ana", next.tokenHash)).toBe(true);
      expect(await repo.findSeatByTokenHash(home.tokenHash)).toBeNull();
      expect(await repo.findSeatByTokenHash(next.tokenHash)).toEqual({ roomId, side: "HOME" });
      // Negative control: another name takes nothing, and that seat keeps its token.
      expect(await repo.replaceSeatToken({ roomId, side: "AWAY" }, "ana", seatKeys().tokenHash)).toBe(false);
      expect(await repo.findSeatByTokenHash(away.tokenHash)).toEqual({ roomId, side: "AWAY" });
      expect(await repo.replaceSeatToken({ roomId: randomUUID(), side: "HOME" }, "ana", seatKeys().tokenHash)).toBe(false);
    });

    it("holds no seat by name in a room nobody used for a day", async () => {
      const { roomId, roomCode } = await seated();
      await h.elapse(roomId, 24 * 60 * 60 * 1000 + 60_000);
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
