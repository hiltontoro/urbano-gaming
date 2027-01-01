import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { closePages, guestJoins, hostWithRoom, SALA_HTML, server } from "./helpers/salaHarness";
import { prepare, refresh, text, visible } from "./helpers/papelitosTable";

/**
 * The screen audit of 2026-12-30, on the solo games, the Sala and Level 33: what was fixed stays fixed. No network, no database:
 * the pages run as shipped against answers made here (the Sala against the real handlers on in-memory storage).
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const markup = (page: string) => read(page).replace(/<script[\s\S]*?<\/script>/g, "");

const opened: JSDOM[] = [];
afterEach(() => {
  closePages();
  while (opened.length) opened.pop()!.window.close();
});

async function until(condition: () => boolean, what = "condition") {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("timed out waiting for " + what);
}

function page(file: string, url: string) {
  const dom = new JSDOM(markup(file), { url, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  opened.push(dom);
  const win = dom.window as any;
  return { win, doc: win.document as Document };
}

/** public/towers.html or public/rutas.html for somebody signed out, with the server's answers given by `answer`. */
function puzzle(game: "towers" | "rutas", answer: (url: string) => [number, unknown], session: Record<string, string> = {}) {
  const { win, doc } = page(`public/${game}.html`, `https://gaming.test/${game}.html`);
  for (const [key, value] of Object.entries(session)) win.sessionStorage.setItem(key, value);
  const scrolled: string[] = [];
  win.Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id);
  };
  win.fetch = async (url: string) => {
    const [status, body] = url.startsWith("/niveles/") ? [200, JSON.parse(read("public" + url))] : answer(url);
    return { ok: status < 300, status, json: async () => body };
  };
  const inline = [...read(`public/${game}.html`).matchAll(/<script>\n([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  expect(inline).toHaveLength(1);
  win.eval(read("public/puzzleLevels.js"));
  win.eval(inline[0]);
  return { win, doc, scrolled };
}

describe("the solo games say their name once (H69, H21)", () => {
  it.each([
    ["towers", "URBANO Towers"],
    ["rutas", "URBANO Rutas"],
    ["sudoku", "URBANO Sudoku"],
    ["sumazo", "URBANO Sumazo"],
    ["palabra", "URBANO Palabra"],
  ])("%s: one title, which the shared frame puts under the URBANO header", (game, name) => {
    const { win, doc } = page(`public/${game}.html`, `https://gaming.test/${game}.html`);
    win.eval(read("public/siteShell.js"));
    expect([...doc.querySelectorAll("h1")].map((title) => title.textContent)).toEqual([name]);
    expect(doc.querySelector(".ug-page-intro h1")!.textContent).toBe(name);
    expect(doc.querySelector("header.shell-header .brand img.ug-logo")).not.toBeNull();
    expect(doc.querySelector(".ug-page-intro svg")).toBeNull(); // Rutas carried an old drawing of the logo beside its name
  });
});

describe("a level that does not open says so where the player is looking (H20)", () => {
  it.each(["towers", "rutas"] as const)("%s: above the list, and the screen goes there", async (game) => {
    const { win, doc, scrolled } = puzzle(game, () => [500, {}]);
    await until(() => doc.querySelector("#levels .lv-level") !== null, "the list");
    const note = doc.getElementById("start-error")!;
    expect(note.compareDocumentPosition(doc.getElementById("levels")!) & win.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    doc.querySelector<HTMLButtonElement>("#levels .lv-level")!.click();
    await until(() => !note.hidden, "the message");
    expect(note.textContent).toBe("Could not start the level. Check your connection and try again.");
    expect(scrolled).toContain("start-error");
  });
});

describe("Rutas, a solved level opened again (H24)", () => {
  it("shows the time it took, not the time since it was started", async () => {
    const level = JSON.parse(read("public/niveles/rutas.json"))[0];
    const attempt = {
      currentPiecePositions: Object.fromEntries(level.pieces.map((piece: { pieceId: string }) => [piece.pieceId, "CLEARED"])),
      actionHistory: [],
      startedAt: "2026-01-01T10:00:00.000Z",
      completedAt: "2026-01-01T10:00:42.000Z",
      outcome: "COMPLETE",
      moveCount: 2,
    };
    const { doc } = puzzle("rutas", (url) => (url === "/api/gaming/rutas/attempts/a1" ? [200, attempt] : [404, {}]), {
      urbano_rutas_attempt_id: "a1",
      urbano_rutas_scenario_id: level.scenarioId,
    });
    await until(() => doc.getElementById("terminal-banner")!.style.display === "block", "the solved level");
    expect(doc.getElementById("hud-time")!.textContent).toBe("0:42");
  });
});

describe("Palabra with the profile unfinished (H26)", () => {
  it.each([
    ["es", "Terminar mi perfil"],
    ["en", "Finish my profile"],
  ])("%s: asks to finish it, not to sign in again", async (language, words) => {
    const { win, doc } = page("public/palabra.html", "https://gaming.test/palabra.html");
    win.__auth = {
      getState: async () => ({ status: "profile_incomplete" }),
      onIdentityChange: async () => {},
      onIdentityReset: async () => {},
      onRememberedMemberWrong: () => {},
      getAccessToken: async () => null,
      attachSignInButton: () => {},
    };
    win.UrbanoI18n = { getLang: () => language, onChange: () => {} };
    // As in a browser: urbanoAuth.js declares `const UrbanoAuth`, which is a global name and not a property of window.
    win.eval("const UrbanoAuth = window.__auth;\n" + read("public/palabra.js"));
    await until(() => !doc.getElementById("gate")!.hidden, "the card");
    expect(doc.getElementById("gate-title")!.textContent).toBe(words);
    expect(doc.getElementById("btn-gate")!.textContent).toBe(words);
  });
});

describe("Level 33 (H68, H40/H71, H64)", () => {
  const game = read("public/level33.html");
  const info = read("public/level33-info.html");

  it("speaks with vos, like the rest of the app", () => {
    const tu = /\b(?:Vuelve|Revisa|Elige|Escribe|Inventa|Toca|Súbete|Prepárate|Escanea|quieres|puedes|Puedes|tienes|tiras|eliges|miras|detienes)\b|\(tú\)|\bpara ti\b/;
    for (const source of [game, info]) expect(source.match(tu)?.[0] ?? "").toBe("");
    expect(game).toContain("¿Cómo querés jugar?");
    expect(info).toContain("Creá la sala y compartí el código");
  });

  it("keeps gold off its main button", () => {
    const rule = /^\s*button \{([^}]*)\}/m.exec(game)![1];
    expect(rule).toContain("background:var(--ink)");
    expect(rule).not.toContain("gold");
  });

  it("says, only with English chosen, that the game is in Spanish", () => {
    for (const source of [game, info]) {
      const doc = new JSDOM(source.replace(/<script[\s\S]*?<\/script>/g, "")).window.document;
      const note = doc.querySelector(".es-only")!;
      expect(note.textContent).toBe("Level 33 is in Spanish for now.");
      expect(note.getAttribute("lang")).toBe("en");
      expect(source).toMatch(/\.es-only \{ display: ?none;/);
      expect(source).toMatch(/html\[lang="en"\] \.es-only \{ display: ?block; \}/);
      expect(source).toContain("/urbanoI18n.js"); // what writes the chosen language on <html>
    }
  });
});

describe("waiting in a Sala (H22)", () => {
  it("says once, above the games, who chooses one, and stops saying it when a game is on", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");
    await refresh(host, guest);
    expect(visible(host, "games-wait")).toBe(false);
    expect(text(guest, "games-wait")).toBe("Esperando que quien maneja la sala elija un juego.");
    expect(guest.$("games-wait").compareDocumentPosition(guest.$("games")) & guest.win.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    guest.click(guest.doc.querySelector('[data-lang="en"]')!);
    expect(text(guest, "games-wait")).toBe("Waiting for the person running the room to choose a game.");

    await prepare(host);
    await refresh(guest);
    expect(visible(guest, "games-wait")).toBe(false);
    expect([...host.errors, ...guest.errors]).toEqual([]);
  });

  it("does not also say it inside the Papelitos card", () => {
    for (const source of [SALA_HTML, read("public/papelitos.js"), read("public/sala.css")]) expect(source).not.toContain("pp-wait");
  });
});
