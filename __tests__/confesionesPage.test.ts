import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import {
  CONFESIONES_JS,
  closePages,
  guestJoins,
  hostWithRoom,
  open,
  ROOM,
  SALA_HTML,
  server,
  until,
  type Page,
  type Server,
} from "./helpers/salaHarness";

/** URBANO Confesiones on the Sala screen, on several phones at once. See helpers/salaHarness.ts for what is real here. */

afterEach(closePages);

// ---- helpers -------------------------------------------------------------

const NAMES = ["Ana", "Beto", "Carla", "Dani"];

/** The server behind each phone of a test. */
const servers = new WeakMap<Page, Server>();
const serverOf = (page: Page) => servers.get(page)!;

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
  const host = await hostWithRoom(srv, names[0], { url: "/sala.html?juego=confesiones" });
  const guests: Page[] = [];
  for (const name of names.slice(1)) guests.push(await guestJoins(srv, name));
  await host.refresh();
  for (const page of [host, ...guests]) servers.set(page, srv);
  return { srv, host, guests, pages: [host, ...guests] };
}

const levelInput = (page: Page, level: number) => page.doc.querySelector<HTMLInputElement>(`#cf-levels input[value="${level}"]`)!;

async function deal(host: Page, pages: Page[], level?: number) {
  host.click("cf-prepare");
  if (level !== undefined) levelInput(host, level).click();
  host.submit("cf-config");
  await until(() => visible(host, "cf-phrase-card"), "dealt");
  await refresh(...pages);
}

async function playing(names: string[] = NAMES, level?: number) {
  const t = await table(names);
  await deal(t.host, t.pages, level);
  return t;
}

const choice = (page: Page, answer: "YES" | "NO") => page.doc.querySelector<HTMLButtonElement>(`#cf-choices [data-answer="${answer}"]`);

/** One person taps an answer; waits until the server has taken it. */
async function answer(page: Page, which: "YES" | "NO") {
  await page.refresh();
  const before = page.calls.length;
  choice(page, which)!.click();
  await until(() => {
    const sent = page.calls.findIndex((c, i) => i >= before && c.path === "/api/party/confesiones/answer");
    return sent !== -1 && page.calls.slice(sent + 1).some((c) => c.path === "/api/party/room");
  }, "taken");
}

const stored = async (srv: Server) => (await srv.repo.getLatestConfesionesMatch((await srv.repo.getRoomByCode(ROOM))!.id))!.match;
const tokenOf = (page: Page) => page.seats().seats[ROOM].token as string;

/** Everybody answers; whoever is named in `yes` says «sí». */
async function everyoneAnswers(pages: Page[], names: string[], yes: string[]) {
  for (let i = 0; i < pages.length; i++) await answer(pages[i], yes.includes(names[i]) ? "YES" : "NO");
  await refresh(...pages);
}

// ---- tests ---------------------------------------------------------------

describe("choosing the game", () => {
  it("the header follows the link, and the room offers its games with the asked one first", async () => {
    const asked = open(server(), { url: "/sala.html?juego=confesiones" });
    await until(() => asked.view() === "entry", "entry");
    expect(header(asked)).toEqual(["/confesiones-mark.svg", "URBANO Confesiones", "Confesiones — URBANO Gaming"]);
    expect(asked.errors).toEqual([]);

    const { host, guests, pages } = await table(["Ana", "Beto", "Carla"]);
    expect([visible(host, "cf-idle"), visible(host, "pp-idle"), visible(host, "im-idle"), visible(host, "pz-idle")]).toEqual([true, true, true, true]);
    expect(host.$("games").getAttribute("data-current")).toBe("CONFESIONES");
    expect([visible(guests[0], "cf-idle"), visible(guests[0], "cf-prepare")]).toEqual([true, false]);

    await deal(host, pages);
    for (const page of pages) {
      expect([visible(page, "cf-match"), visible(page, "cf-idle"), visible(page, "game"), visible(page, "im-idle")]).toEqual([true, false, false, false]);
      expect(header(page)[1]).toBe("URBANO Confesiones");
      expect(page.errors).toEqual([]);
    }
  });

  it("steps aside while another game's match is on (the card hiding while one is being prepared is CSS, checked in a real browser)", async () => {
    const { host, guests, pages } = await table(["Ana", "Beto"]);
    host.click("pp-prepare");
    host.submit("pp-config");
    await until(() => visible(host, "pp-match"), "a Papelitos match");
    await refresh(...pages);
    for (const page of [host, ...guests]) {
      expect(visible(page, "cf-idle")).toBe(false);
      expect(header(page)[1]).toBe("URBANO Papelitos");
      expect(page.errors).toEqual([]);
    }
  });
});

describe("preparing a match (CF-3, CF-4)", () => {
  it("offers the three spice levels and says who plays", async () => {
    const { host, guests } = await table();
    host.click("cf-prepare");
    const labels = [...host.doc.querySelectorAll("#cf-levels .cf-level")].map((row) => row.textContent);
    expect(labels).toHaveLength(3);
    expect(labels[0]).toContain("Suave");
    expect(labels[1]).toContain("Picante");
    expect(labels[2]).toContain("Muy picante");
    expect(labels[2]).toContain("mayores de edad");
    expect(levelInput(host, 1).checked).toBe(true);
    expect(text(host, "cf-config-hint")).toBe("4 personas, 10 frases. Cada «sí» da una letra de PECADO; con las seis quedás fuera.");
    expect(visible(guests[0], "cf-config")).toBe(false);

    const boxes = () => [...host.doc.querySelectorAll<HTMLInputElement>("#cf-players input")];
    boxes()[3].click();
    expect(text(host, "cf-config-hint")).toContain("3 personas");
    boxes()[2].click();
    expect(text(host, "cf-config-hint")).toBe("Se necesitan al menos 3 personas.");
    expect((host.$("cf-start") as HTMLButtonElement).disabled).toBe(true);
  });

  it("deals the match at the chosen level to every phone", async () => {
    const { pages, srv } = await playing(NAMES, 2);
    expect((await stored(srv)).startLevel).toBe(2);
    for (const page of pages) {
      expect(text(page, "cf-progress")).toBe("Frase 1 de 10");
      expect(text(page, "cf-level")).toContain("Picante");
      expect(text(page, "cf-level")).not.toContain("Muy");
      expect(text(page, "cf-phrase")).toMatch(/^Yo nunca /);
      expect(visible(page, "cf-timer")).toBe(true);
      expect(Number(text(page, "cf-timer"))).toBeGreaterThan(15);
      expect(page.doc.querySelectorAll("#cf-choices button")).toHaveLength(2);
      // The site shell shrinks every button that does not opt out: the two answers must keep their own size.
      for (const answer of page.doc.querySelectorAll("#cf-choices button")) expect(answer.classList.contains("tile")).toBe(true);
      expect(text(page, "cf-table-title")).toBe("En la partida (4)");
      expect(page.doc.querySelectorAll("#cf-seats li")).toHaveLength(4);
    }
    expect(readFileSync("public/siteShell.css", "utf8")).toContain(":not(.tile)");
  });
});

describe("answering in secret (CF-5, CF-14)", () => {
  it("my answer is mine: the others only see that I have answered", async () => {
    const { pages, host, guests } = await playing();
    await answer(host, "YES");
    expect(text(host, "cf-say")).toBe("Respondiste: «Yo sí lo he hecho». Esperando a los demás.");
    expect([...host.doc.querySelectorAll<HTMLButtonElement>("#cf-choices button")].map((b) => b.disabled)).toEqual([true, true]);
    expect(host.doc.querySelector("#cf-choices .cf-choice--mine")!.getAttribute("data-answer")).toBe("YES");

    await refresh(...pages);
    expect(text(guests[0], "cf-count")).toBe("Han respondido 1 de 4.");
    expect(text(guests[0], "cf-say")).toBe("Respondé en secreto y sin cambiar. Si no respondés a tiempo, cuenta como «sí».");
    expect(guests[0].doc.querySelector("#cf-choices .cf-choice--mine")).toBeNull();
    expect([...guests[0].doc.querySelectorAll("#cf-seats .cf-answered")].map((n) => n.textContent)).toEqual(["✓ respondió"]);
    // the server's answer to this phone never carried anybody else's answer
    expect(guests[0].calls.filter((c) => c.path === "/api/party/confesiones")).not.toHaveLength(0);
    expect(JSON.stringify(await serverOf(guests[0]).env.confesiones.read(tokenOf(guests[0])))).not.toMatch(/"YES"|"NO"/);
  });

  it("when everybody has answered it shows who got a letter, and only the host moves on", async () => {
    const { pages, host, guests } = await playing();
    await everyoneAnswers(pages, NAMES, ["Ana"]);
    for (const page of pages) {
      expect(visible(page, "cf-news")).toBe(true);
      expect(text(page, "cf-news-lines")).toBe("Suma una letra: Ana.");
      expect(page.doc.querySelectorAll("#cf-choices button")).toHaveLength(0);
      expect(visible(page, "cf-timer")).toBe(false);
    }
    const lit = (page: Page) => [...page.doc.querySelectorAll("#cf-seats li")].map((li) => li.querySelectorAll(".cf-letter--on").length);
    expect(lit(guests[1])).toEqual([1, 0, 0, 0]);
    expect([...host.doc.querySelectorAll("#cf-seats li:first-child .cf-letter")].map((n) => n.textContent).join("")).toBe("PECADO");
    expect([visible(host, "cf-next"), visible(host, "cf-next-box"), visible(host, "cf-reveal")]).toEqual([true, true, false]);
    expect([visible(guests[0], "cf-next"), visible(guests[0], "cf-next-box")]).toEqual([false, false]);
    expect(text(guests[0], "cf-say")).toBe("Esperando la siguiente frase.");
    // whoever deals the next phrase has the button, not a line telling them to wait
    expect(visible(host, "cf-say")).toBe(false);
  });

  it("brings a phone back to a new phrase once, however far down it was reading", async () => {
    const { pages, host, guests } = await playing();
    await everyoneAnswers(pages, NAMES, []);
    let brought = 0;
    guests[0].$("cf-phrase-card").scrollIntoView = () => {
      brought += 1;
    };
    await refresh(guests[0]);
    expect(brought).toBe(0); // nothing to answer while the result is on screen
    host.click("cf-next");
    await until(() => text(host, "cf-progress") === "Frase 2 de 10", "next phrase");
    await refresh(...pages);
    await refresh(guests[0]);
    expect(brought).toBe(1);
    await answer(guests[0], "NO");
    expect(brought).toBe(1);
  });

  it("the host picks the next phrase's level, and everybody sees it", async () => {
    const { pages, host, guests } = await playing(NAMES, 1);
    await everyoneAnswers(pages, NAMES, []);
    expect(text(host, "cf-news-lines")).toBe("Nadie suma letra. ¡Qué santos!");
    const picks = [...host.doc.querySelectorAll<HTMLButtonElement>("#cf-next-levels .cf-pick")];
    expect(picks.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    // The site shell shrinks every button that does not opt out: the three level keys must keep their own size.
    for (const pick of picks) expect(pick.classList.contains("tile")).toBe(true);
    host.click(host.doc.querySelector('#cf-next-levels [data-level="3"]')!);
    expect(host.doc.querySelector('#cf-next-levels [data-level="3"]')!.getAttribute("aria-pressed")).toBe("true");
    host.click("cf-next");
    await until(() => text(host, "cf-progress") === "Frase 2 de 10", "next phrase");
    await refresh(...pages);
    for (const page of [host, guests[2]]) {
      expect(text(page, "cf-level")).toContain("Muy picante");
      expect(visible(page, "cf-news")).toBe(false);
      expect(page.doc.querySelectorAll("#cf-choices button")).toHaveLength(2);
    }
  });

  it("whoever runs the room can reveal early, after confirming, and the silent ones count as «sí»", async () => {
    const { pages, host } = await playing();
    await answer(host, "NO");
    host.click("cf-reveal");
    host.click("dialog-confirm");
    await until(() => visible(host, "cf-news"), "revealed");
    await refresh(...pages);
    expect(text(host, "cf-news-lines")).toContain("Sin responder a tiempo");
    expect(text(host, "cf-news-lines")).toContain("Suman una letra: Beto, Carla, Dani.");
    expect((await stored(serverOf(host))).phase).toBe("REVEAL");
  });
});

describe("time (CF-7)", () => {
  it("every phone tells the server when the time is up, and the phrase is revealed", async () => {
    const { srv, pages, host, guests } = await playing();
    await answer(host, "NO");
    srv.clock.offset += 25_000;
    await until(() => visible(guests[0], "cf-news") || guests.some((g) => g.posts("/time-up").length > 0), "time-up sent");
    await until(() => pages.every((p) => p.posts("/time-up").length >= 1), "every phone told the server");
    await refresh(...pages);
    expect((await stored(srv)).phase).toBe("REVEAL");
    for (const page of pages) {
      expect(visible(page, "cf-news")).toBe(true);
      expect(text(page, "cf-news-lines")).toContain("Sin responder a tiempo (cuenta como «sí»): Beto, Carla, Dani.");
      expect(page.errors).toEqual([]);
    }
    // each phone said it once for this phrase
    for (const page of pages) expect(page.posts("/time-up")).toHaveLength(1);
  });
});

describe("time, when a phone's clock is ahead of the server's", () => {
  it("asks again after the end the server reports, so the phrase still gets revealed and kept", async () => {
    const { srv, pages } = await playing(["Ana", "Beto", "Carla"]);
    // All three phones run 3 s ahead of the server from now on, so they think time is up before the server does.
    for (const page of pages) {
      const before = page.win.Date.now;
      page.win.Date.now = () => before() + 3000;
    }
    srv.clock.offset += 18_500;
    await until(() => pages.every((p) => p.posts("/time-up").length >= 2), "every phone asked a second time", 6000);
    const match = await stored(srv);
    expect(match.phase).toBe("REVEAL");
    expect(match.last).toMatchObject({ seq: 1, yesIds: [] });
    for (const page of pages) expect(page.errors).toEqual([]);
  }, 10_000);
});

describe("the letters and the end (CF-6 to CF-10)", () => {
  it("six «sí» leave somebody out; the others play on to the end and the winners are named", async () => {
    const { srv, host, pages, guests } = await playing(NAMES, 1);
    const matchId = (await stored(srv)).id;
    const service = srv.env.confesiones;
    const tokens = pages.map(tokenOf);
    for (let n = 1; n <= 10; n++) {
      if (n === 7) {
        // phrase 7 is on the table, Ana has her sixth letter and nobody has answered yet
        await refresh(...pages);
        expect(text(host, "cf-say")).toBe("Quedaste fuera: tenés las seis letras. Podés mirar, sin responder.");
        expect(host.doc.querySelectorAll("#cf-choices button")).toHaveLength(0);
        expect(guests[0].doc.querySelectorAll("#cf-choices button")).toHaveLength(2);
        expect(text(guests[0], "cf-count")).toBe("Han respondido 0 de 3.");
        expect(host.doc.querySelector("#cf-seats li:first-child .sala-badge")!.textContent).toBe("fuera");
        expect(host.doc.querySelectorAll("#cf-seats li:first-child .cf-letter--on")).toHaveLength(6);
      }
      for (let i = 0; i < 4; i++) {
        if (i === 0 && n > 6) continue; // Ana is out
        await service.answer(tokens[i], matchId, n, i === 0 ? "YES" : "NO");
      }
      if (n === 6) {
        await refresh(guests[0]);
        expect(text(guests[0], "cf-news-lines")).toContain("¡Queda fuera! Ana");
      }
      if (n < 10) await service.next(tokens[0], matchId, n, undefined);
    }
    await refresh(...pages);
    for (const page of pages) {
      expect(visible(page, "cf-final")).toBe(true);
      expect(visible(page, "cf-phrase-card")).toBe(false);
      expect(text(page, "cf-winner")).toBe("¡Ganan Beto, Carla, Dani!");
      expect(text(page, "cf-reason")).toBe("Se jugaron las 10 frases.");
      expect(text(page, "cf-final-out")).toBe("Pecadores (las seis letras): Ana.");
      expect(visible(page, "cf-final-top")).toBe(true);
      expect(text(page, "cf-final-top")).toMatch(/^La frase más confesada \(1\): Yo nunca /);
      expect(page.errors).toEqual([]);
    }
    expect([visible(host, "cf-again"), visible(host, "cf-final-wait")]).toEqual([true, false]);
    expect([visible(guests[0], "cf-again"), visible(guests[0], "cf-final-wait")]).toEqual([false, true]);
    expect(host.doc.querySelectorAll("#cf-cancel-match:not([hidden])")).toHaveLength(0);
  });

  it("says only «¡Empate!» when everybody ends level, and the host can set up another game", async () => {
    const { srv, host, pages } = await playing(["Ana", "Beto", "Carla"]);
    const matchId = (await stored(srv)).id;
    const tokens = pages.map(tokenOf);
    for (let n = 1; n <= 10; n++) {
      for (const token of tokens) await srv.env.confesiones.answer(token, matchId, n, "NO");
      if (n < 10) await srv.env.confesiones.next(tokens[0], matchId, n, undefined);
    }
    await refresh(...pages);
    expect(text(host, "cf-winner")).toBe("¡Empate!");
    expect(visible(host, "cf-final-out")).toBe(false);
    expect(visible(host, "cf-final-top")).toBe(false);
    host.click("cf-again");
    expect(visible(host, "cf-config")).toBe(true);
    expect(levelInput(host, 1).checked).toBe(true);
    host.submit("cf-config");
    await until(() => visible(host, "cf-phrase-card"), "another game");
    expect(text(host, "cf-progress")).toBe("Frase 1 de 10");
  });

  it("can be cancelled: the games are offered again and the invitation comes back", async () => {
    const { host, pages } = await playing(["Ana", "Beto", "Carla"]);
    host.click("cf-cancel-match");
    host.click("dialog-confirm");
    await until(() => visible(host, "cf-idle"), "cancelled");
    await refresh(...pages);
    for (const page of pages) {
      expect([visible(page, "cf-idle"), visible(page, "game"), visible(page, "cf-match"), visible(page, "invite-card")]).toEqual([true, true, false, true]);
      expect(page.errors).toEqual([]);
    }
  });
});

describe("two languages", () => {
  const load = () => open(server()).win;

  it("switching to English translates a match already on screen, and names stay plain text", async () => {
    const evil = "<b>Zed</b>";
    const { host, pages } = await playing(["Ana", evil, "Carla"], 2);
    await refresh(...pages);
    host.click(host.doc.querySelector('[data-lang="en"]')!);
    expect(text(host, "cf-progress")).toBe("Phrase 1 of 10");
    expect(text(host, "cf-phrase")).toMatch(/^Never have I ever /);
    expect(text(host, "cf-level")).toContain("Spicy");
    expect(text(host, "cf-count")).toBe("0 of 3 have answered.");
    expect(header(host)[2]).toBe("Confesiones — URBANO Gaming");
    expect([...host.doc.querySelectorAll("#cf-seats .sala-member-name")].map((n) => n.textContent)).toContain(evil);
    expect(host.$("confesiones").querySelectorAll("b")).toHaveLength(0);
    expect(host.errors).toEqual([]);
  });

  it("both languages have the same words, and every word the screens ask for exists", () => {
    const win = load();
    const { es, en } = win.UrbanoConfesiones.strings as { es: Record<string, string>; en: Record<string, string> };
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    const code = CONFESIONES_JS.slice(CONFESIONES_JS.indexOf("function create(api)"));
    const literal = [...code.matchAll(/\bt\("([^"]+)"/g)].map((m) => m[1]).filter((key) => !key.endsWith("."));
    const asked = [...code.matchAll(/confirm\("([^"]+)"/g)].flatMap((m) => [".title", ".body", ".ok"].map((part) => m[1] + part));
    const families = [
      ...[1, 2, 3].flatMap((level) => [`level.${level}`, `level.${level}.d`]),
      ...["YES", "NO"].map((id) => `answer.${id}`),
      ...["COMPLETED", "ONE_LEFT", "NONE_LEFT"].map((id) => `final.${id}`),
    ];
    expect(literal.length + asked.length).toBeGreaterThan(20);
    for (const key of [...literal, ...asked, ...families]) expect(es[key], key).toBeDefined();
  });

  it("the page's own text is the Spanish dictionary, so the first paint never differs", () => {
    const win = load();
    const es = win.UrbanoConfesiones.strings.es as Record<string, string>;
    const room = win.UrbanoSala.strings.es as Record<string, string>;
    const doc = new JSDOM(SALA_HTML).window.document;
    const nodes = [...doc.querySelectorAll("[data-cf]")];
    expect(nodes.length).toBeGreaterThan(10);
    for (const node of nodes) expect(node.textContent!.trim(), node.getAttribute("data-cf")!).toBe(es[node.getAttribute("data-cf")!]);
    expect(room["head.CONFESIONES.title"]).toBe("URBANO Confesiones");
    expect(doc.getElementById("sala-title")!.textContent).toBe(room["head.any.title"]);
  });

  it("never names a host on screen, in either language (D-11)", () => {
    const { es, en } = load().UrbanoConfesiones.strings as { es: Record<string, string>; en: Record<string, string> };
    for (const words of [...Object.values(es), ...Object.values(en)]) expect(words).not.toMatch(/anfitri|\bhost(s|ing)?\b/i);
  });
});
