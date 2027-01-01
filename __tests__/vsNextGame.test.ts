// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryChessRepository } from "../lib/chess/db/inMemoryChessRepository";
import * as chess from "../lib/chess/http/handlers";
import { ChessService } from "../lib/chess/service";
import { InMemoryCruzaRepository } from "../lib/cruza/db/inMemoryCruzaRepository";
import * as cruza from "../lib/cruza/http/handlers";
import { CruzaService } from "../lib/cruza/service";
import * as duel from "../lib/duel/http/handlers";
import { DuelService } from "../lib/duel/service";
import { InMemoryLineaRepository } from "../lib/linea/db/inMemoryLineaRepository";
import * as linea from "../lib/linea/http/handlers";
import { LineaService } from "../lib/linea/service";
import { InMemoryRadarRepository } from "../lib/radar/db/inMemoryRadarRepository";
import * as radar from "../lib/radar/http/handlers";
import { RadarService } from "../lib/radar/service";
import { InMemoryNextGameRepository } from "../lib/vs/db/inMemoryNextGameRepository";
import { answerNextGame, proposeNextGame, readNextGame, type VsHttpEnv } from "../lib/vs/http/handlers";
import { seatOf, type VsRoomView } from "../lib/vs/seat";
import { NextGameService } from "../lib/vs/service";
import type { VsFamily } from "../lib/vs/types";
import { samplePuzzles } from "./helpers/cruzaSamplePuzzles";
import { fictitiousQuestions, memoryDuelWorld } from "./helpers/duelRoomMemory";
import { fakeUrbanoAuth, testPlayers } from "./helpers/players";
import { LAYOUT } from "./helpers/radarRoomRepositoryContract";

/**
 * «Cambiar de juego»: after a match one player proposes another game and the other walks straight into it. The ACTUAL
 * shipped pages and scripts run in jsdom, one window per phone and page, against the real handlers over in-memory
 * repositories.
 */

const read = (file: string) => readFileSync(path.join(__dirname, "..", file), "utf8");
const SHARED = ["triviaScreenQr", "roomShare", "playGate", "otroJuego"].map((name) => read(`public/${name}.js`)).join("\n;");
const ORIGIN = "http://vs.test";

type Init = { method?: string; headers?: Record<string, string>; body?: string };

function server() {
  const world = memoryDuelWorld();
  world.repo.addQuestions(fictitiousQuestions("historia", 20));
  const clock = world.clock;
  const deps = { now: () => clock.now, random: () => 0 };
  const services = {
    duel: new DuelService({ repo: world.repo }),
    linea: new LineaService({ repo: new InMemoryLineaRepository(world.registry, deps) }),
    radar: new RadarService({ repo: new InMemoryRadarRepository(world.registry, deps) }),
    chess: new ChessService({ repo: new InMemoryChessRepository(world.registry, deps) }),
    cruza: new CruzaService({
      repo: new InMemoryCruzaRepository(world.registry, { ...deps, puzzles: samplePuzzles() }),
      random: () => 0,
    }),
  };
  const env = { player: testPlayers, logError: () => {} };
  const offers = new InMemoryNextGameRepository(() => clock.now);
  const vs: VsHttpEnv = {
    service: new NextGameService({ repo: offers, now: () => clock.now }),
    seat: async (family: VsFamily, token) => seatOf((await services[family].read(token)) as VsRoomView),
    logError: () => {},
  };

  async function handle(url: string, init: Init = {}): Promise<Response> {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "/api/vs/next") return request.method === "GET" ? readNextGame(vs, request) : proposeNextGame(vs, request);
    if (url === "/api/vs/next/answer") return answerNextGame(vs, request);

    const [, , game, ...rest] = url.split("/"); // "", "api", game, …
    const route = rest.join("/");
    const code = decodeURIComponent(rest[1] ?? "");
    if (game === "duel") {
      const e = { ...env, service: services.duel };
      if (route === "categories") return duel.listCategories(e);
      if (route === "rooms") return duel.createDuelRoom(e, request);
      if (route === "room") return duel.readDuelRoom(e, request);
      if (/^rooms\/[^/]+\/join$/.test(route)) return duel.joinDuelRoom(e, request, code);
      if (/^rooms\/[^/]+$/.test(route)) return duel.previewDuelRoom(e, code);
      if (route === "room/confirm") return duel.confirmDuel(e, request);
    }
    if (game === "linea") {
      const e = { ...env, service: services.linea };
      if (/^rooms\/[^/]+\/seat$/.test(route)) return linea.lineaRoomSeat(e, request, code);
      if (route === "rooms") return linea.createLineaRoom(e, request);
      if (route === "room") return linea.readLineaRoom(e, request);
      if (/^rooms\/[^/]+\/join$/.test(route)) return linea.joinLineaRoom(e, request, code);
      if (/^rooms\/[^/]+$/.test(route)) return linea.previewLineaRoom(e, code);
      if (route === "room/move") return linea.playLineaMove(e, request);
      if (route === "room/rematch") return linea.requestLineaRematch(e, request);
    }
    if (game === "radar") {
      const e = { ...env, service: services.radar };
      if (/^rooms\/[^/]+\/seat$/.test(route)) return radar.radarSeat(e, request, code);
      if (route === "rooms") return radar.createRadarRoom(e, request);
      if (route === "room") return radar.readRadarRoom(e, request);
      if (/^rooms\/[^/]+\/join$/.test(route)) return radar.joinRadarRoom(e, request, code);
      if (/^rooms\/[^/]+$/.test(route)) return radar.previewRadarRoom(e, code);
    }
    if (game === "chess") {
      const e = { ...env, service: services.chess };
      if (/^rooms\/[^/]+\/seat$/.test(route)) return chess.chessRoomSeat(e, request, code);
      if (route === "rooms") return chess.createChessRoom(e, request);
      if (route === "room") return chess.readChessRoom(e, request);
      if (/^rooms\/[^/]+\/join$/.test(route)) return chess.joinChessRoom(e, request, code);
      if (/^rooms\/[^/]+$/.test(route)) return chess.previewChessRoom(e, code);
    }
    if (game === "cruza") {
      const e = { ...env, service: services.cruza };
      if (/^rooms\/[^/]+\/seat$/.test(route)) return cruza.cruzaRoomSeat(e, request, code);
      if (route === "rooms") return cruza.createCruzaRoom(e, request);
      if (route === "room") return cruza.readCruzaRoom(e, request);
      if (/^rooms\/[^/]+\/join$/.test(route)) return cruza.joinCruzaRoom(e, request, code);
      if (/^rooms\/[^/]+$/.test(route)) return cruza.previewCruzaRoom(e, code);
    }
    throw new Error(`the page asked for something that does not exist: ${url}`);
  }

  /** A match between Ana and Luis, played to its end without a screen. */
  async function finished(family: VsFamily) {
    const names = { home: "Ana", away: "Luis" };
    const start = async <T extends { token: string; view: { code: string } }>(
      create: () => Promise<T>,
      join: (roomCode: string) => Promise<{ token: string }>
    ) => {
      const home = await create();
      const away = await join(home.view.code);
      return { code: home.view.code, home: home.token, away: away.token };
    };
    const passTime = async (check: () => Promise<{ status: string }>) => {
      for (let i = 0; i < 60; i++) {
        if ((await check()).status === "FINISHED") return;
        clock.now += 30_000;
      }
      throw new Error(`${family}: the match did not end`);
    };

    if (family === "linea") {
      const s = services.linea;
      const room = await start(
        () => s.createRoom({ displayName: names.home, game: "TICTACTOE" }),
        (roomCode) => s.joinRoom({ roomCode, displayName: names.away })
      );
      await passTime(() => s.read(room.home));
      return room;
    }
    if (family === "radar") {
      const s = services.radar;
      const room = await start(
        () => s.createRoom({ displayName: names.home }),
        (roomCode) => s.joinRoom({ roomCode, displayName: names.away })
      );
      await s.setup(room.home, { matchNumber: 1, forms: LAYOUT });
      await s.setup(room.away, { matchNumber: 1, forms: LAYOUT });
      await passTime(() => s.read(room.home));
      return room;
    }
    if (family === "chess") {
      const s = services.chess;
      const room = await start(
        () => s.createRoom({ displayName: names.home, minutes: 10 }),
        (roomCode) => s.joinRoom({ roomCode, displayName: names.away })
      );
      await s.resign(room.away, { matchNumber: 1 });
      return room;
    }
    if (family === "cruza") {
      const s = services.cruza;
      const room = await start(
        () => s.createRoom({ displayName: names.home, turnSeconds: 120 }),
        (roomCode) => s.joinRoom({ roomCode, displayName: names.away })
      );
      await s.resign(room.away, { matchNumber: 1 });
      return room;
    }
    const s = services.duel;
    const room = await start(
      () => s.createRoom({ displayName: names.home, category: "historia", questionCount: 5 }),
      (roomCode) => s.joinRoom({ roomCode, displayName: names.away })
    );
    await s.confirm(room.home);
    await s.confirm(room.away);
    await passTime(() => s.read(room.home));
    return room;
  }

  return {
    handle,
    finished,
    offers,
    advance(ms: number) {
      clock.now += ms;
    },
  };
}
type Server = ReturnType<typeof server>;

const windows: Array<{ close(): void }> = [];
afterEach(() => {
  while (windows.length) windows.pop()!.close();
});
const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 10 });

/** The file the server answers an address with. */
function pageOf(address: string) {
  const first = address.split("?")[0].split("/")[1].replace(/\.html$/, "");
  const page = first === "tictactoe" || first === "cuatro" ? "linea" : first;
  return { html: read(`public/${page}.html`), script: read(`public/${page}.js`) };
}

type Storage = { local?: Record<string, string>; session?: Record<string, string> };
const stored = (area: any): Record<string, string> =>
  Object.fromEntries(Array.from({ length: area.length }, (_, i) => [area.key(i), area.getItem(area.key(i))]));

/** One phone on one page. `keeps` is what the phone already had stored. */
function open(srv: Server, name: string, address: string, keeps: Storage = {}) {
  const { html, script } = pageOf(address);
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => {
    if (!/Not implemented/.test(error.message)) errors.push(error.message);
  });
  const dom = new JSDOM(html, {
    url: ORIGIN + address,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      (window as any).fetch = (url: string, init: any) => srv.handle(url, init);
      for (const [key, value] of Object.entries(keeps.local ?? {})) window.localStorage.setItem(key, value);
      for (const [key, value] of Object.entries(keeps.session ?? {})) window.sessionStorage.setItem(key, value);
    },
  });
  windows.push(dom.window);
  const win = dom.window as any;
  const doc: Document = dom.window.document;
  fakeUrbanoAuth(win, name);
  win.eval(SHARED);
  const went: string[] = [];
  win.OtroJuego.navigate = (url: string) => went.push(url);
  win.eval(script);

  const screen = () => (doc.querySelector("#screen")?.textContent ?? "").replace(/\s+/g, " ").trim();
  const find = (label: string) =>
    [...doc.querySelectorAll<HTMLButtonElement>("#screen button")].find((b) => b.textContent === label);
  const button = (label: string) => {
    const found = find(label);
    if (!found) throw new Error(`no button «${label}» on: ${screen()}`);
    return found;
  };
  const look = () => doc.dispatchEvent(new win.Event("visibilitychange"));
  const code = () => win.location.pathname.split("/")[2] as string;
  /** Goes where the page asked to go: a new page on the same phone, with what it had stored. */
  const follow = () =>
    open(srv, name, went[went.length - 1], { local: stored(win.localStorage), session: stored(win.sessionStorage) });
  return { win, doc, errors, screen, find, button, look, code, went, follow };
}
type Phone = ReturnType<typeof open>;

/** Ana and Luis at the result of a match. */
async function atTheResult(srv: Server, family: VsFamily) {
  const room = await srv.finished(family);
  const page = { duel: "duelo", linea: "tictactoe", radar: "radar", chess: "ajedrez", cruza: "cruza" }[family];
  const store = { duel: "duel", linea: "linea", radar: "radar", chess: "chess", cruza: "cruza" }[family];
  const phone = (name: string, token: string) =>
    open(srv, name, `/${page}/${room.code}`, { local: { [`urbano.${store}.v1:${room.code}`]: token } });
  const home = phone("Ana", room.home);
  const away = phone("Luis", room.away);
  await until(() => expect(home.find("Cambiar de juego")).toBeDefined());
  await until(() => expect(away.find("Cambiar de juego")).toBeDefined());
  return { home, away, room };
}

/** From a result screen: chooses a game. Creating its room is the next step. */
function chooses(phone: Phone, game: string) {
  phone.button("Cambiar de juego").click();
  phone.button(game).click();
}

/** On the create screen the picker led to: creates the room. */
async function creates(phone: Phone) {
  const next = phone.follow();
  await until(() => expect(next.screen()).toContain("Jugás como"));
  expect(next.screen()).toContain("le llega la invitación");
  const submit = () => next.find("Crear Quiz") ?? next.button("Crear partida");
  submit().click();
  await until(() => expect(next.doc.querySelector(".rs-code")).not.toBeNull());
  return next;
}

async function proposes(phone: Phone, game: string) {
  chooses(phone, game);
  return creates(phone);
}

/** Where each game keeps a seat. */
const SEAT_OF: Record<string, string> = { "Tic Tac Toe": "linea", Quiz: "duel", Cruza: "cruza", Ajedrez: "chess" };

describe("«Cambiar de juego» on two phones", () => {
  it("proposes another game, the other accepts, and both are in it without a code or a link", async () => {
    const srv = server();
    const { home, away } = await atTheResult(srv, "linea");
    home.button("Cambiar de juego").click();
    expect([...home.doc.querySelectorAll(".oj-games button")].map((b) => b.textContent)).toEqual([
      "Ajedrez",
      "Quiz",
      "Radar",
      "4 en línea",
      "Cruza",
    ]); // every game but the one just played
    expect(home.screen()).toContain("¿A qué querés jugar con Luis?");
    home.button("Cerrar").click();

    const radarHome = await proposes(home, "Radar");
    expect(home.went).toEqual(["/radar.html?cambio=1"]);
    await until(() => expect(radarHome.screen()).toContain("Invitación enviada a Luis. Esperando su respuesta…"));

    const revealed = vi.fn();
    away.win.HTMLElement.prototype.scrollIntoView = revealed;
    away.look();
    await until(() => expect(away.screen()).toContain("Ana propone jugar Radar."));
    expect(away.find("Cambiar de juego")).toBeUndefined(); // answer first
    away.look();
    await new Promise((done) => setTimeout(done, 50));
    expect(revealed).toHaveBeenCalledTimes(1); // brought into sight when it arrives, not on every look
    away.button("Aceptar").click();
    await until(() => expect(away.went).toEqual([`/radar/${radarHome.code()}`]));

    const radarAway = away.follow(); // the invite screen takes the seat by itself
    await until(() => expect(radarAway.screen()).toContain("Escondé tus barcos"));
    radarHome.look();
    await until(() => expect(radarHome.screen()).toContain("Escondé tus barcos"));
    expect([...home.errors, ...away.errors, ...radarHome.errors, ...radarAway.errors]).toEqual([]);
  }, 30_000);

  it("says «ahora no»: the proposer learns it where they are waiting, and can go back", async () => {
    const srv = server();
    const { home, away, room } = await atTheResult(srv, "linea");
    const waiting = await proposes(home, "4 en línea");

    away.look();
    await until(() => expect(away.screen()).toContain("Ana propone jugar 4 en línea."));
    away.button("Ahora no").click();
    await until(() => expect(away.find("Cambiar de juego")).toBeDefined());
    expect(away.screen()).not.toContain("propone jugar");
    expect(away.went).toEqual([]);

    waiting.look();
    await until(() => expect(waiting.screen()).toContain("Luis dijo que ahora no."));
    expect(waiting.doc.querySelector(".rs-code")).not.toBeNull(); // the code is still there for someone else
    waiting.button("Volver a la partida anterior").click();
    expect(waiting.went).toEqual([`/tictactoe/${room.code}`]);
    expect([...home.errors, ...away.errors, ...waiting.errors]).toEqual([]);
  }, 30_000);

  it("when both propose, the later one is asked about; a «no» there leaves the first one able to insist", async () => {
    const srv = server();
    const { home, away } = await atTheResult(srv, "linea");
    chooses(away, "Ajedrez"); // Luis has already chosen when Ana's invitation is sent
    const radarHome = await proposes(home, "Radar");
    await until(() => expect(radarHome.screen()).toContain("Invitación enviada a Luis"));
    const chessAway = await creates(away);
    await until(() => expect(chessAway.screen()).toContain("Invitación enviada a Ana"));

    radarHome.look();
    await until(() => expect(radarHome.screen()).toContain("Luis propone jugar Ajedrez."));
    radarHome.button("Ahora no").click();
    await until(() => expect(radarHome.screen()).toContain("Le dijiste que ahora no a Luis."));
    chessAway.look();
    await until(() => expect(chessAway.screen()).toContain("Ana dijo que ahora no."));

    radarHome.button("Volver a invitar a Luis").click();
    await until(() => expect(radarHome.screen()).toContain("Invitación enviada a Luis"));
    chessAway.look();
    await until(() => expect(chessAway.screen()).toContain("Ana propone jugar Radar."));
    chessAway.button("Aceptar").click();
    await until(() => expect(chessAway.went).toEqual([`/radar/${radarHome.code()}`]));
    const joined = chessAway.follow();
    await until(() => expect(joined.screen()).toContain("Escondé tus barcos"));
    expect([...home.errors, ...away.errors, ...radarHome.errors, ...chessAway.errors, ...joined.errors]).toEqual([]);
  }, 30_000);

  it.each<[VsFamily, string]>([
    ["duel", "Tic Tac Toe"],
    ["radar", "Quiz"],
    ["chess", "Cruza"],
    ["cruza", "Ajedrez"],
  ])("is offered after a %s match too, and leads to %s", async (family, game) => {
    const srv = server();
    const { home, away } = await atTheResult(srv, family);
    const next = await proposes(home, game);
    away.look();
    await until(() => expect(away.screen()).toContain(`Ana propone jugar ${game}.`));
    away.button("Aceptar").click();
    await until(() => expect(away.went.length).toBe(1));
    const joined = away.follow();
    await until(() =>
      expect(joined.win.localStorage.getItem(`urbano.${SEAT_OF[game] ?? "radar"}.v1:${next.code()}`)).toBeTruthy()
    );
    next.look();
    await until(() => expect(next.screen()).not.toMatch(/Partida creada|Quiz creado/)); // the match is on for both
    expect([...home.errors, ...away.errors, ...next.errors, ...joined.errors]).toEqual([]);
  }, 30_000);

  it("does nothing on a create screen that was not reached from the picker", async () => {
    const srv = server();
    const { home } = await atTheResult(srv, "linea");
    home.button("Cambiar de juego").click();
    home.button("Radar").click();
    // The same tab later opens Radar from the Home: the old choice must not send an invitation.
    const plain = open(srv, "Ana", "/radar.html", {
      local: stored(home.win.localStorage),
      session: stored(home.win.sessionStorage),
    });
    await until(() => expect(plain.screen()).toContain("Jugás como"));
    expect(plain.screen()).not.toContain("invitación");
    plain.button("Crear partida").click();
    await until(() => expect(plain.screen()).toContain("Partida creada"));
    expect(plain.screen()).not.toContain("Invitación");
    expect(await srv.offers.find(home.code())).toBeNull();
  }, 30_000);
});

describe("the rules of a proposal", () => {
  const call = async (srv: Server, token: string, path: string, body?: unknown, family = "linea") => {
    const response = await srv.handle(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-vs-family": family, "x-vs-token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [response.status, await response.json()] as const;
  };

  it("is only for the two players of a finished room, and only the other one answers it", async () => {
    const srv = server();
    const room = await srv.finished("linea");
    const propose = { toGame: "radar", toCode: "ABCDEF" };
    expect((await call(srv, "nobody", "/api/vs/next", propose))[0]).toBe(401);
    expect((await call(srv, room.home, "/api/vs/next", propose, "raffle"))[0]).toBe(400);
    expect((await call(srv, room.home, "/api/vs/next", { toGame: "poker", toCode: "ABCDEF" }))[1]).toEqual({ error: "INVALID_GAME" });
    expect((await call(srv, room.home, "/api/vs/next", { toGame: "radar", toCode: "abc" }))[1]).toEqual({ error: "INVALID_CODE" });
    expect((await call(srv, room.home, "/api/vs/next", { toGame: "radar", toCode: room.code }))[1]).toEqual({ error: "INVALID_CODE" });

    expect(await call(srv, room.home, "/api/vs/next", propose)).toEqual([
      200,
      { rivalName: "Luis", offer: { game: "radar", code: "ABCDEF", mine: true, status: "PENDING" } },
    ]);
    expect((await call(srv, room.away, "/api/vs/next"))[1]).toEqual({
      rivalName: "Ana",
      offer: { game: "radar", code: "ABCDEF", mine: false, status: "PENDING" },
    });
    const yes = { toCode: "ABCDEF", accept: true };
    expect(await call(srv, room.home, "/api/vs/next/answer", yes)).toEqual([409, { error: "NO_OFFER" }]); // their own
    expect((await call(srv, room.away, "/api/vs/next/answer", { toCode: "ZZZZZZ", accept: true }))[0]).toBe(409); // not the one they saw
    expect((await call(srv, room.away, "/api/vs/next/answer", { toCode: "ABCDEF", accept: "yes" }))[0]).toBe(400);
    expect((await call(srv, room.away, "/api/vs/next/answer", yes))[0]).toBe(200);
    expect((await call(srv, room.home, "/api/vs/next"))[1].offer.status).toBe("ACCEPTED");
    expect((await call(srv, room.away, "/api/vs/next/answer", yes))[0]).toBe(409); // answered once
  });

  it("waits for the match to end, and is forgotten after two hours", async () => {
    const srv = server();
    const playing = await srv.handle("/api/linea/rooms", {
      method: "POST",
      headers: { Authorization: "Bearer name:Ana" },
      body: JSON.stringify({ game: "TICTACTOE" }),
    });
    const waiting = (await playing.json()) as { token: string };
    expect(await call(srv, waiting.token, "/api/vs/next", { toGame: "radar", toCode: "ABCDEF" })).toEqual([409, { error: "NOT_FINISHED" }]);

    const room = await srv.finished("linea");
    await call(srv, room.home, "/api/vs/next", { toGame: "radar", toCode: "ABCDEF" });
    srv.advance(2 * 60 * 60 * 1000 + 1);
    expect((await call(srv, room.away, "/api/vs/next"))[1].offer).toBeNull();
    expect((await call(srv, room.away, "/api/vs/next/answer", { toCode: "ABCDEF", accept: true }))[0]).toBe(409);
  });
});

describe("the table behind it", () => {
  const migration = read("supabase/migrations/20261231130000_vs_next_game.sql");

  it("is closed to every client role from the first instant, and the server's columns are the ones it writes", () => {
    expect(migration).toContain("alter table public.vs_next_games enable row level security;");
    expect(migration).toContain("revoke all on table public.vs_next_games from public, anon, authenticated;");
    expect(migration).toContain("grant select, insert, update, delete on table public.vs_next_games to service_role;");
    expect(migration).not.toMatch(/create\s+policy/i);
    const repository = read("lib/vs/db/supabaseNextGameRepository.ts");
    for (const column of ["from_code", "from_match_number", "from_side", "to_game", "to_code", "status", "created_at", "answered_at"]) {
      expect(migration, column).toMatch(new RegExp(`^  ${column}\\s`, "m"));
      expect(repository, column).toContain(column);
    }
  });
});
