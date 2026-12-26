/**
 * Where each player finished at a table with history (lib/gaming/poker/standings.ts). Real hands are played on the in-memory
 * repository with rigged decks, so who goes out, and in what order, is the same on every run.
 *
 * What is pinned here: the first player out finishes last and the winner first; players who go out in the same hand are told apart
 * by the chips they started it with (a tie goes to the lower seat); a place is written once and never changed; a failed attempt
 * never fails the move and is made up for by the next hand or by closing the table; a table that is closed with several players still
 * in ranks them by stack; an ordinary table is never touched; and once the first hand is dealt no new member can sit down.
 */
import { randomUUID } from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { startHand } from "../lib/gaming/poker/startHand";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { getTableSeats } from "../lib/gaming/poker/getTableSeats";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { buildStandardDeck } from "../lib/gaming/poker/deck";
import { computeStandings, recordStandings } from "../lib/gaming/poker/standings";
import { PokerTableStartedError } from "../lib/gaming/poker/types";
import type { PokerMemberIdentity, PokerSeatRecord } from "../lib/gaming/poker/types";

const asMember = (id: string, name: string) => async (): Promise<PokerMemberIdentity> => ({ status: "member", gamingMemberId: id, displayName: name });

/** A table with history and one member per entry of `stacks`, seated in order (seat 0, 1, 2 …) with that many chips. */
async function historyTable(stacks: number[], recordsHistory = true) {
  const repo = new InMemoryPokerRepository();
  const table = await createTable(repo, { startingStack: 1000, smallBlind: 5, bigBlind: 10, recordsHistory });
  for (let i = 0; i < stacks.length; i++) {
    if (recordsHistory) await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember(`member-${i}`, `Player ${i}`));
    else await joinTable(repo, table.roomCode, `Guest ${i}`);
    setStack(repo, table.pokerTableId, i, stacks[i]);
  }
  return { repo, table };
}

function setStack(repo: InMemoryPokerRepository, pokerTableId: string, seatNumber: number, stack: number) {
  (repo as unknown as { setSeatStack(t: string, s: number, n: number): void }).setSeatStack(pokerTableId, seatNumber, stack);
}

const HOLES: Array<[string, string]> = [["AS", "AH"], ["KS", "KH"], ["QS", "QH"], ["JS", "JH"], ["TS", "TH"], ["9S", "9H"]];
const BOARD = ["2D", "7C", "3H", "4D", "8C"];

/** A deck in which the seats named in `best` first win, in that order: pocket pairs from aces down, on a board that helps nobody. */
function riggedDeck(dealt: number[], bestFirst: number[]): string[] {
  const n = dealt.length;
  const deck: string[] = new Array(52).fill("");
  bestFirst.forEach((seat, rank) => {
    const position = dealt.indexOf(seat);
    deck[position] = HOLES[rank][0];
    deck[n + position] = HOLES[rank][1];
  });
  [2 * n + 1, 2 * n + 2, 2 * n + 3, 2 * n + 5, 2 * n + 7].forEach((index, i) => (deck[index] = BOARD[i]));
  const used = new Set(deck.filter(Boolean));
  const rest = buildStandardDeck().filter((c) => !used.has(c));
  return deck.map((c) => c || rest.shift()!);
}

/** Deals a hand with the rigged result, then everybody puts everything in until it is over. */
async function playAllIn(repo: InMemoryPokerRepository, pokerTableId: string, bestFirst: number[]) {
  const started = await startHand(repo, pokerTableId);
  const hand = (await repo.getHandById(started.pokerHandId))!;
  hand.deckOrder = riggedDeck(hand.dealtSeatNumbers, bestFirst);
  for (let i = 0; i < 20; i++) {
    const now = (await repo.getHandById(started.pokerHandId))!;
    if (now.street === "COMPLETE" || now.currentActorSeatNumber === null) break;
    await applyPlayerAction(repo, {
      pokerHandId: started.pokerHandId,
      seatNumber: now.currentActorSeatNumber,
      actionType: "ALL_IN",
      amount: null,
      idempotencyKey: randomUUID(),
    });
  }
  return started;
}

/** A hand played to its end by folding (so the table has a finished game behind it), then the stacks set as the test needs them. */
async function oneHandPlayed(repo: InMemoryPokerRepository, pokerTableId: string, stacks: number[]) {
  const started = await startHand(repo, pokerTableId);
  for (let i = 0; i < 12; i++) {
    const now = (await repo.getHandById(started.pokerHandId))!;
    if (now.street === "COMPLETE" || now.currentActorSeatNumber === null) break;
    await applyPlayerAction(repo, { pokerHandId: started.pokerHandId, seatNumber: now.currentActorSeatNumber, actionType: "FOLD", amount: null, idempotencyKey: randomUUID() });
  }
  stacks.forEach((n, seat) => setStack(repo, pokerTableId, seat, n));
}

const places = async (repo: InMemoryPokerRepository, pokerTableId: string) =>
  (await repo.listSeatsForTable(pokerTableId)).map((s) => s.finishPlace);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("who finishes where", () => {
  it("the first player out finishes last, the next one second to last, and the winner is first", async () => {
    // Seat 0 is the short stack. Seat 0 wins the main pot, seat 1 the side pot, and seat 2 loses everything.
    const { repo, table } = await historyTable([50, 200, 200]);
    await playAllIn(repo, table.pokerTableId, [0, 1, 2]);
    expect(await places(repo, table.pokerTableId)).toEqual([null, null, 3]);
    expect((await repo.listSeatsForTable(table.pokerTableId))[2].bustedHandOrdinal).toBe(1);

    // Seat 1 now holds more than seat 0 and beats it: seat 0 goes out second, seat 1 has every chip.
    await playAllIn(repo, table.pokerTableId, [1, 0]);
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    expect(seats.map((s) => s.finishPlace)).toEqual([2, 1, 3]);
    expect(seats.map((s) => s.bustedHandOrdinal)).toEqual([2, null, 1]);
  });

  it("players who go out in the same hand are told apart by the chips they started it with", async () => {
    // Seat 2 wins everything; seat 1 (100 chips) and seat 0 (50 chips) both lose it all in the same hand.
    const { repo, table } = await historyTable([50, 100, 300]);
    await playAllIn(repo, table.pokerTableId, [2, 1, 0]);
    expect(await places(repo, table.pokerTableId)).toEqual([3, 2, 1]);
  });

  it("a tie on the chips they started with goes to the lower seat", async () => {
    const { repo, table } = await historyTable([100, 100, 300]);
    await playAllIn(repo, table.pokerTableId, [2, 1, 0]);
    expect(await places(repo, table.pokerTableId)).toEqual([2, 3, 1]);
  });

  it("with nobody out yet nobody has a place", async () => {
    const { repo, table } = await historyTable([1000, 1000]);
    const started = await startHand(repo, table.pokerTableId);
    await applyPlayerAction(repo, { pokerHandId: started.pokerHandId, seatNumber: 0, actionType: "FOLD", amount: null, idempotencyKey: randomUUID() });
    expect(await places(repo, table.pokerTableId)).toEqual([null, null]);
  });

  it("a table closed with several players still in ranks them by stack, and those who went out keep their places", async () => {
    const { repo, table } = await historyTable([120, 100, 80, 40]);
    // A hand has been played. Seat 3 went out and was written when it happened; the other three are still playing when the host ends the table.
    await oneHandPlayed(repo, table.pokerTableId, [120, 100, 80, 0]);
    await recordStandings(repo, table.pokerTableId);
    expect(await places(repo, table.pokerTableId)).toEqual([null, null, null, 4]);
    await closeTable(repo, table.pokerTableId);
    expect(await places(repo, table.pokerTableId)).toEqual([1, 2, 3, 4]);
  });

  it("closing a table after a played hand, before anybody has gone out, places everybody by stack", async () => {
    const { repo, table } = await historyTable([1000, 1000, 1000]);
    await oneHandPlayed(repo, table.pokerTableId, [700, 1500, 800]);
    await closeTable(repo, table.pokerTableId);
    expect(await places(repo, table.pokerTableId)).toEqual([3, 1, 2]);
  });

  it("closing a table before any hand was dealt gives nobody a place: nothing was played", async () => {
    const { repo, table } = await historyTable([1000, 1000, 1000]);
    await closeTable(repo, table.pokerTableId);
    expect(await places(repo, table.pokerTableId)).toEqual([null, null, null]);
  });

  it("a table with a single player, closed, gives that player no place either (there was no game)", async () => {
    const { repo, table } = await historyTable([1000]);
    await closeTable(repo, table.pokerTableId);
    expect(await places(repo, table.pokerTableId)).toEqual([null]);
  });

  it("closing in the middle of the very first hand gives nobody a place: no chips have moved", async () => {
    const { repo, table } = await historyTable([1000, 1000]);
    await startHand(repo, table.pokerTableId);
    await closeTable(repo, table.pokerTableId);
    expect(await places(repo, table.pokerTableId)).toEqual([null, null]);
  });

  it("closing in the middle of a LATER hand still ranks the table by the stacks the finished hands left", async () => {
    const { repo, table } = await historyTable([1000, 1000, 1000]);
    await oneHandPlayed(repo, table.pokerTableId, [900, 1400, 700]);
    await startHand(repo, table.pokerTableId); // the second hand is open when the host ends the table
    await closeTable(repo, table.pokerTableId);
    expect(await places(repo, table.pokerTableId)).toEqual([2, 1, 3]);
  });

  it("a player's place is written once: the same result sent again, or a different one, changes nothing", async () => {
    const { repo, table } = await historyTable([50, 200, 200]);
    await playAllIn(repo, table.pokerTableId, [0, 1, 2]);
    await repo.recordStandings({ pokerTableId: table.pokerTableId, standings: [{ seatNumber: 2, finishPlace: 1, bustedHandOrdinal: 9 }] });
    await recordStandings(repo, table.pokerTableId);
    const seat = (await repo.listSeatsForTable(table.pokerTableId))[2];
    expect([seat.finishPlace, seat.bustedHandOrdinal]).toEqual([3, 1]);
  });
});

describe("when the record cannot be written", () => {
  it("the move still goes through, and the next hand makes up for it before it is dealt", async () => {
    const { repo, table } = await historyTable([50, 200, 200]);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const write = vi.spyOn(repo, "recordStandings").mockRejectedValueOnce(new Error("database unavailable"));
    await playAllIn(repo, table.pokerTableId, [0, 1, 2]);
    expect(log).toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
    expect(await places(repo, table.pokerTableId)).toEqual([null, null, null]);

    await startHand(repo, table.pokerTableId);
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    expect(seats.map((s) => s.finishPlace)).toEqual([null, null, 3]);
    expect(seats[2].bustedHandOrdinal).toBe(1);
  });

  it("closing the table also makes up for it, and a failure there does not stop the table from closing", async () => {
    const { repo, table } = await historyTable([1000, 1000, 1000]);
    await oneHandPlayed(repo, table.pokerTableId, [700, 1500, 800]); // a game was played, so closing has places to write
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(repo, "recordStandings").mockRejectedValue(new Error("database unavailable"));
    const closed = await closeTable(repo, table.pokerTableId);
    expect(closed.alreadyClosed).toBe(false);
    expect(log).toHaveBeenCalled();
    expect((await repo.getTableById(table.pokerTableId))!.closedAt).not.toBeNull();
  });
});

describe("an ordinary table", () => {
  it("is never touched: nothing is written even when a player loses every chip, and nobody is looked up", async () => {
    const { repo, table } = await historyTable([50, 200, 200], false);
    const write = vi.spyOn(repo, "recordStandings");
    await playAllIn(repo, table.pokerTableId, [0, 1, 2]);
    await closeTable(repo, table.pokerTableId);
    expect(write).not.toHaveBeenCalled();
    expect(await places(repo, table.pokerTableId)).toEqual([null, null, null]);
  });
});

describe("the players are fixed once the first hand is dealt", () => {
  it("a new member can sit down before the first hand, not after it; a member who already sits can still come back", async () => {
    const { repo, table } = await historyTable([1000, 1000]);
    expect((await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("late-1", "Early Bird"))).seatNumber).toBe(2);

    await startHand(repo, table.pokerTableId);
    await expect(joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("late-2", "Latecomer"))).rejects.toBeInstanceOf(
      PokerTableStartedError
    );
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.gamingMemberId)).toEqual(["member-0", "member-1", "late-1"]);

    const back = await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("member-1", "Player 1"));
    expect(back).toMatchObject({ seatNumber: 1, recovered: true });
  });

  it("an ordinary table keeps taking players between and after hands, as before", async () => {
    const { repo, table } = await historyTable([1000, 1000], false);
    await startHand(repo, table.pokerTableId);
    expect((await joinTable(repo, table.roomCode, "Casey")).seatNumber).toBe(2);
  });
});

describe("what the seats list says", () => {
  it("an ordinary table's answer has exactly the keys it always had", async () => {
    const { repo, table } = await historyTable([1000, 1000], false);
    await startHand(repo, table.pokerTableId);
    expect(Object.keys(await getTableSeats(repo, table.roomCode)).sort()).toEqual(["maxSeats", "seats"]);
  });

  it("a table with history says so, and says when its game has started", async () => {
    const { repo, table } = await historyTable([1000, 1000]);
    expect(await getTableSeats(repo, table.roomCode)).toMatchObject({ recordsHistory: true });
    expect(Object.keys(await getTableSeats(repo, table.roomCode))).not.toContain("started");
    await startHand(repo, table.pokerTableId);
    expect(await getTableSeats(repo, table.roomCode)).toMatchObject({ recordsHistory: true, started: true });
  });

  it("never carries a place, an account or a token, and neither does the table state", async () => {
    const { repo, table } = await historyTable([50, 200, 200]);
    await playAllIn(repo, table.pokerTableId, [0, 1, 2]);
    const seats = JSON.stringify(await getTableSeats(repo, table.roomCode));
    const state = JSON.stringify(await getTableState(repo, table.pokerTableId, table.hostToken));
    for (const text of [seats, state]) {
      expect(text).not.toContain("finishPlace");
      expect(text).not.toContain("bustedHandOrdinal");
      expect(text).not.toContain("member-0");
    }
  });
});

describe("computeStandings (the rule itself)", () => {
  const seat = (seatNumber: number, stack: number, finishPlace: number | null = null): PokerSeatRecord => ({
    pokerSeatId: `s${seatNumber}`,
    pokerTableId: "t",
    seatNumber,
    displayName: `P${seatNumber}`,
    normalizedDisplayName: `p${seatNumber}`,
    participantToken: "x",
    joinedAt: "",
    stack,
    isHost: false,
    missedTurns: 0,
    gamingMemberId: `m${seatNumber}`,
    finishPlace,
    bustedHandOrdinal: null,
  });
  const lastHand = (entries: Array<[number, number]>) => ({ handOrdinal: 4, committedBySeat: new Map(entries) });

  it("gives out nothing while everybody still has chips", () => {
    expect(computeStandings({ seats: [seat(0, 500), seat(1, 500), seat(2, 500)], lastHand: null, tableOver: false })).toEqual([]);
  });

  it("with two left, the one who goes out is second and the other, the last with chips, wins", () => {
    expect(computeStandings({ seats: [seat(0, 0), seat(1, 1000)], lastHand: lastHand([[0, 400], [1, 400]]), tableOver: false })).toEqual([
      { seatNumber: 0, finishPlace: 2, bustedHandOrdinal: 4 },
      { seatNumber: 1, finishPlace: 1, bustedHandOrdinal: null },
    ]);
  });

  it("a player who went out in a hand the last hand does not show has a place but no hand number", () => {
    expect(computeStandings({ seats: [seat(0, 0), seat(1, 400), seat(2, 600)], lastHand: lastHand([[1, 100], [2, 100]]), tableOver: false })).toEqual([
      { seatNumber: 0, finishPlace: 3, bustedHandOrdinal: null },
    ]);
  });

  it("never touches a seat that already has its place", () => {
    expect(computeStandings({ seats: [seat(0, 0, 3), seat(1, 400, null), seat(2, 600, null)], lastHand: null, tableOver: true })).toEqual([
      { seatNumber: 2, finishPlace: 1, bustedHandOrdinal: null },
      { seatNumber: 1, finishPlace: 2, bustedHandOrdinal: null },
    ]);
  });

  it("a lone seat is not a game that was won", () => {
    expect(computeStandings({ seats: [seat(0, 1000)], lastHand: null, tableOver: false })).toEqual([]);
  });
});
