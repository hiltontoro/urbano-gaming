import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryChessRepository } from "../lib/chess/db/inMemoryChessRepository";
import {
  CHESS_TOKEN_HEADER,
  answerChessDraw,
  createChessRoom,
  joinChessRoom,
  playChessMove,
  previewChessRoom,
  readChessRoom,
  requestChessRematch,
  resignChessMatch,
  type ChessHttpEnv,
} from "../lib/chess/http/handlers";
import { ChessService } from "../lib/chess/service";
import { fakeUrbanoAuth, testPlayers } from "./helpers/players";

/**
 * The chess screens. The ACTUAL shipped page and script run in jsdom, one window per phone, against the real route handlers,
 * service and rules over the in-memory repository.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE = read("public/ajedrez.html");
const SCRIPT = read("public/ajedrez.js");
// The code field and the QR, loaded by the page before its own script.
const SHARED = read("public/triviaScreenQr.js") + "\n;" + read("public/roomShare.js") + "\n;" + read("public/playGate.js");
const ORIGIN = "http://chess.test";

function server() {
  const clock = { now: Date.UTC(2030, 0, 1) };
  // random() is 0: HOME, who creates the room, plays white.
  const repo = new InMemoryChessRepository(undefined, { now: () => clock.now, random: () => 0 });
  const env: ChessHttpEnv = { service: new ChessService({ repo }), player: testPlayers, logError: () => {} };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "/api/chess/rooms") return createChessRoom(env, request);
    const join = /^\/api\/chess\/rooms\/([^/]+)\/join$/.exec(url);
    if (join) return joinChessRoom(env, request, decodeURIComponent(join[1]));
    const preview = /^\/api\/chess\/rooms\/([^/]+)$/.exec(url);
    if (preview) return previewChessRoom(env, decodeURIComponent(preview[1]));
    if (url === "/api/chess/room") return readChessRoom(env, request);
    if (url === "/api/chess/room/move") return playChessMove(env, request);
    if (url === "/api/chess/room/resign") return resignChessMatch(env, request);
    if (url === "/api/chess/room/draw") return answerChessDraw(env, request);
    if (url === "/api/chess/room/rematch") return requestChessRematch(env, request);
    throw new Error(`the page asked for something that does not exist: ${url}`);
  }
  /** A move sent without the screen, to set a board up. */
  async function send(token: string, uci: string) {
    const response = await handle("/api/chess/room/move", {
      method: "POST",
      headers: { [CHESS_TOKEN_HEADER]: token },
      body: JSON.stringify({ matchNumber: 1, from: uci.slice(0, 2), to: uci.slice(2, 4) }),
    });
    if (response.status !== 200) throw new Error(`${uci}: ${await response.text()}`);
  }
  return {
    handle,
    send,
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

/** One phone. */
function open(srv: Server, address = "/ajedrez") {
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => {
    if (!/Not implemented/.test(error.message)) errors.push(error.message);
  });
  const dom = new JSDOM(PAGE, {
    url: ORIGIN + address,
    runScripts: "dangerously", // so that markup smuggled into the page would run, and be noticed
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      (window as any).fetch = (url: string, init: any) => srv.handle(url, init);
    },
  });
  windows.push(dom.window);
  const win = dom.window as any;
  const doc: Document = dom.window.document;
  const auth = fakeUrbanoAuth(win);
  win.eval(SHARED);
  win.eval(SCRIPT);

  const screen = () => (doc.querySelector("#screen")?.textContent ?? "").replace(/\s+/g, " ").trim();
  const button = (label: string) => {
    const found = [...doc.querySelectorAll<HTMLButtonElement>("#screen button")].find((b) => b.textContent === label);
    if (!found) throw new Error(`no button «${label}» on: ${screen()}`);
    return found;
  };
  const square = (name: string) => doc.querySelector<HTMLButtonElement>(`[data-square="${name}"]`)!;
  const label = (name: string) => square(name).getAttribute("aria-label")!;
  const marked = (kind: string) => [...doc.querySelectorAll(`.chess-board .${kind}`)].map((s) => s.getAttribute("data-square")).sort();
  const clocks = () => [...doc.querySelectorAll(".chess-clock")].map((c) => c.textContent);
  const look = () => doc.dispatchEvent(new win.Event("visibilitychange"));
  /** Signs this phone in with another account: the player's name is the account's. */
  const type = (value: string) => auth.signInAs(value);
  const code = () => win.location.pathname.split("/")[2] as string;
  const token = () => win.localStorage.getItem("urbano.chess.v1:" + code()) as string;
  return { win, doc, errors, auth, screen, button, square, label, marked, clocks, look, type, code, token };
}
type Phone = ReturnType<typeof open>;

async function pair(srv: Server, names: [string, string] = ["Ana", "Luis"], minutes = 10) {
  const home = open(srv);
  await until(() => expect(home.screen()).toContain("Juegas como"));
  home.type(names[0]);
  if (minutes !== 10) home.button(`${minutes} min`).click();
  expect(home.doc.querySelector("#rs-code")).not.toBeNull();
  home.button("Crear partida").click();
  await until(() => expect(home.screen()).toContain("Partida creada"));
  expect(home.doc.querySelector(".rs-code")!.textContent).toBe(home.code());
  expect(home.doc.querySelector("svg.rs-qr path")!.getAttribute("d")).toContain("h1v1h-1z");
  const away = open(srv, `/ajedrez/${home.code()}`);
  await until(() => expect(away.screen()).toContain("te retó en Ajedrez"));
  expect(away.screen()).toContain(`${minutes} minutos por jugador`);
  away.type(names[1]);
  away.button("Aceptar el reto").click();
  await until(() => expect(away.screen()).toContain("Sorteando colores… Juegas con las negras."));
  srv.advance(3_500);
  home.look();
  away.look();
  await until(() => expect(home.screen()).toContain("Tu turno"));
  await until(() => expect(away.screen()).toContain(`Turno de ${names[0]}`));
  return { home, away };
}

/** `mover` taps a piece and where it goes, and `watcher` sees it. */
async function move(mover: Phone, watcher: Phone, uci: string) {
  const [from, to] = [uci.slice(0, 2), uci.slice(2, 4)];
  await until(() => expect(mover.square(from).disabled).toBe(false));
  mover.square(from).click();
  mover.square(to).click();
  await until(() => expect(mover.label(to)).toContain("tu "));
  watcher.look();
  await until(() => expect(watcher.marked("is-last")).toEqual([from, to].sort()));
}

describe("chess screens", () => {
  it("marks the chosen time, by touch or with the arrows", async () => {
    const home = open(server());
    await until(() => expect(home.doc.querySelector(".chess-times")).not.toBeNull());
    const chosen = () => [...home.doc.querySelectorAll('.chess-times [aria-checked="true"]')].map((b) => b.textContent);
    expect(chosen()).toEqual(["10 min"]);
    home.button("15 min").click();
    expect(chosen()).toEqual(["15 min"]);
    home.button("15 min").dispatchEvent(new (home.win as any).KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(chosen()).toEqual(["5 min"]);
  });

  it("each one sees their own colour at the bottom, with full clocks", async () => {
    const srv = server();
    const { home, away } = await pair(srv, ["Ana", "Luis"], 5);
    const order = (phone: Phone) => [...phone.doc.querySelectorAll(".chess-board button")].map((b) => b.getAttribute("data-square"));
    expect([order(home)[0], order(home)[63]]).toEqual(["a8", "h1"]);
    expect([order(away)[0], order(away)[63]]).toEqual(["h1", "a8"]);
    expect(home.label("e2")).toBe("e2, tu peón");
    expect(away.label("e2")).toBe("e2, peón de Ana");
    expect(away.square("e7").disabled).toBe(true); // not their turn
    expect(home.clocks()).toEqual(["5:00", "5:00"]);
    expect(home.screen()).toContain("Los relojes arrancan cuando los dos hayan movido.");
    // A minute to think about the first move costs nothing, for either of them.
    srv.advance(60_000);
    await move(home, away, "e2e4");
    expect(home.clocks()).toEqual(["5:00", "5:00"]);
    srv.advance(60_000);
    await move(away, home, "e7e5");
    expect(home.clocks()).toEqual(["5:00", "5:00"]); // counted to the second: barely started
    expect(home.screen()).not.toContain("Los relojes arrancan cuando");
    srv.advance(60_000);
    home.look();
    await until(() => expect(home.clocks()).toEqual(["5:00", "4:00"])); // the rival above, one's own below
    expect([...home.errors, ...away.errors]).toEqual([]);
  });

  it("marks where the chosen piece can go, and a whole game ends in mate with a rematch", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    home.square("e2").click();
    expect(home.marked("is-selected")).toEqual(["e2"]);
    expect(home.marked("is-target")).toEqual(["e3", "e4"]);
    home.square("g1").click(); // another piece of one's own
    expect(home.marked("is-target")).toEqual(["f3", "h3"]);
    home.square("g1").click(); // and again to put it down
    expect(home.marked("is-selected")).toEqual([]);

    await move(home, away, "f2f3");
    await move(away, home, "e7e5");
    await move(home, away, "g2g4");
    await until(() => expect(away.screen()).toContain("Tu turno"));
    away.square("d8").click();
    away.square("h4").click();
    await until(() => expect(away.screen()).toContain("¡Jaque mate! Ganaste."));
    home.look();
    await until(() => expect(home.screen()).toContain("Jaque mate: ganó Luis."));
    expect(home.marked("in-check")).toEqual(["e1"]);
    expect(home.screen()).toContain("Ana 0 · Luis 1");

    home.button("Revancha").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha"));
    away.button("Revancha").click();
    await until(() => expect(away.screen()).toContain("Revancha: cambian los colores. Juegas con las blancas."));
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("asks what a pawn becomes on the last row", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    const white = home.token();
    const black = away.token();
    for (const [i, uci] of "h2h4 g7g5 h4g5 g8f6 g5g6 a7a6 g6g7 a6a5".split(" ").entries()) await srv.send(i % 2 ? black : white, uci);
    home.look();
    await until(() => expect(home.label("g7")).toBe("g7, tu peón"));
    home.square("g7").click();
    home.square("h8").click(); // takes the rook
    expect(home.screen()).toContain("¿En qué se convierte?");
    home.button("Caballo").click();
    await until(() => expect(home.label("h8")).toBe("h8, tu caballo"));
    expect([...home.errors, ...away.errors]).toEqual([]);
  });

  it("offers a draw the other one can turn down or accept", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    home.button("Ofrecer tablas").click();
    await until(() => expect(home.screen()).toContain("Ofreciste tablas. Esperando a Luis…"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana te ofrece tablas."));
    away.button("Seguir jugando").click();
    await until(() => expect(away.screen()).not.toContain("te ofrece tablas"));
    home.look();
    await until(() => expect(home.screen()).not.toContain("Ofreciste tablas"));
    home.button("Ofrecer tablas").click();
    await until(() => expect(home.screen()).toContain("Ofreciste tablas"));
    away.look();
    await until(() => expect(away.screen()).toContain("te ofrece tablas"));
    away.button("Aceptar tablas").click();
    await until(() => expect(away.screen()).toContain("Tablas de común acuerdo."));
    home.look();
    await until(() => expect(home.screen()).toContain("Tablas de común acuerdo."));
  });

  it("asks before resigning", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    away.button("Rendirme").click();
    expect(away.screen()).toContain("¿Seguro que te rindes?");
    away.button("No, seguir").click();
    expect(away.screen()).not.toContain("¿Seguro");
    away.button("Rendirme").click();
    away.button("Sí, me rindo").click();
    await until(() => expect(away.screen()).toContain("Te rendiste: ganó Ana."));
    home.look();
    await until(() => expect(home.screen()).toContain("¡Ganaste! Luis se rindió."));
  });

  it("says who ran out of time", async () => {
    const srv = server();
    const { home, away } = await pair(srv, ["Ana", "Luis"], 5);
    await move(home, away, "e2e4");
    await move(away, home, "e7e5");
    srv.advance(5 * 60_000 + 2_000);
    home.look();
    away.look();
    await until(() => expect(home.screen()).toContain("Se te acabó el tiempo: ganó Luis."));
    await until(() => expect(away.screen()).toContain("¡Ganaste! A Ana se le acabó el tiempo."));
  });

  it("a name is only ever text", async () => {
    const srv = server();
    const evil = '<img src=x onerror="window.pwned=1">';
    const { home, away } = await pair(srv, [evil, "Luis"]);
    expect(away.screen()).toContain(evil);
    expect(away.doc.querySelector("#screen img[src='x']")).toBeNull();
    expect((away.win as any).pwned).toBeUndefined();
    expect((home.win as any).pwned).toBeUndefined();
  });
});
