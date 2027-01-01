import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryCruzaRepository } from "../lib/cruza/db/inMemoryCruzaRepository";
import {
  createCruzaRoom,
  cruzaRoomSeat,
  joinCruzaRoom,
  playCruzaTurn,
  previewCruzaRoom,
  readCruzaRoom,
  requestCruzaRematch,
  resignCruzaMatch,
  type CruzaHttpEnv,
} from "../lib/cruza/http/handlers";
import { CruzaService } from "../lib/cruza/service";
import { samplePuzzles } from "./helpers/cruzaSamplePuzzles";
import { fakeUrbanoAuth, testPlayers } from "./helpers/players";

/**
 * The Cruza screens. The ACTUAL shipped page and script run in jsdom, one window per phone, against the real route handlers,
 * service and rules over the in-memory repository, with the two sample crosswords:
 *
 *   S O L ·      cells are row * 4 + col: S0 O1 L2 J5 O9 S10 O11.
 *   · J · ·      HOME is dealt J L O O O and AWAY S S, and HOME starts.
 *   · O S O
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE = read("public/cruza.html");
const SCRIPT = read("public/cruza.js");
// The code field and the QR, loaded by the page before its own script.
const SHARED = read("public/triviaScreenQr.js") + "\n;" + read("public/roomShare.js") + "\n;" + read("public/playGate.js");
// Only loaded to play in English: the page has to work, in Spanish, without it.
const I18N = read("public/urbanoI18n.js");
const ORIGIN = "http://cruza.test";

function server() {
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryCruzaRepository(undefined, { now: () => clock.now, random: () => 0, puzzles: samplePuzzles() });
  const env: CruzaHttpEnv = { service: new CruzaService({ repo, random: () => 0 }), player: testPlayers, logError: () => {} };
  /** Every question about a seat that has been answered, as its body was sent. */
  const seatAsked: string[] = [];
  /** How many of the next seat questions get no answer. */
  const fail = { seat: 0 };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const request = new Request(ORIGIN + url, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    const seat = /^\/api\/cruza\/rooms\/([^/]+)\/seat$/.exec(url);
    if (seat) {
      if (fail.seat > 0) {
        fail.seat -= 1;
        throw new Error("offline");
      }
      const answer = await cruzaRoomSeat(env, request, decodeURIComponent(seat[1]));
      seatAsked.push(init.body ?? "");
      return answer;
    }
    if (url === "/api/cruza/rooms") return createCruzaRoom(env, request);
    const join = /^\/api\/cruza\/rooms\/([^/]+)\/join$/.exec(url);
    if (join) return joinCruzaRoom(env, request, decodeURIComponent(join[1]));
    const preview = /^\/api\/cruza\/rooms\/([^/]+)$/.exec(url);
    if (preview) return previewCruzaRoom(env, decodeURIComponent(preview[1]));
    if (url === "/api/cruza/room") return readCruzaRoom(env, request);
    if (url === "/api/cruza/room/play") return playCruzaTurn(env, request);
    if (url === "/api/cruza/room/resign") return resignCruzaMatch(env, request);
    if (url === "/api/cruza/room/rematch") return requestCruzaRematch(env, request);
    throw new Error(`the page asked for something that does not exist: ${url}`);
  }
  return {
    handle,
    seatAsked,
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

/** One phone. */
function open(
  srv: Server,
  address = "/cruza",
  stored: Record<string, string> = {},
  options: { name?: string | null; lang?: "en" } = {}
) {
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
      for (const [key, value] of Object.entries(stored)) window.localStorage.setItem(key, value);
      if (options.lang) window.localStorage.setItem("urbano.lang", options.lang);
    },
  });
  windows.push(dom.window);
  const win = dom.window as any;
  const doc: Document = dom.window.document;
  const auth = fakeUrbanoAuth(win, options.name === undefined ? "Jugador" : options.name);
  if (options.lang) win.eval(I18N);
  win.eval(SHARED);
  win.eval(SCRIPT);

  const text = (selector: string) => (doc.querySelector(selector)?.textContent ?? "").replace(/\s+/g, " ").trim();
  const screen = () => text("#screen");
  const button = (label: string) => {
    const found = [...doc.querySelectorAll<HTMLButtonElement>("#screen button")].find((b) => b.textContent === label);
    if (!found) throw new Error(`no button «${label}» on: ${screen()}`);
    return found;
  };
  const cell = (n: number) => doc.querySelector<HTMLButtonElement>(`.cz-cell[data-cell="${n}"]`)!;
  /** Cell number → the letter shown in it, for the cells that show one. */
  const letters = () =>
    Object.fromEntries(
      [...doc.querySelectorAll<HTMLButtonElement>(".cz-cell")]
        .map((c) => [c.getAttribute("data-cell")!, c.querySelector(".cz-letter")!.textContent!])
        .filter(([, letter]) => letter)
    );
  const tiles = () => [...doc.querySelectorAll<HTMLButtonElement>(".cz-tile")].map((t) => t.textContent).join("");
  const tile = (letter: string) => doc.querySelector<HTMLButtonElement>(`.cz-tile[data-tile="${letter}"]`)!;
  const put = (n: number, letter: string) => {
    cell(n).click();
    tile(letter).click();
  };
  const scores = () => [...doc.querySelectorAll(".cz-score")].map((s) => Number(s.textContent));
  const status = () => text(".cz-status");
  const last = () => text(".cz-last");
  const clue = () => text(".cz-clue-text");
  const key = (name: string) => doc.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: name, bubbles: true }));
  const look = () => doc.dispatchEvent(new win.Event("visibilitychange"));
  /** Signs this phone in with another account: the player's name is the account's. */
  const type = (value: string) => auth.signInAs(value);
  const code = () => win.location.pathname.split("/")[2] as string;
  const token = () => win.localStorage.getItem("urbano.cruza.v1:" + code()) as string;
  const back = () => doc.querySelector<HTMLAnchorElement>("#screen a.cz-back");
  return { win, doc, errors, auth, screen, button, cell, letters, tiles, tile, put, scores, status, last, clue, key, look, type, code, token, back };
}

async function pair(srv: Server, names: [string, string] = ["Ana", "Luis"]) {
  const home = open(srv);
  await until(() => expect(home.screen()).toContain("Jugás como"));
  home.type(names[0]);
  expect(home.doc.querySelector("#rs-code")).not.toBeNull();
  home.button("Crear partida").click();
  await until(() => expect(home.screen()).toContain("Partida creada"));
  expect(home.doc.querySelector(".rs-code")!.textContent).toBe(home.code());
  expect(home.doc.querySelector("svg.rs-qr path")!.getAttribute("d")).toContain("h1v1h-1z");
  const away = open(srv, `/cruza/${home.code()}`);
  await until(() => expect(away.screen()).toContain("te retó en URBANO Cruza"));
  expect(away.screen()).toContain("1 minuto por turno.");
  away.type(names[1]);
  away.button("Aceptar el reto").click();
  await until(() => expect(away.status()).toBe("Se sortea quién empieza…"));
  home.look();
  await until(() => expect(home.status()).toBe("Se sortea quién empieza…"));
  // Nothing can be placed during the draw.
  expect([...home.doc.querySelectorAll<HTMLButtonElement>(".cz-tile")].every((t) => t.disabled)).toBe(true);
  srv.advance(3_100);
  home.look();
  away.look();
  await until(() => expect(home.status()).toBe("Tu turno: poné hasta 5 letras"));
  await until(() => expect(away.status()).toBe(`Turno de ${names[0]}`));
  return { home, away };
}
type Phone = ReturnType<typeof open>;

/** The five letters of HOME's first hand, where they belong: OJO is completed. */
function placeAll(home: Phone) {
  home.put(1, "O");
  home.put(2, "L");
  home.put(5, "J");
  home.put(9, "O");
  home.put(11, "O");
}

describe("cruza screens", () => {
  it("chooses the time of a turn by touch or with the arrows", async () => {
    const home = open(server());
    await until(() => expect(home.doc.querySelector(".cz-times")).not.toBeNull());
    const chosen = () => [...home.doc.querySelectorAll('.cz-times [aria-checked="true"]')].map((b) => b.textContent);
    expect(chosen()).toEqual(["1 min"]);
    home.button("3 min").click();
    expect(chosen()).toEqual(["3 min"]);
    home.button("3 min").dispatchEvent(new (home.win as any).KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(chosen()).toEqual(["1 min"]);
  });

  it("places letters, takes one back and sends the rest, which both then see", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    expect(home.tiles()).toBe("JLOOO");
    expect(away.tiles()).toBe("SS");
    expect(home.clue()).toBe("1 → Alumbra de día (3)");
    home.cell(5).click();
    expect(home.clue()).toBe("2 ↓ Con él miras (3)");
    home.tile("J").click(); // and the cursor moves down the word
    home.tile("O").click();
    home.put(1, "O");
    expect(home.letters()).toEqual({ 1: "O", 5: "J", 9: "O" });
    expect(home.tiles()).toBe("LO");
    home.cell(9).click(); // taken back
    expect(home.letters()).toEqual({ 1: "O", 5: "J" });
    expect(home.tiles()).toBe("LOO");
    expect(home.cell(5).getAttribute("aria-label")).toContain("tu letra J sin enviar");
    expect(away.letters()).toEqual({});

    home.button("Listo").click();
    await until(() => expect(home.status()).toBe("Turno de Luis"));
    expect(home.last()).toBe("Pusiste 2 letras: +2 puntos.");
    expect(home.scores()).toEqual([2, 0]);
    away.look();
    await until(() => expect(away.status()).toBe("Tu turno: poné hasta 5 letras"));
    expect(away.last()).toBe("Ana puso 2 letras: +2 puntos.");
    expect(away.letters()).toEqual({ 1: "O", 5: "J" });
    expect(away.cell(5).className).toContain("is-home");
    expect([...home.errors, ...away.errors]).toEqual([]);
  });

  it("sends back the letters that do not go there", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    home.put(0, "J");
    home.button("Listo").click();
    await until(() => expect(home.last()).toBe("Ninguna letra iba ahí: vuelven a tu mano."));
    expect(home.tiles()).toBe("JLOOO");
    expect(home.letters()).toEqual({});
    away.look();
    await until(() => expect(away.last()).toBe("Ana no acertó ninguna letra."));
  });

  it("asks before passing, and says who passed", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    home.button("Pasar").click();
    expect(home.screen()).toContain("¿Pasar sin poner letras?");
    home.button("No").click();
    expect(home.screen()).not.toContain("¿Pasar");
    home.button("Pasar").click();
    home.button("Sí, pasar").click();
    await until(() => expect(home.last()).toBe("Pasaste."));
    away.look();
    await until(() => expect(away.last()).toBe("Ana pasó."));
  });

  it("sends what is placed when the time is about to end", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    home.put(5, "J");
    srv.advance(59_750);
    home.look();
    await until(() => expect(home.status()).toBe("Turno de Luis"));
    expect(home.last()).toBe("Pusiste 1 letra: +1 punto.");
    away.look();
    await until(() => expect(away.letters()).toEqual({ 5: "J" }));
  });

  it("says when a turn was lost to the clock", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    srv.advance(62_100);
    home.look();
    away.look();
    await until(() => expect(home.last()).toBe("Se te pasó el turno."));
    await until(() => expect(away.last()).toBe("Ana no jugó a tiempo."));
    expect(away.status()).toBe("Tu turno: poné hasta 5 letras");
  });

  it("fills the crossword, names the winner, shows it whole and plays another", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    placeAll(home);
    home.button("Listo").click();
    await until(() => expect(home.last()).toBe("Pusiste 5 letras y completaste OJO: +13 puntos."));
    expect(home.screen()).toContain("No te quedan letras.");
    away.look();
    await until(() => expect(away.status()).toContain("Tu turno"));
    away.put(0, "S");
    away.put(10, "S");
    away.button("Listo").click();
    await until(() => expect(away.screen()).toContain("Crucigrama completo: ganó Ana."));
    expect(away.letters()).toEqual({ 0: "S", 1: "O", 2: "L", 5: "J", 9: "O", 10: "S", 11: "O" });
    home.look();
    await until(() => expect(home.screen()).toContain("¡Crucigrama completo! Ganaste."));
    expect(home.screen()).toContain("Ana 1 · Luis 0");

    home.button("Revancha").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha."));
    away.button("Revancha").click();
    await until(() => expect(away.status()).toBe("Ahora empezás vos…"));
    expect(away.screen()).toContain("Muestra dos");
    expect(away.letters()).toEqual({});
    // Only the clue that is a drawing is shown large.
    expect([...away.doc.querySelectorAll(".cz-entry .cz-picture")].map((c) => c.textContent)).toEqual(["⭕"]);
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("moves between clues with the arrows and the list", async () => {
    const srv = server();
    const { home } = await pair(srv);
    home.button("›").click();
    expect(home.clue()).toBe("3 → Grande y peludo (3)");
    home.button("›").click();
    expect(home.clue()).toBe("2 ↓ Con él miras (3)");
    home.button("‹").click();
    expect(home.clue()).toBe("3 → Grande y peludo (3)");
    const entry = [...home.doc.querySelectorAll<HTMLButtonElement>(".cz-entry")].find((b) => b.textContent!.includes("Alumbra"))!;
    entry.click();
    expect(home.clue()).toBe("1 → Alumbra de día (3)");
  });

  it("can be played with a keyboard", async () => {
    const srv = server();
    const { home } = await pair(srv);
    home.key("ArrowRight");
    home.key("ArrowDown");
    expect(home.cell(5).getAttribute("aria-current")).toBe("true");
    home.key("j");
    expect(home.letters()).toEqual({ 5: "J" });
    home.key("z"); // not in the hand
    home.key("Backspace");
    expect(home.letters()).toEqual({});
  });

  it("asks before resigning", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    away.button("Rendirme").click();
    expect(away.screen()).toContain("¿Rendirte? Gana Ana.");
    away.button("No").click();
    expect(away.screen()).not.toContain("¿Rendirte?");
    away.button("Rendirme").click();
    away.button("Sí, me rindo").click();
    await until(() => expect(away.screen()).toContain("Te rendiste: ganó Ana."));
    home.look();
    await until(() => expect(home.screen()).toContain("¡Ganaste! Luis se rindió."));
  });

  it("keeps a phone's seat across a reload and turns a third one away", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const again = open(srv, `/cruza/${home.code()}`, { [`urbano.cruza.v1:${home.code()}`]: home.token() });
    await until(() => expect(again.tiles()).toBe("JLOOO"));
    const third = open(srv, `/cruza/${home.code()}`);
    await until(() => expect(third.screen()).toContain("Esta sala ya está llena"));
    const nowhere = open(srv, "/cruza/NOPE1");
    await until(() => expect(nowhere.screen()).toContain("No existe una partida con ese código."));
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

describe("cruza screens: a seat held on another phone", () => {
  const ASK = "Ya estás en esta partida";
  const KEY = (code: string) => "urbano.cruza.v1:" + code;

  it("offers to move it there, and moves nothing without a tap", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const spare = open(srv, `/cruza/${home.code()}`, {}, { name: "Ana" });
    await until(() => expect(spare.screen()).toContain(ASK));
    expect(spare.screen()).toContain("Tu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.");
    expect(spare.screen()).not.toContain("Esta sala ya está llena");
    expect(spare.back()).not.toBeNull();
    expect(spare.win.localStorage.getItem(KEY(home.code()))).toBeNull();

    spare.button("Ahora no").click();
    expect(spare.screen()).toContain("Esta sala ya está llena");
    expect(spare.screen()).not.toContain(ASK);
    expect(spare.win.localStorage.getItem(KEY(home.code()))).toBeNull();
    // Neither asking nor declining moved anything: the first phone's seat still plays.
    home.put(5, "J");
    home.button("Listo").click();
    await until(() => expect(home.status()).toBe("Turno de Luis"));
  }, 30_000);

  it("moves it on a tap, after which the other phone stops and can ask for it back", async () => {
    const srv = server();
    const { home, away } = await pair(srv);
    const old = home.token();
    const spare = open(srv, `/cruza/${home.code()}`, {}, { name: "Ana" });
    await until(() => expect(spare.screen()).toContain(ASK));
    spare.button("Seguir en este teléfono").click();
    await until(() => expect(spare.tiles()).toBe("JLOOO"));
    expect(spare.status()).toBe("Tu turno: poné hasta 5 letras");
    expect(spare.back()).toBeNull(); // a game being played
    const moved = spare.token();
    expect(moved).not.toBe(old);

    home.look();
    await until(() => expect(home.screen()).toContain(ASK));
    expect(home.win.localStorage.getItem(KEY(home.code()))).toBeNull();
    // The moved seat plays, and the rival is not touched.
    spare.put(5, "J");
    spare.button("Listo").click();
    await until(() => expect(spare.status()).toBe("Turno de Luis"));
    away.look();
    await until(() => expect(away.letters()).toEqual({ 5: "J" }));

    home.button("Seguir en este teléfono").click();
    await until(() => expect(home.status()).toBe("Turno de Luis"));
    expect([old, moved]).not.toContain(home.token());
    spare.look();
    await until(() => expect(spare.screen()).toContain(ASK));
    expect([...home.errors, ...away.errors, ...spare.errors]).toEqual([]);
  }, 30_000);

  it("asks when the saved seat is refused, but only the account that holds it", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const key = KEY(home.code());
    const mine = open(srv, `/cruza/${home.code()}`, { [key]: "no-longer-good" }, { name: "Ana" });
    await until(() => expect(mine.screen()).toContain(ASK));
    expect(mine.win.localStorage.getItem(key)).toBeNull();
    mine.button("Ahora no").click();
    expect(mine.screen()).toContain("Tu lugar en esta partida ya no es válido.");

    const other = open(srv, `/cruza/${home.code()}`, { [key]: "no-longer-good" }, { name: "Carla" });
    await until(() => expect(other.screen()).toContain("Tu lugar en esta partida ya no es válido."));
    expect(other.screen()).not.toContain(ASK);
  }, 30_000);

  it("asks as soon as the account that holds a seat signs in, and never for another one", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const spare = open(srv, `/cruza/${home.code()}`, {}, { name: null });
    await until(() => expect(spare.screen()).toContain("Si sos uno de los dos, iniciá sesión para seguir tu partida."));
    await until(() => expect(spare.screen()).toContain("Iniciar sesión o crear cuenta"));
    const before = srv.seatAsked.length;
    spare.auth.signInAs("Carla");
    await until(() => expect(srv.seatAsked.length).toBe(before + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(spare.screen()).toContain("Esta sala ya está llena");
    expect(spare.screen()).not.toContain(ASK);

    spare.auth.signInAs("Luis");
    await until(() => expect(spare.screen()).toContain(ASK));
    spare.button("Seguir en este teléfono").click();
    await until(() => expect(spare.tiles()).toBe("SS"));
  }, 30_000);

  it("asks on the page that created the room too, once its account signs in again", async () => {
    const srv = server();
    const { home } = await pair(srv);
    home.auth.signInAs(null);
    const spare = open(srv, `/cruza/${home.code()}`, {}, { name: "Ana" });
    await until(() => expect(spare.screen()).toContain(ASK));
    spare.button("Seguir en este teléfono").click();
    await until(() => expect(spare.status()).toBe("Tu turno: poné hasta 5 letras"));

    home.look();
    await until(() => expect(home.screen()).toContain("Si sos uno de los dos, iniciá sesión para seguir tu partida."));
    expect(home.screen()).not.toContain(ASK);
    home.auth.signInAs("Ana");
    await until(() => expect(home.screen()).toContain(ASK));
    expect([...home.errors, ...spare.errors]).toEqual([]);
  }, 30_000);

  it("keeps the question up when the same account is announced again and it cannot ask at that moment", async () => {
    const srv = server();
    const home = open(srv, "/cruza", {}, { name: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const spare = open(srv, `/cruza/${home.code()}`, {}, { name: "Ana" });
    await until(() => expect(spare.screen()).toContain(ASK));
    srv.fail.seat = 1;
    spare.type("Ana"); // the page hears who is there only now
    await until(() => expect(srv.fail.seat).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(spare.screen()).toContain(ASK);
    expect(spare.errors).toEqual([]);
  });

  /** Ana's open room, and a second phone of hers on its link with the question up. */
  async function asked(srv: Server) {
    const home = open(srv, "/cruza", {}, { name: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const spare = open(srv, `/cruza/${home.code()}`, {}, { name: "Ana" });
    await until(() => expect(spare.screen()).toContain(ASK));
    return { home, spare };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("leaves the very same question in place when the same account is announced and the answer comes back", async () => {
    const srv = server();
    const { spare } = await asked(srv);
    const take = spare.button("Seguir en este teléfono");
    const before = srv.seatAsked.length;
    spare.type("Ana");
    await until(() => expect(srv.seatAsked.length).toBeGreaterThan(before));
    await settle();
    expect(spare.button("Seguir en este teléfono")).toBe(take); // not drawn again under their finger
  });

  it("«Ahora no» stands while it is the same account, and is forgotten once somebody signs out", async () => {
    const srv = server();
    const { spare } = await asked(srv);
    spare.button("Ahora no").click();
    spare.type("Ana"); // the page hears who is there only now
    await settle();
    expect(spare.screen()).toContain("Tu lugar sigue en el otro teléfono");
    expect(spare.screen()).not.toContain(ASK);
    spare.auth.signInAs(null);
    await until(() => expect(spare.screen()).toContain("Ana te retó en URBANO Cruza"));
    spare.type("Ana");
    await until(() => expect(spare.screen()).toContain(ASK));
    expect(spare.errors).toEqual([]);
  });

  it("«Ahora no» does not stand for another account, also when that is the first thing the page hears", async () => {
    const srv = server();
    const { spare } = await asked(srv);
    spare.button("Ahora no").click();
    spare.type("Luis");
    await until(() => expect(spare.screen()).toContain("Ana te retó en URBANO Cruza"));
    expect(spare.screen()).not.toContain("Tu lugar sigue en el otro teléfono");
  });

  it("on one's own open room, «Ahora no» says the seat stays, also after signing in on the invitation", async () => {
    const STAYS = "Tu lugar sigue en el otro teléfono";
    const srv = server();
    const home = open(srv, "/cruza", {}, { name: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    const address = `/cruza/${home.code()}`;

    const spare = open(srv, address, {}, { name: "Ana" });
    await until(() => expect(spare.screen()).toContain(ASK));
    spare.button("Ahora no").click();
    expect(spare.screen()).toContain(STAYS);
    expect(spare.screen()).not.toContain("te retó");
    expect(spare.doc.querySelector('#screen a[href="/cruza"]')!.textContent).toBe("Crear otra partida");
    expect(spare.back()).not.toBeNull();
    expect(spare.win.localStorage.getItem(KEY(home.code()))).toBeNull();

    const late = open(srv, address, {}, { name: null });
    await until(() => expect(late.screen()).toContain("Ana te retó en URBANO Cruza"));
    late.type("Ana");
    await until(() => expect(late.screen()).toContain(ASK));
    late.button("Ahora no").click();
    expect(late.screen()).toContain(STAYS);
    expect(late.screen()).not.toContain("te retó");
    late.type("Luis"); // not Ana any more: the invitation is his
    await until(() => expect(late.screen()).toContain("Ana te retó en URBANO Cruza"));
    expect(late.screen()).not.toContain(STAYS);

    const english = open(srv, address, {}, { name: "Ana", lang: "en" });
    await until(() => expect(english.screen()).toContain("You are already in this game"));
    english.button("Not now").click();
    expect(english.screen()).toContain("Your seat stays on the other phone");
    expect([...home.errors, ...spare.errors, ...late.errors, ...english.errors]).toEqual([]);
  }, 30_000);

  it("offers it on the link of a room still waiting, and when joining is refused", async () => {
    const srv = server();
    const home = open(srv, "/cruza", {}, { name: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Partida creada"));
    // Her own link on a second phone, before anybody joins.
    const spare = open(srv, `/cruza/${home.code()}`, {}, { name: "Ana" });
    await until(() => expect(spare.screen()).toContain(ASK));

    // Luis opens the link twice and takes the seat from one of the two.
    const first = open(srv, `/cruza/${home.code()}`, {}, { name: "Luis" });
    const second = open(srv, `/cruza/${home.code()}`, {}, { name: "Luis" });
    await until(() => expect(first.screen()).toContain("te retó en URBANO Cruza"));
    await until(() => expect(second.screen()).toContain("te retó en URBANO Cruza"));
    first.button("Aceptar el reto").click();
    await until(() => expect(first.status()).toBe("Se sortea quién empieza…"));
    second.button("Aceptar el reto").click();
    await until(() => expect(second.screen()).toContain(ASK));
    expect(second.win.localStorage.getItem(KEY(home.code()))).toBeNull();
  }, 30_000);
});

describe("cruza screens: the way home, the wait and English", () => {
  it("says on the wait that the clock starts when the friend joins, and offers the way home everywhere but the game", async () => {
    const srv = server();
    const home = open(srv, "/cruza", {}, { name: "Ana" });
    await until(() => expect(home.screen()).toContain("Jugás como Ana"));
    expect(home.back()!.getAttribute("href")).toBe("/");
    expect(home.back()!.textContent).toBe("← Volver al inicio");
    home.button("Crear partida").click();
    await until(() => expect(home.screen()).toContain("Quedate acá: el reloj empieza cuando tu amigo entre."));
    expect(home.back()).not.toBeNull();
    const away = open(srv, `/cruza/${home.code()}`, {}, { name: "Luis" });
    await until(() => expect(away.screen()).toContain("te retó en URBANO Cruza"));
    expect(away.back()).not.toBeNull();
    // Only an English page needs to say what language the crossword is in.
    expect(away.screen()).not.toContain("Spanish");
    away.button("Aceptar el reto").click();
    await until(() => expect(away.status()).toBe("Se sortea quién empieza…"));
    expect(away.back()).toBeNull();
    away.button("Rendirme").click();
    away.button("Sí, me rindo").click();
    await until(() => expect(away.screen()).toContain("Te rendiste: ganó Ana."));
    expect(away.back()).not.toBeNull();
  }, 30_000);

  it("speaks English when that is chosen, and says the crosswords stay in Spanish", async () => {
    const srv = server();
    const home = open(srv, "/cruza", {}, { name: "Ana", lang: "en" });
    await until(() => expect(home.screen()).toContain("Playing as Ana"));
    expect(home.screen()).toContain("The crosswords are in Spanish.");
    expect(home.screen()).toContain("You both fill the same crossword, taking turns.");
    expect(home.back()!.textContent).toBe("← Back to home");
    expect(home.doc.documentElement.lang).toBe("en");
    home.button("Create game").click();
    await until(() => expect(home.screen()).toContain("Stay here: the clock starts when your friend joins."));

    const away = open(srv, `/cruza/${home.code()}`, {}, { name: "Luis", lang: "en" });
    await until(() => expect(away.screen()).toContain("Ana challenged you to URBANO Cruza"));
    expect(away.screen()).toContain("The crosswords are in Spanish.");
    away.button("Accept the challenge").click();
    await until(() => expect(away.status()).toBe("Drawing who starts…"));
    srv.advance(3_100);
    away.look();
    await until(() => expect(away.status()).toBe("Ana's turn"));
    // The crossword itself is marked as Spanish, so that it is read out as such.
    expect(away.doc.querySelector(".cz-theme")!.getAttribute("lang")).toBe("es");
    expect(away.clue()).toBe("1 → Alumbra de día (3)");
    // Changing the language draws the same screen again.
    away.win.UrbanoI18n.setLang("es");
    expect(away.status()).toBe("Turno de Ana");
    expect(away.screen()).toContain("Todas las pistas");

    const nowhere = open(srv, "/cruza/NOPE1", {}, { lang: "en" });
    await until(() => expect(nowhere.screen()).toContain("There is no game with that code."));
    expect([...home.errors, ...away.errors, ...nowhere.errors]).toEqual([]);
  }, 30_000);
});
