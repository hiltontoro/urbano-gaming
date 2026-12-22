import { describe, expect, it } from "vitest";

import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import {
  createConfesiones,
  createPuraPaja,
  PURA_PAJA_COMMAND_NAMES,
  puraPajaCommand,
  readPuraPaja,
  readRoom,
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

/** Pura Paja through the real HTTP handlers, the way the phones use it. */

const NAMES = ["Hosta", "Ana", "Beto", "Caro", "Dani", "Eli", "Fito", "Gabi", "Hugo", "Iris",
  "Juan", "Kira", "Lalo", "Mimi", "Nando", "Olga", "Pepe", "Quique", "Rosa", "Saul"];

async function room(count: number) {
  const repo = new InMemoryPartyRepository(new InMemoryRoomStore());
  const service = new PartyService({ repo, newRoomCode: () => "PAJA22" });
  const logged: string[] = [];
  const env: PartyHttpEnv = {
    service,
    papelitos: new PapelitosService({ party: service, repo }),
    impostor: new ImpostorService({ party: service, repo, pause: async () => {} }),
    pizarrazo: new PizarrazoService({ party: service, repo, pause: async () => {} }),
    confesiones: new ConfesionesService({ party: service, repo, pause: async () => {} }),
    puraPaja: new PuraPajaService({ party: service, repo, pause: async () => {} }),
    sumazo: new SumazoService({ party: service, repo, pause: async () => {} }),
    resolveAccount: async () => ({ status: "guest" }),
    logError: (message, error) => {
      logged.push(`${message}: ${String(error)}`);
    },
  };
  const host = await service.createRoom({ displayName: NAMES[0] });
  const seats = [{ id: host.memberId, token: host.token }];
  for (const name of NAMES.slice(1, count)) {
    const entry = await service.joinRoom({ roomCode: "PAJA22", displayName: name });
    seats.push({ id: entry.memberId, token: entry.token });
  }
  const request = (token: string, body?: unknown) =>
    new Request("http://sala.test/api/party/pura-paja", {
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
    read: (i: number) => answer(readPuraPaja(env, request(seats[i].token))),
    deal: (i: number, body: unknown = {}) => answer(createPuraPaja(env, request(seats[i].token, body))),
    send: (i: number, command: string, body: unknown) => answer(puraPajaCommand(env, request(seats[i].token, body), command)),
    roomView: (i: number) => answer(readRoom(env, request(seats[i].token))),
    other: (i: number) => answer(createConfesiones(env, request(seats[i].token, {}))),
    stored: async () => (await repo.getLatestPuraPajaMatch((await repo.getRoomByCode("PAJA22"))!.id))!.match,
  };
}

const texts = (i: number) => ({ truth1: `verdad A de ${i}`, truth2: `verdad B de ${i}`, lie: `paja de ${i}` });

async function dealt(count: number) {
  const t = await room(count);
  const created = await t.deal(0);
  expect(created.status).toBe(201);
  return { ...t, matchId: created.match.id as string };
}

async function turnsStarted(count: number) {
  const t = await dealt(count);
  for (let i = 0; i < count; i++) expect((await t.send(i, "write", { matchId: t.matchId, ...texts(i) })).status).toBe(200);
  expect((await t.send(0, "start", { matchId: t.matchId })).status).toBe(200);
  return t;
}

describe("Pura Paja over HTTP", () => {
  it("deals to everybody in the room and says so in the room's view", async () => {
    const t = await dealt(5);
    for (let i = 0; i < 5; i++) {
      expect((await t.read(i)).match).toMatchObject({ game: "PURA_PAJA", status: "PLAYING", phase: "WRITE", you: { playing: true, written: null } });
    }
    expect((await t.roomView(0)).room.match).toEqual({ game: "PURA_PAJA", status: "PLAYING" });
  });

  it("is dealt only by whoever runs the room, with 3 to 20 of the people in it", async () => {
    const t = await room(4);
    expect(await t.deal(1)).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id, t.seats[1].id] })).toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id, t.seats[1].id, "nobody"] })).toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect(await t.deal(0, { playerIds: "all" })).toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    const three = await t.deal(0, { playerIds: t.seats.slice(0, 3).map((s) => s.id) });
    expect(three.status).toBe(201);
    expect((await t.read(3)).match.you.playing).toBe(false);
    expect(await t.send(3, "write", { matchId: three.match.id, ...texts(3) })).toMatchObject({ status: 403, error: "NOT_A_PLAYER" });
    expect(await t.deal(0)).toMatchObject({ status: 409, error: "MATCH_ACTIVE" });
    expect(await t.other(0)).toMatchObject({ status: 409, error: "MATCH_ACTIVE" });
  });

  it("answers each refusal with its own status", async () => {
    const t = await dealt(3);
    const at = { matchId: t.matchId };
    expect(await t.send(1, "write", { ...at, ...texts(1), lie: "" })).toMatchObject({ status: 400, error: "INVALID_STATEMENT" });
    expect(await t.send(1, "write", { ...at, ...texts(1), lie: "verdad A de 1" })).toMatchObject({ status: 400, error: "REPEATED_STATEMENT" });
    expect(await t.send(1, "start", at)).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.send(0, "start", at)).toMatchObject({ status: 409, error: "NOT_ENOUGH_WRITERS" });
    for (let i = 0; i < 3; i++) await t.send(i, "write", { ...at, ...texts(i) });
    await t.send(0, "start", at);
    expect(await t.send(1, "write", { ...at, ...texts(1) })).toMatchObject({ status: 409, error: "WRITING_CLOSED" });
    const authorId = (await t.stored()).open!.authorId;
    const author = t.seats.findIndex((s) => s.id === authorId);
    const voter = (author + 1) % 3;
    expect(await t.send(author, "vote", { ...at, seq: 1, choice: 0 })).toMatchObject({ status: 403, error: "OWN_TURN" });
    expect(await t.send(voter, "vote", { ...at, seq: 1, choice: 7 })).toMatchObject({ status: 400, error: "INVALID_VOTE" });
    expect(await t.send(1, "reveal", { ...at, seq: 1 })).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.send(0, "vote", { matchId: "another", seq: 1, choice: 0 })).toMatchObject({ status: 404, error: "MATCH_NOT_FOUND" });
    expect(await t.send(0, "shout", at)).toMatchObject({ status: 404, error: "UNKNOWN_COMMAND" });
    expect(await t.send(0, "vote", { seq: 1, choice: 0 })).toMatchObject({ status: 400, error: "INVALID_BODY" });
    expect(await t.send(0, "vote", "not json")).toMatchObject({ status: 400, error: "INVALID_BODY" });
    expect(PURA_PAJA_COMMAND_NAMES).toEqual(["write", "start", "vote", "reveal", "next", "skip", "end", "cancel"]);
    expect(t.logged).toEqual([]);
  });

  it("keeps the lie and the votes off the wire until the reveal", async () => {
    const t = await turnsStarted(4);
    const m = await t.stored();
    const author = t.seats.findIndex((s) => s.id === m.open!.authorId);
    const [first, second, third] = [0, 1, 2, 3].filter((i) => i !== author);
    await t.send(first, "vote", { matchId: t.matchId, seq: 1, choice: m.open!.lieIndex });
    await t.send(second, "vote", { matchId: t.matchId, seq: 1, choice: (m.open!.lieIndex + 1) % 3 });
    for (let i = 0; i < 4; i++) {
      const wire = JSON.stringify(await t.read(i));
      expect(wire).not.toContain("lieIndex");
      expect(wire).not.toContain('"votes"');
      expect(wire).not.toContain("submissions");
      for (let other = 0; other < 4; other++) if (other !== author) expect(wire).not.toContain(`paja de ${other}`);
    }
    expect((await t.read(first)).match.turn.yourVote).toBe(m.open!.lieIndex);
    expect((await t.read(third)).match.turn).toMatchObject({ yourVote: null, voterCount: 3 });

    const shown = await t.send(0, "reveal", { matchId: t.matchId, seq: 1 });
    expect(shown.match.last).toMatchObject({ lieIndex: m.open!.lieIndex, spottedIds: [t.seats[first].id], fooledIds: [t.seats[second].id] });
  });

  it("takes the texts and the votes of twenty phones arriving at once", async () => {
    const t = await dealt(20);
    const writes = await Promise.all(t.seats.map((_, i) => t.send(i, "write", { matchId: t.matchId, ...texts(i) })));
    expect(writes.map((w) => w.status)).toEqual(Array(20).fill(200));
    expect((await t.read(0)).match.wroteIds).toHaveLength(20);
    await t.send(0, "start", { matchId: t.matchId });
    const authorId = (await t.stored()).open!.authorId;
    const voters = t.seats.map((_, i) => i).filter((i) => t.seats[i].id !== authorId);
    const votes = await Promise.all(voters.map((i) => t.send(i, "vote", { matchId: t.matchId, seq: 1, choice: i % 3 })));
    expect(votes.map((v) => v.status)).toEqual(Array(19).fill(200));
    expect((await t.read(0)).match.turn.votedIds).toHaveLength(19);
  });

  it("plays to the end and then holds nothing anybody wrote", async () => {
    const t = await turnsStarted(3);
    for (let seq = 1; seq <= 3; seq++) {
      await t.send(0, "reveal", { matchId: t.matchId, seq });
      expect((await t.send(0, "next", { matchId: t.matchId, seq })).status).toBe(200);
    }
    const final = (await t.read(1)).match;
    expect(final).toMatchObject({ status: "FINISHED", endReason: "COMPLETED", tie: true, turn: null, last: null });
    expect(JSON.stringify(await t.stored())).not.toContain("paja de");
    expect((await t.roomView(0)).room.match).toEqual({ game: "PURA_PAJA", status: "FINISHED" });
    // and another game can be dealt over it
    expect((await t.other(0)).status).toBe(201);
  });

  it("can be skipped, ended early and cancelled by whoever runs the room", async () => {
    const t = await turnsStarted(3);
    expect(await t.send(1, "skip", { matchId: t.matchId, seq: 1 })).toMatchObject({ status: 403 });
    expect((await t.send(0, "skip", { matchId: t.matchId, seq: 1 })).match.turn.seq).toBe(2);
    await t.send(0, "reveal", { matchId: t.matchId, seq: 2 });
    expect((await t.send(0, "end", { matchId: t.matchId, seq: 2 })).match).toMatchObject({ status: "FINISHED", endReason: "ENDED_EARLY" });

    const again = await t.deal(0);
    expect((await t.send(0, "cancel", { matchId: again.match.id })).match.status).toBe("CANCELLED");
    expect((await t.roomView(0)).room.match).toMatchObject({ status: "CANCELLED" });
  });

  it("refuses a token that is not a seat in the room", async () => {
    const t = await dealt(3);
    const stranger = await readPuraPaja(t.env, new Request("http://sala.test/api/party/pura-paja", { headers: { "X-Party-Token": "nope" } }));
    expect(stranger.status).toBe(401);
  });
});
