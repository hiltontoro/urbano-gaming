import { describe, expect, it } from "vitest";

import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import {
  IMPOSTOR_COMMAND_NAMES,
  createImpostor,
  impostorCommand,
  readImpostor,
  readRoom,
  type PartyHttpEnv,
} from "../lib/party/http/handlers";
import { ConfesionesService } from "../lib/party/service/confesionesService";
import { PuraPajaService } from "../lib/party/service/puraPajaService";
import { SumazoService } from "../lib/party/service/sumazoService";
import { ImpostorService } from "../lib/party/service/impostorService";
import { PizarrazoService } from "../lib/party/service/pizarrazoService";
import { PapelitosService } from "../lib/party/service/papelitosService";
import { PartyService } from "../lib/party/service/partyService";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { findWord } from "../lib/impostor/words";

/** Impostor through the real HTTP handlers, the way the phones use it. */

const NAMES = ["Hosta", "Ana", "Beto", "Caro", "Dani", "Eli", "Fito", "Gabi", "Hugo", "Iris",
  "Juan", "Kira", "Lalo", "Mimi", "Nando", "Olga", "Pepe", "Quique", "Rosa", "Saul"];

async function room(count: number) {
  const repo = new InMemoryPartyRepository(new InMemoryRoomStore());
  const service = new PartyService({ repo, newRoomCode: () => "IMPOS2" });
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
      throw new Error(`${message}: ${String(error)}`);
    },
  };
  const host = await service.createRoom({ displayName: NAMES[0] });
  const seats = [{ id: host.memberId, token: host.token }];
  for (const name of NAMES.slice(1, count)) {
    const entry = await service.joinRoom({ roomCode: "IMPOS2", displayName: name });
    seats.push({ id: entry.memberId, token: entry.token });
  }
  const request = (token: string, body?: unknown) =>
    new Request("http://sala.test/api/party/impostor", {
      method: body === undefined ? "GET" : "POST",
      headers: { "X-Party-Token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const answer = async (response: Promise<Response>) => {
    const r = await response;
    return { status: r.status, ...((await r.json()) as any) };
  };
  return {
    env,
    repo,
    seats,
    read: (i: number) => answer(readImpostor(env, request(seats[i].token))),
    deal: (i: number, body: unknown = {}) => answer(createImpostor(env, request(seats[i].token, body))),
    send: (i: number, command: string, body: Record<string, unknown>) =>
      answer(impostorCommand(env, request(seats[i].token, body), command)),
    roomView: (i: number) => answer(readRoom(env, request(seats[i].token))),
  };
}

/** Deals a match and says which seats are the impostors, by asking every phone what its own card is. */
async function dealt(count: number, body: Record<string, unknown> = {}) {
  const t = await room(count);
  const created = await t.deal(0, body);
  expect(created.status).toBe(201);
  const views = await Promise.all(t.seats.map((_, i) => t.read(i)));
  const impostors = views.flatMap((v, i) => (v.match.you.impostor ? [i] : []));
  const innocents = views.flatMap((v, i) => (v.match.you.impostor === false ? [i] : []));
  return { ...t, matchId: created.match.id as string, impostors, innocents };
}

describe("Impostor over HTTP", () => {
  it("deals to everybody in the room and tells no impostor the word", async () => {
    const t = await dealt(6);
    expect(t.impostors).toHaveLength(1);
    expect(t.innocents).toHaveLength(5);
    const word = findWord((await t.repo.getLatestImpostorMatch((await t.repo.getRoomByCode("IMPOS2"))!.id))!.match.wordId);
    for (let i = 0; i < 6; i++) {
      const wire = JSON.stringify(await t.read(i));
      expect(wire.includes(`"es":"${word.es}"`), `seat ${i}`).toBe(!t.impostors.includes(i));
    }
    expect((await t.roomView(0)).room.match).toEqual({ game: "IMPOSTOR", status: "PLAYING" });
  });

  it("plays to the end: an innocent out, then the impostor caught and guessing", async () => {
    const t = await dealt(7);
    const [spy] = t.impostors;
    const [first, second] = t.innocents;

    let view = (await t.send(0, "open-vote", { matchId: t.matchId, round: 1 })).match;
    const voteOut = async (target: number, voters: number[]) => {
      for (const i of voters) {
        const other = voters.find((v) => v !== target)!;
        const answer = await t.send(i, "vote", {
          matchId: t.matchId,
          voteSeq: view.vote.seq,
          targetId: t.seats[i === target ? other : target].id,
        });
        expect(answer.status, `seat ${i}`).toBe(200);
      }
      return (await t.read(0)).match;
    };

    const all = [0, 1, 2, 3, 4, 5, 6];
    view = await voteOut(first, all);
    expect(view).toMatchObject({ phase: "CLUES", round: 2, livesLeft: 1, last: { wasImpostor: false, lifeLost: true } });

    view = (await t.send(0, "open-vote", { matchId: t.matchId, round: 2 })).match;
    view = await voteOut(spy, all.filter((i) => i !== first));
    expect(view).toMatchObject({ phase: "GUESS", guess: { guesserId: t.seats[spy].id } });

    const options = (await t.read(spy)).match.guess.options;
    expect(options).toHaveLength(8);
    expect((await t.send(second, "guess", { matchId: t.matchId, wordId: options[0].id })).status).toBe(403);
    const end = await t.send(spy, "guess", { matchId: t.matchId, wordId: options[0].id });
    expect(end.match.status).toBe("FINISHED");
    expect(["GROUP", "IMPOSTORS"]).toContain(end.match.winner);
  });

  it("takes the votes of twenty phones arriving at once", async () => {
    const t = await dealt(20, { impostorCount: 4 });
    const view = (await t.send(0, "open-vote", { matchId: t.matchId, round: 1 })).match;
    const target = t.innocents[0];
    const answers = await Promise.all(
      t.seats.map((_, i) =>
        t.send(i, "vote", {
          matchId: t.matchId,
          voteSeq: view.vote.seq,
          targetId: t.seats[i === target ? t.innocents[1] : target].id,
        })
      )
    );
    expect(answers.map((a) => a.status)).toEqual(Array(20).fill(200));
    const after = (await t.read(0)).match;
    expect(after.last.outId).toBe(t.seats[target].id);
    expect(Object.keys(after.last.ballots)).toHaveLength(20);
    expect(after.livesLeft).toBe(3);
  });

  it("lets only the chosen people play, and whoever sits out sees no word", async () => {
    const t = await room(5);
    const created = await t.deal(0, { playerIds: t.seats.slice(0, 4).map((s) => s.id) });
    expect(created.match.players).toHaveLength(4);
    const outside = (await t.read(4)).match;
    expect(outside.you).toMatchObject({ playing: false, impostor: null });
    expect(outside.word).toBeNull();
    expect((await t.send(0, "open-vote", { matchId: created.match.id, round: 1 })).status).toBe(200);
    expect((await t.send(4, "vote", { matchId: created.match.id, voteSeq: 1, targetId: t.seats[0].id })).status).toBe(403);
  });

  it("answers each refusal with its own status and code", async () => {
    const t = await room(4);
    expect(await t.deal(1)).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.deal(0, { impostorCount: 2 })).toMatchObject({ status: 400, error: "INVALID_CONFIG" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id, t.seats[1].id] })).toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id, "nadie", t.seats[1].id] }))
      .toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect((await t.read(1)).match).toBeNull();
    const created = await t.deal(0);
    expect(await t.deal(0)).toMatchObject({ status: 409, error: "MATCH_ACTIVE" });
    expect(await t.send(0, "open-vote", { matchId: "otra", round: 1 })).toMatchObject({ status: 404, error: "MATCH_NOT_FOUND" });
    expect(await t.send(0, "constructor", { matchId: created.match.id })).toMatchObject({ status: 404, error: "UNKNOWN_COMMAND" });
    expect(await t.send(0, "open-vote", {})).toMatchObject({ status: 400, error: "INVALID_BODY" });
    expect(await t.send(1, "cancel", { matchId: created.match.id })).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect((await t.send(0, "cancel", { matchId: created.match.id })).match.status).toBe("CANCELLED");
    expect(IMPOSTOR_COMMAND_NAMES).toEqual(["open-vote", "vote", "close-vote", "guess", "skip-guess", "cancel"]);
  });

  it("does not deal the previous word again in the same room", async () => {
    const t = await room(3);
    let previous = "";
    for (let i = 0; i < 25; i++) {
      const created = await t.deal(0, { categories: ["FOOD"] });
      const roomId = (await t.repo.getRoomByCode("IMPOS2"))!.id;
      const wordId = (await t.repo.getLatestImpostorMatch(roomId))!.match.wordId;
      expect(wordId).not.toBe(previous);
      previous = wordId;
      await t.send(0, "cancel", { matchId: created.match.id });
    }
  });
});
