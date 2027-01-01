import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Nobody plays without an account (Founder, 2026-12-27): in every duel game, creating and joining ask for one, and the
 * player's name is the account's, whatever the request says.
 */

const resolved = vi.hoisted(() => ({ state: { status: "guest" } as Record<string, unknown> }));
vi.mock("../lib/gaming/auth", () => ({
  resolveGamingAuth: async () => resolved.state,
  SupabaseAuthUserVerifier: class {},
}));

// The accounts table as the server's own queries see it: only the database is made up.
const accounts = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  failing: null as null | "holder" | "others",
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      const found = () => accounts.rows.filter((row) => filters.every((keep) => keep(row)));
      const failed = { data: null, error: { message: "the database is not answering" } };
      // each condition narrows what the query finds, and hands the same query on
      const narrow = (keep: (row: Record<string, unknown>) => boolean): Record<string, any> => { filters.push(keep); return query; };
      const query: Record<string, any> = {
        select: () => query,
        eq: (column: string, value: unknown) => narrow((row) => row[column] === value),
        is: (column: string, value: unknown) => narrow((row) => row[column] === value),
        neq: (column: string, value: unknown) => narrow((row) => row[column] !== value),
        // who holds a name's key is asked for one row; the repeats without one, for a list
        maybeSingle: async () => (accounts.failing === "holder" ? failed : { data: found()[0] ?? null, error: null }),
        then: (resolve: (answer: unknown) => unknown) => resolve(accounts.failing === "others" ? failed : { data: found(), error: null }),
      };
      return query;
    },
  }),
}));

import { GET as getMember } from "../app/api/gaming/member/route";
import { InMemoryChessRepository } from "../lib/chess/db/inMemoryChessRepository";
import { CHESS_TOKEN_HEADER, chessRoomSeat, createChessRoom, joinChessRoom, previewChessRoom, readChessRoom } from "../lib/chess/http/handlers";
import { ChessService } from "../lib/chess/service";
import { InMemoryCruzaRepository } from "../lib/cruza/db/inMemoryCruzaRepository";
import { CRUZA_TOKEN_HEADER, createCruzaRoom, cruzaRoomSeat, joinCruzaRoom, previewCruzaRoom, readCruzaRoom } from "../lib/cruza/http/handlers";
import { CruzaService } from "../lib/cruza/service";
import { createDuelRoom, joinDuelRoom, previewDuelRoom } from "../lib/duel/http/handlers";
import { DuelService } from "../lib/duel/service";
import { InMemoryGamingRepository } from "../lib/gaming/db/inMemoryGamingRepository";
import { supabasePlayerResolver, type ResolvePlayer } from "../lib/gaming/playerAccount";
import { InMemoryLineaRepository } from "../lib/linea/db/inMemoryLineaRepository";
import { LINEA_TOKEN_HEADER, createLineaRoom, joinLineaRoom, lineaRoomSeat, previewLineaRoom, readLineaRoom } from "../lib/linea/http/handlers";
import { LineaService } from "../lib/linea/service";
import { InMemoryRadarRepository } from "../lib/radar/db/inMemoryRadarRepository";
import { RADAR_TOKEN_HEADER, createRadarRoom, joinRadarRoom, previewRadarRoom, radarSeat, readRadarRoom } from "../lib/radar/http/handlers";
import { RadarService } from "../lib/radar/service";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { samplePuzzles } from "./helpers/cruzaSamplePuzzles";
import { fictitiousQuestions, memoryDuelWorld } from "./helpers/duelRoomMemory";
import { bearer, testPlayers } from "./helpers/players";

type Env = { player: ResolvePlayer };
type Game = {
  name: string;
  setup(player: ResolvePlayer): {
    create(request: Request): Promise<Response>;
    join(request: Request, code: string): Promise<Response>;
    preview(code: string): Promise<Response>;
    seat(request: Request, code: string): Promise<Response>;
    read(token: string): Promise<Response>;
  };
  /** What the game asks for besides who is playing. */
  wants: Record<string, unknown>;
  /** Whether an account can move its seat to another phone there. */
  moves: boolean;
};

/** Moving a seat to another phone (…/seat), and reading the room with the seat's token. */
type Seats<E> = {
  seat: (env: E, request: Request, code: string) => Promise<Response>;
  read: (env: E, request: Request) => Promise<Response>;
  header: string;
};

function game<E extends Env>(
  name: string,
  env: (player: ResolvePlayer) => E,
  create: (env: E, request: Request) => Promise<Response>,
  join: (env: E, request: Request, code: string) => Promise<Response>,
  preview: (env: E, code: string) => Promise<Response>,
  wants: Record<string, unknown> = {},
  seats?: Seats<E>
): Game {
  return {
    name,
    wants,
    moves: seats !== undefined,
    setup(player) {
      const one = env(player);
      return {
        create: (request) => create(one, request),
        join: (request, code) => join(one, request, code),
        preview: (code) => preview(one, code),
        seat: (request, code) => seats!.seat(one, request, code),
        read: (token) => seats!.read(one, new Request("http://play.test", { headers: { [seats!.header]: token } })),
      };
    },
  };
}

const logError = () => {};
const GAMES: Game[] = [
  game(
    "the quiz duel",
    (player) => {
      const world = memoryDuelWorld();
      world.repo.addQuestions(fictitiousQuestions("historia", 10));
      return { service: new DuelService({ repo: world.repo }), player, logError };
    },
    createDuelRoom,
    joinDuelRoom,
    previewDuelRoom,
    { category: "historia" }
  ),
  game(
    "Radar",
    (player) => ({ service: new RadarService({ repo: new InMemoryRadarRepository(new InMemoryRoomStore()) }), player, logError }),
    createRadarRoom,
    joinRadarRoom,
    previewRadarRoom,
    {},
    { seat: radarSeat, read: readRadarRoom, header: RADAR_TOKEN_HEADER }
  ),
  game(
    "Tic Tac Toe and 4 en línea",
    (player) => ({ service: new LineaService({ repo: new InMemoryLineaRepository(new InMemoryRoomStore()) }), player, logError }),
    createLineaRoom,
    joinLineaRoom,
    previewLineaRoom,
    { game: "FOUR" },
    { seat: lineaRoomSeat, read: readLineaRoom, header: LINEA_TOKEN_HEADER }
  ),
  game(
    "chess",
    (player) => ({ service: new ChessService({ repo: new InMemoryChessRepository(new InMemoryRoomStore()) }), player, logError }),
    createChessRoom,
    joinChessRoom,
    previewChessRoom,
    { minutes: 10 },
    { seat: chessRoomSeat, read: readChessRoom, header: CHESS_TOKEN_HEADER }
  ),
  game(
    "Cruza",
    (player) => ({
      service: new CruzaService({ repo: new InMemoryCruzaRepository(new InMemoryRoomStore(), { puzzles: samplePuzzles() }) }),
      player,
      logError,
    }),
    createCruzaRoom,
    joinCruzaRoom,
    previewCruzaRoom,
    { turnSeconds: 60 },
    { seat: cruzaRoomSeat, read: readCruzaRoom, header: CRUZA_TOKEN_HEADER }
  ),
];

const post = (body: unknown, authorization?: string) =>
  new Request("http://play.test", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify(body),
  });
const answer = async (response: Promise<Response>) => {
  const r = await response;
  return { status: r.status, body: (await r.json()) as any };
};

describe.each(GAMES)("$name", ({ setup, wants }) => {
  /** Signed out is what `testPlayers` answers without a header; an account with no name yet is its own answer. */
  const players: ResolvePlayer = async (header) =>
    header === "Bearer unfinished" ? { status: "profile_incomplete" } : testPlayers(header);

  it("opens no room for someone without a finished account", async () => {
    const room = setup(players);
    const body = { ...wants, displayName: "Ana" };
    expect(await answer(room.create(post(body)))).toEqual({ status: 401, body: { error: "SIGN_IN_REQUIRED" } });
    expect(await answer(room.create(post(body, "Bearer forged")))).toEqual({ status: 401, body: { error: "SIGN_IN_REQUIRED" } });
    expect(await answer(room.create(post(body, "Bearer unfinished")))).toEqual({ status: 403, body: { error: "PROFILE_INCOMPLETE" } });
  });

  it("names each seat from its account, never from the request, and gives none without one", async () => {
    const room = setup(players);
    const created = await answer(room.create(post({ ...wants, displayName: "Otra Persona" }, bearer("Ana"))));
    expect(created.status).toBe(201);
    const code = created.body.state.code as string;
    expect((await answer(room.preview(code))).body).toMatchObject({ challenger: "Ana", open: true });

    expect((await answer(room.join(post({ displayName: "Luis" }), code))).status).toBe(401);
    expect((await answer(room.join(post({}, "Bearer unfinished"), code))).status).toBe(403);
    expect((await answer(room.preview(code))).body.open).toBe(true);

    // The same account cannot take the other seat as well.
    expect(await answer(room.join(post({}, bearer("Ana")), code))).toEqual({ status: 409, body: { error: "NAME_TAKEN" } });
    const joined = await answer(room.join(post({ displayName: "Otra Persona" }, bearer("Luis")), code));
    expect(joined.status).toBe(201);
    expect(joined.body.state.players.map((p: any) => p.displayName)).toEqual(["Ana", "Luis"]);
  });
});

/** A row of the accounts table. Of the accounts that repeated a name, only the oldest got its key (20261224120000). */
const row = (id: string, displayName: string, key: string | null) => ({ gaming_member_id: id, display_name: displayName, display_name_key: key });
const signedInAs = (gamingMemberId: string, displayName: string, holdsNoNameKey?: true) => ({
  status: "authenticated",
  gamingMember: { gamingMemberId, displayName, ...(holdsNoNameKey ? { holdsNoNameKey } : {}) },
});
const clearAccounts = () => { accounts.rows = []; accounts.failing = null; };

// «Ana» and «ANA» are one name to the games too, so by name alone either account would be given the other one's seat.
describe.each(GAMES.filter((one) => one.moves))("$name, for a name two accounts carry", ({ setup, wants }) => {
  beforeEach(clearAccounts);

  it("gives the account that holds the name nothing of the seat the other one took", async () => {
    accounts.rows = [row("gm-first", "Ana", "ana"), row("gm-later", "ANA", null)];
    // the real reading of the account, over the made-up table
    const room = setup(supabasePlayerResolver("http://127.0.0.1:1", "not-a-key"));
    resolved.state = signedInAs("gm-later", "ANA", true);
    const created = await answer(room.create(post(wants, "Bearer later")));
    expect(created.status).toBe(201);
    const code = created.body.state.code as string;

    resolved.state = signedInAs("gm-first", "Ana");
    expect(await answer(room.seat(post({}, "Bearer first"), code))).toEqual({ status: 200, body: { seat: null } });
    expect(await answer(room.seat(post({ take: true }, "Bearer first"), code))).toEqual({ status: 404, body: { error: "SEAT_NOT_FOUND" } });
    expect((await room.read(created.body.token)).status).toBe(200);
    // Negative control: with nobody else under the name, that same account is told the seat is its own.
    accounts.rows = [row("gm-first", "Ana", "ana")];
    expect(await answer(room.seat(post({}, "Bearer first"), code))).toEqual({ status: 200, body: { seat: { side: "HOME" } } });
  });
});

describe("reading the account (lib/gaming/playerAccount)", () => {
  const read = () => supabasePlayerResolver("http://127.0.0.1:1", "not-a-key")("Bearer token");
  beforeEach(clearAccounts);
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    [{ status: "guest" }, { status: "sign_in_required" }],
    [{ status: "invalid_token" }, { status: "sign_in_required" }],
    [{ status: "profile_incomplete", authUserId: "u1" }, { status: "profile_incomplete" }],
    [{ status: "authenticated", gamingMember: { gamingMemberId: "gm-1", displayName: "Ana" } }, { status: "player", displayName: "Ana", accountId: "gm-1" }],
  ])("takes %o as %o", async (state, player) => {
    resolved.state = state;
    expect(await read()).toEqual(player);
  });

  it("marks a name as shared for the account that got no key for it", async () => {
    // nobody else is in the table: the mark alone says it
    resolved.state = signedInAs("gm-later", "ANA", true);
    expect(await read()).toEqual({ status: "player", displayName: "ANA", accountId: "gm-later", nameMayBeShared: true });
    resolved.state = signedInAs("gm-later", "ANA");
    expect(await read()).not.toHaveProperty("nameMayBeShared");
  });

  it("marks it for the account that holds the key too, while another without one has the name", async () => {
    resolved.state = signedInAs("gm-first", "José");
    accounts.rows = [row("gm-first", "José", "jose"), row("gm-later", "JOSE", null)];
    expect(await read()).toMatchObject({ nameMayBeShared: true });
    accounts.rows = [row("gm-first", "José", "jose"), row("gm-other", "Josefina", null)];
    expect(await read()).not.toHaveProperty("nameMayBeShared");
  });

  it.each(["holder", "others"] as const)("counts the name as shared when the look for its %s fails", async (failing) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    accounts.rows = [row("gm-first", "Ana", "ana")];
    accounts.failing = failing;
    resolved.state = signedInAs("gm-first", "Ana");
    expect(await read()).toEqual({ status: "player", displayName: "Ana", accountId: "gm-first", nameMayBeShared: true });
  });

  it("asks for no rename over a look that failed: that route only prompts one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "not-a-key");
    accounts.rows = [row("gm-first", "Carlos", "carlos")];
    resolved.state = signedInAs("gm-later", "carlos", true);
    const asked = async () => {
      const response = await getMember(new Request("http://play.test/api/gaming/member", { headers: { authorization: "Bearer later" } }));
      expect(response.status).toBe(200);
      return ((await response.json()) as { gamingMember: Record<string, unknown> }).gamingMember;
    };
    // negative control: when the look works, the repeat is asked for another name
    expect((await asked()).usernameRequired).toBe("REPEATED");
    accounts.failing = "holder";
    expect(await asked()).not.toHaveProperty("usernameRequired");
  });

  it("has the in-memory repository answer the same from both sides of a repeat", async () => {
    const repo = new InMemoryGamingRepository();
    const first = await repo.createGamingMember("auth-first", "José");
    // a repeat only old data has: the repository refuses to create one, so it is put there
    const later = { gamingMemberId: "gm-later", authUserId: "auth-later", displayName: "JOSE", createdAt: first.createdAt, holdsNoNameKey: true };
    (repo as unknown as { membersByAuthUserId: Map<string, unknown> }).membersByAuthUserId.set(later.authUserId, later);
    expect([await repo.isDisplayNameShared(first), await repo.isDisplayNameShared(later)]).toEqual([true, true]);
    expect(await repo.isDisplayNameShared(await repo.createGamingMember("auth-other", "Ana"))).toBe(false);
  });
});

describe("the duel pages", () => {
  const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");

  it.each(["duelo", "radar", "linea", "ajedrez", "cruza"])("/%s asks for the account where it used to ask for a name", (page) => {
    const html = read(`public/${page}.html`);
    expect(html).toContain('<link rel="stylesheet" href="/playGate.css">');
    const at = (src: string) => html.indexOf(`<script src="/${src}"></script>`);
    expect(at("urbanoAuth.js")).toBeGreaterThan(0);
    expect(at("playGate.js")).toBeGreaterThan(at("urbanoAuth.js"));
    expect(at(`${page}.js`)).toBeGreaterThan(at("playGate.js"));
    expect(read(`public/${page}.js`)).not.toMatch(/No hace falta cuenta|"Tu nombre"/);
  });
});
