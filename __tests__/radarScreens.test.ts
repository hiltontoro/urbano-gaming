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
  radarSeat,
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
// The language module. Only the tests about the language load it: without it the page speaks Spanish.
const I18N = read("public/urbanoI18n.js");
const ORIGIN = "http://radar.test";
const LETTERS = "ABCDEFGH";

function server() {
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryRadarRepository(undefined, { now: () => clock.now, random: () => 0 });
  const env: RadarHttpEnv = { service: new RadarService({ repo }), player: testPlayers, logError: () => {} };

  /** How many of the next questions about a seat get no answer. */
  const fail = { seat: 0 };
  /** Makes the next question about a seat wait; the returned function lets its answer through. */
  let held: Promise<void> | null = null;
  const holdSeat = () => {
    let release!: () => void;
    held = new Promise<void>((resolve) => (release = resolve));
    return release;
  };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "/api/radar/rooms") return createRadarRoom(env, request);
    const join = /^\/api\/radar\/rooms\/([^/]+)\/join$/.exec(url);
    if (join) return joinRadarRoom(env, request, decodeURIComponent(join[1]));
    const seat = /^\/api\/radar\/rooms\/([^/]+)\/seat$/.exec(url);
    if (seat) {
      if (fail.seat > 0) {
        fail.seat -= 1;
        throw new Error("offline");
      }
      const wait = held;
      held = null;
      const answer = radarSeat(env, request, decodeURIComponent(seat[1]));
      return wait ? wait.then(() => answer) : answer;
    }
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
    fail,
    holdSeat,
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

/**
 * One phone, signed in as `as` (null: signed out). `language` loads the site's language module with that choice stored, and
 * `token` is what the phone had saved for this room.
 */
function open(srv: Server, address = "/radar", options: { as?: string | null; language?: "es" | "en"; token?: string } = {}) {
  const errors: string[] = [];
  const calls: string[] = [];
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
      (window as any).fetch = (url: string, init: any) => {
        calls.push((init?.method ?? "GET") + " " + url);
        return srv.handle(url, init);
      };
    },
  });
  windows.push(dom.window);
  const win = dom.window as any;
  const doc: Document = dom.window.document;
  const auth = fakeUrbanoAuth(win, options.as === undefined ? "Jugador" : options.as);
  if (options.token) win.localStorage.setItem("urbano.radar.v1:" + address.split("/")[2], options.token);
  if (options.language) {
    win.localStorage.setItem("urbano.lang", options.language);
    win.eval(I18N);
  }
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
  /** The way back to the site, when the screen offers it. */
  const back = () => doc.querySelector<HTMLAnchorElement>("#screen a.back-link");
  const spoken = () => doc.querySelector("#announce")!.textContent ?? "";
  return { win, doc, errors, calls, auth, screen, button, cell, look, type, code, token, back, spoken };
}
type Phone = ReturnType<typeof open>;

async function pair(srv: Server, names: [string, string] = ["Ana", "Luis"], options: { language?: "es" | "en" } = {}) {
  const home = open(srv, "/radar", options);
  await until(() => expect(home.screen()).toContain("Jugás como"));
  home.type(names[0]);
  expect(home.doc.querySelector("#rs-code")).not.toBeNull();
  home.button("Crear partida").click();
  await until(() => expect(home.screen()).toContain("Partida creada"));
  expect(home.doc.querySelector(".rs-code")!.textContent).toBe(home.code());
  expect(home.doc.querySelector("svg.rs-qr path")!.getAttribute("d")).toContain("h1v1h-1z");
  const away = open(srv, `/radar/${home.code()}`, options);
  await until(() => expect(away.screen()).toContain("te retó en URBANO Radar"));
  away.type(names[1]);
  away.button("Aceptar el reto").click();
  await until(() => expect(away.screen()).toContain("Escondé tus barcos"));
  home.look();
  await until(() => expect(home.screen()).toContain("Escondé tus barcos"));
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
    for (const phone of [home, away]) {
      expect([...phone.doc.querySelector("#screen .card")!.classList]).toEqual(["card", "card-gold", "ug-win"]);
    }
    expect(away.doc.querySelectorAll('.board[aria-label="Barcos de Ana"] .boat')).toHaveLength(4);
    home.button("Revancha").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha"));
    away.button("Revancha").click();
    await until(() => expect(away.screen()).toContain("Escondé tus barcos"));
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

const ASK = "Ya estás en esta partida";
const STAYS = "Tu lugar sigue en el otro teléfono";
const LEAVE = "Salir de la partida";
const HOME_LINK = "← Volver al inicio";
const card = (phone: Phone) => [...phone.doc.querySelector("#screen .card")!.classList];
/** The account block knows who plays; a tap before that only opens the sign-in window. */
const known = (phone: Phone, words = "Jugás como") => until(() => expect(phone.screen()).toContain(words));
/** Gives a question about a seat that was sent time to be answered, where the answer must change nothing. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
/** A phone whose account has just created a room. */
async function created(srv: Server, as = "Ana", options: { language?: "es" | "en" } = {}) {
  const home = open(srv, "/radar", { as, ...options });
  await until(() => expect(home.screen()).toContain(options.language === "en" ? "Playing as" : "Jugás como"));
  home.button(options.language === "en" ? "Create game" : "Crear partida").click();
  await until(() => expect(home.screen()).toContain(options.language === "en" ? "Game created" : "Partida creada"));
  return home;
}

describe("URBANO Radar screens: a seat held on another phone", () => {
  it("asks first, moves the seat only on a tap, and shows one's own boats and shots as before", async () => {
    const srv = server();
    const { home, away } = await playing(srv);
    await shoot(home, away, "A1");
    await shoot(away, home, "A8");
    const code = home.code();
    const before = home.token();

    const second = open(srv, `/radar/${code}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    expect(second.screen()).toContain("Tu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.");
    second.button("Ahora no");
    expect(second.back()!.getAttribute("href")).toBe("/");
    // Looking moved nothing: the first phone's seat still answers, and this one keeps nothing.
    expect((await srv.view(before)).you).toBe("HOME");
    expect(second.token()).toBeNull();

    second.button("Seguir en este teléfono").click();
    await until(() => expect(second.screen()).toContain("Tu turno"));
    expect(second.token()).not.toBe(before);
    expect(second.win.location.href).toBe(`${ORIGIN}/radar/${code}`); // the token is never in the address
    expect(second.cell("A1", "Tu tablero").getAttribute("aria-label")).toBe("A1, tu barco");
    expect(second.cell("A8", "Tu tablero").getAttribute("aria-label")).toBe("A8, agua");
    expect(second.cell("A1", "Tablero de Luis").getAttribute("aria-label")).toBe("A1, tocado");
    expect(second.doc.querySelectorAll('.board[aria-label="Tu tablero"] .boat')).toHaveLength(4);
    expect(await srv.view(before)).toBeUndefined(); // the old token is no good any more

    // The first phone finds out, is offered the way back, and «Ahora no» leaves it without the seat.
    home.look();
    await until(() => expect(home.screen()).toContain(ASK));
    home.button("Ahora no").click();
    expect(home.screen()).toContain("Tu lugar en esta partida ya no es válido.");
    expect(home.token()).toBeNull();
    expect([...home.errors, ...away.errors, ...second.errors]).toEqual([]);
  }, 30_000);

  it("offers nothing to an account with no seat there, and to someone signed out only after signing in", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const code = home.code();

    const other = open(srv, `/radar/${code}`, { as: "Marta" });
    await until(() => expect(other.screen()).toContain("Esta sala ya está llena"));
    expect(other.screen()).not.toContain(ASK);
    expect(other.screen()).not.toContain("iniciá sesión");

    const late = open(srv, `/radar/${code}`, { as: null });
    await until(() => expect(late.screen()).toContain("Si sos uno de los dos, iniciá sesión para seguir tu partida."));
    expect(late.calls.filter((c) => c.startsWith("POST"))).toEqual([]); // signed out: there is nothing to ask
    late.type("Luis");
    await until(() => expect(late.screen()).toContain(ASK));
    late.button("Ahora no").click();
    expect(late.screen()).toContain("Esta sala ya está llena");
    expect(late.screen()).not.toContain("iniciá sesión");
    expect(late.token()).toBeNull();
    expect([...home.errors, ...other.errors, ...late.errors]).toEqual([]);
  });

  it("on one's own link before the rival joins: «Ahora no» says the seat stays, never that one challenged oneself", async () => {
    const srv = server();
    const home = await created(srv);
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana", language: "es" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    expect(second.screen()).toContain(STAYS);
    expect(second.screen()).not.toContain("te retó");
    expect(second.doc.querySelector('#screen a[href="/radar"]')!.textContent).toBe("Crear otra partida");
    expect(second.back()!.getAttribute("href")).toBe("/");
    expect(second.token()).toBeNull();
    expect((await srv.view(home.token())).you).toBe("HOME"); // nothing moved
    second.doc.querySelector<HTMLButtonElement>('.lang-switch [data-lang="en"]')!.click();
    expect(second.screen()).toContain("Your seat stays on the other phone");
    expect([...home.errors, ...second.errors]).toEqual([]);
  });

  it("asks when joining is refused for one's own name, and «Ahora no» says the seat stays then too", async () => {
    const srv = server();
    const home = await created(srv);
    srv.fail.seat = 1; // the first question gets no answer, so the invitation shows
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain("Ana te retó en URBANO Radar"));
    await known(second);
    second.button("Aceptar el reto").click(); // refused: that name is already in the room
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    expect(second.screen()).toContain(STAYS);
    expect(second.screen()).not.toContain("te retó");
    expect([...home.errors, ...second.errors]).toEqual([]);
  });

  it("asks when joining finds the room full because the account took the seat elsewhere meanwhile", async () => {
    const srv = server();
    const home = await created(srv);
    const first = open(srv, `/radar/${home.code()}`, { as: "Luis" });
    await known(first);
    const elsewhere = open(srv, `/radar/${home.code()}`, { as: "Luis" });
    await known(elsewhere);
    elsewhere.button("Aceptar el reto").click();
    await until(() => expect(elsewhere.screen()).toContain("Escondé tus barcos"));

    first.button("Aceptar el reto").click();
    await until(() => expect(first.screen()).toContain(ASK));
    first.button("Seguir en este teléfono").click();
    await until(() => expect(first.screen()).toContain("Escondé tus barcos"));
    expect(await srv.view(elsewhere.token())).toBeUndefined();
    expect([...first.errors, ...elsewhere.errors]).toEqual([]);
  });

  it("asks when the account signs in on an open invitation, and only the account that holds a seat", async () => {
    const srv = server();
    const home = await created(srv);
    const address = `/radar/${home.code()}`;

    const stranger = open(srv, address, { as: null });
    await until(() => expect(stranger.screen()).toContain("te retó en URBANO Radar"));
    stranger.type("Luis");
    await until(() => expect(stranger.calls).toContain(`POST /api/radar/rooms/${home.code()}/seat`));
    await settle();
    expect(stranger.screen()).toContain("te retó en URBANO Radar");
    expect(stranger.screen()).not.toContain(ASK);

    const mine = open(srv, address, { as: null });
    await until(() => expect(mine.screen()).toContain("te retó en URBANO Radar"));
    mine.type("Ana");
    await until(() => expect(mine.screen()).toContain(ASK));
    expect((await srv.view(home.token())).you).toBe("HOME"); // still nothing moved

    mine.button("Ahora no").click();
    expect(mine.screen()).toContain(STAYS);
    expect(mine.screen()).not.toContain("te retó");
    // That note was Ana's: whoever signs in next gets the invitation.
    mine.type("Luis");
    await until(() => expect(mine.screen()).toContain("Ana te retó en URBANO Radar"));
    expect(mine.screen()).not.toContain(STAYS);
  });

  it("takes the question down when another account signs in, and asks again when the first one comes back", async () => {
    const srv = server();
    const home = await created(srv);
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.type("Luis"); // somebody else takes the phone with the question still up
    await until(() => expect(second.screen()).toContain("Ana te retó en URBANO Radar"));
    await settle();
    expect(second.screen()).not.toContain(ASK);
    expect(second.screen()).not.toContain(STAYS);
    expect(second.token()).toBeNull();
    second.type("Ana");
    await until(() => expect(second.screen()).toContain(ASK));
    expect([...home.errors, ...second.errors]).toEqual([]);
  });

  it("keeps the question up when the same account is announced again, even if it cannot ask at that moment", async () => {
    const srv = server();
    const home = await created(srv);
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    const seatQuestions = () => second.calls.filter((c) => c.endsWith("/seat")).length;
    const before = seatQuestions();
    srv.fail.seat = 1;
    second.type("Ana"); // the page hears who is there only now
    await until(() => expect(seatQuestions()).toBeGreaterThan(before));
    await settle();
    expect(second.screen()).toContain(ASK);
    second.button("Ahora no").click();
    expect(second.screen()).toContain(STAYS);
    expect([...home.errors, ...second.errors]).toEqual([]);
  });

  it("leaves the very same question in place when the same account is announced and the answer comes back", async () => {
    const srv = server();
    const home = await created(srv);
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    const take = second.button("Seguir en este teléfono");
    const asked = () => second.calls.filter((c) => c.endsWith("/seat")).length;
    const before = asked();
    second.type("Ana");
    await until(() => expect(asked()).toBeGreaterThan(before));
    await settle();
    expect(second.button("Seguir en este teléfono")).toBe(take); // not drawn again under their finger
  });

  it("«Ahora no» stands while it is the same account, and is forgotten once somebody signs out", async () => {
    const srv = server();
    const home = await created(srv);
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    second.type("Ana"); // the page hears who is there only now
    await settle();
    expect(second.screen()).toContain(STAYS);
    expect(second.screen()).not.toContain(ASK);
    second.auth.signInAs(null);
    await until(() => expect(second.screen()).toContain("te retó en URBANO Radar"));
    second.type("Ana");
    await until(() => expect(second.screen()).toContain(ASK));
    expect([...home.errors, ...second.errors]).toEqual([]);
  });

  it("«Ahora no» does not stand for another account, also when that is the first thing the page hears", async () => {
    const srv = server();
    const home = await created(srv);
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    second.type("Luis");
    await until(() => expect(second.screen()).toContain("te retó en URBANO Radar"));
    expect(second.screen()).not.toContain(STAYS);
  });

  it("asks nothing with an answer that arrives after the person signed out: on the invitation, or with the link still loading", async () => {
    const srv = server();
    const home = await created(srv);
    const address = `/radar/${home.code()}`;
    const question = `POST /api/radar/rooms/${home.code()}/seat`;

    const late = open(srv, address, { as: null });
    await until(() => expect(late.screen()).toContain("te retó en URBANO Radar"));
    let release = srv.holdSeat();
    late.type("Ana");
    await until(() => expect(late.calls).toContain(question));
    late.auth.signInAs(null);
    release();
    await settle();
    expect(late.screen()).not.toContain(ASK);

    release = srv.holdSeat();
    const loading = open(srv, address, { as: "Ana" });
    await until(() => expect(loading.calls).toContain(question));
    loading.auth.signInAs(null);
    release();
    await until(() => expect(loading.screen()).toContain("te retó en URBANO Radar"));
    await settle();
    expect(loading.screen()).not.toContain(ASK);
    expect([...home.errors, ...late.errors, ...loading.errors]).toEqual([]);
  });

  it("goes on with a newer token kept by another tab of this browser, without asking", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    // The first tab goes to the background, where it reads nothing, while the same browser takes the seat in another.
    const background = (hidden: boolean) => {
      Object.defineProperty(home.doc, "hidden", { value: hidden, configurable: true });
      home.look();
    };
    background(true);
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Seguir en este teléfono").click();
    await until(() => expect(second.screen()).toContain("Escondé tus barcos"));
    home.win.localStorage.setItem("urbano.radar.v1:" + home.code(), second.token()); // one browser, one storage
    place(second);
    second.button("¡Listo!").click();
    await until(() => expect(second.screen()).toContain("Barcos escondidos"));
    background(false);
    await until(() => expect(home.screen()).toContain("Barcos escondidos"));
    expect(home.screen()).not.toContain(ASK);
    expect([...home.errors, ...away.errors, ...second.errors]).toEqual([]);
  });

  it("when the seat is refused while signed out, offers to sign in and then asks", async () => {
    const srv = server();
    const { home } = await pair(srv);
    home.auth.signInAs(null); // signed out on the first phone
    const second = open(srv, `/radar/${home.code()}`, { as: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Seguir en este teléfono").click();
    await until(() => expect(second.screen()).toContain("Escondé tus barcos"));

    home.look();
    await until(() => expect(home.screen()).toContain("Si sos uno de los dos, iniciá sesión para seguir tu partida."));
    expect(home.screen()).toContain("Tu lugar en esta partida ya no es válido.");
    home.type("Ana");
    await until(() => expect(home.screen()).toContain(ASK));
  });
});

describe("URBANO Radar screens: leaving, the way back, and the glow", () => {
  it("while no clock runs, offers a way out: nothing is sent, and the same link brings the game back", async () => {
    const srv = server();
    const home = await created(srv);
    expect(home.screen()).toContain("Si tu rival no vuelve, podés salir: esta partida no cuenta.");
    const code = home.code();
    const seat = home.token();
    const sent = home.calls.length;
    home.button(LEAVE).click();
    expect(home.win.location.pathname).toBe("/radar");
    expect(home.win.localStorage.getItem("urbano.radar.v1:" + code)).toBe(seat);
    home.button("Crear partida");
    home.look();
    expect(home.calls.slice(sent)).toEqual([]);

    // The link again, on the same phone.
    const again = open(srv, `/radar/${code}`, { as: "Ana", token: home.win.localStorage.getItem("urbano.radar.v1:" + code)! });
    await until(() => expect(again.screen()).toContain("Partida creada"));
    expect(again.calls.filter((c) => c.startsWith("POST"))).toEqual([]); // nobody joins or moves a seat
    expect([...home.errors, ...again.errors]).toEqual([]);
  });

  it("offers it while boats are hidden only to whoever has not said «¡Listo!», and never once the game is on", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    home.button(LEAVE);
    away.button(LEAVE);
    place(home);
    home.button("¡Listo!").click();
    await until(() => expect(home.screen()).toContain("Barcos escondidos"));
    // Luis's «¡Listo!» would now start the turns, with or without them.
    expect(home.screen()).not.toContain(LEAVE);
    expect(home.screen()).not.toContain("podés salir");
    away.look();
    await until(() => expect(away.screen()).toContain("Ana ya escondió los suyos"));
    away.button(LEAVE).click();
    expect(away.win.location.pathname).toBe("/radar");
    expect((await srv.view(home.token())).status).toBe("SETUP"); // the room itself is not touched

    const game = await playing(server());
    for (const phone of [game.home, game.away]) expect(phone.screen()).not.toContain(LEAVE);
  }, 30_000);

  it("is not offered after a «¡Listo!» whose answer was lost, and comes back once a later read says nothing changed", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const real = home.win.fetch;
    let signal: "ok" | "it never arrives" | "answer lost" = "ok";
    let reads = 0;
    /** The next read of the room is answered, and then waits until `release` is called. */
    let holdRead = false;
    let release = () => {};
    home.win.fetch = async (url: string, init: unknown) => {
      const sending = url === "/api/radar/room/setup";
      const reading = url === "/api/radar/room";
      if (reading) reads += 1;
      if (reading && holdRead) {
        holdRead = false;
        const older = await real(url, init); // answered as things stood then
        await new Promise<void>((resolve) => (release = resolve));
        return older;
      }
      if (signal === "it never arrives" && (sending || reading)) throw new TypeError("no signal");
      const answer = await real(url, init);
      if (signal === "answer lost" && (sending || reading)) throw new TypeError("no signal");
      return answer;
    };
    const tryReady = async () => {
      const before = reads;
      home.button("¡Listo!").click();
      await until(() => expect(reads).toBeGreaterThan(before)); // it failed and the page tried to read
      await settle();
      expect(home.screen()).not.toContain(LEAVE);
    };
    place(home);

    signal = "it never arrives";
    await tryReady();
    signal = "ok";
    home.look();
    await until(() => expect(home.screen()).toContain(LEAVE)); // read again: the boats were not sent

    // A read that left before the command, and arrives after its answer was lost, does not bring the way out back.
    holdRead = true;
    home.look();
    await until(() => expect(holdRead).toBe(false));
    signal = "it never arrives"; // the command does not get through, nor does any later read
    home.button("¡Listo!").click();
    await settle();
    release();
    await settle();
    expect(home.screen()).not.toContain(LEAVE);
    signal = "ok";
    home.look();
    await until(() => expect(home.screen()).toContain(LEAVE));

    signal = "answer lost";
    await tryReady();
    signal = "ok";
    home.look();
    await until(() => expect(home.screen()).toContain("Barcos escondidos"));
    expect(home.screen()).not.toContain(LEAVE); // they were
    expect(home.errors).toEqual([]);
  }, 30_000);

  it("shows the way back to the site around a game, never while one is being set up or played", async () => {
    const srv = server();
    const home = open(srv, "/radar", { as: "Ana" });
    const linked = (phone: Phone) => expect([phone.back()?.textContent, phone.back()?.getAttribute("href")]).toEqual([HOME_LINK, "/"]);
    await until(() => expect(home.screen()).toContain("Jugás como"));
    linked(home); // create
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    linked(home); // waiting
    const away = open(srv, `/radar/${home.code()}`, { as: "Luis" });
    await known(away);
    linked(away); // invitation
    away.button("Aceptar el reto").click();
    await until(() => expect(away.screen()).toContain("Escondé tus barcos"));
    expect(away.back()).toBeNull(); // hiding
    home.look();
    await until(() => expect(home.screen()).toContain("Escondé tus barcos"));
    expect(home.back()).toBeNull();
    const nowhere = open(srv, "/radar/ZZZZZZ");
    await until(() => expect(nowhere.screen()).toContain("No existe una partida con ese código."));
    linked(nowhere);
  });

  it("a game nobody won keeps the purple glow: gold is for a winner", async () => {
    const srv = server();
    const { home, away } = await playing(srv);
    expect(home.back()).toBeNull(); // playing
    srv.advance(10 * 60_000);
    home.look();
    away.look();
    for (const phone of [home, away]) {
      await until(() => expect(phone.screen()).toContain("Partida anulada: nadie estaba jugando."));
      expect(card(phone)).toEqual(["card", "card-glow"]);
      expect(phone.back()!.textContent).toBe(HOME_LINK); // the result
      expect(phone.screen()).not.toContain(LEAVE);
    }
  });
});

describe("URBANO Radar screens: English", () => {
  const choose = (phone: Phone, language: "es" | "en") =>
    phone.doc.querySelector<HTMLButtonElement>(`.header-tools .lang-switch [data-lang="${language}"]`)!.click();

  it("speaks English from the first screen when that is the choice", async () => {
    const srv = server();
    const home = open(srv, "/radar", { as: "Ana", language: "en" });
    await until(() => expect(home.screen()).toContain("Playing as"));
    expect(home.screen()).toContain("Each of you hides 4 boats: carrier (4 squares), submarine (3), speedboat (2) and sailboat (2).");
    expect(home.back()!.textContent).toBe("← Back to home");
    home.button("Create game").click();
    await until(() => expect(home.screen()).toContain("Game created"));
    expect(home.screen()).toContain("When your friend joins, you both hide your boats.");
    expect(home.screen()).toContain("If your rival doesn't come back, you can leave: this game doesn't count.");
    home.button("Leave the game");
    expect(home.doc.querySelector('a[href^="https://wa.me/"]')!.getAttribute("href")).toContain(
      encodeURIComponent("I challenge you to URBANO Radar: ")
    );

    const away = open(srv, `/radar/${home.code()}`, { as: "Luis", language: "en" });
    await until(() => expect(away.screen()).toContain("Ana challenged you to URBANO Radar"));
    await known(away, "Playing as");
    away.button("Accept the challenge").click();
    await until(() => expect(away.screen()).toContain("Hide your boats"));

    const late = open(srv, `/radar/${home.code()}`, { as: null, language: "en" });
    await until(() => expect(late.screen()).toContain("This room is already full"));
    expect(late.screen()).toContain("If you are one of the two players, sign in to continue your game.");
    const nowhere = open(srv, "/radar/ZZZZZZ", { language: "en" });
    await until(() => expect(nowhere.screen()).toContain("There's no game with that code."));

    const second = open(srv, `/radar/${home.code()}`, { as: "Ana", language: "en" });
    await until(() => expect(second.screen()).toContain("You are already in this game"));
    expect(second.screen()).toContain("Your seat is on another phone or browser. If you continue here, the other one stops working.");
    second.button("Continue on this phone");
    second.button("Not now").click();
    expect(second.screen()).toContain("This room is already full");
    expect([...home.errors, ...away.errors, ...late.errors, ...nowhere.errors, ...second.errors]).toEqual([]);
  });

  it("repaints the game when the menu changes the language, and speaks in it; the rival's phone keeps its own", async () => {
    const srv = server();
    const { home, away } = await pair(srv, ["Ana", "Luis"], { language: "es" });
    choose(home, "en");
    expect(home.screen()).toContain("Hide your boats");
    expect([...home.doc.querySelectorAll('.pieces [role="radio"]')].map((b) => b.getAttribute("aria-label"))).toEqual([
      "Carrier, 4 squares",
      "Submarine, 3 squares",
      "Speedboat, 2 squares",
      "Sailboat, 2 squares",
    ]);
    home.button("Horizontal ↔ (change)");
    home.button("Place them for me");
    place(home);
    home.button("Ready!").click();
    await until(() => expect(home.screen()).toContain("Waiting for Luis to hide theirs…"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana ya escondió los suyos")); // still in Spanish
    place(away);
    away.button("¡Listo!").click();
    await until(() => expect(away.screen()).toContain("Sorteando quién empieza"));
    srv.advance(3_500);
    home.look();
    away.look();
    await until(() => expect(home.screen()).toContain("Your turn"));
    await until(() => expect(away.screen()).toContain("Turno de Ana"));
    expect(home.spoken()).toContain("Your turn.");

    choose(away, "en");
    expect(away.screen()).toContain("Ana's turn");
    const water = ["A8", "B8", "C8"];
    for (const [i, name] of ["A1", "B1", "C1", "D1"].entries()) {
      await until(() => expect(home.screen()).toContain("Your turn"));
      home.cell(name).click();
      home.button(`Fire at ${name}`).click();
      await until(() => expect(home.screen()).toContain(`You fired at ${name}`));
      away.look();
      await until(() => expect(away.screen()).toContain(`Ana fired at ${name}`));
      if (i === 3) break;
      await until(() => expect(away.screen()).toContain("Your turn"));
      away.cell(water[i]).click();
      away.button(`Fire at ${water[i]}`).click();
      await until(() => expect(away.screen()).toContain(`You fired at ${water[i]}: miss.`));
      home.look();
      await until(() => expect(home.spoken()).toBe(`Luis fired at ${water[i]}: miss. Your turn.`));
    }
    expect(home.screen()).toContain("You fired at D1: you sank the carrier!");
    expect(away.screen()).toContain("Ana fired at D1: sank your carrier.");
    expect(home.cell("A1").getAttribute("aria-label")).toBe("A1, sunk boat");
    expect(home.screen()).toContain("1 of 4 sunk");
    expect(away.screen()).toContain("You lost 1 of 4");

    choose(home, "es");
    expect(home.screen()).toContain("Disparaste en D1: ¡hundiste el portaaviones!");
    expect(home.screen()).toContain("Hundidos 1 de 4");
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("keeps a half typed code when the language changes", async () => {
    const srv = server();
    const home = open(srv, "/radar", { language: "es" });
    await until(() => expect(home.screen()).toContain("Jugás como"));
    const field = () => home.doc.querySelector("#rs-code") as HTMLInputElement;
    field().value = "AB2";
    choose(home, "en");
    expect(home.screen()).toContain("Create game");
    expect(field().value).toBe("AB2");
  });
});
