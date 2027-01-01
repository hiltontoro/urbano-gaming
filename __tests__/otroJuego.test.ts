import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * «Cambiar de juego» (public/otroJuego.js) in the language chosen on the site. How a proposal travels between two
 * phones is in vsNextGame.test.ts; here the server is a stand-in and only the words are looked at.
 */

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const windows: Array<{ close(): void }> = [];
afterEach(() => {
  while (windows.length) windows.pop()!.close();
});

type Offer = { game: string; code: string; mine: boolean; status: "PENDING" | "DECLINED" } | null;

/** `lang` loads the site's language module first, as the pages do; without it, the page is one that does not have it. */
function page(options: { lang?: "es" | "en"; offer?: Offer; address?: string; session?: Record<string, unknown> } = {}) {
  const dom = new JSDOM("<body><main></main></body>", { url: "https://gaming.test" + (options.address ?? "/radar.html"), runScripts: "outside-only", pretendToBeVisual: true });
  windows.push(dom.window);
  const win = dom.window as any;
  for (const [key, value] of Object.entries(options.session ?? {})) win.sessionStorage.setItem(key, JSON.stringify(value));
  win.fetch = vi.fn(async () => ({ status: 200, json: async () => ({ rivalName: null, offer: options.offer ?? null }) }));
  if (options.lang) {
    win.eval(read("public/urbanoI18n.js"));
    win.UrbanoI18n.setLang(options.lang);
  }
  win.eval(read("public/otroJuego.js"));
  const doc: Document = win.document;
  const main = doc.querySelector("main")!;
  const said = () => main.textContent!.replace(/\s+/g, " ").trim();
  const buttons = () => [...main.querySelectorAll("button")].map((b) => b.textContent);
  const show = (node: Node) => void main.appendChild(node);
  const result = () => show(win.OtroJuego.result({ family: "radar", token: "t", current: "radar", code: "ABC234", match: 1, rival: "Luis" }));
  return { win, doc, main, said, buttons, show, result };
}

const press = (main: Element, label: string) => [...main.querySelectorAll("button")].find((b) => b.textContent === label)!.click();

describe("the picker", () => {
  it("is in Spanish, with «vos», on a page without the language module", () => {
    const p = page();
    p.result();
    expect(p.buttons()).toEqual(["Cambiar de juego"]);
    press(p.main, "Cambiar de juego");
    expect(p.said()).toContain("¿A qué querés jugar con Luis?");
    expect(p.main.querySelector(".oj-games")!.getAttribute("aria-label")).toBe("Elegí el juego");
    expect(p.buttons()).toEqual(["Ajedrez", "Tic Tac Toe", "Quiz", "4 en línea", "Cruza", "Cerrar"]);
  });

  it("is drawn again, still open, when the language changes", () => {
    const p = page({ lang: "es" });
    p.result();
    press(p.main, "Cambiar de juego");
    expect(p.said()).toContain("¿A qué querés jugar con Luis?");

    p.win.UrbanoI18n.setLang("en");
    expect(p.said()).toContain("What do you want to play with Luis?");
    expect(p.main.querySelector(".oj-games")!.getAttribute("aria-label")).toBe("Choose the game");
    expect(p.buttons()).toEqual(["Chess", "Tic Tac Toe", "Quiz", "4 in a row", "Cruza", "Close"]);

    p.win.UrbanoI18n.setLang("es");
    expect(p.buttons()).toEqual(["Ajedrez", "Tic Tac Toe", "Quiz", "4 en línea", "Cruza", "Cerrar"]);
  });
});

describe("a proposal", () => {
  it("is asked in the chosen language, and follows a change", async () => {
    const p = page({ lang: "en", offer: { game: "cuatro", code: "XYZ234", mine: false, status: "PENDING" } });
    p.result();
    await vi.waitFor(() => expect(p.said()).toContain("Luis wants to play 4 in a row."));
    expect(p.buttons()).toEqual(["Accept", "Not now"]);

    p.win.UrbanoI18n.setLang("es");
    expect(p.said()).toContain("Luis propone jugar 4 en línea.");
    expect(p.buttons()).toEqual(["Aceptar", "Ahora no"]);
  });

  it("speaks to who creates the room and waits in it, a username written exactly as it is", async () => {
    const rival = "$&{game}"; // nothing in a name is read as part of the sentence
    const p = page({
      lang: "es",
      address: "/linea.html?juego=cuatro&cambio=1",
      session: { "urbano.vs.next.intent": { family: "radar", token: "t", rival, game: "cuatro", from: { game: "radar", code: "ABC234" }, at: Date.now() } },
    });
    p.show(p.win.OtroJuego.intro("cuatro"));
    expect(p.said()).toBe(`Creá la partida y a ${rival} le llega la invitación.`);
    p.win.UrbanoI18n.setLang("en");
    expect(p.said()).toBe(`Create the game and ${rival} gets the invite.`);

    p.win.OtroJuego.created("cuatro", "QQQ234");
    p.main.textContent = "";
    p.show(p.win.OtroJuego.waiting("QQQ234"));
    await vi.waitFor(() => expect(p.said()).toBe(`Invite sent to ${rival}. Waiting for their answer…`));
    p.win.UrbanoI18n.setLang("es");
    expect(p.said()).toBe(`Invitación enviada a ${rival}. Esperando su respuesta…`);
  });
});
