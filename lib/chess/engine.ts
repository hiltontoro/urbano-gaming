/**
 * The rules of chess. This is the only place they are written: the server works
 * out every move here and the database stores the result atomically, refusing it
 * if the position moved on meanwhile (20261228120000_chess_rooms.sql).
 *
 * A position is its FEN. Squares are numbered in FEN order: 0 is a8, 63 is h1.
 * A move is written "e2e4", or "e7e8q" when a pawn is promoted.
 */

export type Color = "w" | "b";
export type PromotionPiece = "q" | "r" | "b" | "n";
export type ChessOutcome = "CHECKMATE" | "STALEMATE" | "REPETITION" | "FIFTY_MOVES" | "MATERIAL";

export interface Position {
  /** 64 entries: "PNBRQK" white, lower case black, "" empty. */
  board: string[];
  turn: Color;
  /** Any of "KQkq", or "" for none. */
  castling: string;
  /** The square a pawn just jumped over, or -1. */
  enPassant: number;
  /** Half moves since the last capture or pawn move. */
  halfmove: number;
  fullmove: number;
}

export interface Move {
  from: number;
  to: number;
  promotion: PromotionPiece | null;
}

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const FILES = "abcdefgh";
const KNIGHT: Array<[number, number]> = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const DIAGONALS: Array<[number, number]> = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const STRAIGHTS: Array<[number, number]> = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const EVERY_WAY: Array<[number, number]> = [...DIAGONALS, ...STRAIGHTS];
const PROMOTIONS: PromotionPiece[] = ["q", "r", "b", "n"];

export const otherColor = (color: Color): Color => (color === "w" ? "b" : "w");
export const squareName = (square: number): string => FILES[square % 8] + (8 - Math.floor(square / 8));

/** -1 when `name` is not a square. */
export function squareIndex(name: string): number {
  if (!/^[a-h][1-8]$/.test(name)) return -1;
  return (8 - Number(name[1])) * 8 + FILES.indexOf(name[0]);
}

export function colorOf(piece: string): Color | null {
  if (!piece) return null;
  return piece === piece.toUpperCase() ? "w" : "b";
}

const pieceFor = (color: Color, kind: string) => (color === "w" ? kind.toUpperCase() : kind);

export function parseFen(fen: string): Position {
  const [placement, turn, castling, enPassant, halfmove, fullmove] = fen.split(" ");
  const board: string[] = [];
  for (const row of placement.split("/")) {
    for (const ch of row) {
      if (ch >= "1" && ch <= "8") for (let i = 0; i < Number(ch); i++) board.push("");
      else board.push(ch);
    }
  }
  if (board.length !== 64) throw new Error(`not a position: ${fen}`);
  return {
    board,
    turn: turn === "b" ? "b" : "w",
    castling: castling && castling !== "-" ? castling : "",
    enPassant: enPassant && enPassant !== "-" ? squareIndex(enPassant) : -1,
    halfmove: Number(halfmove ?? 0),
    fullmove: Number(fullmove ?? 1),
  };
}

function placementOf(board: string[]): string {
  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let row = "";
    let empty = 0;
    for (let c = 0; c < 8; c++) {
      const piece = board[r * 8 + c];
      if (!piece) {
        empty += 1;
        continue;
      }
      if (empty) row += empty;
      empty = 0;
      row += piece;
    }
    rows.push(row + (empty ? empty : ""));
  }
  return rows.join("/");
}

export function toFen(position: Position): string {
  return [
    placementOf(position.board),
    position.turn,
    position.castling || "-",
    position.enPassant < 0 ? "-" : squareName(position.enPassant),
    position.halfmove,
    position.fullmove,
  ].join(" ");
}

/** The square `[dr, dc]` away, or -1 off the board. */
function step(square: number, dr: number, dc: number): number {
  const row = Math.floor(square / 8) + dr;
  const col = (square % 8) + dc;
  return row < 0 || row > 7 || col < 0 || col > 7 ? -1 : row * 8 + col;
}

/** Whether any piece of `by` attacks `square`. */
export function isAttacked(board: string[], square: number, by: Color): boolean {
  // A pawn attacks one row ahead of itself: look one row behind the target.
  const behind = by === "w" ? 1 : -1;
  for (const dc of [-1, 1]) {
    const at = step(square, behind, dc);
    if (at >= 0 && board[at] === pieceFor(by, "p")) return true;
  }
  for (const [dr, dc] of KNIGHT) {
    const at = step(square, dr, dc);
    if (at >= 0 && board[at] === pieceFor(by, "n")) return true;
  }
  for (const [dr, dc] of EVERY_WAY) {
    const at = step(square, dr, dc);
    if (at >= 0 && board[at] === pieceFor(by, "k")) return true;
  }
  const rays: Array<[Array<[number, number]>, string]> = [[DIAGONALS, "b"], [STRAIGHTS, "r"]];
  for (const [directions, slider] of rays) {
    for (const [dr, dc] of directions) {
      for (let at = step(square, dr, dc); at >= 0; at = step(at, dr, dc)) {
        const piece = board[at];
        if (!piece) continue;
        if (piece === pieceFor(by, slider) || piece === pieceFor(by, "q")) return true;
        break;
      }
    }
  }
  return false;
}

export function inCheck(position: Position, color: Color = position.turn): boolean {
  const king = position.board.indexOf(pieceFor(color, "k"));
  return king >= 0 && isAttacked(position.board, king, otherColor(color));
}

/** Every move the pieces can make, before asking whether it leaves the king in check. */
function candidateMoves(position: Position): Move[] {
  const { board, turn } = position;
  const moves: Move[] = [];
  const add = (from: number, to: number, promotion: PromotionPiece | null = null) => moves.push({ from, to, promotion });

  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (colorOf(piece) !== turn) continue;
    const kind = piece.toLowerCase();

    if (kind === "p") {
      const ahead = turn === "w" ? -1 : 1;
      const startRow = turn === "w" ? 6 : 1;
      const lastRow = turn === "w" ? 0 : 7;
      const reach = (to: number) => {
        if (Math.floor(to / 8) === lastRow) for (const promotion of PROMOTIONS) add(from, to, promotion);
        else add(from, to);
      };
      const one = step(from, ahead, 0);
      if (one >= 0 && !board[one]) {
        reach(one);
        if (Math.floor(from / 8) === startRow && !board[step(one, ahead, 0)]) add(from, step(one, ahead, 0));
      }
      for (const dc of [-1, 1]) {
        const to = step(from, ahead, dc);
        if (to < 0) continue;
        if (colorOf(board[to]) === otherColor(turn) || to === position.enPassant) reach(to);
      }
      continue;
    }

    if (kind === "n" || kind === "k") {
      for (const [dr, dc] of kind === "n" ? KNIGHT : EVERY_WAY) {
        const to = step(from, dr, dc);
        if (to >= 0 && colorOf(board[to]) !== turn) add(from, to);
      }
      if (kind === "k") addCastling(position, from, add);
      continue;
    }

    const directions = kind === "b" ? DIAGONALS : kind === "r" ? STRAIGHTS : EVERY_WAY;
    for (const [dr, dc] of directions) {
      for (let to = step(from, dr, dc); to >= 0; to = step(to, dr, dc)) {
        if (colorOf(board[to]) === turn) break;
        add(from, to);
        if (board[to]) break;
      }
    }
  }
  return moves;
}

/** The king may not castle out of check or through an attacked square; landing is checked with every other move. */
function addCastling(position: Position, from: number, add: (from: number, to: number) => void): void {
  const { board, turn, castling } = position;
  const home = turn === "w" ? 60 : 4; // e1 or e8
  if (from !== home) return;
  const enemy = otherColor(turn);
  const rook = pieceFor(turn, "r");
  const sides = [
    { right: pieceFor(turn, "k"), rook: home + 3, empty: [home + 1, home + 2], crossed: home + 1, to: home + 2 },
    { right: pieceFor(turn, "q"), rook: home - 4, empty: [home - 1, home - 2, home - 3], crossed: home - 1, to: home - 2 },
  ];
  for (const side of sides) {
    if (!castling.includes(side.right) || board[side.rook] !== rook) continue;
    if (side.empty.some((square) => board[square])) continue;
    if (isAttacked(board, home, enemy) || isAttacked(board, side.crossed, enemy)) continue;
    add(from, side.to);
  }
}

/** Which castling rights go when this square is left or captured on. */
const RIGHTS_LOST: Record<number, string> = { 60: "KQ", 63: "K", 56: "Q", 4: "kq", 7: "k", 0: "q" };

/** The position after `move`, which must be one of candidateMoves. */
function after(position: Position, move: Move): Position {
  const board = position.board.slice();
  const piece = board[move.from];
  const kind = piece.toLowerCase();
  const captured = board[move.to];
  let enPassant = -1;

  board[move.from] = "";
  board[move.to] = move.promotion ? pieceFor(position.turn, move.promotion) : piece;

  if (kind === "p") {
    // En passant: the pawn taken stands beside the one that moved, not where it lands.
    if (move.to === position.enPassant && !captured) board[move.to + (position.turn === "w" ? 8 : -8)] = "";
    if (Math.abs(move.to - move.from) === 16) enPassant = (move.from + move.to) / 2;
  }
  if (kind === "k" && Math.abs(move.to - move.from) === 2) {
    const kingSide = move.to > move.from;
    const rookFrom = kingSide ? move.from + 3 : move.from - 4;
    board[kingSide ? move.from + 1 : move.from - 1] = board[rookFrom];
    board[rookFrom] = "";
  }

  let castling = position.castling;
  for (const square of [move.from, move.to]) {
    for (const right of RIGHTS_LOST[square] ?? "") castling = castling.replace(right, "");
  }

  return {
    board,
    turn: otherColor(position.turn),
    castling,
    enPassant,
    halfmove: kind === "p" || captured ? 0 : position.halfmove + 1,
    fullmove: position.fullmove + (position.turn === "b" ? 1 : 0),
  };
}

export function legalMoves(position: Position): Move[] {
  return candidateMoves(position).filter((move) => !inCheck(after(position, move), position.turn));
}

export const uciOf = (move: Move): string => squareName(move.from) + squareName(move.to) + (move.promotion ?? "");

/**
 * The position after `move`, or null if it is not legal. A pawn reaching the
 * last row must say what it becomes, and nothing else may.
 */
export function applyMove(position: Position, move: Move): Position | null {
  const found = legalMoves(position).find(
    (m) => m.from === move.from && m.to === move.to && m.promotion === move.promotion
  );
  return found ? after(position, found) : null;
}

/** Neither side could ever be mated: bare kings, one minor piece, or bishops all on one colour. */
export function insufficientMaterial(position: Position): boolean {
  const minors: Array<{ kind: string; shade: number }> = [];
  for (let square = 0; square < 64; square++) {
    const kind = position.board[square].toLowerCase();
    if (!kind || kind === "k") continue;
    if (kind !== "b" && kind !== "n") return false;
    minors.push({ kind, shade: (Math.floor(square / 8) + (square % 8)) % 2 });
  }
  if (minors.length <= 1) return true;
  return minors.every((m) => m.kind === "b" && m.shade === minors[0].shade);
}

/**
 * Whether `color` has enough to win when the other side's clock runs out: a pawn,
 * rook or queen, or two minor pieces. A lone king or a single minor only draws.
 */
export function canMate(position: Position, color: Color): boolean {
  let minors = 0;
  for (const piece of position.board) {
    if (colorOf(piece) !== color) continue;
    const kind = piece.toLowerCase();
    if (kind === "p" || kind === "r" || kind === "q") return true;
    if (kind === "b" || kind === "n") minors += 1;
  }
  return minors >= 2;
}

/**
 * What makes two positions "the same" for repetition: pieces, side to move,
 * castling rights and the en passant square, this last one only when a capture
 * there is really possible.
 */
export function positionKey(position: Position): string {
  const takeable =
    position.enPassant >= 0 &&
    legalMoves(position).some((m) => m.to === position.enPassant && position.board[m.from].toLowerCase() === "p");
  return [
    placementOf(position.board),
    position.turn,
    position.castling || "-",
    takeable ? squareName(position.enPassant) : "-",
  ].join(" ");
}

export const START_KEY = positionKey(parseFen(START_FEN));

/**
 * How the game stands for the side now to move, or null while it goes on.
 * `seen` holds the keys of the positions since the last capture or pawn move,
 * this one included.
 */
export function outcomeOf(position: Position, seen: string[]): ChessOutcome | null {
  if (legalMoves(position).length === 0) return inCheck(position) ? "CHECKMATE" : "STALEMATE";
  if (insufficientMaterial(position)) return "MATERIAL";
  if (position.halfmove >= 100) return "FIFTY_MOVES";
  const key = positionKey(position);
  if (seen.filter((k) => k === key).length >= 3) return "REPETITION";
  return null;
}

/** How many move sequences of length `depth` there are: the standard check of a move generator. */
export function perft(position: Position, depth: number): number {
  if (depth === 0) return 1;
  const moves = legalMoves(position);
  if (depth === 1) return moves.length;
  let total = 0;
  for (const move of moves) total += perft(after(position, move), depth - 1);
  return total;
}
