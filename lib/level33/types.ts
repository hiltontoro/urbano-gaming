/**
 * URBANO Level 33 — types (Product/Level_33_Experience.md).
 *
 * The whole Game is plain JSON on purpose: it is stored as one document
 * with a version (compare-and-swap), exactly like a Papelitos match.
 */

// ---------------------------------------------------------------------------
// Board (BD-1 … BD-7)
// ---------------------------------------------------------------------------

export type SpaceKind =
  | "START"
  | "POINTS"
  | "TRAP"
  | "CROSSROADS"
  | "TRUTH_OR_DARE"
  | "DUEL"
  | "ROULETTE"
  | "CHOICE"
  | "CENTER";

export type SpaceArea = "RING" | "ROUTE_A" | "ROUTE_B" | "CENTER";

export interface Space {
  id: number;
  kind: SpaceKind;
  area: SpaceArea;
  /** Points a POINTS space gives (negative takes) or a TRAP takes (always negative); 0 for every other kind. */
  points: number;
  /** Ids of the spaces a step from here can reach. More than one only at a Crossroads; the first is the default route. */
  next: readonly number[];
}

export interface Board {
  spaces: readonly Space[];
  startId: number;
  centerId: number;
  /** SP-6 */
  centerBonus: number;
}

// ---------------------------------------------------------------------------
// Game
// ---------------------------------------------------------------------------

export type GameStatus = "PLAYING" | "FINISHED";
export type TurnPhase = "AWAITING_ROLL" | "AWAITING_ROUTE";
export type PointSource = "SPACE" | "CENTER" | "SPECIAL" | "CHALLENGE";

export interface ForkRecord {
  turnSeq: number;
  spaceId: number;
  /** Index into that space's `next`. */
  choice: number;
  /** True when the game chose (timeout or automatic player). */
  automatic: boolean;
}

/** SA-1: recorded from the first version so awards can be computed later. */
export interface PlayerStats {
  rolls: number;
  totalSteps: number;
  /** Moves that ended exactly on the Center (SP-6). */
  centerVisits: number;
  /** Moves that walked through the Center without stopping on it. */
  centerPasses: number;
  /** Spaces a move ended on, by kind. */
  landed: Record<string, number>;
  forks: ForkRecord[];
  pointsBySource: Record<PointSource, number>;
}

export interface PlayerState {
  id: string;
  position: number;
  score: number;
  /** TN-8 */
  automatic: boolean;
  /** Consecutive missed actions. */
  missedActions: number;
  stats: PlayerStats;
}

export interface Turn {
  /** 1-based, grows by one per turn for the whole game. */
  seq: number;
  round: number;
  playerId: string;
  phase: TurnPhase;
  /** Server clock, epoch milliseconds, of the current wait. */
  deadline: number;
  die: number | null;
  stepsLeft: number;
  /** Route chosen for the fork about to be taken, not yet consumed. */
  choice: number | null;
  /** Forks already decided in this turn; a route command names the one it answers. */
  forksDecided: number;
}

/** SC-1: every change to a score, with its reason. */
export interface LedgerEntry {
  n: number;
  round: number;
  turnSeq: number;
  playerId: string;
  source: PointSource;
  /** The space that caused it; null for points that come from no space (a round challenge). */
  spaceId: number | null;
  requested: number;
  /** What was really added, after the floor. */
  applied: number;
  scoreAfter: number;
}

export interface GameResult {
  /** SC-4: several winners means the game is announced as a tie. */
  winners: string[];
  tie: boolean;
  scores: { playerId: string; score: number }[];
}

export interface Game {
  schema: 1;
  status: GameStatus;
  rounds: number;
  /** Current round, 1-based. */
  round: number;
  /** CF-2: fixed for the whole game. */
  order: string[];
  players: PlayerState[];
  turnIndex: number;
  /** null once the game is finished. */
  turn: Turn | null;
  /** Sequence of the current turn, or of the last one when finished. */
  turnSeq: number;
  ledger: LedgerEntry[];
  createdAt: number;
  finishedAt: number | null;
  result: GameResult | null;
}

// ---------------------------------------------------------------------------
// Injection
// ---------------------------------------------------------------------------

export interface Deps {
  /** Uniform in [0, 1). The server supplies a cryptographic one. */
  rng: () => number;
  /** The board in force. It is fixed and public, so it is never stored in a Game. */
  board: Board;
  /**
   * TEMPORARY seam for the balance simulation. Interactive spaces (Truth or
   * Dare, Duel, Roulette, Choice) have no effect in this slice; the
   * simulation uses it to model their expected effect. Slice S5 replaces it
   * with real phases and removes it.
   */
  specialPoints?: (kind: SpaceKind, rng: () => number) => number;
  /**
   * TEMPORARY seam for the balance simulation, like `specialPoints`. Round
   * challenges do not exist in the engine yet; the simulation uses this to
   * model the points they give at the end of each round, by player id.
   * Slice S6 replaces it with the real challenge phase and removes it.
   */
  roundPoints?: (game: Game, round: number, rng: () => number) => Record<string, number>;
}

export interface GameInput {
  playerIds: readonly string[];
  rounds?: number;
}

export type Level33ErrorCode =
  | "BAD_CONFIG"
  | "STALE_TURN"
  | "NOT_YOUR_TURN"
  | "WRONG_PHASE"
  | "BAD_ROUTE"
  | "GAME_FINISHED";

export class Level33Error extends Error {
  readonly code: Level33ErrorCode;

  constructor(code: Level33ErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "Level33Error";
    this.code = code;
  }
}
