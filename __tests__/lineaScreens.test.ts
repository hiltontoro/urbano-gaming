import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryLineaRepository } from "../lib/linea/db/inMemoryLineaRepository";
import {
  LINEA_TOKEN_HEADER,
  createLineaRoom,
  joinLineaRoom,
  playLineaMove,
  previewLineaRoom,
  readLineaRoom,
  requestLineaRematch,
  type LineaHttpEnv,
} from "../lib/linea/http/handlers";
import { LineaService } from "../lib/linea/service";
import { fakeUrbanoAuth, testPlayers } from "./helpers/players";

/**
 * The screens of Tic Tac Toe and 4 en línea. The ACTUAL shipped page and script run in jsdom, one window per phone, against the real
 * route handlers, service and rules over the in-memory repository.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE = read("public/linea.html");
const SCRIPT = read("public/linea.js");
// The code field and the QR, loaded by the page before its own script.
const SHARED = read("public/triviaScreenQr.js") + "\n;" + read("public/roomShare.js") + "\n;" + read("public/playGate.js");
const ORIGIN = "http://linea.test";

function server() {
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryLineaRepository(undefined, { now: () => clock.now, random: () => 0 });
  const env: LineaHttpEnv = { service: new LineaService({ repo }), player: testPlayers, logError: () => {} };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "/api/linea/rooms") return createLineaRoom(env, request);
    const join = /^\/api\/linea\/rooms\/([^/]+)\/join$/.exec(url);
    if (join) return joinLineaRoom(env, request, decodeURIComponent(join[1]));
    const preview = /^\/api\/linea\/rooms\/([^/]+)$/.exec(url);
    if (preview) return previewLineaRoom(env, decodeURIComponent(preview[1]));
    if (url === "/api/linea/room") return readLineaRoom(env, request);
    if (url === "/api/linea/room/move") return playLineaMove(env, request);
    if (url === "/api/linea/room/rematch") return requestLineaRematch(env, request);
    throw new Error(`the page asked for something that does not exist: ${url}`);
  }
  const view = async (token: string) =>
    (await (await readLineaRoom(env, new Request(ORIGIN, { headers: { [LINEA_TOKEN_HEADER]: token } }))).json()).state;
  return {
    handle,
    view,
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
function open(srv: Server, address = "/tictactoe") {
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
  /** A cell by the start of what it says of itself. */
  const cell = (name: string) =>
    [...doc.querySelectorAll<HTMLButtonElement>(".board button")].find((c) => {
      const label = c.getAttribute("aria-label")!;
      return label === name || label.startsWith(name + ",");
    })!;
  const look = () => doc.dispatchEvent(new win.Event("visibilitychange"));
  /** Signs this phone in with another account: the player's name is the account's. */
  const type = (value: string) => auth.signInAs(value);
  const code = () => win.location.pathname.split("/")[2] as string;
  const token = () => win.localStorage.getItem("urbano.linea.v1:" + code()) as string;
  return { win, doc, errors, auth, screen, button, cell, look, type, code, token };
}
type Phone = ReturnType<typeof open>;

async function pair(srv: Server, game: "tictactoe" | "cuatro" = "tictactoe", names: [string, string] = ["Ana", "Luis"]) {
  const title = game === "cuatro" ? "4 en línea" : "Tic Tac Toe";
  const home = open(srv, `/${game}`);
  await until(() => expect(home.screen()).toContain("Juegas como"));
  expect(home.screen()).toContain(title);
  home.type(names[0]);
  expect(home.doc.querySelector("#rs-code")).not.toBeNull();
  home.button("Crear partida").click();
  await until(() => expect(home.screen()).toContain("Partida creada"));
  expect(home.doc.querySelector(".rs-code")!.textContent).toBe(home.code());
  expect(home.doc.querySelector("svg.rs-qr path")!.getAttribute("d")).toContain("h1v1h-1z");
  // The shared code entry sends /linea/CODE, which does not say the game: the server does.
  const away = open(srv, `/linea/${home.code()}`);
  await until(() => expect(away.screen()).toContain(`te retó en ${title}`));
  away.type(names[1]);
  away.button("Aceptar el reto").click();
  await until(() => expect(away.screen()).toContain("Sorteando quién empieza"));
  expect(away.win.location.pathname).toBe(`/${game}/${home.code()}`);
  srv.advance(3_500);
  home.look();
  away.look();
  await until(() => expect(home.screen()).toContain("Tu turno")); // random() is 0: HOME starts
  await until(() => expect(away.screen()).toContain(`Turno de ${names[0]}`));
  return { home, away };
}

/** `mover` taps a cell and `watcher` sees it. */
async function move(mover: Phone, watcher: Phone, name: string) {
  await until(() => expect(mover.screen()).toContain("Tu turno"));
  mover.cell(name).click();
  await until(() => expect(mover.cell(name).getAttribute("aria-label")).toContain("tuya"));
  watcher.look();
  await until(() => expect(watcher.cell(name).getAttribute("aria-label")).toContain("de "));
}

describe("Tic Tac Toe and 4 en línea screens", () => {
  it("a whole Tic Tac Toe: turns, the winning line, the series and a rematch the other one starts", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    expect(away.cell("A1").disabled).toBe(true); // not their turn
    await move(home, away, "A1");
    expect(home.cell("A1").textContent).toBe("✕");
    expect(away.cell("A1").disabled).toBe(true); // taken
    await move(away, home, "A2");
    await move(home, away, "B1");
    await move(away, home, "B2");
    await until(() => expect(home.screen()).toContain("Tu turno"));
    home.cell("C1").click();
    await until(() => expect(home.screen()).toContain("¡Ganaste!"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ganó Ana"));
    expect(away.doc.querySelectorAll(".board .is-winning")).toHaveLength(3);
    expect(away.screen()).toContain("Ana 1 · Luis 0");
    home.button("Revancha").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha"));
    away.button("Revancha").click();
    await until(() => expect(away.screen()).toContain("Revancha: empiezas tú"));
    home.look();
    await until(() => expect(home.screen()).toContain("Revancha: empieza Luis"));
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("in 4 en línea a tap anywhere in a column drops the piece to the bottom", async () => {
    const srv = server();
    const { home, away } = await pair(srv, "cuatro");
    home.cell("C1").click(); // the top cell of column C
    await until(() => expect(home.cell("C6").getAttribute("aria-label")).toBe("C6, tuya"));
    expect(home.cell("C1").getAttribute("aria-label")).toBe("C1");
    away.look();
    await until(() => expect(away.screen()).toContain("Tu turno"));
    away.cell("C6").click(); // a taken cell still drops on top of it
    await until(() => expect(away.cell("C5").getAttribute("aria-label")).toBe("C5, tuya"));
    expect([...home.errors, ...away.errors]).toEqual([]);
  });

  it("opens the game the Home card asked for", async () => {
    const srv = server();
    const four = open(srv, "/linea.html?juego=cuatro");
    await until(() => expect(four.screen()).toContain("4 en línea"));
    const three = open(srv, "/linea.html?juego=tictactoe");
    await until(() => expect(three.screen()).toContain("Tic Tac Toe"));
  });

  it("says who let turns go by, and who lost for it", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    srv.advance(61_200);
    home.look();
    away.look();
    await until(() => expect(home.screen()).toContain("Dejaste pasar 1 de 3 turnos"));
    await until(() => expect(away.screen()).toContain("Ana dejó pasar 1 de 3 turnos"));
    for (const name of ["A1", "B2"]) {
      await move(away, home, name);
      srv.advance(61_200);
      home.look();
      away.look();
    }
    await until(() => expect(home.screen()).toContain("Ganó Luis: dejaste pasar 3 turnos."));
    await until(() => expect(away.screen()).toContain("¡Ganaste! Ana dejó pasar 3 turnos."));
  });

  it("a name is only ever text", async () => {
    const srv = server();
    const evil = '<img src=x onerror="window.pwned=1">';
    const { home, away } = await pair(srv, "tictactoe", [evil, "Luis"]);
    expect(away.screen()).toContain(evil);
    expect(away.doc.querySelector("#screen img[src='x']")).toBeNull();
    expect((away.win as any).pwned).toBeUndefined();
    expect((home.win as any).pwned).toBeUndefined();
  });
});
