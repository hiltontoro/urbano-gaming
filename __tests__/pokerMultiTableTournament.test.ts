import { describe, expect, it } from "vitest";
import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { InMemoryPokerTournamentRepository } from "../lib/gaming/poker/tournaments/inMemoryRepository";
import {
  advancePokerTournament,
  createPokerTournament,
  drawPokerTournamentTables,
  leavePokerTournament,
  registerForPokerTournament,
  viewPokerTournament,
} from "../lib/gaming/poker/tournaments/commands";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { blindLevelIndexAt, readTournamentConfig, tournamentView } from "../lib/gaming/poker/tournamentRules";

const HOST = "host-account";
const member = (n: number) => ({ gamingMemberId: `member-${n}`, displayName: `Jugador ${n}` });
const asMember = (n: number) => async () => ({ status: "member" as const, ...member(n) });
const settings = { name: "Copa", playerLimit: 13, roundMinutes: 10, finalLevelMinutes: 20 };

async function opened(players: number, input: Record<string, unknown> = {}) {
  const repos = { tournaments: new InMemoryPokerTournamentRepository(), poker: new InMemoryPokerRepository() };
  const tournament = await createPokerTournament(repos.tournaments, HOST, { ...settings, ...input });
  for (let n = 1; n <= players; n++) await registerForPokerTournament(repos.tournaments, tournament.code, member(n));
  return { repos, code: tournament.code };
}
const organizerView = async (repos: Parameters<typeof viewPokerTournament>[0], code: string) =>
  (await viewPokerTournament(repos, code, { authUserId: HOST, gamingMemberId: null })).organizer!;

describe("multi-table tournament sign-up", () => {
  it("keeps the limit, takes a name once, and lets a player leave while open", async () => {
    const { repos, code } = await opened(2, { playerLimit: 2 });
    await registerForPokerTournament(repos.tournaments, code.toLowerCase(), member(1));
    await expect(registerForPokerTournament(repos.tournaments, code, member(3))).rejects.toThrow("full");
    await leavePokerTournament(repos.tournaments, code, member(2).gamingMemberId);
    await registerForPokerTournament(repos.tournaments, code, member(3));
    expect((await organizerView(repos, code)).players).toEqual(["Jugador 1", "Jugador 3"]);
  });

  it("refuses settings outside the offered ones", async () => {
    const repo = new InMemoryPokerTournamentRepository();
    for (const bad of [{ playerLimit: 1 }, { playerLimit: 201 }, { roundMinutes: 7 }, { finalLevelMinutes: 10 }, { name: " " }]) {
      await expect(createPokerTournament(repo, HOST, { ...settings, ...bad })).rejects.toThrow("Poker tournament");
    }
  });
});

describe("drawing the tables", () => {
  it("seats 13 players as 5, 4, 4, each table with its own code and the round's rules", async () => {
    const { repos, code } = await opened(13);
    const rooms: string[] = [];
    await drawPokerTournamentTables(repos, code, HOST, { onTableCreated: async (id) => rooms.push(id) });
    const { tables } = await organizerView(repos, code);
    expect(tables.map((t) => [t.players.length, t.advanceCount])).toEqual([[5, 3], [4, 2], [4, 2]]);
    expect(new Set(tables.map((t) => t.roomCode)).size).toBe(3);
    expect(new Set(tables.flatMap((t) => t.players)).size).toBe(13);
    expect(rooms).toHaveLength(3);
    expect((await repos.poker.getTableById(tables[0].pokerTableId))!.tournament).toMatchObject({
      firstLevelMinutes: 10, levelMinutes: 5, advanceCount: 3, timeLimitMinutes: null,
    });

    // Asking again changes nothing, and registration is closed.
    await drawPokerTournamentTables(repos, code, HOST);
    expect((await organizerView(repos, code)).tables).toEqual(tables);
    await expect(registerForPokerTournament(repos.tournaments, code, member(99))).rejects.toThrow("closed");
  });

  it("is the final table straight away with six players or fewer", async () => {
    const { repos, code } = await opened(6);
    await drawPokerTournamentTables(repos, code, HOST);
    const [table] = (await organizerView(repos, code)).tables;
    const config = (await repos.poker.getTableById(table.pokerTableId))!.tournament!;
    expect(config).toMatchObject({ levelMinutes: 20, advanceCount: 1, timeLimitMinutes: null });
    expect(config.firstLevelMinutes).toBeUndefined();
  });

  it("only the organizer draws, with at least two players, and a failed draw reopens registration", async () => {
    const { repos, code } = await opened(1);
    await expect(drawPokerTournamentTables(repos, code, "someone-else")).rejects.toThrow("Only the organizer");
    await expect(drawPokerTournamentTables(repos, code, HOST)).rejects.toThrow("At least 2");
    await registerForPokerTournament(repos.tournaments, code, member(2));
    await drawPokerTournamentTables(repos, code, HOST);
    expect((await organizerView(repos, code)).tables).toHaveLength(1);
  });

  it("shows a player only their own table, and no host key", async () => {
    const { repos, code } = await opened(13);
    await drawPokerTournamentTables(repos, code, HOST);
    const view = await viewPokerTournament(repos, code, { authUserId: "a-player", gamingMemberId: member(4).gamingMemberId });
    expect(view.organizer).toBeNull();
    const table = (await organizerView(repos, code)).tables.find((t) => t.players.includes("Jugador 4"))!;
    expect(view.myTable).toMatchObject({ tableNumber: table.tableNumber, roomCode: table.roomCode });
    expect(JSON.stringify(view)).not.toContain(table.hostToken);
    const stranger = await viewPokerTournament(repos, code, { authUserId: "x", gamingMemberId: "nobody" });
    expect([stranger.myTable, stranger.organizer]).toEqual([null, null]);
  });

  it("seats at a table only the players drawn to it", async () => {
    const { repos, code } = await opened(13);
    await drawPokerTournamentTables(repos, code, HOST);
    const tables = (await organizerView(repos, code)).tables;
    const mine = tables.findIndex((t) => t.players.includes("Jugador 1"));
    await expect(joinTable(repos.poker, tables[mine].roomCode, undefined, undefined, undefined, asMember(1))).resolves.toMatchObject({
      displayName: "Jugador 1",
    });
    await expect(
      joinTable(repos.poker, tables[(mine + 1) % 3].roomCode, undefined, undefined, undefined, asMember(1))
    ).rejects.toThrow("for other players");
  });
});

describe("rounds to the winner", () => {
  /** Seats every listed player of the round at their own table, then closes it, as the director may. */
  async function playRound(repos: Awaited<ReturnType<typeof opened>>["repos"], code: string, absent: string[] = []) {
    for (const table of (await organizerView(repos, code)).tables) {
      for (const name of table.players.filter((p) => !absent.includes(p))) {
        const n = Number(name.split(" ")[1]);
        await joinTable(repos.poker, table.roomCode, undefined, undefined, undefined, asMember(n));
      }
      await closeTable(repos.poker, table.pokerTableId);
    }
  }

  it("goes 13 → 7 → 4 → a winner, telling each player where they stand", async () => {
    const { repos, code } = await opened(13);
    await drawPokerTournamentTables(repos, code, HOST);
    const sizes: number[][] = [];
    const rooms: string[] = [];
    for (let round = 1; round <= 3; round++) {
      sizes.push((await organizerView(repos, code)).tables.map((t) => t.players.length));
      await playRound(repos, code);
      await advancePokerTournament(repos, code, { onTableCreated: async (id) => rooms.push(id) });
    }
    expect(sizes).toEqual([[5, 4, 4], [4, 3], [4]]);
    expect(rooms).toHaveLength(3);
    const end = await viewPokerTournament(repos, code, { authUserId: HOST, gamingMemberId: null });
    expect(end.status).toBe("FINISHED");
    expect(end.winnerName).toMatch(/^Jugador \d+$/);
    const views = await Promise.all(
      Array.from({ length: 13 }, (_, i) => viewPokerTournament(repos, code, { authUserId: "p", gamingMemberId: member(i + 1).gamingMemberId }))
    );
    expect(views.filter((v) => v.eliminatedRound === null)).toHaveLength(1);
    expect([1, 2, 3].map((r) => views.filter((v) => v.eliminatedRound === r).length)).toEqual([6, 3, 3]);
  });

  it("waits for every table, and draws the next round once however many look", async () => {
    const { repos, code } = await opened(13);
    await drawPokerTournamentTables(repos, code, HOST);
    const [first] = (await organizerView(repos, code)).tables;
    await closeTable(repos.poker, first.pokerTableId);
    await advancePokerTournament(repos, code);
    expect((await viewPokerTournament(repos, code, { authUserId: HOST, gamingMemberId: null })).round).toBe(1);

    const again = await opened(13);
    await drawPokerTournamentTables(again.repos, again.code, HOST);
    await playRound(again.repos, again.code);
    const rooms: string[] = [];
    const onTableCreated = async (id: string) => rooms.push(id);
    await Promise.all([1, 2, 3].map(() => advancePokerTournament(again.repos, again.code, { onTableCreated })));
    expect(rooms).toHaveLength(2);
  });

  it("drops a player who never sat down", async () => {
    const { repos, code } = await opened(6);
    await drawPokerTournamentTables(repos, code, HOST);
    await playRound(repos, code, ["Jugador 1", "Jugador 2", "Jugador 3", "Jugador 4", "Jugador 5"]);
    await advancePokerTournament(repos, code);
    const end = await viewPokerTournament(repos, code, { authUserId: HOST, gamingMemberId: member(1).gamingMemberId });
    expect([end.status, end.winnerName, end.eliminatedRound]).toEqual(["FINISHED", "Jugador 6", 1]);
  });
});

describe("table rules", () => {
  it("cannot be given a player list by a request", async () => {
    const repo = new InMemoryPokerRepository();
    const created = await createTable(repo, { tournament: { allowedMemberIds: ["x"] } });
    expect((await repo.getTableById(created.pokerTableId))!.tournament!.allowedMemberIds).toBeUndefined();
  });

  it("keeps a damaged player list closed to everybody", () => {
    const stored = { levels: [{ smallBlind: 5, bigBlind: 10 }], levelMinutes: 5, advanceCount: 1, allowedMemberIds: "x" };
    expect(readTournamentConfig(stored)!.allowedMemberIds).toEqual([]);
  });

  it("holds the first level for the chosen time, then raises every five minutes", async () => {
    const repo = new InMemoryPokerRepository();
    const created = await createTable(repo, { tournament: { firstLevelMinutes: 30, levelMinutes: 5 } });
    const table = (await repo.getTableById(created.pokerTableId))!;
    const start = Date.parse("2026-12-28T20:00:00Z");
    const at = (minutes: number) => blindLevelIndexAt(table.tournament!, new Date(start).toISOString(), start + minutes * 60_000);
    expect([0, 29, 30, 34, 35, 40].map(at)).toEqual([0, 0, 1, 1, 2, 3]);
    const view = tournamentView({ ...table, tournamentStartedAt: new Date(start).toISOString() }, start + 31 * 60_000)!;
    expect(view.nextLevelInMs).toBe(4 * 60_000);
    expect(JSON.stringify(view)).not.toContain("allowedMemberIds");
  });
});
