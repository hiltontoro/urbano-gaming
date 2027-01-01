// A hosted Quiz room takes signed-in accounts only, as a Trivia room does (Founder, 2026-12-31). The join route runs as shipped
// over the real join command and the in-memory session repository; only the account lookup is a stand-in.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ auth: vi.fn(), repo: null as unknown }));
vi.mock("@/lib/gaming/auth", async (original) => ({ ...(await original<typeof import("@/lib/gaming/auth")>()), resolveGamingAuth: h.auth, SupabaseAuthUserVerifier: class {} }));
vi.mock("@/lib/gaming/db/supabaseGamingRepository", () => ({ SupabaseGamingRepository: class {} }));
vi.mock("@/lib/session/db/supabaseSessionRepository", () => ({
  SupabaseSessionRepository: class { constructor() { return h.repo as object; } },
}));

import { POST } from "@/app/api/sessions/[identifier]/join/route";
import { completeSession } from "@/lib/session/completeSession";
import { createSession } from "@/lib/session/createSession";
import { findOwnSeat } from "@/lib/session/findOwnSeat";
import { lockLobby } from "@/lib/session/lockLobby";
import { InMemorySessionRepository } from "@/lib/session/db/inMemorySessionRepository";
import { setSessionCapabilities } from "@/lib/session/setSessionCapabilities";

const GUEST = { status: "guest" };
const EXPIRED = { status: "invalid_token" };
const UNFINISHED = { status: "profile_incomplete", authUserId: "user-1" };
const MEMBER = { status: "authenticated", gamingMember: { gamingMemberId: "member-1", displayName: "Marta" } };

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic");
});

async function room(...capabilities: string[]) {
  const repo = new InMemorySessionRepository();
  const session = await createSession(repo);
  await setSessionCapabilities(repo, session.sessionId, session.hostToken, capabilities);
  h.repo = repo;
  const seated = async () => (await repo.getParticipantsForSession(session.sessionId)).map((p) => [p.displayName, p.gamingMemberId]);
  return { code: session.roomCode, seated };
}

async function join(code: string, account: object, displayName = "Ana") {
  h.auth.mockResolvedValue(account);
  const request = new Request(`http://local/api/sessions/${code}/join`, { method: "POST", body: JSON.stringify({ displayName }) });
  const response = await POST(request, { params: { identifier: code } });
  const body = await response.json();
  return { status: response.status, code: body.code as string | undefined, error: body.error as string | undefined };
}

describe("a Quiz room", () => {
  it.each([["a guest", GUEST], ["an expired sign-in", EXPIRED], ["an account still to be finished", UNFINISHED]])(
    "refuses %s under the Quiz's own code and seats nobody",
    async (_who, account) => {
      const quiz = await room("QUIZ");
      expect(await join(quiz.code, account)).toEqual({ status: 401, code: "QUIZ_ACCOUNT_REQUIRED", error: "Iniciá sesión con tu cuenta URBANO para jugar el Quiz." });
      expect(await quiz.seated()).toEqual([]);
      // the code is read the same way however it was typed
      expect((await join(` ${quiz.code.toLowerCase()} `, account)).code).toBe("QUIZ_ACCOUNT_REQUIRED");
    }
  );

  it("is refused to a guest even when the room also takes other kinds of question", async () => {
    const mixed = await room("OPEN_RESPONSE", "QUIZ");
    expect((await join(mixed.code, GUEST)).code).toBe("QUIZ_ACCOUNT_REQUIRED");
    expect(await mixed.seated()).toEqual([]);
  });

  it("seats a signed-in account", async () => {
    const quiz = await room("QUIZ");
    expect((await join(quiz.code, MEMBER, "")).status).toBe(201);
    expect(await quiz.seated()).toEqual([["Marta", "member-1"]]);
  });
});

describe("the other rooms answer as before", () => {
  // Negative control for the above: the same three people, in the same kind of room without QUIZ (or TRIVIA).
  it.each(["OPEN_RESPONSE", "VOTING", "DUEL"])("%s: a guest is seated, a bad or unfinished sign-in is refused without an account code", async (capability) => {
    const other = await room(capability);
    expect(await join(other.code, EXPIRED)).toEqual({ status: 401, code: undefined, error: "Invalid or expired authentication token." });
    expect(await join(other.code, UNFINISHED)).toEqual({ status: 403, code: undefined, error: "Gaming Member profile must be completed before joining a session." });
    expect(await other.seated()).toEqual([]);
    expect((await join(other.code, GUEST)).status).toBe(201);
    expect((await join(other.code, MEMBER, "")).status).toBe(201);
    expect(await other.seated()).toEqual([["Ana", null], ["Marta", "member-1"]]);
  });

  it("a room with nothing declared yet still says so to a guest", async () => {
    const empty = await room();
    expect((await join(empty.code, GUEST)).status).toBe(409);
  });

  it.each([[["TRIVIA"]], [["QUIZ", "TRIVIA"]]])("%j keeps Trivia's own code", async (capabilities) => {
    const trivia = await room(...capabilities);
    expect(await join(trivia.code, GUEST)).toEqual({ status: 401, code: "TRIVIA_ACCOUNT_REQUIRED", error: "Iniciá sesión con tu cuenta URBANO para jugar Trivia." });
    expect((await join(trivia.code, MEMBER, "")).status).toBe(201);
    expect(await trivia.seated()).toEqual([["Marta", "member-1"]]);
  });
});

// The participant token lives in one tab: coming back from another one, the account is handed the seat it already has.
describe("a signed-in player who already has a seat in the room", () => {
  const NAMESAKE = { status: "authenticated", gamingMember: { gamingMemberId: "member-2", displayName: "Marta" } };

  async function send(code: string, account: object, displayName: string) {
    h.auth.mockResolvedValue(account);
    const request = new Request(`http://local/api/sessions/${code}/join`, { method: "POST", body: JSON.stringify({ displayName }) });
    const response = await POST(request, { params: { identifier: code } });
    return { status: response.status, body: await response.json() };
  }

  async function seatedRoom(capability: string) {
    const made = await room(capability);
    const repo = h.repo as InMemorySessionRepository;
    const first = await send(made.code, MEMBER, "");
    expect(first.status).toBe(201);
    const { sessionId, hostToken } = (await repo.getSessionById(first.body.sessionId))!;
    const written = () => ({ participants: repo._allParticipants().length, events: repo._getEventsForSession(sessionId).length });
    return { code: made.code, repo, sessionId, hostToken, first: first.body, written };
  }

  it.each(["QUIZ", "TRIVIA", "OPEN_RESPONSE"])("%s: gets that seat back, in the lobby and once the game is under way, and nothing is written", async (capability) => {
    const game = await seatedRoom(capability);
    expect(game.first).toEqual({ participantId: expect.any(String), participantToken: expect.any(String), sessionId: game.sessionId, sessionState: "LOBBY_OPEN", displayName: "Marta", gamingMemberId: "member-1" });
    const before = game.written();
    expect(await send(game.code, MEMBER, "Marta")).toEqual({ status: 201, body: game.first });
    expect(game.written()).toEqual(before);
    await lockLobby(game.repo, game.sessionId, game.hostToken);
    const locked = game.written();
    // The name sent is not looked at: the seat keeps the one it has.
    expect(await send(` ${game.code.toLowerCase()} `, MEMBER, "Otro nombre")).toEqual({ status: 201, body: { ...game.first, sessionState: "LOBBY_LOCKED" } });
    expect(game.written()).toEqual(locked);
  });

  it("hands it to nobody else, and never hands out a guest's seat", async () => {
    const game = await seatedRoom("OPEN_RESPONSE");
    expect((await send(game.code, GUEST, "Beto")).status).toBe(201);
    expect((await send(game.code, GUEST, "Beto")).status).toBe(409);
    expect((await send(game.code, NAMESAKE, "")).status).toBe(409);
    const session = (await game.repo.getSessionById(game.sessionId))!;
    expect(await findOwnSeat(game.repo, session, null as unknown as string)).toBeNull();
    await lockLobby(game.repo, game.sessionId, game.hostToken);
    for (const who of [GUEST, NAMESAKE]) expect((await send(game.code, who, "Beto")).status).toBe(409);
    expect(await findOwnSeat(game.repo, session, "member-2")).toBeNull();
    expect(game.repo._allParticipants()).toHaveLength(2);
    await completeSession(game.repo, game.sessionId, game.hostToken);
    expect((await send(game.code, MEMBER, "")).status).toBe(404);
  });

  it("says the join failed when the seat cannot be read, and does not go on to the join", async () => {
    const game = await seatedRoom("OPEN_RESPONSE");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(game.repo, "getParticipantsForSession").mockRejectedValueOnce(new Error("synthetic"));
    expect(await send(game.code, MEMBER, "")).toEqual({ status: 500, body: { error: "Failed to join session." } });
    log.mockRestore();
  });
});
