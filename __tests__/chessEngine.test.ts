import { describe, expect, it } from "vitest";

import {
  START_FEN,
  START_KEY,
  applyMove,
  canMate,
  inCheck,
  insufficientMaterial,
  legalMoves,
  outcomeOf,
  parseFen,
  perft,
  positionKey,
  squareIndex,
  squareName,
  toFen,
  uciOf,
  type Position,
  type PromotionPiece,
} from "../lib/chess/engine";

/**
 * The rules of chess on their own. The move generator is checked the standard way: the number of move sequences from
 * well-known positions must match the published figures exactly (those positions were chosen for castling, en passant,
 * promotion, pins and checks).
 */

const move = (uci: string) => ({
  from: squareIndex(uci.slice(0, 2)),
  to: squareIndex(uci.slice(2, 4)),
  promotion: (uci.slice(4) || null) as PromotionPiece | null,
});
function play(position: Position, uci: string): Position {
  const next = applyMove(position, move(uci));
  if (!next) throw new Error(`illegal: ${uci} on ${toFen(position)}`);
  return next;
}
const line = (fen: string, moves: string) => moves.split(" ").reduce(play, parseFen(fen));
const from = (position: Position, square: string) =>
  legalMoves(position)
    .filter((m) => squareName(m.from) === square)
    .map(uciOf)
    .sort();

const PERFT: Array<[string, string, number[]]> = [
  ["the start", START_FEN, [20, 400, 8_902, 197_281]],
  ["castling and pins", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2_039, 97_862]],
  ["en passant and checks", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2_812, 43_238]],
  ["promotion", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9_467]],
  ["a middle game", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1_486, 62_379]],
  ["another", "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", [46, 2_079, 89_890]],
];

describe("chess rules", () => {
  it.each(PERFT)("counts the published number of moves: %s", (_label, fen, counts) => {
    const position = parseFen(fen);
    expect(counts.map((_count, i) => perft(position, i + 1))).toEqual(counts);
  }, 60_000);

  it("reads and writes a position unchanged", () => {
    for (const [, fen] of PERFT) expect(toFen(parseFen(fen))).toBe(fen);
    expect(squareName(squareIndex("e4"))).toBe("e4");
    expect(squareIndex("i9")).toBe(-1);
  });

  it("castles, moving the rook too and giving up the right", () => {
    const position = play(parseFen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"), "e1g1");
    expect(toFen(position)).toBe("r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1");
    expect(toFen(play(position, "e8c8"))).toBe("2kr3r/8/8/8/8/8/8/R4RK1 w - - 2 2");
  });

  it("does not castle out of check or through an attacked square", () => {
    expect(from(parseFen("5rk1/8/8/8/8/8/8/R3K2R w KQ - 0 1"), "e1")).toEqual(["e1c1", "e1d1", "e1d2", "e1e2"]);
    const checked = from(parseFen("4r1k1/8/8/8/8/8/8/R3K2R w KQ - 0 1"), "e1");
    expect(checked).not.toContain("e1g1");
    expect(checked).not.toContain("e1c1");
    // Only the rook passes over b1, so it may be attacked.
    expect(from(parseFen("1r4k1/8/8/8/8/8/8/R3K3 w Q - 0 1"), "e1")).toContain("e1c1");
  });

  it("takes en passant only right after the double step", () => {
    const chance = line(START_FEN, "e2e4 a7a6 e4e5 d7d5");
    expect(toFen(play(chance, "e5d6"))).toBe("rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3");
    expect(applyMove(line(toFen(chance), "h2h3 h7h6"), move("e5d6"))).toBeNull();
  });

  it("makes a pawn on the last row say what it becomes, and nothing else", () => {
    const position = parseFen("8/P6k/8/8/8/8/8/K7 w - - 0 1");
    expect(from(position, "a7")).toEqual(["a7a8b", "a7a8n", "a7a8q", "a7a8r"]);
    expect(applyMove(position, move("a7a8"))).toBeNull();
    expect(applyMove(position, move("a1a2q"))).toBeNull();
    expect(toFen(play(position, "a7a8q"))).toBe("Q7/7k/8/8/8/8/8/K7 b - - 0 1");
  });

  it("knows checkmate from stalemate", () => {
    const mate = line(START_FEN, "f2f3 e7e5 g2g4 d8h4");
    expect([inCheck(mate), legalMoves(mate).length, outcomeOf(mate, [])]).toEqual([true, 0, "CHECKMATE"]);
    const stale = line("7k/8/5K2/8/8/8/8/6Q1 w - - 0 1", "g1g6");
    expect([inCheck(stale), legalMoves(stale).length, outcomeOf(stale, [])]).toEqual([false, 0, "STALEMATE"]);
  });

  it("draws when neither side could ever mate", () => {
    const dead = (fen: string) => insufficientMaterial(parseFen(fen));
    expect(dead("4k3/8/8/8/8/8/8/4K3 w - - 0 1")).toBe(true);
    expect(dead("4k3/8/8/8/8/8/8/3NK3 w - - 0 1")).toBe(true);
    expect(dead("5bk1/8/8/8/8/8/8/2B1K3 w - - 0 1")).toBe(true); // bishops on the same colour
    expect(dead("2b3k1/8/8/8/8/8/8/2B1K3 w - - 0 1")).toBe(false);
    expect(dead("4k3/8/8/8/8/8/8/2NNK3 w - - 0 1")).toBe(false);
    expect(dead("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1")).toBe(false);
  });

  it("says who still has enough to win on time", () => {
    const pawn = parseFen("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
    expect([canMate(pawn, "w"), canMate(pawn, "b")]).toEqual([true, false]);
    const minors = parseFen("3nk3/8/8/8/8/8/8/2BNK3 w - - 0 1");
    expect([canMate(minors, "w"), canMate(minors, "b")]).toEqual([true, false]);
  });

  it("draws the third time a position stands", () => {
    let position = parseFen(START_FEN);
    const seen = [START_KEY];
    "g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8".split(" ").forEach((uci, i) => {
      position = play(position, uci);
      seen.push(positionKey(position));
      expect(outcomeOf(position, seen)).toBe(i === 7 ? "REPETITION" : null);
    });
  });

  it("counts the en passant square as different only when the capture is possible", () => {
    expect(positionKey(line(START_FEN, "e2e4"))).toMatch(/ b KQkq -$/);
    expect(positionKey(line(START_FEN, "e2e4 a7a6 e4e5 d7d5"))).toMatch(/ w KQkq d6$/);
  });

  it("draws after fifty moves without a capture or a pawn move, unless the last one mates", () => {
    const quiet = line("4k3/8/8/8/8/8/8/R3K3 w - - 99 80", "a1a2");
    expect(outcomeOf(quiet, [])).toBe("FIFTY_MOVES");
    const mating = line("7k/8/6K1/8/8/8/8/R7 w - - 99 80", "a1a8");
    expect(outcomeOf(mating, [])).toBe("CHECKMATE");
  });
});
