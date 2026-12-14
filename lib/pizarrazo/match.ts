import { WORDS } from "./words";
import {
  DEFAULT_TURN_SECONDS,
  DEFAULT_TURNS_PER_TEAM,
  GRACE_MS,
  MAX_PLAYERS,
  MAX_TEAMS,
  MAX_TURNS_PER_TEAM,
  MIN_TEAM_SIZE,
  MIN_TEAMS,
  PizarrazoError,
  TURN_SECONDS_OPTIONS,
  type Actor,
  type Deps,
  type PizarrazoMatch,
  type PizarrazoPlayer,
  type Turn,
} from "./types";

/**
 * The rules of a match, as pure functions: each takes a match and returns the
 * next one. The clock is derived, never scheduled: a DRAWING turn whose
 * `endsAt` has passed is treated as REVIEW by whatever reads or changes it.
 */

const defaultDeps: Deps = { rng: Math.random };

function clone(match: PizarrazoMatch): PizarrazoMatch {
  return JSON.parse(JSON.stringify(match)) as PizarrazoMatch;
}

/** The match as of `now`: a turn whose time ran out is under review. */
export function tick(match: PizarrazoMatch, now: number): PizarrazoMatch {
  const next = clone(match);
  const turn = next.turn;
  if (next.status === "PLAYING" && turn.phase === "DRAWING" && turn.endsAt !== null && now >= turn.endsAt) {
    turn.phase = "REVIEW";
  }
  return next;
}

/** A word nobody has seen in this match; once all have gone out they start over. */
function deal(match: PizarrazoMatch, rng: () => number): string {
  let fresh = WORDS.filter((w) => !match.usedWordIds.includes(w.id));
  if (fresh.length === 0) {
    match.usedWordIds = [];
    fresh = WORDS;
  }
  const word = fresh[Math.floor(rng() * fresh.length)];
  match.usedWordIds.push(word.id);
  return word.id;
}

/** Teams take turns in order, and inside a team the pencil goes around. */
function turnFor(match: PizarrazoMatch, seq: number): Turn {
  const teamIndex = (seq - 1) % match.teamCount;
  const members = match.players.filter((p) => p.teamIndex === teamIndex);
  const drawer = members[match.turnsDone[teamIndex] % members.length];
  return { seq, teamIndex, drawerId: drawer.memberId, phase: "READY", endsAt: null, wordId: null, guessedIds: [] };
}

function teamsFrom(members: Array<{ memberId: string; displayName: string }>, raw: unknown): PizarrazoPlayer[] {
  if (!Array.isArray(raw) || raw.length < MIN_TEAMS || raw.length > MAX_TEAMS) {
    throw new PizarrazoError("INVALID_TEAMS", "between two and four teams");
  }
  const byId = new Map(members.map((m) => [m.memberId, m]));
  const players: PizarrazoPlayer[] = [];
  const seen = new Set<string>();
  raw.forEach((team, teamIndex) => {
    if (!Array.isArray(team) || team.length < MIN_TEAM_SIZE) {
      throw new PizarrazoError("INVALID_TEAMS", "every team needs at least two people");
    }
    for (const id of team) {
      const member = typeof id === "string" ? byId.get(id) : undefined;
      if (!member || seen.has(member.memberId)) throw new PizarrazoError("INVALID_TEAMS", "unknown or repeated player");
      seen.add(member.memberId);
      players.push({ memberId: member.memberId, displayName: member.displayName, teamIndex });
    }
  });
  if (players.length > MAX_PLAYERS) throw new PizarrazoError("INVALID_TEAMS", "too many players");
  return players;
}

export function createPizarrazoMatch(input: {
  id: string;
  roomId: string;
  /** Everybody in the room. */
  members: Array<{ memberId: string; displayName: string }>;
  /** Lists of member ids, one per team, in drawing order. */
  teams: unknown;
  turnSeconds?: unknown;
  turnsPerTeam?: unknown;
  /** Words the room saw in its last match, so another round brings new ones. */
  usedWordIds?: string[];
  now: number;
  deps?: Deps;
}): PizarrazoMatch {
  const players = teamsFrom(input.members, input.teams);
  const teamCount = (input.teams as unknown[]).length;
  const turnSeconds = input.turnSeconds ?? DEFAULT_TURN_SECONDS;
  if (!(TURN_SECONDS_OPTIONS as readonly unknown[]).includes(turnSeconds)) {
    throw new PizarrazoError("INVALID_CONFIG", "turnSeconds");
  }
  const turnsPerTeam = input.turnsPerTeam ?? DEFAULT_TURNS_PER_TEAM;
  if (!Number.isInteger(turnsPerTeam) || (turnsPerTeam as number) < 1 || (turnsPerTeam as number) > MAX_TURNS_PER_TEAM) {
    throw new PizarrazoError("INVALID_CONFIG", "turnsPerTeam");
  }
  const match: PizarrazoMatch = {
    id: input.id,
    roomId: input.roomId,
    status: "PLAYING",
    players,
    teamCount,
    turnSeconds: turnSeconds as number,
    turnsPerTeam: turnsPerTeam as number,
    scores: new Array(teamCount).fill(0),
    usedWordIds: (input.usedWordIds ?? []).slice(),
    turnsDone: new Array(teamCount).fill(0),
    turn: { seq: 1, teamIndex: 0, drawerId: "", phase: "READY", endsAt: null, wordId: null, guessedIds: [] },
    winners: [],
    createdAt: input.now,
    finishedAt: null,
  };
  match.turn = turnFor(match, 1);
  return match;
}

/** The match as of now, if it is still on and `seq` is its current turn. */
function current(match: PizarrazoMatch, seq: unknown, now: number): PizarrazoMatch {
  if (match.status !== "PLAYING") throw new PizarrazoError("MATCH_CLOSED");
  if (seq !== match.turn.seq) throw new PizarrazoError("STALE_TURN");
  return tick(match, now);
}

function requireDrawer(match: PizarrazoMatch, who: Actor): void {
  if (who.memberId !== match.turn.drawerId) throw new PizarrazoError("NOT_YOUR_TURN");
}

export function startTurn(
  match: PizarrazoMatch,
  who: Actor,
  seq: unknown,
  now: number,
  deps: Deps = defaultDeps
): PizarrazoMatch {
  const next = current(match, seq, now);
  requireDrawer(next, who);
  if (next.turn.phase !== "READY") return next; // a second tap
  next.turn.phase = "DRAWING";
  next.turn.endsAt = now + next.turnSeconds * 1000;
  next.turn.wordId = deal(next, deps.rng);
  return next;
}

/**
 * The team got the word. While the clock runs the next word is dealt; just
 * after it ran out the word still counts and nothing else is dealt.
 */
export function markGuessed(
  match: PizarrazoMatch,
  who: Actor,
  seq: unknown,
  wordId: unknown,
  now: number,
  deps: Deps = defaultDeps
): PizarrazoMatch {
  const next = current(match, seq, now);
  requireDrawer(next, who);
  const turn = next.turn;
  if (turn.phase === "READY") throw new PizarrazoError("WRONG_PHASE");
  if (typeof wordId !== "string") throw new PizarrazoError("STALE_WORD");
  if (turn.guessedIds.includes(wordId)) return next; // a second tap
  if (turn.wordId !== wordId) throw new PizarrazoError("STALE_WORD");
  if (turn.phase === "REVIEW" && now > turn.endsAt! + GRACE_MS) throw new PizarrazoError("WRONG_PHASE", "time is up");
  turn.guessedIds.push(wordId);
  turn.wordId = turn.phase === "DRAWING" ? deal(next, deps.rng) : null;
  return next;
}

/** Takes back the last word marked, when it was tapped by mistake. */
export function undoGuess(match: PizarrazoMatch, who: Actor, seq: unknown, wordId: unknown, now: number): PizarrazoMatch {
  const next = current(match, seq, now);
  requireDrawer(next, who);
  const turn = next.turn;
  const last = turn.guessedIds[turn.guessedIds.length - 1];
  if (turn.phase === "READY" || last === undefined) throw new PizarrazoError("WRONG_PHASE");
  if (last !== wordId) throw new PizarrazoError("STALE_WORD");
  turn.guessedIds.pop();
  // The word comes back as the one on the pencil; the one dealt after it was not guessed by anyone.
  turn.wordId = last;
  return next;
}

/**
 * Closes a turn and passes the pencil. The drawer does it after the time is up;
 * whoever runs the room may do it at any moment, for a phone that is gone.
 */
export function endTurn(match: PizarrazoMatch, who: Actor, seq: unknown, now: number): PizarrazoMatch {
  const next = current(match, seq, now);
  const turn = next.turn;
  if (!who.isHost) {
    requireDrawer(next, who);
    if (turn.phase !== "REVIEW") throw new PizarrazoError("WRONG_PHASE");
  }
  next.scores[turn.teamIndex] += turn.guessedIds.length;
  next.turnsDone[turn.teamIndex] += 1;
  if (turn.seq >= next.teamCount * next.turnsPerTeam) {
    next.status = "FINISHED";
    next.finishedAt = now;
    const best = Math.max(...next.scores);
    next.winners = next.scores.flatMap((score, i) => (score === best ? [i] : []));
    next.turn = { ...turn, phase: "REVIEW", wordId: null };
    return next;
  }
  next.turn = turnFor(next, turn.seq + 1);
  return next;
}

export function cancelPizarrazoMatch(match: PizarrazoMatch, who: Actor, now: number): PizarrazoMatch {
  if (match.status !== "PLAYING") throw new PizarrazoError("MATCH_CLOSED");
  if (!who.isHost) throw new PizarrazoError("NOT_HOST");
  return { ...clone(match), status: "CANCELLED", finishedAt: now };
}
