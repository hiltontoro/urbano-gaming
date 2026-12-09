import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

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
import { DuelService } from "../lib/duel/service";
import { fictitiousQuestions, memoryDuelWorld } from "./helpers/duelRoomMemory";

/**
 * The screens of the host-less duel (/duelo). The ACTUAL shipped page and script run in jsdom, one window per phone, against the
 * real route handlers, service and rules over the in-memory repository: nothing here imitates the server by hand. The test owns
 * the server's clock and asks a page to look again the way a person does, by coming back to the tab.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE = read("public/duelo.html");
const SCRIPT = read("public/duelo.js");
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
  const env: DuelHttpEnv = { service: new DuelService({ repo: world.repo }), logError: () => {} };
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
  address?: string;
  storage?: Record<string, string>;
  script?: string;
  clipboard?: (text: string) => Promise<void>;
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
  const type = (value: string) => {
    const input = doc.querySelector<HTMLInputElement>("#duel-name")!;
    input.value = value;
    input.dispatchEvent(new win.Event("input"));
  };
  const code = () => win.location.pathname.split("/")[2] as string;
  const token = () => win.localStorage.getItem(STORE + code()) as string;
  return { win, doc, errors, text, screen, buttons, button, optionButtons, look, type, code, token };
}
type Phone = ReturnType<typeof open>;

async function created(srv: Server, name = "Ana", category = "Historia", options: Options = {}) {
  const phone = open(srv, options);
  await until(() => expect(phone.doc.querySelector("#duel-name")).not.toBeNull());
  phone.type(name);
  phone.button(category).click();
  phone.button("Crear duelo").click();
  await until(() => expect(phone.screen()).toContain("Duelo creado"));
  return phone;
}

async function joined(srv: Server, home: Phone, name = "Luis", options: Options = {}) {
  const phone = open(srv, { address: `/duelo/${home.code()}`, ...options });
  await until(() => expect(phone.screen()).toContain("te retó a un duelo"));
  phone.type(name);
  phone.button("Aceptar el reto").click();
  await until(() => expect(phone.screen()).toContain("Gana quien más acierte"));
  return phone;
}

async function pair(srv: Server, names: [string, string] = ["Ana", "Luis"], options: Options = {}) {
  const home = await created(srv, names[0], "Historia", options);
  const away = await joined(srv, home, names[1], options);
  home.look();
  await until(() => expect(home.screen()).toContain("Gana quien más acierte"));
  return { home, away };
}

async function started(srv: Server, names: [string, string] = ["Ana", "Luis"], options: Options = {}) {
  const phones = await pair(srv, names, options);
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
  it("offers only the categories the server offers, and asks for a name first", async () => {
    const srv = server();
    const phone = open(srv);
    await until(() => expect(phone.doc.querySelector("#duel-name")).not.toBeNull());
    const categories = [...phone.doc.querySelectorAll(".cats button")].map((b) => [b.textContent, b.getAttribute("aria-pressed")]);
    expect(categories).toEqual([["Sorpréndeme", "true"], ["Matemáticas", "false"], ["Historia", "false"], ["Ciencia", "false"]]);
    expect(phone.doc.querySelector('label[for="duel-name"]')!.textContent).toBe("Tu nombre");

    phone.button("Crear duelo").click();
    await settle();
    expect(phone.text("#status-banner")).toBe("Escribe un nombre de 1 a 40 caracteres.");
    expect(srv.count("POST", "/api/duel/rooms")).toBe(0);
    expect(phone.errors).toEqual([]);
  });

  it("creates once however often it is tapped, keeps the seat on the phone and never in the address or the page", async () => {
    const srv = server();
    const copied: string[] = [];
    const phone = open(srv, { clipboard: async (value) => void copied.push(value) });
    await until(() => expect(phone.doc.querySelector("#duel-name")).not.toBeNull());
    phone.type("Ana");
    phone.button("Historia").click();
    const submit = phone.button("Crear duelo");
    submit.click();
    submit.click();
    phone.doc.querySelector("form")!.dispatchEvent(new phone.win.Event("submit", { cancelable: true }));
    await until(() => expect(phone.screen()).toContain("Duelo creado · Historia"));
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
      `https://wa.me/?text=${encodeURIComponent(`Te reto a un duelo de preguntas en URBANO Gaming: ${link}`)}`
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
    await until(() => expect(phone.doc.querySelector("#duel-name")).not.toBeNull());
    phone.type("Ana");
    srv.network.down = true;
    phone.button("Crear duelo").click();
    await until(() => expect(phone.text("#status-banner")).toContain("Sin conexión"));
    expect(phone.button("Crear duelo").disabled).toBe(false);
    srv.network.down = false;
    phone.button("Crear duelo").click();
    await until(() => expect(phone.screen()).toContain("Duelo creado"));
    expect(srv.count("POST", "/api/duel/rooms")).toBe(2);
  });
});

describe("entering by the link (/duelo/CODE)", () => {
  it("shows who challenges and in what before taking a seat, and refuses the same name in Spanish", async () => {
    const srv = server();
    const home = await created(srv);
    const away = open(srv, { address: `/duelo/${home.code().toLowerCase()}` });
    await until(() => expect(away.screen()).toContain("Ana te retó a un duelo"));
    expect(away.text(".prompt-text")).toBe("Historia");
    expect(away.text(".duel-side.duel-away")).toBe("Tú");
    expect(srv.calls.filter((c) => c.path.startsWith("/api/duel/rooms/")).map((c) => [c.method, c.token])).toEqual([["GET", null]]);

    away.type("aNA");
    away.button("Aceptar el reto").click();
    await until(() => expect(away.text("#status-banner")).toBe("Ese nombre ya está en uso en este duelo. Elige otro."));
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
    await until(() => expect(again.screen()).toContain("Duelo creado · Historia"));
    expect(again.doc.querySelector(".duel-home")!.hasAttribute("data-you")).toBe(true);
    expect(srv.calls.filter((c) => c.path === `/api/duel/rooms/${code}`)).toEqual([]);
    expect(srv.count("POST", `/api/duel/rooms/${code}/join`)).toBe(0);
  });

  it("says plainly that a room is full, unknown or closed, and offers another duel", async () => {
    const srv = server();
    const home = await created(srv);
    await joined(srv, home);
    const cases: Array<[string, string]> = [
      [`/duelo/${home.code()}`, "Este duelo ya tiene dos jugadores."],
      ["/duelo/NADIE1", "No existe un duelo con ese código."],
      ["/duelo/%3Cimg%3E", "No existe un duelo con ese código."],
    ];
    for (const [address, message] of cases) {
      const phone = open(srv, { address });
      await until(() => expect(phone.screen()).toContain(message));
      expect(phone.doc.querySelector('a[href="/duelo"]')!.textContent).toBe("Crear otro duelo");
      expect(phone.doc.querySelector("#duel-name")).toBeNull();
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
    await until(() => expect(stale.screen()).toContain("Tu lugar en este duelo ya no es válido."));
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
    await until(() => expect(away.screen()).toContain("te retó a un duelo")); // by itself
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
    await until(() => expect(away.text("#status-banner")).toBe("La categoría cambió. Mira la nueva y decide."));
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
    if (["img", "svg", "iframe"].includes(tag) || node.id === "duelB" || (tag === "script" && node.closest("#screen"))) found.push(tag);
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
  await until(() => expect(home.doc.querySelector("#duel-name")).not.toBeNull());
  home.type(HOSTILE_NAMES[0]);
  home.button("Historia").click();
  home.button("Crear duelo").click();
  await until(() => expect(home.screen()).toContain("Duelo creado"));
  check("waiting", home);

  const away = open(srv, { address: `/duelo/${home.code()}`, script });
  await until(() => expect(away.doc.querySelector("#duel-name")).not.toBeNull());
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
    expect(shown.challengeTitle).toBe(`${HOSTILE_NAMES[0]} te retó a un duelo`);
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
    await until(() => expect(home.doc.querySelector("#duel-name")).not.toBeNull());
    home.type(HOSTILE_NAMES[0]);
    home.button("Historia").click();
    home.button("Crear duelo").click();
    await until(() => expect(home.screen()).toContain("Duelo creado"));
    expect(smuggled(home.doc)).toContain("img");
  });

  it("has one way of putting text in the page, and none that parses it", () => {
    expect(SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|srcdoc|\beval\(|new Function/);
    expect(PAGE).not.toMatch(/\son[a-z]+=/i);
  });
});

describe("the way in", () => {
  it("serves one page at /duelo and /duelo/CODE, with addresses that work from both", async () => {
    const config = (await import("../next.config.mjs")).default as { rewrites(): Promise<unknown> };
    expect(await config.rewrites()).toEqual([
      { source: "/duelo", destination: "/duelo.html" },
      { source: "/duelo/:code", destination: "/duelo.html" },
    ]);
    const local = [...PAGE.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith("https://"));
    expect(local).toEqual(["/session-shell.css", "/duelo.css", "/urbano-mark.svg", "/duelo.js"]);
    for (const file of local) expect(() => read(`public${file}`), file).not.toThrow();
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
