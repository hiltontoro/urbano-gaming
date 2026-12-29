// The "Cómo se juega" button of URBANO Score and its pop-up (public/scoreReglas.js).
import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { maxLadderLevel, THREE_LEVEL_PREDICTION_CONTRACT } from "@/lib/gaming/predictions/prizeLadder";

const read = (file: string) => readFileSync(path.join(__dirname, "..", "public", file), "utf8");

function open(lang: "es" | "en" = "es") {
  const dom = new JSDOM(`<button id="btn-score-rules"><span>i</span><span></span></button>`, { runScripts: "outside-only" });
  const win = dom.window as any;
  let current = lang;
  const listeners: Array<() => void> = [];
  win.UrbanoI18n = { getLang: () => current, onChange: (fn: () => void) => listeners.push(fn) };
  win.eval(read("scoreReglas.js"));
  const doc = dom.window.document;
  const byId = (id: string) => doc.getElementById(id) as HTMLElement;
  return { doc, win, byId, setLang: (next: "es" | "en") => { current = next; listeners.forEach((fn) => fn()); } };
}

describe("the rules of URBANO Score", () => {
  it("opens from the button and closes with the button, the cross, Escape and the backdrop", () => {
    const page = open();
    const overlay = page.byId("reglas");
    expect(overlay.hidden).toBe(true);
    const closers = [
      () => page.byId("reglas-ok").click(),
      () => page.byId("reglas-x").click(),
      () => page.doc.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Escape" })),
      () => overlay.click(),
    ];
    for (const close of closers) {
      page.byId("btn-score-rules").click();
      expect(overlay.hidden).toBe(false);
      close();
      expect(overlay.hidden).toBe(true);
    }
  });

  it("speaks the page's language, in both with the same sections", () => {
    const page = open();
    const shape = () => Array.from(page.byId("reglas-body").querySelectorAll("ul, ol")).map((list) => list.children.length);
    const spanish = shape();
    expect(page.byId("reglas-title").textContent).toBe("Cómo se juega URBANO Score");
    page.setLang("en");
    expect(page.byId("reglas-title").textContent).toBe("How to play URBANO Score");
    expect(page.byId("btn-score-rules").textContent).toBe("iHow to play");
    expect(shape()).toEqual(spanish);
  });

  // New football matches have three levels; the four-level ones are not offered any more.
  it("says the three football levels and nothing about who scores first", () => {
    expect(maxLadderLevel(THREE_LEVEL_PREDICTION_CONTRACT)).toBe(3);
    const text = open().byId("reglas-body").textContent!;
    expect(text).toContain("Son tres niveles");
    expect(text).not.toMatch(/cuatro|anota primero/);
  });

  it("is on the Score page, which loads its script", () => {
    const html = read("soccer-predictions.html");
    expect(html).toContain('id="btn-score-rules"');
    expect(html.indexOf('<script src="/scoreReglas.js"></script>')).toBeGreaterThan(html.indexOf('id="btn-score-rules"'));
  });

  // siteShell.css gives every button a pill shape unless it opts out with "tile": without it the sport squares turn into circles.
  it("keeps the sport squares out of the shared pill rule", () => {
    const tiles = new JSDOM(read("soccer-predictions.html")).window.document.querySelectorAll(".sport-tile");
    expect(tiles.length).toBe(4);
    for (const tile of Array.from(tiles)) expect(tile.classList.contains("tile")).toBe(true);
    expect(read("siteShell.css")).toContain(":not(.tile)");
  });
});
