import { describe, expect, it } from "vitest";

import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import {
  CONFESIONES_COMMAND_NAMES,
  confesionesCommand,
  createConfesiones,
  readConfesiones,
  readRoom,
  type PartyHttpEnv,
} from "../lib/party/http/handlers";
import { ConfesionesService } from "../lib/party/service/confesionesService";
import { PuraPajaService } from "../lib/party/service/puraPajaService";
import { SumazoService } from "../lib/party/service/sumazoService";
import { ImpostorService } from "../lib/party/service/impostorService";
import { PapelitosService } from "../lib/party/service/papelitosService";
import { PartyService } from "../lib/party/service/partyService";
import { PizarrazoService } from "../lib/party/service/pizarrazoService";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { ANSWER_SECONDS } from "../lib/confesiones/types";

/** Confesiones through the real HTTP handlers, the way the phones use it. */

const NAMES = ["Hosta", "Ana", "Beto", "Caro", "Dani", "Eli", "Fito", "Gabi", "Hugo", "Iris",
  "Juan", "Kira", "Lalo", "Mimi", "Nando", "Olga", "Pepe", "Quique", "Rosa", "Saul"];

async function room(count: number) {
  const repo = new InMemoryPartyRepository(new InMemoryRoomStore());
  const service = new PartyService({ repo, newRoomCode: () => "CONFE2" });
  const clock = { at: 1_800_000_000_000 };
  const now = () => clock.at;
  const env: PartyHttpEnv = {
    service,
    papelitos: new PapelitosService({ party: service, repo, now }),
    impostor: new ImpostorService({ party: service, repo, now, pause: async () => {} }),
    pizarrazo: new PizarrazoService({ party: service, repo, now, pause: async () => {} }),
    confesiones: new ConfesionesService({ party: service, repo, now, pause: async () => {} }),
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
    const entry = await service.joinRoom({ roomCode: "CONFE2", displayName: name });
    seats.push({ id: entry.memberId, token: entry.token });
  }
  const request = (token: string, body?: unknown) =>
    new Request("http://sala.test/api/party/confesiones", {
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
    clock,
    read: (i: number) => answer(readConfesiones(env, request(seats[i].token))),
    deal: (i: number, body: unknown = {}) => answer(createConfesiones(env, request(seats[i].token, body))),
    send: (i: number, command: string, body: Record<string, unknown>) =>
      answer(confesionesCommand(env, request(seats[i].token, body), command)),
    roomView: (i: number) => answer(readRoom(env, request(seats[i].token))),
  };
}

async function dealt(count: number, body: Record<string, unknown> = {}) {
  const t = await room(count);
  const created = await t.deal(0, body);
  expect(created.status).toBe(201);
  return { ...t, matchId: created.match.id as string };
}

describe("Confesiones over HTTP", () => {
  it("deals to everybody in the room and says so in the room's view", async () => {
    const t = await dealt(6, { level: 2 });
    const views = await Promise.all(t.seats.map((_, i) => t.read(i)));
    for (const v of views) {
      expect(v.match).toMatchObject({
        game: "CONFESIONES",
        status: "PLAYING",
        phase: "ANSWER",
        level: 2,
        phraseNumber: 1,
        phraseTotal: 10,
        word: "PECADO",
        answererCount: 6,
      });
      expect(v.match.phrase.level).toBe(2);
    }
    expect((await t.roomView(0)).room.match).toEqual({ game: "CONFESIONES", status: "PLAYING" });
  });

  it("keeps every answer secret until the reveal, then shows who got a letter", async () => {
    const t = await dealt(4);
    expect((await t.send(0, "answer", { matchId: t.matchId, seq: 1, answer: "YES" })).status).toBe(200);
    expect((await t.send(1, "answer", { matchId: t.matchId, seq: 1, answer: "NO" })).status).toBe(200);
    for (const i of [2, 3]) {
      const wire = JSON.stringify(await t.read(i));
      expect(wire).not.toMatch(/"YES"|"NO"/);
      expect(wire).not.toContain("answers");
    }
    expect((await t.read(0)).match.you.answered).toBe("YES");
    expect((await t.read(2)).match.answeredIds).toEqual([t.seats[0].id, t.seats[1].id]);

    await t.send(2, "answer", { matchId: t.matchId, seq: 1, answer: "NO" });
    const end = await t.send(3, "answer", { matchId: t.matchId, seq: 1, answer: "YES" });
    expect(end.match).toMatchObject({ phase: "REVEAL" });
    expect(end.match.last).toMatchObject({ seq: 1, yesIds: [t.seats[0].id, t.seats[3].id], lateIds: [], outIds: [] });
    expect(end.match.players.map((p: any) => p.letters)).toEqual([1, 0, 0, 1]);
    expect(JSON.stringify(await t.read(2))).not.toContain('"answers"');
  });

  it("takes the answers of twenty phones arriving at once", async () => {
    const t = await dealt(20);
    const answers = await Promise.all(
      t.seats.map((_, i) => t.send(i, "answer", { matchId: t.matchId, seq: 1, answer: i < 5 ? "YES" : "NO" }))
    );
    expect(answers.map((a) => a.status)).toEqual(Array(20).fill(200));
    const after = (await t.read(0)).match;
    expect(after.phase).toBe("REVEAL");
    expect(after.last.yesIds).toHaveLength(5);
    expect(after.players.filter((p: any) => p.letters === 1)).toHaveLength(5);
  });

  it("moves on to the next phrase from the level whoever runs the room picks", async () => {
    const t = await dealt(3, { level: 1 });
    for (let i = 0; i < 3; i++) await t.send(i, "answer", { matchId: t.matchId, seq: 1, answer: "NO" });
    expect(await t.send(1, "next", { matchId: t.matchId, seq: 1, level: 3 })).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.send(0, "next", { matchId: t.matchId, seq: 1, level: 9 })).toMatchObject({ status: 400, error: "INVALID_CONFIG" });
    const next = await t.send(0, "next", { matchId: t.matchId, seq: 1, level: 3 });
    expect(next.match).toMatchObject({ phase: "ANSWER", level: 3, phraseNumber: 2 });
    expect(next.match.phrase.level).toBe(3);
    expect(next.match.last).toMatchObject({ seq: 1 });
  });

  it("reveals when the server's clock says time is up, whoever asks; a phone cannot make time pass", async () => {
    const t = await dealt(4);
    await t.send(1, "answer", { matchId: t.matchId, seq: 1, answer: "NO" });
    // too early: nothing happens
    t.clock.at += 5_000;
    expect((await t.send(2, "time-up", { matchId: t.matchId })).match).toMatchObject({ phase: "ANSWER", msLeft: (ANSWER_SECONDS - 5) * 1000 });
    t.clock.at += ANSWER_SECONDS * 1000;
    const late = await t.send(3, "time-up", { matchId: t.matchId });
    expect(late.match.phase).toBe("REVEAL");
    expect(late.match.last).toMatchObject({ yesIds: [], lateIds: [t.seats[0].id, t.seats[2].id, t.seats[3].id] });
    // it was saved, not just computed for that phone
    const room_ = await t.repo.getRoomByCode("CONFE2");
    const stored = (await t.repo.getLatestConfesionesMatch(room_!.id))!.match;
    expect(stored.phase).toBe("REVEAL");
    expect(stored.players.map((p) => p.letters)).toEqual([1, 0, 1, 1]);
    // and a second time-up changes nothing
    expect(((await t.send(0, "time-up", { matchId: t.matchId })).match).last.seq).toBe(1);
  });

  it("lets only the chosen people play, and whoever sits out can only watch", async () => {
    const t = await room(5);
    const created = await t.deal(0, { playerIds: t.seats.slice(0, 4).map((s) => s.id) });
    expect(created.match.players).toHaveLength(4);
    const outside = (await t.read(4)).match;
    expect(outside.you).toMatchObject({ playing: false, answered: null });
    expect((await t.send(4, "answer", { matchId: created.match.id, seq: 1, answer: "NO" })).status).toBe(403);
  });

  it("refuses somebody who is out, and does not wait for them", async () => {
    const t = await dealt(4);
    for (let n = 1; n <= 6; n++) {
      for (let i = 0; i < 4; i++) {
        const sent = await t.send(i, "answer", { matchId: t.matchId, seq: n, answer: i === 0 ? "YES" : "NO" });
        expect(sent.status, `phrase ${n} seat ${i}`).toBe(200);
      }
      if (n < 6) expect((await t.send(0, "next", { matchId: t.matchId, seq: n })).status).toBe(200);
    }
    const view = (await t.read(0)).match;
    expect(view.players[0]).toMatchObject({ letters: 6, out: true });
    expect((await t.send(0, "next", { matchId: t.matchId, seq: 6 })).match.phraseNumber).toBe(7);
    expect(await t.send(0, "answer", { matchId: t.matchId, seq: 7, answer: "NO" })).toMatchObject({ status: 403, error: "PLAYER_OUT" });
    for (const i of [1, 2, 3]) await t.send(i, "answer", { matchId: t.matchId, seq: 7, answer: "NO" });
    expect((await t.read(1)).match.phase).toBe("REVEAL");
  });

  it("answers each refusal with its own status and code", async () => {
    const t = await room(4);
    expect(await t.deal(1)).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.deal(0, { level: 4 })).toMatchObject({ status: 400, error: "INVALID_CONFIG" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id, t.seats[1].id] })).toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect(await t.deal(0, { playerIds: [t.seats[0].id, "nadie", t.seats[1].id] }))
      .toMatchObject({ status: 400, error: "INVALID_PLAYERS" });
    expect((await t.read(1)).match).toBeNull();
    const created = await t.deal(0);
    expect(await t.deal(0)).toMatchObject({ status: 409, error: "MATCH_ACTIVE" });
    const id = created.match.id;
    expect(await t.send(0, "answer", { matchId: "otra", seq: 1, answer: "NO" })).toMatchObject({ status: 404, error: "MATCH_NOT_FOUND" });
    expect(await t.send(0, "constructor", { matchId: id })).toMatchObject({ status: 404, error: "UNKNOWN_COMMAND" });
    expect(await t.send(0, "answer", {})).toMatchObject({ status: 400, error: "INVALID_BODY" });
    expect(await t.send(0, "answer", { matchId: id, seq: 1, answer: "TAL VEZ" })).toMatchObject({ status: 400, error: "INVALID_ANSWER" });
    expect((await t.send(0, "answer", { matchId: id, seq: 1, answer: "YES" })).status).toBe(200);
    expect(await t.send(0, "answer", { matchId: id, seq: 1, answer: "NO" })).toMatchObject({ status: 409, error: "ALREADY_ANSWERED" });
    expect(await t.send(1, "reveal", { matchId: id, seq: 1 })).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect(await t.send(1, "cancel", { matchId: id })).toMatchObject({ status: 403, error: "NOT_HOST" });
    expect((await t.send(0, "cancel", { matchId: id })).match.status).toBe("CANCELLED");
    expect(await t.send(0, "answer", { matchId: id, seq: 1, answer: "NO" })).toMatchObject({ status: 409, error: "MATCH_CLOSED" });
    expect(CONFESIONES_COMMAND_NAMES).toEqual(["answer", "time-up", "reveal", "next", "cancel"]);
  });

  it("does not deal the previous match's phrases again in the same room", async () => {
    const t = await room(3);
    let previous = "";
    for (let i = 0; i < 25; i++) {
      const created = await t.deal(0, { level: 1 });
      const roomId = (await t.repo.getRoomByCode("CONFE2"))!.id;
      const phraseId = (await t.repo.getLatestConfesionesMatch(roomId))!.match.open!.phraseId;
      expect(phraseId).not.toBe(previous);
      previous = phraseId;
      await t.send(0, "cancel", { matchId: created.match.id });
    }
  });
});
