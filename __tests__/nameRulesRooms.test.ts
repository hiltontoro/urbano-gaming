// The bad-word filter on the names people choose inside rooms and games (never the username format: a team may be «Los Lobos»).
// What must NOT happen is pinned too: nobody loses a seat they hold, and a refused name never erases a room that is still open.
// An account keeps its name: a room does not judge it, whether the page fills it in or the person types it. Any other is judged.
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRoom, joinRoom, type PartyHttpEnv } from "@/lib/party/http/handlers";

const h = vi.hoisted(() => ({ auth: vi.fn(), join: vi.fn(), voter: vi.fn(), competitions: { create: vi.fn(), add: vi.fn(), propose: vi.fn(), host: vi.fn() } }));
// The administration-account lookup is covered in operatorAccount.test.ts; these callers are ordinary members.
vi.mock("@/lib/gaming/organizers/build", async (original) => ({ ...(await original<typeof import("@/lib/gaming/organizers/build")>()), operatorMayNotPlay: async () => false }));
vi.mock("@/lib/gaming/auth", async (original) => ({ ...(await original<typeof import("@/lib/gaming/auth")>()), resolveGamingAuth: h.auth, SupabaseAuthUserVerifier: class {} }));
vi.mock("@/lib/gaming/db/supabaseGamingRepository", () => ({ SupabaseGamingRepository: class {} }));
vi.mock("@/lib/session/joinSession", () => ({ joinSession: h.join }));
vi.mock("@/lib/session/db/supabaseSessionRepository", () => ({
  SupabaseSessionRepository: class { async getActiveSessionByRoomCode() { return { declaredCapabilities: [] }; } async getParticipantsForSession() { return []; } },
}));
vi.mock("@/lib/gaming/communityVoting/rounds/identity", () => ({ resolveRoundVoter: h.voter }));
vi.mock("@/lib/gaming/competitions/httpAuth", () => ({
  requireCompetitionsSchemaReady: () => null,
  getSupabaseCredentials: () => ({ url: "u", serviceKey: "k" }),
  requireGamingMember: async () => ({ ok: true, gamingMemberId: "m1" }),
  buildCompetitionsRepo: () => ({}),
  statusForCompetitionsError: () => null,
}));
vi.mock("@/lib/gaming/competitions/createCompetition", () => ({ createCompetition: h.competitions.create }));
vi.mock("@/lib/gaming/competitions/addCompetitionTeam", () => ({ addCompetitionTeam: h.competitions.add }));
vi.mock("@/lib/gaming/competitions/proposeCompetitionTeam", () => ({ proposeCompetitionTeam: h.competitions.propose }));
vi.mock("@/lib/gaming/host/createHostCompetition", () => ({ createHostCompetition: h.competitions.host }));
vi.mock("@/lib/gaming/host/httpAuth", () => ({
  buildHostRepo: () => ({}),
  requireGamingMember: async () => ({ ok: true, gamingMemberId: "m1" }),
  requireHostSchemaReady: () => null,
  getSupabaseCredentials: () => ({ url: "u", serviceKey: "k" }),
  statusForHostError: () => null,
  bodyForHostError: () => ({}),
  logHostFailure: () => undefined,
}));

import { POST as joinSessionRoom } from "@/app/api/sessions/[identifier]/join/route";
import { POST as createCompetitionRoute } from "@/app/api/gaming/competitions/route";
import { POST as addTeamRoute } from "@/app/api/gaming/competitions/[competitionId]/teams/route";
import { POST as proposeTeamRoute } from "@/app/api/gaming/competitions/[competitionId]/teams/propose/route";
import { POST as hostCompetitionRoute } from "@/app/api/gaming/host/competition/route";
import { cleanPlayerName } from "@/lib/duel/rules";
import { correctCandidacyName, registerAsContestant } from "@/lib/gaming/communityVoting/contest/operations";
import { DELIVERY_VERSION, REQUIREMENTS_VERSION } from "@/lib/gaming/communityVoting/contest/registration";
import { normalizeLifetimeTeamName } from "@/lib/gaming/competitions/lifetimeTeams";
import { createTable } from "@/lib/gaming/poker/createTable";
import { InMemoryPokerRepository } from "@/lib/gaming/poker/db/inMemoryPokerRepository";
import { joinTable } from "@/lib/gaming/poker/joinTable";
import { errorResponse, RoomError } from "@/lib/level33/rehearsal/room";
import { InMemoryLevel33RoomRepository } from "@/lib/level33/rooms/inMemoryRepository";
import { Level33RoomService } from "@/lib/level33/rooms/service";
import { cleanTeamName } from "@/lib/papelitos/text";
import { InMemoryPartyRepository } from "@/lib/party/db/inMemoryPartyRepository";
import { PartyService } from "@/lib/party/service/partyService";
import { InMemoryRoomStore } from "@/lib/rooms/db/inMemoryRoomRepository";

const BAD = "p.u.t.a";
const codeOf = async (run: () => unknown): Promise<string> => {
  try { await run(); return "accepted"; } catch (error) { return (error as { code?: string }).code ?? (error as Error).name; }
};

describe("the Sala (the party games)", () => {
  const setup = () => new PartyService({ repo: new InMemoryPartyRepository(new InMemoryRoomStore()) });

  it("opens no room and seats nobody under a bad word", async () => {
    const service = setup();
    expect(await codeOf(() => service.createRoom({ displayName: BAD }))).toBe("NAME_NOT_ALLOWED");
    const host = await service.createRoom({ displayName: "Ana" });
    expect(await codeOf(() => service.joinRoom({ roomCode: host.view.code, displayName: "ElPuto" }))).toBe("NAME_NOT_ALLOWED");
    expect((await service.getRoom(host.token)).members.map((member) => member.displayName)).toEqual(["Ana"]);
  });

  it("lets an account in under its own name, and judges any other it types", async () => {
    const service = setup();
    const own = { accountId: "account-old", accountName: "ElPuto" };
    expect(await codeOf(() => service.createRoom({ displayName: "ElPuto", ...own }))).toBe("accepted");
    expect(await codeOf(() => service.createRoom({ displayName: BAD, ...own }))).toBe("NAME_NOT_ALLOWED");
    const host = await service.createRoom({ displayName: "Ana" });
    expect(await codeOf(() => service.joinRoom({ roomCode: host.view.code, displayName: BAD, ...own }))).toBe("NAME_NOT_ALLOWED");
    expect(await codeOf(() => service.joinRoom({ roomCode: host.view.code, displayName: "elputo", ...own }))).toBe("accepted");
    // A clean account name does not let another writing of it through: capitals split it into a bad word.
    const clean = { accountId: "account-new", accountName: "Vergara" };
    expect(await codeOf(() => service.createRoom({ displayName: "VergaRa", ...clean }))).toBe("NAME_NOT_ALLOWED");
    expect(await codeOf(() => service.joinRoom({ roomCode: host.view.code, displayName: "VergaRa", ...clean }))).toBe("NAME_NOT_ALLOWED");
  });

  it("knows the account's own name from its sign-in, filled in by the page or left empty, never from the request", async () => {
    const service = setup();
    const env = {
      service,
      resolveAccount: async (header: string | null) =>
        header ? { status: "authenticated", accountId: "account-old", displayName: "ElPuto" } : { status: "guest" },
    } as unknown as PartyHttpEnv;
    const post = (body: object, signedIn = true) =>
      new Request("http://local/api/party", { method: "POST", headers: signedIn ? { authorization: "Bearer synthetic" } : {}, body: JSON.stringify(body) });
    const first = await service.createRoom({ displayName: "Ana" });
    const second = await service.createRoom({ displayName: "Ana" });
    expect((await createRoom(env, post({ displayName: "ElPuto" }))).status).toBe(201);
    expect((await joinRoom(env, post({ displayName: "" }), first.view.code)).status).toBe(201);
    expect((await joinRoom(env, post({ displayName: "ElPuto" }), second.view.code)).status).toBe(201);
    expect((await createRoom(env, post({ displayName: BAD, accountName: BAD }))).status).toBe(400);
    expect((await createRoom(env, post({ displayName: "ElPuto", accountName: "ElPuto" }, false))).status).toBe(400);
  });

  it("still gives an account its seat back, whatever name the second phone sends", async () => {
    const service = setup();
    const host = await service.createRoom({ displayName: "Ana" });
    await service.joinRoom({ roomCode: host.view.code, displayName: "Beto", accountId: "account-beto" });
    const again = await service.joinRoom({ roomCode: host.view.code, displayName: BAD, accountId: "account-beto" });
    expect(again.outcome).toBe("REJOINED");
    expect((await service.getRoom(again.token)).members.map((member) => member.displayName)).toEqual(["Ana", "Beto"]);
  });
});

describe("team and player names inside the games", () => {
  it("Papelitos refuses a bad team name and keeps an ordinary one", async () => {
    expect(await codeOf(() => cleanTeamName("Los Putos"))).toBe("NAME_NOT_ALLOWED");
    expect(cleanTeamName("Los Lobos")).toBe("Los Lobos");
    expect(cleanTeamName("   ")).toBeNull();
  });

  it("Duel refuses a bad name and keeps one with spaces and accents", async () => {
    expect(await codeOf(() => cleanPlayerName(BAD))).toBe("NAME_NOT_ALLOWED");
    expect(cleanPlayerName(" José  Pérez ")).toBe("José Pérez");
  });

  it("a permanent team refuses a bad name", async () => {
    expect(await codeOf(() => normalizeLifetimeTeamName("Real Mierda FC"))).toBe("NAME_NOT_ALLOWED");
    expect(normalizeLifetimeTeamName("Real España")).toBe("Real España");
  });
});

describe("Level 33", () => {
  it("never erases the room still open for a name it is going to refuse", async () => {
    const rooms = new Level33RoomService(new InMemoryLevel33RoomRepository());
    const owner = randomBytes(24).toString("base64url");
    const now = Date.now();
    const host = await rooms.create("Ana", owner, false, now);
    expect(await codeOf(() => rooms.create(BAD, owner, true, now))).toBe("NAME_NOT_ALLOWED");
    expect(await codeOf(() => rooms.read(host.code, host.token, now))).toBe("accepted");
    expect(await codeOf(() => rooms.join(host.code, "ElPuto", now))).toBe("NAME_NOT_ALLOWED");
    expect(await codeOf(() => rooms.join(host.code, "Beto", now))).toBe("accepted");
    expect(errorResponse(new RoomError("NAME_NOT_ALLOWED"))).toMatchObject({ status: 400, code: "NAME_NOT_ALLOWED" });
  });
});

describe("Poker", () => {
  it("an ordinary table and a Duel refuse a name that is drawn backwards", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await expect(joinTable(repo, table.roomCode, "\u202Eatup")).rejects.toMatchObject({ name: "PokerNameNotAllowedError" });
    expect(await repo.listSeatsForTable(table.pokerTableId)).toEqual([]);
    expect(await codeOf(() => cleanPlayerName("\u202Eatup"))).toBe("NAME_NOT_ALLOWED");
  });

  it("an ordinary table refuses a bad typed name", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    await expect(joinTable(repo, table.roomCode, BAD)).rejects.toMatchObject({ name: "PokerNameNotAllowedError" });
    expect(await repo.listSeatsForTable(table.pokerTableId)).toEqual([]);
  });

  it("an ordinary table takes the account's own name when the account comes with it, and only that one", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo);
    const account = async () => ({ status: "member" as const, gamingMemberId: "m1", displayName: "ElPuto" });
    const refused = { name: "PokerNameNotAllowedError" };
    await expect(joinTable(repo, table.roomCode, BAD, undefined, undefined, account)).rejects.toMatchObject(refused);
    await expect(joinTable(repo, table.roomCode, "ElPuto", undefined, undefined, async () => ({ status: "guest" as const }))).rejects.toMatchObject(refused);
    await expect(joinTable(repo, table.roomCode, "ElPuto", undefined, undefined, async () => ({ status: "invalid_token" as const }))).rejects.toMatchObject(refused);
    expect((await joinTable(repo, table.roomCode, "ElPuto", undefined, undefined, account)).displayName).toBe("ElPuto");
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((seat) => seat.gamingMemberId)).toEqual([null]);
    const clean = async () => ({ status: "member" as const, gamingMemberId: "m2", displayName: "Vergara" });
    await expect(joinTable(repo, table.roomCode, "VergaRa", undefined, undefined, clean)).rejects.toMatchObject(refused);
  });

  it("a table with history seats the member under the account's name, which is theirs already", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await createTable(repo, { recordsHistory: true });
    const seat = await joinTable(repo, table.roomCode, undefined, undefined, undefined, async () => ({ status: "member", gamingMemberId: "m1", displayName: "ElPuto" }));
    expect(seat.displayName).toBe("ElPuto");
  });
});

describe("session rooms (Trivia, Quiz, Pulse, Voting)", () => {
  const join = (displayName: string | undefined) =>
    joinSessionRoom(new Request("http://local/api/sessions/ABC123/join", { method: "POST", body: JSON.stringify(displayName === undefined ? {} : { displayName }) }), { params: { identifier: "ABC123" } });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SUPABASE_URL", "https://synthetic.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic");
    h.join.mockResolvedValue({ participantId: "p1" });
  });

  it("refuses a bad typed name from a guest and from an account", async () => {
    h.auth.mockResolvedValue({ status: "guest" });
    const guest = await join("ElPuto");
    expect([guest.status, (await guest.json()).code]).toEqual([400, "NAME_NOT_ALLOWED"]);
    h.auth.mockResolvedValue({ status: "authenticated", gamingMember: { gamingMemberId: "m1", displayName: "Ana" } });
    expect((await join(BAD)).status).toBe(400);
    expect(h.join).not.toHaveBeenCalled();
  });

  it.each([["spaces in front", `${" ".repeat(200)}puta`], ["a character that draws it backwards", "\u202Eatup"], ["unseen characters inside it", "pu\uFEFF\uFEFFta"], ["a blank character for a space", "puta\u2800ana"]])("is not got past with %s", async (_, name) => {
    h.auth.mockResolvedValue({ status: "guest" });
    const response = await join(name);
    expect([response.status, (await response.json()).code]).toEqual([400, "NAME_NOT_ALLOWED"]);
    expect(h.join).not.toHaveBeenCalled();
  });

  it("takes the account's own name when the page sends it, and judges any other it types", async () => {
    h.auth.mockResolvedValue({ status: "authenticated", gamingMember: { gamingMemberId: "m1", displayName: "ElPuto" } });
    expect((await join(BAD)).status).toBe(400);
    expect(h.join).not.toHaveBeenCalled();
    expect((await join("ElPuto")).status).toBe(201);
    expect(h.join.mock.calls[0].slice(1)).toEqual(["ABC123", "ElPuto", "m1"]);
    h.auth.mockResolvedValue({ status: "authenticated", gamingMember: { gamingMemberId: "m2", displayName: "Vergara" } });
    expect((await join("VergaRa")).status).toBe(400);
    expect(h.join).toHaveBeenCalledTimes(1);
  });

  it("uses the account's own name as it is when none is typed", async () => {
    h.auth.mockResolvedValue({ status: "authenticated", gamingMember: { gamingMemberId: "m1", displayName: "ElPuto" } });
    expect((await join(undefined)).status).toBe(201);
    expect(h.join.mock.calls[0].slice(1)).toEqual(["ABC123", "ElPuto", "m1"]);
  });
});

describe("the costume contest", () => {
  const entry = "11111111-1111-4111-8111-111111111111";

  it("refuses a bad public name at registration and at the station", async () => {
    h.voter.mockResolvedValue({ authUserId: "a1" });
    const repo = { bindVoter: vi.fn(), registerCandidacy: vi.fn(), correctCandidacyName: vi.fn() };
    const body = { requirementsVersion: REQUIREMENTS_VERSION, deliveryVersion: DELIVERY_VERSION, publicName: "ElPuto" };
    expect(await codeOf(() => registerAsContestant(repo as never, {} as never, "Bearer x", entry, body))).toBe("NAME_NOT_ALLOWED");
    expect(await codeOf(() => correctCandidacyName(repo as never, {} as never, entry, { publicName: BAD }))).toBe("NAME_NOT_ALLOWED");
    expect(repo.registerCandidacy).not.toHaveBeenCalled();
    expect(repo.correctCandidacyName).not.toHaveBeenCalled();
  });
});

describe("team and tournament names in Competitions", () => {
  const post = (body: unknown) => new Request("http://local/api", { method: "POST", body: JSON.stringify(body) });
  const params = { params: { competitionId: "c1" } };
  beforeEach(() => { vi.clearAllMocks(); });

  it.each([
    ["a tournament made by an admin", () => createCompetitionRoute(post({ name: "Copa Mierda", activityKey: "SOCCER_5V5" })), h.competitions.create],
    ["a proposed team", () => proposeTeamRoute(post({ name: "Los Putos" }), params), h.competitions.propose],
    ["a team written behind a lot of space", () => proposeTeamRoute(post({ name: `${" ".repeat(200)}Los Putos` }), params), h.competitions.propose],
    ["a team added by the organizer", () => addTeamRoute(post({ name: "Los Putos", captainGamingMemberId: "m2" }), params), h.competitions.add],
  ])("refuses the bad name of %s and saves nothing", async (_, run, save) => {
    const response = await run();
    expect([response.status, (await response.json()).code]).toEqual([400, "NAME_NOT_ALLOWED"]);
    expect(save).not.toHaveBeenCalled();
  });

  it("the old host route saves no tournament, whatever its name", async () => {
    const response = await hostCompetitionRoute(post({ name: "Copa Mierda" }));
    expect([response.status, (await response.json()).code]).toEqual([409, "USE_COMPETITIONS"]);
    expect(h.competitions.host).not.toHaveBeenCalled();
  });
});
