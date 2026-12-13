import { STANDARD_BOARD } from "./board";
import { STANDARD_CONTENT, normalizeAngle, sectorAt } from "./content";
import { duelKey } from "./events";
import {
  answerDuel,
  chooseOption,
  chooseRoute,
  chooseTruthOrDare,
  createGame,
  answerQuiz,
  chooseDuelOpponent,
  finishTruthOrDare,
  pickOption,
  roll,
  stopRoulette,
  takeShot,
  submitEntry,
  tapClock,
  voteEntry,
  voteTruthOrDare,
} from "./game";
import { CHALLENGE_MATCH_POINTS, CHALLENGE_PODIUM_POINTS } from "./rules";
import type { Board, Deps, Game, RouletteSector, Space } from "./types";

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
 * The interactive spaces are played for real, by simple bots (`Bots`) that
 * stand in for people: how often a dare is fulfilled, how well somebody
 * stops the wheel. The round challenges are played for real too, by
 * players with a fixed personal skill (`playChallenge`). Those assumptions
 * are the simulation's, not rules, and a rehearsal with people must check
 * them.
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
// Bots: how the people at the table are assumed to play the interactive spaces
// ---------------------------------------------------------------------------

export interface Bots {
  /** Truth or Dare: chance of passing, chance that it is really fulfilled, chance that a voter judges it right. */
  pass: number;
  fulfil: number;
  judge: number;
  /** Duel: chance of a right answer. */
  duelAccuracy: number;
  /** Roulette: how far from the intended moment the stop lands (standard deviation, milliseconds). */
  rouletteSigmaMs: number;
  /** Choice: chance of taking the risky option. */
  risky: number;
}

export const DEFAULT_BOTS: Bots = { pass: 0.05, fulfil: 0.85, judge: 0.9, duelAccuracy: 0.8, rouletteSigmaMs: 150, risky: 0.3 };

/**
 * What the careful route policy assumes an interactive space is worth to
 * whoever lands on it, with the bots above. A test checks these against
 * what the simulation measures.
 */
export const ASSUMED_VALUES = { TRUTH_OR_DARE: 2.0, DUEL: 0, ROULETTE: 3.0, ROULETTE_BAD: -1.2, CHOICE: 1.4 } as const;

/** Expected points of ending a move on a space. */
function spaceValue(space: Space): number {
  switch (space.kind) {
    case "POINTS":
    case "TRAP":
      return space.points;
    case "TRUTH_OR_DARE":
    case "DUEL":
    case "CHOICE":
      return ASSUMED_VALUES[space.kind];
    case "ROULETTE":
      return space.wheel === "BAD" ? ASSUMED_VALUES.ROULETTE_BAD : ASSUMED_VALUES.ROULETTE;
    default:
      return 0;
  }
}

/** The angle a player with that timing error should aim at: the sector centre worth most on average. */
export function rouletteTarget(sectors: readonly RouletteSector[], sigmaDegrees: number): number {
  let best = 0;
  let bestValue = -Infinity;
  let edge = 0;
  for (const sector of sectors) {
    const centre = edge + sector.width / 2;
    edge += sector.width;
    let value = 0;
    let weight = 0;
    for (let i = -24; i <= 24; i += 1) {
      const z = i / 8; // -3 to +3 standard deviations
      const w = Math.exp(-0.5 * z * z);
      value += w * sectorAt(sectors, centre + z * sigmaDegrees).points;
      weight += w;
    }
    if (value / weight > bestValue) {
      bestValue = value / weight;
      best = centre;
    }
  }
  return best;
}

/**
 * Plays the event that is open, with real commands, until it closes.
 * Returns the game and the clock after it.
 */
export function playEvent(
  game: Game,
  now: number,
  deps: Partial<Deps>,
  bots: Bots,
  rng: () => number
): { game: Game; now: number } {
  const seq = game.turn?.seq;
  const sectors = deps.content?.roulette ?? STANDARD_CONTENT.roulette;
  let g = game;
  let t = now;
  let fulfilled: boolean | null = null;
  let guard = 400;
  while (g.status === "PLAYING" && g.turn && g.turn.seq === seq && g.turn.phase === "EVENT" && g.turn.event && guard > 0) {
    guard -= 1;
    const event = g.turn.event;
    const actor = g.turn.playerId;
    if (event.kind === "TRUTH_OR_DARE") {
      if (event.step === "CHOOSE") {
        t += 800;
        g = chooseTruthOrDare(g, actor, seq as number, rng() < 0.5 ? "TRUTH" : "DARE", t, deps);
      } else if (event.step === "PERFORM") {
        t += 5000;
        const outcome = rng() < bots.pass ? "PASS" : "DONE";
        g = finishTruthOrDare(g, actor, seq as number, outcome, t, deps, { substitute: event.adult && rng() < 0.3 });
      } else {
        if (fulfilled === null) fulfilled = rng() < bots.fulfil;
        const voter = event.voters.find((id) => !event.voted.includes(id)) as string;
        t += 300;
        g = voteTruthOrDare(g, voter, seq as number, rng() < bots.judge ? fulfilled : !fulfilled, t, deps);
      }
    } else if (event.kind === "DUEL_CHOICE") {
      // go for whoever has most points to take
      const richest = [...event.candidates].sort((x, y) => (g.players.find((p) => p.id === y)?.score ?? 0) - (g.players.find((p) => p.id === x)?.score ?? 0))[0];
      t += 800;
      g = chooseDuelOpponent(g, actor, seq as number, richest, t, deps);
    } else if (event.kind === "DUEL") {
      const index = event.index;
      const key = duelKey(event.questions[index]);
      const base = Math.max(t, event.openedAt);
      const answers = [actor, event.opponentId]
        .map((id) => ({ id, at: base + 1500 + rng() * 6000, value: rng() < bots.duelAccuracy ? key : key + 1 }))
        .sort((x, y) => x.at - y.at);
      for (const answer of answers) {
        t = Math.max(t, answer.at);
        g = answerDuel(g, answer.id, seq as number, index, answer.value, t, deps);
      }
    } else if (event.kind === "SHOT") {
      t += 1500;
      g = takeShot(g, actor, seq as number, rng() < bots.risky || event.candidates.length === 0 ? null : event.candidates[0], t, deps);
    } else if (event.kind === "ROULETTE") {
      const sigmaDegrees = (event.speed * bots.rouletteSigmaMs) / 1000;
      const target = rouletteTarget(sectors[event.wheel], sigmaDegrees);
      const turnMs = (360 / event.speed) * 1000;
      let afterOpen = (normalizeAngle(target - event.startAngle) / event.speed) * 1000;
      while (event.openedAt + afterOpen < t + 400) afterOpen += turnMs;
      const claimed = event.openedAt + afterOpen + gaussian(rng) * bots.rouletteSigmaMs;
      t = Math.max(t, claimed + 60);
      g = stopRoulette(g, actor, seq as number, claimed, t, deps);
    } else {
      t += 1500;
      g = chooseOption(g, actor, seq as number, rng() < bots.risky ? 1 : 0, t, deps);
    }
  }
  return { game: g, now: t };
}

// ---------------------------------------------------------------------------
// Round challenges, played by players of different skill
// ---------------------------------------------------------------------------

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
}

export const DEFAULT_CHALLENGE_MODEL: ChallengeModel = { skillWeight: 1 };

/**
 * Plays the round challenge that is open, with real commands, until it
 * closes. Each player has a fixed personal skill (`skills`): the better
 * ones write entries that get more votes, stop the clock closer and answer
 * more questions right. Picks are a matter of reading the table, so they
 * are drawn without skill.
 */
export function playChallenge(
  game: Game,
  now: number,
  deps: Partial<Deps>,
  skills: Record<string, number>,
  rng: () => number,
  model: ChallengeModel = DEFAULT_CHALLENGE_MODEL
): { game: Game; now: number } {
  let g = game;
  let t = now;
  const round = g.challenge?.round;
  const skill = (id: string) => model.skillWeight * (skills[id] ?? 0);
  let guard = 400;
  while (g.status === "PLAYING" && g.challenge && g.challenge.round === round && guard > 0) {
    guard -= 1;
    const challenge = g.challenge;
    if (challenge.mechanic === "WRITE_VOTE") {
      if (challenge.step === "WRITE") {
        const next = challenge.participants.find((id) => !challenge.submitted.includes(id)) as string;
        t += 400;
        g = submitEntry(g, next, round as number, `entry of ${next}`, t, deps);
      } else {
        const voter = challenge.participants.find((id) => !challenge.voted.includes(id)) as string;
        // the voter likes an entry for its author's skill plus their own taste; never their own
        const liked = challenge.entries
          .filter((entry) => !entry.hidden && entry.text !== `entry of ${voter}`)
          .map((entry) => ({ entry, appeal: skill(entry.text.slice(9)) + gaussian(rng) }))
          .sort((x, y) => y.appeal - x.appeal)[0];
        t += 300;
        g = voteEntry(g, voter, round as number, liked.entry.entryId, t, deps);
      }
    } else if (challenge.mechanic === "MATCH_PICK" || challenge.mechanic === "LONELY_NUMBER" || challenge.mechanic === "SAFE_RISKY") {
      const picker = challenge.participants.find((id) => !challenge.picked.includes(id)) as string;
      let value: number;
      if (challenge.mechanic === "LONELY_NUMBER") value = 1 + Math.floor(rng() * rng() * challenge.options); // low numbers tempt
      else if (challenge.mechanic === "SAFE_RISKY") value = rng() < 0.3 ? 1 : 0;
      else value = rng() < 0.5 ? 0 : Math.floor(rng() * challenge.options); // one option is the obvious one
      t += 300;
      g = pickOption(g, picker, round as number, value, t, deps);
    } else if (challenge.mechanic === "TIMED_TAP") {
      const taps = challenge.participants
        .filter((id) => !challenge.tapped.includes(id))
        .map((id) => ({ id, at: challenge.openedAt + challenge.targetMs + gaussian(rng) * 350 * Math.exp(-0.5 * skill(id)) }))
        .sort((x, y) => x.at - y.at);
      for (const tap of taps) {
        const at = Math.max(tap.at, challenge.openedAt);
        t = Math.max(t, at + 60);
        g = tapClock(g, tap.id, round as number, at, t, deps);
      }
    } else if (challenge.mechanic === "QUIZ") {
      const index = challenge.index;
      const question = challenge.questions[index];
      const key = question.kind === "MATH" ? duelKey(question) : challenge.secret.keys[index];
      const base = Math.max(t, challenge.openedAt);
      const answers = challenge.participants
        .map((id) => {
          const right = rng() < 1 / (1 + Math.exp(-(0.8 + 0.9 * skill(id))));
          const value = right ? key : typeof key === "number" ? key + 1 : !key;
          return { id, at: base + 1200 + rng() * 4500, value };
        })
        .sort((x, y) => x.at - y.at);
      for (const answer of answers) {
        t = Math.max(t, answer.at);
        g = answerQuiz(g, answer.id, round as number, index, answer.value, t, deps);
      }
    }
  }
  return { game: g, now: t };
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
  /** How people are assumed to play the interactive spaces. */
  bots?: Bots;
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
  /** For each interactive space: how many moves ended on it and the points it gave, all seats together. */
  interactive: Record<InteractiveKind, { landings: number; points: number }>;
  /** The Roulette, wheel by wheel. */
  wheels: Record<"GOOD" | "BAD", { landings: number; points: number }>;
}

export type InteractiveKind = "TRUTH_OR_DARE" | "DUEL" | "ROULETTE" | "CHOICE";
const INTERACTIVE: readonly InteractiveKind[] = ["TRUTH_OR_DARE", "DUEL", "ROULETTE", "CHOICE"];

/** Plays one full game with the real engine. */
export function playGame(options: PlayOptions): PlayedGame {
  const rng = seededRng(options.seed);
  const policyRng = seededRng(options.seed ^ 0x9e3779b9);
  const skillRng = seededRng(options.seed ^ 0x51ed270b);
  const challengeRng = seededRng(options.seed ^ 0x2545f491);
  const botRng = seededRng(options.seed ^ 0x7f4a7c15);
  const bots = options.bots ?? DEFAULT_BOTS;
  const board = options.board ?? STANDARD_BOARD;
  const ids = options.policies.map((_, i) => `seat${i}`);
  const skills: Record<string, number> = {};
  for (const id of ids) skills[id] = gaussian(skillRng);
  const challenges = options.challenges === undefined ? RULE_CHALLENGE_VALUES : options.challenges;
  const deps: Partial<Deps> = {
    rng,
    board,
    inPlace: true, // this function owns the game it plays
    challengePoints: challenges ?? undefined,
  };
  let game = createGame({ playerIds: ids, rounds: options.rounds, roundChallenges: challenges !== null }, 0, deps);
  let now = 0;
  while (game.status === "PLAYING") {
    now += 1000;
    if (!game.turn) {
      const played = playChallenge(game, now, deps, skills, challengeRng, options.challengeModel);
      game = played.game;
      now = played.now;
      continue;
    }
    const turn = game.turn;
    const seat = Number(turn.playerId.slice(4));
    if (turn.phase === "AWAITING_ROLL") {
      game = roll(game, turn.playerId, turn.seq, now, deps);
    } else if (turn.phase === "AWAITING_ROUTE") {
      const player = game.players.find((p) => p.id === turn.playerId)!;
      const policy = POLICIES[options.policies[seat]];
      const fork = board.spaces[player.position];
      const choice = policy({ game, playerId: turn.playerId, board, fork, stepsLeft: turn.stepsLeft }, policyRng);
      game = chooseRoute(game, turn.playerId, turn.seq, turn.forksDecided, choice, now, deps);
    } else {
      const played = playEvent(game, now, deps, bots, botRng);
      game = played.game;
      now = played.now;
    }
  }
  const interactive = {} as PlayedGame["interactive"];
  for (const kind of INTERACTIVE) {
    interactive[kind] = {
      landings: game.players.reduce((sum, p) => sum + (p.stats.landed[kind] ?? 0), 0),
      points: game.players.reduce((sum, p) => sum + p.stats.pointsBySource[kind], 0),
    };
  }
  const wheels = { GOOD: { landings: 0, points: 0 }, BAD: { landings: 0, points: 0 } };
  for (const entry of game.ledger) {
    if (entry.source !== "ROULETTE" || entry.spaceId === null) continue;
    const wheel = wheels[board.spaces[entry.spaceId].wheel ?? "GOOD"];
    wheel.landings += 1;
    wheel.points += entry.applied;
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
    interactive,
    wheels,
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
  /**
   * Mean points an interactive space gave per move that ended on it. For
   * the Duel it counts both duelists, so it is the points the space puts
   * into the game, not what the player who landed can expect.
   */
  interactiveMeans: Record<InteractiveKind, number>;
  wheelMeans: Record<"GOOD" | "BAD", number>;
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
  bots?: Bots;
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
  const landings = { TRUTH_OR_DARE: 0, DUEL: 0, ROULETTE: 0, CHOICE: 0 };
  const eventPoints = { TRUTH_OR_DARE: 0, DUEL: 0, ROULETTE: 0, CHOICE: 0 };
  const wheels = { GOOD: { landings: 0, points: 0 }, BAD: { landings: 0, points: 0 } };
  const baseSeed = options.seed ?? 1;
  for (let g = 0; g < options.games; g += 1) {
    const played = playGame({
      policies: options.policies,
      rounds: options.rounds,
      seed: baseSeed * 100003 + g,
      board: options.board,
      challenges: options.challenges,
      challengeModel: options.challengeModel,
      bots: options.bots,
    });
    for (const kind of INTERACTIVE) {
      landings[kind] += played.interactive[kind].landings;
      eventPoints[kind] += played.interactive[kind].points;
    }
    for (const name of ["GOOD", "BAD"] as const) {
      wheels[name].landings += played.wheels[name].landings;
      wheels[name].points += played.wheels[name].points;
    }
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
    wheelMeans: {
      GOOD: wheels.GOOD.landings > 0 ? wheels.GOOD.points / wheels.GOOD.landings : 0,
      BAD: wheels.BAD.landings > 0 ? wheels.BAD.points / wheels.BAD.landings : 0,
    },
    interactiveMeans: {
      TRUTH_OR_DARE: landings.TRUTH_OR_DARE > 0 ? eventPoints.TRUTH_OR_DARE / landings.TRUTH_OR_DARE : 0,
      DUEL: landings.DUEL > 0 ? eventPoints.DUEL / landings.DUEL : 0,
      ROULETTE: landings.ROULETTE > 0 ? eventPoints.ROULETTE / landings.ROULETTE : 0,
      CHOICE: landings.CHOICE > 0 ? eventPoints.CHOICE / landings.CHOICE : 0,
    },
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
  const m = report.interactiveMeans;
  lines.push(
    `points per landing: Truth or Dare ${m.TRUTH_OR_DARE.toFixed(2)}, Roulette ${m.ROULETTE.toFixed(2)}, Choice ${m.CHOICE.toFixed(2)}, Duel ${m.DUEL.toFixed(2)} (both duelists together)`
  );
  return lines.join("\n");
}
