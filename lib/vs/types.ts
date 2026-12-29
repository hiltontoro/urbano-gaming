/**
 * «Cambiar de juego»: after a 1-vs-1 match, one player proposes another game and the other accepts it. No game's rules
 * change: a finished room just carries the proposal until its two players answer it.
 */
export const NEXT_GAMES = ["quiz", "radar", "tictactoe", "cuatro", "ajedrez", "cruza"] as const;
export type NextGame = (typeof NEXT_GAMES)[number];

/** The five kinds of room that can end in a proposal; each knows its own players by its own token. */
export const VS_FAMILIES = ["duel", "radar", "linea", "chess", "cruza"] as const;
export type VsFamily = (typeof VS_FAMILIES)[number];

export type VsSide = "HOME" | "AWAY";
export type NextGameStatus = "PENDING" | "ACCEPTED" | "DECLINED";

export interface NextGameOffer {
  /** The finished room that proposes. Room codes are never issued twice. */
  fromCode: string;
  fromMatchNumber: number;
  fromSide: VsSide;
  toGame: NextGame;
  toCode: string;
  status: NextGameStatus;
  /** Milliseconds since the epoch. */
  createdAt: number;
}

/** What a proposal needs to know about the caller's seat, read from the game's own room. */
export interface VsSeat {
  code: string;
  side: VsSide;
  finished: boolean;
  matchNumber: number | null;
  rivalName: string | null;
}

export interface NextGameView {
  rivalName: string | null;
  offer: { game: NextGame; code: string; mine: boolean; status: NextGameStatus } | null;
}

export type NextGameErrorCode = "INVALID_GAME" | "INVALID_CODE" | "INVALID_ANSWER" | "NOT_FINISHED" | "NO_OFFER";

export class NextGameError extends Error {
  constructor(readonly code: NextGameErrorCode) {
    super(code);
    this.name = "NextGameError";
  }
}
