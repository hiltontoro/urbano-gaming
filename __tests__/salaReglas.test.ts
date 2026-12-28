import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { ANSWER_SECONDS, MAX_PLAYERS as CF_MAX, MIN_PLAYERS as CF_MIN, PENALTY_WORD, PHRASES_PER_MATCH } from "../lib/confesiones/types";
import { groupLives } from "../lib/impostor/match";
import { GUESS_OPTION_COUNT, MAX_PLAYERS as IM_MAX, MIN_PLAYERS as IM_MIN } from "../lib/impostor/types";
import { MAX_PLAYERS as PA_MAX, MIN_PLAYERS as PA_MIN, MIN_TEAM_SIZE as PA_TEAM, MIN_TEAMS as PA_TEAMS, ROUND_COUNT } from "../lib/papelitos/types";
import {
  DEFAULT_TURNS_PER_TEAM,
  MAX_PLAYERS as PZ_MAX,
  MAX_TEAMS,
  MAX_TURNS_PER_TEAM,
  MIN_TEAM_SIZE,
  MIN_TEAMS,
  TURN_SECONDS_OPTIONS,
} from "../lib/pizarrazo/types";
import { MAX_PLAYERS as PJ_MAX, MIN_PLAYERS as PJ_MIN } from "../lib/purapaja/types";
import { closePages, guestJoins, hostWithRoom, open, SALA_HTML, server, until, type Page } from "./helpers/salaHarness";

/** The (i) of each minigame and its rules pop-up (public/reglas.js), on the real Sala screen. */

afterEach(closePages);

const GAMES: Array<[game: string, idle: string, setup: string, name: string]> = [
  ["PAPELITOS", "pp-idle", "pp-config", "Papelitos"],
  ["IMPOSTOR", "im-idle", "im-config", "Impostor"],
  ["PIZARRAZO", "pz-idle", "pz-config", "Pizarrazo"],
  ["CONFESIONES", "cf-idle", "cf-config", "Confesiones"],
  ["PURA_PAJA", "pj-idle", "pj-config", "Pura Paja"],
];

const info = (page: Page, card: string) => page.$(card).querySelector<HTMLButtonElement>(":scope > .sala-info")!;
const headerInfo = (page: Page) => page.$("sala-info") as HTMLButtonElement;
const popup = (page: Page) => page.$("reglas");
const title = (page: Page) => page.$("reglas-title").textContent;
const body = (page: Page) => page.$("reglas-body").textContent!;
const rules = (page: Page) => page.win.UrbanoReglas.rules as Record<"es" | "en", any>;
const wordsOf = (page: Page, lang: "es" | "en", game: string): string => {
  const r = rules(page)[lang][game];
  return [r.lead, ...r.sections.flatMap((s: any) => [s.title, ...s.lines])].join(" ");
};

function visible(page: Page, id: string) {
  for (let node: HTMLElement | null = page.$(id); node; node = node.parentElement) if (node.hidden) return false;
  return true;
}

describe("the (i) of each game", () => {
  it("every game the room knows has rules, in both languages with the same shape", async () => {
    const page = open(server());
    await until(() => page.view() === "entry", "entry");
    const inHeader = Object.keys(page.win.UrbanoSala.strings.es)
      .map((key) => /^head\.([A-Z_]+)\.title$/.exec(key)?.[1])
      .filter(Boolean)
      .sort();
    expect(inHeader).toEqual(GAMES.map(([game]) => game).sort());
    for (const lang of ["es", "en"] as const) {
      expect(Object.keys(rules(page)[lang]).filter((key) => key !== "words").sort()).toEqual(inHeader);
    }
    for (const [game] of GAMES) {
      const shape = (lang: "es" | "en") => rules(page)[lang][game].sections.map((s: any) => [Boolean(s.numbered), s.lines.length]);
      expect(shape("en"), game).toEqual(shape("es"));
    }
    expect(page.errors).toEqual([]);
  });

  it("is on each game's card and setup, and opens that game's rules", async () => {
    const host = await hostWithRoom(server());
    for (const [game, idle, setup, name] of GAMES) {
      for (const card of [idle, setup]) expect(info(host, card).getAttribute("aria-label"), card).toBe(`Cómo se juega ${name}`);
      info(host, idle).click();
      expect(popup(host).hidden).toBe(false);
      expect(title(host)).toBe(`Cómo se juega ${name}`);
      for (const section of rules(host).es[game].sections) for (const line of section.lines) expect(body(host)).toContain(line);
      host.click("reglas-ok");
      expect(popup(host).hidden).toBe(true);
    }
    expect(host.errors).toEqual([]);
  });

  it("is in the header when the page is about one game, even before joining", async () => {
    const fromLink = open(server(), { url: "/sala.html?juego=confesiones" });
    await until(() => fromLink.view() === "entry", "entry");
    expect(headerInfo(fromLink).hidden).toBe(false);
    headerInfo(fromLink).click();
    expect(title(fromLink)).toBe("Cómo se juega Confesiones");
    expect(fromLink.doc.querySelector(".reglas-back")).toBeNull(); // not reached from the list
    expect(fromLink.errors).toEqual([]);
  });

  it("on the first screen, with no game chosen, lists every game, each one tap from its rules and back", async () => {
    const page = open(server());
    await until(() => page.view() === "entry", "entry");
    expect(headerInfo(page).hidden).toBe(false);
    expect(headerInfo(page).getAttribute("aria-label")).toBe("Cómo se juega");
    const rows = () => [...popup(page).querySelectorAll<HTMLButtonElement>(".reglas-game")];
    const row = (game: string) => rows().find((node) => node.getAttribute("data-game") === game)!;
    headerInfo(page).click();
    expect(title(page)).toBe("Cómo se juega");
    expect(rows().map((node) => node.textContent)).toEqual(GAMES.map(([, , , name]) => name));
    expect(page.$("reglas-ok").textContent).toBe("Cerrar");
    for (const [game, , , name] of GAMES) {
      row(game).click();
      expect(popup(page).hidden).toBe(false);
      expect(title(page)).toBe(`Cómo se juega ${name}`);
      for (const section of rules(page).es[game].sections) for (const line of section.lines) expect(body(page)).toContain(line);
      expect(page.$("reglas-ok").textContent).toBe("Entendido");
      const back = popup(page).querySelector<HTMLButtonElement>(".reglas-back")!;
      expect(page.doc.activeElement).toBe(back);
      back.click();
      expect(title(page)).toBe("Cómo se juega");
      expect(page.doc.activeElement).toBe(row(game));
    }
    row("PURA_PAJA").click();
    page.click("reglas-x"); // closed on a game, it opens at the list again
    headerInfo(page).click();
    expect(title(page)).toBe("Cómo se juega");

    page.click(page.doc.querySelector('[data-lang="en"]')!);
    expect(title(page)).toBe("How to play");
    expect(body(page)).toContain("Pick a game.");
    expect(page.$("reglas-ok").textContent).toBe("Close");
    row("IMPOSTOR").click();
    expect(popup(page).querySelector(".reglas-back")!.textContent).toBe("‹ All games");
    expect(page.errors).toEqual([]);
  });

  it("shows in that list the mark each game wears in the header", async () => {
    const door = open(server());
    await until(() => door.view() === "entry", "entry");
    headerInfo(door).click();
    const listed = Array.from(door.doc.querySelectorAll(".reglas-game")).map((one) => one.getAttribute("data-game"));
    expect(listed).toEqual(GAMES.map(([game]) => game)); // Sumazo is a solo game, not one of the room's
    expect(door.doc.documentElement.innerHTML).not.toMatch(/sumazo/i);
    for (const slug of ["papelitos", "impostor", "pizarrazo", "confesiones", "pura-paja"]) {
      const page = open(server(), { url: `/sala.html?juego=${slug}` });
      await until(() => page.view() === "entry", "entry");
      const game = headerInfo(page).getAttribute("data-rules");
      const inList = door.doc.querySelector(`.reglas-game[data-game="${game}"] img`)!.getAttribute("src");
      expect(inList, slug).toBe(page.$("sala-mark").getAttribute("src"));
    }
  });

  it("follows the game the room is playing, on every phone, and polling leaves it open", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const beto = await guestJoins(srv, "Beto");
    const carla = await guestJoins(srv, "Carla");
    await host.refresh();
    expect(headerInfo(beto).hidden).toBe(true);
    host.click("im-prepare");
    host.submit("im-config");
    await until(() => visible(host, "im-match"), "dealt");
    await beto.refresh();
    expect(headerInfo(beto).hidden).toBe(false);
    headerInfo(beto).click();
    expect(title(beto)).toBe("Cómo se juega Impostor");

    host.click("im-cancel-match");
    host.click("dialog-confirm");
    await until(() => !visible(host, "im-match"), "cancelled");
    await beto.refresh();
    await carla.refresh();
    expect(popup(beto).hidden).toBe(false); // what someone is reading stays on screen
    expect(title(beto)).toBe("Cómo se juega Impostor");
    expect(headerInfo(beto).hidden).toBe(true);
    expect([...host.errors, ...beto.errors, ...carla.errors]).toEqual([]);
  });

  it("closes with its button, the ×, Escape or a tap beside it, and gives the focus back", async () => {
    const host = await hostWithRoom(server());
    const button = info(host, "pj-idle");
    const escape = () => host.doc.dispatchEvent(new host.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    for (const close of [() => host.click("reglas-ok"), () => host.click("reglas-x"), escape, () => host.click("reglas")]) {
      button.click();
      expect(popup(host).hidden).toBe(false);
      expect(host.doc.activeElement).toBe(host.$("reglas-ok"));
      host.click("reglas-body"); // a tap inside is not a tap beside
      expect(popup(host).hidden).toBe(false);
      close();
      expect(popup(host).hidden).toBe(true);
      expect(host.doc.activeElement).toBe(button);
    }
    expect(host.errors).toEqual([]);
  });

  it("speaks the language of the page, also while open", async () => {
    const host = await hostWithRoom(server(), "Ana", { url: "/sala.html?juego=pura-paja" });
    headerInfo(host).click();
    expect(title(host)).toBe("Cómo se juega Pura Paja");
    host.click(host.doc.querySelector('[data-lang="en"]')!);
    expect(title(host)).toBe("How to play Pura Paja");
    expect(body(host)).toContain("Two truths and a lie.");
    expect(host.$("reglas-ok").textContent).toBe("Got it");
    expect(headerInfo(host).getAttribute("aria-label")).toBe("How to play Pura Paja");
    expect(host.errors).toEqual([]);
  });
});

describe("what the rules say", () => {
  it("uses the numbers the games are built with", async () => {
    const page = open(server());
    await until(() => page.view() === "entry", "entry");
    const says = (game: string, es: string[], en: string[]) => {
      for (const words of es) expect(wordsOf(page, "es", game), `${game} es`).toContain(words);
      for (const words of en) expect(wordsOf(page, "en", game), `${game} en`).toContain(words);
    };
    says(
      "PAPELITOS",
      [`${PA_MIN} a ${PA_MAX} personas`, `al menos ${PA_TEAMS} equipos, de ${PA_TEAM} personas`, `${ROUND_COUNT} rondas`],
      [`${PA_MIN} to ${PA_MAX} people`, `At least ${PA_TEAMS} teams are formed, with ${PA_TEAM} people`, `${ROUND_COUNT} rounds`]
    );
    says(
      "IMPOSTOR",
      [`${IM_MIN} a ${IM_MAX} personas`, "cada 5 personas", `entre ${GUESS_OPTION_COUNT}`],
      [`${IM_MIN} to ${IM_MAX} people`, "every 5 people", `out of ${GUESS_OPTION_COUNT}`]
    );
    expect([groupLives(5), groupLives(6), groupLives(10), groupLives(11)]).toEqual([1, 2, 2, 3]);
    const [first, second, third] = TURN_SECONDS_OPTIONS;
    says(
      "PIZARRAZO",
      [`${MIN_TEAMS * MIN_TEAM_SIZE} a ${PZ_MAX} personas`, `de ${MIN_TEAMS} a ${MAX_TEAMS}`, `${first}, ${second} o ${third} segundos`, `de 1 a ${MAX_TURNS_PER_TEAM} turnos (normalmente ${DEFAULT_TURNS_PER_TEAM})`],
      [`${MIN_TEAMS * MIN_TEAM_SIZE} to ${PZ_MAX} people`, `${MIN_TEAMS} to ${MAX_TEAMS}`, `${first}, ${second} or ${third} seconds`, `1 to ${MAX_TURNS_PER_TEAM} turns (usually ${DEFAULT_TURNS_PER_TEAM})`]
    );
    says(
      "CONFESIONES",
      [`${CF_MIN} a ${CF_MAX} personas`, `${ANSWER_SECONDS} segundos`, PENALTY_WORD, `las ${PENALTY_WORD.length} letras`, `${PHRASES_PER_MATCH} frases`],
      [`${CF_MIN} to ${CF_MAX} people`, `${ANSWER_SECONDS} seconds`, PENALTY_WORD, `all ${PENALTY_WORD.length} letters`, `${PHRASES_PER_MATCH} phrases`]
    );
    says("PURA_PAJA", [`${PJ_MIN} a ${PJ_MAX} personas`], [`${PJ_MIN} to ${PJ_MAX} people`]);
  });

  it("never names a host (D-11)", async () => {
    const page = open(server());
    await until(() => page.view() === "entry", "entry");
    for (const lang of ["es", "en"] as const)
      for (const [game] of GAMES) expect(wordsOf(page, lang, game), `${game} ${lang}`).not.toMatch(/anfitri|\bhost/i);
  });

  it("is loaded by the page before the room's own script", () => {
    const srcs = [...new JSDOM(SALA_HTML).window.document.querySelectorAll("script")].map((n) => n.getAttribute("src"));
    expect(srcs.indexOf("/reglas.js")).toBeGreaterThanOrEqual(0);
    expect(srcs.indexOf("/reglas.js")).toBeLessThan(srcs.indexOf("/sala.js"));
  });
});

describe("Sumazo, a solo game since 2026-12-28", () => {
  // jsdom does not navigate: it reports each attempt. Where it lands is seen in a browser.
  const leaves = (page: Page) => page.errors.some((error) => error.includes("navigation"));

  it("sends an old link to it as a room game to its own page, without asking the room anything", () => {
    const page = open(server(), { url: "/sala.html?juego=sumazo" });
    expect(leaves(page)).toBe(true);
    expect(page.calls).toEqual([]);
  });

  it("keeps an invitation to a room, whatever game it names", async () => {
    const page = open(server(), { url: "/sala.html?sala=ABC234&juego=sumazo" });
    await until(() => page.view() === "entry", "entry");
    expect(leaves(page)).toBe(false);
  });
});

