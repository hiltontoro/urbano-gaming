import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import { findWord } from "../lib/impostor/words";
import {
  closePages,
  guestJoins,
  hostWithRoom,
  IMPOSTOR_JS,
  open,
  ROOM,
  SALA_HTML,
  server,
  until,
  type Page,
  type Server,
} from "./helpers/salaHarness";

/** URBANO Impostor on the Sala screen, on several phones at once. See helpers/salaHarness.ts for what is real here. */

afterEach(closePages);

// ---- helpers -------------------------------------------------------------

const NAMES = ["Ana", "Beto", "Carla", "Dani", "Eva", "Fito"];

function visible(page: Page, id: string) {
  for (let node: HTMLElement | null = page.$(id); node; node = node.parentElement) if (node.hidden) return false;
  return true;
}

const text = (page: Page, id: string) => page.$(id).textContent!;
const refresh = async (...pages: Page[]) => {
  for (const page of pages) await page.refresh();
};
const header = (page: Page) => [page.$("sala-mark").getAttribute("src"), text(page, "sala-title"), page.doc.title];

async function table(names: string[] = NAMES) {
  const srv = server();
  const host = await hostWithRoom(srv, names[0], { url: "/sala.html?juego=impostor" });
  const guests: Page[] = [];
  for (const name of names.slice(1)) guests.push(await guestJoins(srv, name));
  await host.refresh();
  return { srv, host, guests, pages: [host, ...guests] };
}

async function deal(host: Page, pages: Page[]) {
  host.click("im-prepare");
  host.submit("im-config");
  await until(() => visible(host, "im-card"), "dealt");
  await refresh(...pages);
}

async function playing(names: string[] = NAMES) {
  const t = await table(names);
  await deal(t.host, t.pages);
  return t;
}

/** Holds the card as a thumb would, reads it, lets go. */
function card(page: Page) {
  page.$("im-secret").dispatchEvent(new page.win.Event("pointerdown", { bubbles: true }));
  const shown = text(page, "im-secret-text");
  page.$("im-secret").dispatchEvent(new page.win.Event("pointerup", { bubbles: true }));
  return shown;
}

const stored = async (srv: Server) => (await srv.repo.getLatestImpostorMatch((await srv.repo.getRoomByCode(ROOM))!.id))!.match;

/** Which pages hold the impostor card, read off the screens themselves. */
function split(pages: Page[]) {
  const spies = pages.filter((p) => card(p) === "Sos el impostor. Disimulá.");
  return { spies, innocents: pages.filter((p) => !spies.includes(p)) };
}

async function openVote(host: Page, pages: Page[]) {
  host.click("im-open-vote");
  await until(() => text(host, "im-headline") === "¿Quién es el impostor?" || text(host, "im-headline") === "Desempate", "voting");
  await refresh(...pages);
}

const choiceFor = (page: Page, name: string) =>
  [...page.doc.querySelectorAll<HTMLButtonElement>("#im-choices .im-choice")].find((b) => b.textContent === name)!;

/** One person taps a name and confirms; waits until the server has taken it. */
async function vote(page: Page, name: string) {
  await page.refresh();
  const before = page.calls.length;
  choiceFor(page, name).click();
  page.click("dialog-confirm");
  // The page reads the room again once the server has answered the vote.
  await until(() => {
    const sent = page.calls.findIndex((c, i) => i >= before && c.path === "/api/party/impostor/vote");
    return sent !== -1 && page.calls.slice(sent + 1).some((c) => c.path === "/api/party/room");
  }, "taken");
}

/** Every listed phone votes `target`; the target votes `other`. */
async function voteOut(pages: Page[], names: Map<Page, string>, target: string, other: string) {
  for (const page of pages) await vote(page, names.get(page) === target ? other : target);
}

const nameMap = (pages: Page[], names = NAMES) => new Map(pages.map((p, i) => [p, names[i]]));

// ---- tests ---------------------------------------------------------------

describe("choosing the game", () => {
  it("the header follows the game the link asked for, and the room's own when it asked for none", async () => {
    const plain = open(server());
    await until(() => plain.view() === "entry", "entry");
    expect(header(plain)).toEqual(["/urbano-mark.svg", "Minijuegos URBANO", "Minijuegos — URBANO Gaming"]);

    const asked = open(server(), { url: "/sala.html?juego=impostor" });
    await until(() => asked.view() === "entry", "entry");
    expect(header(asked)).toEqual(["/impostor-mark.svg", "URBANO Impostor", "Impostor — URBANO Gaming"]);

    const nonsense = open(server(), { url: "/sala.html?juego=constructor" });
    await until(() => nonsense.view() === "entry", "entry");
    expect(header(nonsense)[1]).toBe("Minijuegos URBANO");
    expect([...plain.errors, ...asked.errors, ...nonsense.errors]).toEqual([]);
  });

  it("offers both games, the asked one first; while one is on, only that one is offered and every header names it", async () => {
    const { host, guests, pages } = await table(["Ana", "Beto", "Carla"]);
    expect([visible(host, "im-idle"), visible(host, "pp-idle")]).toEqual([true, true]);
    expect(host.$("games").getAttribute("data-current")).toBe("IMPOSTOR");
    expect([visible(guests[0], "im-idle"), visible(guests[0], "im-prepare")]).toEqual([true, false]);

    await deal(host, pages);
    for (const page of pages) {
      expect([visible(page, "im-match"), visible(page, "im-idle"), visible(page, "game")]).toEqual([true, false, false]);
      expect(header(page)[1]).toBe("URBANO Impostor");
      expect(visible(page, "invite-card")).toBe(false);
      expect(page.errors).toEqual([]);
    }
  });

  it("steps aside while Papelitos is being set up", async () => {
    const { host, guests, pages } = await table(["Ana", "Beto"]);
    host.click("pp-prepare");
    host.submit("pp-config");
    await until(() => visible(host, "pp-match"), "a Papelitos match");
    await refresh(...pages);
    for (const page of [host, ...guests]) {
      expect(visible(page, "im-idle")).toBe(false);
      expect(header(page)[1]).toBe("URBANO Papelitos");
      expect(page.errors).toEqual([]);
    }
  });
});

describe("the secret card", () => {
  it("shows the word or the impostor's notice only while it is held, and never gives an impostor the word", async () => {
    const { srv, pages } = await playing();
    const word = findWord((await stored(srv)).wordId);
    const said = new RegExp(`(^|[^\\p{L}])(${word.es}|${word.en})($|[^\\p{L}])`, "iu");
    const { spies, innocents } = split(pages);
    expect([spies.length, innocents.length]).toEqual([1, 5]);
    for (const page of innocents) expect(card(page)).toBe(`La palabra es: ${word.es}`);
    for (const page of pages) {
      expect(text(page, "im-secret-text")).toBe("Mantené presionado para ver tu carta");
      expect(page.$("view-room").textContent).not.toMatch(said);
      expect(page.$("view-room").textContent).not.toContain("Sos el impostor");
    }
  });

  it("opens with the keyboard too, and closes when the phone looks away", async () => {
    const { pages } = await playing(["Ana", "Beto", "Carla"]);
    const page = pages[1];
    const secret = page.$("im-secret");
    secret.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(secret.getAttribute("aria-pressed")).toBe("true");
    secret.dispatchEvent(new page.win.KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    expect(secret.getAttribute("aria-pressed")).toBe("false");
    secret.dispatchEvent(new page.win.Event("pointerdown"));
    page.doc.dispatchEvent(new page.win.Event("visibilitychange"));
    expect(secret.getAttribute("aria-pressed")).toBe("false");
    expect(text(page, "im-secret-text")).toBe("Mantené presionado para ver tu carta");
  });
});

describe("a whole match", () => {
  it("an innocent leaves and costs a life, the impostor is caught, guesses the word and wins", async () => {
    const { srv, host, pages } = await playing();
    const names = nameMap(pages);
    const { spies, innocents } = split(pages);
    const [spy] = spies;
    const [out, other] = innocents;
    expect(text(host, "im-lives")).toBe("Vidas del grupo: 2 de 2");
    expect(text(host, "im-headline")).toMatch(/^Vuelta 1\. (Empezás vos|Empieza \p{L}+)\.$/u);
    expect(pages.filter((p) => visible(p, "im-open-vote"))).toEqual([host]);

    await openVote(host, pages);
    expect(text(host, "im-vote-count")).toBe("Votaron 0 de 6.");
    expect(visible(host, "im-close-vote")).toBe(false);
    for (const page of pages) expect(page.doc.querySelectorAll("#im-choices .im-choice")).toHaveLength(5); // never oneself
    await voteOut(pages, names, names.get(out)!, names.get(other)!);
    await refresh(...pages);

    expect(text(host, "im-news-text")).toBe(`Salió ${names.get(out)}. Era inocente: el grupo pierde una vida.`);
    expect(text(host, "im-lives")).toBe("Vidas del grupo: 1 de 2");
    expect(host.doc.querySelectorAll("#im-ballot-list li")).toHaveLength(6);
    expect(text(out, "im-say")).toBe("Quedaste fuera. Podés mirar, sin decir palabras ni votar.");

    await openVote(host, pages);
    expect(out.doc.querySelectorAll("#im-choices .im-choice")).toHaveLength(0);
    const alive = pages.filter((p) => p !== out);
    await voteOut(alive, names, names.get(spy)!, names.get(other)!);
    await refresh(...pages);

    const word = findWord((await stored(srv)).wordId);
    expect(text(spy, "im-say")).toBe("Te atraparon. Si adivinás la palabra, ganás.");
    expect(spy.doc.querySelectorAll("#im-choices .im-choice")).toHaveLength(8);
    for (const page of innocents) {
      expect(page.doc.querySelectorAll("#im-choices .im-choice")).toHaveLength(0);
      expect(text(page, "im-say")).toBe(`${names.get(spy)} era el último impostor y está adivinando la palabra.`);
    }
    choiceFor(spy, word.es).click();
    expect(text(spy, "dialog-title")).toBe(`¿Es «${word.es}»?`);
    spy.click("dialog-confirm");
    await until(() => visible(spy, "im-final"), "the result");
    await refresh(...pages);
    for (const page of pages) {
      expect(text(page, "im-winner")).toBe("¡Ganó el impostor!");
      expect(text(page, "im-reason")).toBe("El último impostor adivinó la palabra.");
      expect(text(page, "im-final-word")).toBe(`La palabra era: ${word.es}`);
      expect(text(page, "im-final-impostors")).toBe(`El impostor era ${names.get(spy)}.`);
      expect([visible(page, "im-card"), visible(page, "im-turn")]).toEqual([false, false]);
      expect(page.errors).toEqual([]);
    }
    expect(pages.filter((p) => visible(p, "im-again"))).toEqual([host]);
    host.click("im-again");
    expect([visible(host, "im-config"), visible(host, "im-match")]).toEqual([true, false]); // Papelitos' card is put aside by CSS
    host.submit("im-config");
    await until(() => visible(host, "im-card"), "a new round");
    await refresh(...pages);
    for (const page of pages) expect([visible(page, "im-card"), visible(page, "im-final"), visible(page, "im-news")]).toEqual([true, false, false]);
  });

  it("a tie is voted again between the tied, and a second tie costs a life; an early close counts what arrived", async () => {
    const { host, pages } = await playing(["Ana", "Beto", "Carla", "Dani"]);
    const [ana, beto, carla, dani] = pages;
    await openVote(host, pages);
    await vote(ana, "Beto");
    await vote(beto, "Ana");
    await vote(carla, "Beto");
    await vote(dani, "Ana");
    await refresh(...pages);
    expect(text(host, "im-headline")).toBe("Desempate");
    expect(text(host, "im-news-text")).toMatch(/^Empate entre (Ana, Beto|Beto, Ana)\. Voten otra vez, solo entre ellos\.$/);
    expect([...carla.doc.querySelectorAll("#im-choices .im-choice")].map((b) => b.textContent).sort()).toEqual(["Ana", "Beto"]);

    await vote(ana, "Beto");
    await vote(beto, "Ana");
    await refresh(host);
    expect(text(host, "im-vote-count")).toBe("Votaron 2 de 4.");
    host.click("im-close-vote");
    host.click("dialog-confirm");
    await until(() => text(host, "im-lives") === "Vidas del grupo: 0 de 1" || visible(host, "im-final"), "the second tie");
    await refresh(...pages);
    for (const page of pages) {
      expect(text(page, "im-winner")).toBe("¡Ganó el impostor!");
      expect(text(page, "im-reason")).toBe("Al grupo se le acabaron las vidas.");
      expect(text(page, "im-news-text")).toBe("Empate otra vez: nadie sale y el grupo pierde una vida.");
    }
  });

  it("leaves out whoever was unticked, and says so on their phone", async () => {
    const { host, guests, pages } = await table(["Ana", "Beto", "Carla", "Dani"]);
    host.click("im-prepare");
    expect(text(host, "im-lives-hint")).toBe("4 personas: el grupo tiene 1 vida. El primer error termina la partida.");
    const boxes = () => [...host.doc.querySelectorAll<HTMLInputElement>("#im-players input")];
    boxes()[3].click();
    boxes()[2].click();
    expect(text(host, "im-lives-hint")).toBe("Se necesitan al menos 3 personas.");
    expect((host.$("im-start") as HTMLButtonElement).disabled).toBe(true);
    boxes()[2].click();
    host.submit("im-config");
    await until(() => visible(host, "im-card"), "dealt");
    await refresh(...pages);
    expect(text(host, "im-table-title")).toBe("En la partida (3)");
    expect(card(guests[2])).toBe("No estás en esta partida.");
    await openVote(host, pages);
    expect(guests[2].doc.querySelectorAll("#im-choices .im-choice")).toHaveLength(0);
  });

  it("can be cancelled: both games are offered again and the invitation comes back", async () => {
    const { host, pages } = await playing(["Ana", "Beto", "Carla"]);
    host.click("im-cancel-match");
    host.click("dialog-confirm");
    await until(() => visible(host, "im-idle"), "cancelled");
    await refresh(...pages);
    for (const page of pages) {
      expect([visible(page, "im-idle"), visible(page, "game"), visible(page, "im-match"), visible(page, "invite-card")]).toEqual([true, true, false, true]);
      expect(page.errors).toEqual([]);
    }
  });

  it("switching to English translates a match already on screen, and names stay plain text", async () => {
    const evil = "<b>Zed</b>";
    const { host, pages } = await playing(["Ana", evil, "Carla"]);
    await openVote(host, pages);
    host.click(host.doc.querySelector('[data-lang="en"]')!);
    expect(text(host, "im-headline")).toBe("Who is the impostor?");
    expect(text(host, "im-vote-count")).toBe("0 of 3 have voted.");
    expect(text(host, "im-category")).toMatch(/^Category: /);
    expect(header(host)[2]).toBe("Impostor — URBANO Gaming");
    expect([...host.doc.querySelectorAll("#im-choices .im-choice")].map((b) => b.textContent)).toContain(evil);
    expect(host.$("impostor").querySelectorAll("b")).toHaveLength(0);
    expect(host.errors).toEqual([]);
  });
});

describe("two languages", () => {
  const load = () => open(server()).win;

  it("both languages have the same words, and every word the screens ask for exists", () => {
    const win = load();
    const { es, en } = win.UrbanoImpostor.strings as { es: Record<string, string>; en: Record<string, string> };
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    const code = IMPOSTOR_JS.slice(IMPOSTOR_JS.indexOf("function create(api)"));
    const literal = [...code.matchAll(/\bt\("([^"]+)"/g)].map((m) => m[1]).filter((key) => !key.endsWith("."));
    const asked = [...code.matchAll(/confirm\("([^"]+)"/g)].flatMap((m) => [".title", ".body", ".ok"].map((part) => m[1] + part));
    const families = [
      ...["FOOD", "PLACES", "ANIMALS", "HOME", "JOBS", "HONDURAS"].map((id) => `category.${id}`),
      ...["GROUP", "IMPOSTORS", "IMPOSTOR", "NO_LIVES", "GUESSED", "WRONG_GUESS", "GUESS_SKIPPED"].map((id) => `final.${id}`),
    ];
    expect(literal.length + asked.length).toBeGreaterThan(40);
    for (const key of [...literal, ...asked, ...families]) expect(es[key], key).toBeDefined();
  });

  it("the page's own text is the Spanish dictionary, so the first paint never differs", () => {
    const win = load();
    const es = win.UrbanoImpostor.strings.es as Record<string, string>;
    const room = win.UrbanoSala.strings.es as Record<string, string>;
    const doc = new JSDOM(SALA_HTML).window.document;
    const nodes = [...doc.querySelectorAll("[data-im]")];
    expect(nodes.length).toBeGreaterThan(15);
    for (const node of nodes) expect(node.textContent!.trim(), node.getAttribute("data-im")!).toBe(es[node.getAttribute("data-im")!]);
    expect(doc.getElementById("sala-title")!.textContent).toBe(room["head.any.title"]);
    expect(doc.getElementById("sala-lead")!.textContent).toBe(room["head.any.lead"]);
    expect(doc.title).toBe(room["head.any.page"]);
  });

  it("never names a host on screen, in either language (D-11)", () => {
    const { es, en } = load().UrbanoImpostor.strings as { es: Record<string, string>; en: Record<string, string> };
    for (const words of [...Object.values(es), ...Object.values(en)]) expect(words).not.toMatch(/anfitri|\bhost(s|ing)?\b/i);
  });
});
