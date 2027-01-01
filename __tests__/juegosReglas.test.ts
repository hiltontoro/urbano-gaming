import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { MATH_CATEGORY_KEY, findCategory } from "../lib/duel/categories";
import { DUEL_RULES } from "../lib/duel/rules";
import { RUTAS_SCENARIOS } from "../lib/gaming/rutas/scenarios";
import { TOWERS_LEVELS } from "../lib/gaming/towers/scenarios";
import { MISTAKE_SECONDS, SUDOKU_LEVELS } from "../lib/sudoku/levels";
import { MAX_GUESSES, WORD_LENGTH } from "../lib/palabra/types";

/**
 * The (i) of URBANO Palabra, Race, Rutas, Towers, Sumazo, Sudoku, Votaciones and the Quiz, and its "how to play" pop-up
 * (public/juegosReglas.js, juegosReglas.css).
 *
 * The words are checked against what the games really do: the numbers against the engines, and every button or screen name the
 * text quotes against the page that shows it. A rule written here that drifts from a game fails here.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const SCRIPT = read("public/juegosReglas.js");
const PAGES = {
  palabra: read("public/palabra.html"),
  race: read("public/race.html"),
  rutas: read("public/rutas.html"),
  towers: read("public/towers.html"),
  "sumazo-solo": read("public/sumazo.html"),
  sudoku: read("public/sudoku.html"),
  voting: read("public/voting.html"),
  duelo: read("public/duelo.html"),
};

type Lang = "es" | "en";
type Game = "palabra" | "race" | "rutas" | "towers" | "sumazo-solo" | "sudoku" | "duelo";
type Section = { title: string; numbered?: boolean; lines: string[] };
type RuleSet = { name: string; lead: string; sections: Section[] };

const quiet = () => new VirtualConsole();
const opened: JSDOM[] = [];
afterEach(() => {
  while (opened.length) opened.pop()!.window.close();
});

const RULES: Record<Lang, Partial<Record<Game, RuleSet>>> = (() => {
  const bare = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only", virtualConsole: quiet() });
  bare.window.eval(SCRIPT);
  const rules = JSON.parse(JSON.stringify(bare.window.UrbanoJuegoReglas.rules));
  bare.window.close();
  return rules;
})();
const wordsOf = (set: RuleSet) => [set.lead, ...set.sections.flatMap((s) => [s.title, ...s.lines])].join(" ");
/** Every «name» (Spanish) or “name” (English) the text quotes. */
const quoted = (set: RuleSet) => [...wordsOf(set).matchAll(/«([^»]+)»|“([^”]+)”/g)].map((m) => m[1] ?? m[2]);

type Page = { dom: JSDOM; win: any; doc: Document; errors: unknown[] };

/** One of the shipped pages, without its own scripts, with the real rules script run in it once the page has loaded. */
async function page(name: keyof typeof PAGES, options: { lang?: Lang; i18n?: { lang: Lang; listeners: Array<() => void> } } = {}): Promise<Page> {
  const dom = new JSDOM(PAGES[name], { url: `https://gaming.test/${name}.html`, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: quiet() });
  opened.push(dom);
  const errors: unknown[] = [];
  dom.window.addEventListener("error", (event: ErrorEvent) => errors.push(event.error ?? event.message));
  if (options.lang) dom.window.localStorage.setItem("urbano.lang", options.lang);
  if (options.i18n) {
    const state = options.i18n;
    dom.window.UrbanoI18n = { getLang: () => state.lang, onChange: (callback: () => void) => state.listeners.push(callback) };
  }
  if (dom.window.document.readyState === "loading") {
    await new Promise((resolve) => dom.window.document.addEventListener("DOMContentLoaded", () => resolve(null)));
  }
  dom.window.eval(SCRIPT);
  return { dom, win: dom.window, doc: dom.window.document, errors };
}

const buttons = (p: Page) => [...p.doc.querySelectorAll<HTMLButtonElement>("[data-juego-reglas]")];
const overlay = (p: Page) => p.doc.getElementById("juego-reglas") as HTMLElement | null;
const titleOf = (p: Page) => p.doc.getElementById("jr-title")!.textContent;
const shownText = (p: Page) => p.doc.getElementById("jr-body")!.textContent!.replace(/\s+/g, " ");
const nextTick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("where the (i) is", () => {
  it.each([
    ["palabra", ["card"]],
    ["race", ["landing-card", "setup-card", "ready-card", "game-card"]],
    ["rutas", ["picker-card", "game-card"]],
    ["towers", ["picker-card", "game-card"]],
    ["sumazo-solo", ["picker-card", "game-card"]],
    ["sudoku", ["picker-card", "game-card"]],
  ] as const)("%s: a button in the corner of each card a person stops at", async (game, cards) => {
    const p = await page(game);
    expect(buttons(p).map((b) => b.parentElement!.id)).toEqual([...cards]);
    for (const button of buttons(p)) {
      expect(button.parentElement!.classList.contains("juego-corner")).toBe(true);
      expect(button.parentElement!.firstElementChild).toBe(button);
      expect(button.hidden).toBe(false);
      expect(button.type).toBe("button");
      expect(button.classList.contains("icon-btn")).toBe(true); // siteShell.css would otherwise make it a pill
      expect(button.textContent).toBe("i");
    }
    expect(p.errors).toEqual([]);
  });

  it("voting: one button, in the top row of the first picture", async () => {
    const p = await page("voting");
    expect(buttons(p)).toHaveLength(1);
    expect(buttons(p)[0].parentElement!.className).toBe("xp-top");
    expect(buttons(p)[0].hidden).toBe(false);
  });

  it.each(Object.keys(PAGES) as Array<keyof typeof PAGES>)("%s loads the script and its styles", (name) => {
    expect(PAGES[name]).toContain('<link rel="stylesheet" href="/juegosReglas.css">');
    expect(PAGES[name].split('<script src="/juegosReglas.js"></script>')).toHaveLength(2);
  });

  it("stays out of sight until the script has given it its shape", () => {
    for (const name of ["palabra", "race", "rutas", "towers", "sumazo-solo", "sudoku", "voting"] as const) {
      const doc = new JSDOM(PAGES[name], { virtualConsole: quiet() }).window.document;
      for (const button of doc.querySelectorAll<HTMLButtonElement>("[data-juego-reglas]")) {
        expect(button.hidden, name).toBe(true);
        expect(button.classList.contains("juego-info") && button.classList.contains("icon-btn"), name).toBe(true);
      }
    }
  });
});

describe("the pop-up", () => {
  it.each(["palabra", "race", "rutas", "towers", "sumazo-solo", "sudoku"] as const)("%s: opens with the game's name and rules, in Spanish by default and in English when chosen", async (game) => {
    for (const [lang, start] of [["es", "Cómo se juega"], ["en", "How to play"]] as const) {
      const p = await page(game, { lang });
      const rules = RULES[lang][game]!;
      expect(buttons(p)[0].getAttribute("aria-label")).toBe(`${start} ${rules.name}`);
      buttons(p)[0].click();
      expect(overlay(p)!.hidden).toBe(false);
      expect(titleOf(p)).toBe(`${start} ${rules.name}`);
      for (const section of rules.sections) for (const line of section.lines) expect(shownText(p)).toContain(line);
      expect(p.errors).toEqual([]);
    }
  });

  it("closes with the button, the ×, Escape or a tap beside it, and the focus goes back to the (i)", async () => {
    const p = await page("rutas");
    const info = buttons(p)[0];
    const ways = [
      () => p.doc.getElementById("jr-ok")!.click(),
      () => p.doc.getElementById("jr-x")!.click(),
      () => p.doc.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      () => overlay(p)!.click(),
    ];
    for (const way of ways) {
      info.click();
      expect(overlay(p)!.hidden).toBe(false);
      (overlay(p)!.firstElementChild as HTMLElement).click(); // a tap on the sheet itself keeps it open
      expect(overlay(p)!.hidden).toBe(false);
      way();
      expect(overlay(p)!.hidden).toBe(true);
      expect(p.doc.activeElement).toBe(info);
    }
  });

  it("follows the page when its language changes while it is open", async () => {
    const i18n = { lang: "es" as Lang, listeners: [] as Array<() => void> };
    const p = await page("race", { i18n });
    buttons(p)[0].click();
    expect(titleOf(p)).toBe("Cómo se juega URBANO Race");
    i18n.lang = "en";
    i18n.listeners.forEach((listener) => listener());
    await nextTick();
    expect(titleOf(p)).toBe("How to play URBANO Race");
    expect(shownText(p)).toContain("Whoever solves it first wins");
    expect(buttons(p)[0].getAttribute("aria-label")).toBe("How to play URBANO Race");
    expect(p.doc.getElementById("jr-ok")!.textContent).toBe("Got it");
  });

  it("Votaciones repeats the page's own steps, so the two cannot disagree", async () => {
    const p = await page("voting");
    buttons(p)[0].click();
    expect(titleOf(p)).toBe("Cómo funciona URBANO Voting");
    const steps = [...p.doc.querySelectorAll(".lp-step")];
    expect(steps.length).toBeGreaterThan(0);
    const lines = [...overlay(p)!.querySelectorAll("ol li")].map((li) => li.textContent);
    expect(lines).toEqual(steps.map((s) => `${s.querySelector("h3")!.textContent}: ${s.querySelector("p")!.textContent}`));
    const know = [...p.doc.querySelectorAll(".lp-know li")].map((li) => li.textContent);
    expect(know.length).toBeGreaterThan(0);
    expect([...overlay(p)!.querySelectorAll("ul li")].map((li) => li.textContent)).toEqual(know);
    // It reads them when it opens: what the page says then is what the pop-up says.
    p.doc.getElementById("jr-ok")!.click();
    p.doc.querySelector(".lp-step p")!.textContent = "Otra cosa.";
    buttons(p)[0].click();
    expect(shownText(p)).toContain("Otra cosa.");
  });
});

describe("the words match the games", () => {
  it("Palabra: the buttons it quotes are the ones its script writes, and its limits are the game's", () => {
    const script = read("public/palabra.js");
    for (const set of [RULES.es.palabra!, RULES.en.palabra!]) {
      expect(quoted(set).length).toBeGreaterThan(1);
      for (const label of quoted(set)) expect(script, label).toContain(`'${label}'`);
    }
    expect([WORD_LENGTH, MAX_GUESSES]).toEqual([5, 6]); // «cinco letras», «seis intentos»
  });

  it("Race: the countdown, the five minutes to be ready and the ten to solve it", () => {
    const projection = read("lib/gaming/race/getProjection.ts");
    const sql = read("supabase/migrations/20260904085843_create_race_functions.sql");
    expect(projection).toContain("READINESS_WINDOW_MS = 5 * 60 * 1000;");
    expect(projection).toContain("RUNNING_WINDOW_MS = 10 * 60 * 1000;");
    expect(sql).toContain("interval '3 seconds'");
    expect(sql).toContain("interval '5 minutes'");
    expect(sql).toContain("interval '10 minutes'");
    expect(wordsOf(RULES.es.race!)).toContain("cuenta de 3 segundos");
    expect(wordsOf(RULES.es.race!)).toContain("5 minutos");
    expect(wordsOf(RULES.es.race!)).toContain("10 minutos");
    expect(wordsOf(RULES.en.race!)).toContain("3-second countdown");
    expect(wordsOf(RULES.en.race!)).toContain("5 minutes");
    expect(wordsOf(RULES.en.race!)).toContain("10 minutes");
  });

  it("Race: every name it quotes is on the screen, in each language", () => {
    const spanish = read("public/puzzleLanguage.js");
    const es = quoted(RULES.es.race!);
    const en = quoted(RULES.en.race!);
    expect(es.length).toBeGreaterThan(3);
    for (const label of es) expect(spanish, label).toContain(`:'${label}'`);
    for (const label of en) expect(PAGES.race, label).toContain(label);
  });

  it("Rutas: a piece that cannot be moved is one nobody has to get out, and the names it quotes are on the screen", () => {
    // The page gives a drag only to the required pieces; the rest are fixed and only block.
    expect(PAGES.rutas).toContain("if (piece.isRequired) attachDragHandlers(el, piece);");
    expect(RUTAS_SCENARIOS.some((s) => s.pieces.some((piece) => !piece.isRequired))).toBe(true);
    expect(RUTAS_SCENARIOS.some((s) => s.pieces.some((piece) => piece.footprint.width * piece.footprint.height === 2))).toBe(true);
    const spanish = read("public/puzzleLanguage.js");
    for (const label of quoted(RULES.es.rutas!)) expect(spanish, label).toContain(`:'${label}'`);
    for (const label of quoted(RULES.en.rutas!)) expect(PAGES.rutas, label).toContain(`>${label}</button>`);
  });

  it("Towers: every level states its fewest moves, and the names it quotes are the ones on its page", () => {
    // The rules promise «cuántos eran los mínimos» at the end of any level.
    expect(TOWERS_LEVELS.every((l) => typeof l.knownMinimumMoves === "number")).toBe(true);
    // The page is written in English and shown in Spanish by puzzleLanguage.js: each set of rules quotes what its reader sees.
    const spanish = read("public/puzzleLanguage.js");
    const es = quoted(RULES.es.towers!);
    const en = quoted(RULES.en.towers!);
    expect(es.length).toBeGreaterThan(1);
    expect(en.length).toBeGreaterThan(1);
    for (const label of es) expect(spanish, label).toContain(`:'${label}'`);
    for (const label of en) expect(PAGES.towers, label).toContain(label);
  });

  it("Sumazo alone: the names it quotes are the ones on its page", () => {
    const spanish = read("public/puzzleLanguage.js");
    const es = quoted(RULES.es["sumazo-solo"]!);
    const en = quoted(RULES.en["sumazo-solo"]!);
    expect(es.length).toBeGreaterThan(3);
    expect(en.length).toBeGreaterThan(3);
    for (const label of es) expect(spanish, label).toContain(`:'${label}'`);
    // The words of the board's counters are set by the page's script; the buttons are in the page.
    const english = PAGES["sumazo-solo"] + read("public/sumazo-solo.js");
    for (const label of en) expect(english, label).toContain(label);
  });

  it("Sudoku: what a wrong number costs, its tiers and the names it quotes are the game's", () => {
    const spanish = read("public/puzzleLanguage.js");
    const es = wordsOf(RULES.es.sudoku!);
    const en = wordsOf(RULES.en.sudoku!);
    expect(es).toContain(`suma ${MISTAKE_SECONDS} segundos a tu tiempo.`);
    expect(en).toContain(`adds ${MISTAKE_SECONDS} seconds to your time.`);
    expect(es).toContain("desde «Fácil» hasta «Maestro»");
    expect([SUDOKU_LEVELS[0].tier, SUDOKU_LEVELS[SUDOKU_LEVELS.length - 1].tier]).toEqual(["easy", "master"]);
    expect(quoted(RULES.es.sudoku!).length).toBeGreaterThan(3);
    for (const label of quoted(RULES.es.sudoku!)) expect(spanish, label).toContain(`:'${label}'`);
    // The tiers are set by the page's script; the buttons are in the page.
    const english = PAGES.sudoku + read("public/sudoku.js");
    for (const label of quoted(RULES.en.sudoku!)) expect(english, label).toContain(label);
  });

  it("the Quiz: questions to choose, seconds each, the written answer and the names it quotes", () => {
    const text = wordsOf(RULES.es.duelo!);
    const english = wordsOf(RULES.en.duelo!);
    const counts = DUEL_RULES.questionCounts;
    const [first, last] = [counts.slice(0, -1).join(", "), counts[counts.length - 1]];
    expect(text).toContain(`cuántas preguntas: ${first} o ${last}.`);
    expect(english).toContain(`how many questions: ${first} or ${last}.`);
    expect(text).toContain(`${DUEL_RULES.roundMs / 1000} segundos`);
    expect(english).toContain(`${DUEL_RULES.roundMs / 1000} seconds`);
    expect(text).toContain(`en ${findCategory(MATH_CATEGORY_KEY)!.label} se escribe el número`);
    expect(english).toContain("in Math you type the number");
    const script = read("public/duelo.js");
    expect(script).toContain('matematicas: "Math"'); // what the Quiz page calls that category in English
    expect(quoted(RULES.en.duelo!)).toHaveLength(quoted(RULES.es.duelo!).length);
    for (const label of [...quoted(RULES.es.duelo!), ...quoted(RULES.en.duelo!)]) expect(script, label).toContain(`"${label}"`);
  });

  it("the Quiz goes by that name, the one the Home and «Cambiar de juego» use, in both languages", async () => {
    for (const [lang, start] of [["es", "Cómo se juega"], ["en", "How to play"]] as const) {
      const p = await page("duelo", { lang });
      const card = p.doc.createElement("section");
      card.innerHTML = "<h2>Quiz</h2>";
      p.doc.body.appendChild(card);
      p.win.UrbanoJuegoReglas.corner(card, "duelo");
      card.querySelector<HTMLButtonElement>("button")!.click();
      expect(titleOf(p)).toBe(`${start} Quiz`);
      for (const section of RULES[lang].duelo!.sections) for (const line of section.lines) expect(shownText(p)).toContain(line);
      expect(shownText(p)).not.toMatch(/duelo/i);
    }
  });
});
