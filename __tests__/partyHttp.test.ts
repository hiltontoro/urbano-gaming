import { describe, expect, it, vi } from "vitest";

import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import {
  PARTY_TOKEN_HEADER,
  createRoom,
  endSession,
  joinRoom,
  readRoom,
  removeMember,
  transferHost,
  type AccountState,
  type PartyHttpEnv,
} from "../lib/party/http/handlers";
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
  const env: PartyHttpEnv = {
    service: new PartyService({ repo, newRoomCode: () => codes.shift()! }),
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
