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
// Authored content (TD-5, SP-5, RL-1)
// ---------------------------------------------------------------------------

export type CardKind = "TRUTH" | "DARE";

/** A Truth or Dare card. Its texts live in the story pack; the engine only needs this. */
export interface TruthOrDareCard {
  id: string;
  kind: CardKind;
  /** AD-3: used only in adult mode, and it carries a non-alcoholic substitute (AD-4). */
  adult: boolean;
}

export type ChoiceEffect =
  | { kind: "POINTS"; points: number }
  | { kind: "GAMBLE"; chance: number; win: number; lose: number };

/** SP-5: two authored options, each with an advantage and a cost. */
export interface ChoiceCard {
  id: string;
  options: readonly [ChoiceEffect, ChoiceEffect];
  defaultOption: 0 | 1;
}

/** RL-1: a sector of the wheel; its width, in degrees, is its difficulty. */
export interface RouletteSector {
  id: string;
  points: number;
  width: number;
}

export interface Content {
  truthOrDare: readonly TruthOrDareCard[];
  choices: readonly ChoiceCard[];
  /** In the order they sit on the wheel, starting at angle 0. */
  roulette: readonly RouletteSector[];
}

// ---------------------------------------------------------------------------
// Game
// ---------------------------------------------------------------------------

export type GameStatus = "PLAYING" | "FINISHED";
export type TurnPhase = "AWAITING_ROLL" | "AWAITING_ROUTE" | "EVENT";
export type PointSource = "SPACE" | "CENTER" | "TRUTH_OR_DARE" | "DUEL" | "ROULETTE" | "CHOICE" | "CHALLENGE";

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
  truthOrDare: { truths: number; dares: number; fulfilled: number; notFulfilled: number; passed: number; skipped: number };
  duels: { won: number; lost: number; drawn: number };
  roulette: { spins: number };
  choices: { chosen: number; defaulted: number };
}

export interface PlayerState {
  id: string;
  position: number;
  score: number;
  /** TN-8 */
  automatic: boolean;
  /** Consecutive missed actions. */
  missedActions: number;
  /** DU-1: never the same opponent twice in a row. */
  lastDuelOpponentId: string | null;
  /**
   * Seen only by this player (VI-3). AD-3: who prefers not to drink. A view
   * for other people must leave this object out; it is emptied when the
   * game ends.
   */
  private: { noAlcohol?: boolean };
  stats: PlayerStats;
}

// --- Events: what an interactive space opens -------------------------------
//
// Everything that must stay hidden while an event is open lives under its
// `secret` key and nowhere else (VI-3). It disappears when the event closes.

export interface TruthOrDareEvent {
  kind: "TRUTH_OR_DARE";
  step: "CHOOSE" | "PERFORM" | "VOTE";
  choice: CardKind | null;
  cardId: string | null;
  adult: boolean;
  /** Cards replaced by the host (TD-6); a replace command names this count. */
  replaced: number;
  /** AD-4: the player took the non-alcoholic substitute of an adult card. */
  substitute: boolean;
  /** Who may vote, fixed when the vote opens (TD-3). */
  voters: string[];
  /** Who has voted. What each voted is secret until the vote closes. */
  voted: string[];
  secret: { votes: Record<string, boolean> } | null;
}

export interface DuelQuestion {
  a: number;
  b: number;
  op: "+" | "-" | "x";
}

export interface DuelAnswer {
  /** null when the question ran out of time. */
  value: number | null;
  /** Server-measured answering time. */
  ms: number;
}

export interface DuelEvent {
  kind: "DUEL";
  opponentId: string;
  /** Shown only to the two duelists (VI-3). */
  questions: DuelQuestion[];
  /** The question now open. */
  index: number;
  /** Server clock at which that question opens (the first one after a short "get ready"). */
  openedAt: number;
  /** How many questions each duelist has answered or let pass. */
  answered: Record<string, number>;
  secret: { keys: number[]; answers: Record<string, DuelAnswer[]> };
}

export interface RouletteEvent {
  kind: "ROULETTE";
  /** RL-2: with these three every phone draws the same wheel. */
  openedAt: number;
  startAngle: number;
  /** Degrees per second. */
  speed: number;
}

export interface ChoiceEvent {
  kind: "CHOICE";
  cardId: string;
}

export type TurnEvent = TruthOrDareEvent | DuelEvent | RouletteEvent | ChoiceEvent;

/** What everybody may know about the last event that closed (VI-2). */
export type EventResult =
  | {
      kind: "TRUTH_OR_DARE";
      turnSeq: number;
      playerId: string;
      choice: CardKind | null;
      cardId: string | null;
      outcome: "FULFILLED" | "NOT_FULFILLED" | "PASSED" | "SKIPPED";
      votesFor: number;
      votesAgainst: number;
      substitute: boolean;
      points: number;
    }
  | {
      kind: "DUEL";
      turnSeq: number;
      playerId: string;
      opponentId: string | null;
      /** From the point of view of the player in turn. */
      outcome: "WON" | "LOST" | "DRAW" | "NO_OPPONENT";
      correct: { player: number; opponent: number };
      ms: { player: number; opponent: number };
      points: { player: number; opponent: number };
    }
  | {
      kind: "ROULETTE";
      turnSeq: number;
      playerId: string;
      sectorId: string;
      angle: number;
      /** True when the wheel stopped on its own. */
      automatic: boolean;
      points: number;
    }
  | {
      kind: "CHOICE";
      turnSeq: number;
      playerId: string;
      cardId: string;
      option: 0 | 1;
      automatic: boolean;
      points: number;
    };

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
  /** The event the landing space opened, while it is open. */
  event: TurnEvent | null;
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
  /** AD-1: set before the game; it can only be turned off during it (AD-6). */
  adultMode: boolean;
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
  /** Cards already drawn, so none repeats until its deck is used up (TD-1). Not a secret: they were shown. */
  usedCards: { TRUTH: string[]; DARE: string[]; CHOICE: string[] };
  lastEvent: EventResult | null;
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
  /** The authored decks and the wheel in force. */
  content: Content;
  /**
   * TEMPORARY seam for the balance simulation. Round challenges do not
   * exist in the engine yet; the simulation uses this to model the points
   * they give at the end of each round, by player id. Slice S6 replaces it
   * with the real challenge phase and removes it.
   */
  roundPoints?: (game: Game, round: number, rng: () => number) => Record<string, number>;
  /**
   * Simulation only. When true, a transition works on the Game it is given
   * instead of on a copy, which makes playing thousands of games about ten
   * times faster. Never set it where the caller still needs the Game it
   * passed in: the default, a new Game every time, is what makes a command
   * that fails leave nothing behind.
   */
  inPlace?: boolean;
}

export interface GameInput {
  playerIds: readonly string[];
  rounds?: number;
  /** AD-1 */
  adultMode?: boolean;
  /** AD-3: ids of the players who prefer not to drink. */
  noAlcohol?: readonly string[];
}

export type Level33ErrorCode =
  | "BAD_CONFIG"
  | "BAD_INPUT"
  | "STALE_TURN"
  | "NOT_YOUR_TURN"
  | "NOT_ALLOWED"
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
