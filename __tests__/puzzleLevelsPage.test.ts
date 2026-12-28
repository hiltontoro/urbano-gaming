import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { InMemoryPuzzleProgressRepository } from "../lib/gaming/puzzles/db/inMemoryPuzzleProgressRepository";
import { readClaims } from "../lib/gaming/puzzles/readClaims";
import { recordSolved } from "../lib/gaming/puzzles/recordSolved";
import { applyMove as applyRutasMove } from "../lib/gaming/rutas/applyMove";
import { InMemoryRutasRepository } from "../lib/gaming/rutas/db/inMemoryRutasRepository";
import { getAttempt as getRutas } from "../lib/gaming/rutas/getAttempt";
import { startAttempt as startRutas } from "../lib/gaming/rutas/startAttempt";
import { applyMove } from "../lib/gaming/towers/applyMove";
import { InMemoryTowersRepository } from "../lib/gaming/towers/db/inMemoryTowersRepository";
import { getAttempt } from "../lib/gaming/towers/getAttempt";
import { initialStacks, isComplete, validateAndApplyMove } from "../lib/gaming/towers/moveLogic";
import { RUTAS_LEVELS } from "../lib/gaming/rutas/scenarios";
import { TOWERS_LEVELS } from "../lib/gaming/towers/scenarios";
import { startAttempt } from "../lib/gaming/towers/startAttempt";
import type { TowersScenario, TowersStacks } from "../lib/gaming/towers/types";

/**
 * public/towers.html and public/rutas.html as shipped, played level by level. The server behind them is the real domain code on
 * in-memory storage, so a tap or a drag that the page sends is judged by the same rules as in production.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const SOLUTIONS = JSON.parse(read("__tests__/fixtures/rutasSolutions.json"));
const LEVELS_SCRIPT = read("public/puzzleLevels.js");
const LANGUAGE_SCRIPT = read("public/puzzleLanguage.js");

type Member = { id: string } | null;

function server() {
  const towers = new InMemoryTowersRepository();
  const rutas = new InMemoryRutasRepository();
  const progress = new InMemoryPuzzleProgressRepository();
  const state = { progressDown: false, requests: [] as Array<{ method: string; url: string; auth?: string; body?: any }> };

  async function answer(url: string, init: any = {}): Promise<[number, unknown]> {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    const auth = init.headers?.Authorization;
    state.requests.push({ method, url, auth, body });

    if (url.startsWith("/niveles/")) return [200, JSON.parse(read("public" + url))];
    if (url === "/api/gaming/puzzles/progress") {
      const member = /^Bearer token-(.+)$/.exec(auth || "")?.[1];
      if (!member) return [401, {}];
      if (state.progressDown) return [500, {}];
      if (method === "POST") {
        const claims = readClaims(body); // as the route does: one bad entry refuses the whole batch
        if (!claims) return [400, {}];
        await recordSolved({ progress, attempts: { towers, rutas } }, member, claims);
      }
      return [200, { solved: await progress.listForMember(member) }];
    }
    const route = /^\/api\/gaming\/(towers|rutas)\/attempts(?:\/([^/]+))?(?:\/(move))?$/.exec(url);
    if (!route) return [404, {}];
    const [, game, attemptId, action] = route;
    if (!attemptId) {
      const started = game === "towers" ? await startAttempt(towers, body) : await startRutas(rutas, body);
      return [201, started.attempt];
    }
    if (!action) return [200, game === "towers" ? await getAttempt(towers, attemptId) : await getRutas(rutas, attemptId)];
    try {
      return [200, game === "towers" ? await applyMove(towers, { attemptId, ...body }) : await applyRutasMove(rutas, { attemptId, ...body })];
    } catch (error: any) {
      return [422, { error: error.message }];
    }
  }

  return { towers, rutas, progress, state, answer };
}
type Server = ReturnType<typeof server>;

const opened: JSDOM[] = [];
afterEach(() => {
  while (opened.length) opened.pop()!.window.close();
});

async function until(condition: () => boolean, what = "condition") {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("timed out waiting for " + what);
}

/** One of the pages, signed in as `member`, on `back`. `storage` is what the device already remembers. */
async function open(game: "towers" | "rutas", back: Server, options: { member?: Member; storage?: Record<string, string>; session?: Record<string, string>; spanish?: boolean } = {}) {
  const html = read(`public/${game}.html`);
  const inline = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  expect(inline).toHaveLength(1);
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ""), {
    url: `https://gaming.test/${game}.html`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  opened.push(dom);
  const win = dom.window as any;
  const doc = win.document as Document;
  for (const [key, value] of Object.entries(options.storage ?? {})) win.localStorage.setItem(key, value);
  for (const [key, value] of Object.entries(options.session ?? {})) win.sessionStorage.setItem(key, value);

  let member: Member = options.member ?? null;
  const watchers: Array<(state: unknown) => void> = [];
  const resets: Array<() => void> = [];
  const wrongs: Array<() => void> = [];
  let readable = true;
  const identity = () => (member ? { status: "authenticated", gamingMemberId: member.id } : { status: "unauthenticated" });
  win.UrbanoAuth = {
    getState: async () => { if (!readable) throw new Error("unreadable"); return identity(); },
    onRememberedMemberWrong: (callback: () => void) => { wrongs.push(callback); },
    onIdentityChange: async (callback: (state: unknown) => void) => { watchers.push(callback); },
    onIdentityReset: async (callback: () => void) => { resets.push(callback); },
    getAccessToken: async () => (member ? "token-" + member.id : null),
    attachSignInButton: () => {},
  };
  win.fetch = async (url: string, init?: any) => {
    const [status, body] = await back.answer(url, init);
    return { ok: status < 300, status, json: async () => JSON.parse(JSON.stringify(body)) };
  };
  win.Element.prototype.scrollIntoView = () => {};
  win.Element.prototype.setPointerCapture = () => {};
  win.eval(LEVELS_SCRIPT);
  win.eval(inline[0]);
  if (options.spanish) {
    win.UrbanoI18n = { getLang: () => "es", onChange: () => {} };
    win.eval(LANGUAGE_SCRIPT);
  }

  const $ = <T extends Element = HTMLElement>(selector: string) => doc.querySelector(selector) as unknown as T;
  const levelButtons = () => [...doc.querySelectorAll<HTMLButtonElement>("#levels .lv-level")];
  const page = {
    win,
    doc,
    $,
    levelButtons,
    text: (selector: string) => ($(selector)?.textContent ?? "").replace(/\s+/g, " ").trim(),
    ready: () => until(() => levelButtons().length > 0, "the list"),
    /** The person changed and who is here now is not known yet. */
    personChanged() {
      resets.forEach((callback) => callback());
    },
    /** What the page was told from memory cannot be confirmed: asking again fails. */
    rememberedWrong() {
      readable = false;
      wrongs.forEach((callback) => callback());
    },
    signIn(next: Member) {
      member = next;
      watchers.forEach((callback) => callback(identity()));
    },
    stored: (key: string) => JSON.parse(win.localStorage.getItem(key) || "{}"),
  };
  await page.ready();
  return page;
}
type Page = Awaited<ReturnType<typeof open>>;

function towersSolution(level: TowersScenario): Array<[number, number]> {
  let frontier: Array<[TowersStacks, Array<[number, number]>]> = [[initialStacks(level), []]];
  const seen = new Set<string>();
  while (frontier.length) {
    const next: typeof frontier = [];
    for (const [stacks, path_] of frontier) {
      if (isComplete(level, stacks)) return path_;
      level.towerIds.forEach((from, f) => level.towerIds.forEach((to, t) => {
        const result = validateAndApplyMove(level, stacks, from, to);
        if (!result.legal || seen.has(JSON.stringify(result.resultingStacks))) return;
        seen.add(JSON.stringify(result.resultingStacks));
        next.push([result.resultingStacks!, [...path_, [f, t]]]);
      }));
    }
    frontier = next;
  }
  throw new Error("no solution");
}

/** Taps a shortest solution of the level on screen. */
async function tapThrough(page: Page, number: number) {
  const towers = () => page.doc.querySelectorAll<HTMLElement>("#board-wrap .tower");
  for (const [from, to] of towersSolution(TOWERS_LEVELS[number - 1])) {
    const moves = Number(page.text("#hud-moves"));
    towers()[from].click();
    towers()[to].click();
    await until(() => Number(page.text("#hud-moves")) === moves + 1, "the move");
  }
}

const startTowers = async (page: Page, number: number) => {
  (page.$(`#levels .lv-level[data-level="${number}"]`) as HTMLButtonElement).click();
  await until(() => page.$("#game-card").style.display === "block" && page.text("#level-title") === `Level ${number}`, "level " + number);
};

/** Drags the pieces of the Rutas level on screen as its stored solution says. Each square is 36px here. */
async function dragThrough(page: Page, scenarioId: string) {
  const pointer = (target: Element, type: string, x: number, y: number) =>
    target.dispatchEvent(Object.assign(new page.win.Event(type, { bubbles: true }), { clientX: x, clientY: y, pointerId: 1 }));
  for (const [pieceId, direction, distance] of SOLUTIONS[scenarioId]) {
    const piece = page.$(`#board .piece[data-piece-id="${pieceId}"]`);
    const moves = Number(page.text("#hud-moves"));
    const dx = (direction === "E" ? 36 : direction === "W" ? -36 : 0) * distance;
    const dy = (direction === "S" ? 36 : direction === "N" ? -36 : 0) * distance;
    pointer(piece, "pointerdown", 0, 0);
    pointer(piece, "pointermove", dx, dy);
    pointer(piece, "pointerup", dx, dy);
    await until(() => Number(page.text("#hud-moves")) === moves + 1, `${scenarioId}: ${pieceId} ${direction} ${distance}`);
  }
}

describe("Towers, level by level", () => {
  it("opens one level at a time, and keeps a guest's progress on the device", async () => {
    const back = server();
    const page = await open("towers", back);
    expect(page.levelButtons()).toHaveLength(TOWERS_LEVELS.length);
    expect(page.levelButtons().filter((b) => !b.disabled).map((b) => b.dataset.level)).toEqual(["1"]);
    expect(page.text(".lv-count")).toBe(`0 of ${TOWERS_LEVELS.length} levels solved`);
    expect(page.text(".lv-play")).toBe("Play level 1");
    expect(page.text(".lv-account")).toContain("Sign in to keep it in your profile.");

    (page.$(".lv-play") as HTMLButtonElement).click();
    await until(() => page.text("#level-title") === "Level 1", "level 1");
    expect(page.$("#btn-next").hidden).toBe(true);
    await tapThrough(page, 1);
    expect(page.$("#terminal-banner").style.display).toBe("block");
    expect(page.text("#terminal-optimal")).toBe("★ Solved in the fewest moves possible.");
    expect(page.$("#btn-next").hidden).toBe(false);

    (page.$("#btn-next") as HTMLButtonElement).click();
    await until(() => page.text("#level-title") === "Level 2" && page.$("#terminal-banner").style.display === "none", "level 2");
    expect(page.text("#hud-moves")).toBe("0");
    await tapThrough(page, 2);

    (page.$("#btn-change") as HTMLButtonElement).click();
    expect(page.text(".lv-count")).toBe(`2 of ${TOWERS_LEVELS.length} levels solved`);
    expect(page.text(".lv-play")).toBe("Play level 3");
    expect(page.levelButtons().filter((b) => !b.disabled).map((b) => b.dataset.level)).toEqual(["1", "2", "3"]);
    expect(page.levelButtons()[0].getAttribute("aria-label")).toBe("Level 1, solved in the fewest moves");
    expect(Object.keys(page.stored("urbano.puzzles.guest").towers)).toEqual(["towers-v2-001", "towers-v2-002"]);
    // Nothing is sent anywhere for a guest.
    expect(back.state.requests.filter((r) => r.url === "/api/gaming/puzzles/progress")).toEqual([]);

    // Coming back another day.
    const again = await open("towers", back, { storage: { "urbano.puzzles.guest": page.win.localStorage.getItem("urbano.puzzles.guest")! } });
    expect(again.text(".lv-play")).toBe("Play level 3");
  });

  it("saves a signed-in player's level to the profile, and shows it on another device", async () => {
    const back = server();
    const phone = await open("towers", back, { member: { id: "ana" } });
    await startTowers(phone, 1);
    await tapThrough(phone, 1);
    await until(() => (phone.stored("urbano.puzzles.member.ana").pending ?? [{}]).length === 0, "the save");
    expect(await back.progress.listForMember("ana")).toEqual([{ game: "towers", levelId: "towers-v2-001", bestMoves: TOWERS_LEVELS[0].knownMinimumMoves }]);
    const sent = back.state.requests.filter((r) => r.method === "POST" && r.url === "/api/gaming/puzzles/progress");
    expect(sent.map((r) => [r.auth, Object.keys(r.body), Object.keys(r.body.claims[0])])).toEqual([["Bearer token-ana", ["claims"], ["game", "attemptId"]]]);

    const laptop = await open("towers", back, { member: { id: "ana" } });
    await until(() => laptop.text(".lv-play") === "Play level 2", "the saved progress");
    expect(laptop.text(".lv-account")).toBe("Your progress is saved in your profile.");
  });

  it("hands a guest's levels to the profile that signs in, and to nobody after that", async () => {
    const back = server();
    const page = await open("towers", back);
    await startTowers(page, 1);
    await tapThrough(page, 1);
    (page.$("#btn-change") as HTMLButtonElement).click();

    page.signIn({ id: "ana" });
    await until(() => Object.keys(page.stored("urbano.puzzles.guest").towers ?? {}).length === 0, "the hand over");
    expect((await back.progress.listForMember("ana")).map((r) => r.levelId)).toEqual(["towers-v2-001"]);
    expect(page.text(".lv-play")).toBe("Play level 2");

    page.signIn(null);
    await until(() => page.text(".lv-play") === "Play level 1", "signed out");
    page.signIn({ id: "beto" });
    await until(() => page.text(".lv-account") === "Your progress is saved in your profile.", "beto");
    expect(page.text(".lv-play")).toBe("Play level 1");
    expect(await back.progress.listForMember("beto")).toEqual([]);
  });

  it("drops the last person's levels the moment the person changes", async () => {
    const back = server();
    const page = await open("towers", back, { member: { id: "ana" } });
    await startTowers(page, 1);
    await tapThrough(page, 1);
    (page.$("#btn-change") as HTMLButtonElement).click();
    expect(page.text(".lv-play")).toBe("Play level 2");
    page.personChanged();
    expect(page.text(".lv-play")).toBe("Play level 1");
    expect(page.text(".lv-account")).toContain("Sign in to keep it in your profile.");
  });

  it("stops treating someone as signed in when the account told from memory cannot be read", async () => {
    const back = server();
    const page = await open("towers", back, { member: { id: "ana" } });
    expect(page.text(".lv-account")).toContain("Your progress is saved in your profile.");
    page.rememberedWrong();
    await until(() => page.text(".lv-account").includes("Sign in to keep it in your profile."), "the signed-out line");
  });

  it("is not stopped from saving by a damaged entry on the device", async () => {
    const back = server();
    const damaged = { towers: { "towers-v2-009": { moves: 1, attemptId: "not-an-attempt" } }, chess: { x: { moves: 1, attemptId: "y" } } };
    const page = await open("towers", back, { member: { id: "ana" }, storage: { "urbano.puzzles.guest": JSON.stringify(damaged) } });
    await until(() => page.levelButtons().length > 0, "the list");
    await startTowers(page, 1);
    await tapThrough(page, 1);
    await until(() => (page.stored("urbano.puzzles.member.ana").pending ?? [{}]).length === 0, "the save");
    expect((await back.progress.listForMember("ana")).map((r) => r.levelId)).toEqual(["towers-v2-001"]);
  });

  it("keeps a level it could not save, says so, and sends it with the next one", async () => {
    const back = server();
    back.state.progressDown = true;
    const page = await open("towers", back, { member: { id: "ana" } });
    await startTowers(page, 1);
    await tapThrough(page, 1);
    await until(() => page.text("#levels .lv-account").includes("We could not save"), "the notice");
    expect(page.stored("urbano.puzzles.member.ana").pending).toHaveLength(1);
    // The level still counts here, and the next one opens.
    expect(page.text(".lv-play")).toBe("Play level 2");

    back.state.progressDown = false;
    (page.$("#btn-next") as HTMLButtonElement).click();
    await until(() => page.text("#level-title") === "Level 2", "level 2");
    await tapThrough(page, 2);
    await until(() => page.stored("urbano.puzzles.member.ana").pending.length === 0, "both saved");
    expect((await back.progress.listForMember("ana")).map((r) => r.levelId)).toEqual(["towers-v2-001", "towers-v2-002"]);
  });

  it("restores the level in play after a reload, and says when the last one is solved", async () => {
    const back = server();
    const page = await open("towers", back);
    await startTowers(page, 1);
    const session = {
      urbano_towers_attempt_id: page.win.sessionStorage.getItem("urbano_towers_attempt_id")!,
      urbano_towers_scenario_id: "towers-v2-001",
    };
    const reloaded = await open("towers", back, { session });
    await until(() => reloaded.$("#game-card").style.display === "block", "the restore");
    expect(reloaded.text("#level-title")).toBe("Level 1");

    // Every level but the last already solved.
    const last = TOWERS_LEVELS.length;
    const solved = Object.fromEntries(TOWERS_LEVELS.slice(0, -1).map((l) => [l.scenarioId, { moves: l.knownMinimumMoves, attemptId: "x" }]));
    const almost = await open("towers", back, { storage: { "urbano.puzzles.guest": JSON.stringify({ towers: solved }) } });
    expect(almost.text(".lv-play")).toBe(`Play level ${last}`);
    const done = Object.fromEntries(TOWERS_LEVELS.map((l) => [l.scenarioId, { moves: l.knownMinimumMoves, attemptId: "x" }]));
    const complete = await open("towers", back, { storage: { "urbano.puzzles.guest": JSON.stringify({ towers: done }) } });
    expect(complete.$(".lv-play")).toBeNull();
    expect(complete.text(".lv-done")).toBe("You solved every level! More are on the way.");
    expect(complete.levelButtons().every((b) => !b.disabled)).toBe(true);
  });

  it("offers to try again when the list cannot be loaded", async () => {
    const back = server();
    const real = back.answer;
    let down = true;
    back.answer = async (url, init) => (down && url.startsWith("/niveles/") ? [500, {}] : real(url, init));
    const page = await open("towers", back).catch(() => null);
    expect(page).toBeNull();
    const dom = opened[opened.length - 1].window as any;
    expect(dom.document.querySelector("#levels").textContent).toContain("Could not load the levels.");
    down = false;
    dom.document.querySelector("[data-retry]").click();
    await until(() => dom.document.querySelectorAll(".lv-level").length === TOWERS_LEVELS.length, "the retry");
  });
});

// The pages are written in English and shown in Spanish, the default language, by puzzleLanguage.js.
describe.each(["towers", "rutas"] as const)("%s, read in Spanish", (game) => {
  const english = /\b(Levels?|moves?|solved|locked|next|Play|Sign in|progress|Undo|Restart|device|profile|exit)\b/i;

  it("shows the list, the level and the ending without a word of English", async () => {
    const back = server();
    const page = await open(game, back, { spanish: true });
    await until(() => page.text(".lv-play") === "Jugar nivel 1", "the translation");
    expect(page.text(".lv-count")).toBe("0 de 60 niveles resueltos");
    expect(page.text(".lv-group")).toBe("Niveles 1–10");
    expect(page.text(".lv-account")).toContain("Tu progreso queda en este teléfono. Iniciá sesión para guardarlo en tu perfil.");
    expect(page.text(".lv-account [data-signin]")).toBe("Iniciar sesión");
    const said = () =>
      [page.$("#picker-card"), page.$("#game-card")]
        .flatMap((card) => [card.textContent!, ...[...card.querySelectorAll("[aria-label], [title]")].map((e) => e.getAttribute("aria-label") ?? e.getAttribute("title")!)])
        .join(" | ");
    expect(page.levelButtons().slice(0, 2).map((b) => b.getAttribute("aria-label"))).toEqual(["Nivel 1, el siguiente", "Nivel 2, bloqueado"]);
    expect(said()).not.toMatch(english);

    (page.$(".lv-play") as HTMLButtonElement).click();
    await until(() => page.text("#level-title") === "Nivel 1", "level 1");
    if (game === "towers") await tapThrough(page, 1);
    else await dragThrough(page, "rutas-v2-001");
    await until(() => page.text("#terminal-optimal") === "★ Resuelto en el mínimo de movimientos.", "the ending");
    expect(page.text("#terminal-detail")).toBe(`en ${(game === "towers" ? TOWERS_LEVELS : RUTAS_LEVELS)[0].knownMinimumMoves} movimientos.`);
    expect(said()).not.toMatch(english);

    (page.$("#btn-change") as HTMLButtonElement).click();
    await until(() => page.text(".lv-play") === "Jugar nivel 2", "back to the list");
    expect(page.levelButtons()[0].getAttribute("aria-label")).toBe("Nivel 1, resuelto en el mínimo");
    expect(said()).not.toMatch(english);
  });
});

describe("Rutas, level by level", () => {
  it.each([1, 7, 26, 45, 60])("level %i can be dragged to the end, with the server agreeing with every move", async (number) => {
    const back = server();
    const scenarioId = "rutas-v2-" + String(number).padStart(3, "0");
    const before = Object.fromEntries(Array.from({ length: number - 1 }, (_, i) => ["rutas-v2-" + String(i + 1).padStart(3, "0"), { moves: 99, attemptId: "x" }]));
    const page = await open("rutas", back, { storage: { "urbano.puzzles.guest": JSON.stringify({ rutas: before }) } });
    (page.$(".lv-play") as HTMLButtonElement).click();
    await until(() => page.text("#level-title") === "Level " + number, "the level");

    // Each exit is a bar in its piece's colour, so it can be found on a full board.
    for (const exit of page.doc.querySelectorAll<HTMLElement>("#board .gate-mark")) {
      expect(exit.style.background).not.toBe("");
    }
    // A wall is a plain block: no shape and no name, and nothing to drag.
    for (const wall of page.doc.querySelectorAll<HTMLElement>("#board .piece.blocker")) {
      expect(wall.textContent).toBe("");
      expect(wall.style.background).toBe("");
    }

    await dragThrough(page, scenarioId);
    expect(page.$("#terminal-banner").style.display).toBe("block");
    expect(page.text("#terminal-optimal")).toBe("★ Solved in the fewest moves possible.");
    expect(page.$("#btn-next").hidden).toBe(number === 60);
    expect(page.text("#terminal-done")).toBe(number === 60 ? "You solved every level! More are on the way." : "");
    expect(page.stored("urbano.puzzles.guest").rutas[scenarioId].moves).toBe(SOLUTIONS[scenarioId].length);
  });

  it("keeps each game's progress apart", async () => {
    const back = server();
    const solved = { towers: { "towers-v2-001": { moves: 3, attemptId: "x" } } };
    const page = await open("rutas", back, { storage: { "urbano.puzzles.guest": JSON.stringify(solved) } });
    expect(page.text(".lv-play")).toBe("Play level 1");
    expect(page.text(".lv-count")).toBe("0 of 60 levels solved");
  });
});
