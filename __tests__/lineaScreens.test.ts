import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryLineaRepository } from "../lib/linea/db/inMemoryLineaRepository";
import {
  LINEA_TOKEN_HEADER,
  createLineaRoom,
  joinLineaRoom,
  lineaRoomSeat,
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
// The language module, which the page loads too: only the tests about languages use it here.
const I18N = read("public/urbanoI18n.js");
const ORIGIN = "http://linea.test";

function server() {
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryLineaRepository(undefined, { now: () => clock.now, random: () => 0 });
  const env: LineaHttpEnv = { service: new LineaService({ repo }), player: testPlayers, logError: () => {} };

  /** How many of the next questions about a seat are turned away, so that the page does not ask again by itself. */
  const fail = { seat: 0 };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "/api/linea/rooms") return createLineaRoom(env, request);
    const seat = /^\/api\/linea\/rooms\/([^/]+)\/seat$/.exec(url);
    if (seat) {
      if (fail.seat > 0) {
        fail.seat -= 1;
        return new Response("{}", { status: 429 });
      }
      return lineaRoomSeat(env, request, decodeURIComponent(seat[1]));
    }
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
    fail,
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

/** One phone. `account` is who is signed in on it (null: nobody); `language` loads the site's language module. */
function open(srv: Server, address = "/tictactoe", options: { account?: string | null; language?: "es" | "en" } = {}) {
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
  const auth = fakeUrbanoAuth(win, options.account);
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
  await until(() => expect(home.screen()).toContain("Jugás como"));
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
    await until(() => expect(away.screen()).toContain("Revancha: empezás vos"));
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

const ASK = "Ya estás en esta partida";
const STAYS = "Tu lugar sigue en el otro teléfono";

/** Ana's room, with Luis not in yet. */
async function waitingRoom(srv: Server) {
  const home = open(srv, "/tictactoe", { account: "Ana" });
  await until(() => expect(home.screen()).toContain("Jugás como Ana"));
  home.button("Crear partida").click();
  await until(() => expect(home.screen()).toContain("Partida creada"));
  return home;
}

describe("the same account on another phone", () => {
  it("is offered its seat, and nothing moves until it says so", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    const code = home.code();
    const second = open(srv, `/tictactoe/${code}`, { account: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    expect(second.screen()).toContain("Tu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.");
    expect(second.screen()).not.toContain("Esta sala ya está llena");
    expect(second.token()).toBeNull();
    await move(home, away, "A1"); // the first phone still plays

    second.button("Ahora no").click();
    await until(() => expect(second.screen()).toContain("Esta sala ya está llena"));
    expect(second.screen()).not.toContain(ASK);
    expect(second.screen()).not.toContain("Si sos uno de los dos"); // signed in already
    expect(second.token()).toBeNull();

    const third = open(srv, `/tictactoe/${code}`, { account: "Ana" });
    await until(() => expect(third.screen()).toContain(ASK));
    third.button("Seguir en este teléfono").click();
    await until(() => expect(third.screen()).toContain("Turno de Luis"));
    expect(third.cell("A1").getAttribute("aria-label")).toBe("A1, tuya");
    expect(third.token()).toBeTruthy();
    expect(third.win.location.href).not.toContain(third.token());

    // The first phone's token is refused now: it forgets it, and is asked in its turn instead of being told it is over.
    home.look();
    await until(() => expect(home.screen()).toContain(ASK));
    expect(home.token()).toBeNull();
    expect(home.screen()).not.toContain("ya no es válido");
    home.button("Seguir en este teléfono").click();
    await until(() => expect(home.cell("A1")?.getAttribute("aria-label")).toBe("A1, tuya"));
    third.look();
    await until(() => expect(third.screen()).toContain(ASK));
    expect([...home.errors, ...away.errors, ...second.errors, ...third.errors]).toEqual([]);
  }, 30_000);

  it("is not offered to any other account", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const stranger = open(srv, `/tictactoe/${home.code()}`, { account: "Eva" });
    await until(() => expect(stranger.screen()).toContain("Esta sala ya está llena"));
    expect(stranger.screen()).not.toContain(ASK);
    expect(stranger.screen()).not.toContain("Si sos uno de los dos");
  });

  it("is offered after signing in, on a phone where nobody was", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const phone = open(srv, `/tictactoe/${home.code()}`, { account: null });
    await until(() => expect(phone.screen()).toContain("Si sos uno de los dos, iniciá sesión para seguir tu partida."));
    await until(() => expect(phone.screen()).toContain("Iniciar sesión o crear cuenta"));
    expect(phone.screen()).not.toContain(ASK);
    phone.button("Iniciar sesión o crear cuenta").click();
    expect(phone.auth.asked).toBe(1);
    phone.type("Luis");
    await until(() => expect(phone.screen()).toContain(ASK));
    phone.type("Eva"); // somebody else signs in instead: the question was not theirs
    await until(() => expect(phone.screen()).toContain("Esta sala ya está llena"));
    expect(phone.screen()).not.toContain(ASK);
    phone.type("Luis");
    await until(() => expect(phone.screen()).toContain(ASK));
    phone.button("Seguir en este teléfono").click();
    await until(() => expect(phone.screen()).toContain("Turno de Ana"));
  });

  it("on one's own link before the rival is in: «Ahora no» says the seat stays, never that one challenged oneself", async () => {
    const srv = server();
    const home = await waitingRoom(srv);
    const second = open(srv, `/tictactoe/${home.code()}`, { account: "Ana", language: "es" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    await until(() => expect(second.screen()).toContain(STAYS));
    expect(second.screen()).not.toContain("te retó");
    expect(second.doc.querySelector('#screen a[href="/tictactoe"]')!.textContent).toBe("Crear otra partida");
    expect(second.doc.querySelector("#screen a.linea-back")).not.toBeNull();
    expect(second.token()).toBeNull();
    expect((await srv.view(home.token())).you).toBe("HOME"); // nothing moved
    second.doc.querySelector<HTMLButtonElement>('[data-lang="en"]')!.click();
    expect(second.screen()).toContain("Your seat stays on the other phone");
    expect([...home.errors, ...second.errors]).toEqual([]);
  });

  it("is offered again when joining is refused for one's own name, and «Ahora no» says the seat stays then too", async () => {
    const srv = server();
    const home = await waitingRoom(srv);
    srv.fail.seat = 1; // the first question is turned away, so the challenge shows
    const second = open(srv, `/tictactoe/${home.code()}`, { account: "Ana" });
    await until(() => expect(second.screen()).toContain("te retó en Tic Tac Toe"));
    await until(() => expect(second.screen()).toContain("Jugás como Ana"));
    second.button("Aceptar el reto").click(); // the server refuses the same name as a rival
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    expect(second.screen()).toContain(STAYS);
    expect(second.screen()).not.toContain("te retó");
  });

  it("says the seat stays after signing in on the invitation, and gives whoever comes next the invitation", async () => {
    const srv = server();
    const home = await waitingRoom(srv);
    const phone = open(srv, `/tictactoe/${home.code()}`, { account: null });
    await until(() => expect(phone.screen()).toContain("Ana te retó en Tic Tac Toe"));
    phone.type("Ana");
    await until(() => expect(phone.screen()).toContain(ASK));
    phone.button("Ahora no").click();
    expect(phone.screen()).toContain(STAYS);
    expect(phone.screen()).not.toContain("te retó");
    phone.type("Luis"); // not Ana any more: the invitation is his
    await until(() => expect(phone.screen()).toContain("Ana te retó en Tic Tac Toe"));
    expect(phone.screen()).not.toContain(STAYS);
    expect(phone.errors).toEqual([]);
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("keeps the question up when the same account is announced and the server turns the new question away", async () => {
    const srv = server();
    const home = await waitingRoom(srv);
    const second = open(srv, `/tictactoe/${home.code()}`, { account: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    srv.fail.seat = 1;
    second.type("Ana"); // the page hears who is there only now
    await until(() => expect(srv.fail.seat).toBe(0));
    await settle();
    expect(second.screen()).toContain(ASK);
    expect(second.errors).toEqual([]);
  });

  it("does not show one account's seat to the next one when the server cannot say", async () => {
    const srv = server();
    const home = await waitingRoom(srv);
    const second = open(srv, `/tictactoe/${home.code()}`, { account: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.type("Ana");
    await settle();
    srv.fail.seat = 1;
    second.type("Eva");
    await until(() => expect(srv.fail.seat).toBe(0));
    await settle();
    expect(second.screen()).not.toContain(ASK);
    expect(second.screen()).toContain("Ana te retó en Tic Tac Toe");
  });

  it("does not undo «Ahora no» when the page first hears who is signed in", async () => {
    const srv = server();
    const home = await waitingRoom(srv);
    const second = open(srv, `/tictactoe/${home.code()}`, { account: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    await until(() => expect(second.screen()).toContain(STAYS));
    second.type("Ana");
    await settle();
    expect(second.screen()).toContain(STAYS);
    expect(second.screen()).not.toContain(ASK);
  });

  it("«Ahora no» does not stand for another account, also when that is the first thing the page hears", async () => {
    // A full room: the other account holds a seat there too, so it has its own question to be asked.
    const srv = server();
    const { home } = await pair(srv);
    const second = open(srv, `/tictactoe/${home.code()}`, { account: "Ana" });
    await until(() => expect(second.screen()).toContain(ASK));
    second.button("Ahora no").click();
    await until(() => expect(second.screen()).toContain("Esta sala ya está llena"));
    second.type("Luis");
    await until(() => expect(second.screen()).toContain(ASK));
  });

  it("is offered when the other phone of that account took the seat first", async () => {
    const srv = server();
    const home = await waitingRoom(srv);
    const one = open(srv, `/tictactoe/${home.code()}`, { account: "Luis" });
    const two = open(srv, `/tictactoe/${home.code()}`, { account: "Luis" });
    await until(() => expect(one.screen()).toContain("Jugás como Luis"));
    await until(() => expect(two.screen()).toContain("Jugás como Luis"));
    one.button("Aceptar el reto").click();
    await until(() => expect(one.screen()).toContain("Sorteando quién empieza"));
    two.button("Aceptar el reto").click();
    await until(() => expect(two.screen()).toContain(ASK));
    expect(two.token()).toBeNull();
  });
});

describe("the way back, the wait and the two languages", () => {
  const back = (phone: Phone) => phone.doc.querySelector<HTMLAnchorElement>("#screen a.linea-back");

  it("offers «Volver al inicio» everywhere but while a game is played, and says to stay while waiting", async () => {
    const srv = server();
    const fresh = open(srv, "/tictactoe", { account: "Ana" });
    await until(() => expect(fresh.screen()).toContain("Jugás como Ana"));
    expect([back(fresh)!.getAttribute("href"), back(fresh)!.textContent]).toEqual(["/", "← Volver al inicio"]);
    expect(fresh.screen()).not.toContain("Quedate acá");
    const home = await waitingRoom(srv);
    expect(back(home)).not.toBeNull();
    expect(home.screen()).toContain("Quedate acá: el reloj empieza cuando tu amigo entre.");

    const away = open(srv, `/tictactoe/${home.code()}`, { account: "Luis" });
    await until(() => expect(away.screen()).toContain("Jugás como Luis"));
    expect(back(away)).not.toBeNull();
    away.button("Aceptar el reto").click();
    await until(() => expect(away.screen()).toContain("Sorteando quién empieza"));
    expect(back(away)).toBeNull();

    srv.advance(3_500);
    home.look();
    away.look();
    for (const [mover, watcher, name] of [[home, away, "A1"], [away, home, "A2"], [home, away, "B1"], [away, home, "B2"]] as const) {
      await move(mover, watcher, name);
      expect(back(mover)).toBeNull();
    }
    await until(() => expect(home.screen()).toContain("Tu turno"));
    home.cell("C1").click();
    await until(() => expect(home.screen()).toContain("¡Ganaste!"));
    expect(back(home)).not.toBeNull();
  }, 30_000);

  it("speaks English when that was chosen, and changes language without losing what was typed", async () => {
    const srv = server();
    const home = open(srv, "/cuatro", { account: "Ana", language: "en" });
    await until(() => expect(home.screen()).toContain("Playing as Ana"));
    expect(home.screen()).toContain("Get 4 in a row to win.");
    expect(home.screen()).toContain("← Back to home");
    expect(home.doc.title).toBe("4 in a row — URBANO Gaming");
    const change = (language: "es" | "en") => home.doc.querySelector<HTMLButtonElement>(`[data-lang="${language}"]`)!.click();
    home.doc.querySelector<HTMLInputElement>("#rs-code")!.value = "ABC";
    change("es");
    expect(home.screen()).toContain("Gana quien ponga 4 en línea.");
    expect(home.doc.title).toBe("4 en línea — URBANO Gaming");
    expect(home.doc.querySelector<HTMLInputElement>("#rs-code")!.value).toBe("ABC");
    change("en");
    home.button("Create game").click();
    await until(() => expect(home.screen()).toContain("Stay here: the clock starts when your friend joins."));
    expect(home.doc.querySelector<HTMLAnchorElement>('#screen a[href^="https://wa.me/"]')!.getAttribute("href")).toContain(
      encodeURIComponent("I challenge you to 4 in a row: ")
    );

    const away = open(srv, `/cuatro/${home.code()}`, { account: "Luis", language: "en" });
    await until(() => expect(away.screen()).toContain("Ana challenged you to 4 in a row"));
    await until(() => expect(away.screen()).toContain("Playing as Luis"));
    away.button("Accept the challenge").click();
    await until(() => expect(away.screen()).toContain("Tossing to see who starts…"));
    srv.advance(3_500);
    home.look();
    await until(() => expect(home.screen()).toContain("Your turn"));
    expect(home.screen()).toContain("You play");
    expect(home.doc.querySelector(".board")!.getAttribute("aria-label")).toBe("Board");
    change("es"); // in the middle of a match
    expect(home.screen()).toContain("Tu turno");
    expect(home.screen()).toContain("Vos jugás con");
    expect(home.doc.querySelector(".board")!.getAttribute("aria-label")).toBe("Tablero");
    // What the other phone says of a refused seat, and the question to move it, in English too.
    const second = open(srv, `/cuatro/${home.code()}`, { account: "Ana", language: "en" });
    await until(() => expect(second.screen()).toContain("You are already in this game"));
    expect(second.screen()).toContain("Your seat is on another phone or browser. If you continue here, the other one stops working.");
    expect(() => second.button("Continue on this phone")).not.toThrow();
    expect(() => second.button("Not now")).not.toThrow();
    expect([...home.errors, ...away.errors, ...second.errors]).toEqual([]);
  }, 30_000);
});
