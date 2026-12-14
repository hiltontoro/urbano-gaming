import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/** public/sessionSpanish.js: Spanish shown over the host and join screens. It changes what is read, never what is sent. */
const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const SOURCE = read("sessionSpanish.js");
const tick = () => new Promise((r) => setTimeout(r, 20));

function load(body: string, stored?: string) {
  const dom = new JSDOM(`<!doctype html><body><div class="brand"></div>${body}</body>`, { url: "https://gaming.example/participant.html", runScripts: "outside-only" });
  const window = dom.window as any;
  window.HTMLDialogElement.prototype.showModal = function () {};
  if (stored) window.localStorage.setItem("urbano.lang", stored);
  window.eval(SOURCE);
  const q = (selector: string) => window.document.querySelector(selector);
  return { window, q, pick: (lang: string) => q(`[data-session-lang="${lang}"]`).click() };
}

describe("Spanish on the host and join screens", () => {
  it("is Spanish by default, and the menu puts the English back and remembers it", () => {
    const page = load(`<h2>Join the game</h2><input placeholder="e.g. Alex"><button id="j">Join</button>`);
    expect(page.q("h2").textContent).toBe("Entrá al juego");
    expect(page.q("input").getAttribute("placeholder")).toBe("p. ej. Alex");
    page.pick("en");
    expect(page.q("h2").textContent).toBe("Join the game");
    expect(page.q("input").getAttribute("placeholder")).toBe("e.g. Alex");
    expect(page.window.localStorage.getItem("urbano.lang")).toBe("en");
    page.pick("es");
    expect(page.q("#j").textContent).toBe("Entrar");
  });

  it("respects a saved choice of English", () => {
    expect(load("<h2>Join the game</h2>", "en").q("h2").textContent).toBe("Join the game");
  });

  it("translates what the page writes later, including sentences with names and numbers", async () => {
    const page = load(`<p id="a"></p><p id="b"></p>`);
    page.q("#a").textContent = "Question 2 of 5";
    page.q("#b").textContent = "Waiting for Ana to act";
    await tick();
    expect(page.q("#a").textContent).toBe("Pregunta 2 de 5");
    expect(page.q("#b").textContent).toBe("Esperando a Ana");
    page.q("#a").textContent = "Question 3 of 5";
    await tick();
    expect(page.q("#a").textContent).toBe("Pregunta 3 de 5");
  });

  it("leaves people's own words and option values as they are", () => {
    const page = load(`<ul class="participant-list"><li id="n">Home</li></ul><button class="option-btn" id="o">Yes</button><select><option>Home</option></select>`);
    expect(page.q("#n").textContent).toBe("Home");
    expect(page.q("#o").textContent).toBe("Yes");
    expect(page.q("option").value).toBe("Home");
  });

  it("offers the way back to the portal only to whoever came from it", () => {
    expect(load("").q('.session-menu a[href="/admin.html"]')).toBeNull();
    const dom = new JSDOM(`<!doctype html><body><div class="brand"></div></body>`, { url: "https://gaming.example/host.html?experience=quiz&from=admin", runScripts: "outside-only" });
    const window = dom.window as any;
    window.HTMLDialogElement.prototype.showModal = function () {};
    window.eval(SOURCE);
    expect(window.document.querySelector('.session-menu a[href="/admin.html"]').textContent).toBe("← Administración");
  });

  it("is loaded by both screens", () => {
    for (const page of ["host.html", "participant.html"]) expect(read(page)).toContain('<script src="/sessionSpanish.js"></script>');
  });
});
