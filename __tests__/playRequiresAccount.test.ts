import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * Nobody plays without an account (Founder, 2026-12-27): in every duel game, creating and joining ask for one, and the
 * player's name is the account's, whatever the request says.
 */

const resolved = vi.hoisted(() => ({ state: { status: "guest" } as Record<string, unknown> }));
vi.mock("../lib/gaming/auth", () => ({
  resolveGamingAuth: async () => resolved.state,
  SupabaseAuthUserVerifier: class {},
}));

import { InMemoryChessRepository } from "../lib/chess/db/inMemoryChessRepository";
import { createChessRoom, joinChessRoom, previewChessRoom } from "../lib/chess/http/handlers";
import { ChessService } from "../lib/chess/service";
import { InMemoryCruzaRepository } from "../lib/cruza/db/inMemoryCruzaRepository";
import { createCruzaRoom, joinCruzaRoom, previewCruzaRoom } from "../lib/cruza/http/handlers";
import { CruzaService } from "../lib/cruza/service";
import { createDuelRoom, joinDuelRoom, previewDuelRoom } from "../lib/duel/http/handlers";
import { DuelService } from "../lib/duel/service";
import { supabasePlayerResolver, type ResolvePlayer } from "../lib/gaming/playerAccount";
import { InMemoryLineaRepository } from "../lib/linea/db/inMemoryLineaRepository";
import { createLineaRoom, joinLineaRoom, previewLineaRoom } from "../lib/linea/http/handlers";
import { LineaService } from "../lib/linea/service";
import { InMemoryRadarRepository } from "../lib/radar/db/inMemoryRadarRepository";
import { createRadarRoom, joinRadarRoom, previewRadarRoom } from "../lib/radar/http/handlers";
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
  };
  /** What the game asks for besides who is playing. */
  wants: Record<string, unknown>;
};

function game<E extends Env>(
  name: string,
  env: (player: ResolvePlayer) => E,
  create: (env: E, request: Request) => Promise<Response>,
  join: (env: E, request: Request, code: string) => Promise<Response>,
  preview: (env: E, code: string) => Promise<Response>,
  wants: Record<string, unknown> = {}
): Game {
  return {
    name,
    wants,
    setup(player) {
      const one = env(player);
      return {
        create: (request) => create(one, request),
        join: (request, code) => join(one, request, code),
        preview: (code) => preview(one, code),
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
    previewRadarRoom
  ),
  game(
    "Tic Tac Toe and 4 en línea",
    (player) => ({ service: new LineaService({ repo: new InMemoryLineaRepository(new InMemoryRoomStore()) }), player, logError }),
    createLineaRoom,
    joinLineaRoom,
    previewLineaRoom,
    { game: "FOUR" }
  ),
  game(
    "chess",
    (player) => ({ service: new ChessService({ repo: new InMemoryChessRepository(new InMemoryRoomStore()) }), player, logError }),
    createChessRoom,
    joinChessRoom,
    previewChessRoom,
    { minutes: 10 }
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
    { turnSeconds: 60 }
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

describe("reading the account (lib/gaming/playerAccount)", () => {
  const read = () => supabasePlayerResolver("http://127.0.0.1:1", "not-a-key")("Bearer token");

  it.each([
    [{ status: "guest" }, { status: "sign_in_required" }],
    [{ status: "invalid_token" }, { status: "sign_in_required" }],
    [{ status: "profile_incomplete", authUserId: "u1" }, { status: "profile_incomplete" }],
    [{ status: "authenticated", gamingMember: { displayName: "Ana" } }, { status: "player", displayName: "Ana" }],
  ])("takes %o as %o", async (state, player) => {
    resolved.state = state;
    expect(await read()).toEqual(player);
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
