import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import * as categoriesModule from "../app/api/duel/categories/route";
import * as answerModule from "../app/api/duel/room/answer/route";
import * as confirmModule from "../app/api/duel/room/confirm/route";
import * as rematchModule from "../app/api/duel/room/rematch/route";
import * as reportModule from "../app/api/duel/room/report/route";
import * as readModule from "../app/api/duel/room/route";
import * as joinModule from "../app/api/duel/rooms/[code]/join/route";
import * as previewModule from "../app/api/duel/rooms/[code]/route";
import * as createModule from "../app/api/duel/rooms/route";
import {
  DUEL_TOKEN_HEADER,
  answerDuelRound,
  confirmDuel,
  createDuelRoom,
  joinDuelRoom,
  listCategories,
  previewDuelRoom,
  readDuelRoom,
  reportDuelQuestion,
  requestDuelRematch,
  type DuelHttpEnv,
} from "../lib/duel/http/handlers";
import { hashPlayerToken } from "../lib/duel/playerToken";
import { DuelService } from "../lib/duel/service";
import { fictitiousQuestions, memoryDuelWorld } from "./helpers/duelRoomMemory";

function setup(options: { codes?: string[] } = {}) {
  const world = memoryDuelWorld();
  world.repo.addQuestions(fictitiousQuestions("historia", 10));
  world.repo.addQuestions(fictitiousQuestions("ciencia", 10));
  world.repo.addQuestions(fictitiousQuestions("musica", 3));
  const codes = options.codes ? [...options.codes] : undefined;
  const service = new DuelService({ repo: world.repo, newRoomCode: codes ? () => codes.shift()! : undefined });
  const logged: string[] = [];
  const env: DuelHttpEnv = { service, logError: (message) => logged.push(message) };
  return { world, service, env, logged };
}

const post = (body?: unknown, token?: string) =>
  new Request("http://localhost/api/duel", {
    method: "POST",
    headers: token ? { [DUEL_TOKEN_HEADER]: token } : {},
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (token?: string) =>
  new Request("http://localhost/api/duel/room", { headers: token ? { [DUEL_TOKEN_HEADER]: token } : {} });

async function read(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, body: (await response.json()) as any };
}

async function seated(env: DuelHttpEnv) {
  const home = (await read(await createDuelRoom(env, post({ displayName: "Ana", category: "historia" })))).body;
  const away = (await read(await joinDuelRoom(env, post({ displayName: "Luis" }), home.state.code))).body;
  return { home, away };
}

describe("duel routes", () => {
  it("lists only the categories that have enough questions", async () => {
    const { env } = setup();
    expect(await read(await listCategories(env))).toEqual({
      status: 200,
      body: {
        categories: [
          { key: "sorprendeme", label: "Sorpréndeme" },
          { key: "historia", label: "Historia" },
          { key: "ciencia", label: "Ciencia" },
        ],
      },
    });
  });

  it("creates and joins, handing each player a token that is stored only as a hash", async () => {
    const { env, world } = setup();
    const { home, away } = await seated(env);
    expect(home).toMatchObject({ side: "HOME", state: { status: "WAITING_OPPONENT", you: "HOME" } });
    expect(away).toMatchObject({ side: "AWAY", state: { status: "CONFIRMING", you: "AWAY" } });
    expect(home.token).not.toBe(away.token);
    for (const player of [home, away]) {
      expect(player.token.length).toBeGreaterThanOrEqual(40);
      expect(await world.repo.findSeatByTokenHash(player.token)).toBeNull();
      expect(await world.repo.findSeatByTokenHash(hashPlayerToken(player.token))).toMatchObject({ side: player.side });
      // Neither the token nor its hash is ever part of a view.
      const view = JSON.stringify(player.state);
      expect(view).not.toContain(player.token);
      expect(view).not.toContain(hashPlayerToken(player.token));
    }
  });

  it("shows whoever holds the code the challenger, the category and whether there is room, nothing more", async () => {
    const { env, world } = setup();
    const home = (await read(await createDuelRoom(env, post({ displayName: "Ana", category: "historia" })))).body;
    const code = home.state.code as string;
    const open = { challenger: "Ana", category: { key: "historia", label: "Historia" }, open: true };
    expect(await read(await previewDuelRoom(env, code))).toEqual({ status: 200, body: open });
    expect(await read(await previewDuelRoom(env, ` ${code.toLowerCase()} `))).toEqual({ status: 200, body: open });

    await joinDuelRoom(env, post({ displayName: "Luis" }), code);
    expect(await read(await previewDuelRoom(env, code))).toEqual({ status: 200, body: { ...open, open: false } });

    for (const unknown of ["NADIE1", "../x", ""]) {
      expect(await read(await previewDuelRoom(env, unknown))).toEqual({
        status: 404,
        body: { error: "ROOM_NOT_FOUND" },
      });
    }
    world.advance(25 * 60 * 60 * 1000);
    expect(await read(await previewDuelRoom(env, code))).toEqual({ status: 409, body: { error: "ROOM_CLOSED" } });
  });

  it("plays a match, a report and a rematch with a new category", async () => {
    const { env, world } = setup();
    const { home, away } = await seated(env);
    const state = async (token: string) => (await read(await readDuelRoom(env, get(token)))).body.state;

    expect((await read(await confirmDuel(env, post(undefined, home.token)))).status).toBe(200);
    await confirmDuel(env, post(undefined, away.token));

    let view = await state(home.token);
    while (view.match.status === "PLAYING") {
      world.advance(Math.max(0, view.match.round.opensAt - world.clock.now));
      const open = (await state(home.token)).match.round;
      // The test knows the bank: the right option is the one that says "Cierta".
      const right = open.options.findIndex((o: string) => o.startsWith("Cierta"));
      for (const [token, answer] of [
        [home.token, right],
        [away.token, (right + 1) % 4],
      ] as const) {
        const response = await read(await answerDuelRound(env, post({ roundId: open.id, answer }, token)));
        expect(response.status).toBe(200);
      }
      view = await state(home.token);
    }
    expect(view).toMatchObject({ status: "FINISHED", match: { winner: "HOME", score: { HOME: 5, AWAY: 0 } } });
    expect(view.match.round).toBeNull();
    expect(view.match.resolved).toHaveLength(5);

    const roundId = view.match.resolved[0].id;
    expect(await read(await reportDuelQuestion(env, post({ roundId }, away.token)))).toEqual({
      status: 200,
      body: { reported: true },
    });
    expect(world.repo.reports).toHaveLength(1);

    const rematch = async (token: string, body: Record<string, unknown>) =>
      read(await requestDuelRematch(env, post({ matchNumber: 1, ...body }, token)));
    const changed = { status: 409, body: { error: "CATEGORY_CHANGED" } };
    expect(await rematch(away.token, { category: "ciencia" })).toEqual(changed);
    await rematch(away.token, {});
    // HOME picks another category: the request AWAY had made no longer counts.
    const proposed = await rematch(home.token, { category: "ciencia" });
    expect(proposed.body.state).toMatchObject({
      status: "FINISHED",
      category: { key: "ciencia", label: "Ciencia" },
      match: { number: 1, category: { key: "historia" } },
    });
    expect(proposed.body.state.players.map((p: any) => p.rematchRequested)).toEqual([true, false]);
    expect(await rematch(away.token, {})).toEqual(changed);
    const next = await rematch(away.token, { category: "ciencia" });
    expect(next.body.state).toMatchObject({
      status: "PLAYING",
      category: { key: "ciencia", label: "Ciencia" },
      match: { number: 2, category: { key: "ciencia" } },
    });
    expect(next.body.state.players[0].seriesWins).toBe(1);
  });

  it("answers each refusal with its status and a stable code", async () => {
    const { env } = setup();
    const refused = async (response: Promise<Response>) => {
      const { status, body } = await read(await response);
      expect(Object.keys(body)).toEqual(["error"]);
      return `${status} ${body.error}`;
    };
    const create = (body: unknown) => createDuelRoom(env, post(body));

    expect(await refused(create("not json"))).toBe("400 INVALID_BODY");
    expect(await refused(create([1]))).toBe("400 INVALID_BODY");
    expect(await refused(create({ displayName: "", category: "historia" }))).toBe("400 INVALID_NAME");
    expect(await refused(create({ displayName: "Ana", category: "inventada" }))).toBe("400 INVALID_CATEGORY");
    expect(await refused(create({ displayName: "Ana", category: "musica" }))).toBe("409 CATEGORY_UNAVAILABLE");
    expect(await refused(joinDuelRoom(env, post({ displayName: "Luis" }), "NADIE1"))).toBe("404 ROOM_NOT_FOUND");
    expect(await refused(joinDuelRoom(env, post({ displayName: "Luis" }), "../x"))).toBe("404 ROOM_NOT_FOUND");

    const { home, away } = await seated(env);
    expect(await refused(joinDuelRoom(env, post({ displayName: "Eva" }), home.state.code))).toBe("409 ROOM_FULL");
    expect(await refused(readDuelRoom(env, get()))).toBe("401 INVALID_TOKEN");
    expect(await refused(readDuelRoom(env, get("inventado")))).toBe("401 INVALID_TOKEN");
    expect(await refused(confirmDuel(env, post(undefined, "inventado")))).toBe("401 INVALID_TOKEN");
    expect(await refused(answerDuelRound(env, post({ roundId: "x", answer: 0 }, home.token)))).toBe(
      "404 ROUND_NOT_FOUND"
    );
    const someId = "00000000-0000-4000-8000-000000000000";
    for (const answer of ["0", 1.5, null, 2 ** 31]) {
      expect(await refused(answerDuelRound(env, post({ roundId: someId, answer }, home.token)))).toBe(
        "400 INVALID_ANSWER"
      );
    }
    expect(await refused(requestDuelRematch(env, post({ matchNumber: 1 }, away.token)))).toBe("409 NOT_READY");
    expect(await refused(reportDuelQuestion(env, post({ roundId: someId }, away.token)))).toBe("404 ROUND_NOT_FOUND");
  });

  it("draws another code when one is taken, and gives up after five", async () => {
    const { env } = setup({ codes: ["AAAAAA", "AAAAAA", "BBBBBB", ...Array(5).fill("AAAAAA")] });
    const create = async () => read(await createDuelRoom(env, post({ displayName: "Ana", category: "historia" })));
    expect((await create()).body.state.code).toBe("AAAAAA");
    expect((await create()).body.state.code).toBe("BBBBBB");
    expect(await create()).toEqual({ status: 503, body: { error: "CODE_ALLOCATION_FAILED" } });
  });

  it("says nothing about an unexpected failure beyond that it happened", async () => {
    const { env, world, logged } = setup();
    vi.spyOn(world.repo, "activeQuestionCounts").mockRejectedValue(new Error("connection string with a password"));
    expect(await read(await listCategories(env))).toEqual({ status: 500, body: { error: "UNEXPECTED" } });
    expect(logged).toEqual(["LIST_DUEL_CATEGORIES failed"]);
  });
});

const ROUTES = [
  ["categories", () => categoriesModule.GET()],
  ["rooms", () => createModule.POST(post({ displayName: "Ana", category: "historia" }))],
  ["rooms/[code]", () => previewModule.GET(get(), { params: { code: "ABC234" } })],
  ["rooms/[code]/join",() => joinModule.POST(post({ displayName: "Luis" }), { params: { code: "ABC234" } })],
  ["room", () => readModule.GET(get("a-token"))],
  ["room/confirm", () => confirmModule.POST(post(undefined, "a-token"))],
  ["room/answer", () => answerModule.POST(post({ roundId: "x", answer: 0 }, "a-token"))],
  ["room/rematch", () => rematchModule.POST(post({ matchNumber: 1 }, "a-token"))],
  ["room/report", () => reportModule.POST(post({ roundId: "x" }, "a-token"))],
] as const;

describe("the route files", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("mark every read as never prerendered", () => {
    expect(categoriesModule.dynamic).toBe("force-dynamic");
    expect(previewModule.dynamic).toBe("force-dynamic");
    expect(readModule.dynamic).toBe("force-dynamic");
  });

  it.each(ROUTES)("/api/duel/%s refuses to run without its server settings", async (_, call) => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(await read(await call())).toEqual({ status: 500, body: { error: "SERVER_MISCONFIGURED" } });
  });

  it.each(ROUTES)("/api/duel/%s never lets Next keep what the database answered", async (_, call) => {
    // Next 14 caches fetches inside route handlers unless each one says otherwise.
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "not-a-real-key");
    const inits: Array<RequestInit | undefined> = [];
    vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
      inits.push(init);
      return new Response(JSON.stringify({ message: "stub" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await call();
    expect(inits.length).toBeGreaterThan(0);
    expect(inits.map((init) => init?.cache)).toEqual(inits.map(() => "no-store"));
  });

  it("are one-line wrappers around the tested handlers", () => {
    const files = [
      "categories",
      "rooms",
      "rooms/[code]",
      "rooms/[code]/join",
      "room",
      "room/confirm",
      "room/answer",
      "room/rematch",
      "room/report",
    ];
    for (const file of files) {
      const source = readFileSync(resolve(__dirname, `../app/api/duel/${file}/route.ts`), "utf8");
      expect(source, file).toContain("withDuelEnv(");
      expect(source, file).not.toMatch(/createClient|process\.env/);
    }
  });
});
