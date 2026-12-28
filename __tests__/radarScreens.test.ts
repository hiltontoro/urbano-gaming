import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryRadarRepository } from "../lib/radar/db/inMemoryRadarRepository";
import {
  RADAR_TOKEN_HEADER,
  createRadarRoom,
  fireRadarShot,
  joinRadarRoom,
  previewRadarRoom,
  readRadarRoom,
  requestRadarRematch,
  setupRadarBoard,
  type RadarHttpEnv,
} from "../lib/radar/http/handlers";
import { RadarService } from "../lib/radar/service";
import { pulseFormsAreValid } from "../lib/session/pulseFormValidation";
import { fakeUrbanoAuth, testPlayers } from "./helpers/players";

/**
 * The screens of URBANO Radar (/radar). The ACTUAL shipped page and script run in jsdom, one window per phone, against the real
 * route handlers, service and rules over the in-memory repository.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE = read("public/radar.html");
const SCRIPT = read("public/radar.js");
// The code field and the QR, loaded by the page before its own script.
const SHARED = read("public/triviaScreenQr.js") + "\n;" + read("public/roomShare.js") + "\n;" + read("public/playGate.js");
const ORIGIN = "http://radar.test";
const LETTERS = "ABCDEFGH";

function server() {
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryRadarRepository(undefined, { now: () => clock.now, random: () => 0 });
  const env: RadarHttpEnv = { service: new RadarService({ repo }), player: testPlayers, logError: () => {} };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "/api/radar/rooms") return createRadarRoom(env, request);
    const join = /^\/api\/radar\/rooms\/([^/]+)\/join$/.exec(url);
    if (join) return joinRadarRoom(env, request, decodeURIComponent(join[1]));
    const preview = /^\/api\/radar\/rooms\/([^/]+)$/.exec(url);
    if (preview) return previewRadarRoom(env, decodeURIComponent(preview[1]));
    if (url === "/api/radar/room") return readRadarRoom(env, request);
    if (url === "/api/radar/room/setup") return setupRadarBoard(env, request);
    if (url === "/api/radar/room/fire") return fireRadarShot(env, request);
    if (url === "/api/radar/room/rematch") return requestRadarRematch(env, request);
    throw new Error(`the page asked for something that does not exist: ${url}`);
  }
  const view = async (token: string) =>
    (await (await readRadarRoom(env, new Request(ORIGIN, { headers: { [RADAR_TOKEN_HEADER]: token } }))).json()).state;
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
function open(srv: Server, address = "/radar") {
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
  /** A cell of a board by the start of what it says of itself; the first board on screen unless named. */
  const cell = (name: string, boardLabel?: string) => {
    const scope = boardLabel ? doc.querySelector(`.board[aria-label="${boardLabel}"]`)! : doc.querySelector(".board")!;
    return [...scope.querySelectorAll<HTMLElement>("[aria-label]")].find((c) => {
      const label = c.getAttribute("aria-label")!;
      return label === name || label.startsWith(name + ",");
    })! as HTMLButtonElement;
  };
  const look = () => doc.dispatchEvent(new win.Event("visibilitychange"));
  /** Signs this phone in with another account: the player's name is the account's. */
  const type = (value: string) => auth.signInAs(value);
  const code = () => win.location.pathname.split("/")[2] as string;
  const token = () => win.localStorage.getItem("urbano.radar.v1:" + code()) as string;
  return { win, doc, errors, auth, screen, button, cell, look, type, code, token };
}
type Phone = ReturnType<typeof open>;

async function pair(srv: Server, names: [string, string] = ["Ana", "Luis"]) {
  const home = open(srv);
  await until(() => expect(home.screen()).toContain("Juegas como"));
  home.type(names[0]);
  expect(home.doc.querySelector("#rs-code")).not.toBeNull();
  home.button("Crear partida").click();
  await until(() => expect(home.screen()).toContain("Partida creada"));
  expect(home.doc.querySelector(".rs-code")!.textContent).toBe(home.code());
  expect(home.doc.querySelector("svg.rs-qr path")!.getAttribute("d")).toContain("h1v1h-1z");
  const away = open(srv, `/radar/${home.code()}`);
  await until(() => expect(away.screen()).toContain("te retó en URBANO Radar"));
  away.type(names[1]);
  away.button("Aceptar el reto").click();
  await until(() => expect(away.screen()).toContain("Esconde tus barcos"));
  home.look();
  await until(() => expect(home.screen()).toContain("Esconde tus barcos"));
  return { home, away };
}

/** The four boats, one per odd row, placed by tapping: A1 (4), A3 (3), A5 and A7 (2). */
function place(phone: Phone) {
  for (const name of ["A1", "A3", "A5", "A7"]) phone.cell(name).click();
}

async function playing(srv: Server) {
  const phones = await pair(srv);
  place(phones.home);
  phones.home.button("¡Listo!").click();
  await until(() => expect(phones.home.screen()).toContain("Barcos escondidos"));
  phones.away.look();
  await until(() => expect(phones.away.screen()).toContain("Ana ya escondió los suyos"));
  place(phones.away);
  phones.away.button("¡Listo!").click();
  await until(() => expect(phones.away.screen()).toContain("Sorteando quién empieza"));
  srv.advance(3_500);
  phones.home.look();
  phones.away.look();
  await until(() => expect(phones.home.screen()).toContain("Tu turno")); // random() is 0: HOME starts
  await until(() => expect(phones.away.screen()).toContain("Turno de Ana"));
  return phones;
}

async function shoot(shooter: Phone, watcher: Phone, name: string) {
  await until(() => expect(shooter.screen()).toContain("Tu turno"));
  shooter.cell(name).click();
  shooter.button(`Disparar en ${name}`).click();
  await until(() => expect(shooter.screen()).toContain(`Disparaste en ${name}`));
  watcher.look();
  await until(() => expect(watcher.screen()).toContain(`disparó en ${name}`));
}

describe("URBANO Radar screens", () => {
  it("places by hand: a boat that would stick out is pushed in, overlap is refused, a tap takes it back", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const ready = () => home.button("¡Listo!");
    home.cell("H1").click(); // four cells from H1 to the right: E1 to H1
    expect(home.cell("E1").getAttribute("aria-label")).toBe("E1, tu barco");
    home.cell("H1").click(); // taken back
    expect(home.cell("E1").getAttribute("aria-label")).toBe("E1");
    home.cell("A1").click(); // the four again
    home.cell("A1").click(); // picks it up, does not stack
    place(home);
    expect(ready().disabled).toBe(false);
    home.cell("A7").click(); // take the last one back
    expect(ready().disabled).toBe(true);
    home.cell("B1").click(); // on top of the four
    expect(ready().disabled).toBe(true);
    expect(home.errors).toEqual([]);
  });

  it("marks the chosen figure over the site's own secondary-button style", async () => {
    // These tests load no CSS, so the choice was registered and could not be seen. This holds the two things that make it
    // show: the figures are secondary buttons, and the chosen rule names that class to outweigh the site's.
    const srv = server();
    const { home } = await pair(srv);
    expect(home.doc.querySelector('.pieces [aria-checked="true"]')!.classList.contains("btn-secondary")).toBe(true);
    expect(read("public/radar.css")).toContain('.pieces button.btn-secondary[aria-checked="true"]');
  });

  it("arranges at random a layout the server accepts", async () => {
    const srv = server();
    const { home } = await pair(srv);
    home.button("Acomodar por mí").click();
    home.button("¡Listo!").click();
    await until(() => expect(home.screen()).toContain("Barcos escondidos"));
    const view = await srv.view(home.token());
    expect(pulseFormsAreValid(view.match.yourForms)).toBe(true);
  });

  it("draws each boat over its own cells, lying or standing", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const boats = () =>
      [...home.doc.querySelectorAll<HTMLElement>(".board .boat")].map((b) => [b.dataset.boat, b.style.gridRow, b.style.gridColumn]);
    expect(boats()).toEqual([]);
    home.cell("H1").click(); // E1 to H1: grid lines start after the letters and the numbers
    expect(boats()).toEqual([["portaaviones", "2 / 3", "6 / 10"]]);
    home.button("Horizontal ↔ (cambiar)").click();
    home.cell("A3").click(); // A3 to A5
    expect(boats()).toEqual([["portaaviones", "2 / 3", "6 / 10"], ["submarino", "4 / 7", "2 / 3"]]);
    expect(home.doc.querySelector('.boat[data-boat="submarino"] svg')!.getAttribute("viewBox")).toBe("0 0 100 300");
    expect([...home.doc.querySelectorAll('.pieces [role="radio"]')].map((b) => b.getAttribute("aria-label"))).toEqual([
      "Portaaviones, 4 casillas, colocado",
      "Submarino, 3 casillas, colocado",
      "Lancha, 2 casillas",
      "Velero, 2 casillas",
    ]);
    expect(home.errors).toEqual([]);
  });

  it("a whole game: turns, shots, the winner, the reveal and a rematch", async () => {
    const srv = server();
    const { home, away } = await playing(srv);
    const figures = ["A1", "B1", "C1", "D1", "A3", "B3", "C3", "A5", "B5", "A7", "B7"];
    const water = LETTERS.split("").map((l) => l + "8").concat(LETTERS.split("").map((l) => l + "6"));
    // Before its turn a phone cannot choose a cell.
    expect(away.cell("A1").disabled).toBe(true);
    for (const [i, name] of figures.entries()) {
      if (i === figures.length - 1) {
        // The last one ends the game: there is no next turn.
        await until(() => expect(home.screen()).toContain("Tu turno"));
        home.cell(name).click();
        home.button(`Disparar en ${name}`).click();
        await until(() => expect(home.screen()).toContain("¡Ganaste!"));
        away.look();
        break;
      }
      await shoot(home, away, name);
      await shoot(away, home, water[i]);
      if (i === 0) {
        // What has been found shows; what has not, does not exist on this phone.
        expect(home.cell("A1").getAttribute("aria-label")).toBe("A1, tocado");
        // A boat that is not sunk yet is nowhere on the shooter's phone.
        expect(home.doc.querySelector(".boat-sunk")).toBeNull();
        expect(home.cell("B1").getAttribute("aria-label")).toBe("B1");
      }
      if (i === 3) {
        // The fourth hit sinks the first boat: it shows on the shooter's board, and in red on its owner's.
        expect(home.cell("A1").getAttribute("aria-label")).toBe("A1, barco hundido");
        expect([...home.doc.querySelectorAll<HTMLElement>(".boat-sunk")].map((b) => b.dataset.boat)).toEqual(["portaaviones"]);
        expect([...away.doc.querySelectorAll<HTMLElement>(".boat-lost")].map((b) => b.dataset.boat)).toEqual(["portaaviones"]);
      }
    }
    await until(() => expect(home.screen()).toContain("¡Ganaste!"));
    await until(() => expect(away.screen()).toContain("Ganó Ana"));
    expect(away.screen()).toContain("Lo que escondió Ana");
    expect(away.doc.querySelectorAll('.board[aria-label="Barcos de Ana"] .boat')).toHaveLength(4);
    home.button("Revancha").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha"));
    away.button("Revancha").click();
    await until(() => expect(away.screen()).toContain("Esconde tus barcos"));
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("says who let turns go by, and who lost for it", async () => {
    const srv = server();
    const { home, away } = await playing(srv);
    srv.advance(61_200);
    home.look();
    away.look();
    await until(() => expect(home.screen()).toContain("Dejaste pasar 1 de 3 turnos"));
    await until(() => expect(away.screen()).toContain("Ana dejó pasar 1 de 3 turnos"));
    for (const name of ["A8", "B8"]) {
      await shoot(away, home, name);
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
    const { home, away } = await pair(srv, [evil, "Luis"]);
    expect(away.screen()).toContain(evil);
    expect(away.doc.querySelector("#screen img[src='x']")).toBeNull();
    expect((away.win as any).pwned).toBeUndefined();
    expect((home.win as any).pwned).toBeUndefined();
  });
});
