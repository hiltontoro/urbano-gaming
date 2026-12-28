import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { InMemoryPuzzleProgressRepository } from "../lib/gaming/puzzles/db/inMemoryPuzzleProgressRepository";
import { readClaims } from "../lib/gaming/puzzles/readClaims";
import { recordSolved } from "../lib/gaming/puzzles/recordSolved";
import { replaySolo, soloStart } from "../lib/sumazo/solo";
import type { Move } from "../lib/sumazo/types";

/**
 * public/sumazo.html as shipped, played by tapping. The server behind it is the real domain code on in-memory storage, so what
 * the page sends is judged by the same rules as in production.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const HTML = read("public/sumazo.html");
const SCRIPTS = ["public/puzzleLevels.js", "public/sumazo-solo.js"].map(read);
const LANGUAGE = read("public/puzzleLanguage.js");
const LEVELS = JSON.parse(read("public/niveles/sumazo.json"));
const FIXTURES: Record<string, Move[]> = JSON.parse(read("__tests__/fixtures/sumazoSolutions.json"));
const FIRST = LEVELS[0];
const SOLUTION = FIXTURES[FIRST.scenarioId];

function server() {
  const progress = new InMemoryPuzzleProgressRepository();
  const none = { getAttempt: async () => null };
  const state = { requests: [] as Array<{ method: string; url: string; body?: any }> };

  async function answer(url: string, init: any = {}): Promise<[number, unknown]> {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    state.requests.push({ method, url, body });
    if (url.startsWith("/niveles/")) return [200, JSON.parse(read("public" + url))];
    if (url !== "/api/gaming/puzzles/progress") return [404, {}];
    const member = /^Bearer token-(.+)$/.exec(init.headers?.Authorization || "")?.[1];
    if (!member) return [401, {}];
    if (method === "POST") {
      const claims = readClaims(body); // as the route does: one bad entry refuses the whole batch
      if (!claims) return [400, {}];
      await recordSolved({ progress, attempts: { towers: none, rutas: none } }, member, claims);
    }
    return [200, { solved: await progress.listForMember(member), records: await progress.listRecords(member) }];
  }
  return { progress, state, answer };
}
type Server = ReturnType<typeof server>;

const opened: JSDOM[] = [];
afterEach(() => {
  while (opened.length) opened.pop()!.window.close();
});

async function until(condition: () => boolean | Promise<boolean>, what = "condition") {
  for (let i = 0; i < 300; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("timed out waiting for " + what);
}
const beside = (a: number, b: number) => Math.abs(Math.floor(a / 5) - Math.floor(b / 5)) + Math.abs((a % 5) - (b % 5)) === 1;
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Options {
  member?: string | null; // ana, unless a test says nobody is signed in
  storage?: Record<string, string>;
  session?: Record<string, string>;
  spanish?: boolean;
}

async function open(back: Server, options: Options = {}) {
  const dom = new JSDOM(HTML.replace(/<script[\s\S]*?<\/script>/g, ""), {
    url: "https://gaming.test/sumazo.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  opened.push(dom);
  const win = dom.window as any;
  const doc = win.document as Document;
  const errors: unknown[] = [];
  win.addEventListener("error", (event: any) => errors.push(event.error ?? event.message));
  for (const [key, value] of Object.entries(options.storage ?? {})) win.localStorage.setItem(key, value);
  for (const [key, value] of Object.entries(options.session ?? {})) win.sessionStorage.setItem(key, value);

  let member = options.member === undefined ? "ana" : options.member;
  const watchers: Array<(state: unknown) => void> = [];
  const identity = () => (member ? { status: "authenticated", gamingMemberId: member } : { status: "unauthenticated" });
  const attached: string[] = [];
  win.__auth = {
    getState: async () => identity(),
    onIdentityChange: async (callback: (state: unknown) => void) => { watchers.push(callback); },
    onIdentityReset: async () => {},
    getAccessToken: async () => (member ? "token-" + member : null),
    attachSignInButton: (button: HTMLElement) => { attached.push(button.id); },
  };
  win.fetch = async (url: string, init?: any) => {
    const [status, body] = await back.answer(url, init);
    return { ok: status < 300, status, json: async () => JSON.parse(JSON.stringify(body)) };
  };
  win.Element.prototype.scrollIntoView = () => {};
  // As in a browser: urbanoAuth.js declares `const UrbanoAuth`, which is a global name and NOT a property of window.
  win.eval(["const UrbanoAuth = window.__auth;", ...SCRIPTS].join("\n;\n"));
  if (options.spanish) {
    win.UrbanoI18n = { getLang: () => "es", onChange: () => {} };
    win.eval(LANGUAGE);
  }

  const node = (id: string) => doc.getElementById(id) as HTMLButtonElement;
  const page = {
    win,
    doc,
    errors,
    attached,
    node,
    text: (id: string) => node(id).textContent ?? "",
    squares: () => [...doc.querySelectorAll<HTMLButtonElement>("#board button")],
    numbers: () => page.squares().map((square) => Number(square.textContent)),
    tap: (cell: number) => page.squares()[cell].click(),
    play: (moves: Move[]) => moves.forEach(([from, to]) => { page.tap(from); page.tap(to); }),
    start: () => doc.querySelector<HTMLButtonElement>("#levels .lv-play")!,
    playing: () => !node("game-card").hidden && node("picker-card").style.display === "none",
    signIn: (id: string | null) => {
      member = id;
      watchers.forEach((watcher) => watcher(identity()));
    },
    /** Moves that are possible on the board the page is showing, played with the page's own copy of the rules. */
    line: (seed: number, count: number): Move[] => {
      const rules = win.UrbanoSumazoSolo;
      const game = rules.deal(seed);
      while (game.path.length < count) {
        let best: Move | null = null;
        for (let a = 0; a < 25; a++) {
          for (let b = 0; b < 25; b++) {
            if (beside(a, b) && game.cells[a] === game.cells[b] && (!best || game.cells[a] < game.cells[best[0]])) best = [a, b];
          }
        }
        if (!best) break;
        rules.move(game, best[0], best[1]);
      }
      return JSON.parse(JSON.stringify(game.path));
    },
  };
  await until(() => !!page.start() && !!doc.querySelector(member ? ".lv-count" : "[data-signin]"), "the level list");
  return page;
}

const stored = (win: any, key: string) => JSON.parse(win.localStorage.getItem(key) ?? "null");

/** Two equal neighbours on the board being shown. */
function pairOf(page: { numbers: () => number[] }): Move {
  const squares = page.numbers();
  const a = squares.findIndex((v, i) => i % 5 < 4 && v === squares[i + 1]);
  if (a >= 0) return [a, a + 1];
  const b = squares.findIndex((v, i) => v === squares[i + 5]);
  return [b, b + 5];
}

describe("without an account", () => {
  it("shows no levels and no endless game, only the way in; signing in opens them", async () => {
    const back = server();
    const page = await open(back, { member: null, spanish: true });
    await tick();
    const words = () => page.text("levels").replace(/\s+/g, " ");
    expect(words()).toContain("Para jugar necesitás tu cuenta URBANO.");
    expect(page.doc.querySelector(".lv-level")).toBeNull();
    expect(page.node("endless").hidden).toBe(true);
    let pressed = 0;
    page.node("btn-signin").addEventListener("click", () => { pressed += 1; });
    expect(page.start().textContent).toBe("Iniciar sesión o crear cuenta");
    page.start().click();
    expect(pressed).toBe(1);
    expect(page.playing()).toBe(false);
    expect(back.state.requests.filter((request) => request.url === "/api/gaming/puzzles/progress")).toEqual([]);

    page.signIn("ana");
    await until(() => !!page.doc.querySelector(".lv-level"), "the levels");
    expect(page.node("endless").hidden).toBe(false);
    page.start().click();
    expect(page.playing()).toBe(true);
    expect(page.errors).toEqual([]);
  });

  it("hangs the sign-in button in the header, so there is a way in", async () => {
    const page = await open(server(), { member: null });
    expect(page.attached).toEqual(["btn-signin"]);
  });

  it("takes the board away on signing out, and never hands one person's game to another", async () => {
    const page = await open(server());
    page.node("btn-endless").click();
    page.play([pairOf(page)]);
    const board = page.numbers();
    page.signIn(null);
    expect(page.playing()).toBe(false);
    expect(page.node("endless").hidden).toBe(true);
    page.signIn("beto");
    await until(() => !page.node("endless").hidden, "beto's list");
    expect(page.text("btn-endless")).toBe("Play endless");
    page.signIn("ana");
    await until(() => page.text("btn-endless") === "Continue your game", "ana's game");
    page.node("btn-endless").click();
    expect(page.numbers()).toEqual(board);
  });
});

describe("playing", () => {
  it("has sixty levels, the first one open; the board is that level's deal", async () => {
    const page = await open(server());
    expect(page.doc.querySelector(".lv-count")!.textContent).toBe("0 of 60 levels solved");
    expect([...page.doc.querySelectorAll<HTMLButtonElement>(".lv-level")].filter((b) => !b.disabled)).toHaveLength(1);
    page.start().click();
    expect(page.playing()).toBe(true);
    expect(page.text("level-title")).toBe("Level 1");
    expect([page.text("stat1"), page.text("stat2"), page.text("stat3-label")]).toEqual(["16", "0/" + FIRST.limit, "Biggest"]);
    expect(page.numbers()).toEqual(soloStart(FIRST.seed));
    expect(page.squares().every((square) => square.classList.contains("tile"))).toBe(true);
    expect(page.text("goal-line")).toBe(`★ in ${FIRST.knownMinimumMoves} moves or fewer.`);
    expect(page.errors).toEqual([]);
  });

  it("solves a level by tapping: it is marked, kept in the profile and the next one opens", async () => {
    const back = server();
    const page = await open(back);
    page.start().click();
    page.play(SOLUTION);
    expect(page.node("banner").hidden).toBe(false);
    expect(page.text("banner-title")).toBe("You reached 16!");
    expect(page.text("banner-detail")).toBe(`in ${SOLUTION.length} moves.`);
    expect(page.text("banner-note")).toBe("★ You matched our best mark!");
    expect(page.squares().every((square) => square.disabled)).toBe(true);
    expect(page.node("btn-undo").disabled).toBe(true);
    expect(page.doc.querySelector(".lv-count")!.textContent).toBe("1 of 60 levels solved");
    await until(async () => (await back.progress.listForMember("ana")).length === 1, "the save");
    // the endless game stays above the numbered levels through every redraw of the list, once
    expect(page.doc.querySelectorAll("#btn-endless")).toHaveLength(1);
    const firstGroup = page.doc.querySelector("#levels .lv-group")!;
    expect(page.node("endless").compareDocumentPosition(firstGroup) & page.win.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    page.node("btn-next").click();
    expect(page.text("level-title")).toBe("Level 2");
    expect(page.node("banner").hidden).toBe(true);
    expect(page.numbers()).toEqual(soloStart(LEVELS[1].seed));
  });

  it("can change their mind about a square, and only joins equal neighbours", async () => {
    const page = await open(server());
    page.start().click();
    const before = page.numbers();
    page.tap(0);
    expect(page.squares()[0].getAttribute("aria-pressed")).toBe("true");
    page.tap(0);
    expect(page.squares()[0].getAttribute("aria-pressed")).toBe("false");
    page.tap(0);
    page.tap(12); // not beside it: the choice moves there
    expect(page.squares()[12].getAttribute("aria-pressed")).toBe("true");
    expect(page.numbers()).toEqual(before);
    expect(page.text("stat2")).toBe("0/" + FIRST.limit);
  });

  it("runs out of moves, takes one back, and starts the level again", async () => {
    const back = server();
    const page = await open(back);
    page.start().click();
    const losing = page.line(FIRST.seed, FIRST.limit);
    expect(losing).toHaveLength(FIRST.limit);
    page.play(losing);
    expect(page.text("banner-title")).toBe("Out of moves.");
    expect(page.node("banner").classList.contains("lost")).toBe(true);
    expect(page.node("btn-next").hidden).toBe(true);
    expect(page.squares()[0].disabled).toBe(true);
    page.node("btn-undo").click();
    expect(page.node("banner").hidden).toBe(true);
    expect(page.text("stat2")).toBe(`${FIRST.limit - 1}/${FIRST.limit}`);
    expect(page.numbers()).toEqual(replaySolo(FIRST.seed, losing.slice(0, -1), { maxMoves: FIRST.limit }).cells);
    page.node("btn-restart").click();
    expect(page.text("stat2")).toBe("0/" + FIRST.limit);
    expect(page.numbers()).toEqual(soloStart(FIRST.seed));
    await tick();
    expect(await back.progress.listForMember("ana")).toEqual([]); // a lost level is not saved
  });

  it("brings a level left half done back when the same account can be read again", async () => {
    const page = await open(server());
    page.start().click();
    page.play(SOLUTION.slice(0, 2));
    const board = page.numbers();
    page.signIn(null); // signed out, or the account could not be read
    expect(page.playing()).toBe(false);
    page.signIn("ana");
    await until(() => page.playing(), "the level again");
    expect(page.numbers()).toEqual(board);
  });

  it("finds a level left half done where it was after a reload", async () => {
    const page = await open(server());
    page.start().click();
    page.play(SOLUTION.slice(0, 2));
    const session = { "urbano.sumazo.level": page.win.sessionStorage.getItem("urbano.sumazo.level") };
    const again = await open(server(), { session });
    expect(again.playing()).toBe(true);
    expect(again.text("stat2")).toBe("2/" + FIRST.limit);
    expect(again.numbers()).toEqual(page.numbers());
  });
});

describe("a signed-in member", () => {
  it("sends the moves to their profile, where they are played again", async () => {
    const back = server();
    const page = await open(back, { member: "ana" });
    page.start().click();
    page.play(SOLUTION);
    await until(async () => (await back.progress.listForMember("ana")).length === 1, "the save");
    expect(await back.progress.listForMember("ana")).toEqual([{ game: "sumazo", levelId: FIRST.scenarioId, bestMoves: SOLUTION.length }]);
    const sent = back.state.requests.find((request) => request.method === "POST")!;
    expect(sent.body).toEqual({ claims: [{ game: "sumazo", levelId: FIRST.scenarioId, path: SOLUTION }] });
    await until(() => page.text("levels").includes("saved in your profile"), "the account line");
  });
});

describe("endless", () => {
  it("scores every join, keeps the record when left, and can be gone on with", async () => {
    const back = server();
    const page = await open(back);
    expect(page.node("endless-best").hidden).toBe(true);
    expect(page.text("btn-endless")).toBe("Play endless");
    page.node("btn-endless").click();
    expect(page.text("level-title")).toBe("Endless");
    expect([page.text("stat1-label"), page.text("stat1"), page.text("stat2"), page.text("stat3-label"), page.text("stat3")]).toEqual(["Score", "0", "0", "Best", "0"]);
    expect(page.node("btn-undo").hidden).toBe(true);
    const a = page.numbers().findIndex((v, i, all) => i % 5 < 4 && v === all[i + 1]);
    const move: Move = a >= 0 ? [a, a + 1] : (() => { const b = page.numbers().findIndex((v, i, all) => v === all[i + 5]); return [b, b + 5]; })();
    const worth = page.numbers()[move[1]] * 2;
    page.play([move]);
    expect([page.text("stat1"), page.text("stat2"), page.text("stat3")]).toEqual([String(worth), "1", String(worth)]);
    const board = page.numbers();
    page.node("btn-change").click();
    expect(page.playing()).toBe(false);
    expect(page.text("endless-best")).toBe("Your best: " + worth);
    expect(page.text("btn-endless")).toBe("Continue your game");
    page.node("btn-endless").click();
    expect(page.numbers()).toEqual(board);
    expect(page.text("stat1")).toBe(String(worth));

    // a new game takes two taps, so that one stray tap never throws a long game away
    page.node("btn-restart").click();
    expect(page.text("btn-restart")).toBe("Tap again to start over");
    expect(page.numbers()).toEqual(board);
    page.node("btn-restart").click();
    expect(page.text("btn-restart")).toBe("New game");
    expect(page.text("stat1")).toBe("0");
    expect(stored(page.win, "urbano.sumazo.endless")).toBeNull();
    await until(async () => (await back.progress.listRecords("ana")).length === 1, "the record");
    expect((await back.progress.listRecords("ana"))[0].bestScore).toBe(worth);
  });

  it("ends when no pairs are left: says the points and keeps the record", async () => {
    const back = server();
    const page = await open(back);
    const seed = 5;
    const whole = page.line(seed, 100000);
    const end = replaySolo(seed, whole, { maxMoves: 100000 });
    expect(end.stuck).toBe(true);
    page.win.localStorage.setItem("urbano.sumazo.endless", JSON.stringify({ who: "ana", seed, path: whole.slice(0, -1) }));
    page.node("btn-endless").click();
    page.play(whole.slice(-1));
    expect(page.text("banner-title")).toBe(`No pairs left: ${end.score} points.`);
    expect(page.text("banner-note")).toBe("New record!");
    expect(page.numbers()).toEqual(end.cells);
    expect(stored(page.win, "urbano.sumazo.endless")).toBeNull();
    await until(async () => (await back.progress.listRecords("ana")).length === 1, "the record");
    expect((await back.progress.listRecords("ana"))[0]).toMatchObject({ bestScore: end.score, bestTile: end.top });
    page.node("btn-restart").click();
    expect(page.text("stat1")).toBe("0");
  });
});

describe("in Spanish", () => {
  it("says everything in Spanish: the list, the board and the end of a level", async () => {
    const page = await open(server(), { spanish: true });
    const words = (id: string) => page.text(id).replace(/\s+/g, " ").trim();
    await tick();
    expect(words("picker-card")).toContain("Juntá números iguales hasta llegar a la meta.");
    expect(words("picker-card")).toContain("0 de 60 niveles resueltos");
    expect(words("picker-card")).toContain("Modo sin fin");
    expect(words("btn-endless")).toBe("Jugar sin fin");
    page.start().click();
    await tick();
    expect([words("level-title"), words("stat1-label"), words("stat3-label")]).toEqual(["Nivel 1", "Meta", "Mayor"]);
    expect(words("say")).toBe("Tocá un número y después uno igual que esté al lado.");
    expect(words("goal-line")).toBe(`★ con ${FIRST.knownMinimumMoves} movimientos o menos.`);
    expect(page.squares()[0].getAttribute("aria-label")).toMatch(/^\d+, fila 1, columna 1$/);
    page.play(SOLUTION);
    await tick();
    expect(words("banner-title")).toBe("¡Llegaste a 16!");
    expect(words("banner-detail")).toBe(`en ${SOLUTION.length} movimientos.`);
    expect(words("banner-note")).toBe("★ ¡Igualaste nuestra mejor marca!");
    const english = /\b(Level|Target|Moves|Biggest|Best|Score|Play|Tap|Undo|Restart|levels|Endless|reached|Join)\b/;
    expect(words("game-card")).not.toMatch(english);
    expect(words("picker-card")).not.toMatch(english);
  });
});
