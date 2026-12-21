import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";

import { closeSubmissions } from "../lib/session/closeSubmissions";
import { completeSession } from "../lib/session/completeSession";
import { createSession } from "../lib/session/createSession";
import { createSuccessorSession } from "../lib/session/createSuccessorSession";
import { getSession } from "../lib/session/getSession";
import { joinSession } from "../lib/session/joinSession";
import { lockLobby } from "../lib/session/lockLobby";
import { prepareQuestions } from "../lib/session/prepareQuestions";
import { revealResults } from "../lib/session/revealResults";
import { setSessionCapabilities } from "../lib/session/setSessionCapabilities";
import { startSession } from "../lib/session/startSession";
import { submitResponse } from "../lib/session/submitResponse";
import { InMemorySessionRepository } from "../lib/session/db/inMemorySessionRepository";

/**
 * The big screen of a Trivia room (public/pantalla.html), run whole in jsdom as shipped. Its server is the real room read
 * (getSession) over the in-memory repository, so what it draws is what production would send it. The screen is in front of
 * the players: what matters most is that it never shows an answer before its reveal, nor a question that has not been asked.
 */

// each page is a whole jsdom window; a busy machine must not turn that into a failure
vi.setConfig({ testTimeout: 30_000 });

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const HTML = read("public/pantalla.html");
const NAMES = ["triviaScreenQr.js", "triviaScreenModel.js", "triviaScreenRender.js", "pantallaSala.js", "pantalla.js"];
const SCRIPTS = NAMES.map((name) => read("public/" + name));
// The shared frame (header and menu, presentation only) that every Gaming page loads after its own scripts; it reached this page on 2026-12-17 with
// the page's policy unchanged. It is not one of the screen's scripts: the page loader below drops every script tag and injects the five by hand,
// so these tests never run it. The order matters: urbanoMenu.js needs the header that siteShell.js builds on this page. The files end in a
// cache-busting "?v=<token>", which names no other file: only that suffix is dropped before a path is compared, so another path, another site,
// a "//host" or any other query still fails.
const SHARED_FRAME = ["siteShell.js", "urbanoMenu.js"];
const withoutVersion = (src: string) => src.replace(/\?v=[A-Za-z0-9-]+$/, "");
const ORIGIN = "https://gaming.urbanohn.com";

const QUESTIONS = [
  { promptText: "¿Capital de Honduras?", options: ["Tegucigalpa", "San Pedro Sula", "La Ceiba"], correctOptionIndex: 0, points: 20 },
  { promptText: "¿Cuál es el océano más grande?", options: ["Atlántico", "Pacífico"], correctOptionIndex: 1, points: 10 },
];

const openWindows: Array<{ close(): void }> = [];
afterEach(() => {
  while (openWindows.length) openWindows.pop()!.close();
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function room(names: string[] = ["Ana", "Beto", "Caro"], capabilities: string[] = ["TRIVIA"]) {
  const repo = new InMemorySessionRepository();
  const session = await createSession(repo);
  await setSessionCapabilities(repo, session.sessionId, session.hostToken, capabilities as any);
  const players = [];
  for (const name of names) players.push(await joinSession(repo, session.roomCode, name));
  return { repo, session, players };
}
type Room = Awaited<ReturnType<typeof room>>;

async function prepare(r: Room, questions = QUESTIONS) {
  await lockLobby(r.repo, r.session.sessionId, r.session.hostToken);
  return (await prepareQuestions(r.repo, r.session.sessionId, r.session.hostToken, questions)).questions;
}

const ask = (r: Room, preparedQuestionId: string) =>
  startSession(r.repo, r.session.sessionId, r.session.hostToken, { engineType: "MULTIPLE_CHOICE", preparedQuestionId }, "CURRENT_SEGMENT").catch(() =>
    startSession(r.repo, r.session.sessionId, r.session.hostToken, { engineType: "MULTIPLE_CHOICE", preparedQuestionId }, "NEW_SEGMENT"),
  );

const answer = (r: Room, player: number, option: number) => submitResponse(r.repo, r.session.sessionId, r.players[player]!.participantToken, String(option));

async function reveal(r: Room) {
  await closeSubmissions(r.repo, r.session.sessionId, r.session.hostToken);
  await revealResults(r.repo, r.session.sessionId, r.session.hostToken);
}

interface Options {
  storage?: Record<string, string>;
  opener?: boolean;
  reducedMotion?: boolean;
}

async function screen(r: Room | null, options: Options = {}) {
  const errors: unknown[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    if (!/Not implemented/.test(String(error?.message))) errors.push(error);
  });
  const dom = new JSDOM(HTML.replace(/<script src="[^"]*"><\/script>/g, ""), {
    url: ORIGIN + "/pantalla.html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
  });
  openWindows.push(dom.window);
  const w = dom.window as unknown as Record<string, any>;
  for (const [name, value] of Object.entries(options.storage ?? {})) dom.window.sessionStorage.setItem(name, value);

  // timers are the test's: nothing happens until the test says
  const timers = new Map<number, { fn: () => unknown; delay: number; repeats: boolean }>();
  let nextTimer = 1;
  let now = 10_000;
  w.setTimeout = (fn: () => unknown, delay = 0) => { const id = nextTimer++; timers.set(id, { fn, delay, repeats: false }); return id; };
  w.setInterval = (fn: () => unknown, delay = 0) => { const id = nextTimer++; timers.set(id, { fn, delay, repeats: true }); return id; };
  w.clearTimeout = w.clearInterval = (id: number) => { timers.delete(id); };
  Object.defineProperty(w.performance, "now", { value: () => now, configurable: true });
  w.matchMedia = () => ({ matches: options.reducedMotion === true, addEventListener: () => undefined });

  const host = { closed: false, asked: [] as Array<{ data: any; origin: string }>, postMessage(data: any, origin: string) { this.asked.push({ data, origin }); } };
  Object.defineProperty(w, "opener", { value: options.opener === false ? null : host, configurable: true });

  const server = { repo: r?.repo ?? null, mode: "ok" as "ok" | "offline" };
  const calls: Array<{ url: string; init: any }> = [];
  w.fetch = async (url: string, init: any = {}) => {
    calls.push({ url: String(url), init });
    if (server.mode === "offline") throw new Error("offline");
    const sessionId = decodeURIComponent(String(url).replace("/api/sessions/", ""));
    const token = String(init.headers.authorization).replace(/^Bearer /, "");
    try {
      const body = JSON.stringify(await getSession(server.repo!, sessionId, token));
      return { status: 200, ok: true, json: async () => JSON.parse(body) };
    } catch (error) {
      const status = /Denied/.test((error as Error).name) ? 403 : 404;
      return { status, ok: false, json: async () => ({ error: "x" }) };
    }
  };

  const doc = dom.window.document;
  for (const code of SCRIPTS) {
    const script = doc.createElement("script");
    script.textContent = code;
    doc.body.appendChild(script);
  }
  await settle();

  const run = async (delay: number) => {
    const due = Array.from(timers.entries()).filter(([, t]) => t.delay === delay);
    for (const [id, t] of due) {
      if (!t.repeats) timers.delete(id);
      await t.fn();
    }
    await settle();
  };
  const $ = (id: string) => doc.getElementById(id) as any;
  const page = {
    dom, doc, w, host, calls, server, errors, timers, $, run,
    scene: () => doc.querySelector("#scene .scene") as HTMLElement,
    id: () => (doc.querySelector("#scene .scene") as HTMLElement | null)?.getAttribute("data-screen") ?? "",
    text: () => (doc.querySelector("#scene") as HTMLElement).textContent ?? "",
    /** A message as the window that opened this one would send it. */
    async tell(target: Room, from: { source?: unknown; origin?: string } = {}) {
      server.repo = target.repo;
      const event = new w.MessageEvent("message", {
        data: { type: "urbano-pantalla:sala", room: { sessionId: target.session.sessionId, roomCode: target.session.roomCode, hostToken: target.session.hostToken } },
      });
      Object.defineProperty(event, "origin", { value: from.origin ?? ORIGIN });
      Object.defineProperty(event, "source", { value: "source" in from ? from.source : host });
      dom.window.dispatchEvent(event);
      await settle();
    },
    /** What the host's clock says, as the host window sends it. */
    async clock(clock: Record<string, unknown> | null, step: Record<string, unknown> | null = null) {
      const event = new w.MessageEvent("message", { data: { type: "urbano-pantalla:reloj", clock, step } });
      Object.defineProperty(event, "origin", { value: ORIGIN });
      Object.defineProperty(event, "source", { value: host });
      dom.window.dispatchEvent(event);
      await settle();
    },
    /** The next poll of the room. */
    async poll() {
      await run(2000);
    },
    async press(key: string) {
      now += 1000;
      doc.body.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true }));
      await settle();
    },
    async next() {
      now += 1000;
      $("btn-next").click();
      await settle();
    },
  };
  return page;
}

describe("the big screen follows a real Trivia room", () => {
  it("shows the lobby with the code, the address to join, a QR that carries the code, and who is in", async () => {
    const r = await room(["Ana", "Beto"]);
    const p = await screen(r);
    await p.tell(r);
    expect(p.id()).toBe("lobby:" + r.session.sessionId);
    expect(p.text()).toContain(r.session.roomCode);
    expect(p.text()).toContain("gaming.urbanohn.com/participant.html");
    expect(p.text()).toContain("Ana");
    expect(p.text()).toContain("2 jugadores");
    const qr = p.doc.querySelector(".qr")!;
    expect(qr.getAttribute("data-join-url")).toBe(ORIGIN + "/participant.html?code=" + r.session.roomCode);
    expect(qr.querySelector("svg path")!.getAttribute("d")!.length).toBeGreaterThan(500);

    await joinSession(r.repo, r.session.roomCode, "Caro");
    await p.poll();
    expect(p.text()).toContain("Caro");
    expect(p.text()).toContain("3 jugadores");
    expect(p.errors).toEqual([]);
  });

  it("never shows the correct answer before the reveal, nor a question that has not been asked", async () => {
    const r = await room();
    const prepared = await prepare(r);
    const p = await screen(r);
    await p.tell(r);
    expect(p.id()).toBe("inicio:" + r.session.sessionId);
    expect(p.text()).toContain("2 preguntas preparadas");
    for (const q of QUESTIONS) expect(p.text()).not.toContain(q.promptText);
    for (const q of QUESTIONS) for (const option of q.options) expect(p.text()).not.toContain(option);

    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    expect(p.text()).toContain("¿Capital de Honduras?");
    expect(p.text()).toContain("Pregunta 1 de 2");
    expect(p.text()).toContain("Vale 20 puntos");
    expect(p.text()).toContain("0 de 3 respondieron");
    expect(p.text()).not.toContain(QUESTIONS[1]!.promptText);
    expect(p.text()).not.toContain("Pacífico");
    expect(p.doc.querySelector("#scene .is-correct, #scene .is-wrong, #scene .verdict, #scene .chart")).toBeNull();
    expect(p.doc.body.innerHTML).not.toContain(r.session.hostToken);

    await answer(r, 0, 0);
    await answer(r, 1, 1);
    await p.poll();
    expect(p.text()).toContain("2 de 3 respondieron");
    expect(p.doc.querySelector("#scene .is-correct")).toBeNull();

    await closeSubmissions(r.repo, r.session.sessionId, r.session.hostToken);
    await p.poll();
    expect(p.text()).toContain("Respuestas cerradas");
    expect(p.doc.querySelector("#scene .is-correct, #scene .chart")).toBeNull();

    await revealResults(r.repo, r.session.sessionId, r.session.hostToken);
    await p.poll();
    expect(p.id()).toContain("reveal:");
    expect(p.doc.querySelector("#scene .option.is-correct")!.textContent).toContain("Tegucigalpa");
    expect(p.text()).toContain("1 de 2 respuestas acertó · 1 sin responder");
    expect(Array.from(p.doc.querySelectorAll("#scene .chart .count")).map((n) => n.textContent)).toEqual(["1", "1", "0"]);
  });

  it("shows the places after a reveal when asked, with what the question added", async () => {
    const r = await room();
    const prepared = await prepare(r);
    const p = await screen(r);
    await p.tell(r);
    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    await answer(r, 1, 0);
    await reveal(r);
    await p.poll();
    await p.next();
    expect(p.id()).toContain("posiciones:");
    const rows = Array.from(p.doc.querySelectorAll("#scene .board .row")).map((row) => row.textContent);
    expect(rows[0]).toContain("Beto");
    expect(rows[0]).toContain("+20");
    expect(rows[0]).toContain("20 puntos");
    await p.press("ArrowLeft");
    expect(p.id()).toContain("reveal:");
  });

  it("ends with the ceremony: the summary, the podium from third place up, confetti, and the final table", async () => {
    const r = await room();
    const prepared = await prepare(r);
    const p = await screen(r);
    await p.tell(r);
    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    await answer(r, 0, 0);
    await answer(r, 1, 0);
    await reveal(r);
    await p.poll();
    await ask(r, prepared[1]!.preparedQuestionId);
    await p.poll();
    await answer(r, 0, 1);
    await reveal(r);
    await p.poll();
    await completeSession(r.repo, r.session.sessionId, r.session.hostToken);
    await p.poll();

    expect(p.text()).toContain("¡Partida terminada!");
    const stats = Array.from(p.doc.querySelectorAll("#scene .stat")).map((s) => s.textContent);
    expect(stats).toEqual(["2preguntas", "3jugadores", "3aciertos en 3 respuestas"]);
    expect(p.$("confetti").children.length).toBe(0);
    expect(p.text()).not.toContain("Ana");

    await p.next(); // Podio
    await p.next(); // 3.º
    await p.next(); // 2.º
    await p.next(); // 1.º
    expect(p.text()).toContain("Ana");
    await p.next(); // Celebrar
    expect(p.id()).toContain("celebracion:");
    expect(p.$("confetti").children.length).toBeGreaterThan(100);
    await p.poll();
    expect(p.id()).toContain("celebracion:"); // a server answer does not move the presenter
    await p.next();
    expect(p.id()).toContain("clasificacion:");
    expect(p.text()).toContain("Caro");
  });

  it("does not invent an ending: nobody scored, or nothing was asked", async () => {
    const r = await room();
    const prepared = await prepare(r);
    const p = await screen(r);
    await p.tell(r);
    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    await answer(r, 0, 2);
    await reveal(r);
    await p.poll();
    await completeSession(r.repo, r.session.sessionId, r.session.hostToken);
    await p.poll();
    expect(p.text()).toContain("Esta vez nadie sumó puntos.");
    expect(p.doc.querySelector("#scene .podium, #scene .stats")).toBeNull();

    const empty = await room(["Dani"]);
    await completeSession(empty.repo, empty.session.sessionId, empty.session.hostToken);
    await p.tell(empty);
    expect(p.text()).toContain("La sala terminó");
    expect(p.text()).not.toContain("nadie");
  });

  it("goes to the next match when the host says the room changed", async () => {
    const r = await room();
    await completeSession(r.repo, r.session.sessionId, r.session.hostToken);
    const p = await screen(r);
    await p.tell(r);
    const successor = await createSuccessorSession(r.repo, r.session.sessionId, r.session.hostToken);
    await p.tell({ repo: r.repo, session: successor, players: [] });
    expect(p.id()).toBe("lobby:" + successor.sessionId);
    expect(p.text()).toContain("Partida 2");
    expect(p.text()).toContain(successor.roomCode);
    const before = p.calls.length;
    await p.poll();
    expect(p.calls.slice(before).every((c) => c.url.endsWith(successor.sessionId))).toBe(true);
  });

  it("only reads, with the host's token in a header and never in the address", async () => {
    const r = await room();
    const p = await screen(r);
    await p.tell(r);
    await p.poll();
    expect(p.calls.length).toBeGreaterThan(1);
    for (const call of p.calls) {
      expect(call.init.method).toBe("GET");
      expect(call.init.body).toBeUndefined();
      expect(call.url).not.toContain(r.session.hostToken);
      expect(call.init.headers.authorization).toBe("Bearer " + r.session.hostToken);
    }
  });

  it("takes its room only from the window that opened it, on this site", async () => {
    const r = await room();
    const p = await screen(r);
    await p.tell(r, { source: { postMessage() {} } });
    await p.tell(r, { origin: "https://example.com" });
    expect(p.calls).toEqual([]);
    expect(p.host.asked.length).toBeGreaterThan(0);
    expect(p.host.asked[0]).toEqual({ data: { type: "urbano-pantalla:sala?" }, origin: ORIGIN });
    await p.tell(r);
    expect(p.calls.length).toBe(1);
  });

  it("keeps the last screen while offline, and comes back", async () => {
    const r = await room();
    const p = await screen(r);
    await p.tell(r);
    p.server.mode = "offline";
    await p.poll();
    expect(p.$("connection").hidden).toBe(false);
    expect(p.text()).toContain(r.session.roomCode);
    p.server.mode = "ok";
    await p.poll();
    expect(p.$("connection").hidden).toBe(true);
  });

  it("says so when the room is gone or nobody says which room it is", async () => {
    const r = await room();
    const p = await screen(r);
    await p.tell({ ...r, session: { ...r.session, hostToken: "not-the-token" } });
    expect(p.text()).toContain("Esta sala ya no está disponible.");

    const alone = await screen(null, { opener: false });
    expect(alone.text()).toContain("Falta la sala.");
    const silent = await screen(null);
    expect(silent.text()).toContain("Conectando…");
    await silent.run(6000);
    expect(silent.text()).toContain("Falta la sala.");
  });

  it("comes back to its room after a reload, even if the host page does not answer", async () => {
    const r = await room();
    const first = await screen(r);
    await first.tell(r);
    const stored = { urbanoPantallaSala: first.dom.window.sessionStorage.getItem("urbanoPantallaSala")! };
    const again = await screen(r, { storage: stored });
    expect(again.text()).toContain(r.session.roomCode);
  });

  it("shows names and texts as typed, never as markup", async () => {
    const hostile = '<img src=x onerror="window.__xss=1">';
    const r = await room([hostile, "Ana"]);
    const prepared = await prepare(r, [{ promptText: hostile, options: [hostile, "</li><b>x</b>"], correctOptionIndex: 0, points: 5 }]);
    const p = await screen(r);
    await p.tell(r);
    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    expect(p.text()).toContain(hostile);
    await answer(r, 0, 1);
    await reveal(r);
    await p.poll();
    await p.next();
    expect(p.text()).toContain(hostile);
    expect(p.doc.querySelector("#scene b, #scene img[src='x']")).toBeNull();
    expect(p.w.__xss).toBeUndefined();
  });
});

describe("the files of the big screen", () => {
  it("load only their own scripts and styles, under a policy that allows nothing else, and never parse markup", () => {
    // the screen's five scripts, then the shared frame's two, in this order and nothing else
    expect(Array.from(HTML.matchAll(/<script src="([^"]+)"/g)).map((m) => withoutVersion(m[1]!))).toEqual([...NAMES, ...SHARED_FRAME].map((n) => "/" + n));
    expect(HTML).toContain("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'");
    expect(HTML).not.toMatch(/\son[a-z]+=|<script(?![^>]*\bsrc=)|https?:\/\//i);
    for (const asset of [...HTML.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => withoutVersion(m[1]!))) expect(existsSync(path.join(process.cwd(), "public", asset)), asset).toBe(true);
    for (const code of SCRIPTS) expect(code).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|localStorage/);
    for (const match of read("public/trivia-screen.css").matchAll(/url\("([^"]+)"\)/g)) expect(existsSync(path.join(process.cwd(), "public", match[1]!))).toBe(true);
  });

  it("the shared frame it also loads builds markup only from fixed text, reads no field, query or storage, and reaches no other site", () => {
    // The screen's own five scripts never parse markup (scanned in the test above). The frame's two are the only other code on this page, and they
    // do parse some: this scan keeps that harmless. Every piece of markup is fixed text of the frame's own; it reads no field, no query or hash and
    // no storage (only the page's path); it makes no request to another site (its one other address is the logo's link, followed only if pressed); and its one request made by script (the Admin button's same-site check) sits behind the sign-in
    // script, which this page does not load. The station page (canje-the-pub.html) loads the same two files.
    for (const name of SHARED_FRAME) {
      const code = read("public/" + name);
      expect(code, name).not.toMatch(/outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|srcdoc|DOMParser|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe|\b(?:createElement|make)\(\s*["'`](?:script|iframe|object|embed|link|base|form|meta)["'`]/);
      expect(code, name).not.toMatch(/XMLHttpRequest|sendBeacon|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|document\.cookie|location\.(?:search|hash|href)|window\.name|\.value\b/);
      // each markup sink is fed fixed text: a quoted literal, the frame's constant (assigned once, from a literal) or an icon drawn from a literal path
      const sinks = [...code.matchAll(/\.innerHTML\s*\+?=\s*([^;]+);/g)].map((m) => m[1]!.trim());
      expect(sinks.length, name).toBeGreaterThan(0);
      expect((code.match(/innerHTML/g) ?? []).length, name).toBe(sinks.length); // every mention is one of these sinks: no bracket, Object.assign or ||= form can hide another
      for (const fed of sinks) expect(fed, name).toMatch(/^(?:brandMarkup|'[^'\\]*'|svg\("[^"\\]*"\))$/);
      expect((code.match(/\bbrandMarkup\s*\+?=(?!=)/g) ?? []).length, name).toBe((code.match(/\bbrandMarkup\s*=\s*'[^'\\]*';/g) ?? []).length);
      // the only addresses: the logo's link to urbanohn.com (followed only if pressed) and the SVG namespace of an inline icon (never loaded)
      expect([...code.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => m[0]), name).toEqual(name === "siteShell.js" ? ["https://urbanohn.com/"] : ["http://www.w3.org/2000/svg"]);
      // the only request: urbanoMenu.js asks one same-site question, and only once it has found the sign-in script
      const asks = [...code.matchAll(/\bfetch\(\s*([^,)]+)/g)].map((m) => m[1]!.trim());
      expect(asks, name).toEqual(name === "urbanoMenu.js" ? ['"/api/gaming/admin-portal/access"'] : []);
      const gate = code.indexOf('if (typeof UrbanoAuth === "undefined") return;');
      if (asks.length) expect(gate > -1 && gate < code.indexOf("fetch("), name).toBe(true);
    }
  });

  it("makes the same QR codes that Apple's reader read back exactly (2026-12-08)", () => {
    const scope: Record<string, any> = {};
    new Function("window", read("public/triviaScreenQr.js"))(scope);
    const fingerprint = (text: string) => {
      const matrix = scope.TriviaScreenQr.matrix(text) as boolean[][];
      return [(matrix.length - 17) / 4, createHash("sha256").update(matrix.map((row) => row.map((c) => (c ? 1 : 0)).join("")).join("\n")).digest("hex")];
    };
    expect(fingerprint("http://127.0.0.1:3000/participant.html?code=H7K2PQ")).toEqual([4, "39e1b211d2c1edbbbf074ea7f5152e3152bafa4a2c9609c2c9363aa692267786"]);
    expect(fingerprint("x".repeat(150))).toEqual([8, "9782fa7f0642d3e6b22295c01fc9e2fe9a0f19d22af2cf7b3964dcb6a932e44e"]);
  });
});

// ---- what goes on by itself -------------------------------------------------------------------------------------------------

/** A room whose last prepared question has just been answered and revealed, with the screen showing it. */
async function atLastReveal() {
  const r = await room();
  const prepared = await prepare(r);
  const p = await screen(r);
  await p.tell(r);
  for (const [i, question] of prepared.entries()) {
    await ask(r, question.preparedQuestionId);
    await p.poll();
    await answer(r, 0, QUESTIONS[i]!.correctOptionIndex);
    await answer(r, 1, 0);
    await reveal(r);
    await p.poll();
  }
  return { r, p };
}

describe("the podium comes by itself", () => {
  it("goes from the last answer to the celebration and the final table, without the room being closed", async () => {
    const { r, p } = await atLastReveal();
    expect(p.id()).toContain("reveal:");
    await p.run(8000);
    expect(p.text()).toContain("¡Partida terminada!");
    const seen = [];
    for (const delay of [6000, 3500, 4500, 4500, 4500, 10000]) {
      await p.run(delay);
      seen.push(p.id().split(":")[0]);
    }
    expect(seen.at(-1)).toBe("clasificacion");
    expect(seen).toContain("celebracion");
    // closing the room afterwards keeps the same ending: it does not start over
    await completeSession(r.repo, r.session.sessionId, r.session.hostToken);
    await p.poll();
    expect(p.id()).toContain("clasificacion:");
  });

  it("plays again for a second round, and waits for a person to start it", async () => {
    const { r, p } = await atLastReveal();
    await p.run(8000);
    await p.next(); // into the ceremony, where it can be skipped
    await p.press("s"); // to the final table
    expect(p.id()).toContain("clasificacion:");
    const more = (await prepareQuestions(r.repo, r.session.sessionId, r.session.hostToken, [QUESTIONS[0]!])).questions;
    await p.poll();
    expect(p.id()).toContain("clasificacion:");
    const last = [...p.host.asked];
    const key = ((await getSession(r.repo, r.session.sessionId, r.session.hostToken)) as any).currentInteractionInstanceId;
    await p.clock(null, { step: "next", key });
    expect(p.$("btn-next").textContent).toBe("Siguiente pregunta");
    await p.next();
    expect(p.host.asked.slice(last.length).map((m) => m.data.step)).toEqual(["next"]);
    await ask(r, more[0]!.preparedQuestionId);
    await p.poll();
    await answer(r, 0, 0);
    await reveal(r);
    await p.poll();
    await p.run(8000);
    expect(p.text()).toContain("¡Partida terminada!");
  });

  it("is not started before the last question, nor while the clock is paused", async () => {
    const r = await room();
    const prepared = await prepare(r);
    const p = await screen(r);
    await p.tell(r);
    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    await answer(r, 0, 0);
    await reveal(r);
    await p.poll();
    await p.run(8000);
    expect(p.id()).toContain("reveal:");

    const last = await atLastReveal();
    await last.p.clock({ key: "x", phase: "last", remaining: 0, total: 0, paused: true });
    await last.p.run(8000);
    expect(last.p.id()).toContain("reveal:");
  });

  it("stops moving by itself once whoever is at the screen goes back", async () => {
    const { p } = await atLastReveal();
    await p.run(8000);
    await p.run(6000);
    await p.press("ArrowLeft");
    const held = p.id();
    for (const delay of [6000, 3500, 4500, 10000]) await p.run(delay);
    expect(p.id()).toBe(held);
  });
});

describe("the clock on the big screen", () => {
  it("counts the time to answer, says when it is paused, and brings the places after the answer", async () => {
    const r = await room();
    const prepared = await prepare(r);
    const p = await screen(r);
    await p.tell(r);
    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    const read = await getSession(r.repo, r.session.sessionId, r.session.hostToken);
    const key = (read as any).currentInteractionInstanceId;
    await p.clock({ key, phase: "answer", remaining: 4, total: 20, paused: false });
    expect([p.$("clock").hidden, p.$("clock").textContent]).toEqual([false, "4segundos"]);
    await p.clock({ key, phase: "answer", remaining: 4, total: 20, paused: true });
    expect(p.$("clock").textContent).toBe("4En pausa");
    await p.clock({ key: "another", phase: "answer", remaining: 4, total: 20, paused: false });
    expect(p.$("clock").hidden).toBe(true);

    await answer(r, 0, 0);
    await reveal(r);
    await p.poll();
    await p.clock({ key, phase: "reveal", remaining: 11, total: 12, paused: false });
    expect(p.id()).toContain("reveal:");
    await p.clock({ key, phase: "reveal", remaining: 6, total: 12, paused: false });
    expect(p.id()).toContain("posiciones:");
  });
});

describe("moving the game from the big screen", () => {
  const asked = (p: Awaited<ReturnType<typeof screen>>) => p.host.asked.filter((m) => m.data.type === "urbano-pantalla:avanzar").map((m) => m.data.step);

  it("offers the next step the host page offers, and asks it for it", async () => {
    const r = await room();
    const prepared = await prepare(r);
    const p = await screen(r);
    await p.tell(r);
    await ask(r, prepared[0]!.preparedQuestionId);
    await p.poll();
    expect(p.$("btn-next").disabled).toBe(true);
    const key = ((await getSession(r.repo, r.session.sessionId, r.session.hostToken)) as any).currentInteractionInstanceId;
    await p.clock(null, { step: "answer", key });
    expect([p.$("btn-next").textContent, p.$("btn-next").disabled]).toEqual(["Mostrar respuesta", false]);
    await p.press(" "); // three have not answered: the first press only warns
    expect(asked(p)).toEqual([]);
    expect(p.$("notice").textContent).toContain("Faltan 3 personas");
    expect(p.$("btn-next").textContent).toBe("Sí, mostrar (faltan 3)");
    await p.press(" ");
    expect(asked(p)).toEqual(["answer"]);

    await answer(r, 0, 0);
    await reveal(r);
    await p.poll();
    await p.clock(null, { step: "next", key });
    await p.press(" "); // this window's own step first: the places
    expect(p.id()).toContain("posiciones:");
    await p.press(" ");
    expect(asked(p)).toEqual(["answer", "next"]);
    await p.clock(null, { step: "next", key: "an older question" });
    expect(p.$("btn-next").disabled).toBe(true);
  });

  it("starts the game from its button, not from a stray key", async () => {
    const r = await room();
    const p = await screen(r);
    await p.tell(r);
    await p.clock(null, { step: "start", key: null });
    expect(p.$("btn-next").textContent).toBe("Empezar Trivia");
    await p.press(" ");
    expect(asked(p)).toEqual([]);
    await p.next();
    expect(asked(p)).toEqual(["start"]);
  });

  it("goes to the podium at once after the last answer", async () => {
    const { p } = await atLastReveal();
    await p.press(" "); // the places
    await p.press(" ");
    expect(p.text()).toContain("¡Partida terminada!");
  });
});

describe("the clock itself", () => {
  const clock = () => {
    const scope: Record<string, any> = {};
    new Function("window", read("public/triviaClock.js"))(scope);
    return scope.TriviaClock.create();
  };
  const asking = { seconds: 20, key: "q1", state: "PROMPT_ACTIVE", submitted: 0, eligible: 3, hasNext: true };
  const revealed = { ...asking, state: "RESULT_REVEAL" };

  it("asks to go on when the time is up, once, and again if nothing happened", () => {
    const c = clock();
    expect(c.tick(0, asking)).toEqual({ view: { key: "q1", phase: "answer", remaining: 20, total: 20, paused: false }, advance: false });
    expect(c.tick(19_500, asking).advance).toBe(false);
    expect(c.tick(20_000, asking).advance).toBe(true);
    expect(c.tick(20_250, asking).advance).toBe(false);
    expect(c.tick(24_100, asking).advance).toBe(true);
  });

  it("goes on early when everyone answered, and after the answer goes to the next question", () => {
    const c = clock();
    c.tick(0, asking);
    expect(c.tick(3_000, { ...asking, submitted: 3 }).advance).toBe(true);
    expect(c.tick(3_500, revealed).view).toEqual({ key: "q1", phase: "reveal", remaining: 12, total: 12, paused: false });
    expect(c.tick(15_500, revealed).advance).toBe(true);
    const ended = { view: { key: "q1", phase: "last", remaining: 0, total: 0, paused: false }, advance: false };
    expect(c.tick(40_000, { ...revealed, hasNext: false })).toEqual(ended);
    // questions queued afterwards are a new round: a person starts it
    expect(c.tick(41_000, revealed)).toEqual(ended);
    expect(c.tick(90_000, revealed)).toEqual(ended);
  });

  it("with no time limit, goes on only when everyone has answered", () => {
    const c = clock();
    const untimed = { ...asking, seconds: 0, auto: true };
    expect(c.tick(0, untimed)).toEqual({ view: null, advance: false });
    expect(c.tick(600_000, { ...untimed, submitted: 2 }).advance).toBe(false);
    expect(c.tick(600_250, { ...untimed, submitted: 3 }).advance).toBe(true);
    expect(c.tick(601_000, { ...untimed, state: "RESULT_REVEAL" }).view?.remaining).toBe(12);
  });

  it("keeps the time left while paused, and does nothing without seconds or a question", () => {
    const c = clock();
    c.tick(0, asking);
    c.setPaused(true, 5_000);
    expect(c.tick(60_000, { ...asking, submitted: 3 })).toEqual({ view: { key: "q1", phase: "answer", remaining: 15, total: 20, paused: true }, advance: false });
    c.setPaused(false, 60_000);
    expect(c.tick(74_000, asking).advance).toBe(false);
    expect(c.tick(75_000, asking).advance).toBe(true);
    expect(c.tick(80_000, { ...asking, seconds: 0 })).toEqual({ view: null, advance: false });
    expect(c.tick(80_000, { ...asking, key: null })).toEqual({ view: null, advance: false });
  });
});

describe("the host page during a Trivia", () => {
  const HOSTING = {
    urbano_gaming_active_host_runtime_type: "SESSION",
    urbano_gaming_dev_harness_host: JSON.stringify({ sessionId: "11111111-2222-3333-4444-555555555555", roomCode: "H7K2PQ", hostToken: "host-secret" }),
  };
  const view = async (over: Record<string, unknown>) => {
    const r = await room(["Ana"]);
    const read = JSON.parse(JSON.stringify(await getSession(r.repo, r.session.sessionId, r.session.hostToken)));
    return { ...read, sessionId: "11111111-2222-3333-4444-555555555555", state: "LOBBY_LOCKED", preparedQuestions: [], ...over };
  };
  const hosting = async (state: Record<string, any>) => {
    const posts: Array<[string, any]> = [];
    const p = await page("host", {
      storage: HOSTING,
      respond: (url, body) => {
        if (body === null) return { status: 200, json: JSON.parse(JSON.stringify(state)) };
        const command = url.split("/").pop()!;
        posts.push([command, body]);
        if (command === "close-submissions") state.interactionState = "SUBMISSIONS_CLOSED";
        if (command === "reveal") state.interactionState = "RESULT_REVEAL";
        return { status: 200, json: {} };
      },
    });
    await p.refresh();
    return { p, posts };
  };

  it("offers ready-made questions instead of a button that does nothing, and saves the category picked", async () => {
    const { p, posts } = await hosting(await view({}));
    expect(p.byId("btn-primary-action").style.display).toBe("none");
    const buttons = Array.from(p.byId("triviaCategoryList").children) as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent)).toEqual(["Cultura general", "Honduras", "Fútbol", "Ciencia", "Geografía"]);
    buttons[1]!.click();
    await settle();
    expect(posts.map(([command]) => command)).toEqual(["prepared-questions"]);
    const saved = posts[0]![1].questions as Array<{ promptText: string; options: string[]; correctOptionIndex: number; points: number }>;
    expect(saved).toHaveLength(10);
    expect(saved[0]!.options[saved[0]!.correctOptionIndex]).toBe("Tegucigalpa");
    expect([...saved[0]!.options].sort()).toEqual(["Comayagua", "La Ceiba", "San Pedro Sula", "Tegucigalpa"]);
  });

  it("says where the podium is once the last question is answered, with no leftover start button", async () => {
    const { p } = await hosting(await view({
      interactionState: "RESULT_REVEAL", currentEngineType: "MULTIPLE_CHOICE", currentPrompt: { text: "Q", options: ["a", "b"], correctOptionIndex: 0 },
    }));
    expect(p.byId("btn-primary-action").style.display).toBe("none");
    expect(p.byId("triviaNextQuestionHint").textContent).toContain("pick a category, or end the session");
    expect(p.byId("triviaCategories").style.display).toBe("");
  });

  it("does what its own big screen asks, when that is still on offer", async () => {
    const state = await view({
      interactionState: "PROMPT_ACTIVE", currentEngineType: "MULTIPLE_CHOICE", currentInteractionInstanceId: "q1",
      currentPrompt: { text: "Q", options: ["a", "b"], correctOptionIndex: null },
    });
    const { p, posts } = await hosting(state);
    const mine = { closed: false, opener: p.w, postMessage() {} };
    const send = async (data: Record<string, unknown>, source: unknown = mine) => {
      const event = new p.w.MessageEvent("message", { data });
      Object.defineProperty(event, "origin", { value: "http://localhost" });
      Object.defineProperty(event, "source", { value: source });
      p.w.dispatchEvent(event);
      await settle();
      await settle();
    };
    await send({ type: "urbano-pantalla:sala?" });
    await send({ type: "urbano-pantalla:avanzar", step: "answer", key: "q1" }, { opener: p.w, postMessage() {} });
    await send({ type: "urbano-pantalla:avanzar", step: "next", key: "q1" });
    expect(posts).toEqual([]);
    await send({ type: "urbano-pantalla:avanzar", step: "answer", key: "q1" });
    expect(posts.map(([command]) => command)).toEqual(["close-submissions", "reveal"]);
  });

  it("asks for a second press before showing an answer somebody is still working on", async () => {
    const { p, posts } = await hosting(await view({
      interactionState: "PROMPT_ACTIVE", currentEngineType: "MULTIPLE_CHOICE", currentInteractionInstanceId: "q1",
      currentPrompt: { text: "Q", options: ["a", "b"], correctOptionIndex: null }, submittedCount: 0, eligibleParticipantCount: 1,
    }));
    let now = 1_000_000;
    p.w.Date.now = () => now;
    const button = p.byId("btn-primary-action") as unknown as HTMLButtonElement;
    button.click();
    button.click(); // a double click is one press
    await settle();
    expect(posts).toEqual([]);
    expect(button.textContent).toBe("Not everyone answered: tap again");
    now += 1000;
    button.click();
    await settle();
    await settle();
    expect(posts.map(([command]) => command).slice(0, 2)).toEqual(["close-submissions", "reveal"]);
  });

  it("closes and reveals by itself when the time the host chose runs out, and waits while paused", async () => {
    const state = await view({
      interactionState: "PROMPT_ACTIVE", currentEngineType: "MULTIPLE_CHOICE", currentInteractionInstanceId: "q1",
      currentPrompt: { text: "Q", options: ["a", "b"], correctOptionIndex: null }, submittedCount: 0, eligibleParticipantCount: 1,
    });
    const { p, posts } = await hosting(state);
    let now = 1_000_000;
    p.w.Date.now = () => now;
    const select = p.byId("triviaClockSeconds");
    select.value = "15";
    p.w.chooseClockSeconds();
    await p.refresh();
    expect(p.byId("triviaClockLeft").textContent).toBe("15");

    p.w.toggleClockPause();
    now += 60_000;
    p.w.tickClock();
    expect(posts).toEqual([]);
    p.w.toggleClockPause();
    now += 15_000;
    p.w.tickClock();
    await settle();
    await settle();
    expect(posts.map(([command]) => command)).toEqual(["close-submissions", "reveal"]);
  });
});

// ---- the two pages that lead there ----------------------------------------------------------------------------------------

/** host.html or participant.html whole, with the real shared polling factory and a stand-in for every request. */
async function page(
  file: "host" | "participant",
  options: { query?: string; storage?: Record<string, string>; model?: Record<string, unknown>; respond?: (url: string, body: any) => { status: number; json: unknown } | null } = {},
) {
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    if (!/Not implemented/.test(String(error?.message))) console.error(error);
  });
  const dom = new JSDOM(read(`public/${file}.html`), {
    url: `http://localhost/${file}.html${options.query ?? ""}`,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const w = window as any;
      w.scrollTo = () => {};
      for (const [name, value] of Object.entries(options.storage ?? {})) w.sessionStorage.setItem(name, value);
      w.fetch = async (url: string, init: any = {}) => {
        const own = options.respond?.(String(url), init.body ? JSON.parse(init.body) : null);
        if (own) return { status: own.status, json: async () => own.json };
        return options.model ? { status: 200, json: async () => options.model } : { status: 404, json: async () => ({}) };
      };
      for (const script of ["sessionSync.js", "pokerParticipant.js", "confetti.js", "triviaClock.js", "triviaCategories.js"]) w.eval(read("public/" + script));
    },
  });
  openWindows.push(dom.window);
  await settle();
  const w = dom.window as any;
  return { w, byId: (id: string) => w.document.getElementById(id) as HTMLElement & { value: string }, refresh: () => w[file === "host" ? "hostRefresh" : "participantRefresh"]() };
}

describe("the way to the big screen", () => {
  const HOSTING = {
    urbano_gaming_active_host_runtime_type: "SESSION",
    urbano_gaming_dev_harness_host: JSON.stringify({ sessionId: "11111111-2222-3333-4444-555555555555", roomCode: "H7K2PQ", hostToken: "host-secret" }),
  };
  const model = async (capabilities: string[], legacy = false) => {
    const r = await room(["Ana"], capabilities);
    const read = JSON.parse(JSON.stringify(await getSession(r.repo, r.session.sessionId, r.session.hostToken)));
    return { ...read, sessionId: "11111111-2222-3333-4444-555555555555", ...(legacy ? { declaredCapabilities: [], legacyUndeclared: true } : {}) };
  };

  it("is offered to the host of a Trivia room, and not in a room without Trivia", async () => {
    for (const [capabilities, legacy, shown] of [[["TRIVIA"], false, true], [["QUIZ"], false, false], [["DUEL"], false, false], [["TRIVIA"], true, true]] as const) {
      const p = await page("host", { storage: HOSTING, model: await model([...capabilities], legacy) });
      await p.refresh();
      expect([capabilities, legacy, p.byId("btn-big-screen").style.display !== "none"]).toEqual([capabilities, legacy, shown]);
      expect(p.byId("bigScreenHint").style.display !== "none").toBe(shown);
    }
  });

  it("gives a rematch room the same game, so that people can join it and the big screen follows", async () => {
    const posts: Array<[string, any]> = [];
    const SUCCESSOR = "99999999-2222-3333-4444-555555555555";
    const p = await page("host", {
      storage: HOSTING,
      model: await model(["TRIVIA"]),
      respond: (url, body) => {
        if (body === null) return null;
        posts.push([url, body]);
        if (url.endsWith("/successor")) return { status: 201, json: { sessionId: SUCCESSOR, roomCode: "Q4W9ZZ", hostToken: "next-secret" } };
        return { status: 200, json: { declaredCapabilities: body.capabilities } };
      },
    });
    await p.refresh();
    await p.w.createSuccessorSession();
    await settle();
    expect(posts).toEqual([
      ["/api/sessions/11111111-2222-3333-4444-555555555555/successor", { hostToken: "host-secret" }],
      [`/api/sessions/${SUCCESSOR}/capabilities`, { hostToken: "next-secret", capabilities: ["TRIVIA"] }],
    ]);
  });

  it("stops on each answer while the big screen is open, and goes straight on without it", async () => {
    for (const withScreen of [false, true]) {
      const view = await model(["TRIVIA"]);
      const state: Record<string, any> = {
        ...view, state: "LOBBY_LOCKED", interactionState: "PROMPT_ACTIVE", currentEngineType: "MULTIPLE_CHOICE",
        currentPrompt: { text: "Q1", options: ["a", "b"], correctOptionIndex: null },
        preparedQuestions: [{ preparedQuestionId: "q2", ordinal: 2, promptText: "Q2", options: ["a", "b"], correctOptionIndex: 0, pointsForCorrect: 10, consumedAt: null }],
      };
      const posts: string[] = [];
      const p = await page("host", {
        storage: HOSTING,
        respond: (url, body) => {
          if (body === null) return { status: 200, json: JSON.parse(JSON.stringify(state)) };
          const command = url.split("/").pop()!;
          posts.push(command);
          if (command === "close-submissions") state.interactionState = "SUBMISSIONS_CLOSED";
          if (command === "reveal") state.interactionState = "RESULT_REVEAL";
          if (command === "start") state.interactionState = "PROMPT_ACTIVE";
          return { status: 200, json: {} };
        },
      });
      const screenWindow = { closed: false, opener: p.w, postMessage() {} };
      if (withScreen) {
        const event = new p.w.MessageEvent("message", { data: { type: "urbano-pantalla:sala?" } });
        Object.defineProperty(event, "origin", { value: "http://localhost" });
        Object.defineProperty(event, "source", { value: screenWindow });
        p.w.dispatchEvent(event);
      }
      await p.refresh();
      const button = p.byId("btn-primary-action") as unknown as HTMLButtonElement;
      expect(button.textContent).toBe(withScreen ? "Show Answer" : "Next Question");
      button.click();
      await settle();
      await settle();
      expect(posts).toEqual(withScreen ? ["close-submissions", "reveal"] : ["close-submissions", "reveal", "start"]);
      if (withScreen) {
        expect(button.textContent).toBe("Next Question");
        button.click();
        await settle();
        expect(posts).toEqual(["close-submissions", "reveal", "start"]);
        screenWindow.closed = true;
        await p.refresh();
        expect(button.textContent).toBe("Next Question");
      }
    }
  });

  it("opens one window, and says so when the browser blocks it", async () => {
    const p = await page("host", { storage: HOSTING, model: await model(["TRIVIA"]) });
    const opened: unknown[][] = [];
    const child = { closed: false, focused: 0, focus() { this.focused += 1; } };
    p.w.open = (...args: unknown[]) => (opened.push(args), child);
    p.byId("btn-big-screen").click();
    p.byId("btn-big-screen").click();
    expect(opened).toEqual([["/pantalla.html", "urbano-pantalla", "popup,width=1280,height=720"]]);
    expect(child.focused).toBe(1);

    child.closed = true;
    p.w.open = () => null;
    p.byId("btn-big-screen").click();
    await p.refresh();
    expect(p.byId("bigScreenHint").textContent).toContain("blocked the new window");
  });

  it("tells which room it hosts only to a window it opened, on this site", async () => {
    const p = await page("host", { storage: HOSTING, model: await model(["TRIVIA"]) });
    const ask = async (source: any, origin = "http://localhost") => {
      const event = new p.w.MessageEvent("message", { data: { type: "urbano-pantalla:sala?" } });
      Object.defineProperty(event, "origin", { value: origin });
      Object.defineProperty(event, "source", { value: source });
      p.w.dispatchEvent(event);
      await settle();
    };
    const told: unknown[][] = [];
    const mine = { opener: p.w, postMessage: (...args: unknown[]) => told.push(args) };
    await ask({ opener: {}, postMessage: mine.postMessage });
    await ask({ opener: null, postMessage: mine.postMessage });
    await ask(mine, "https://example.com");
    expect(told).toEqual([]);
    await ask(mine);
    expect(told).toEqual([
      [{ type: "urbano-pantalla:sala", room: { sessionId: "11111111-2222-3333-4444-555555555555", roomCode: "H7K2PQ", hostToken: "host-secret" } }, "http://localhost"],
    ]);
  });
});

describe("the host page's new words", () => {
  it("are shown in Spanish", () => {
    const dom = new JSDOM('<!doctype html><body><div class="brand"></div><button id="s">Big screen</button><div id="h">For a TV: drag the new window there and choose full screen.</div><div id="b">Your browser blocked the new window. Allow pop-ups for this site and try again.</div></body>', { url: "http://localhost/host.html", runScripts: "outside-only" });
    openWindows.push(dom.window);
    const w = dom.window as any;
    w.HTMLDialogElement.prototype.showModal = function () {};
    w.eval(read("public/sessionSpanish.js"));
    expect(w.document.getElementById("s").textContent).toBe("Pantalla grande");
    expect(w.document.getElementById("h").textContent).toContain("Para un televisor");
    expect(w.document.getElementById("b").textContent).toContain("El navegador bloqueó la ventana");
  });
});

describe("the room code of the QR on the join page", () => {
  it("fills both code fields and leaves the address, entering nobody", async () => {
    const p = await page("participant", { query: "?code=h7k2pq&debug=1" });
    expect(p.byId("p-roomCode").value).toBe("H7K2PQ");
    expect(p.byId("ja-roomCode").value).toBe("H7K2PQ");
    expect(p.w.location.search).toBe("?debug=1");
    expect(p.w.sessionStorage.getItem("urbano_gaming_dev_harness_participant")).toBeNull();
  });

  it("leaves alone anything that is not a room code", async () => {
    for (const query of ["?code=1234", "?code=%3Cimg%3E", "?code=ABCDEO", ""]) {
      const p = await page("participant", { query });
      expect([query, p.byId("p-roomCode").value, p.w.location.search]).toEqual([query, "", query]);
    }
  });
});
