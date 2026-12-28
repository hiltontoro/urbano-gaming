import { describe, expect, it } from "vitest";

import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import {
  createConfesiones,
  createSumazo,
  readRoom,
  readSumazo,
  SUMAZO_COMMAND_NAMES,
  sumazoCommand,
  type PartyHttpEnv,
} from "../lib/party/http/handlers";
import { ConfesionesService } from "../lib/party/service/confesionesService";
import { ImpostorService } from "../lib/party/service/impostorService";
import { PapelitosService } from "../lib/party/service/papelitosService";
import { PartyService } from "../lib/party/service/partyService";
import { PizarrazoService } from "../lib/party/service/pizarrazoService";
import { PuraPajaService } from "../lib/party/service/puraPajaService";
import { SumazoService } from "../lib/party/service/sumazoService";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { isAdjacent, replay } from "../lib/sumazo/board";
import type { Move } from "../lib/sumazo/types";

/** Sumazo through the real HTTP handlers, the way the phones use it. */

const NAMES = ["Hosta", "Ana", "Beto", "Caro", "Dani", "Eli", "Fito", "Gabi", "Hugo", "Iris",
  "Juan", "Kira", "Lalo", "Mimi", "Nando", "Olga", "Pepe", "Quique", "Rosa", "Saul"];

async function room(count: number) {
  const repo = new InMemoryPartyRepository(new InMemoryRoomStore());
  const service = new PartyService({ repo, newRoomCode: () => "SUMA22" });
  const logged: string[] = [];
  const clock = { at: 5_000_000 };
  const env: PartyHttpEnv = {
    service,
    papelitos: new PapelitosService({ party: service, repo }),
    impostor: new ImpostorService({ party: service, repo, pause: async () => {} }),
    pizarrazo: new PizarrazoService({ party: service, repo, pause: async () => {} }),
    confesiones: new ConfesionesService({ party: service, repo, pause: async () => {} }),
    puraPaja: new PuraPajaService({ party: service, repo, pause: async () => {} }),
    sumazo: new SumazoService({ party: service, repo, pause: async () => {}, now: () => clock.at }),
    resolveAccount: async () => ({ status: "guest" }),
    logError: (message, error) => {
      logged.push(`${message}: ${String(error)}`);
    },
  };
  const host = await service.createRoom({ displayName: NAMES[0] });
  const seats = [{ id: host.memberId, token: host.token }];
  for (const name of NAMES.slice(1, count)) {
    const entry = await service.joinRoom({ roomCode: "SUMA22", displayName: name });
    seats.push({ id: entry.memberId, token: entry.token });
  }
  const request = (token: string, body?: unknown) =>
    new Request("http://sala.test/api/party/sumazo", {
      method: body === undefined ? "GET" : "POST",
      headers: { "X-Party-Token": token },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  const answer = async (response: Promise<Response>) => {
    const r = await response;
    return { status: r.status, ...((await r.json()) as any) };
  };
  return {
    env,
    repo,
    seats,
    logged,
    clock,
    read: (i: number) => answer(readSumazo(env, request(seats[i].token))),
    deal: (i: number, body: unknown = {}) => answer(createSumazo(env, request(seats[i].token, body))),
    send: (i: number, command: string, body: unknown) => answer(sumazoCommand(env, request(seats[i].token, body), command)),
    roomView: (i: number) => answer(readRoom(env, request(seats[i].token))),
    other: (i: number) => answer(createConfesiones(env, request(seats[i].token, {}))),
    stored: async () => (await repo.getLatestSumazoMatch((await repo.getRoomByCode("SUMA22"))!.id))!.match,
  };
}

/** `count` moves the board in a view allows, from the start of the round. */
function movesFrom(view: any, count: number): Move[] {
  const moves: Move[] = [];
  const start = { cells: view.round.board.cells as number[], incoming: view.round.board.incoming as number[][] };
  while (moves.length < count) {
    const { cells } = replay(start, moves);
    let found: Move | null = null;
    for (let a = 0; a < 25 && !found; a++) for (let b = 0; b < 25 && !found; b++) if (isAdjacent(a, b) && cells[a] === cells[b]) found = [a, b];
    if (!found) break;
    moves.push(found);
  }
  return moves;
}

async function dealt(count: number) {
  const t = await room(count);
  const created = await t.deal(0);
  expect(created.status).toBe(201);
  t.clock.at += 5000; // past the countdown
  return { ...t, matchId: created.match.id as string };
}

describe("Sumazo over HTTP", () => {
  it("deals to everybody in the room, says so in the room's view and blocks other games", async () => {
    const t = await dealt(4);
    const view = await t.read(2);
    expect(view.match).toMatchObject({ game: "SUMAZO", status: "PLAYING", you: { playing: true }, rounds: 3 });
    expect(view.match.players.map((p: any) => p.displayName)).toEqual(NAMES.slice(0, 4));
    expect(view.match.round).toMatchObject({ number: 1, over: false, startsInMs: -1000, endsInMs: 119000 });
    expect((await t.roomView(3)).room.match).toMatchObject({ game: "SUMAZO", status: "PLAYING" });
    expect((await t.other(0)).error).toBe("MATCH_ACTIVE");
  });

  it("lets only the runner deal, to people who are in the room", async () => {
    const t = await room(3);
    expect(await t.deal(1)).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id] })).toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id, "nobody"] })).toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect((await t.deal(0, "not json")).status).toBe(400);
    const some = await t.deal(0, { playerIds: [t.seats[1].id, t.seats[2].id] });
    expect(some.match.you.playing).toBe(false);
    expect(some.match.round.board).toBeNull(); // watching
    expect(await t.send(0, "play", { matchId: some.match.id, round: 1, moves: [] })).toMatchObject({ status: 403, error: "NOT_A_PLAYER" });
  });

  it("keeps the score itself and answers each phone with its own board only", async () => {
    const t = await dealt(3);
    const moves = movesFrom((await t.read(1)).match, 3);
    const answer = await t.send(1, "play", { matchId: t.matchId, round: 1, moves });
    expect(answer.status).toBe(200);
    expect(answer.match.round.board.moves).toEqual(moves);
    const stored = await t.stored();
    expect(stored.round!.played[t.seats[1].id].score).toBe(replay(stored.round!, moves).score);
    expect((await t.read(2)).match.round.board.moves).toEqual([]);

    expect(await t.send(1, "play", { matchId: t.matchId, round: 1, moves: [[0, 24]] })).toMatchObject({ status: 409, error: "MOVES_OUT_OF_SYNC" });
    expect(await t.send(2, "play", { matchId: t.matchId, round: 1, moves: [[0, 24]] })).toMatchObject({ status: 400, error: "INVALID_MOVE" });
    expect(await t.send(2, "play", { matchId: "another", round: 1, moves: [] })).toMatchObject({ status: 404, error: "MATCH_NOT_FOUND" });
    expect(await t.send(2, "fly", { matchId: t.matchId })).toMatchObject({ status: 404, error: "UNKNOWN_COMMAND" });
    expect((await t.send(2, "play", "{")).status).toBe(400);
    expect(SUMAZO_COMMAND_NAMES).toEqual(["play", "next", "end", "cancel"]);
    expect(t.logged).toEqual([]);
  });

  it("loses nobody's moves when twenty phones send at the same moment", async () => {
    const t = await dealt(20);
    const view = (await t.read(0)).match;
    const moves = movesFrom(view, 4);
    const answers = await Promise.all(t.seats.map((_, i) => t.send(i, "play", { matchId: t.matchId, round: 1, moves })));
    expect(answers.map((a) => a.status)).toEqual(t.seats.map(() => 200));
    const stored = await t.stored();
    expect(Object.keys(stored.round!.played)).toHaveLength(20);
    expect(t.logged).toEqual([]);
  });

  it("plays a whole match: three tables, then the winner", async () => {
    const t = await dealt(2);
    for (let number = 1; number <= 3; number++) {
      const view = (await t.read(1)).match;
      expect(view.round.number).toBe(number);
      await t.send(1, "play", { matchId: t.matchId, round: number, moves: movesFrom(view, 5) });
      // Too early to move on: nothing happens.
      expect((await t.send(0, "next", { matchId: t.matchId, round: number })).match.round).toMatchObject({ number, over: false });
      t.clock.at += 124_000;
      const table = (await t.read(0)).match;
      expect(table.round.over).toBe(true);
      expect(table.players[1].roundScore).toBeGreaterThan(0);
      expect(await t.send(1, "next", { matchId: t.matchId, round: number })).toMatchObject({ status: 403, error: "NOT_HOST" });
      expect((await t.send(0, "next", { matchId: t.matchId, round: number })).status).toBe(200);
      t.clock.at += 5000;
    }
    const end = (await t.read(1)).match;
    expect(end).toMatchObject({ status: "FINISHED", endReason: "COMPLETED", round: null, winnerIds: [t.seats[1].id], tie: false });
    expect((await t.roomView(1)).room.match).toMatchObject({ game: "SUMAZO", status: "FINISHED" });
    expect(await t.send(1, "play", { matchId: t.matchId, round: 3, moves: [] })).toMatchObject({ status: 409, error: "MATCH_CLOSED" });
  });

  it("may be ended after a table or cancelled, and needs a seat", async () => {
    const t = await dealt(2);
    t.clock.at += 124_000;
    const ended = await t.send(0, "end", { matchId: t.matchId, round: 1 });
    expect(ended.match).toMatchObject({ status: "FINISHED", endReason: "ENDED_EARLY", tie: true });
    const again = await t.deal(0);
    expect(again.status).toBe(201);
    const cancelled = await t.send(0, "cancel", { matchId: again.match.id });
    expect(cancelled.match).toMatchObject({ status: "CANCELLED", round: null });
    const none = await answerWithoutSeat(t.env);
    expect(none).toBe(401);
  });
});

async function answerWithoutSeat(env: PartyHttpEnv) {
  const response = await readSumazo(env, new Request("http://sala.test/api/party/sumazo"));
  return response.status;
}

describe("a new group match", () => {
  it("is refused by the route: Sumazo is a solo game now", async () => {
    const { POST } = await import("../app/api/party/sumazo/route");
    const response = await POST();
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: "GAME_RETIRED" });
  });
});
