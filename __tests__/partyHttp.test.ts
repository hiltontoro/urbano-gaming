import { describe, expect, it, vi } from "vitest";

import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import {
  MATCH_COMMAND_NAMES,
  PARTY_TOKEN_HEADER,
  claimSeat,
  createPapelitosMatch,
  createRoom,
  endSession,
  findSeat,
  joinRoom,
  matchCommand,
  offerSeatRecovery,
  readMatch,
  readRoom,
  removeMember,
  transferHost,
  type AccountState,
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

const ACCOUNTS: Record<string, AccountState> = {
  "Bearer good": { status: "authenticated", accountId: "gaming-member-1", displayName: "Cuenta Ana" },
  "Bearer half": { status: "profile_incomplete" },
  "Bearer bad": { status: "invalid_token" },
};

function setup() {
  const registry = new InMemoryRoomStore();
  const repo = new InMemoryPartyRepository(registry);
  const codes = ["HTTP22", "HTTP33", "HTTP44"];
  const logged: string[] = [];
  const service = new PartyService({ repo, newRoomCode: () => codes.shift()! });
  const env: PartyHttpEnv = {
    service,
    papelitos: new PapelitosService({ party: service, repo }),
    impostor: new ImpostorService({ party: service, repo }),
    pizarrazo: new PizarrazoService({ party: service, repo }),
    confesiones: new ConfesionesService({ party: service, repo }),
    puraPaja: new PuraPajaService({ party: service, repo }),
    sumazo: new SumazoService({ party: service, repo }),
    resolveAccount: async (header) => (header ? ACCOUNTS[header] ?? { status: "invalid_token" } : { status: "guest" }),
    logError: (message) => void logged.push(message),
  };
  return { env, repo, logged };
}

function req(method: string, options: { body?: unknown; raw?: string; token?: string; auth?: string } = {}) {
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers[PARTY_TOKEN_HEADER] = options.token;
  if (options.auth) headers.authorization = options.auth;
  const body = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  return new Request("http://localhost/api/party", { method, headers, body });
}

async function read(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

async function roomWithGuest() {
  const ctx = setup();
  const host = (await read(await createRoom(ctx.env, req("POST", { body: { displayName: "Hosta" } })))).body;
  const ana = (await read(await joinRoom(ctx.env, req("POST", { body: { displayName: "Ana" } }), "HTTP22"))).body;
  return { ...ctx, host, ana };
}

describe("Party HTTP: create and join", () => {
  it("creates a room for a guest and answers with the member token once", async () => {
    const { env } = setup();
    const created = await read(await createRoom(env, req("POST", { body: { displayName: "Hosta" } })));
    expect(created.status).toBe(201);
    expect(created.body.room.code).toBe("HTTP22");
    expect(created.body.room.you).toEqual({ memberId: created.body.memberId, isHost: true });
    expect(typeof created.body.token).toBe("string");
    expect(JSON.stringify(created.body.room)).not.toContain(created.body.token);
  });

  it("links a seat to the account behind Authorization, keeping a chosen name or using the account's", async () => {
    const { env, repo } = setup();
    const own = await read(await createRoom(env, req("POST", { body: {}, auth: "Bearer good" })));
    expect(own.status).toBe(201);
    expect(own.body.room.members[0].displayName).toBe("Cuenta Ana");
    expect((await repo.getRoomByCode("HTTP22"))!.members[0].accountId).toBe("gaming-member-1");

    const chosen = await read(
      await createRoom(env, req("POST", { body: { displayName: "Apodo" }, auth: "Bearer good" }))
    );
    expect(chosen.body.room.members[0].displayName).toBe("Apodo");
    expect(JSON.stringify(chosen.body)).not.toContain("gaming-member-1");
  });

  it("tells only the signed-in caller which seat it holds", async () => {
    const { env } = setup();
    await createRoom(env, req("POST", { body: { displayName: "Apodo" }, auth: "Bearer good" }));
    const mine = await read(await findSeat(env, req("POST", { auth: "Bearer good" }), "HTTP22"));
    expect([mine.status, mine.body]).toEqual([200, { seat: { displayName: "Apodo" } }]);
    const guest = await read(await findSeat(env, req("POST"), "HTTP22"));
    expect([guest.status, guest.body]).toEqual([200, { seat: null }]);
    const bad = await read(await findSeat(env, req("POST", { auth: "Bearer bad" }), "HTTP22"));
    expect([bad.status, bad.body.error]).toEqual([401, "INVALID_ACCOUNT_TOKEN"]);
  });

  it("refuses a bad or half-made account instead of quietly treating it as a guest", async () => {
    const { env, repo } = setup();
    const bad = await read(await createRoom(env, req("POST", { body: { displayName: "X" }, auth: "Bearer bad" })));
    expect([bad.status, bad.body.error]).toEqual([401, "INVALID_ACCOUNT_TOKEN"]);
    const half = await read(await createRoom(env, req("POST", { body: { displayName: "X" }, auth: "Bearer half" })));
    expect([half.status, half.body.error]).toEqual([403, "PROFILE_INCOMPLETE"]);
    expect(await repo.getRoomByCode("HTTP22")).toBeNull();
  });

  it("answers bad input with stable codes", async () => {
    const { env } = setup();
    for (const raw of ["not json", "[]", "null", '"text"']) {
      const r = await read(await createRoom(env, req("POST", { raw })));
      expect([r.status, r.body.error], raw).toEqual([400, "INVALID_BODY"]);
    }
    const noName = await read(await createRoom(env, req("POST", { body: {} })));
    expect([noName.status, noName.body.error]).toEqual([400, "INVALID_NAME"]);
  });

  it("joins by code and refuses unknown rooms, taken names and ended sessions", async () => {
    const { env, host, ana } = await roomWithGuest();
    expect(ana.outcome).toBe("JOINED");
    expect(ana.room.you.isHost).toBe(false);
    const taken = await read(await joinRoom(env, req("POST", { body: { displayName: "ana" } }), "HTTP22"));
    expect([taken.status, taken.body.error]).toEqual([409, "NAME_TAKEN"]);
    const unknown = await read(await joinRoom(env, req("POST", { body: { displayName: "Z" } }), "NOPE22"));
    expect([unknown.status, unknown.body.error]).toEqual([404, "ROOM_NOT_FOUND"]);
    await endSession(env, req("DELETE", { token: host.token }));
    const late = await read(await joinRoom(env, req("POST", { body: { displayName: "Z" } }), "HTTP22"));
    expect([late.status, late.body.error]).toEqual([409, "ROOM_CLOSED"]);
  });
});

describe("Party HTTP: member commands", () => {
  it("reads the room only with X-Party-Token, never with Authorization", async () => {
    const { env, ana } = await roomWithGuest();
    const ok = await read(await readRoom(env, req("GET", { token: ana.token })));
    expect(ok.status).toBe(200);
    expect(ok.body.room.members.map((m: any) => m.displayName)).toEqual(["Hosta", "Ana"]);
    for (const request of [req("GET"), req("GET", { token: "nope" }), req("GET", { auth: `Bearer ${ana.token}` })]) {
      const r = await read(await readRoom(env, request));
      expect([r.status, r.body.error]).toEqual([401, "INVALID_TOKEN"]);
    }
  });

  it("lets only the host end the session, after which every token is dead", async () => {
    const { env, host, ana } = await roomWithGuest();
    const denied = await read(await endSession(env, req("DELETE", { token: ana.token })));
    expect([denied.status, denied.body.error]).toEqual([403, "NOT_HOST"]);
    const ended = await read(await endSession(env, req("DELETE", { token: host.token })));
    expect([ended.status, ended.body]).toEqual([200, { status: "CLOSED" }]);
    for (const token of [host.token, ana.token]) {
      expect((await read(await readRoom(env, req("GET", { token })))).status).toBe(401);
    }
  });

  it("removes a member for the host only", async () => {
    const { env, host, ana } = await roomWithGuest();
    const denied = await read(await removeMember(env, req("DELETE", { token: ana.token }), host.memberId));
    expect(denied.status).toBe(403);
    for (const bogus of ["not-an-id", "00000000-0000-0000-0000-000000000000"]) {
      const r = await read(await removeMember(env, req("DELETE", { token: host.token }), bogus));
      expect([r.status, r.body.error], bogus).toEqual([404, "UNKNOWN_MEMBER"]);
    }
    const done = await read(await removeMember(env, req("DELETE", { token: host.token }), ana.memberId));
    expect(done.status).toBe(200);
    expect(done.body.room.members).toHaveLength(1);
  });

  it("hands the host role over", async () => {
    const { env, host, ana } = await roomWithGuest();
    const noBody = await read(await transferHost(env, req("POST", { token: host.token, body: {} })));
    expect([noBody.status, noBody.body.error]).toEqual([400, "INVALID_BODY"]);
    const denied = await read(
      await transferHost(env, req("POST", { token: ana.token, body: { memberId: "not-an-id" } }))
    );
    expect([denied.status, denied.body.error]).toEqual([403, "NOT_HOST"]);
    const unknown = await read(
      await transferHost(env, req("POST", { token: host.token, body: { memberId: "not-an-id" } }))
    );
    expect([unknown.status, unknown.body.error]).toEqual([404, "UNKNOWN_MEMBER"]);
    const done = await read(
      await transferHost(env, req("POST", { token: host.token, body: { memberId: ana.memberId } }))
    );
    expect(done.status).toBe(200);
    expect(done.body.room.you.isHost).toBe(false);
  });

  it("hides what went wrong inside the server and logs it", async () => {
    const { env, repo, logged, ana } = await roomWithGuest();
    vi.spyOn(repo, "findMemberByTokenHash").mockRejectedValueOnce(new Error("password=hunter2 in a stack"));
    const r = await read(await readRoom(env, req("GET", { token: ana.token })));
    expect([r.status, r.body]).toEqual([500, { error: "UNEXPECTED" }]);
    expect(logged).toEqual(["READ_PARTY_ROOM failed"]);
  });
});

describe("Party HTTP: moving a seat (PR-6)", () => {
  it("gives the host a code and the new device the seat, taking the code only from the body", async () => {
    const { env, host, ana } = await roomWithGuest();
    const denied = await read(await offerSeatRecovery(env, req("POST", { token: ana.token }), host.memberId));
    expect([denied.status, denied.body.error]).toEqual([403, "NOT_HOST"]);
    const offer = await read(await offerSeatRecovery(env, req("POST", { token: host.token }), ana.memberId));
    expect(offer.status).toBe(201);
    expect(Object.keys(offer.body).sort()).toEqual(["expiresAt", "memberId", "recoveryCode"]);

    const noBody = await read(await claimSeat(env, req("POST", { raw: "nope" })));
    expect([noBody.status, noBody.body.error]).toEqual([400, "INVALID_BODY"]);
    const wrong = await read(await claimSeat(env, req("POST", { body: { recoveryCode: "x" } })));
    expect([wrong.status, wrong.body.error]).toEqual([404, "RECOVERY_INVALID"]);
    const done = await read(await claimSeat(env, req("POST", { body: { recoveryCode: offer.body.recoveryCode } })));
    expect(done.status).toBe(201);
    expect(done.body.memberId).toBe(ana.memberId);
    expect((await read(await readRoom(env, req("GET", { token: done.body.token })))).status).toBe(200);
    expect((await read(await readRoom(env, req("GET", { token: ana.token })))).status).toBe(401);
  });
});

describe("Party HTTP: match commands", () => {
  const post = (token: string, body: unknown) => req("POST", { token, body });

  it("opens a match, answers each command with the caller's view and keeps secrets per person", async () => {
    const { env, host, ana } = await roomWithGuest();
    expect((await read(await readMatch(env, req("GET", { token: ana.token })))).body).toEqual({ match: null });
    const denied = await read(await createPapelitosMatch(env, post(ana.token, {})));
    expect([denied.status, denied.body.error]).toEqual([403, "NOT_HOST"]);
    const opened = await read(await createPapelitosMatch(env, post(host.token, { config: { slipsPerPlayer: 1 } })));
    expect(opened.status).toBe(201);
    const matchId = opened.body.match.matchId;

    const joined = await read(await matchCommand(env, post(ana.token, { matchId }), "join"));
    expect(joined.status).toBe(200);
    expect(joined.body.match.viewer).toMatchObject({ memberId: ana.memberId, isPlayer: true });
    const wrote = await read(
      await matchCommand(env, post(ana.token, { matchId, slips: ["Secreto de Ana"] }), "slips")
    );
    expect(wrote.body.match.mySlips).toEqual(["Secreto de Ana"]);
    const seen = await read(await readMatch(env, req("GET", { token: host.token })));
    expect(JSON.stringify(seen.body)).not.toContain("Secreto");
  });

  it("answers with stable codes: wrong input 400, not yours 403, wrong moment 409, gone 404", async () => {
    const { env, host, ana } = await roomWithGuest();
    const { body } = await read(await createPapelitosMatch(env, post(host.token, {})));
    const matchId = body.match.matchId;
    const run = async (token: string, command: string, extra: Record<string, unknown> = {}) => {
      const r = await read(await matchCommand(env, post(token, { matchId, ...extra }), command));
      return [r.status, r.body.error];
    };
    expect(await run(host.token, "slips", { slips: ["solo uno"] })).toEqual([400, "WRONG_SLIP_COUNT"]);
    expect(await run(ana.token, "start")).toEqual([403, "NOT_HOST"]);
    expect(await run(host.token, "start")).toEqual([409, "NOT_ENOUGH_PLAYERS"]);
    expect(await run(host.token, "turn-start", { turnSeq: 1 })).toEqual([409, "NOT_PLAYING"]);
    expect(await run(host.token, "join", { matchId: "another" })).toEqual([404, "MATCH_NOT_FOUND"]);
    expect(await run("nope", "join")).toEqual([401, "INVALID_TOKEN"]);
  });

  it("knows exactly its commands and requires a match id for each", async () => {
    const { env, host } = await roomWithGuest();
    expect([...MATCH_COMMAND_NAMES].sort()).toEqual(
      [
        "cancel", "config", "done", "foul", "guessed", "join", "remove-player", "skip",
        "slips", "start", "teams-manual", "teams-random", "turn-start", "undo",
      ]
    );
    for (const unknown of ["constructor", "__proto__", "toString", "delete", ""]) {
      const r = await read(await matchCommand(env, post(host.token, { matchId: "m" }), unknown));
      expect([r.status, r.body.error], unknown).toEqual([404, "UNKNOWN_COMMAND"]);
    }
    for (const command of MATCH_COMMAND_NAMES) {
      const r = await read(await matchCommand(env, post(host.token, {}), command));
      expect([r.status, r.body.error], command).toEqual([400, "INVALID_BODY"]);
    }
  });

  it("logs a server failure without the request, which can carry secret slips", async () => {
    const { env, repo, logged, host } = await roomWithGuest();
    const { body } = await read(await createPapelitosMatch(env, post(host.token, {})));
    vi.spyOn(repo, "saveMatch").mockRejectedValueOnce(new Error("boom"));
    const r = await read(
      await matchCommand(
        env,
        post(host.token, { matchId: body.match.matchId, slips: ["Secreto 1", "2", "3", "4", "5"] }),
        "slips"
      )
    );
    expect([r.status, r.body]).toEqual([500, { error: "UNEXPECTED" }]);
    expect(logged).toEqual(["MATCH_SLIPS failed"]);
  });
});
