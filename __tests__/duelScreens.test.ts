import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import nextConfig from "../next.config.mjs";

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
import { DUEL_CATEGORIES } from "../lib/duel/categories";
import { DuelService } from "../lib/duel/service";
import { evaluateStatement } from "./helpers/duelMathStatements";
import { fictitiousImageQuestions, fictitiousQuestions, memoryDuelWorld } from "./helpers/duelRoomMemory";
import { fakeUrbanoAuth, testPlayers } from "./helpers/players";

/**
 * The screens of the host-less duel (/duelo). The ACTUAL shipped page and script run in jsdom, one window per phone, against the
 * real route handlers, service and rules over the in-memory repository: nothing here imitates the server by hand. The test owns
 * the server's clock and asks a page to look again the way a person does, by coming back to the tab.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE = read("public/duelo.html");
const SCRIPT = read("public/duelo.js");
const I18N = read("public/urbanoI18n.js");
// The code field and the QR, loaded by the page before its own script.
const SHARED = read("public/triviaScreenQr.js") + "\n;" + read("public/roomShare.js") + "\n;" + read("public/playGate.js");
const ORIGIN = "http://duelo.test";
const STORE = "urbano.duel.v1:";

interface Call {
  method: string;
  path: string;
  token: string | null;
  body: any;
}

function server(options: { bank?: ReturnType<typeof fictitiousQuestions> } = {}) {
  const world = memoryDuelWorld();
  if (options.bank) world.repo.addQuestions(options.bank);
  else {
    world.repo.addQuestions(fictitiousQuestions("historia", 20));
    world.repo.addQuestions(fictitiousQuestions("ciencia", 10));
    world.repo.addQuestions(fictitiousQuestions("musica", 3)); // not enough to be offered
  }
  const env: DuelHttpEnv = { service: new DuelService({ repo: world.repo }), player: testPlayers, logError: () => {} };
  const calls: Call[] = [];
  const network = { down: false, failOnce: new Set<string>() };

  async function handle(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const method = init.method ?? "GET";
    const headers = init.headers ?? {};
    calls.push({ method, path: url, token: headers[DUEL_TOKEN_HEADER] ?? null, body: init.body ? JSON.parse(init.body) : null });
    if (network.down || network.failOnce.delete(url)) throw new TypeError("no network in this test");
    const request = new Request(ORIGIN + url, { method, headers, body: init.body });
    if (url === "/api/duel/categories") return listCategories(env);
    if (url === "/api/duel/rooms") return createDuelRoom(env, request);
    const join = /^\/api\/duel\/rooms\/([^/]+)\/join$/.exec(url);
    if (join) return joinDuelRoom(env, request, decodeURIComponent(join[1]));
    const preview = /^\/api\/duel\/rooms\/([^/]+)$/.exec(url);
    if (preview) return previewDuelRoom(env, decodeURIComponent(preview[1]));
    if (url === "/api/duel/room") return readDuelRoom(env, request);
    if (url === "/api/duel/room/confirm") return confirmDuel(env, request);
    if (url === "/api/duel/room/answer") return answerDuelRound(env, request);
    if (url === "/api/duel/room/rematch") return requestDuelRematch(env, request);
    if (url === "/api/duel/room/report") return reportDuelQuestion(env, request);
    throw new Error(`the page asked for something that does not exist: ${url}`);
  }

  const count = (method: string, url: string) => calls.filter((c) => c.method === method && c.path === url).length;
  /** What the server itself says, for a test to compare the screen with. */
  const view = async (token: string) =>
    (await (await readDuelRoom(env, new Request(ORIGIN, { headers: { [DUEL_TOKEN_HEADER]: token } }))).json()).state;

  return { world, handle, calls, network, count, view };
}
type Server = ReturnType<typeof server>;

const windows: Array<{ close(): void }> = [];
afterEach(() => {
  while (windows.length) windows.pop()!.close();
});

const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 10 });
const settle = async (times = 8) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
};

interface Options {
  /** The account signed in on this phone; null for none. */
  account?: string | null;
  address?: string;
  storage?: Record<string, string>;
  script?: string;
  clipboard?: (text: string) => Promise<void>;
  /** The number of questions to choose when creating; left alone, the screen's own default. */
  count?: number;
  /** Loads the language module, as the page does, with this language chosen; left alone, the module is absent. */
  language?: "es" | "en";
}

/** One phone. */
function open(srv: Server, options: Options = {}) {
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => {
    if (!/Not implemented/.test(error.message)) errors.push(error.message);
  });
  const dom = new JSDOM(PAGE, {
    url: ORIGIN + (options.address ?? "/duelo"),
    runScripts: "dangerously", // so that markup smuggled into the page would run, and be noticed
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const w = window as any;
      for (const [key, value] of Object.entries(options.storage ?? {})) window.localStorage.setItem(key, value);
      w.fetch = (url: string, init: any) => srv.handle(url, init);
      if (options.clipboard) Object.defineProperty(window.navigator, "clipboard", { value: { writeText: options.clipboard } });
    },
  });
  windows.push(dom.window);
  const win = dom.window as any;
  const doc: Document = dom.window.document;
  const auth = fakeUrbanoAuth(win, options.account === undefined ? "Jugador" : options.account);
  if (options.language) {
    win.localStorage.setItem("urbano.lang", options.language);
    win.eval(I18N); // before the shared pieces, as in the page: they listen to it as they load
  }
  win.eval(SHARED);
  win.eval(options.script ?? SCRIPT); // what the script tag would load

  const text = (selector: string) => (doc.querySelector(selector)?.textContent ?? "").replace(/\s+/g, " ").trim();
  const screen = () => text("#screen");
  const buttons = () => [...doc.querySelectorAll<HTMLButtonElement>("#screen button")];
  const button = (label: string) => {
    const found = buttons().find((b) => b.textContent === label);
    if (!found) throw new Error(`no button «${label}» on: ${screen()}`);
    return found;
  };
  const optionButtons = () => [...doc.querySelectorAll<HTMLButtonElement>(".option-btn")];
  /** Comes back to the tab: the page looks again at once. */
  const look = () => doc.dispatchEvent(new win.Event("visibilitychange"));
  /** Signs this phone in with another account: the player's name is the account's. */
  const type = (value: string) => auth.signInAs(value);
  const code = () => win.location.pathname.split("/")[2] as string;
  const token = () => win.localStorage.getItem(STORE + code()) as string;
  return { win, doc, errors, auth, text, screen, buttons, button, optionButtons, look, type, code, token };
}
type Phone = ReturnType<typeof open>;

async function created(srv: Server, name = "Ana", category = "Historia", options: Options = {}) {
  const phone = open(srv, options);
  await until(() => expect(phone.screen()).toContain("Jugás como"));
  phone.type(name);
  if (options.count) phone.button(String(options.count)).click();
  phone.button(category).click();
  expect(phone.doc.querySelector("#rs-code")).not.toBeNull();
  phone.button("Crear Quiz").click();
  await until(() => expect(phone.screen()).toContain("Quiz creado"));
  expect(phone.doc.querySelector(".rs-code")!.textContent).toBe(phone.code());
  expect(phone.doc.querySelector("svg.rs-qr path")!.getAttribute("d")).toContain("h1v1h-1z");
  return phone;
}

async function joined(srv: Server, home: Phone, name = "Luis", options: Options = {}) {
  const phone = open(srv, { address: `/duelo/${home.code()}`, ...options });
  await until(() => expect(phone.screen()).toContain("te retó a un Quiz"));
  phone.type(name);
  phone.button("Aceptar el reto").click();
  await until(() => expect(phone.screen()).toContain("Gana quien más acierte"));
  return phone;
}

async function pair(srv: Server, names: [string, string] = ["Ana", "Luis"], options: Options = {}, category = "Historia") {
  const home = await created(srv, names[0], category, options);
  const away = await joined(srv, home, names[1], options);
  home.look();
  await until(() => expect(home.screen()).toContain("Gana quien más acierte"));
  return { home, away };
}

async function started(srv: Server, names: [string, string] = ["Ana", "Luis"], options: Options = {}, category = "Historia") {
  const phones = await pair(srv, names, options, category);
  phones.home.button("¡Vamos!").click();
  await until(() => expect(phones.home.screen()).toContain("Esperando a"));
  phones.away.look();
  await until(() => expect(phones.away.screen()).toContain("ya confirmó"));
  phones.away.button("¡Vamos!").click();
  await until(() => expect(phones.away.doc.querySelector(".countdown")).not.toBeNull());
  phones.home.look();
  await until(() => expect(phones.home.doc.querySelector(".countdown")).not.toBeNull());
  return phones;
}

/** Lets the pause or countdown go by, until both phones show the question. */
async function question(srv: Server, home: Phone, away: Phone) {
  srv.world.advance(5_000);
  home.look();
  away.look();
  await until(() => {
    for (const phone of [home, away]) {
      expect(phone.doc.querySelector("#duel-clock")).not.toBeNull();
      expect(phone.optionButtons()).toHaveLength(4);
    }
  });
}

const rightOption = (phone: Phone) => phone.optionButtons().find((b) => b.textContent!.includes("Cierta"))!;
const wrongOption = (phone: Phone) => phone.optionButtons().find((b) => !b.textContent!.includes("Cierta"))!;

async function playRound(srv: Server, home: Phone, away: Phone, homeRight: boolean, awayRight: boolean) {
  await question(srv, home, away);
  (homeRight ? rightOption(home) : wrongOption(home)).click();
  await until(() => expect(home.screen()).toContain("Respuesta enviada"));
  (awayRight ? rightOption(away) : wrongOption(away)).click();
  await until(() => expect(away.doc.querySelector("#duel-clock")).toBeNull());
  home.look();
  await until(() => expect(home.doc.querySelector("#duel-clock")).toBeNull());
}

/** HOME takes it 5-0. */
async function finished(srv: Server, names: [string, string] = ["Ana", "Luis"]) {
  const phones = await started(srv, names);
  for (let i = 0; i < 5; i++) await playRound(srv, phones.home, phones.away, true, false);
  return phones;
}

describe("creating a duel (/duelo)", () => {
  it("offers only the categories the server offers, and asks for an account first", async () => {
    const srv = server();
    const phone = open(srv, { account: null });
    await until(() => expect(phone.screen()).toContain("Para jugar necesitás tu cuenta URBANO."));
    await until(() => expect(phone.doc.querySelector(".cats")).not.toBeNull());
    const categories = [...phone.doc.querySelectorAll(".cats button")].map((b) => [b.textContent, b.getAttribute("aria-checked")]);
    expect(categories).toEqual([["Sorprendeme", "true"], ["Matemáticas", "false"], ["Historia", "false"], ["Ciencia", "false"]]);
    const foot = () => phone.doc.querySelector<HTMLElement>('form[data-form="create"] .foot')!;
    expect(foot().hidden).toBe(true);
    expect(phone.doc.querySelector("#duel-name")).toBeNull();

    phone.button("Iniciar sesión o crear cuenta").click();
    expect(phone.auth.asked).toBe(1);
    // A form sent all the same asks for the sign-in again and creates nothing.
    phone.doc.querySelector('form[data-form="create"]')!.dispatchEvent(new phone.win.Event("submit", { cancelable: true }));
    await settle();
    expect(phone.auth.asked).toBe(2);
    expect(srv.count("POST", "/api/duel/rooms")).toBe(0);

    phone.auth.signInAs("Ana");
    expect(phone.screen()).toContain("Jugás como Ana");
    expect(foot().hidden).toBe(false);
    expect(phone.errors).toEqual([]);
  });

  it("creates once however often it is tapped, keeps the seat on the phone and never in the address or the page", async () => {
    const srv = server();
    const copied: string[] = [];
    const phone = open(srv, { clipboard: async (value) => void copied.push(value) });
    await until(() => expect(phone.screen()).toContain("Jugás como"));
    phone.type("Ana");
    phone.button("Historia").click();
    const submit = phone.button("Crear Quiz");
    submit.click();
    submit.click();
    phone.doc.querySelector("form")!.dispatchEvent(new phone.win.Event("submit", { cancelable: true }));
    await until(() => expect(phone.screen()).toContain("Quiz creado · Historia"));
    expect(srv.count("POST", "/api/duel/rooms")).toBe(1);

    const code = phone.code();
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    expect(phone.win.location.href).toBe(`${ORIGIN}/duelo/${code}`);
    const token = phone.token();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(phone.doc.documentElement.outerHTML).not.toContain(token);
    expect(srv.calls.some((c) => c.path.includes(token))).toBe(false);
    expect(phone.text(".duel-side.duel-home")).toBe("Ana");
    expect(phone.text(".duel-side.duel-away")).toBe("Esperando rival…");

    const link = `${ORIGIN}/duelo/${code}`;
    expect(phone.text(".link")).toBe(`duelo.test/duelo/${code}`);
    const whatsapp = phone.doc.querySelector<HTMLAnchorElement>("a.btn-primary")!;
    expect(whatsapp.textContent).toBe("Enviar por WhatsApp");
    expect(whatsapp.getAttribute("href")).toBe(
      `https://wa.me/?text=${encodeURIComponent(`Te reto a un Quiz en URBANO Gaming: ${link}`)}`
    );
    expect(whatsapp.getAttribute("rel")).toBe("noopener noreferrer");
    phone.button("Copiar enlace").click();
    await until(() => expect(phone.screen()).toContain("Enlace copiado."));
    expect(copied).toEqual([link]);
    expect(phone.errors).toEqual([]);
  });

  it("says there is no connection, creates nothing twice and works when the connection returns", async () => {
    const srv = server();
    const phone = open(srv);
    await until(() => expect(phone.screen()).toContain("Jugás como"));
    phone.type("Ana");
    srv.network.down = true;
    phone.button("Crear Quiz").click();
    await until(() => expect(phone.text("#status-banner")).toContain("Sin conexión"));
    expect(phone.button("Crear Quiz").disabled).toBe(false);
    srv.network.down = false;
    phone.button("Crear Quiz").click();
    await until(() => expect(phone.screen()).toContain("Quiz creado"));
    expect(srv.count("POST", "/api/duel/rooms")).toBe(2);
  });
});

describe("entering by the link (/duelo/CODE)", () => {
  it("shows who challenges and in what before taking a seat, and refuses the same name in Spanish", async () => {
    const srv = server();
    const home = await created(srv);
    const away = open(srv, { address: `/duelo/${home.code().toLowerCase()}` });
    await until(() => expect(away.screen()).toContain("Ana te retó a un Quiz"));
    expect(away.text(".prompt-text")).toBe("Historia");
    expect(away.text(".duel-side.duel-away")).toBe("Vos");
    expect(srv.calls.filter((c) => c.path.startsWith("/api/duel/rooms/")).map((c) => [c.method, c.token])).toEqual([["GET", null]]);

    away.type("aNA");
    away.button("Aceptar el reto").click();
    await until(() => expect(away.text("#status-banner")).toBe("Ya hay alguien con tu nombre en este Quiz. Si sos vos, seguí desde ese teléfono; si no, cambiá tu nombre de usuario en tu perfil."));
    away.type("Luis");
    const accept = away.button("Aceptar el reto");
    accept.click();
    accept.click();
    await until(() => expect(away.screen()).toContain("Gana quien más acierte"));
    expect(srv.count("POST", `/api/duel/rooms/${home.code()}/join`)).toBe(2); // the refused one and the good one
    expect(away.token()).not.toBe(home.token());
    expect(away.doc.querySelector(".duel-away")!.hasAttribute("data-you")).toBe(true);
    expect(away.errors).toEqual([]);
  });

  it("comes back to the same seat after a reload, without joining again", async () => {
    const srv = server();
    const home = await created(srv);
    const code = home.code();
    const again = open(srv, { address: `/duelo/${code}`, storage: { [STORE + code]: home.token() } });
    await until(() => expect(again.screen()).toContain("Quiz creado · Historia"));
    expect(again.doc.querySelector(".duel-home")!.hasAttribute("data-you")).toBe(true);
    expect(srv.calls.filter((c) => c.path === `/api/duel/rooms/${code}`)).toEqual([]);
    expect(srv.count("POST", `/api/duel/rooms/${code}/join`)).toBe(0);
  });

  it("says plainly that a room is full, unknown or closed, and offers another duel", async () => {
    const srv = server();
    const home = await created(srv);
    await joined(srv, home);
    const cases: Array<[string, string]> = [
      [`/duelo/${home.code()}`, "Este Quiz ya tiene dos jugadores."],
      ["/duelo/NADIE1", "No existe un Quiz con ese código."],
      ["/duelo/%3Cimg%3E", "No existe un Quiz con ese código."],
    ];
    for (const [address, message] of cases) {
      const phone = open(srv, { address });
      await until(() => expect(phone.screen()).toContain(message));
      expect(phone.doc.querySelector('a[href="/duelo"]')!.textContent).toBe("Crear otro Quiz");
      expect(phone.doc.querySelector(".pg-box")).toBeNull();
    }
    srv.world.advance(25 * 60 * 60 * 1000);
    const late = open(srv, { address: `/duelo/${home.code()}` });
    await until(() => expect(late.screen()).toContain("Esta sala ya se cerró."));
  });

  it("forgets a seat that is no longer good and says so", async () => {
    const srv = server();
    const home = await created(srv);
    const code = home.code();
    const stale = open(srv, { address: `/duelo/${code}`, storage: { [STORE + code]: "un-asiento-inventado" } });
    await until(() => expect(stale.screen()).toContain("Tu lugar en este Quiz ya no es válido."));
    expect(stale.win.localStorage.getItem(STORE + code)).toBeNull();
    expect(stale.doc.querySelector('a[href="/duelo"]')).not.toBeNull();

    srv.world.advance(25 * 60 * 60 * 1000);
    home.look();
    await until(() => expect(home.screen()).toContain("Esta sala ya se cerró."));
    expect(home.win.localStorage.getItem(STORE + code)).toBeNull();
    const reads = srv.count("GET", "/api/duel/room");
    home.look();
    await settle();
    expect(srv.count("GET", "/api/duel/room")).toBe(reads); // nothing left to ask about
  });

  it("keeps trying while there is no connection", async () => {
    const srv = server();
    const home = await created(srv);
    srv.network.down = true;
    const away = open(srv, { address: `/duelo/${home.code()}` });
    await until(() => expect(away.text("#offline")).toBe("Sin conexión. Reintentando…"));
    home.look();
    await until(() => expect(home.text("#offline")).toBe("Sin conexión. Reintentando…"));
    srv.network.down = false;
    await until(() => expect(away.screen()).toContain("te retó a un Quiz")); // by itself
    expect(away.doc.querySelector<HTMLElement>("#offline")!.hidden).toBe(true);
    home.look();
    await until(() => expect(home.doc.querySelector<HTMLElement>("#offline")!.hidden).toBe(true));
  });
});

describe("playing", () => {
  it("plays a whole duel on two phones: reveal, sudden death, result and report", async () => {
    const srv = server();
    const { home, away } = await started(srv);

    await question(srv, home, away);
    expect(home.text("#duel-clock")).toMatch(/^0:1[0-5]$/);
    expect(home.screen()).toContain("Pregunta 1 de 5");
    // The picked answer is marked as on the approved screens, not in the side's colour: the home red read as "wrong".
    for (const phone of [home, away]) {
      expect(phone.doc.querySelector(".option-btn-list")!.getAttribute("data-side")).toBeNull();
    }

    // One answer, however many taps.
    const mine = rightOption(home);
    mine.click();
    for (const other of home.optionButtons()) other.click();
    await until(() => expect(home.screen()).toContain("Respuesta enviada. Esperando a Luis…"));
    expect(srv.count("POST", "/api/duel/room/answer")).toBe(1);
    expect(home.optionButtons().every((b) => b.disabled)).toBe(true);
    expect(home.doc.querySelector(".option-btn.selected")!.textContent).toContain("Cierta");
    // Nothing about the rival's answer before the round is over.
    expect(home.screen()).not.toContain("eligió");
    expect(home.doc.querySelector(".is-correct, .is-wrong-selected, .correctness-banner")).toBeNull();

    const picked = wrongOption(away).querySelector("span:last-child")!.childNodes[0].textContent!;
    wrongOption(away).click();
    await until(() => expect(away.text(".correctness-banner")).toBe("Fallaste"));
    expect(away.doc.querySelector(".is-wrong-selected")!.textContent).toContain("tu respuesta, incorrecta");
    home.look();
    await until(() => expect(home.text(".correctness-banner")).toBe("¡Acertaste! +1"));
    expect(home.screen()).toContain(`Luis eligió «${picked}»`);
    expect(home.screen()).toContain("Siguiente pregunta en");
    expect([...home.doc.querySelectorAll(".pts")].map((n) => n.textContent)).toEqual(["1", "0"]);

    // The discreet report: once.
    home.button("Reportar pregunta").click();
    await until(() => expect(home.button("Reportada ✓").disabled).toBe(true));
    home.button("Reportada ✓").click();
    await settle();
    expect(srv.world.repo.reports).toHaveLength(1);

    await playRound(srv, home, away, false, true);
    for (let i = 0; i < 3; i++) await playRound(srv, home, away, true, true);
    expect(home.text(".winner-banner")).toBe("Empate 4 – 4 · Muerte súbita");
    expect(home.screen()).toContain("Gana quien acierte cuando el otro falle.");

    await question(srv, home, away);
    expect(home.screen()).toContain("Pregunta extra 1");
    expect(home.text(".winner-banner")).toBe("Empate 4 – 4 · Muerte súbita");
    expect(home.doc.querySelector(".card")!.classList.contains("card-gold")).toBe(true);

    await playRound(srv, home, away, true, false);
    await until(() => expect(home.text(".winner-banner")).toBe("¡Ganaste 5 – 4!"));
    await until(() => expect(away.text(".winner-banner")).toBe("Ganó Ana 5 – 4"));
    expect(home.doc.querySelector(".duel-home")!.hasAttribute("data-won")).toBe(true);
    expect(home.screen()).toContain("Serie: Ana 1 · Luis 0");
    const rows = [...home.doc.querySelectorAll(".rev")];
    expect(rows).toHaveLength(6);
    expect(rows[0].querySelector("strong")!.textContent).toMatch(/^Cierta \d+$/);
    expect(rows[0].querySelector(".who")!.textContent).toBe("Ana ✓acertóLuis ✗falló");
    expect(rows[5].querySelector(".asked")!.textContent).toMatch(/^Extra: Pregunta ficticia/);
    // The row already reported from this phone stays so.
    expect(rows[0].querySelector("button")!.textContent).toBe("Reportada ✓");
    (rows[1].querySelector("button") as HTMLButtonElement).click();
    await until(() => expect(srv.world.repo.reports).toHaveLength(2));
    expect(home.errors).toEqual([]);
    expect(away.errors).toEqual([]);
  }, 30_000);

  it("counts down against the server's time, not the phone's, and shows when time is up", async () => {
    const srv = server();
    const { home, away } = await started(srv);
    await question(srv, home, away);
    // The server's clock is years away from this machine's: only its own numbers can give this.
    let view = await srv.view(home.token());
    srv.world.advance(view.match.round.closesAt - view.serverNow - 7_000);
    home.look();
    await until(() => expect(home.text("#duel-clock")).toBe("0:07"));
    expect(home.doc.querySelector<HTMLElement>("#duel-fill")!.style.width).toMatch(/^4[5-7]%$/);

    view = await srv.view(home.token());
    srv.world.advance(view.match.round.closesAt - view.serverNow + 300); // inside the network grace
    home.look();
    await until(() => expect(home.screen()).toContain("Se acabó el tiempo."));
    expect(home.text("#duel-clock")).toBe("0:00");
    expect(home.optionButtons().every((b) => b.disabled)).toBe(true);
    expect(away.errors).toEqual([]);
  });

  it("sends an answer again when it does not get through", async () => {
    const srv = server();
    const { home, away } = await started(srv);
    await question(srv, home, away);
    srv.network.failOnce.add("/api/duel/room/answer");
    rightOption(home).click();
    await until(() => expect(home.text("#offline")).toBe("Sin conexión. Reintentando…"));
    expect(home.optionButtons().every((b) => b.disabled)).toBe(true);
    await until(() => expect(home.screen()).toContain("Respuesta enviada"));
    expect(srv.count("POST", "/api/duel/room/answer")).toBe(2);
    expect((await srv.view(home.token())).match.round.yourAnswer).not.toBeNull();
    expect(away.errors).toEqual([]);
  });

  it("keeps the keyboard in the page as screens change", async () => {
    const srv = server();
    const { home, away } = await started(srv);
    await question(srv, home, away);
    expect(home.doc.activeElement!.hasAttribute("data-heading")).toBe(true);
    expect(home.doc.activeElement!.textContent).toBe("Pregunta 1 de 5");
    expect(home.text("#announce")).toMatch(/^Pregunta 1 de 5\. Pregunta ficticia/);
    const option = rightOption(home);
    option.focus();
    option.click();
    await until(() => expect(home.screen()).toContain("Respuesta enviada"));
    expect(home.doc.activeElement!.hasAttribute("data-heading")).toBe(true);
    expect(away.errors).toEqual([]);
  });
});

describe("rematch", () => {
  it("needs both; a new category withdraws the rival's request until the rival accepts it", async () => {
    const srv = server();
    const { home, away } = await finished(srv);
    await until(() => expect(away.screen()).toContain("Ganó Ana 5 – 0"));
    expect(away.buttons().map((b) => b.textContent)).not.toContain("Cambiar categoría"); // only the creator

    away.button("Revancha con preguntas nuevas").click();
    await until(() => expect(away.screen()).toContain("Revancha pedida. Esperando a Ana…"));
    home.look();
    await until(() => expect(home.screen()).toContain("Luis quiere la revancha."));

    home.button("Cambiar categoría").click();
    await until(() => expect(home.doc.querySelectorAll(".cats button")).toHaveLength(4));
    home.button("Ciencia").click();
    home.button("Pedir revancha en esa categoría").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida en «Ciencia». Esperando a Luis…"));
    expect((await srv.view(home.token())).status).toBe("FINISHED");

    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha en «Ciencia»."));
    away.button("Aceptar revancha en «Ciencia»").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    expect(away.text("h2")).toBe("Ciencia");
    home.look();
    await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());
    expect((await srv.view(home.token())).match).toMatchObject({ number: 2, category: { key: "ciencia" } });
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("does not let a screen that still shows the old category agree to the new one", async () => {
    const srv = server();
    const { home, away } = await finished(srv);
    await until(() => expect(away.screen()).toContain("Ganó Ana"));
    home.button("Cambiar categoría").click();
    await until(() => expect(home.doc.querySelectorAll(".cats button")).toHaveLength(4));
    home.button("Ciencia").click();
    home.button("Pedir revancha en esa categoría").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida en «Ciencia»"));

    away.button("Revancha con preguntas nuevas").click(); // this phone has not looked yet
    await until(() => expect(away.text("#status-banner")).toBe("La categoría cambió. Mirá la nueva y decidí."));
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha en «Ciencia»."));
    expect((await srv.view(home.token())).match.number).toBe(1);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Names, questions and options are text, never markup.
// ---------------------------------------------------------------------------

const HOSTILE_NAMES: [string, string] = ["<img src=x onerror=window.__xss=1>", '"><b id=duelB>x</b><svg onload=1>'];
const HOSTILE_BANK = Array.from({ length: 12 }, (_, i) => ({
  category: "historia",
  prompt: `<img src=x onerror="window.__xss=3"> ¿Pregunta ${i}? &amp; </div><script>window.__xss=4</script>`,
  options: [
    `Cierta <img src=x onerror=window.__xss=5> ${i}`,
    `</button><img src=x onerror=window.__xss=6> ${i}`,
    `<svg onload=window.__xss=7></svg> & <3 ${i}`,
    `" onmouseover="window.__xss=8 ${i}`,
  ],
  correctIndex: 0,
}));

/** Everything in the page that could only have come out of somebody's text. */
function smuggled(doc: Document): string[] {
  const own = new Set(["/urbano-mark.svg", "/duel-mark.svg"]);
  const found: string[] = [];
  for (const node of doc.body.querySelectorAll("*")) {
    const tag = node.tagName.toLowerCase();
    if (tag === "img" && own.has(node.getAttribute("src") ?? "")) continue;
    // The room's own QR is the one drawing the page makes; its attributes are still looked at below.
    const qr = node.matches(".rs-invite > svg.rs-qr");
    if ((!qr && ["img", "svg", "iframe"].includes(tag)) || node.id === "duelB" || (tag === "script" && node.closest("#screen"))) found.push(tag);
    for (const attribute of node.attributes) if (attribute.name.startsWith("on")) found.push(`${tag}[${attribute.name}]`);
  }
  return found;
}

/** Walks the screens that show somebody's text, checking each, and returns what was found where. */
async function walkWithHostileText(script: string) {
  const srv = server({ bank: HOSTILE_BANK });
  const found: Record<string, string[]> = {};
  const check = (where: string, ...phones: Phone[]) => {
    found[where] = phones.flatMap((phone) => [...smuggled(phone.doc), ...(phone.win.__xss ? ["a script ran"] : [])]);
  };

  const home = open(srv, { script });
  await until(() => expect(home.screen()).toContain("Jugás como"));
  home.type(HOSTILE_NAMES[0]);
  home.button("Historia").click();
  home.button("Crear Quiz").click();
  await until(() => expect(home.screen()).toContain("Quiz creado"));
  check("waiting", home);

  const away = open(srv, { address: `/duelo/${home.code()}`, script });
  await until(() => expect(away.screen()).toContain("Jugás como"));
  check("challenge", away);
  const challengeTitle = away.text("h2");
  away.type(HOSTILE_NAMES[1]);
  away.button("Aceptar el reto").click();
  await until(() => expect(away.screen()).toContain("Gana quien más acierte"));
  home.look();
  await until(() => expect(home.screen()).toContain("Gana quien más acierte"));
  away.button("¡Vamos!").click();
  await until(() => expect(away.screen()).toContain("Esperando a"));
  home.look();
  await until(() => expect(home.screen()).toContain("ya confirmó"));
  check("confirm", home, away);
  home.button("¡Vamos!").click();
  await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());

  await question(srv, home, away);
  check("question", home, away);
  const shown = {
    names: [...home.doc.querySelectorAll(".duel-side .name")].map((n) => n.textContent),
    prompt: home.doc.querySelector(".prompt-text")!.textContent,
    options: home.optionButtons().map((b) => b.querySelector("span:last-child")!.textContent),
    challengeTitle,
  };
  // Dispatching events on everything runs any handler that survived into the page.
  for (const node of home.doc.querySelectorAll("#screen *")) {
    for (const name of ["error", "load", "mouseover", "focus"]) node.dispatchEvent(new home.win.Event(name));
  }
  check("question after events", home);

  await playRound(srv, home, away, true, false);
  check("reveal", home, away);
  const rivalChose = home.screen();
  for (let i = 0; i < 4; i++) await playRound(srv, home, away, true, false);
  await until(() => expect(away.doc.querySelector(".rev")).not.toBeNull());
  check("result", home, away);
  away.button("Revancha con preguntas nuevas").click();
  await until(() => expect(away.screen()).toContain("Revancha pedida"));
  home.look();
  await until(() => expect(home.screen()).toContain("quiere la revancha"));
  check("rematch", home, away);

  return { found, shown, rivalChose, result: home.screen() };
}

describe("text from people is text", () => {
  it("shows hostile names, questions and options letter by letter on every screen", async () => {
    const { found, shown, rivalChose, result } = await walkWithHostileText(SCRIPT);
    expect(Object.keys(found)).toEqual([
      "waiting", "challenge", "confirm", "question", "question after events", "reveal", "result", "rematch",
    ]);
    for (const [where, elements] of Object.entries(found)) expect(elements, where).toEqual([]);
    expect(shown.names).toEqual(HOSTILE_NAMES);
    expect(shown.challengeTitle).toBe(`${HOSTILE_NAMES[0]} te retó a un Quiz`);
    expect(HOSTILE_BANK.map((q) => q.prompt)).toContain(shown.prompt);
    const asked = HOSTILE_BANK.find((q) => q.prompt === shown.prompt)!;
    expect([...shown.options].sort()).toEqual([...asked.options].sort());
    expect(rivalChose).toContain(`${HOSTILE_NAMES[1]} eligió «`);
    expect(result).toContain(`Serie: ${HOSTILE_NAMES[0]} 1 · ${HOSTILE_NAMES[1]} 0`);
  }, 30_000);

  it("negative control: the same walk catches a page that parses that text as HTML", async () => {
    const asText = "else node.appendChild(doc.createTextNode(String(child)));";
    expect(SCRIPT).toContain(asText);
    const unsafe = SCRIPT.replace(asText, 'else node.insertAdjacentHTML("beforeend", String(child));');
    const srv = server({ bank: HOSTILE_BANK });
    const home = open(srv, { script: unsafe });
    await until(() => expect(home.screen()).toContain("Jugás como"));
    home.type(HOSTILE_NAMES[0]);
    home.button("Historia").click();
    home.button("Crear Quiz").click();
    await until(() => expect(home.screen()).toContain("Quiz creado"));
    expect(smuggled(home.doc)).toContain("img");
  });

  it("has one way of putting text in the page, and none that parses it", () => {
    expect(SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|srcdoc|\beval\(|new Function/);
    expect(PAGE).not.toMatch(/\son[a-z]+=/i);
  });
});

// ---------------------------------------------------------------------------
// Arithmetic rounds (Matemáticas): the same duel, answered by typing a number.
// ---------------------------------------------------------------------------

const numberField = (phone: Phone) => phone.doc.querySelector<HTMLInputElement>("#duel-number")!;
/** The operation on screen, as people read it: the visible one, not the text for screen readers. */
const operation = (phone: Phone) => phone.text("[data-prompt]");
const rightNumber = (phone: Phone) => evaluateStatement(operation(phone));
const errorLine = (phone: Phone) => phone.text("#duel-number-error");

function typeNumber(phone: Phone, value: string) {
  const input = numberField(phone);
  input.value = value;
  input.dispatchEvent(new phone.win.Event("input"));
}
function sendNumber(phone: Phone) {
  phone.button("Enviar respuesta").click();
}

/** Lets the pause or countdown go by, until both phones show the operation and its field. */
async function mathQuestion(srv: Server, home: Phone, away: Phone) {
  srv.world.advance(5_000);
  home.look();
  away.look();
  await until(() => {
    for (const phone of [home, away]) {
      expect(phone.doc.querySelector("#duel-clock")).not.toBeNull();
      expect(numberField(phone)).not.toBeNull();
    }
  });
}

/** Both phones write: `right` ones the right number, otherwise the right number plus one. The round resolves. */
async function playMathRound(srv: Server, home: Phone, away: Phone, homeRight: boolean, awayRight: boolean) {
  await mathQuestion(srv, home, away);
  const right = rightNumber(home);
  typeNumber(home, String(homeRight ? right : right + 1));
  sendNumber(home);
  await until(() => expect(home.screen()).toContain("Respuesta enviada"));
  typeNumber(away, String(awayRight ? right : right + 1));
  sendNumber(away);
  await until(() => expect(away.doc.querySelector("#duel-clock")).toBeNull());
  home.look();
  await until(() => expect(home.doc.querySelector("#duel-clock")).toBeNull());
}

describe("arithmetic rounds (Matemáticas)", () => {
  it("is offered, and starts without a question of the bank behind it", async () => {
    const srv = server({ bank: [] });
    const phone = open(srv);
    await until(() => expect(phone.screen()).toContain("Jugás como"));
    expect([...phone.doc.querySelectorAll(".cats button")].map((b) => b.textContent)).toEqual(["Matemáticas"]);
    expect(phone.errors).toEqual([]);
  });

  it("asks for a number: the field, its label, the operation, no options and nothing to report", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Matemáticas");
    expect(home.text("h2")).toBe("Matemáticas");
    await mathQuestion(srv, home, away);

    expect(home.screen()).toContain("Pregunta 1 de 5");
    expect(operation(home)).toMatch(/^[\d²³ +−×÷]+$/);
    const input = numberField(home);
    expect(input.getAttribute("inputmode")).toBe("numeric");
    expect(input.getAttribute("type")).toBe("text");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(home.doc.querySelector('label[for="duel-number"]')!.textContent).toBe("Tu respuesta");
    // The label and the operation are what a screen reader hears with the field: the operation in words.
    expect(input.getAttribute("aria-describedby")).toBe("duel-prompt duel-number-error");
    expect(home.doc.querySelector("#duel-prompt .sr-only")!.textContent).toMatch(/\b(por|entre|menos|más|al cuadrado|al cubo)\b|^\d+$/);
    expect(home.doc.querySelector("#duel-prompt [aria-hidden]")!.textContent).toBe(operation(home));
    expect(home.doc.querySelector('#screen [role="timer"]')).not.toBeNull();
    expect(home.optionButtons()).toHaveLength(0);
    expect(home.doc.querySelector(".report-btn")).toBeNull();
    // It opens with the field ready, and says what was asked.
    expect(home.doc.activeElement).toBe(input);
    expect(home.text("#announce")).toMatch(/^Pregunta 1 de 5\. Calculá: /);
    expect(home.errors).toEqual([]);
  });

  it("plays a whole arithmetic duel on two phones: reveal, sudden death, result", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Matemáticas");
    await mathQuestion(srv, home, away);

    const right = rightNumber(home);
    expect(rightNumber(away)).toBe(right);
    typeNumber(home, `  ${right}  `);
    const send = home.button("Enviar respuesta");
    send.click();
    send.click(); // the form is gone with the first tap: the second finds nothing to send
    await until(() => expect(home.screen()).toContain("Respuesta enviada. Esperando a Luis…"));
    expect(srv.count("POST", "/api/duel/room/answer")).toBe(1);
    expect(srv.calls.find((c) => c.path === "/api/duel/room/answer")!.body).toEqual({ roundId: expect.any(String), answer: right });
    expect(typeof srv.calls.find((c) => c.path === "/api/duel/room/answer")!.body.answer).toBe("number");
    expect(home.doc.querySelector("#duel-number")).toBeNull();
    expect(home.text(".number-sent")).toBe(`Tu respuesta ${right}`);
    // Nothing about the rival, nor what is right, before the round is over.
    expect(home.screen()).not.toContain("Respuesta correcta");
    expect(home.doc.querySelector(".number-board, .correctness-banner")).toBeNull();

    typeNumber(away, String(right + 1));
    sendNumber(away);
    await until(() => expect(away.text(".correctness-banner")).toBe("Fallaste"));
    home.look();
    await until(() => expect(home.text(".correctness-banner")).toBe("¡Acertaste! +1"));

    // The reveal: the right number and what each one wrote, with a mark that is not only color.
    for (const [phone, mine, theirs, who] of [
      [home, right, right + 1, "Luis"],
      [away, right + 1, right, "Ana"],
    ] as const) {
      const rows = [...phone.doc.querySelectorAll(".number-board li")].map((li) => li.textContent!.replace(/\s+/g, " ").trim());
      expect(rows, phone.screen()).toEqual([
        `Respuesta correcta ${right}`,
        `Vos ${mine} (${mine === right ? "correcta" : "incorrecta"})`,
        `${who} ${theirs} (${theirs === right ? "correcta" : "incorrecta"})`,
      ]);
      expect(phone.doc.querySelector(".report-btn, .report-row")).toBeNull();
      expect(phone.doc.querySelector(".option-btn")).toBeNull();
    }
    expect(home.text("#announce")).toBe(`Acertaste. La respuesta era ${right}.`);
    expect([...home.doc.querySelectorAll(".pts")].map((n) => n.textContent)).toEqual(["1", "0"]);

    // Four more, all right: 5 - 4 for Ana after the five, so make it a tie first.
    await playMathRound(srv, home, away, false, true);
    for (let i = 0; i < 3; i++) await playMathRound(srv, home, away, true, true);
    expect(home.text(".winner-banner")).toBe("Empate 4 – 4 · Muerte súbita");

    await mathQuestion(srv, home, away);
    expect(home.screen()).toContain("Pregunta extra 1");
    expect(home.doc.querySelector(".card")!.classList.contains("card-gold")).toBe(true);
    expect(operation(home)).toMatch(/^\d+ [×+−÷] \d+( − \d+)?$|^\d+ × \d+ − \d+$/);
    expect(home.text("#announce")).toMatch(/^Pregunta extra 1\. Calculá: /);
    // Silence is a miss: the rival writes nothing and the time runs out.
    typeNumber(home, String(rightNumber(home)));
    sendNumber(home);
    await until(() => expect(home.screen()).toContain("Respuesta enviada"));
    const closes = (await srv.view(home.token())).match.round.closesAt - (await srv.view(home.token())).serverNow;
    srv.world.advance(closes + 1_500);
    home.look();
    away.look();
    await until(() => expect(home.text(".winner-banner")).toBe("¡Ganaste 5 – 4!"));
    await until(() => expect(away.text(".winner-banner")).toBe("Ganó Ana 5 – 4"));

    const rows = [...home.doc.querySelectorAll(".rev")];
    expect(rows).toHaveLength(6);
    expect(rows[0].querySelector("strong")!.textContent).toMatch(/^= \d+$/);
    expect(rows[0].querySelector(".who")!.textContent).toBe("Ana ✓acertóLuis ✗falló");
    expect(rows[5].querySelector(".asked")!.textContent).toMatch(/^Extra: /);
    expect(rows[5].querySelector(".who")!.textContent).toBe("Ana ✓acertóLuis ✗no respondió");
    expect(home.doc.querySelector(".rev button, .report-btn")).toBeNull();
    expect(home.errors).toEqual([]);
    expect(away.errors).toEqual([]);
  }, 60_000);

  it.each([
    ["nothing", "", "Escribí un número para responder."],
    ["only spaces", "   ", "Escribí un número para responder."],
    ["letters", "abc", "Escribí solo cifras, por ejemplo 84."],
    ["digits and letters", "8a4", "Escribí solo cifras, por ejemplo 84."],
    ["a sign alone", "-", "Escribí solo cifras, por ejemplo 84."],
    ["a plus sign", "+5", "Escribí solo cifras, por ejemplo 84."],
    ["digits apart", "12 34", "Escribí solo cifras, por ejemplo 84."],
    ["two signs", "--5", "Escribí solo cifras, por ejemplo 84."],
    ["an exponent", "1e5", "Escribí solo cifras, por ejemplo 84."],
    ["an operation", "7*13", "Escribí solo cifras, por ejemplo 84."],
    ["a decimal point", "1.5", "Solo se aceptan números enteros, sin decimales."],
    ["a decimal comma", "1,5", "Solo se aceptan números enteros, sin decimales."],
    ["a trailing point", "5.", "Solo se aceptan números enteros, sin decimales."],
    ["a leading point", ".5", "Solo se aceptan números enteros, sin decimales."],
    ["a negative decimal", "-0.5", "Solo se aceptan números enteros, sin decimales."],
    ["one more than fits", "2147483648", "Ese número es demasiado grande. Escribí uno más cercano a cero."],
    ["a huge number", "99999999999999999999", "Ese número es demasiado grande. Escribí uno más cercano a cero."],
    ["a huge number with zeros before", "00000000009999999999", "Ese número es demasiado grande. Escribí uno más cercano a cero."],
    ["one less than fits", "-2147483649", "Ese número es demasiado pequeño. Escribí uno más cercano a cero."],
    ["a huge negative", "-99999999999", "Ese número es demasiado pequeño. Escribí uno más cercano a cero."],
    ["a huge negative with the typographic minus", "−99999999999", "Ese número es demasiado pequeño. Escribí uno más cercano a cero."],
  ])("explains %s and sends nothing", async (_, typed, message) => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Matemáticas");
    await mathQuestion(srv, home, away);
    typeNumber(home, typed);
    sendNumber(home);
    await settle();
    expect(errorLine(home)).toBe(message);
    expect(home.doc.querySelector<HTMLElement>("#duel-number-error")!.hidden).toBe(false);
    expect(numberField(home).getAttribute("aria-invalid")).toBe("true");
    expect(home.doc.activeElement).toBe(numberField(home));
    expect(numberField(home).value).toBe(typed); // what was written stays, to be fixed
    expect(srv.count("POST", "/api/duel/room/answer")).toBe(0);
    expect((await srv.view(home.token())).match.round.yourAnswer).toBeNull();

    // Writing again takes the message away.
    typeNumber(home, "84");
    expect(errorLine(home)).toBe("");
    expect(home.doc.querySelector<HTMLElement>("#duel-number-error")!.hidden).toBe(true);
    expect(numberField(home).hasAttribute("aria-invalid")).toBe(false);
    expect(home.errors).toEqual([]);
  });

  it("takes whole numbers of 32 bits as they are: signs, zeros before and the very limits", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Matemáticas");
    const sent = () => srv.calls.filter((c) => c.path === "/api/duel/room/answer").map((c) => c.body.answer);

    await mathQuestion(srv, home, away);
    typeNumber(home, "-5");
    sendNumber(home);
    typeNumber(away, "0007");
    sendNumber(away);
    await until(() => expect(away.doc.querySelector("#duel-clock")).toBeNull());
    expect(sent()).toEqual([-5, 7]);

    home.look();
    await until(() => expect(home.doc.querySelector("#duel-clock")).toBeNull());
    await mathQuestion(srv, home, away);
    typeNumber(home, "2147483647");
    sendNumber(home);
    typeNumber(away, "−2147483648");
    sendNumber(away);
    await until(() => expect(away.doc.querySelector("#duel-clock")).toBeNull());
    expect(sent()).toEqual([-5, 7, 2147483647, -2147483648]);
    home.look();
    await until(() => expect(home.screen()).toContain("2147483647"));
    expect(home.text(".number-board")).toContain("-2147483648");
    expect(home.errors).toEqual([]);
  }, 30_000);

  it("keeps what is typed when the screen is rebuilt, and closes the field when time is up", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Matemáticas");
    await mathQuestion(srv, home, away);
    typeNumber(home, "12");
    const before = numberField(home);

    const view = await srv.view(home.token());
    srv.world.advance(view.match.round.closesAt - view.serverNow + 300); // inside the network grace
    home.look();
    await until(() => expect(home.screen()).toContain("Se acabó el tiempo."));
    const after = numberField(home);
    expect(after).not.toBe(before); // rebuilt...
    expect(after.value).toBe("12"); // ...around what was typed
    expect(after.disabled).toBe(true);
    expect(home.button("Enviar respuesta").disabled).toBe(true);
    expect(srv.count("POST", "/api/duel/room/answer")).toBe(0);
    expect(home.errors).toEqual([]);
  });

  it("sends the number again when it does not get through, and shows it meanwhile", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Matemáticas");
    await mathQuestion(srv, home, away);
    const right = rightNumber(home);
    srv.network.failOnce.add("/api/duel/room/answer");
    typeNumber(home, String(right));
    sendNumber(home);
    await until(() => expect(home.text("#offline")).toBe("Sin conexión. Reintentando…"));
    expect(home.text(".number-sent")).toBe(`Tu respuesta ${right}`);
    await until(() => expect(home.screen()).toContain("Respuesta enviada"));
    expect(srv.count("POST", "/api/duel/room/answer")).toBe(2);
    expect((await srv.view(home.token())).match.round.yourAnswer).toBe(right);
    expect(away.errors).toEqual([]);
  });

  it("goes between the arithmetic and the questions through a rematch, in both directions", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Matemáticas");
    for (let i = 0; i < 5; i++) await playMathRound(srv, home, away, true, false);
    await until(() => expect(away.screen()).toContain("Ganó Ana 5 – 0"));
    expect(home.doc.querySelector(".rev button")).toBeNull();

    // Arithmetic -> the mix.
    away.button("Revancha con preguntas nuevas").click();
    await until(() => expect(away.screen()).toContain("Revancha pedida. Esperando a Ana…"));
    home.look();
    await until(() => expect(home.screen()).toContain("Luis quiere la revancha."));
    home.button("Cambiar categoría").click();
    await until(() => expect(home.doc.querySelectorAll(".cats button")).toHaveLength(4));
    home.button("Sorprendeme").click();
    home.button("Pedir revancha en esa categoría").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida en «Sorprendeme». Esperando a Luis…"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha en «Sorprendeme»."));
    away.button("Aceptar revancha en «Sorprendeme»").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    home.look();
    await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());
    await question(srv, home, away);
    expect(home.doc.querySelector("#duel-number")).toBeNull();
    expect(home.optionButtons()).toHaveLength(4);
    expect(home.doc.querySelector(".report-btn")).toBeNull(); // nothing is reported before the reveal, as ever

    // The mix -> arithmetic.
    for (let i = 0; i < 5; i++) await playRound(srv, home, away, true, false);
    await until(() => expect(away.screen()).toContain("Ganó Ana"));
    away.button("Revancha con preguntas nuevas").click();
    await until(() => expect(away.screen()).toContain("Revancha pedida"));
    home.look();
    await until(() => expect(home.screen()).toContain("Luis quiere la revancha."));
    home.button("Cambiar categoría").click();
    await until(() => expect(home.doc.querySelectorAll(".cats button")).toHaveLength(4));
    home.button("Matemáticas").click();
    home.button("Pedir revancha en esa categoría").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida en «Matemáticas». Esperando a Luis…"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha en «Matemáticas»."));
    away.button("Aceptar revancha en «Matemáticas»").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    home.look();
    await mathQuestion(srv, home, away);
    expect(home.optionButtons()).toHaveLength(0);
    expect((await srv.view(home.token())).match).toMatchObject({ number: 3, category: { key: "matematicas" } });
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 60_000);

  it("shows a name that looks like markup as text on the reveal", async () => {
    const srv = server();
    const { home, away } = await started(srv, HOSTILE_NAMES, {}, "Matemáticas");
    await playMathRound(srv, home, away, true, false);
    expect([...home.doc.querySelectorAll(".number-row .label")].map((n) => n.textContent)).toEqual([
      "Respuesta correcta",
      "Vos",
      HOSTILE_NAMES[1],
    ]);
    expect(smuggled(home.doc)).toEqual([]);
    expect(smuggled(away.doc)).toEqual([]);
    expect((home.win as any).__xss).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// How many questions, and which category.
// ---------------------------------------------------------------------------

/** Every bank category the screen knows, each with just enough questions to be offered. */
const EVERY_BANK = [
  "refranes", "cultura_general", "honduras", "futbol", "otros_deportes", "historia", "geografia", "banderas",
  "ciencia", "animales", "cine_tv", "musica", "videojuegos", "comida", "tecnologia",
].flatMap((category) => fictitiousQuestions(category, 10));

const radios = (phone: Phone, group: string) => [...phone.doc.querySelectorAll<HTMLButtonElement>(`${group} [role="radio"]`)];
const checked = (phone: Phone, group: string) =>
  radios(phone, group).filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
const tabStops = (phone: Phone, group: string) =>
  radios(phone, group).filter((r) => r.getAttribute("tabindex") === "0").map((r) => r.textContent);
/** A key pressed on whatever has the focus. */
function press(phone: Phone, key: string) {
  const event = new phone.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  phone.doc.activeElement!.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("choosing how many questions and which category", () => {
  it("offers 5 (chosen), 10, 15 or 20 on the same screen as the categories", async () => {
    const srv = server();
    const phone = open(srv);
    await until(() => expect(phone.screen()).toContain("Jugás como"));
    expect(radios(phone, ".counts").map((r) => r.textContent)).toEqual(["5", "10", "15", "20"]);
    expect(checked(phone, ".counts")).toEqual(["5"]);
    expect(phone.doc.querySelector(".counts")!.getAttribute("role")).toBe("radiogroup");
    expect(phone.doc.querySelector(".counts")!.getAttribute("aria-label")).toBe("Cuántas preguntas");
    expect(phone.doc.querySelector(".cats")!.getAttribute("role")).toBe("radiogroup");

    phone.type("Ana");
    phone.button("20").click();
    expect(checked(phone, ".counts")).toEqual(["20"]);
    phone.button("Crear Quiz").click();
    await until(() => expect(phone.screen()).toContain("Quiz creado"));
    expect(srv.calls.find((c) => c.method === "POST" && c.path === "/api/duel/rooms")!.body).toEqual({
      category: "sorprendeme",
      questionCount: 20,
    });
    expect((await srv.view(phone.token())).questionCount).toBe(20);
    expect(phone.screen()).toContain("20 preguntas"); // the waiting room says it in words
  }, 30_000);

  it("holds arithmetic too: the Matemáticas category creates an arithmetic duel", async () => {
    const srv = server();
    const phone = open(srv);
    await until(() => expect(phone.screen()).toContain("Jugás como"));

    phone.type("Ana");
    phone.button("Matemáticas").click();
    phone.button("10").click();
    phone.button("Crear Quiz").click();
    await until(() => expect(phone.screen()).toContain("Quiz creado · Matemáticas"));
    expect(srv.calls.find((c) => c.method === "POST" && c.path === "/api/duel/rooms")!.body).toEqual({
      category: "matematicas",
      questionCount: 10,
    });
  }, 30_000);

  it("is where the hosted Duel's old address goes (ADR-040)", async () => {
    expect(await nextConfig.redirects!()).toContainEqual({
      source: "/host.html",
      has: [{ type: "query", key: "experience", value: "duel" }],
      destination: "/duelo",
      permanent: false,
    });
  });

  it("marks the chosen tile over the site's own ghost-button style", async () => {
    // These tests load no CSS, so the choice was registered and could not be seen (2026-12-28). This holds the two
    // things that make it show: the tiles are ghost buttons, and the chosen rule names that class to outweigh the site's.
    const phone = open(server());
    await until(() => expect(phone.screen()).toContain("Jugás como"));
    for (const group of ["counts", "cats"]) {
      expect(phone.doc.querySelector(`.${group} [role="radio"]`)!.classList.contains("btn-ghost")).toBe(true);
      expect(read("public/duelo.css")).toContain(`.${group} button.btn-ghost[aria-checked="true"]`);
    }
  });

  it("lists all seventeen categories, each group one tab stop that the arrows move and choose", async () => {
    const srv = server({ bank: EVERY_BANK });
    const phone = open(srv);
    await until(() => expect(phone.screen()).toContain("Jugás como"));
    expect(radios(phone, ".cats")).toHaveLength(17);
    expect(radios(phone, ".cats").map((r) => r.textContent)).toContain("Banderas");
    expect(radios(phone, ".cats").map((r) => r.textContent)).toContain("Cine y series");
    expect(phone.screen()).not.toContain("Logos");
    for (const group of [".counts", ".cats"]) {
      expect(tabStops(phone, group)).toEqual(checked(phone, group));
      expect(radios(phone, group).filter((r) => r.getAttribute("tabindex") === "-1")).toHaveLength(radios(phone, group).length - 1);
    }
    // The button that creates is held at the foot of the form, after both groups.
    const form = phone.doc.querySelector('form[data-form="create"]')!;
    expect(form.lastElementChild!.className).toBe("foot");
    expect(form.lastElementChild!.textContent).toBe("Crear Quiz");

    radios(phone, ".counts")[0].focus();
    expect(press(phone, "ArrowRight")).toBe(true);
    expect(checked(phone, ".counts")).toEqual(["10"]);
    expect(phone.doc.activeElement!.textContent).toBe("10");
    press(phone, "ArrowDown");
    expect(checked(phone, ".counts")).toEqual(["15"]);
    press(phone, "End");
    press(phone, "ArrowRight"); // around to the first
    expect(checked(phone, ".counts")).toEqual(["5"]);
    press(phone, "ArrowLeft"); // and back around
    expect(checked(phone, ".counts")).toEqual(["20"]);
    expect(tabStops(phone, ".counts")).toEqual(["20"]);
    press(phone, "ArrowUp");
    press(phone, "ArrowUp");
    expect(checked(phone, ".counts")).toEqual(["10"]);

    radios(phone, ".cats")[0].focus();
    press(phone, "End");
    expect(checked(phone, ".cats")).toEqual(["Tecnología"]);
    expect(tabStops(phone, ".cats")).toEqual(["Tecnología"]);
    press(phone, "ArrowRight");
    expect(checked(phone, ".cats")).toEqual(["Sorprendeme"]);
    press(phone, "ArrowUp");
    press(phone, "Home");
    press(phone, "ArrowDown");
    expect(checked(phone, ".cats")).toEqual(["Matemáticas"]);
    expect(phone.doc.activeElement!.textContent).toBe("Matemáticas");
    expect(press(phone, "Tab")).toBe(false); // the Tab key is left to the browser

    phone.type("Ana");
    phone.button("Crear Quiz").click();
    await until(() => expect(phone.screen()).toContain("Quiz creado · Matemáticas"));
    expect(srv.calls.find((c) => c.method === "POST" && c.path === "/api/duel/rooms")!.body).toEqual({
      category: "matematicas",
      questionCount: 10,
    });
    expect(phone.errors).toEqual([]);
  }, 30_000);

  it("plays ten questions then sudden death: the rival sees the number first, and the rematch keeps it", async () => {
    const srv = server();
    const home = await created(srv, "Ana", "Historia", { count: 10 });
    expect(home.screen()).toContain("10 preguntas"); // the waiting room

    const away = open(srv, { address: `/duelo/${home.code()}` });
    await until(() => expect(away.screen()).toContain("te retó a un Quiz"));
    expect(away.screen()).toContain("10 preguntas");
    away.type("Luis");
    away.button("Aceptar el reto").click();
    await until(() => expect(away.screen()).toContain("Gana quien más acierte de las 10."));
    home.look();
    await until(() => expect(home.screen()).toContain("Gana quien más acierte de las 10."));
    home.button("¡Vamos!").click();
    away.button("¡Vamos!").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    home.look();
    await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());

    for (let i = 0; i < 10; i++) {
      await question(srv, home, away);
      expect(home.screen()).toContain(`Pregunta ${i + 1} de 10`);
      await playRound(srv, home, away, true, true);
    }
    await question(srv, home, away);
    expect(home.screen()).toContain("Pregunta extra 1");
    expect(home.text("#announce")).toMatch(/^Pregunta extra 1\. /);
    await playRound(srv, home, away, true, false);
    await until(() => expect(away.screen()).toContain("Ganó Ana 11 – 10"));
    expect(home.doc.querySelectorAll(".rev")).toHaveLength(11);

    home.button("Revancha con preguntas nuevas").click();
    await until(() => expect(home.screen()).toContain("Revancha pedida"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana quiere la revancha."));
    away.button("Revancha con preguntas nuevas").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    home.look();
    await question(srv, home, away);
    expect(home.screen()).toContain("Pregunta 1 de 10");
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Questions with a picture.
// ---------------------------------------------------------------------------

const pictures = (phone: Phone, selector = "#screen img:not(.duel-mark)") =>
  [...phone.doc.querySelectorAll<HTMLImageElement>(selector)];
const fails = (phone: Phone, image: Element) => image.dispatchEvent(new phone.win.Event("error"));

describe("questions with a picture", () => {
  const flags = () => server({ bank: fictitiousImageQuestions("banderas", 10) });
  /** The number in the picture's name is the number of its right option. */
  const numberOf = (image: HTMLImageElement) => Number(/figura(\d{4})\.svg$/.exec(image.getAttribute("src")!)![1]);

  it("shows the picture with its question and never before, then in the recap of every round", async () => {
    const srv = flags();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Banderas");
    // Counting down: no picture, no address of one anywhere in the page.
    expect(pictures(home)).toEqual([]);
    expect(home.doc.documentElement.outerHTML).not.toContain("/duel/img/");

    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      await question(srv, home, away);
      const [image, ...more] = pictures(home);
      expect(more).toEqual([]);
      expect(image.getAttribute("src")).toMatch(/^\/duel\/img\/figura\d{4}\.svg$/);
      expect(image.getAttribute("alt")).toBe("Imagen de la pregunta");
      expect(image.parentElement!.className).toBe("q-image");
      expect(rightOption(home).textContent).toContain(`Cierta ${numberOf(image)}`);
      expect(pictures(away)[0].getAttribute("src")).toBe(image.getAttribute("src"));
      seen.push(image.getAttribute("src")!);
      await playRound(srv, home, away, true, false);
      // The correction keeps the picture; the next question's is not there yet.
      if (i < 4) {
        await until(() => expect(home.screen()).toContain("Siguiente pregunta"));
        expect(pictures(home).map((p) => p.getAttribute("src"))).toEqual([seen[i]]);
      }
    }
    await until(() => expect(home.screen()).toContain("¡Ganaste 5 – 0!"));
    const thumbs = pictures(home, ".rev .q-thumb img");
    expect(thumbs.map((t) => t.getAttribute("src"))).toEqual(seen);
    expect(new Set(seen).size).toBe(5);
    expect(thumbs.every((t) => t.getAttribute("alt") === "Imagen de la pregunta")).toBe(true);
    expect(home.doc.querySelectorAll(".rev")).toHaveLength(5);

    // One thumbnail that does not load says so, and the rest of the recap stands.
    fails(home, thumbs[0]);
    expect(home.doc.querySelector(".rev .q-thumb")!.textContent).toBe("Sin imagen");
    expect(pictures(home, ".rev .q-thumb img")).toHaveLength(4);
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 60_000);

  it("says so when a picture does not load, and the question can still be answered", async () => {
    const srv = flags();
    const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Banderas");
    await question(srv, home, away);
    fails(home, pictures(home)[0]);
    expect(pictures(home)).toEqual([]);
    expect(home.text(".q-image.is-missing")).toBe("No se pudo cargar la imagen.");
    expect(home.doc.querySelector('.q-image [role="status"]')).not.toBeNull();
    expect(home.optionButtons().every((b) => !b.disabled)).toBe(true);
    rightOption(home).click();
    await until(() => expect(home.screen()).toContain("Respuesta enviada"));
    // The screen was built again: the picture is asked for once more.
    expect(pictures(home)).toHaveLength(1);
    expect((await srv.view(home.token())).match.round.yourAnswer).not.toBeNull();
    expect(home.errors).toEqual([]);
  }, 30_000);

  it("never makes an address out of anything but an opaque file name", async () => {
    // A way out of the folder and a readable name; the rest of the shape is covered in duelImages.test.ts.
    for (const image of ["../secreto1.svg", "toyota.svg"]) {
      const srv = server({ bank: fictitiousImageQuestions("banderas", 10).map((q) => ({ ...q, image })) });
      const { home, away } = await started(srv, ["Ana", "Luis"], {}, "Banderas");
      await question(srv, home, away);
      expect(pictures(home), image).toEqual([]);
      expect(home.text(".q-image.is-missing"), image).toBe("No se pudo cargar la imagen.");
      expect(home.optionButtons()).toHaveLength(4);
    }
  }, 60_000);

  it("shows no picture box for a question of words", async () => {
    const srv = server();
    const { home, away } = await started(srv);
    await question(srv, home, away);
    expect(home.doc.querySelector(".q-image")).toBeNull();
    expect(pictures(home)).toEqual([]);
  }, 30_000);
});

describe("the way in", () => {
  it("serves one page at /duelo and /duelo/CODE, with addresses that work from both", async () => {
    const config = (await import("../next.config.mjs")).default as { rewrites(): Promise<unknown> };
    expect((await config.rewrites() as Array<{ source: string }>).filter((r) => r.source.startsWith("/duelo"))).toEqual([
      { source: "/duelo", destination: "/duelo.html" },
      { source: "/duelo/:code", destination: "/duelo.html" },
    ]);
    const local = [...PAGE.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith("https://"));
    // The page's own files plus the header every page shares; "/" is the header's way home.
    expect(local).toEqual([
      "/session-shell.css", "/glow.css", "/duelo.css", "/roomShare.css", "/playGate.css", "/otroJuego.css", "/urbanoMenu.css?v=shell-20261217", "/siteShell.css?v=early-20261217", "/juegosReglas.css",
      "/urbano-mark.svg", "/",
      "/urbanoI18n.js?v=early-20261217", "/urbanoAuth.js", "/juegosReglas.js", "/triviaScreenQr.js", "/roomShare.js", "/playGate.js", "/otroJuego.js", "/duelo.js", "/siteShell.js?v=early-20261217", "/urbanoMenu.js?v=early-20261217",
    ]);
    for (const file of local.filter((u) => u !== "/")) expect(() => read(`public${file.split("?")[0]}`), file).not.toThrow();
  });

  it("sends a duel code typed in the general entry to the duel's own screen", async () => {
    const html = read("public/participant.html");
    const start = html.indexOf("async function joinSession(");
    expect(start).toBeGreaterThan(0);
    const source = html.slice(start, html.indexOf("\n}\n", start) + 3);
    const visited: string[] = [];
    const joinedElsewhere: string[] = [];
    const inputs: Record<string, { value: string }> = { "p-roomCode": { value: " abc234 " }, "p-displayName": { value: "Luis" } };
    const context = vm.createContext({
      document: { getElementById: (id: string) => inputs[id] },
      window: { location: { assign: (url: string) => void visited.push(url) } },
      encodeURIComponent,
      creatorFor: () => null, // the creator's own-table shortcut of the general entry: none for this code
      getJson: async () => ({ status: 200, json: { runtimeType: "DUEL_ROOM" } }),
      show: () => {},
      renderNotice: () => {},
      openPartyRoom: () => void joinedElsewhere.push("party"),
      postJson: async (url: string) => (joinedElsewhere.push(url), { status: 400, json: {} }),
      PokerParticipant: { joinPokerTable: async () => (joinedElsewhere.push("poker"), { status: 400, json: {} }) },
    });
    vm.runInContext(`${source}\nthis.run = joinSession;`, context);
    await (context as any).run();
    expect(visited).toEqual(["/duelo/ABC234"]);
    expect(joinedElsewhere).toEqual([]);
  });
});

// The (i) of the duel (public/juegosReglas.js). The page loads it before duelo.js, so both run here in that order.
describe("how the duel is played, one tap away", () => {
  const options = { script: `${read("public/juegosReglas.js")}\n${SCRIPT}` };
  const info = (phone: Phone) => phone.doc.querySelector<HTMLButtonElement>("#screen .juego-info");
  const rules = (phone: Phone) => phone.doc.getElementById("juego-reglas") as HTMLElement | null;

  it("sits on the cards that open with their title, and never over a question or a result", async () => {
    const srv = server();
    const home = await created(srv, "Ana", "Historia", options);
    info(home)!.click();
    expect(rules(home)!.hidden).toBe(false);
    expect(home.doc.getElementById("jr-title")!.textContent).toBe("Cómo se juega Quiz");
    home.doc.getElementById("jr-ok")!.click();
    expect(home.doc.activeElement).toBe(info(home));

    const away = await joined(srv, home, "Luis", options);
    home.look();
    await until(() => expect(home.screen()).toContain("Gana quien más acierte"));
    for (const phone of [home, away]) expect(info(phone)).not.toBeNull();
    home.button("¡Vamos!").click();
    await until(() => expect(home.screen()).toContain("Esperando a"));
    away.look();
    await until(() => expect(away.screen()).toContain("ya confirmó"));
    away.button("¡Vamos!").click();
    home.look();
    await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());
    for (let i = 0; i < 5; i++) await playRound(srv, home, away, true, false);
    for (const phone of [home, away]) {
      expect(phone.screen()).toContain("Ana");
      expect(info(phone)).toBeNull();
      expect(phone.errors).toEqual([]);
    }
  });

  it("takes the account popup off the screen too when a question arrives", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], options);
    // public/siteShell.js draws it; here only its name and its way of closing matter.
    const popup = home.doc.createElement("dialog") as any;
    popup.id = "ug-account-popup";
    let closed = 0;
    popup.close = () => { closed += 1; };
    home.doc.body.appendChild(popup);
    await question(srv, home, away);
    expect(closed).toBe(1);
    expect(home.errors).toEqual([]);
  });

  it("closes itself when a question arrives, so nobody loses the fifteen seconds reading", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], options);
    info(home)!.click();
    expect(rules(home)!.hidden).toBe(false);
    await question(srv, home, away);
    expect(rules(home)!.hidden).toBe(true);
    expect(info(home)).toBeNull();
    expect(home.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Screen audit of 2026-12-30: leaving before the start, the way back to the Home, the colours and the two languages.
// ---------------------------------------------------------------------------

const LEAVE = "Salir de la partida";
const find = (phone: Phone, label: string) => phone.buttons().find((b) => b.textContent === label);
const back = (phone: Phone) => phone.doc.querySelector('#screen a.duel-back[href="/"]');
const card = (phone: Phone) => phone.doc.querySelector("#screen .card")!;

describe("leaving before the start (H12)", () => {
  it("is offered on the waiting screen and to whoever has not confirmed, and never once the game is on", async () => {
    const srv = server();
    const home = await created(srv);
    expect(home.screen()).toContain("Si tu rival no vuelve, podés salir: esta partida no cuenta.");
    expect(find(home, LEAVE)!.className).toContain("btn-ghost");

    const away = await joined(srv, home);
    home.look();
    await until(() => expect(home.screen()).toContain("Gana quien más acierte"));
    for (const phone of [home, away]) expect(find(phone, LEAVE)!.disabled).toBe(false);

    home.button("¡Vamos!").click();
    await until(() => expect(home.screen()).toContain("Esperando a"));
    expect(find(home, LEAVE)).toBeUndefined(); // the rival's «¡Vamos!» would start the match without them
    away.look();
    await until(() => expect(away.screen()).toContain("ya confirmó"));
    expect(find(away, LEAVE)!.disabled).toBe(false); // not confirmed yet: still no clock to lose
    away.button("¡Vamos!").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    home.look();
    await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());
    for (const phone of [home, away]) expect(find(phone, LEAVE)).toBeUndefined();
    await question(srv, home, away);
    for (const phone of [home, away]) expect(find(phone, LEAVE)).toBeUndefined();
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("goes back to creating, telling the server nothing, and the same link brings the game back", async () => {
    const srv = server();
    const home = await created(srv);
    const first = home.code();
    const seat = home.token();
    const before = srv.calls.length;
    home.button(LEAVE).click();
    await until(() => expect(home.screen()).toContain("Jugás como"));
    expect(home.button("Crear Quiz")).toBeDefined();
    expect(home.win.location.pathname).toBe("/duelo");
    expect(home.win.localStorage.getItem(STORE + first)).toBe(seat);
    expect(home.doc.activeElement).toBe(home.doc.querySelector("#screen [data-heading]"));
    home.look();
    await settle();
    expect(srv.calls.slice(before).map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/duel/categories"]);

    // The link again, on the same phone.
    const again = open(srv, { address: `/duelo/${first}`, storage: { [STORE + first]: home.win.localStorage.getItem(STORE + first)! } });
    await until(() => expect(again.screen()).toContain("Quiz creado · Historia"));
    expect(srv.count("POST", `/api/duel/rooms/${first}/join`)).toBe(0);

    home.button("Crear Quiz").click();
    await until(() => expect(home.screen()).toContain("Quiz creado"));
    expect(home.code()).not.toBe(first);
    expect([...home.errors, ...again.errors]).toEqual([]);
  });

  it("cannot be pressed while this phone's «¡Vamos!» is on its way", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const real = home.win.fetch;
    home.win.fetch = (url: string, init: unknown) => (url === "/api/duel/room/confirm" ? new Promise(() => {}) : real(url, init));
    home.button("¡Vamos!").click();
    expect(find(home, LEAVE)!.disabled).toBe(true);
  });

  it("is not offered after a «¡Vamos!» whose answer was lost, and comes back once a later read says nothing changed", async () => {
    const srv = server();
    const { home } = await pair(srv);
    const real = home.win.fetch;
    let signal: "ok" | "it never arrives" | "answer lost" = "ok";
    let reads = 0;
    /** The next read of the room is answered, and then waits until `release` is called. */
    let holdRead = false;
    let release = () => {};
    home.win.fetch = async (url: string, init: unknown) => {
      const sending = url === "/api/duel/room/confirm";
      const reading = url === "/api/duel/room";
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
    const tryConfirm = async () => {
      const before = reads;
      home.button("¡Vamos!").click();
      await until(() => expect(reads).toBeGreaterThan(before)); // it failed and the page tried to read
      await settle();
      expect(find(home, LEAVE)).toBeUndefined();
    };

    signal = "it never arrives";
    await tryConfirm();
    signal = "ok";
    home.look();
    await until(() => expect(find(home, LEAVE)).toBeDefined()); // read again: not confirmed

    // A read that left before the command, and arrives after its answer was lost, does not bring the way out back.
    holdRead = true;
    home.look();
    await until(() => expect(holdRead).toBe(false));
    signal = "it never arrives"; // the command does not get through, nor does any later read
    home.button("¡Vamos!").click();
    await settle();
    release();
    await settle();
    expect(find(home, LEAVE)).toBeUndefined();
    signal = "ok";
    home.look();
    await until(() => expect(find(home, LEAVE)).toBeDefined());

    signal = "answer lost";
    await tryConfirm();
    signal = "ok";
    home.look();
    await until(() => expect(home.screen()).toContain("Esperando a"));
    expect(find(home, LEAVE)).toBeUndefined(); // it was confirmed
    expect(home.errors).toEqual([]);
  }, 30_000);

  const GUARD = "if (app.token !== seat) return;";
  it.each([
    ["as shipped, it is dropped", SCRIPT, false],
    ["without that guard, the room comes back: the test can tell", SCRIPT.replace(GUARD, ""), true],
  ])("a read still on its way when someone leaves: %s", async (_, script, comesBack) => {
    expect(SCRIPT).toContain(GUARD);
    const srv = server();
    const home = await created(srv, "Ana", "Historia", { script });
    const real = home.win.fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    home.win.fetch = (url: string, init: unknown) => {
      if (url !== "/api/duel/room") return real(url, init);
      asked += 1;
      return held.then(() => real(url, init));
    };
    home.look();
    await until(() => expect(asked).toBeGreaterThan(0));
    home.button(LEAVE).click();
    await until(() => expect(home.screen()).toContain("Jugás como"));
    release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(home.screen().includes("Quiz creado")).toBe(comesBack);
  });
});

describe("the way back to the Home (H66)", () => {
  it("is on the create, invite, waiting, confirm, result and message screens, and on none while a game is played", async () => {
    const srv = server();
    const creating = open(srv);
    await until(() => expect(creating.screen()).toContain("Jugás como"));
    expect(back(creating)!.textContent).toBe("← Volver al inicio");

    const home = await created(srv);
    expect(back(home)).not.toBeNull();
    const away = open(srv, { address: `/duelo/${home.code()}` });
    await until(() => expect(away.screen()).toContain("te retó a un Quiz"));
    expect(back(away)).not.toBeNull();
    away.type("Luis");
    away.button("Aceptar el reto").click();
    await until(() => expect(away.screen()).toContain("Gana quien más acierte"));
    expect(back(away)).not.toBeNull();
    home.look();
    await until(() => expect(home.screen()).toContain("Gana quien más acierte"));
    home.button("¡Vamos!").click();
    await until(() => expect(home.screen()).toContain("Esperando a"));
    away.look();
    await until(() => expect(away.screen()).toContain("ya confirmó"));
    away.button("¡Vamos!").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    expect(back(away)).toBeNull();
    home.look();
    await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());
    await question(srv, home, away);
    expect(back(home)).toBeNull();
    rightOption(home).click();
    await until(() => expect(home.screen()).toContain("Respuesta enviada"));
    wrongOption(away).click();
    await until(() => expect(away.doc.querySelector(".correctness-banner")).not.toBeNull());
    expect(back(away)).toBeNull();
    home.look();
    await until(() => expect(home.doc.querySelector(".correctness-banner")).not.toBeNull());
    for (let i = 1; i < 5; i++) await playRound(srv, home, away, true, false);
    await until(() => expect(home.doc.querySelector(".rev")).not.toBeNull());
    expect(back(home)).not.toBeNull();

    const nowhere = open(srv, { address: "/duelo/NADIE1" });
    await until(() => expect(nowhere.screen()).toContain("No existe un Quiz con ese código."));
    expect(back(nowhere)).not.toBeNull();
  }, 30_000);
});

describe("colours and the list of answers (H16, H17, H71)", () => {
  it("glows gold for a winner and not for a game called off", async () => {
    const srv = server();
    const won = await finished(srv);
    await until(() => expect(card(won.home).classList.contains("ug-win")).toBe(true));

    const { home, away } = await started(srv);
    for (let i = 0; i < 2; i++) {
      await question(srv, home, away);
      srv.world.advance(15_000); // nobody answers: the round closes, and the next one has not opened yet
      home.look();
      away.look();
      await until(() => expect(home.doc.querySelector("#duel-clock")).toBeNull());
    }
    await until(() => expect(home.text(".winner-banner")).toBe("Quiz anulado: sin resultado. Nadie respondió dos preguntas seguidas."));
    expect([...card(home).classList]).toContain("card-glow");
    expect(card(home).classList.contains("ug-win")).toBe(false);
    expect(card(home).classList.contains("card-gold")).toBe(false);
  }, 30_000);

  it("keeps each name and its mark on one line in the list of answers", async () => {
    const srv = server();
    const { home } = await finished(srv);
    await until(() => expect(home.doc.querySelector(".rev")).not.toBeNull());
    const row = home.doc.querySelector(".rev .who > div")!;
    expect([...row.children].map((node) => `${node.tagName}.${node.className}`)).toEqual(["SPAN.whose", "B.ok", "SPAN.sr-only"]);
    // jsdom lays nothing out: what holds the line together is in the stylesheet.
    const css = read("public/duelo.css");
    expect(css).toContain(".rev .who { flex: 0 0 auto;");
    expect(css).toContain(".rev .who > div { display: flex; justify-content: flex-end; gap: 4px; white-space: nowrap; }");
    expect(css).toContain(".rev .whose { min-width: 0; overflow: hidden; text-overflow: ellipsis; }");
  }, 30_000);

  it("draws what a player has chosen purple, and leaves gold to whoever wins", () => {
    const css = read("public/duelo.css");
    expect(css).not.toContain("var(--gold");
    for (const selector of ['.cats button.btn-ghost[aria-checked="true"]', ".duel-page .option-btn.selected {", ".number-sent {"]) {
      const rule = css.slice(css.indexOf(selector), css.indexOf("}", css.indexOf(selector)));
      expect(css.indexOf(selector), selector).toBeGreaterThan(-1);
      expect(rule, selector).toContain("var(--exp-purple)");
      expect(rule, selector).toContain("var(--exp-purple-glow)");
    }
  });
});

// Whatever on a screen is not a question, an answer or a person's name, searched for words that only Spanish has.
const SPANISH = /Esperando|preguntas|Pregunta \d|Volver|Crear|Respuesta|Revancha|Gan[aó]|Salir|Eleg|Categor|Serie:|Resultado|Siguiente|Acert|Fallaste|Enviar|Copiar|Jugás|Cargando|Local|Visita|Empate|Cuántas|Aceptar|Vamos|acertó|falló|respondi/;
function words(phone: Phone) {
  const copy = phone.doc.querySelector("#screen")!.cloneNode(true) as Element;
  copy.querySelectorAll(".asked, .what strong, .option-btn-list, div.prompt-text").forEach((node) => node.remove());
  return copy.textContent ?? "";
}
const choose = (phone: Phone, language: "es" | "en") =>
  phone.doc.querySelector<HTMLButtonElement>(`.header-tools .lang-switch [data-lang="${language}"]`)!.click();
const NOTE = "Questions are in Spanish for now.";

describe("in English (H15, H64)", () => {
  const en: Options = { language: "en" };

  it("says every screen of a game in English, and that the questions are in Spanish", async () => {
    expect("Pregunta 1 de 5 · Esperando a Luis").toMatch(SPANISH); // the search can find something
    const srv = server();
    const home = open(srv, en);
    await until(() => expect(home.screen()).toContain("Playing as"));
    expect(home.doc.documentElement.lang).toBe("en"); // duelo.css leaves the arena its English words
    home.type("Ana");
    expect(home.screen()).toContain(NOTE);
    expect(back(home)!.textContent).toBe("← Back to home");
    expect(words(home)).not.toMatch(SPANISH);
    home.button("History").click();
    home.button("Create Quiz").click();
    await until(() => expect(home.screen()).toContain("Quiz created · History"));
    expect(home.screen()).toContain("If your rival doesn't come back, you can leave: this game doesn't count.");
    expect(find(home, "Leave the game")).toBeDefined();
    const link = `${ORIGIN}/duelo/${home.code()}`;
    expect(home.doc.querySelector("a.btn-primary")!.getAttribute("href")).toBe(
      `https://wa.me/?text=${encodeURIComponent(`I challenge you to a Quiz on URBANO Gaming: ${link}`)}`
    );
    expect(words(home)).not.toMatch(SPANISH);

    const away = open(srv, { address: `/duelo/${home.code()}`, ...en });
    await until(() => expect(away.screen()).toContain("Ana challenged you to a Quiz"));
    away.type("Luis");
    expect(away.screen()).toContain(NOTE);
    expect(away.text(".duel-side.duel-away")).toBe("You");
    expect(away.text("div.prompt-text")).toBe("History");
    expect(words(away)).not.toMatch(SPANISH);
    away.button("Accept the challenge").click();
    await until(() => expect(away.screen()).toContain("Whoever gets more of the 5 right wins."));
    expect(away.screen()).toContain(NOTE);
    expect(words(away)).not.toMatch(SPANISH);

    home.look();
    await until(() => expect(home.screen()).toContain("Whoever gets more"));
    home.button("Let's go!").click();
    await until(() => expect(home.screen()).toContain("Waiting for Luis…"));
    away.look();
    await until(() => expect(away.screen()).toContain("Ana has confirmed ✓"));
    away.button("Let's go!").click();
    await until(() => expect(away.doc.querySelector(".countdown")).not.toBeNull());
    home.look();
    await until(() => expect(home.doc.querySelector(".countdown")).not.toBeNull());
    expect(words(home)).not.toMatch(SPANISH);

    for (let i = 1; i <= 5; i++) {
      await question(srv, home, away);
      expect(home.screen()).toContain(`Question ${i} of 5`);
      expect(words(home)).not.toMatch(SPANISH);
      rightOption(home).click();
      await until(() => expect(home.screen()).toContain("Answer sent. Waiting for Luis…"));
      wrongOption(away).click();
      await until(() => expect(away.doc.querySelector("#duel-clock")).toBeNull());
      home.look();
      await until(() => expect(home.doc.querySelector("#duel-clock")).toBeNull());
      expect(words(home)).not.toMatch(SPANISH);
      expect(words(away)).not.toMatch(SPANISH);
      if (i < 5) {
        // The reveal, including what a screen reader is told of the options.
        expect(home.text(".correctness-banner")).toBe("Right! +1");
        expect(home.text(".is-correct")).toContain("(right answer)");
        expect(away.text(".is-wrong-selected")).toContain("(your answer, wrong)");
      }
    }
    await until(() => expect(home.text(".winner-banner")).toBe("You won 5 – 0!"));
    await until(() => expect(away.text(".winner-banner")).toBe("Ana won 5 – 0"));
    expect(home.screen()).toContain("Series: Ana 1 · Luis 0");
    expect(find(home, "Rematch with new questions")).toBeDefined();
    expect(words(home)).not.toMatch(SPANISH);
    expect(words(away)).not.toMatch(SPANISH);
    expect([...home.errors, ...away.errors]).toEqual([]);
  }, 30_000);

  it("translates the name of every category the catalogue has", async () => {
    const phone = open(server({ bank: EVERY_BANK }), en);
    await until(() => expect(phone.screen()).toContain("Playing as"));
    const names = radios(phone, ".cats").map((radio) => radio.textContent);
    expect(names).toEqual([
      "Surprise me", "Math", "Finish the saying", "General knowledge", "Honduras", "Soccer", "Other sports", "History", "Geography",
      "Flags", "Science", "Animals", "Movies and TV", "Music", "Video games", "Food", "Technology",
    ]);
    expect(names).toHaveLength(DUEL_CATEGORIES.length);
    for (const category of DUEL_CATEGORIES) if (category.key !== "honduras") expect(names).not.toContain(category.label);
  });

  it("says nothing about Spanish for arithmetic, which has no words", async () => {
    const srv = server();
    const home = open(srv, en);
    await until(() => expect(home.screen()).toContain("Playing as"));
    home.type("Ana");
    home.button("Math").click();
    home.button("Create Quiz").click();
    await until(() => expect(home.screen()).toContain("Quiz created · Math"));
    const away = open(srv, { address: `/duelo/${home.code()}`, ...en });
    await until(() => expect(away.screen()).toContain("challenged you"));
    away.type("Luis");
    expect(away.screen()).not.toContain(NOTE);
    away.button("Accept the challenge").click();
    await until(() => expect(away.screen()).toContain("Whoever gets more"));
    expect(away.screen()).not.toContain(NOTE);
  });

  it("changes language where it stands, keeping what was chosen and typed", async () => {
    const srv = server();
    const home = open(srv, { language: "es" });
    await until(() => expect(home.screen()).toContain("Jugás como"));
    home.type("Ana");
    home.button("Ciencia").click();
    home.button("10").click();
    const typedCode = () => home.doc.querySelector<HTMLInputElement>("#rs-code")!;
    typedCode().value = "ABC";
    expect(home.screen()).not.toContain(NOTE);

    choose(home, "en");
    expect(home.button("Create Quiz")).toBeDefined();
    expect(checked(home, ".cats")).toEqual(["Science"]);
    expect(checked(home, ".counts")).toEqual(["10"]);
    expect(typedCode().value).toBe("ABC");
    expect(home.screen()).toContain("Have a code?");
    choose(home, "es");
    expect(home.button("Crear Quiz")).toBeDefined();
    expect(checked(home, ".cats")).toEqual(["Ciencia"]);

    home.button("Crear Quiz").click();
    await until(() => expect(home.screen()).toContain("Quiz creado · Ciencia"));
    choose(home, "en");
    expect(home.screen()).toContain("Quiz created · Science");
    expect(home.screen()).toContain("10 questions");
    expect(home.errors).toEqual([]);
  });

  it("writes a message screen and the notice over it again in the other language", async () => {
    const nowhere = open(server(), { address: "/duelo/NADIE1", language: "es" });
    await until(() => expect(nowhere.screen()).toContain("No existe un Quiz con ese código."));
    choose(nowhere, "en");
    expect(nowhere.screen()).toContain("There's no Quiz with that code.");
    expect(nowhere.doc.querySelector('a[href="/duelo"]')!.textContent).toBe("Create another Quiz");
    expect(back(nowhere)!.textContent).toBe("← Back to home");

    const srv = server();
    const home = await created(srv, "Ana", "Historia", { language: "es" });
    const same = open(srv, { address: `/duelo/${home.code()}`, language: "es" });
    await until(() => expect(same.screen()).toContain("te retó a un Quiz"));
    same.type("Ana");
    same.button("Aceptar el reto").click();
    await until(() => expect(same.text("#status-banner")).toContain("Ya hay alguien con tu nombre en este Quiz"));
    choose(same, "en");
    expect(same.text("#status-banner")).toBe("Someone with your name is already in this Quiz. If that's you, carry on from that phone; if not, change your username in your profile.");
    expect(same.button("Accept the challenge")).toBeDefined();
  });

  it("keeps a number half typed when the language changes during a question", async () => {
    const srv = server();
    const { home, away } = await started(srv, ["Ana", "Luis"], { language: "es" }, "Matemáticas");
    await mathQuestion(srv, home, away);
    typeNumber(home, "12");
    choose(home, "en");
    expect(home.screen()).toContain("Question 1 of 5");
    expect(numberField(home).value).toBe("12");
    expect(home.doc.querySelector('label[for="duel-number"]')!.textContent).toBe("Your answer");
    expect(back(home)).toBeNull();
    expect(home.errors).toEqual([]);
  });

  it("offers both languages in the header, as the other pages do", () => {
    const header = new JSDOM(PAGE).window.document.querySelector("header .header-tools .lang-switch")!;
    expect([...header.querySelectorAll("button[data-lang]")].map((b) => b.getAttribute("data-lang"))).toEqual(["es", "en"]);
    // The switch never sits on the account icon: it lives in the menu drawer, or on a row of its own without one.
    const css = read("public/duelo.css");
    expect(new JSDOM(PAGE).window.document.body.classList.contains("quiz-page")).toBe(true);
    expect(css).toContain("html.ug-has-drawer body.quiz-page .ug-site-header > .header-tools { display: none; }");
    expect(css).toContain("html:not(.ug-has-drawer) body.quiz-page .ug-site-header > .header-tools { grid-column: 1 / -1; grid-row: 2; justify-self: end; }");
    expect(css).toContain(".duel-page .ug-site-header > .header-tools .ug-admin-pill { display: none; }");
  });
});
