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

export type Wheel = "GOOD" | "BAD";

/** The colour a move left its player: it decides the sides of the round challenge. */
export type Color = "BLUE" | "RED";

export type ChallengeFormat = "ALL" | "ONE_VS_ALL" | "IMPOSTOR" | "TEAMS";

export type SpaceArea = "RING" | "ROUTE_A" | "ROUTE_B" | "CENTER";

export interface Space {
  id: number;
  kind: SpaceKind;
  area: SpaceArea;
  /** Points a POINTS space gives (negative takes) or a TRAP takes (always negative); 0 for every other kind. */
  points: number;
  /** Ids of the spaces a step from here can reach. More than one only at a Crossroads; the first is the default route. */
  next: readonly number[];
  /** ROULETTE only: which of the two wheels it spins. */
  wheel?: Wheel;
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
  /** CF-3: how daring it is, 1 (mild) to 3; a game only draws cards up to its own level. */
  spice: 1 | 2 | 3;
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
  /** A shot instead of points, in rooms with alcohol: TAKE it yourself, or GIVE it to whoever you choose. */
  drink?: "TAKE" | "GIVE";
  /** What the sector is worth where the room plays without alcohol. */
  dry?: number;
  id: string;
  points: number;
  width: number;
}

export type ChallengeMechanic = "WRITE_VOTE" | "MATCH_PICK" | "LONELY_NUMBER" | "SAFE_RISKY" | "TIMED_TAP" | "QUIZ";
export type ChallengeCategory = "WIT" | "READ_THE_GROUP" | "RISK" | "REFLEXES" | "HEAD";

/**
 * WRITE_VOTE entries: words, a drawing from nothing, or one of the selfie
 * games — paint on somebody's selfie, caption it, or pose for your own.
 */
export type EntryInput = "TEXT" | "DRAWING" | "PAINT" | "CAPTION" | "POSE";

/** A prompt of a challenge. Its text lives in the story pack. */
export interface ChallengePrompt {
  id: string;
  /** MATCH_PICK over authored options: how many there are. */
  options?: number;
  /** Only drawn in adult mode. */
  adult?: boolean;
  /** QUIZ of true or false: the right answer. It never leaves the server. */
  answer?: boolean;
}

/** One round challenge of the catalog (Product/Level_33_Pruebas_de_Ronda.md). */
export interface ChallengeDef {
  id: string;
  category: ChallengeCategory;
  mechanic: ChallengeMechanic;
  /** RC-2: active players it needs. */
  minPlayers: number;
  /** RC-2: may be drawn in round 1. */
  easy: boolean;
  /** MATCH_PICK: over the prompt's options, or over the players. */
  pick?: "OPTIONS" | "PLAYERS";
  /** QUIZ: generated arithmetic, or authored statements. */
  quiz?: "MULTIPLE" | "TRUE_FALSE";
  /** WRITE_VOTE: what each player hands in; text unless said otherwise. */
  input?: EntryInput;
  prompts: readonly ChallengePrompt[];
}

/**
 * AI-3, AI-4: who a decree falls on. Every criterion but TABLE is something
 * the server knows; TABLE is something only the people in the room can see
 * (wearing black), so the server names nobody and gives no points.
 */
export type DecreeCriterion =
  | "LAST_PLACE"
  | "LEADER"
  | "MOST_CENTER"
  | "LAST_CHALLENGE_WINNER"
  | "FIRST_IN_ORDER"
  | "LAST_IN_ORDER"
  | "TABLE";

/** An authored decree of the AI. Its text lives in the story pack. */
export interface DecreeDef {
  id: string;
  criterion: DecreeCriterion;
  /** Points for each player it falls on; always 0 for TABLE. */
  points: number;
  /** AD-3: only in adult mode; it carries a non-alcoholic substitute. */
  adult: boolean;
}

export type AwardId = "MOST_STEPS" | "MOST_CHALLENGES" | "MOST_TRUTH_OR_DARE" | "MOST_DUELS";

export interface Content {
  /** Identifiers of the multiple-choice questions; their words are in the story pack. */
  questions: readonly string[];
  /** The questions of each topic a duel can be about. */
  duelTopics: Partial<Record<DuelChoice, readonly string[]>>;
  decrees: readonly DecreeDef[];
  truthOrDare: readonly TruthOrDareCard[];
  choices: readonly ChoiceCard[];
  /** In the order they sit on the wheel, starting at angle 0. */
  roulette: Record<Wheel, readonly RouletteSector[]>;
  challenges: readonly ChallengeDef[];
}

// ---------------------------------------------------------------------------
// Game
// ---------------------------------------------------------------------------

export type GameStatus = "PLAYING" | "FINISHED";
export type TurnPhase = "AWAITING_ROLL" | "AWAITING_ROUTE" | "EVENT";
export type PointSource = "SPACE" | "CENTER" | "TRUTH_OR_DARE" | "DUEL" | "ROULETTE" | "CHOICE" | "CHALLENGE" | "DECREE" | "AWARD";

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
  /** Round challenges in which nobody scored more than this player (SC-3). */
  challengesWon: number;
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

export interface MultipleChoiceQuestion {
  id: string;
  /** How the four options are shuffled for this asking; server only. */
  order: number[];
}

export type DuelQuestion = MultipleChoiceQuestion;

export interface DuelAnswer {
  /** The option chosen; null when the question ran out of time or the rival took it first. */
  value: number | null;
  /** The rival answered it right first, so this one never had to answer. */
  beaten?: boolean;
  /** Server-measured answering time. */
  ms: number;
}

/** CF-5: with stealing duels on, the player in turn first chooses who to duel. */
export interface DuelChoiceEvent {
  kind: "DUEL_CHOICE";
  /** Who may be chosen (DU-1 still holds: nobody automatic, not the same one twice in a row). */
  candidates: string[];
}

/** Questions on a topic, the sum-and-times kind, the stopwatch, or who drinks fastest (rooms with alcohol). */
export type DuelChoice = "GENERAL" | "HONDURAS" | "FUTBOL" | "CINE" | "MATH" | "CLOCK" | "CHUG";

/** The opponent is known; the player in turn says what they duel at. */
export interface DuelPickEvent {
  kind: "DUEL_PICK";
  opponentId: string;
  steal: boolean;
  choices: DuelChoice[];
}

export interface DuelEvent {
  kind: "DUEL";
  /** Absent in a duel without the menu: plain questions. */
  topic?: DuelChoice;
  /** CLOCK: who has started and stopped their own stopwatch. */
  clock?: { started: string[]; tapped: string[] };
  /** CHUG: who says who won, and who has said it. */
  chug?: { judges: string[]; voted: string[] };
  /** CF-5: the winner takes the points from the loser instead of the usual +3 and -1. */
  steal: boolean;
  opponentId: string;
  /** Which duelists have said they are ready. */
  ready: string[];
  /** Shown only to the two duelists (VI-3). */
  questions: DuelQuestion[];
  /** The question now open. */
  index: number;
  /** Server clock at which that question opens (the first one after a short "get ready"). */
  openedAt: number;
  /** How many questions each duelist has answered or let pass. */
  answered: Record<string, number>;
  /** Who took the question just closed; nobody when both missed it. */
  last: { index: number; winnerId: string | null } | null;
  secret: {
    keys: number[];
    answers: Record<string, DuelAnswer[]>;
    starts?: Record<string, number>;
    taps?: Record<string, number>;
    votes?: Record<string, string>;
  };
}

export interface RouletteEvent {
  kind: "ROULETTE";
  wheel: Wheel;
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

/** Adult mode, on a Choice space: take a shot for points, or send it to somebody else. */
export interface ShotEvent {
  kind: "SHOT";
  /** Who may be sent the shot. */
  candidates: string[];
}

export type TurnEvent = ShotEvent | TruthOrDareEvent | DuelPickEvent | DuelChoiceEvent | DuelEvent | RouletteEvent | ChoiceEvent;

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
      topic?: DuelChoice;
      /** CLOCK: how far each one stopped from the target; null when they never stopped. */
      offBy?: { player: number | null; opponent: number | null };
      turnSeq: number;
      playerId: string;
      opponentId: string | null;
      /** From the point of view of the player in turn. */
      outcome: "WON" | "LOST" | "DRAW" | "NO_OPPONENT";
      /** CF-5: the points went from the loser to the winner. */
      steal: boolean;
      correct: { player: number; opponent: number };
      ms: { player: number; opponent: number };
      points: { player: number; opponent: number };
    }
  | {
      kind: "SHOT";
      turnSeq: number;
      playerId: string;
      /** Who was sent the shot; null when the player took it, or did nothing. */
      targetId: string | null;
      automatic: boolean;
      points: number;
    }
  | {
      kind: "ROULETTE";
      wheel: Wheel;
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

// --- Round challenges (section 11) ------------------------------------------
//
// Like an event, a challenge keeps everything hidden under `secret`, and the
// whole object is dropped when it closes.

interface ChallengeBase {
  round: number;
  id: string;
  category: ChallengeCategory;
  promptId: string | null;
  /** RC-4: who takes part, fixed when it opens (automatic players do not). */
  participants: string[];
  format: ChallengeFormat;
  /** The two colours facing each other; null when it is everybody against everybody. */
  sides: Record<Color, string[]> | null;
  /** Server clock of the current wait; null while it waits for somebody to start it. */
  deadline: number | null;
}

export interface WriteVoteChallenge extends ChallengeBase {
  mechanic: "WRITE_VOTE";
  input: EntryInput;
  step: "SELFIE" | "WRITE" | "VOTE";
  /** Who has handed in a selfie and not taken it back. The pictures themselves live with the room, never here. */
  selfies: string[];
  /** PAINT and CAPTION: whose selfie each author works on; never their own. */
  subjects: Record<string, string>;
  /** Who has handed in an entry. */
  submitted: string[];
  /** The entries, anonymous and in a drawn order, once writing closes. */
  /** `subjectId`: whose selfie the entry is about. */
  entries: { entryId: number; text: string; hidden: boolean; subjectId?: string }[];
  voted: string[];
  secret: { texts: Record<string, string>; authors: Record<string, string>; votes: Record<string, number> };
}

export interface PickChallenge extends ChallengeBase {
  mechanic: "MATCH_PICK" | "LONELY_NUMBER" | "SAFE_RISKY";
  /** The values a player may send: 0 to options - 1, except the Lonely Number, which is 1 to options. */
  options: number;
  /** MATCH_PICK over players: the player each option stands for. */
  optionPlayers: string[] | null;
  picked: string[];
  secret: { picks: Record<string, number> };
}

export interface TimedTapChallenge extends ChallengeBase {
  mechanic: "TIMED_TAP";
  /** The clock starts here (after a short "get ready") and must be stopped at `targetMs`. */
  openedAt: number;
  targetMs: number;
  /** Who has started their own clock. */
  started: string[];
  tapped: string[];
  secret: { starts: Record<string, number>; taps: Record<string, number> };
}

export type QuizQuestion = ({ kind: "CHOICE" } & MultipleChoiceQuestion) | { kind: "TRUE_FALSE"; promptId: string };

export interface QuizChallenge extends ChallengeBase {
  mechanic: "QUIZ";
  questions: QuizQuestion[];
  index: number;
  openedAt: number;
  answered: Record<string, number>;
  secret: { keys: (number | boolean)[]; answers: Record<string, { value: number | boolean | null; ms: number }[]> };
}

export type Challenge = WriteVoteChallenge | PickChallenge | TimedTapChallenge | QuizChallenge;

/** What everybody may know about the last challenge once it has closed (RC-9). */
export interface ChallengeResult {
  round: number;
  /** null when no challenge could be played that round (RC-6). */
  id: string | null;
  mechanic: ChallengeMechanic | null;
  promptId: string | null;
  skipped: boolean;
  /** Points given, by player. */
  points: Record<string, number>;
  format?: ChallengeFormat;
  sides?: Record<Color, string[]>;
  /** With sides: the colour that won; null on a draw. */
  winner?: Color | null;
  /** With sides: the winner won because the other side was missing people (founder, 2026-12-19). */
  forfeit?: boolean;
  /** WRITE_VOTE: every entry with its author and its votes. */
  entries?: { playerId: string; text: string; votes: number; hidden: boolean; subjectId?: string }[];
  /** Pick challenges: what each player picked. */
  picks?: Record<string, number>;
  /** TIMED_TAP: how far from the target each player stopped, in milliseconds. */
  offBy?: Record<string, number>;
  /** QUIZ: right answers and total time of each player. */
  quiz?: Record<string, { correct: number; ms: number }>;
}

export interface Turn {
  /** 1-based, grows by one per turn for the whole game. */
  seq: number;
  round: number;
  playerId: string;
  phase: TurnPhase;
  /** Server clock, epoch milliseconds, of the current wait; null when it waits for the player as long as it takes. */
  deadline: number | null;
  /** The spaces walked so far in this turn. */
  path: number[];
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

/** What everybody may know about the last decree (AI-2). */
export interface DecreeResult {
  round: number;
  id: string;
  criterion: DecreeCriterion;
  adult: boolean;
  /** Who it fell on; empty for a TABLE decree, which the people in the room apply themselves. */
  targets: string[];
  /** Points really given, by player. */
  points: Record<string, number>;
  /** Decrees replaced by the host this round (AI-6). */
  replaced: number;
}

export interface GameResult {
  /** SC-3: in the order they are revealed. An award nobody earned is not in the list. */
  awards: { id: AwardId; winners: string[]; points: number }[];
  /** SC-4: several winners means the game is announced as a tie. */
  winners: string[];
  tie: boolean;
  scores: { playerId: string; score: number }[];
}

/** The last move that finished, so every screen can show the die, the walk and where it ended. */
export interface LastMove {
  turnSeq: number;
  playerId: string;
  die: number;
  path: number[];
  /** Points the landing itself gave or took (not those of an event it opened). */
  points: number;
  color: Color;
}

export interface Game {
  schema: 1;
  status: GameStatus;
  rounds: number;
  /** AD-1: set before the game; it can only be turned off during it (AD-6). */
  adultMode: boolean;
  /** CF-3 to CF-5: what the host chose when creating the game. */
  options: GameOptions;
  /** Current round, 1-based. */
  round: number;
  /** CF-2: fixed for the whole game. */
  order: string[];
  players: PlayerState[];
  turnIndex: number;
  /** The turn in play; null between rounds (while a challenge is open) and once the game is finished. */
  turn: Turn | null;
  /** RC-1: the challenge of the round that just ended, while it is open. */
  challenge: Challenge | null;
  lastChallenge: ChallengeResult | null;
  lastDecree: DecreeResult | null;
  usedDecrees: string[];
  /** RC-2: so none repeats until all have been played, nor two of a category in a row. */
  usedChallenges: string[];
  usedPrompts: Record<string, string[]>;
  /** False only in tests and in the simulation's what-if; the product always plays the challenges. */
  roundChallenges: boolean;
  /** Sequence of the current turn, or of the last one when finished. */
  turnSeq: number;
  /** Cards already drawn, so none repeats until its deck is used up (TD-1). Not a secret: they were shown. */
  usedCards: { TRUTH: string[]; DARE: string[]; CHOICE: string[] };
  lastEvent: EventResult | null;
  usedQuestions: string[];
  /** The challenge asked to open the first round, when it can be played. */
  openingChallenges: readonly string[];
  /** The player in turn picks what the duel is about. */
  duelMenu?: boolean;
  lastMove: LastMove | null;
  /** True: the game moves on by itself when a player takes too long. False (the default): it waits. */
  turnTimer: boolean;
  /** This round's colour of each player who has moved; emptied when the next round starts. */
  colors: Record<string, Color>;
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
  /** Simulation only: other podium and match values, to ask "what if the challenges paid this". */
  challengePoints?: { podium: readonly [number, number, number]; match: number };
  /**
   * Simulation only. When true, a transition works on the Game it is given
   * instead of on a copy, which makes playing thousands of games about ten
   * times faster. Never set it where the caller still needs the Game it
   * passed in: the default, a new Game every time, is what makes a command
   * that fails leave nothing behind.
   */
  inPlace?: boolean;
}

/** What the host chooses besides the rounds and adult mode (section 4). */
export interface GameOptions {
  /** CF-3: how daring the Truth or Dare cards may be, 1 (mild) to 3. */
  spice: 1 | 2 | 3;
  /** CF-4: whether the final awards are given. */
  finalAwards: boolean;
  /** CF-5: duels where the player chooses the opponent and the winner takes the loser's points. */
  stealDuels: boolean;
}

export interface GameInput {
  playerIds: readonly string[];
  rounds?: number;
  /** AD-1 */
  adultMode?: boolean;
  /** AD-3: ids of the players who prefer not to drink. */
  noAlcohol?: readonly string[];
  /** CF-3 to CF-5; defaults: spice 2, final awards on, stealing duels off. */
  spice?: number;
  finalAwards?: boolean;
  stealDuels?: boolean;
  /** Off by default: nobody is hurried to roll or choose, and a round's game waits to be started. */
  turnTimer?: boolean;
  openingChallenges?: readonly string[];
  duelMenu?: boolean;
  /** Tests and the simulation only: false plays without round challenges. */
  roundChallenges?: boolean;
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
