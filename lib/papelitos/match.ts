import { randomInt, randomUUID } from "crypto";
import { cleanDisplayName, cleanSlipText, cleanTeamName, cleanTopic, slipKey } from "./text";
import {
  DEFAULT_CAPACITY,
  DEFAULT_SLIPS_PER_PLAYER,
  DEFAULT_TURN_SECONDS,
  MAX_PLAYERS,
  MAX_SLIPS_PER_PLAYER,
  MAX_TURN_SECONDS,
  MIN_PLAYERS,
  MIN_SLIPS_PER_PLAYER,
  MIN_TEAMS,
  MIN_TEAM_SIZE,
  MIN_TURN_SECONDS,
  PapelitosError,
  ROUND_COUNT,
  TURN_GRACE_MS,
} from "./types";
import type {
  Deps,
  Mark,
  MarkKind,
  Match,
  MatchConfig,
  MatchConfigInput,
  MatchSlip,
  MatchTeam,
  RoundNumber,
  TeamScore,
  Turn,
  TurnEndReason,
} from "./types";

/**
 * URBANO Papelitos rules engine (Product/Papelitos_Minigame.md).
 *
 * Every exported transition takes the current Match and returns a new
 * Match; the input is never mutated. Time (`now`, epoch milliseconds,
 * server clock) and randomness (`deps`) are always injected.
 *
 * Expiry is derived, not scheduled: a RUNNING turn whose `endsAt` has
 * passed is moved to REVIEW(TIME) the next time any transition (or
 * `tick`) sees it. A persistence layer must therefore save the Match
 * returned by whichever transition ran, including a plain `tick`.
 *
 * Replays: Start, Guessed, Foul, Done and Skip carry the identity of
 * what they act on (turn sequence or slip id), so a double tap or a
 * retried request returns the state unchanged instead of acting twice.
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function defaultDeps(): Deps {
  return {
    rng: () => randomInt(0, 2 ** 32) / 2 ** 32,
    newId: () => randomUUID(),
  };
}

function withDeps(deps?: Partial<Deps>): Deps {
  return { ...defaultDeps(), ...deps };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function pick<T>(items: readonly T[], rng: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))];
}

function requireInt(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new PapelitosError("INVALID_CONFIG", `${label} must be an integer from ${min} to ${max}`);
  }
  return value;
}

export function isPlayer(match: Match, memberId: string): boolean {
  return match.players.some((p) => p.memberId === memberId);
}

/** A host who is not a player in this match (VI-3, RT-7). */
export function isReferee(match: Match): boolean {
  return !isPlayer(match, match.hostMemberId);
}

function requireHost(match: Match, actorId: string): void {
  if (actorId !== match.hostMemberId) {
    throw new PapelitosError("NOT_HOST");
  }
}

function requireSetup(match: Match): void {
  if (match.status !== "SETUP") {
    throw new PapelitosError("NOT_IN_SETUP");
  }
}

function requirePlayingTurn(match: Match): Turn {
  if (match.status !== "PLAYING" || !match.turn) {
    throw new PapelitosError("NOT_PLAYING");
  }
  return match.turn;
}

/**
 * What a command acts on must actually be named. A missing slip id would
 * otherwise equal the "no slip" of a finished turn and score a point out of
 * nothing, and a missing turn number would compare as neither older nor newer.
 */
function requireSlipId(slipId: unknown): asserts slipId is string {
  if (typeof slipId !== "string" || slipId.length === 0) {
    throw new PapelitosError("STALE_SLIP");
  }
}

function requireTurnSeq(turnSeq: unknown): void {
  if (!Number.isInteger(turnSeq)) {
    throw new PapelitosError("STALE_TURN");
  }
}

// ---------------------------------------------------------------------------
// Configuration and setup
// ---------------------------------------------------------------------------

export function resolveConfig(input: MatchConfigInput = {}): MatchConfig {
  return {
    capacity: requireInt(input.capacity ?? DEFAULT_CAPACITY, MIN_PLAYERS, MAX_PLAYERS, "capacity"),
    slipsPerPlayer: requireInt(
      input.slipsPerPlayer ?? DEFAULT_SLIPS_PER_PLAYER,
      MIN_SLIPS_PER_PLAYER,
      MAX_SLIPS_PER_PLAYER,
      "slipsPerPlayer"
    ),
    topic: cleanTopic(input.topic),
    turnSeconds: requireInt(
      input.turnSeconds ?? DEFAULT_TURN_SECONDS,
      MIN_TURN_SECONDS,
      MAX_TURN_SECONDS,
      "turnSeconds"
    ),
  };
}

export function createMatch(input: {
  id: string;
  roomId: string;
  host: { memberId: string; displayName: string };
  /** Whether the host is also a player (default yes). */
  hostPlays?: boolean;
  config?: MatchConfigInput;
  now: number;
}): Match {
  const hostName = cleanDisplayName(input.host.displayName);
  const hostPlays = input.hostPlays ?? true;
  return {
    id: input.id,
    roomId: input.roomId,
    status: "SETUP",
    hostMemberId: input.host.memberId,
    config: resolveConfig(input.config),
    players: hostPlays ? [{ memberId: input.host.memberId, displayName: hostName }] : [],
    submissions: {},
    teams: [],
    slips: [],
    round: null,
    turn: null,
    marks: [],
    createdAt: input.now,
    startedAt: null,
    finishedAt: null,
  };
}

/**
 * Changes settings while the match is in setup. Changing the slip count
 * discards slips already written, since they no longer fit.
 */
export function updateConfig(match: Match, actorId: string, input: MatchConfigInput): Match {
  const m = clone(match);
  requireHost(m, actorId);
  requireSetup(m);
  const next = resolveConfig({ ...m.config, ...input });
  if (next.capacity < m.players.length) {
    throw new PapelitosError("INVALID_CONFIG", "capacity is below the current number of players");
  }
  if (next.slipsPerPlayer !== m.config.slipsPerPlayer) {
    m.submissions = {};
  }
  m.config = next;
  return m;
}

/** Adds a player in setup. Idempotent for a member who is already in. */
export function addPlayer(
  match: Match,
  member: { memberId: string; displayName: string }
): Match {
  const m = clone(match);
  requireSetup(m);
  if (isPlayer(m, member.memberId)) {
    return m;
  }
  if (m.players.length >= m.config.capacity) {
    throw new PapelitosError("MATCH_FULL");
  }
  m.players.push({ memberId: member.memberId, displayName: cleanDisplayName(member.displayName) });
  m.teams = []; // MC-2
  return m;
}

/** Removes a player in setup: the host removes anyone, a player removes themself. */
export function removePlayer(match: Match, actorId: string, memberId: string): Match {
  const m = clone(match);
  requireSetup(m);
  if (actorId !== m.hostMemberId && actorId !== memberId) {
    throw new PapelitosError("NOT_HOST");
  }
  if (!isPlayer(m, memberId)) {
    throw new PapelitosError("NOT_A_PLAYER");
  }
  m.players = m.players.filter((p) => p.memberId !== memberId);
  delete m.submissions[memberId];
  m.teams = []; // MC-2
  return m;
}

/**
 * Stores one player's slips (SL-1, SL-2). Replaces any earlier submission
 * from the same player until the match starts.
 */
export function submitSlips(match: Match, memberId: string, texts: unknown): Match {
  const m = clone(match);
  requireSetup(m);
  if (!isPlayer(m, memberId)) {
    throw new PapelitosError("NOT_A_PLAYER");
  }
  if (!Array.isArray(texts) || texts.length !== m.config.slipsPerPlayer) {
    throw new PapelitosError("WRONG_SLIP_COUNT", `expected ${m.config.slipsPerPlayer}`);
  }
  const cleaned = texts.map((t) => cleanSlipText(t));
  const keys = new Set<string>();
  for (const text of cleaned) {
    const key = slipKey(text);
    if (keys.has(key)) {
      throw new PapelitosError("DUPLICATE_OWN_SLIP");
    }
    keys.add(key);
  }
  m.submissions[memberId] = cleaned;
  return m;
}

/**
 * PR-6: a seat moved to a new device with a code the host showed. What that
 * player had written is erased rather than shown to whoever claimed the code
 * (VI-2), and they write it again. They stay in the match and in their team.
 */
export function forgetSlips(match: Match, memberId: string): Match {
  const m = clone(match);
  requireSetup(m);
  delete m.submissions[memberId];
  return m;
}

export function assignTeamsRandom(
  match: Match,
  actorId: string,
  input: { teamCount: number },
  deps?: Partial<Deps>
): Match {
  const { rng } = withDeps(deps);
  const m = clone(match);
  requireHost(m, actorId);
  requireSetup(m);
  const playerCount = m.players.length;
  if (playerCount < MIN_PLAYERS) {
    throw new PapelitosError("NOT_ENOUGH_PLAYERS");
  }
  const maxTeams = Math.floor(playerCount / MIN_TEAM_SIZE);
  const teamCount = input.teamCount;
  if (!Number.isInteger(teamCount) || teamCount < MIN_TEAMS || teamCount > maxTeams) {
    throw new PapelitosError("INVALID_TEAMS", `team count must be from ${MIN_TEAMS} to ${maxTeams}`);
  }
  const teams: MatchTeam[] = Array.from({ length: teamCount }, (_, index) => ({
    index,
    name: null,
    memberIds: [],
    cursor: 0,
  }));
  shuffle(
    m.players.map((p) => p.memberId),
    rng
  ).forEach((memberId, k) => {
    teams[k % teamCount].memberIds.push(memberId); // sizes differ by at most one
  });
  m.teams = teams;
  return m;
}

export function assignTeamsManual(
  match: Match,
  actorId: string,
  input: { teams: Array<{ name?: string | null; memberIds: string[] }> }
): Match {
  const m = clone(match);
  requireHost(m, actorId);
  requireSetup(m);
  if (!Array.isArray(input.teams) || input.teams.length < MIN_TEAMS) {
    throw new PapelitosError("INVALID_TEAMS", `at least ${MIN_TEAMS} teams`);
  }
  const seen = new Set<string>();
  const teams: MatchTeam[] = input.teams.map((team, index) => {
    if (!team || !Array.isArray(team.memberIds) || team.memberIds.length < MIN_TEAM_SIZE) {
      throw new PapelitosError("INVALID_TEAMS", `team ${index + 1} needs at least ${MIN_TEAM_SIZE} players`);
    }
    for (const memberId of team.memberIds) {
      if (!isPlayer(m, memberId)) {
        throw new PapelitosError("INVALID_TEAMS", "unknown player");
      }
      if (seen.has(memberId)) {
        throw new PapelitosError("INVALID_TEAMS", "player in two teams");
      }
      seen.add(memberId);
    }
    return { index, name: cleanTeamName(team.name), memberIds: team.memberIds.slice(), cursor: 0 };
  });
  if (seen.size !== m.players.length) {
    throw new PapelitosError("INVALID_TEAMS", "every player needs a team");
  }
  m.teams = teams;
  return m;
}

/**
 * Starts the match: merges exactly-equal slips (SL-4), picks the first
 * team at random (TM-5), and opens round 1 waiting for its first player.
 */
export function startMatch(
  match: Match,
  actorId: string,
  now: number,
  deps?: Partial<Deps>
): Match {
  const { rng, newId } = withDeps(deps);
  const m = clone(match);
  requireHost(m, actorId);
  requireSetup(m);
  if (m.players.length < MIN_PLAYERS) {
    throw new PapelitosError("NOT_ENOUGH_PLAYERS");
  }
  if (m.teams.length === 0) {
    throw new PapelitosError("TEAMS_NOT_SET");
  }
  for (const player of m.players) {
    const written = m.submissions[player.memberId];
    if (!written || written.length !== m.config.slipsPerPlayer) {
      throw new PapelitosError("SLIPS_MISSING", player.displayName);
    }
  }

  const byKey = new Map<string, MatchSlip>();
  for (const player of m.players) {
    for (const text of m.submissions[player.memberId]) {
      const key = slipKey(text);
      if (!byKey.has(key)) {
        byKey.set(key, { id: newId(), text });
      }
    }
  }
  // Shuffled so that the stored order says nothing about who wrote what (SL-5).
  m.slips = shuffle(Array.from(byKey.values()), rng);
  m.submissions = {}; // SL-5: authorship is gone from here on
  m.status = "PLAYING";
  m.round = 1;
  m.startedAt = now;
  m.turn = createTurn(m, Math.min(m.teams.length - 1, Math.floor(rng() * m.teams.length)), 1);
  return m;
}

export function cancelMatch(match: Match, actorId: string, now: number): Match {
  const m = clone(match);
  requireHost(m, actorId);
  if (m.status === "CANCELLED") {
    return m;
  }
  if (m.status !== "SETUP" && m.status !== "PLAYING") {
    throw new PapelitosError("NOT_PLAYING");
  }
  m.status = "CANCELLED";
  m.finishedAt = now;
  m.turn = null;
  m.slips = []; // SL-6
  m.submissions = {};
  return m;
}

/** Hands the host role to another member (PR-4). */
export function transferMatchHost(match: Match, actorId: string, newHostMemberId: string): Match {
  const m = clone(match);
  requireHost(m, actorId);
  if (m.status !== "SETUP" && m.status !== "PLAYING") {
    throw new PapelitosError("NOT_PLAYING");
  }
  if (typeof newHostMemberId !== "string" || newHostMemberId.length === 0) {
    throw new PapelitosError("NOT_HOST");
  }
  m.hostMemberId = newHostMemberId;
  return m;
}

// ---------------------------------------------------------------------------
// Jar and score (derived)
// ---------------------------------------------------------------------------

function guessedSlipIds(match: Match, round: RoundNumber): Set<string> {
  const guessed = new Set<string>();
  for (const mark of match.marks) {
    if (mark.round === round && mark.kind === "GUESSED" && !mark.undone) {
      guessed.add(mark.slipId);
    }
  }
  return guessed;
}

/** The jar: slips of the current round that are not yet guessed (RT-2). */
export function remainingSlipIds(match: Match): string[] {
  if (match.round === null) return [];
  const guessed = guessedSlipIds(match, match.round);
  return match.slips.filter((s) => !guessed.has(s.id)).map((s) => s.id);
}

export function scoreboard(match: Match): TeamScore[] {
  return match.teams.map((team) => {
    const byRound: [number, number, number] = [0, 0, 0];
    for (const mark of match.marks) {
      if (mark.teamIndex === team.index && mark.kind === "GUESSED" && !mark.undone) {
        byRound[mark.round - 1] += 1;
      }
    }
    return { teamIndex: team.index, name: team.name, byRound, total: byRound[0] + byRound[1] + byRound[2] };
  });
}

/** The teams with the highest total, once finished; more than one of them is a tie (SC-3). */
export function winningTeamIndexes(match: Match): number[] {
  if (match.status !== "FINISHED") return [];
  const scores = scoreboard(match);
  const best = Math.max(...scores.map((s) => s.total));
  return scores.filter((s) => s.total === best).map((s) => s.teamIndex);
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

function createTurn(match: Match, teamIndex: number, seq: number): Turn {
  const team = match.teams[teamIndex];
  const playerId = team.memberIds[team.cursor % team.memberIds.length];
  team.cursor = (team.cursor + 1) % team.memberIds.length;
  return {
    seq,
    round: match.round as RoundNumber,
    teamIndex,
    playerId,
    phase: "READY",
    startedAt: null,
    endsAt: null,
    currentSlipId: null,
    reservedNextSlipId: null,
    endReason: null,
  };
}

function expireIfDue(match: Match, now: number): void {
  const turn = match.turn;
  if (
    match.status === "PLAYING" &&
    turn &&
    turn.phase === "RUNNING" &&
    turn.endsAt !== null &&
    now >= turn.endsAt
  ) {
    turn.phase = "REVIEW";
    turn.endReason = "TIME";
    turn.reservedNextSlipId = null;
    // currentSlipId is kept: a Guessed press inside the grace window still counts (RT-8).
  }
}

function prepare(match: Match, now: number): Match {
  const m = clone(match);
  expireIfDue(m, now);
  return m;
}

/** Materializes an expired timer; call it before saving a read. */
export function tick(match: Match, now: number): Match {
  return prepare(match, now);
}

function endTurn(turn: Turn, reason: TurnEndReason): void {
  turn.phase = "REVIEW";
  turn.endReason = reason;
  turn.currentSlipId = null;
  turn.reservedNextSlipId = null;
}

function addMark(match: Match, turn: Turn, slipId: string, kind: MarkKind): Mark {
  const mark: Mark = {
    n: match.marks.length + 1,
    turnSeq: turn.seq,
    round: turn.round,
    teamIndex: turn.teamIndex,
    slipId,
    kind,
    undone: false,
  };
  match.marks.push(mark);
  return mark;
}

function turnMarks(match: Match, turn: Turn): Mark[] {
  return match.marks.filter((mark) => mark.turnSeq === turn.seq);
}

/** RT-4: the active player starts their own turn; the timer is the server's. */
export function startTurn(
  match: Match,
  actorId: string,
  turnSeq: number,
  now: number,
  deps?: Partial<Deps>
): Match {
  const { rng } = withDeps(deps);
  const m = prepare(match, now);
  const turn = requirePlayingTurn(m);
  if (turnSeq !== turn.seq) {
    throw new PapelitosError("STALE_TURN");
  }
  if (actorId !== turn.playerId) {
    throw new PapelitosError("NOT_YOUR_TURN");
  }
  if (turn.phase !== "READY") {
    return m; // replay of Start
  }
  const remaining = remainingSlipIds(m);
  if (remaining.length === 0) {
    throw new PapelitosError("WRONG_PHASE", "the jar is empty");
  }
  turn.phase = "RUNNING";
  turn.startedAt = now;
  turn.endsAt = now + m.config.turnSeconds * 1000;
  turn.currentSlipId = pick(remaining, rng);
  return m;
}

/** RT-5, RT-8, RT-9. */
export function markGuessed(
  match: Match,
  actorId: string,
  slipId: string,
  now: number,
  deps?: Partial<Deps>
): Match {
  const { rng } = withDeps(deps);
  requireSlipId(slipId);
  const m = prepare(match, now);
  const turn = requirePlayingTurn(m);
  if (actorId !== turn.playerId) {
    throw new PapelitosError("NOT_YOUR_TURN");
  }
  if (turn.phase === "READY") {
    throw new PapelitosError("WRONG_PHASE");
  }
  if (turn.currentSlipId !== slipId) {
    const alreadyGuessed = turnMarks(m, turn).some(
      (mark) => mark.slipId === slipId && mark.kind === "GUESSED" && !mark.undone
    );
    if (alreadyGuessed) {
      return m; // replay of Guessed
    }
    throw new PapelitosError("STALE_SLIP");
  }

  const inGrace =
    turn.phase === "REVIEW" &&
    turn.endReason === "TIME" &&
    turn.endsAt !== null &&
    now <= turn.endsAt + TURN_GRACE_MS;
  if (turn.phase !== "RUNNING" && !inGrace) {
    throw new PapelitosError("WRONG_PHASE", "time is up");
  }

  addMark(m, turn, slipId, "GUESSED");

  if (turn.phase === "REVIEW") {
    turn.currentSlipId = null; // late press inside the grace window; the turn is already over
    return m;
  }

  dealNext(m, turn, rng);
  return m;
}

/**
 * Deals the next slip of a running turn after a Guessed or a Foul.
 *  - An empty jar ends the turn (RT-9).
 *  - A slip already dealt before an undo comes back first (RT-10), so
 *    undo can never reshuffle what comes next.
 *  - A slip fouled earlier in this same turn is never dealt again in it
 *    (RT-7); if only such slips remain, the turn ends.
 */
function dealNext(match: Match, turn: Turn, rng: () => number): void {
  const remaining = remainingSlipIds(match);
  if (remaining.length === 0) {
    endTurn(turn, "JAR_EMPTY");
    return;
  }
  const fouledThisTurn = new Set(
    turnMarks(match, turn)
      .filter((mark) => mark.kind === "FOULED")
      .map((mark) => mark.slipId)
  );
  const reserved = turn.reservedNextSlipId;
  turn.reservedNextSlipId = null;
  if (reserved && remaining.includes(reserved) && !fouledThisTurn.has(reserved)) {
    turn.currentSlipId = reserved;
    return;
  }
  const dealable = remaining.filter((id) => !fouledThisTurn.has(id));
  if (dealable.length === 0) {
    endTurn(turn, "FOUL");
    return;
  }
  turn.currentSlipId = pick(dealable, rng);
}

/**
 * RT-7 (founder decision, December 5, 2026). A foul scores nothing and the
 * fouled slip goes back to the same round's jar; the turn keeps running
 * with another slip. The cost of a foul is that the slip can come up for
 * the other team, who have just heard the word. This is the only place
 * that encodes it.
 */
function applyFoulConsequence(match: Match, turn: Turn, rng: () => number): void {
  dealNext(match, turn, rng);
}

export function markFoul(
  match: Match,
  actorId: string,
  slipId: string,
  now: number,
  deps?: Partial<Deps>
): Match {
  const { rng } = withDeps(deps);
  requireSlipId(slipId);
  const m = prepare(match, now);
  const turn = requirePlayingTurn(m);
  const mayCallFoul = actorId === turn.playerId || (actorId === m.hostMemberId && isReferee(m));
  if (!mayCallFoul) {
    throw new PapelitosError("NOT_YOUR_TURN");
  }
  if (turn.currentSlipId !== slipId) {
    const alreadyFouled = turnMarks(m, turn).some(
      (mark) => mark.slipId === slipId && mark.kind === "FOULED"
    );
    if (alreadyFouled) {
      return m; // replay of Foul
    }
  }
  if (turn.phase !== "RUNNING") {
    throw new PapelitosError("WRONG_PHASE");
  }
  if (turn.currentSlipId !== slipId) {
    throw new PapelitosError("STALE_SLIP");
  }
  addMark(m, turn, slipId, "FOULED");
  applyFoulConsequence(m, turn, rng);
  return m;
}

/** RT-10, RT-11: only the most recent Guessed press can be undone. */
export function undoLastGuess(match: Match, actorId: string, now: number): Match {
  const m = prepare(match, now);
  const turn = requirePlayingTurn(m);
  if (actorId !== turn.playerId) {
    throw new PapelitosError("NOT_YOUR_TURN");
  }
  const marks = turnMarks(m, turn);
  const last = marks[marks.length - 1];
  if (turn.phase === "READY" || !last || last.kind !== "GUESSED" || last.undone) {
    throw new PapelitosError("NOTHING_TO_UNDO");
  }
  last.undone = true;

  if (turn.phase === "RUNNING") {
    turn.reservedNextSlipId = turn.currentSlipId;
    turn.currentSlipId = last.slipId;
    return m;
  }

  // REVIEW: the slip is back in the jar; if undoing reopens a turn that
  // ended early (jar emptied, or only slips fouled in this turn were left)
  // and time remains, the turn resumes.
  const endedEarly = turn.endReason === "JAR_EMPTY" || turn.endReason === "FOUL";
  if (endedEarly && turn.endsAt !== null && now < turn.endsAt) {
    turn.phase = "RUNNING";
    turn.endReason = null;
    turn.currentSlipId = last.slipId;
    turn.reservedNextSlipId = null;
  }
  return m;
}

function finishMatch(match: Match, now: number): void {
  match.status = "FINISHED";
  match.finishedAt = now;
  match.turn = null;
  match.slips = []; // SL-6
}

/**
 * RT-12: closes the end-of-turn summary. Ends the round when the jar is
 * empty (RT-2) and always hands the next turn to the next team (RT-3).
 */
export function closeReview(match: Match, actorId: string, turnSeq: number, now: number): Match {
  requireTurnSeq(turnSeq);
  const m = prepare(match, now);
  if (m.status === "FINISHED") {
    return m; // replay of Done after the last turn
  }
  const turn = requirePlayingTurn(m);
  if (turnSeq < turn.seq) {
    return m; // replay: that summary is already closed
  }
  if (turnSeq > turn.seq) {
    throw new PapelitosError("STALE_TURN");
  }
  if (actorId !== turn.playerId && actorId !== m.hostMemberId) {
    throw new PapelitosError("NOT_YOUR_TURN");
  }
  if (turn.phase !== "REVIEW") {
    throw new PapelitosError("WRONG_PHASE");
  }

  if (remainingSlipIds(m).length === 0) {
    if (m.round === ROUND_COUNT) {
      finishMatch(m, now);
      return m;
    }
    m.round = ((m.round as number) + 1) as RoundNumber;
  }
  m.turn = createTurn(m, (turn.teamIndex + 1) % m.teams.length, turn.seq + 1);
  return m;
}

/**
 * RT-13: the host skips an absent player before their turn starts. The
 * turn passes to the next player of the same team.
 */
export function skipPlayer(match: Match, actorId: string, turnSeq: number, now: number): Match {
  requireTurnSeq(turnSeq);
  const m = prepare(match, now);
  requireHost(m, actorId);
  const turn = requirePlayingTurn(m);
  if (turnSeq < turn.seq) {
    return m; // replay
  }
  if (turnSeq > turn.seq) {
    throw new PapelitosError("STALE_TURN");
  }
  if (turn.phase !== "READY") {
    throw new PapelitosError("CANNOT_SKIP");
  }
  m.turn = createTurn(m, turn.teamIndex, turn.seq + 1);
  return m;
}
