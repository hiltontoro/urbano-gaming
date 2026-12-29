import { randomInt, randomUUID } from "crypto";
import { generateRoomCode } from "../../../session/roomCode";
import type { PokerRepository } from "../db/pokerRepository";
import { createTable } from "../createTable";
import { planTournamentRounds, TOURNAMENT_MAX_PLAYERS, TOURNAMENT_MIN_PLAYERS } from "../tournamentPlan";
import type { PokerTournamentRepository } from "./repository";
import {
  PokerTournamentAccessDeniedError,
  PokerTournamentCodeCollisionError,
  PokerTournamentInputError,
  PokerTournamentNotFoundError,
  PokerTournamentRegistrationClosedError,
  PokerTournamentTooFewPlayersError,
  type PokerTournamentRecord,
} from "./types";

export const ROUND_MINUTES_CHOICES = [10, 20, 30, 60] as const;
export const FINAL_LEVEL_MINUTES_CHOICES = [20, 30] as const;
/** In a round before the final, how often the blinds rise once its first level is over. */
export const ROUND_LATER_LEVEL_MINUTES = 5;
const DEFAULT_STARTING_STACK = 1000;
const MAX_STARTING_STACK = 1_000_000;
const MAX_NAME_LENGTH = 80;
const MAX_CODE_RETRIES = 5;
/** A draw that has not finished in this long died; the organizer may start it again. */
const SEATING_STALE_MS = 2 * 60_000;

function fail(message: string): never {
  throw new PokerTournamentInputError(`Poker tournament ${message}`);
}

export async function createPokerTournament(
  repo: PokerTournamentRepository,
  hostAuthUserId: string,
  input: {
    name?: unknown;
    playerLimit?: unknown;
    startingStack?: unknown;
    roundMinutes?: unknown;
    finalLevelMinutes?: unknown;
  }
): Promise<PokerTournamentRecord> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) fail(`name is needed, up to ${MAX_NAME_LENGTH} characters.`);
  const playerLimit = input.playerLimit;
  if (
    typeof playerLimit !== "number" ||
    !Number.isInteger(playerLimit) ||
    playerLimit < TOURNAMENT_MIN_PLAYERS ||
    playerLimit > TOURNAMENT_MAX_PLAYERS
  ) {
    fail(`players must be a whole number between ${TOURNAMENT_MIN_PLAYERS} and ${TOURNAMENT_MAX_PLAYERS}.`);
  }
  const startingStack = input.startingStack ?? DEFAULT_STARTING_STACK;
  if (typeof startingStack !== "number" || !Number.isInteger(startingStack) || startingStack < 100 || startingStack > MAX_STARTING_STACK) {
    fail(`starting chips must be a whole number between 100 and ${MAX_STARTING_STACK}.`);
  }
  const roundMinutes = input.roundMinutes;
  if (!(ROUND_MINUTES_CHOICES as readonly unknown[]).includes(roundMinutes)) {
    fail(`round time must be one of ${ROUND_MINUTES_CHOICES.join(", ")} minutes.`);
  }
  const finalLevelMinutes = input.finalLevelMinutes;
  if (!(FINAL_LEVEL_MINUTES_CHOICES as readonly unknown[]).includes(finalLevelMinutes)) {
    fail(`final table levels must be ${FINAL_LEVEL_MINUTES_CHOICES.join(" or ")} minutes.`);
  }

  for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
    const record: PokerTournamentRecord = {
      tournamentId: randomUUID(),
      code: generateRoomCode(),
      hostAuthUserId,
      name,
      playerLimit,
      startingStack,
      roundMinutes: roundMinutes as number,
      finalLevelMinutes: finalLevelMinutes as number,
      status: "REGISTRATION",
      seatingClaimedAt: null,
      currentRound: 0,
      winnerName: null,
      createdAt: new Date().toISOString(),
    };
    try {
      await repo.create(record);
      return record;
    } catch (err) {
      if (!(err instanceof PokerTournamentCodeCollisionError)) throw err;
    }
  }
  throw new Error("Failed to allocate a unique tournament code.");
}

export async function findPokerTournament(repo: PokerTournamentRepository, code: string): Promise<PokerTournamentRecord> {
  const tournament = await repo.getByCode(code.trim().toUpperCase());
  if (!tournament) throw new PokerTournamentNotFoundError();
  return tournament;
}

export async function registerForPokerTournament(
  repo: PokerTournamentRepository,
  code: string,
  member: { gamingMemberId: string; displayName: string }
): Promise<void> {
  const tournament = await findPokerTournament(repo, code);
  await repo.register({
    tournamentId: tournament.tournamentId,
    gamingMemberId: member.gamingMemberId,
    displayName: member.displayName.trim().slice(0, 40),
  });
}

export async function leavePokerTournament(repo: PokerTournamentRepository, code: string, gamingMemberId: string): Promise<void> {
  const tournament = await findPokerTournament(repo, code);
  await repo.unregister({ tournamentId: tournament.tournamentId, gamingMemberId });
}

function shuffled<T>(items: T[], pick: (exclusiveMax: number) => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

type Repos = { tournaments: PokerTournamentRepository; poker: PokerRepository };
export interface DrawOptions {
  now?: number;
  pick?: (exclusiveMax: number) => number;
  /** Lets the route record who owns each new room. */
  onTableCreated?: (pokerTableId: string) => Promise<unknown>;
}

/** Creates one round's tables for these players, shuffled, under the round's time rules. */
async function createRoundTables(
  repos: Repos,
  tournament: PokerTournamentRecord,
  round: number,
  memberIds: string[],
  options: DrawOptions
) {
  const [planned] = planTournamentRounds(memberIds.length);
  const players = shuffled(memberIds, options.pick ?? ((max) => randomInt(max)));
  const tables = [];
  let next = 0;
  for (const [index, table] of planned.tables.entries()) {
    const gamingMemberIds = players.slice(next, next + table.players);
    next += table.players;
    const created = await createTable(repos.poker, {
      maxSeats: table.players,
      startingStack: tournament.startingStack,
      tournament: planned.isFinal
        ? { levelMinutes: tournament.finalLevelMinutes, advanceCount: 1 }
        : { firstLevelMinutes: tournament.roundMinutes, levelMinutes: ROUND_LATER_LEVEL_MINUTES, advanceCount: table.advance },
      tournamentAllowedMemberIds: gamingMemberIds,
    });
    await options.onTableCreated?.(created.pokerTableId);
    tables.push({ round, tableNumber: index + 1, pokerTableId: created.pokerTableId, advanceCount: table.advance, gamingMemberIds });
  }
  return tables;
}

/** Runs `work` for the one request that gets the claim; gives the claim back if it fails. false when somebody else holds it. */
async function withClaim(
  repos: Repos,
  tournament: PokerTournamentRecord,
  options: DrawOptions,
  work: (claimedAt: string) => Promise<boolean>
): Promise<boolean> {
  const { tournamentId } = tournament;
  const now = options.now ?? Date.now();
  const claimedAt = new Date(now).toISOString();
  const claimed = await repos.tournaments.claimSeating({
    tournamentId,
    round: tournament.currentRound,
    claimedAt,
    staleBefore: new Date(now - SEATING_STALE_MS).toISOString(),
  });
  if (!claimed) return false;
  try {
    if (!(await work(claimedAt))) await repos.tournaments.releaseSeating(tournamentId, claimedAt);
  } catch (err) {
    await repos.tournaments.releaseSeating(tournamentId, claimedAt);
    throw err;
  }
  return true;
}

/**
 * Draws the first round's tables: who sits where is random, every table is created with its own code, and registration closes.
 * Asking again once it is done changes nothing.
 */
export async function drawPokerTournamentTables(
  repos: Repos,
  code: string,
  hostAuthUserId: string,
  options: DrawOptions = {}
): Promise<void> {
  const tournament = await findPokerTournament(repos.tournaments, code);
  if (tournament.hostAuthUserId !== hostAuthUserId) throw new PokerTournamentAccessDeniedError();
  if (tournament.currentRound > 0) return;

  const drawn = await withClaim(repos, tournament, options, async (claimedAt) => {
    const entries = await repos.tournaments.listEntries(tournament.tournamentId);
    if (entries.length < TOURNAMENT_MIN_PLAYERS) throw new PokerTournamentTooFewPlayersError();
    const tables = await createRoundTables(repos, tournament, 1, entries.map((e) => e.gamingMemberId), options);
    return repos.tournaments.saveRound({ tournamentId: tournament.tournamentId, claimedAt, tables, eliminatedMemberIds: [] });
  });
  if (!drawn) throw new PokerTournamentRegistrationClosedError();
}

/**
 * Once every table of the round being played is closed: the players who advance from each (those still holding chips, the biggest
 * stacks first, at most the table's advance count) are drawn into the next round, and everybody else is out. One player left is
 * the winner. Does nothing while a table is still open, so it is safe to call on every look at the tournament.
 */
export async function advancePokerTournament(repos: Repos, code: string, options: DrawOptions = {}): Promise<void> {
  const tournament = await findPokerTournament(repos.tournaments, code);
  if (tournament.status === "REGISTRATION" || tournament.status === "FINISHED" || tournament.currentRound === 0) return;
  const { tournamentId, currentRound } = tournament;

  const playing = (await repos.tournaments.listTables(tournamentId)).filter((t) => t.round === currentRound);
  const records = await Promise.all(playing.map((t) => repos.poker.getTableById(t.pokerTableId)));
  // A table that no longer exists counts as closed: it must not hold the others up for ever.
  if (records.some((record) => record !== null && record.closedAt === null)) return;

  await withClaim(repos, tournament, options, async (claimedAt) => {
    const survivors: string[] = [];
    for (const table of playing) {
      const seats = await repos.poker.listSeatsForTable(table.pokerTableId);
      seats
        .filter((s) => s.gamingMemberId !== null && s.stack > 0)
        .sort((a, b) => b.stack - a.stack || a.seatNumber - b.seatNumber)
        .slice(0, table.advanceCount)
        .forEach((s) => survivors.push(s.gamingMemberId!));
    }
    const entries = await repos.tournaments.listEntries(tournamentId);
    const stillIn = entries.filter((e) => e.eliminatedRound === null);
    const through = stillIn.filter((e) => survivors.includes(e.gamingMemberId));
    const eliminatedMemberIds = stillIn.filter((e) => !survivors.includes(e.gamingMemberId)).map((e) => e.gamingMemberId);

    if (through.length < TOURNAMENT_MIN_PLAYERS) {
      return repos.tournaments.saveRound({
        tournamentId,
        claimedAt,
        tables: [],
        eliminatedMemberIds,
        finished: { winnerName: through[0]?.displayName ?? null },
      });
    }
    const tables = await createRoundTables(repos, tournament, currentRound + 1, through.map((e) => e.gamingMemberId), options);
    return repos.tournaments.saveRound({ tournamentId, claimedAt, tables, eliminatedMemberIds });
  });
}

/**
 * What a caller is shown. The organizer: everybody and every table, with each table's host key (they deal the first hand).
 * A player: the numbers, and their own table's code. Nobody else gets a name or a code.
 */
export async function viewPokerTournament(
  repos: { tournaments: PokerTournamentRepository; poker: PokerRepository },
  code: string,
  viewer: { authUserId: string; gamingMemberId: string | null }
) {
  const tournament = await findPokerTournament(repos.tournaments, code);
  const entries = await repos.tournaments.listEntries(tournament.tournamentId);
  const isOrganizer = tournament.hostAuthUserId === viewer.authUserId;
  const mine = entries.find((e) => e.gamingMemberId === viewer.gamingMemberId) ?? null;
  const tables = (await repos.tournaments.listTables(tournament.tournamentId)).filter((t) => t.round === tournament.currentRound);
  const stillIn = entries.filter((e) => e.eliminatedRound === null);

  const view = {
    code: tournament.code,
    name: tournament.name,
    status: tournament.status,
    playerLimit: tournament.playerLimit,
    startingStack: tournament.startingStack,
    roundMinutes: tournament.roundMinutes,
    finalLevelMinutes: tournament.finalLevelMinutes,
    registeredCount: entries.length,
    registered: mine !== null,
    round: tournament.currentRound,
    winnerName: tournament.winnerName,
    /** The round this account's player went out in, or null. */
    eliminatedRound: mine?.eliminatedRound ?? null,
    myTable: null as { tableNumber: number; roomCode: string; advanceCount: number; closed: boolean } | null,
    organizer: null as null | {
      players: string[];
      plan: Array<{ round: number; isFinal: boolean; tables: number[] }>;
      tables: Array<{
        tableNumber: number;
        pokerTableId: string;
        roomCode: string;
        hostToken: string;
        advanceCount: number;
        players: string[];
        seated: number;
        started: boolean;
        closed: boolean;
      }>;
    },
  };

  if (mine && mine.tableNumber !== null) {
    const table = tables.find((t) => t.tableNumber === mine.tableNumber);
    const record = table ? await repos.poker.getTableById(table.pokerTableId) : null;
    if (table && record) {
      view.myTable = {
        tableNumber: table.tableNumber,
        roomCode: record.roomCode,
        advanceCount: table.advanceCount,
        closed: record.closedAt !== null,
      };
    }
  }

  if (isOrganizer) {
    // From the round being played onwards; before the draw, as if it fills.
    const count = tournament.currentRound === 0 ? tournament.playerLimit : stillIn.length;
    const played = Math.max(0, tournament.currentRound - 1);
    const detail = [];
    for (const table of tables) {
      const record = await repos.poker.getTableById(table.pokerTableId);
      if (!record) continue;
      detail.push({
        tableNumber: table.tableNumber,
        pokerTableId: table.pokerTableId,
        roomCode: record.roomCode,
        hostToken: record.hostToken,
        advanceCount: table.advanceCount,
        players: entries.filter((e) => e.eliminatedRound === null && e.tableNumber === table.tableNumber).map((e) => e.displayName),
        seated: (await repos.poker.listSeatsForTable(table.pokerTableId)).length,
        started: (await repos.poker.getMostRecentHandForTable(table.pokerTableId)) !== null,
        closed: record.closedAt !== null,
      });
    }
    view.organizer = {
      players: entries.map((e) => e.displayName),
      plan:
        tournament.status === "FINISHED" || count < TOURNAMENT_MIN_PLAYERS
          ? []
          : planTournamentRounds(count).map((r) => ({ round: played + r.round, isFinal: r.isFinal, tables: r.tables.map((t) => t.players) })),
      tables: detail,
    };
  }
  return view;
}
