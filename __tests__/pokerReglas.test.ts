import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import {
  POKER_AWAY_AFTER_TIMEOUTS,
  POKER_CONTINUE_AFTER_MS,
  POKER_FIRST_TURN_EXTRA_MS,
  POKER_MAX_SEATS,
  POKER_TURN_MS,
} from "../lib/gaming/poker/pokerRules";
import { DEFAULT_TOURNAMENT_LEVELS, TOURNAMENT_PRESET_MINUTES, parseTournamentInput } from "../lib/gaming/poker/tournamentRules";

/**
 * The (i) of URBANO Poker and its "how to play" pop-up (public/pokerReglas.js, pokerReglas.css).
 *
 * The words are checked against what the game really does: the numbers against the engine's own constants, the defaults against
 * the host form, and every button or screen name the text quotes against the page that shows it, in each language. A rule written
 * here that drifts from the game fails here.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const SCRIPT = read("public/pokerReglas.js");
const CSS = read("public/pokerReglas.css");

type Lang = "es" | "en";
type Section = { title: string; numbered?: boolean; lines: string[] };
type RuleSet = { words: { how: string; ok: string; close: string }; lead: string; sections: Section[] };

const quiet = () => new VirtualConsole();
const opened: JSDOM[] = [];
afterEach(() => {
  while (opened.length) opened.pop()!.window.close();
});

type Page = { dom: JSDOM; win: any; doc: Document; errors: unknown[] };

/** A page with `buttons` (i) buttons in it and the real script run in it, once the page has loaded (the script waits for that). */
async function page(options: { buttons?: number; lang?: Lang; i18n?: { lang: Lang; listeners: Array<() => void> } } = {}): Promise<Page> {
  const buttons = Array.from({ length: options.buttons ?? 1 }, (_, i) => `<button id="b${i}" data-poker-rules></button>`).join("");
  const dom = new JSDOM(`<!doctype html><html><body><main>${buttons}</main></body></html>`, {
    url: "https://gaming.test/participant.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: quiet(),
  });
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

const rulesOf = (p: Page): Record<Lang, RuleSet> => p.win.UrbanoPokerReglas.rules;
const button = (p: Page, i = 0) => p.doc.getElementById(`b${i}`) as HTMLButtonElement;
const overlay = (p: Page) => p.doc.getElementById("pkr-reglas") as HTMLElement;
const titleOf = (p: Page) => p.doc.getElementById("pkr-title")!.textContent;
const shownText = (p: Page) => p.doc.getElementById("pkr-body")!.textContent!;
const nextTick = () => new Promise((resolve) => setTimeout(resolve, 5));
const wordsOf = (set: RuleSet) => [set.lead, ...set.sections.flatMap((s) => [s.title, ...s.lines])].join(" ");

const RULES: Record<Lang, RuleSet> = (() => {
  const bare = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only", virtualConsole: quiet() });
  bare.window.eval(SCRIPT);
  const rules = JSON.parse(JSON.stringify(bare.window.UrbanoPokerReglas.rules));
  bare.window.close();
  return rules;
})();
const ES = wordsOf(RULES.es);
const EN = wordsOf(RULES.en);

describe("the words of the pop-up", () => {
  it("are in Spanish and English with the same shape, and nothing is empty", async () => {
    const rules = RULES;
    const shape = (lang: Lang) => rules[lang].sections.map((s) => [Boolean(s.numbered), s.lines.length]);
    expect(shape("en")).toEqual(shape("es"));
    for (const lang of ["es", "en"] as const) {
      const set = rules[lang];
      expect(set.words.how && set.words.ok && set.words.close && set.lead).toBeTruthy();
      expect(set.sections.length).toBeGreaterThanOrEqual(6);
      for (const section of set.sections) {
        expect(section.title.trim(), lang).not.toBe("");
        expect(section.lines.length, section.title).toBeGreaterThan(0);
        for (const line of section.lines) expect(line.trim().length, `${lang}: ${section.title}`).toBeGreaterThan(10);
      }
      expect(wordsOf(set)).not.toMatch(/undefined|\{|\}/);
    }
  });

  it("give the numbers the engine uses: seats, turn clock, away rule, who deals next", async () => {
    const turn = POKER_TURN_MS / 1000;
    const first = (POKER_TURN_MS + POKER_FIRST_TURN_EXTRA_MS) / 1000;
    const wait = POKER_CONTINUE_AFTER_MS / 1000;
    expect(POKER_MAX_SEATS).toBe(6);
    expect(ES).toContain(`de 2 a ${POKER_MAX_SEATS} personas`);
    expect(ES).toContain(`(hay ${POKER_MAX_SEATS})`);
    expect(EN).toContain(`2 to ${POKER_MAX_SEATS} people`);
    expect(EN).toContain(`(there are ${POKER_MAX_SEATS})`);
    expect(ES).toContain(`Tenés ${turn} segundos (${first} en la primera decisión`);
    expect(EN).toContain(`You have ${turn} seconds (${first} for the first decision`);
    expect(ES).toContain(`Con ${POKER_AWAY_AFTER_TIMEOUTS} turnos seguidos sin jugar`);
    expect(EN).toContain(`After ${POKER_AWAY_AFTER_TIMEOUTS} turns in a row without playing`);
    expect(ES).toContain(`durante ${wait} segundos`);
    expect(EN).toContain(`for ${wait} seconds`);
  });

  it("give the defaults of the host form: the starting stack and the blinds", async () => {
    const host = read("public/host.html");
    const value = (id: string) => new RegExp(`id="${id}" type="number" value="(\\d+)"`).exec(host)?.[1];
    const [stack, small, big] = [value("cfg-poker-stack"), value("cfg-poker-sb"), value("cfg-poker-bb")];
    expect([stack, small, big]).toEqual(["1000", "5", "10"]);
    expect(ES).toContain(`por defecto ${stack} fichas y ciegas de ${small} y ${big}`);
    expect(EN).toContain(`${stack} chips and blinds of ${small} and ${big} unless changed`);
  });

  it("name the buttons the way each language shows them on the table", async () => {
    const spanish = read("public/sessionSpanish.js");
    const table = read("public/pokerParticipant.js");
    // On the table the actions keep their English names in Spanish too, so the text says exactly those.
    for (const action of ["Fold", "Check", "Bet", "Raise", "All-in"]) {
      expect(table, action).toContain(`"${action}"`);
      expect(spanish, action).toContain(`"${action}": "${action}"`);
      expect(ES, action).toContain(action);
      expect(EN, action).toContain(action);
    }
    expect(table).toMatch(/`Call \$\{fmt\(/); // the button reads "Call 20": it keeps its English name in Spanish too
    expect(ES).toContain("Call:");
    expect(EN).toContain("Call:");
    // Everything else the text quotes in quotation marks is a label from the page, in English and as it is in Spanish.
    const quoted: Array<[english: string, spanishLabel: string]> = [
      ["I'm back", "Volví"],
      ["Start Hand", "Repartir mano"],
      ["End Table", "Cerrar mesa"],
      ["Keep each player's history", "Guardar el historial de cada jugador"],
      ["I'm playing too", "Yo también juego"],
    ];
    for (const [english, spanishLabel] of quoted) {
      expect(spanish, english).toContain(`"${english}": "${spanishLabel}"`);
      expect(ES, english).toContain(`«${spanishLabel}»`);
      expect(EN, english).toContain(`«${english}»`);
    }
    // Where the history is found: the profile's own section names, in each language.
    expect(read("public/urbanoI18n.js")).toContain('"profile.part.heading": "Mis participaciones"');
    expect(read("public/urbanoI18n.js")).toContain('"profile.part.heading": "My participations"');
    expect(ES).toContain("«Mis participaciones»");
    expect(EN).toContain("«My participations»");
  });
});

describe("the tournament tables section", () => {
  const section = (lang: Lang) => RULES[lang].sections.find((s) => s.title === (lang === "es" ? "Mesas de torneo" : "Tournament tables"));
  const text = (lang: Lang) => (section(lang)?.lines ?? []).join(" ");
  const first = DEFAULT_TOURNAMENT_LEVELS[0];
  const { quick, standard, slow } = TOURNAMENT_PRESET_MINUTES;
  const mostAdvancing = POKER_MAX_SEATS - 1;

  it("comes last, after the tables with history, in both languages", async () => {
    expect(RULES.es.sections.map((s) => s.title).slice(-2)).toEqual(["Mesas con historial", "Mesas de torneo"]);
    expect(RULES.en.sections.map((s) => s.title).slice(-2)).toEqual(["Tables with history", "Tournament tables"]);
    expect(section("es")!.lines.length).toBe(6);
    expect(section("en")!.lines.length).toBe(6);
  });

  it("gives the first blinds, the three speeds and the most players that can advance, as the game has them", async () => {
    expect(first).toEqual({ smallBlind: 5, bigBlind: 10 });
    expect(text("es")).toContain(`empiezan en ${first.smallBlind} y ${first.bigBlind}`);
    expect(text("en")).toContain(`start at ${first.smallBlind} and ${first.bigBlind}`);
    expect(text("es")).toContain(`${quick}, ${standard} o ${slow} minutos`);
    expect(text("en")).toContain(`${quick}, ${standard} or ${slow} minutes`);
    expect(text("es")).toContain(`(de 1 a ${mostAdvancing})`);
    expect(text("en")).toContain(`(1 to ${mostAdvancing})`);

    // The engine really starts at that step, offers those speeds and takes that many advancing, and not one more.
    const standardTable = parseTournamentInput({}, POKER_MAX_SEATS);
    expect(standardTable.levels[0]).toEqual(first);
    expect(parseTournamentInput({ preset: "quick" }, POKER_MAX_SEATS).levelMinutes).toBe(quick);
    expect(parseTournamentInput({ preset: "standard" }, POKER_MAX_SEATS).levelMinutes).toBe(standard);
    expect(parseTournamentInput({ preset: "slow" }, POKER_MAX_SEATS).levelMinutes).toBe(slow);
    expect(parseTournamentInput({ advanceCount: 1 }, POKER_MAX_SEATS).advanceCount).toBe(1);
    expect(parseTournamentInput({ advanceCount: mostAdvancing }, POKER_MAX_SEATS).advanceCount).toBe(mostAdvancing);
    expect(() => parseTournamentInput({ advanceCount: mostAdvancing + 1 }, POKER_MAX_SEATS)).toThrow();
    expect(() => parseTournamentInput({ advanceCount: 0 }, POKER_MAX_SEATS)).toThrow();
  });

  it("matches the host form: the speeds, the advance limits and the blinds it says it starts at", async () => {
    const host = read("public/host.html");
    for (const [value, minutes] of Object.entries(TOURNAMENT_PRESET_MINUTES)) {
      expect(host, value).toMatch(new RegExp(`<option value="${value}"[^>]*>${minutes} minutes</option>`));
    }
    expect(host).toContain(`id="cfg-poker-advance" type="number" min="1" max="${mostAdvancing}"`);
    expect(host).toContain(`The blinds start at ${first.smallBlind} / ${first.bigBlind}`);
  });

  it("names the host's settings and the player's screen the way each language shows them", async () => {
    const host = read("public/host.html");
    const spanish = read("public/sessionSpanish.js");
    const table = read("public/pokerParticipant.js");
    const labels: Array<[english: string, spanishLabel: string]> = [
      ["Tournament table", "Mesa de torneo"],
      ["Blinds rise every", "Los blinds suben cada"],
      ["Players who advance", "Jugadores que avanzan"],
      ["Time limit in minutes", "Límite de tiempo en minutos"],
      ["Time left", "Tiempo restante"],
      ["You won the tournament!", "¡Ganaste el torneo!"],
    ];
    for (const [english, spanishLabel] of labels) {
      expect(host + table, english).toContain(english); // the host form, or the player's screen, has it
      expect(spanish, english).toContain(`"${english}": "${spanishLabel}"`);
      expect(text("es"), english).toContain(`«${spanishLabel}»`);
      expect(text("en"), english).toContain(`«${english}»`);
    }
    // The level and the next level are written with their numbers on the screen, and translated by pattern.
    expect(table).toContain("Level ${");
    expect(table).toContain("Next level ${");
    expect(spanish).toContain(String.raw`[/^Level (\d+)$/, "Nivel $1"]`);
    expect(spanish).toContain(String.raw`[/^Next level (\d+) \/ (\d+) in$/, "Siguiente nivel $1 / $2 en"]`);
    expect(text("es")).toContain("«Nivel»");
    expect(text("es")).toContain("«Siguiente nivel»");
    expect(text("en")).toContain("«Level»");
    expect(text("en")).toContain("«Next level»");
  });

  it("says what the screen says about players who stop playing, and points at a section that exists", async () => {
    // The table's own line, and its Spanish: "Players who stop playing still pay the blinds."
    expect(read("public/pokerParticipant.js")).toContain("Players who stop playing still pay the blinds.");
    expect(read("public/sessionSpanish.js")).toContain('"Players who stop playing still pay the blinds.": "Quien deja de jugar sigue pagando los blinds."');
    expect(text("es")).toContain("ponés las ciegas");
    expect(text("en")).toContain("you post the blinds");
    // It sends the reader back to the away rule, so that section has to be there under that name.
    expect(RULES.es.sections.map((s) => s.title)).toContain("Si te tardás");
    expect(RULES.en.sections.map((s) => s.title)).toContain("If you take too long");
    expect(text("es")).toContain("«Si te tardás»");
    expect(text("en")).toContain("«If you take too long»");
  });
});

describe("the (i) button", () => {
  it("gets its round i, its name and its dialog hint, in the page's language", async () => {
    const es = await page();
    expect(button(es).classList.contains("pkr-info")).toBe(true);
    expect(button(es).classList.contains("icon-btn")).toBe(true); // keeps siteShell's pill size off a round button
    expect(button(es).getAttribute("type")).toBe("button");
    expect(button(es).getAttribute("aria-haspopup")).toBe("dialog");
    expect(button(es).querySelector("span")!.textContent).toBe("i");
    expect(button(es).querySelector("span")!.getAttribute("aria-hidden")).toBe("true");
    expect(button(es).getAttribute("aria-label")).toBe("Cómo se juega URBANO Poker");
    expect(button(es).getAttribute("title")).toBe("Cómo se juega URBANO Poker");

    const en = await page({ lang: "en" });
    expect(button(en).getAttribute("aria-label")).toBe("How to play URBANO Poker");
  });

  it("dresses every button of a page once, and a page with none does nothing", async () => {
    const two = await page({ buttons: 2 });
    expect(two.doc.querySelectorAll(".pkr-info").length).toBe(2);
    expect(two.doc.querySelectorAll(".pkr-info span").length).toBe(2);
    expect((await page({ buttons: 0 })).errors).toEqual([]);
  });

  it("follows the language of UrbanoI18n when nothing is stored", async () => {
    const state = { lang: "en" as Lang, listeners: [] as Array<() => void> };
    const p = await page({ i18n: state });
    expect(button(p).getAttribute("aria-label")).toBe("How to play URBANO Poker");
  });
});

describe("the pop-up", () => {
  it("opens from the button with the whole text, in Spanish by default", async () => {
    const p = await page();
    expect(overlay(p)).toBeNull();
    button(p).click();
    expect(overlay(p).hidden).toBe(false);
    expect(overlay(p).querySelector("[role=dialog]")!.getAttribute("aria-modal")).toBe("true");
    expect(overlay(p).querySelector("[role=dialog]")!.getAttribute("aria-labelledby")).toBe("pkr-title");
    expect(titleOf(p)).toBe("Cómo se juega URBANO Poker");
    const set = rulesOf(p).es;
    expect(p.doc.querySelectorAll("#pkr-body h3").length).toBe(set.sections.length);
    expect(p.doc.querySelectorAll("#pkr-body li").length).toBe(set.sections.reduce((n, s) => n + s.lines.length, 0));
    expect(p.doc.querySelectorAll("#pkr-body ol").length).toBe(set.sections.filter((s) => s.numbered).length);
    expect(shownText(p)).toContain(set.lead);
    expect(p.doc.getElementById("pkr-ok")!.textContent).toBe("Entendido");
    expect(p.doc.getElementById("pkr-x")!.getAttribute("aria-label")).toBe("Cerrar");
    expect(p.errors).toEqual([]);
  });

  it("opens in English when the page is in English", async () => {
    const p = await page({ lang: "en" });
    button(p).click();
    expect(titleOf(p)).toBe("How to play URBANO Poker");
    expect(shownText(p)).toContain("No-Limit Hold'em, 2 to 6 people");
    expect(shownText(p)).not.toContain("personas");
    expect(p.doc.getElementById("pkr-ok")!.textContent).toBe("Got it");
  });

  it("puts the focus on its button, and gives it back to the (i) that opened it", async () => {
    const p = await page({ buttons: 2 });
    button(p, 1).click();
    expect(p.doc.activeElement!.id).toBe("pkr-ok");
    p.doc.getElementById("pkr-ok")!.click();
    expect(overlay(p).hidden).toBe(true);
    expect(p.doc.activeElement).toBe(button(p, 1));
  });

  it("closes with the button, the ×, Escape, or a tap beside the sheet, and not with a tap inside it", async () => {
    const p = await page();
    const reopen = () => {
      button(p).click();
      expect(overlay(p).hidden).toBe(false);
    };
    reopen();
    p.doc.getElementById("pkr-x")!.click();
    expect(overlay(p).hidden).toBe(true);

    reopen();
    p.doc.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(overlay(p).hidden).toBe(true);

    reopen();
    overlay(p).querySelector<HTMLElement>("[role=dialog]")!.click();
    expect(overlay(p).hidden).toBe(false);
    overlay(p).click();
    expect(overlay(p).hidden).toBe(true);

    reopen();
    p.doc.getElementById("pkr-ok")!.click();
    expect(overlay(p).hidden).toBe(true);
  });

  it("ignores Escape while it is closed", async () => {
    const p = await page();
    button(p).click();
    p.doc.getElementById("pkr-ok")!.click();
    button(p).focus();
    p.doc.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(overlay(p).hidden).toBe(true);
    expect(p.doc.activeElement).toBe(button(p));
    expect(p.errors).toEqual([]);
  });

  it("changes language while it is open: with the session menu's buttons, and with UrbanoI18n", async () => {
    const p = await page({ lang: "es" });
    p.doc.body.insertAdjacentHTML("beforeend", '<div class="session-langs"><button data-session-lang="en">EN</button></div>');
    button(p).click();
    expect(titleOf(p)).toBe("Cómo se juega URBANO Poker");
    p.win.localStorage.setItem("urbano.lang", "en"); // what sessionSpanish.js does on its own click
    p.doc.querySelector<HTMLElement>("[data-session-lang]")!.click();
    await nextTick();
    expect(titleOf(p)).toBe("How to play URBANO Poker");
    expect(button(p).getAttribute("aria-label")).toBe("How to play URBANO Poker");
    expect(shownText(p)).toContain("2 to 6 people");

    const state = { lang: "es" as Lang, listeners: [] as Array<() => void> };
    const q = await page({ i18n: state });
    button(q).click();
    expect(titleOf(q)).toBe("Cómo se juega URBANO Poker");
    state.lang = "en";
    for (const listener of state.listeners) listener();
    expect(titleOf(q)).toBe("How to play URBANO Poker");
    expect(shownText(q)).toContain("2 to 6 people");
    expect(button(q).getAttribute("aria-label")).toBe("How to play URBANO Poker");
  });

  it("does not stack a second pop-up on a second open", async () => {
    const p = await page({ buttons: 2 });
    button(p, 0).click();
    p.doc.getElementById("pkr-ok")!.click();
    button(p, 1).click();
    expect(p.doc.querySelectorAll("#pkr-reglas").length).toBe(1);
    expect(p.doc.querySelectorAll("#pkr-body h3").length).toBe(rulesOf(p).es.sections.length);
  });
});

describe("the real pages", () => {
  const PAGES: Array<[file: string, buttons: number]> = [
    ["public/poker.html", 1], // the landing page, beside the game's name
    ["public/host.html", 2], // the Poker setup card, and the table's own card once it is open
    ["public/participant.html", 2], // choosing a seat, and at the table
  ];

  for (const [file, buttons] of PAGES) {
    it(`${file} carries the (i), the style and the script`, async () => {
      const html = read(file);
      expect(html.match(/data-poker-rules/g)?.length, file).toBe(buttons);
      expect(html).toContain('<link rel="stylesheet" href="/pokerReglas.css">');
      expect(html.match(/<script src="\/pokerReglas\.js"><\/script>/g)?.length).toBe(1);
      // The script runs after the buttons exist, on the page's own language system when it has one.
      const at = (needle: string) => html.indexOf(needle);
      expect(at('<script src="/pokerReglas.js">')).toBeGreaterThan(at("data-poker-rules"));
      const dom = new JSDOM(html, { virtualConsole: quiet() });
      opened.push(dom);
      expect(dom.window.document.querySelectorAll("button[data-poker-rules]").length).toBe(buttons);
      // Each is a real button of its own, empty (the script gives it its i and its name).
      for (const b of Array.from(dom.window.document.querySelectorAll("button[data-poker-rules]"))) expect(b.textContent!.trim()).toBe("");
    });
  }

  it("the landing page's (i) sits in the hero beside the game's name, the host's in its Poker setup only", async () => {
    const landing = new JSDOM(read("public/poker.html"), { virtualConsole: quiet() });
    opened.push(landing);
    expect(landing.window.document.querySelector(".xp-hero .xp-top button[data-poker-rules], .xp--hero .xp-top button[data-poker-rules]")).not.toBeNull();
    const host = new JSDOM(read("public/host.html"), { virtualConsole: quiet() });
    opened.push(host);
    const hostDoc = host.window.document;
    expect(hostDoc.querySelector("#pokerConfigFields button[data-poker-rules]")).not.toBeNull();
    expect(hostDoc.querySelector("#poker-host-panels button[data-poker-rules]")).not.toBeNull();
    // Nowhere else on the host page, which is shared with the other games.
    for (const b of Array.from(hostDoc.querySelectorAll("button[data-poker-rules]"))) {
      expect(b.closest("#pokerConfigFields, #poker-host-panels")).not.toBeNull();
    }
    const participant = new JSDOM(read("public/participant.html"), { virtualConsole: quiet() });
    opened.push(participant);
    const pdoc = participant.window.document;
    expect(pdoc.querySelector("#poker-panels button[data-poker-rules]")).not.toBeNull();
    expect(pdoc.querySelector("#poker-seat-panel button[data-poker-rules]")).not.toBeNull();
  });

  it("the style has every class the script builds", async () => {
    const classes = new Set<string>();
    for (const match of SCRIPT.matchAll(/el\("[a-z0-9]+",\s*"([^"]+)"/g)) match[1].split(" ").forEach((name) => classes.add(name));
    for (const name of ["pkr-info", "pkr-corner", "pkr-row"]) classes.add(name);
    classes.delete("icon-btn"); // siteShell's own, to keep its pill size off
    expect([...classes].sort()).toEqual(
      ["pkr-actions", "pkr-corner", "pkr-dialog", "pkr-info", "pkr-lead", "pkr-ok", "pkr-overlay", "pkr-row", "pkr-x"].sort()
    );
    // Each class is a whole selector of its own (".pkr-dialogue" is not ".pkr-dialog"), and the dialog's inner rules are there.
    for (const name of classes) expect(CSS, name).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    for (const inner of [".pkr-dialog h2", ".pkr-dialog h3", ".pkr-dialog li", ".pkr-dialog ul", ".pkr-dialog .pkr-lead"]) {
      expect(CSS, inner).toMatch(new RegExp(`${inner.replace(/\./g, "\\.")}(?![\\w-])`));
    }
    expect(CSS).toMatch(/\.pkr-info\s*\{[^}]*width: 44px; height: 44px/s); // small to look at, full size to touch
    expect(CSS).toMatch(/\.pkr-row--top\s*\{[^}]*position: absolute/); // the host setup's (i), beside its back button
    expect(read("public/host.html")).toContain('<div class="pkr-row pkr-row--top"><button type="button" data-poker-rules>');
    expect(CSS).toMatch(/\.pkr-overlay\[hidden\]\s*\{\s*display: none/);
  });

  it("siteShell leaves a round (i) alone, and does not pad the page's other buttons", async () => {
    expect(read("public/siteShell.css")).toContain(":not(.icon-btn)");
  });
});
