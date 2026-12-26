import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

/** The (i) of Trivia and its rules pop-up (public/triviaReglas.js). */

const PUBLIC = join(__dirname, "..", "public");
const SCRIPT = readFileSync(join(PUBLIC, "triviaReglas.js"), "utf8");
const DEFAULT_POINTS = Number(/DEFAULT_POINTS_FOR_CORRECT = (\d+)/.exec(readFileSync(join(__dirname, "..", "lib/session/prepareQuestions.ts"), "utf8"))![1]);

function page(lang?: "en" | "es") {
  const dom = new JSDOM('<!doctype html><html lang="es"><body><div id="row"></div></body></html>', { runScripts: "outside-only", url: "https://gaming.urbanohn.com/trivia.html" });
  if (lang) dom.window.localStorage.setItem("urbano.lang", lang);
  dom.window.eval(SCRIPT);
  const win = dom.window as any;
  const button = win.TriviaReglas.button(dom.window.document.getElementById("row")) as HTMLButtonElement;
  return { dom, win, doc: dom.window.document, button };
}

describe("the (i) of Trivia", () => {
  it("opens how Trivia is played, in Spanish by default, and closes again", () => {
    const { doc, button } = page();
    expect(button.getAttribute("aria-label")).toBe("Reglas de Trivia");
    expect(doc.getElementById("trivia-reglas")!.hidden).toBe(true);
    button.click();
    expect(doc.getElementById("trivia-reglas")!.hidden).toBe(false);
    expect(doc.getElementById("trivia-reglas-title")!.textContent).toBe("Cómo se juega Trivia");
    expect(doc.getElementById("trivia-reglas-body")!.textContent).toContain("Podés cambiar tu respuesta");
    doc.getElementById("trivia-reglas-ok")!.click();
    expect(doc.getElementById("trivia-reglas")!.hidden).toBe(true);
  });

  it("speaks English when that is the menu's language, and follows a change while open", () => {
    const { doc, win, button } = page("en");
    button.click();
    expect(doc.getElementById("trivia-reglas-title")!.textContent).toBe("How to play Trivia");
    win.localStorage.setItem("urbano.lang", "es");
    doc.documentElement.setAttribute("lang", "es");
    return new Promise<void>((resolve) => setTimeout(() => {
      expect(doc.getElementById("trivia-reglas-title")!.textContent).toBe("Cómo se juega Trivia");
      resolve();
    }, 10));
  });

  it("closes with Escape, with the × and with a tap beside the sheet", () => {
    const { doc, win, button } = page();
    for (const close of [
      () => doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })),
      () => doc.getElementById("trivia-reglas-x")!.click(),
      () => doc.getElementById("trivia-reglas")!.click(),
    ]) {
      button.click();
      expect(doc.getElementById("trivia-reglas")!.hidden).toBe(false);
      close();
      expect(doc.getElementById("trivia-reglas")!.hidden).toBe(true);
    }
  });

  it("has both languages in the same shape, and its points are the ones the game gives", () => {
    const { win } = page();
    const { es, en } = win.TriviaReglas.rules;
    expect(es.sections.map((s: any) => [!!s.numbered, s.lines.length])).toEqual(en.sections.map((s: any) => [!!s.numbered, s.lines.length]));
    for (const rules of [es, en]) {
      const text = rules.sections.flatMap((s: any) => s.lines).join(" ");
      expect(text).toContain(String(DEFAULT_POINTS));
    }
  });
});

describe("where the (i) sits", () => {
  const read = (file: string) => readFileSync(join(PUBLIC, file), "utf8");

  it("is on Trivia's page, the host's room card and the player's screen, each loading the script", () => {
    for (const file of ["trivia.html", "host.html", "participant.html"]) expect(read(file)).toContain('<script src="/triviaReglas.js"></script>');
    expect(read("trivia.html")).toContain("TriviaReglas.button(links)");
    expect(read("host.html")).toContain('TriviaReglas.button(document.getElementById("roomCodeCard"), true)');
    expect(read("participant.html")).toContain("setTriviaInfo(!!questionProgress)");
  });

  it("shows on the host only where the big screen shows (a Trivia room), and on the player only while a Trivia question is on", () => {
    expect(read("host.html")).toContain("triviaInfoButton.hidden = !bigScreenAllowed()");
    expect(read("participant.html")).toContain("setTriviaInfo(true)"); // the sign-in a Trivia room asks for
    expect((read("participant.html").match(/setTriviaInfo\(false\)/g) ?? []).length).toBeGreaterThanOrEqual(2); // Quiz and Duel screens
  });
});
