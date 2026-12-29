import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { InMemoryPuzzleProgressRepository } from "../lib/gaming/puzzles/db/inMemoryPuzzleProgressRepository";
import { readClaims } from "../lib/gaming/puzzles/readClaims";
import { recordSolved } from "../lib/gaming/puzzles/recordSolved";
import { SUDOKU_LEVELS } from "../lib/sudoku/levels";

/**
 * public/sudoku.html as shipped, played by tapping. The server behind it is the real domain code on in-memory storage, so what
 * the page sends is judged by the same rules as in production.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const HTML = read("public/sudoku.html");
const SCRIPTS = ["public/puzzleLevels.js", "public/sudoku.js"].map(read);
const LANGUAGE = read("public/puzzleLanguage.js");
const [ONE, TWO] = SUDOKU_LEVELS;

const empties = (level = ONE) => [...level.puzzle].map((d, i) => (d === "0" ? i : -1)).filter((i) => i >= 0);
const right = (cell: number, level = ONE) => Number(level.solution[cell]);
const wrong = (cell: number, level = ONE) => (Number(level.solution[cell]) % 9) + 1;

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
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Options {
  member?: string | null; // ana, unless a test says nobody is signed in
  storage?: Record<string, string>;
  session?: Record<string, string>;
  spanish?: boolean;
  clock?: { now: number }; // the phone's time, moved by hand
}

const snapshot = (store: any) => Object.fromEntries(Object.keys(store).map((key) => [key, store.getItem(key)])) as Record<string, string>;

async function open(back: Server, options: Options = {}) {
  const dom = new JSDOM(HTML.replace(/<script[\s\S]*?<\/script>/g, ""), {
    url: "https://gaming.test/sudoku.html",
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
  const clock = options.clock ?? { now: 1_000_000 };
  win.Date.now = () => clock.now;
  let hidden = false;
  Object.defineProperty(doc, "hidden", { configurable: true, get: () => hidden });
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
    text: (id: string) => (node(id).textContent ?? "").replace(/\s+/g, " ").trim(),
    squares: () => [...doc.querySelectorAll<HTMLButtonElement>("#board button")],
    square: (cell: number) => page.squares()[cell],
    keys: () => [...doc.querySelectorAll<HTMLButtonElement>("#pad button")],
    key: (digit: number) => page.keys()[digit - 1],
    levels: () => [...doc.querySelectorAll<HTMLButtonElement>("#levels .lv-level")],
    start: () => doc.querySelector<HTMLButtonElement>("#levels .lv-play")!,
    playing: () => !node("game-card").hidden && node("picker-card").style.display === "none",
    put: (cell: number, digit: number) => { page.square(cell).click(); page.key(digit).click(); },
    solve: (level = ONE, cells = empties(level)) => cells.forEach((cell) => page.put(cell, right(cell, level))),
    signIn: (id: string | null) => {
      member = id;
      watchers.forEach((watcher) => watcher(identity()));
    },
    press: (key: string) => doc.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
    memory: () => ({ storage: snapshot(win.localStorage), session: snapshot(win.sessionStorage) }),
    clock,
    /** Seconds go by. */
    wait: (seconds: number) => { clock.now += seconds * 1000; },
    /** The app is put away, or looked at again. */
    look: (away: boolean) => { hidden = away; doc.dispatchEvent(new win.Event("visibilitychange")); },
    time: () => [page.text("clock"), page.text("goal")],
  };
  await until(() => !!page.start() && !!doc.querySelector(member ? ".lv-count" : "[data-signin]"), "the level list");
  return page;
}

describe("without an account", () => {
  it("shows no levels, only the way in; signing in opens them", async () => {
    const back = server();
    const page = await open(back, { member: null, spanish: true });
    await tick();
    expect(page.text("levels")).toContain("Para jugar necesitás tu cuenta URBANO.");
    expect(page.levels()).toEqual([]);
    expect(page.attached).toEqual(["btn-signin"]); // the header's own sign-in button is wired up
    let pressed = 0;
    page.node("btn-signin").addEventListener("click", () => { pressed += 1; });
    expect(page.start().textContent).toBe("Iniciar sesión o crear cuenta");
    page.start().click();
    expect([pressed, page.playing()]).toEqual([1, false]);
    expect(back.state.requests.filter((request) => request.url === "/api/gaming/puzzles/progress")).toEqual([]);

    page.signIn("ana");
    await until(() => page.levels().length === 60, "the levels");
    expect(page.levels().filter((level) => !level.disabled).map((level) => level.textContent)).toEqual(["1"]);
    page.start().click();
    expect(page.playing()).toBe(true);
    expect(page.errors).toEqual([]);
  });

  it("brings a board left half done back when the same account can be read again", async () => {
    const page = await open(server());
    page.start().click();
    const [cell] = empties();
    page.put(cell, right(cell));
    page.signIn(null); // signed out, or the account could not be read
    expect(page.playing()).toBe(false);
    page.signIn("ana");
    await until(() => page.playing(), "the board again");
    expect(page.square(cell).textContent).toBe(String(right(cell)));
  });

  it("takes the board away on signing out, and never hands one person's board to another", async () => {
    const page = await open(server());
    page.start().click();
    const [cell] = empties();
    page.put(cell, right(cell));
    page.signIn(null);
    expect(page.playing()).toBe(false);
    page.signIn("beto");
    await until(() => page.levels().length === 60, "beto's list");
    page.start().click();
    expect(page.square(cell).textContent).toBe("");
    page.signIn("ana");
    await until(() => !page.playing(), "beto's board to go");
    await until(() => page.levels().length === 60, "ana's list");
    page.start().click();
    expect(page.square(cell).textContent).toBe(String(right(cell)));
  });
});

describe("playing a level", () => {
  it("fills the board, saves the solve to the profile and opens the next one", async () => {
    const back = server();
    const page = await open(back, { spanish: true });
    page.start().click();
    await tick();
    expect([page.text("level-title"), page.text("tier"), page.text("mistakes")]).toEqual(["Nivel 1", "Fácil", "0"]);
    expect(page.time()).toEqual(["0:00", "★ 8:00"]);
    expect(page.text("say")).toBe("Tocá una casilla y después un número. Terminá a tiempo para ganar la estrella ★.");
    expect(page.squares().map((square) => square.textContent).join("")).toBe(ONE.puzzle.replace(/0/g, ""));
    expect(page.squares().every((square) => square.classList.contains("tile"))).toBe(true); // or siteShell.css makes each a pill
    expect(page.keys().every((key) => key.classList.contains("tile"))).toBe(true);

    page.wait(95);
    page.solve();
    await tick();
    expect(page.node("banner").hidden).toBe(false);
    expect(page.text("banner")).toContain("¡Resuelto! en 1:35.");
    expect(page.text("banner")).toContain("★★ ¡Dos estrellas! A tiempo y sin errores.");
    page.wait(100); // the clock has stopped
    expect(page.text("clock")).toBe("1:35");
    expect(page.node("entry").hidden).toBe(true);
    // the finished board is shown whole: no square stays picked and the hint is gone
    expect([page.squares().some((square) => square.classList.contains("sd-on")), page.node("say").hidden]).toEqual([false, true]);
    await until(async () => (await back.progress.listForMember("ana")).length === 1, "the save");
    expect(await back.progress.listForMember("ana")).toEqual([{ game: "sudoku", levelId: "sudoku-001", bestMoves: 1 }]);
    const sent = back.state.requests.find((request) => request.method === "POST")!.body.claims;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ game: "sudoku", levelId: "sudoku-001", seconds: 95 });

    page.node("btn-next").click();
    await tick();
    expect(page.text("level-title")).toBe("Nivel 2");
    expect(page.squares().map((square) => square.textContent).join("")).toBe(TWO.puzzle.replace(/0/g, ""));
    page.node("btn-change").click();
    await until(() => page.levels()[0].textContent === "1★★", "the stars");
    expect(page.levels()[0].getAttribute("aria-label")).toBe("Nivel 1, dos estrellas");
    expect(page.levels().filter((level) => !level.disabled)).toHaveLength(2);
    expect(page.errors).toEqual([]);
  });

  it("never counts less than nothing when the phone's time is set back", async () => {
    const back = server();
    const page = await open(back);
    page.start().click();
    page.wait(-3600);
    page.solve();
    expect(page.text("banner")).toContain("in 0:00.");
    await until(async () => (await back.progress.listForMember("ana")).length === 1, "the save");
    expect(await back.progress.listForMember("ana")).toEqual([{ game: "sudoku", levelId: "sudoku-001", bestMoves: 1 }]);
  });

  it("shows a wrong number in red, counts it once and adds 30 seconds; no number of mistakes ends the level", async () => {
    const back = server();
    const page = await open(back);
    page.start().click();
    const [first, ...others] = empties();

    page.put(first, wrong(first));
    page.put(first, wrong(first));
    expect([page.square(first).textContent, page.text("mistakes")]).toEqual([String(wrong(first)), "1"]);
    expect(page.square(first).classList.contains("sd-wrong")).toBe(true);
    expect(page.square(first).getAttribute("aria-label")).toMatch(/, wrong$/);
    expect(page.text("say")).toBe("That number does not go there. +30 seconds.");
    expect(page.time()).toEqual(["0:30", "★ 8:00"]);
    page.node("btn-erase").click();
    expect([page.square(first).textContent, page.text("mistakes")]).toEqual(["", "1"]);

    for (const cell of others.slice(0, 5)) page.put(cell, wrong(cell));
    expect([page.node("banner").hidden, page.node("entry").hidden, page.text("mistakes"), page.text("clock")]).toEqual([true, false, "6", "3:00"]);
    page.solve();
    expect(page.text("banner")).toContain("in 3:00.");
    expect(page.text("banner")).toContain("★ One star. With no mistakes you get two.");
    await until(async () => (await back.progress.listForMember("ana")).length === 1, "the save");
    expect(await back.progress.listForMember("ana")).toEqual([{ game: "sudoku", levelId: "sudoku-001", bestMoves: 2 }]);
    page.node("btn-change").click();
    await until(() => page.levels()[0].textContent === "1★", "the star");
    expect(page.levels()[0].getAttribute("aria-label")).toBe("Level 1, one star");
  });

  it("gives no star past the level's time, and the level still counts as solved", async () => {
    const back = server();
    const page = await open(back, { spanish: true });
    page.start().click();
    await tick();
    page.wait(481);
    await until(() => page.text("clock") === "8:01", "the clock");
    expect(page.time()).toEqual(["8:01", "Sin ★"]);
    expect(page.node("clock-line").classList.contains("late")).toBe(true);
    page.solve();
    await tick();
    expect(page.text("banner")).toContain("Esta vez sin estrella: hay que terminar en 8:00.");
    await until(async () => (await back.progress.listForMember("ana")).length === 1, "the save");
    expect(await back.progress.listForMember("ana")).toEqual([{ game: "sudoku", levelId: "sudoku-001", bestMoves: 3 }]);
    page.node("btn-change").click();
    await until(() => page.levels()[0].textContent === "1✓", "the mark");
    expect(page.levels().filter((level) => !level.disabled)).toHaveLength(2);
  });

  it("stops the clock while the page is put away or the board is not on screen, and keeps it with the board", async () => {
    const back = server();
    const page = await open(back);
    page.start().click();
    page.wait(10);
    page.look(true);
    page.wait(1000);
    page.look(false);
    expect(page.text("clock")).toBe("0:10");
    page.node("btn-change").click();
    page.wait(1000);
    page.start().click();
    expect(page.text("clock")).toBe("0:10");
    page.wait(5);
    await until(() => page.text("clock") === "0:15", "the clock running again");
    await until(() => Object.values(page.memory().storage).some((value) => value.includes('"ms":15000')), "the time kept");

    const again = await open(back, { ...page.memory(), clock: page.clock });
    await until(() => again.playing(), "the board on screen");
    expect(again.text("clock")).toBe("0:15");
    again.node("btn-restart").click(); // nothing was put yet: one tap
    expect(again.text("clock")).toBe("0:00");
    expect(again.errors).toEqual([]);
  });

  it("puts the clock away on a tap: it goes on counting, nothing speaks of time, and the phone remembers", async () => {
    const back = server();
    const page = await open(back);
    page.start().click();
    const [first] = empties();
    expect(page.node("clock-line").getAttribute("aria-label")).toBe("Hide the clock");
    page.node("clock-line").click();
    expect([page.node("clock-line").classList.contains("off"), page.node("clock-line").getAttribute("aria-label")]).toEqual([true, "Show the clock"]);
    expect(page.text("say")).toBe("Tap a square, then a number.");
    page.wait(100);
    page.put(first, wrong(first));
    expect(page.text("say")).toBe("That number does not go there.");

    const again = await open(back, { ...page.memory(), clock: page.clock, spanish: true });
    await until(() => again.playing(), "the board on screen");
    await until(() => again.node("clock-line").getAttribute("aria-label") === "Mostrar el reloj", "the button's name in Spanish");
    expect(again.node("clock-line").classList.contains("off")).toBe(true);
    again.node("clock-line").click();
    expect(again.node("clock-line").classList.contains("off")).toBe(false);
    expect(again.time()).toEqual(["2:10", "★ 8:00"]); // the 100 seconds and the 30 of the wrong number
    again.node("clock-line").click();
    again.solve();
    await tick();
    expect(again.text("banner")).toContain("en 2:10.");
    expect(again.errors).toEqual([]);
  });

  it("keeps small notes, which a right number removes from its row, column and box", async () => {
    const page = await open(server());
    page.start().click();
    const [first] = empties();
    const digit = right(first);
    const peer = empties().find((cell) => cell !== first && Math.floor(cell / 9) === Math.floor(first / 9))!;
    const far = empties().find((cell) => Math.floor(cell / 9) !== Math.floor(first / 9) && cell % 9 !== first % 9
      && (Math.floor(cell / 27) !== Math.floor(first / 27) || Math.floor((cell % 9) / 3) !== Math.floor((first % 9) / 3)))!;
    const other = (digit % 9) + 1;

    page.node("btn-notes").click();
    expect(page.node("btn-notes").getAttribute("aria-pressed")).toBe("true");
    for (const cell of [peer, far]) {
      page.put(cell, digit);
      page.put(cell, other);
    }
    expect(page.square(peer).textContent).toBe([digit, other].sort().join(""));
    expect(page.square(peer).querySelectorAll(".sd-notes span")).toHaveLength(9);
    page.node("btn-notes").click();
    page.put(first, digit);
    expect(page.text("mistakes")).toBe("0");
    expect(page.square(peer).textContent).toBe(String(other));
    expect(page.square(far).textContent).toBe([digit, other].sort().join(""));
    // a note on top of a wrong number takes its place
    page.put(peer, wrong(peer));
    page.node("btn-notes").click();
    page.key(digit).click();
    expect(page.square(peer).classList.contains("sd-wrong")).toBe(false);
  });

  it("goes on where it was left after a reload: numbers, mistakes, notes and the board itself", async () => {
    const back = server();
    const page = await open(back);
    page.start().click();
    const [first, second, third] = empties();
    page.put(first, right(first));
    page.put(second, wrong(second));
    page.node("btn-notes").click();
    page.put(third, 7);
    const before = page.squares().map((square) => square.textContent);

    const again = await open(back, page.memory());
    await until(() => again.playing(), "the board on screen");
    expect(again.squares().map((square) => square.textContent)).toEqual(before);
    expect(again.text("mistakes")).toBe("1");
    expect(again.square(second).classList.contains("sd-wrong")).toBe(true);

    again.node("btn-change").click();
    again.start().click();
    expect(again.squares().map((square) => square.textContent)).toEqual(before);
  });

  it("starts over only on a second tap once a number is in", async () => {
    const page = await open(server());
    page.start().click();
    const [first] = empties();
    page.put(first, right(first));
    page.node("btn-restart").click();
    expect([page.text("btn-restart"), page.square(first).textContent]).toEqual(["Tap again to start over", String(right(first))]);
    page.node("btn-restart").click();
    expect([page.text("btn-restart"), page.square(first).textContent]).toEqual(["Restart", ""]);
  });

  it("can be played with a keyboard", async () => {
    const page = await open(server());
    page.start().click();
    const [first] = empties();
    page.press("ArrowRight"); // nothing chosen yet: the first square is
    for (let i = 0; i < Math.floor(first / 9); i++) page.press("ArrowDown");
    for (let i = 0; i < first % 9; i++) page.press("ArrowRight");
    expect(page.square(first).getAttribute("aria-pressed")).toBe("true");
    page.press(String(wrong(first)));
    expect(page.text("mistakes")).toBe("1");
    page.press("Backspace");
    expect(page.square(first).textContent).toBe("");
    page.press("n");
    page.press("4");
    expect(page.square(first).querySelector(".sd-notes")).not.toBeNull();
    page.press("n");
    page.press(String(right(first)));
    expect(page.square(first).textContent).toBe(String(right(first)));
  });

  it("switches a number off once all nine of it are in", async () => {
    const page = await open(server());
    page.start().click();
    const digit = right(empties()[0]);
    const cells = empties().filter((cell) => right(cell) === digit);
    expect(page.key(digit).disabled).toBe(false);
    page.solve(ONE, cells);
    expect(page.key(digit).disabled).toBe(true);
    expect(page.key(digit).getAttribute("aria-label")).toBe(`Number ${digit}, 0 left`);
  });
});
