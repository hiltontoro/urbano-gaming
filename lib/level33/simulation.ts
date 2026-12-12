import { STANDARD_BOARD } from "./board";
import { chooseRoute, createGame, roll } from "./game";
import { CHALLENGE_MATCH_POINTS, CHALLENGE_PODIUM_POINTS } from "./rules";
import type { Board, Deps, Game, Space, SpaceKind } from "./types";

/**
 * Balance simulation (spec BD-6, BD-7, RC-3, SP-6).
 *
 * It plays whole games with the real engine and answers two questions
 * before any screen exists:
 *
 * 1. Routes: does a pure policy ("always take the routes", "never take
 *    them") out-earn the others, or does choosing well matter?
 * 2. What decides a game: the round challenges, as the founder wants, or
 *    whoever happens to land on the Center?
 *
 * Interactive spaces and round challenges do not exist in the engine yet.
 * `modelSpecialPoints` and `makeRoundPoints` give them an assumed effect so
 * the balance is not blind to them. Those assumptions are the simulation's,
 * not rules, and a rehearsal with people must check them.
 */

export function seededRng(seed: number): () => number {
  // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

// ---------------------------------------------------------------------------
// Assumed effects
// ---------------------------------------------------------------------------

/** Assumed effect of the interactive spaces (expected values in parentheses). */
export function modelSpecialPoints(kind: SpaceKind, rng: () => number): number {
  switch (kind) {
    case "TRUTH_OR_DARE":
      return rng() < 0.8 ? 3 : -3; // fulfilled 80% of the time (+1.8)
    case "DUEL":
      return rng() < 0.5 ? 3 : -1; // a coin flip (+1.0)
    case "ROULETTE": {
      const u = rng(); // sectors by width (+0.6)
      if (u < 0.1) return 5;
      if (u < 0.3) return 2;
      if (u < 0.5) return 1;
      if (u < 0.7) return 0;
      if (u < 0.9) return -1;
      return -3;
    }
    case "CHOICE":
      return 1; // the safe option
    default:
      return 0;
  }
}

/** Expected points of ending a move on a space, by the model above. */
function spaceValue(space: Space): number {
  switch (space.kind) {
    case "POINTS":
    case "TRAP":
      return space.points;
    case "TRUTH_OR_DARE":
      return 1.8;
    case "DUEL":
      return 1.0;
    case "ROULETTE":
      return 0.6;
    case "CHOICE":
      return 1;
    default:
      return 0;
  }
}

export interface ChallengeValues {
  /** Points for 1st, 2nd and 3rd of a podium challenge. */
  podium: readonly [number, number, number];
  /** Points for each winner of a "match" challenge. */
  match: number;
}

export const RULE_CHALLENGE_VALUES: ChallengeValues = {
  podium: CHALLENGE_PODIUM_POINTS,
  match: CHALLENGE_MATCH_POINTS,
};

export interface ChallengeModel {
  /** How much a result comes from the player rather than the moment (0 is pure luck). */
  skillWeight: number;
  /** Share of challenges scored by podium; the rest are "match" challenges. */
  podiumShare: number;
  /** Chance that a player is among the winners of a match challenge. */
  matchChance: number;
}

export const DEFAULT_CHALLENGE_MODEL: ChallengeModel = { skillWeight: 1, podiumShare: 0.6, matchChance: 0.5 };

/**
 * Assumed round challenges: one per round. A podium challenge ranks the
 * players by a fixed personal skill plus the luck of the moment; a match
 * challenge pays each player with a fixed chance. It draws from its own
 * random stream, so the dice of a game do not depend on these values.
 */
export function makeRoundPoints(
  values: ChallengeValues,
  skills: Record<string, number>,
  rng: () => number,
  model: ChallengeModel = DEFAULT_CHALLENGE_MODEL
): NonNullable<Deps["roundPoints"]> {
  return (game) => {
    const points: Record<string, number> = {};
    const ids = game.players.map((p) => p.id);
    if (ids.length < 3) return points; // most challenges need three players (RC-6)
    if (rng() < model.podiumShare) {
      const ranked = ids
        .map((id) => ({ id, performance: model.skillWeight * (skills[id] ?? 0) + gaussian(rng) }))
        .sort((a, b) => b.performance - a.performance);
      const places = ids.length <= 3 ? 2 : 3; // RC-3
      for (let i = 0; i < places; i += 1) points[ranked[i].id] = values.podium[i];
    } else {
      for (const id of ids) {
        if (rng() < model.matchChance) points[id] = values.match;
      }
    }
    return points;
  };
}

// ---------------------------------------------------------------------------
// Route policies
// ---------------------------------------------------------------------------

export interface RouteContext {
  game: Game;
  playerId: string;
  board: Board;
  fork: Space;
  stepsLeft: number;
}

export type RoutePolicy = (context: RouteContext, rng: () => number) => number;

function futureTurns(game: Game): number {
  return game.rounds - game.round;
}

interface Landing {
  /** Where the player stands afterwards (Start when the move ended on the Center). */
  position: number;
  /** Expected points of that landing. */
  value: number;
  landsOnCenter: boolean;
}

/** Where `steps` steps from `from` end, taking `firstChoice` at the first space and the default route after it. */
function land(board: Board, from: number, steps: number, firstChoice: number): Landing {
  let position = from;
  for (let i = 0; i < steps; i += 1) {
    const here = board.spaces[position];
    position = here.next[i === 0 ? Math.min(firstChoice, here.next.length - 1) : 0];
  }
  if (position === board.centerId) {
    return { position: board.startId, value: board.centerBonus, landsOnCenter: true };
  }
  return { position, value: spaceValue(board.spaces[position]), landsOnCenter: false };
}

/** Where this move ends if the player takes `choice` at the fork, and what that is worth right away. */
export function lookAhead(context: RouteContext, choice: number): Landing {
  return land(context.board, context.fork.id, context.stepsLeft, choice);
}

/** Expected points of the next roll from a position, staying on default routes. */
function nextRollValue(board: Board, position: number): number {
  let total = 0;
  for (let face = 1; face <= 6; face += 1) total += land(board, position, face, 0).value;
  return total / 6;
}

export const POLICIES: Record<string, RoutePolicy> = {
  /** Never leaves the ring. */
  RING: () => 0,
  /** Always takes a route. */
  ROUTE: () => 1,
  /** A coin flip at every fork. */
  COIN: (_context, rng) => (rng() < 0.5 ? 1 : 0),
  /** Takes a route when this roll lands on the Center, or while there is still a later turn to try. */
  SMART: (context) => (lookAhead(context, 1).landsOnCenter || futureTurns(context.game) >= 1 ? 1 : 0),
  /** Picks the option whose landing space is worth more right now. */
  LOOK: (context) => (lookAhead(context, 1).value > lookAhead(context, 0).value ? 1 : 0),
  /**
   * What a careful player does: compares, for each option, where this move
   * lands plus what the next roll from there is worth on average.
   */
  PRO: (context) => {
    const more = futureTurns(context.game) >= 1;
    const worth = (choice: number) => {
      const landing = lookAhead(context, choice);
      return landing.value + (more ? nextRollValue(context.board, landing.position) : 0);
    };
    return worth(1) > worth(0) ? 1 : 0;
  },
};

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------

export interface PlayOptions {
  policies: readonly string[];
  rounds: number;
  seed: number;
  board?: Board;
  modelSpecials?: boolean;
  /** Round challenge values; null plays without challenges. Defaults to the rules' values. */
  challenges?: ChallengeValues | null;
  challengeModel?: ChallengeModel;
}

export interface PlayedGame {
  /** By seat, in the order of `policies`. */
  scores: number[];
  challengePoints: number[];
  centerPoints: number[];
  centerHits: number[];
  centerPasses: number[];
  trapHits: number[];
  routesTaken: number[];
  winners: number[];
}

/** Plays one full game with the real engine. */
export function playGame(options: PlayOptions): PlayedGame {
  const rng = seededRng(options.seed);
  const policyRng = seededRng(options.seed ^ 0x9e3779b9);
  const skillRng = seededRng(options.seed ^ 0x51ed270b);
  const challengeRng = seededRng(options.seed ^ 0x2545f491);
  const board = options.board ?? STANDARD_BOARD;
  const ids = options.policies.map((_, i) => `seat${i}`);
  const skills: Record<string, number> = {};
  for (const id of ids) skills[id] = gaussian(skillRng);
  const challenges = options.challenges === undefined ? RULE_CHALLENGE_VALUES : options.challenges;
  const deps: Partial<Deps> = {
    rng,
    board,
    specialPoints: options.modelSpecials === false ? undefined : modelSpecialPoints,
    roundPoints: challenges ? makeRoundPoints(challenges, skills, challengeRng, options.challengeModel) : undefined,
  };
  let game = createGame({ playerIds: ids, rounds: options.rounds }, 0, deps);
  let now = 0;
  while (game.status === "PLAYING") {
    now += 1000;
    const turn = game.turn!;
    const seat = Number(turn.playerId.slice(4));
    if (turn.phase === "AWAITING_ROLL") {
      game = roll(game, turn.playerId, turn.seq, now, deps);
    } else {
      const player = game.players.find((p) => p.id === turn.playerId)!;
      const policy = POLICIES[options.policies[seat]];
      const fork = board.spaces[player.position];
      const choice = policy({ game, playerId: turn.playerId, board, fork, stepsLeft: turn.stepsLeft }, policyRng);
      game = chooseRoute(game, turn.playerId, turn.seq, turn.forksDecided, choice, now, deps);
    }
  }
  const bySeat = (id: string) => game.players.find((p) => p.id === id)!;
  return {
    scores: ids.map((id) => bySeat(id).score),
    challengePoints: ids.map((id) => bySeat(id).stats.pointsBySource.CHALLENGE),
    centerPoints: ids.map((id) => bySeat(id).stats.pointsBySource.CENTER),
    centerHits: ids.map((id) => bySeat(id).stats.centerVisits),
    centerPasses: ids.map((id) => bySeat(id).stats.centerPasses),
    trapHits: ids.map((id) => bySeat(id).stats.landed.TRAP ?? 0),
    routesTaken: ids.map((id) => bySeat(id).stats.forks.filter((f) => f.choice === 1).length),
    winners: game.result!.winners.map((id) => Number(id.slice(4))),
  };
}

export interface PolicyReport {
  policy: string;
  /** Share of games won; a tie splits the win. */
  winShare: number;
  meanScore: number;
  /** Points that did not come from round challenges. */
  meanBoardPoints: number;
  meanChallengePoints: number;
  meanCenterHits: number;
  meanTrapHits: number;
  meanRoutesTaken: number;
}

export interface TournamentReport {
  games: number;
  rounds: number;
  seats: number;
  fairShare: number;
  perPolicy: PolicyReport[];
  /** Share of all points that came from round challenges, and from the Center. */
  challengeShare: number;
  centerShare: number;
  /** How often the player who scored most in the challenges won the game (a tie splits). */
  topChallengerWins: number;
  /** Win rate of players who landed on the Center at least once, and of those who never did. */
  hitterWinRate: number;
  nonHitterWinRate: number;
  /** Share of players who landed on the Center at least once in a game. */
  hitterShare: number;
  /** The same three figures for players who landed on a trap at least once. */
  trappedShare: number;
  trappedWinRate: number;
  untrappedWinRate: number;
}

/** Plays `games` games of one lineup. Seats need no rotation: the engine shuffles the order. */
export function runTournament(options: {
  policies: readonly string[];
  games: number;
  rounds: number;
  seed?: number;
  board?: Board;
  challenges?: ChallengeValues | null;
  challengeModel?: ChallengeModel;
}): TournamentReport {
  const n = options.policies.length;
  const zeros = () => new Array<number>(n).fill(0);
  const wins = zeros();
  const score = zeros();
  const challenge = zeros();
  const hits = zeros();
  const traps = zeros();
  const routes = zeros();
  let allPoints = 0;
  let allChallenge = 0;
  let allCenter = 0;
  let topChallengerWins = 0;
  let hitterSeats = 0;
  let hitterWins = 0;
  let otherSeats = 0;
  let otherWins = 0;
  let trappedSeats = 0;
  let trappedWins = 0;
  let untrappedSeats = 0;
  let untrappedWins = 0;
  const baseSeed = options.seed ?? 1;
  for (let g = 0; g < options.games; g += 1) {
    const played = playGame({
      policies: options.policies,
      rounds: options.rounds,
      seed: baseSeed * 100003 + g,
      board: options.board,
      challenges: options.challenges,
      challengeModel: options.challengeModel,
    });
    const share = 1 / played.winners.length;
    const topChallenge = Math.max(...played.challengePoints);
    for (const seat of played.winners) {
      wins[seat] += share;
      if (topChallenge > 0 && played.challengePoints[seat] === topChallenge) topChallengerWins += share;
    }
    for (let seat = 0; seat < n; seat += 1) {
      score[seat] += played.scores[seat];
      challenge[seat] += played.challengePoints[seat];
      hits[seat] += played.centerHits[seat];
      traps[seat] += played.trapHits[seat];
      routes[seat] += played.routesTaken[seat];
      allPoints += played.scores[seat];
      allChallenge += played.challengePoints[seat];
      allCenter += played.centerPoints[seat];
      const won = played.winners.includes(seat) ? share : 0;
      if (played.centerHits[seat] > 0) {
        hitterSeats += 1;
        hitterWins += won;
      } else {
        otherSeats += 1;
        otherWins += won;
      }
      if (played.trapHits[seat] > 0) {
        trappedSeats += 1;
        trappedWins += won;
      } else {
        untrappedSeats += 1;
        untrappedWins += won;
      }
    }
  }
  return {
    games: options.games,
    rounds: options.rounds,
    seats: n,
    fairShare: 1 / n,
    perPolicy: options.policies.map((policy, seat) => ({
      policy,
      winShare: wins[seat] / options.games,
      meanScore: score[seat] / options.games,
      meanBoardPoints: (score[seat] - challenge[seat]) / options.games,
      meanChallengePoints: challenge[seat] / options.games,
      meanCenterHits: hits[seat] / options.games,
      meanTrapHits: traps[seat] / options.games,
      meanRoutesTaken: routes[seat] / options.games,
    })),
    challengeShare: allPoints > 0 ? allChallenge / allPoints : 0,
    centerShare: allPoints > 0 ? allCenter / allPoints : 0,
    topChallengerWins: topChallengerWins / options.games,
    hitterWinRate: hitterSeats > 0 ? hitterWins / hitterSeats : 0,
    nonHitterWinRate: otherSeats > 0 ? otherWins / otherSeats : 0,
    hitterShare: hitterSeats / (hitterSeats + otherSeats),
    trappedShare: trappedSeats / (trappedSeats + untrappedSeats),
    trappedWinRate: trappedSeats > 0 ? trappedWins / trappedSeats : 0,
    untrappedWinRate: untrappedSeats > 0 ? untrappedWins / untrappedSeats : 0,
  };
}

/** Share of wins of every seat that plays `policy`. */
export function policyShare(report: TournamentReport, policy: string): number {
  return report.perPolicy.filter((p) => p.policy === policy).reduce((sum, p) => sum + p.winShare, 0);
}

/** Mean of a per-seat figure over the seats that play `policy`. */
export function policyMean(report: TournamentReport, policy: string, field: keyof Omit<PolicyReport, "policy">): number {
  const seats = report.perPolicy.filter((p) => p.policy === policy);
  return seats.reduce((sum, p) => sum + p[field], 0) / Math.max(1, seats.length);
}

export function formatReport(label: string, report: TournamentReport): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const lines = [
    `${label}  (${report.games} games, ${report.rounds} rounds, ${report.seats} players, fair share ${pct(report.fairShare)})`,
    "policy   win%    total   board  challenges  center hits  trap hits  routes",
  ];
  for (const p of report.perPolicy) {
    lines.push(
      `${p.policy.padEnd(8)} ${(p.winShare * 100).toFixed(1).padStart(5)}  ${p.meanScore.toFixed(1).padStart(6)}  ${p.meanBoardPoints.toFixed(1).padStart(6)}  ${p.meanChallengePoints.toFixed(1).padStart(10)}  ${p.meanCenterHits.toFixed(2).padStart(11)}  ${p.meanTrapHits.toFixed(2).padStart(9)}  ${p.meanRoutesTaken.toFixed(2).padStart(6)}`
    );
  }
  lines.push(
    `points from challenges ${pct(report.challengeShare)}, from the Center ${pct(report.centerShare)}; ` +
      `the best at the challenges wins ${pct(report.topChallengerWins)}; ` +
      `landed on the Center: ${pct(report.hitterShare)} of players, who win ${pct(report.hitterWinRate)} (the rest ${pct(report.nonHitterWinRate)}); ` +
      `landed on a trap: ${pct(report.trappedShare)} of players, who win ${pct(report.trappedWinRate)} (the rest ${pct(report.untrappedWinRate)})`
  );
  return lines.join("\n");
}
