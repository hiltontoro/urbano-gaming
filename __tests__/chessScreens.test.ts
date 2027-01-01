import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryChessRepository } from "../lib/chess/db/inMemoryChessRepository";
import {
  CHESS_TOKEN_HEADER,
  answerChessDraw,
  chessRoomSeat,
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
// The site's language, loaded before all of them on the real page. Most tests leave it out: the screens are then Spanish.
const I18N = read("public/urbanoI18n.js");
const ORIGIN = "http://chess.test";

function server() {
  const clock = { now: Date.UTC(2030, 0, 1) };
  // random() is 0: HOME, who creates the room, plays white.
  const repo = new InMemoryChessRepository(undefined, { now: () => clock.now, random: () => 0 });
  const env: ChessHttpEnv = { service: new ChessService({ repo }), player: testPlayers, logError: () => {} };
  /** How many of the next questions about a seat get no answer. */
  const fail = { seat: 0 };
  /** Makes the next question about a seat wait; the returned function lets its answer through. */
  let held: Promise<void> | null = null;
  const holdSeat = () => {
    let release!: () => void;
    held = new Promise<void>((resolve) => (release = resolve));
    return release;
  };
  /** How many questions about a seat have been received. */
  const seats = { asked: 0 };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (url === "/api/chess/rooms") return createChessRoom(env, request);
    const join = /^\/api\/chess\/rooms\/([^/]+)\/join$/.exec(url);
    if (join) return joinChessRoom(env, request, decodeURIComponent(join[1]));
    const seat = /^\/api\/chess\/rooms\/([^/]+)\/seat$/.exec(url);
    if (seat) {
      seats.asked += 1;
      if (fail.seat > 0) {
        fail.seat -= 1;
        throw new Error("offline");
      }
      const wait = held;
      held = null;
      const answer = chessRoomSeat(env, request, decodeURIComponent(seat[1]));
      return wait ? wait.then(() => answer) : answer;
    }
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
  /** The room as that token reads it, or the status that refuses it. */
  async function readAs(token: string) {
    const response = await handle("/api/chess/room", { headers: { [CHESS_TOKEN_HEADER]: token } });
    return response.status === 200 ? (await response.json()).state : response.status;
  }
  return {
    handle,
    send,
    readAs,
    fail,
    holdSeat,
    seats,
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
 * One phone. `as` is the account signed in on it (null: none), `lang` loads the site's language module set to it, and
 * `token` is what the phone had saved for this room.
 */
function open(srv: Server, address = "/ajedrez", phone: { as?: string | null; lang?: "es" | "en"; token?: string } = {}) {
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
  const auth = fakeUrbanoAuth(win, phone.as === undefined ? "Jugador" : phone.as);
  if (phone.token) win.localStorage.setItem("urbano.chess.v1:" + address.split("/")[2], phone.token);
  if (phone.lang) {
    win.localStorage.setItem("urbano.lang", phone.lang);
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
  const square = (name: string) => doc.querySelector<HTMLButtonElement>(`[data-square="${name}"]`)!;
  const label = (name: string) => square(name).getAttribute("aria-label")!;
  const marked = (kind: string) => [...doc.querySelectorAll(`.chess-board .${kind}`)].map((s) => s.getAttribute("data-square")).sort();
  const clocks = () => [...doc.querySelectorAll(".chess-clock")].map((c) => c.textContent);
  const look = () => doc.dispatchEvent(new win.Event("visibilitychange"));
  /** Signs this phone in with another account: the player's name is the account's. */
  const type = (value: string) => auth.signInAs(value);
  const code = () => win.location.pathname.split("/")[2] as string;
  const token = () => win.localStorage.getItem("urbano.chess.v1:" + code()) as string;
  const back = () => doc.querySelector<HTMLAnchorElement>("#screen a.ug-back");
  const language = (value: "es" | "en") => doc.querySelector<HTMLButtonElement>(`.lang-switch [data-lang="${value}"]`)!.click();
  return { win, doc, errors, auth, screen, button, square, label, marked, clocks, look, type, code, token, back, language };
}
type Phone = ReturnType<typeof open>;

async function pair(srv: Server, names: [string, string] = ["Ana", "Luis"], minutes = 10) {
  const home = open(srv);
  await until(() => expect(home.screen()).toContain("Jugás como"));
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
  await until(() => expect(away.screen()).toContain("Sorteando colores… Jugás con las negras."));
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
    await until(() => expect(away.screen()).toContain("Revancha: cambian los colores. Jugás con las blancas."));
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
    expect(away.screen()).toContain("¿Seguro que te rendís?");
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

/** The offer to move this account's seat here. */
const OFFER = "Ya estás en esta partidaTu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.";

describe("chess: the same account on another phone (H13)", () => {
  it("offers to move the seat there, and nothing moves without a tap", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    const old = home.token();
    const room = home.code();

    const other = open(srv, `/ajedrez/${room}`, { as: "Ana" });
    await until(() => expect(other.screen()).toContain(OFFER));
    other.button("Seguir en este teléfono");
    other.button("Ahora no");
    expect(other.back()!.getAttribute("href")).toBe("/");
    // Asking changed nothing: this phone holds no token and the first one still plays.
    expect(other.token()).toBeNull();
    expect(await srv.readAs(old)).toMatchObject({ you: "HOME" });

    other.button("Seguir en este teléfono").click();
    await until(() => expect(other.screen()).toContain("Tu turno"));
    expect(other.token()).toBeTruthy();
    expect(other.token()).not.toBe(old);
    expect(other.win.location.href).not.toContain(other.token()); // never in an address
    expect(await srv.readAs(old)).toBe(401);
    await move(other, away, "e2e4");

    // The first phone is told, and may ask for the seat back.
    home.look();
    await until(() => expect(home.screen()).toContain(OFFER));
    expect(home.token()).toBeNull();
    home.button("Seguir en este teléfono").click();
    await until(() => expect(home.screen()).toContain("Turno de Luis"));
    expect(await srv.readAs(other.token() ?? "")).toBe(401);
    other.look();
    await until(() => expect(other.screen()).toContain(OFFER));
    other.button("Ahora no").click();
    expect(other.screen()).toContain("Tu lugar en esta partida ya no es válido.");
    expect([...home.errors, ...away.errors, ...other.errors]).toEqual([]);
  });

  it("offers it when the saved token is refused", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const stale = open(srv, `/ajedrez/${home.code()}`, { as: "Ana", token: "a-token-that-no-longer-works" });
    await until(() => expect(stale.screen()).toContain(OFFER));
    expect(stale.token()).toBeNull();
    expect(await srv.readAs(home.token())).toMatchObject({ you: "HOME" });

    // Negative control: somebody who holds no seat is only told the token is no good.
    const stranger = open(srv, `/ajedrez/${home.code()}`, { as: "Eva", token: "a-token-that-no-longer-works" });
    await until(() => expect(stranger.screen()).toContain("Tu lugar en esta partida ya no es válido."));
    expect(stranger.screen()).not.toContain("Ya estás");
  });

  it("asks once the account signs in, and leaves a full room to anybody else", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const other = open(srv, `/ajedrez/${home.code()}`, { as: null });
    await until(() => expect(other.screen()).toContain("¿Es tu partida? Entrá con tu cuenta."));
    expect(other.screen()).toContain("Esta sala ya está llena");
    await until(() => other.button("Iniciar sesión o crear cuenta"));

    other.type("Eva"); // not in this game
    await until(() => expect(other.screen()).not.toContain("¿Es tu partida?"));
    expect(other.screen()).toContain("Esta sala ya está llena");
    expect(other.screen()).not.toContain("Ya estás");

    other.type("Luis");
    await until(() => expect(other.screen()).toContain(OFFER));
    other.button("Ahora no").click();
    expect(other.screen()).toContain("Esta sala ya está llena");
    expect(other.token()).toBeNull();
    expect(other.back()!.textContent).toBe("← Volver al inicio");
  });

  it("does not send one's own invitation back as somebody else's challenge", async () => {
    const srv = server();
    const home = open(srv, "/ajedrez", { as: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const other = open(srv, `/ajedrez/${home.code()}`, { as: null });
    await until(() => expect(other.screen()).toContain("Ana te retó en Ajedrez"));
    other.type("Ana");
    await until(() => expect(other.screen()).toContain(OFFER));
    other.button("Ahora no").click();
    expect(other.screen()).toContain("Tu lugar sigue en el otro teléfono");
    expect(other.screen()).not.toContain("te retó");
    expect(other.token()).toBeNull();
  });

  it("takes the «your seat stays» note down when somebody else signs in on that phone, or nobody is", async () => {
    const srv = server();
    const home = open(srv, "/ajedrez", { as: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const other = open(srv, `/ajedrez/${home.code()}`, { as: "Ana" });
    await until(() => expect(other.screen()).toContain(OFFER));
    other.button("Ahora no").click();
    expect(other.screen()).toContain("Tu lugar sigue en el otro teléfono");

    other.type("Luis"); // the note was Ana's: Luis is challenged
    await until(() => expect(other.screen()).toContain("Ana te retó en Ajedrez"));
    expect(other.screen()).not.toContain("Tu lugar sigue en el otro teléfono");

    other.type("Ana");
    await until(() => expect(other.screen()).toContain(OFFER));
    other.button("Ahora no").click();
    other.auth.signInAs(null);
    await until(() => expect(other.screen()).toContain("Ana te retó en Ajedrez"));
    expect(other.screen()).not.toContain("Tu lugar sigue en el otro teléfono");
    expect(other.errors).toEqual([]);
  });

  it("keeps the question up when the same account is announced again and it cannot ask at that moment", async () => {
    const srv = server();
    const home = open(srv, "/ajedrez", { as: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const other = open(srv, `/ajedrez/${home.code()}`, { as: "Ana" });
    await until(() => expect(other.screen()).toContain(OFFER));
    srv.fail.seat = 1;
    other.type("Ana"); // the page hears who is there only now
    await until(() => expect(srv.fail.seat).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(other.screen()).toContain(OFFER);
    expect(other.errors).toEqual([]);
  });

  /** Ana's open room, and a second phone of hers on its link with the question up. */
  async function asked(srv: Server) {
    const home = open(srv, "/ajedrez", { as: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const other = open(srv, `/ajedrez/${home.code()}`, { as: "Ana" });
    await until(() => expect(other.screen()).toContain(OFFER));
    return { home, other };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  const STAYS = "Tu lugar sigue en el otro teléfono";

  it("leaves the very same question in place when the same account is announced and the answer comes back", async () => {
    const srv = server();
    const { other } = await asked(srv);
    const take = other.button("Seguir en este teléfono");
    const before = srv.seats.asked;
    other.type("Ana");
    await until(() => expect(srv.seats.asked).toBeGreaterThan(before));
    await settle();
    expect(other.button("Seguir en este teléfono")).toBe(take); // not drawn again under their finger
  });

  it("«Ahora no» stands while it is the same account, and is forgotten once somebody signs out", async () => {
    const srv = server();
    const { other } = await asked(srv);
    other.button("Ahora no").click();
    other.type("Ana"); // the page hears who is there only now
    await settle();
    expect(other.screen()).toContain(STAYS);
    expect(other.screen()).not.toContain(OFFER);
    other.auth.signInAs(null);
    await until(() => expect(other.screen()).toContain("Ana te retó en Ajedrez"));
    other.type("Ana");
    await until(() => expect(other.screen()).toContain(OFFER));
    expect(other.errors).toEqual([]);
  });

  it("does not bring the question back with an answer that was on its way when «Ahora no» was tapped", async () => {
    const srv = server();
    const { other } = await asked(srv);
    const release = srv.holdSeat();
    const before = srv.seats.asked;
    other.type("Ana");
    await until(() => expect(srv.seats.asked).toBeGreaterThan(before));
    other.button("Ahora no").click();
    release();
    await settle();
    expect(other.screen()).toContain(STAYS);
    expect(other.screen()).not.toContain(OFFER);
  });

  it("takes the question down when the phone signs out, and an answer still on its way puts nothing back", async () => {
    const srv = server();
    const { other } = await asked(srv);
    const release = srv.holdSeat();
    const before = srv.seats.asked;
    other.type("Ana");
    await until(() => expect(srv.seats.asked).toBeGreaterThan(before));
    other.auth.signInAs(null);
    expect(other.screen()).not.toContain(OFFER);
    release();
    await settle();
    expect(other.screen()).not.toContain(OFFER);
    expect(other.errors).toEqual([]);
  });

  it("asks nothing with an answer about an account that signed out while the link was loading", async () => {
    const srv = server();
    const { home } = await asked(srv);
    const release = srv.holdSeat();
    const before = srv.seats.asked;
    const loading = open(srv, `/ajedrez/${home.code()}`, { as: "Ana" });
    await until(() => expect(srv.seats.asked).toBeGreaterThan(before));
    loading.auth.signInAs(null);
    release();
    await until(() => expect(loading.screen()).toContain("Ana te retó en Ajedrez"));
    await settle();
    expect(loading.screen()).not.toContain(OFFER);
    expect(loading.errors).toEqual([]);
  });

  it("does not cover the game with the question when the seat was taken back while its first answer travelled", async () => {
    const srv = server();
    const { home, other } = await asked(srv);
    other.button("Seguir en este teléfono").click();
    await until(() => expect(other.screen()).toContain("Partida creada"));
    const release = srv.holdSeat();
    const before = srv.seats.asked;
    home.look(); // refused: the seat moved, and the page asks whose it is
    await until(() => expect(srv.seats.asked).toBeGreaterThan(before));
    home.type("Ana"); // a notice meanwhile: its own question is answered first
    await until(() => expect(home.screen()).toContain(OFFER));
    home.button("Seguir en este teléfono").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    release();
    await settle();
    expect(home.screen()).toContain("Partida creada");
    expect(home.screen()).not.toContain(OFFER);
    expect(home.errors).toEqual([]);
  });

  it("offers it when joining says the name is taken or the room is full", async () => {
    const srv = server();
    const home = open(srv, "/ajedrez", { as: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const invite = `/ajedrez/${home.code()}`;

    // The question about the seat gets no answer, so the invitation shows; joining then says why it cannot.
    srv.fail.seat = 1;
    const mine = open(srv, invite, { as: "Ana" });
    await until(() => expect(mine.screen()).toContain("Jugás como Ana"));
    expect(mine.screen()).toContain("Ana te retó en Ajedrez");
    mine.button("Aceptar el reto").click();
    await until(() => expect(mine.screen()).toContain(OFFER));

    const first = open(srv, invite, { as: "Luis" });
    const second = open(srv, invite, { as: "Luis" });
    await until(() => expect(first.screen()).toContain("Jugás como Luis"));
    await until(() => expect(second.screen()).toContain("Jugás como Luis"));
    first.button("Aceptar el reto").click();
    await until(() => expect(first.screen()).toContain("Sorteando colores…"));
    second.button("Aceptar el reto").click();
    await until(() => expect(second.screen()).toContain(OFFER));
    expect(second.token()).toBeNull();
    expect(await srv.readAs(first.token())).toMatchObject({ you: "AWAY" });
  });
});

describe("chess: leaving before the clocks run (H12)", () => {
  const LINE = "Si tu rival no vuelve, podés salir: esta partida no cuenta.";

  it("is offered to whoever has not moved yet, and records nothing", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    expect(home.screen()).toContain(LINE);
    expect(away.screen()).toContain(LINE);
    home.button("Ofrecer tablas");
    home.button("Rendirme");
    await move(home, away, "e2e4");
    // White has moved, so Black's answer would start White's clock. Black has not: nothing to lose yet.
    expect(home.screen()).not.toContain(LINE);
    expect(() => home.button("Salir de la partida")).toThrow();
    expect(away.screen()).toContain(LINE);

    const token = away.token();
    const code = away.code();
    away.button("Salir de la partida").click();
    expect(away.win.location.pathname).toBe("/ajedrez");
    expect(away.screen()).toContain("Crear partida");
    expect(away.win.localStorage.getItem("urbano.chess.v1:" + code)).toBe(token);
    const seen = await srv.readAs(token);
    expect(seen.match).toMatchObject({ status: "PLAYING", winner: null, endReason: null });
    expect(seen.players.map((p: any) => p.seriesWins)).toEqual([0, 0]);

    // The link again, on the same phone: the same seat, where it was left.
    const again = open(srv, `/ajedrez/${code}`, { as: "Luis", token: away.win.localStorage.getItem("urbano.chess.v1:" + code)! });
    await until(() => expect(again.screen()).toContain("Tu turno"));
    expect(again.marked("is-last")).toEqual(["e2", "e4"]);
    expect([...away.errors, ...again.errors]).toEqual([]);
  });

  it("is not offered after a move whose answer was lost, and comes back once a later read says nothing moved", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const real = home.win.fetch;
    let signal: "ok" | "move never arrives" | "answer lost" = "ok";
    let reads = 0;
    /** The next read of the room is answered, and then waits until `release` is called. */
    let holdRead = false;
    let release = () => {};
    home.win.fetch = async (url: string, init: unknown) => {
      const moving = url === "/api/chess/room/move";
      const reading = url === "/api/chess/room";
      if (reading) reads += 1;
      if (reading && holdRead) {
        holdRead = false;
        const older = await real(url, init); // answered as things stood then
        await new Promise<void>((resolve) => (release = resolve));
        return older;
      }
      if (signal === "move never arrives" && (moving || reading)) throw new TypeError("no signal");
      const answer = await real(url, init);
      if (signal === "answer lost" && (moving || reading)) throw new TypeError("no signal");
      return answer;
    };
    const pause = () => new Promise((resolve) => setTimeout(resolve, 50));
    const tryMove = async () => {
      await until(() => expect(home.square("e2").disabled).toBe(false));
      const before = reads;
      home.square("e2").click();
      home.square("e4").click();
      await until(() => expect(reads).toBeGreaterThan(before)); // the move failed and the page tried to read
      await pause();
      expect(() => home.button("Salir de la partida")).toThrow();
    };

    signal = "move never arrives";
    await tryMove();
    signal = "ok";
    home.look();
    await until(() => home.button("Salir de la partida")); // read again: White has not moved

    // A read that left before the command, and arrives after its answer was lost, does not bring the way out back.
    holdRead = true;
    home.look();
    await until(() => expect(holdRead).toBe(false));
    signal = "move never arrives"; // the command does not get through, nor does any later read
    await until(() => expect(home.square("e2").disabled).toBe(false));
    home.square("e2").click();
    home.square("e4").click();
    await pause();
    release();
    await pause();
    expect(() => home.button("Salir de la partida")).toThrow();
    signal = "ok";
    home.look();
    await until(() => home.button("Salir de la partida"));

    signal = "answer lost";
    await tryMove();
    signal = "ok";
    home.look();
    await until(() => expect(home.marked("is-last")).toEqual(["e2", "e4"]));
    expect(() => home.button("Salir de la partida")).toThrow(); // it did move
    expect(home.errors).toEqual([]);
  }, 30_000);

  it("is gone once the clocks run", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    await move(home, away, "e2e4");
    await move(away, home, "e7e5");
    for (const phone of [home, away]) {
      expect(phone.screen()).not.toContain(LINE);
      expect(() => phone.button("Salir de la partida")).toThrow();
      phone.button("Rendirme");
    }
  });
});

describe("chess: the way back (H66)", () => {
  it("is on every screen but the one being played", async () => {
    const srv = server();
    const home = open(srv, "/ajedrez", { as: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    expect([home.back()!.textContent, home.back()!.getAttribute("href")]).toEqual(["← Volver al inicio", "/"]);
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    expect(home.back()).not.toBeNull();
    const away = open(srv, `/ajedrez/${home.code()}`, { as: "Luis" });
    await until(() => expect(away.screen()).toContain("te retó"));
    expect(away.back()).not.toBeNull();
    away.button("Aceptar el reto").click();
    await until(() => expect(away.screen()).toContain("Sorteando colores…"));
    expect(away.back()).toBeNull();
    away.button("Rendirme").click();
    away.button("Sí, me rindo").click();
    await until(() => expect(away.screen()).toContain("Te rendiste: ganó Ana."));
    expect(away.back()).not.toBeNull();
    const nowhere = open(srv, "/ajedrez/ZZZZZZ", { as: null });
    await until(() => expect(nowhere.screen()).toContain("No existe una partida con ese código."));
    expect(nowhere.back()).not.toBeNull();
  });
});

describe("chess in two languages (H15, H64)", () => {
  it("speaks English when the site does, and changes on the spot", async () => {
    const srv = server();
    const home = open(srv, "/ajedrez", { as: "Ana", lang: "en" });
    await until(() => expect(home.screen()).toContain("Playing as Ana"));
    for (const words of ["← Back to home", "Time per player", "Classic chess: whoever gives checkmate wins."]) {
      expect(home.screen()).toContain(words);
    }
    expect(home.doc.title).toBe("Chess — URBANO Gaming");
    expect(home.doc.querySelector("h1")!.textContent).toBe("Chess");
    expect(home.doc.querySelector(".chess-times")!.getAttribute("aria-label")).toBe("Minutes per player");
    home.button("Create game").click();
    await until(() => expect(home.screen()).toContain("Game created"));

    const away = open(srv, `/ajedrez/${home.code()}`, { as: "Luis", lang: "en" });
    await until(() => expect(away.screen()).toContain("Playing as Luis"));
    expect(away.screen()).toContain("Ana challenged you to Chess");
    away.button("Accept the challenge").click();
    await until(() => expect(away.screen()).toContain("Drawing colors… You play black."));
    srv.advance(3_500);
    home.look();
    away.look();
    await until(() => expect(home.screen()).toContain("Your turn"));
    await until(() => expect(away.screen()).toContain("Ana's turn"));
    expect(home.label("e2")).toBe("e2, your pawn");
    expect(away.label("e2")).toBe("e2, Ana's pawn");
    expect(away.screen()).toContain("If your rival doesn't come back, you can leave: this game doesn't count.");

    away.language("es");
    expect(away.screen()).toContain("Turno de Ana");
    expect(away.label("e2")).toBe("e2, peón de Ana");
    expect(away.doc.title).toBe("Ajedrez — URBANO Gaming");
    away.language("en");
    expect(away.screen()).toContain("Ana's turn");

    away.button("Resign").click();
    expect(away.screen()).toContain("Are you sure you want to resign?");
    away.button("Yes, I resign").click();
    await until(() => expect(away.screen()).toContain("You resigned: Ana wins."));
    expect(away.screen()).toContain("Series");
    home.look();
    await until(() => expect(home.screen()).toContain("You win! Luis resigned."));
    expect([...home.errors, ...away.errors]).toEqual([]);
  });

  it("puts the offer to move a seat in the language chosen", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const other = open(srv, `/ajedrez/${home.code()}`, { as: "Ana", lang: "en" });
    await until(() => expect(other.screen()).toContain("You are already in this game"));
    expect(other.screen()).toContain("Your seat is on another phone or browser. If you continue here, the other one stops working.");
    other.button("Continue on this phone");
    other.button("Not now");
    other.language("es");
    expect(other.screen()).toContain(OFFER);
  });

  it("stays in Spanish, with no switch to offer, where the language module is missing", async () => {
    const home = open(server());
    await until(() => expect(home.screen()).toContain("Crear partida"));
    expect(home.doc.querySelector<HTMLElement>(".lang-switch")!.hidden).toBe(true);
    // Negative control: with it, the switch is offered.
    const spoken = open(server(), "/ajedrez", { lang: "es" });
    await until(() => expect(spoken.screen()).toContain("Crear partida"));
    expect(spoken.doc.querySelector<HTMLElement>(".lang-switch")!.hidden).toBe(false);
  });
});
