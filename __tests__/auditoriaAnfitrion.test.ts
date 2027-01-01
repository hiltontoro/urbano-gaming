/**
 * Screen audit of 2026-12-30, the host's side: what a room says about accounts, its QR, a finished Trivia, the words and the
 * colours. The pages run in jsdom as shipped; the room reads come from the real getSession over the in-memory repository.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";

import { closeSubmissions } from "../lib/session/closeSubmissions";
import { completeSession } from "../lib/session/completeSession";
import { createSession } from "../lib/session/createSession";
import { getSession } from "../lib/session/getSession";
import { joinSession } from "../lib/session/joinSession";
import { lockLobby } from "../lib/session/lockLobby";
import { prepareQuestions } from "../lib/session/prepareQuestions";
import { revealResults } from "../lib/session/revealResults";
import { setSessionCapabilities } from "../lib/session/setSessionCapabilities";
import { startSession } from "../lib/session/startSession";
import { InMemorySessionRepository } from "../lib/session/db/inMemorySessionRepository";

vi.setConfig({ testTimeout: 30_000 });

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

const openWindows: Array<{ close(): void }> = [];
afterEach(() => {
  while (openWindows.length) openWindows.pop()!.close();
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function triviaRoom() {
  const repo = new InMemorySessionRepository();
  const session = await createSession(repo);
  await setSessionCapabilities(repo, session.sessionId, session.hostToken, ["TRIVIA"] as any);
  await joinSession(repo, session.roomCode, "Ana");
  return { repo, session };
}

// ---- host.html --------------------------------------------------------------------------------------------------------------

const HOST_SCRIPTS = ["sessionSync.js", "pokerParticipant.js", "confetti.js", "triviaClock.js", "triviaCategories.js", "triviaScreenQr.js", "roomShare.js", "pokerShare.js"];

async function hostPage(options: { query?: string; storage?: Record<string, string>; local?: Record<string, string>; state?: () => unknown; account?: string } = {}) {
  const dom = new JSDOM(read("public/host.html"), {
    url: "http://localhost/host.html" + (options.query ?? ""),
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      const w = window as any;
      w.scrollTo = () => {};
      for (const [name, value] of Object.entries(options.storage ?? {})) w.sessionStorage.setItem(name, value);
      for (const [name, value] of Object.entries(options.local ?? {})) w.localStorage.setItem(name, value);
      w.fetch = async () =>
        options.state ? { status: 200, json: async () => JSON.parse(JSON.stringify(options.state!())) } : { status: 404, json: async () => ({}) };
      if (options.account) {
        w.UrbanoAuth = { attachSignInButton() {}, onIdentityChange: async () => {}, getState: async () => ({ status: options.account }), getAccessToken: async () => null };
      }
      for (const script of HOST_SCRIPTS) w.eval(read("public/" + script));
    },
  });
  openWindows.push(dom.window);
  await settle();
  const w = dom.window as any;
  return { w, byId: (id: string) => w.document.getElementById(id) as any };
}

/** A host tab that already has its Trivia room, as after a reload; `state` is what the room read answers, and can be changed. */
async function hosting(over: Record<string, unknown> = {}, local: Record<string, string> = {}) {
  const { repo, session } = await triviaRoom();
  const sessionId = "11111111-2222-3333-4444-555555555555";
  const state: Record<string, unknown> = {
    ...JSON.parse(JSON.stringify(await getSession(repo, session.sessionId, session.hostToken))),
    sessionId,
    preparedQuestions: [],
    ...over,
  };
  const page = await hostPage({
    local,
    storage: {
      urbano_gaming_active_host_runtime_type: "SESSION",
      urbano_gaming_dev_harness_host: JSON.stringify({ sessionId, roomCode: session.roomCode, hostToken: "host-secret" }),
    },
    state: () => state,
  });
  const refresh = async () => {
    await page.w.hostRefresh();
    await settle();
    page.w.tickClock();
  };
  await refresh();
  return { ...page, state, refresh, roomCode: session.roomCode };
}

describe("the host page before there is a room", () => {
  // Founder, 2026-12-31: a Quiz room asks for the account too, as Trivia and Poker do.
  it("says that whoever joins needs an account too, on the Trivia, Poker and Quiz pages alike", async () => {
    for (const experience of ["trivia", "poker", "quiz"]) {
      const page = await hostPage({ query: "?experience=" + experience, account: "unauthenticated" });
      expect(page.byId("host-signin-note").hidden, experience).toBe(false);
      expect(page.byId("host-signin-note-join").hidden, experience).toBe(false);
      expect(page.byId("host-signin-note-join").textContent).toBe("Whoever joins needs their URBANO account too.");
      // Signed in, the whole note is gone.
      const signedIn = await hostPage({ query: "?experience=" + experience, account: "authenticated" });
      expect(signedIn.byId("host-signin-note").hidden, experience).toBe(true);
    }
  });
});

describe("the room on the host's phone", () => {
  it("shows a QR and the full address that already carries the code", async () => {
    const page = await hosting();
    const address = "http://localhost/participant.html?code=" + page.roomCode;
    expect(page.byId("roomJoinAddress").textContent).toBe(address);
    const drawn = page.byId("roomShare").querySelectorAll("svg.rs-qr");
    expect(drawn).toHaveLength(1);
    expect(drawn[0].querySelector("path").getAttribute("d")).toBe(page.w.RoomShare.qr(address).querySelector("path").getAttribute("d"));
    expect(drawn[0].getAttribute("aria-label")).toBe("QR code to join the room");
  });

  it("gives a Poker table's full address too", async () => {
    const page = await hostPage({ query: "?experience=poker" });
    page.w.eval('pokerHostState = { pokerTableId: "t-1", roomCode: "ABC234", hostToken: "h-1" }; showPokerHostPanels();');
    expect(page.byId("pokerJoinAddress").textContent).toBe("http://localhost/participant.html?code=ABC234");
  });
});

describe("a finished Trivia on the host's phone", () => {
  const asking = {
    state: "LOBBY_LOCKED",
    currentEngineType: "MULTIPLE_CHOICE",
    currentInteractionInstanceId: "q1",
    interactionState: "PROMPT_ACTIVE",
    currentPrompt: { text: "Q", options: ["a", "b"], correctOptionIndex: null },
    submittedCount: 0,
    eligibleParticipantCount: 1,
  };

  it("drops Pause, lets the controls go to their place and opens the positions", async () => {
    const page = await hosting(asking, { "urbano.triviaSeconds": "20" });
    const dock = page.byId("hostDock");
    const positions = page.byId("standingsDisclosure");
    expect(page.byId("btn-clock-pause").style.display).toBe("");
    expect([dock.classList.contains("is-finished"), positions.open]).toEqual([false, false]);

    Object.assign(page.state, { interactionState: "RESULT_REVEAL", currentPrompt: { text: "Q", options: ["a", "b"], correctOptionIndex: 0 } });
    await page.refresh();
    expect(page.byId("triviaFinalResultsBanner").style.display).toBe("block");
    expect(page.byId("btn-clock-pause").style.display).toBe("none");
    expect([dock.classList.contains("is-finished"), positions.open]).toEqual([true, true]);

    positions.open = false; // the host may close them: the next poll leaves them closed
    await page.refresh();
    expect(positions.open).toBe(false);

    Object.assign(page.state, { ...asking, currentInteractionInstanceId: "q2" });
    await page.refresh();
    expect(page.byId("triviaFinalResultsBanner").style.display).toBe("none");
    expect(dock.classList.contains("is-finished")).toBe(false);
    expect(page.byId("btn-clock-pause").style.display).toBe("");
  });
});

// ---- the big screen ---------------------------------------------------------------------------------------------------------

async function bigScreen(repo: InMemorySessionRepository, room: { sessionId: string; roomCode: string; hostToken: string }) {
  const dom = new JSDOM(read("public/pantalla.html").replace(/<script src="[^"]*"><\/script>/g, ""), {
    url: "https://gaming.urbanohn.com/pantalla.html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  openWindows.push(dom.window);
  const w = dom.window as any;
  const timers = new Map<number, { fn: () => unknown; delay: number; repeats: boolean }>();
  let nextTimer = 1;
  w.setTimeout = (fn: () => unknown, delay = 0) => { timers.set(nextTimer, { fn, delay, repeats: false }); return nextTimer++; };
  w.setInterval = (fn: () => unknown, delay = 0) => { timers.set(nextTimer, { fn, delay, repeats: true }); return nextTimer++; };
  w.clearTimeout = w.clearInterval = (id: number) => { timers.delete(id); };
  w.matchMedia = () => ({ matches: false, addEventListener: () => undefined });
  const opener = { closed: false, postMessage() {} };
  Object.defineProperty(w, "opener", { value: opener, configurable: true });
  w.fetch = async (_url: string, init: any) => {
    const body = JSON.stringify(await getSession(repo, room.sessionId, String(init.headers.authorization).replace(/^Bearer /, "")));
    return { status: 200, ok: true, json: async () => JSON.parse(body) };
  };
  for (const name of ["triviaScreenQr.js", "triviaScreenModel.js", "triviaScreenRender.js", "pantallaSala.js", "pantalla.js"]) {
    const script = dom.window.document.createElement("script");
    script.textContent = read("public/" + name);
    dom.window.document.body.appendChild(script);
  }
  await settle();
  const event = new w.MessageEvent("message", { data: { type: "urbano-pantalla:sala", room: { sessionId: room.sessionId, roomCode: room.roomCode, hostToken: room.hostToken } } });
  Object.defineProperty(event, "origin", { value: "https://gaming.urbanohn.com" });
  Object.defineProperty(event, "source", { value: opener });
  dom.window.dispatchEvent(event);
  await settle();
  return {
    text: () => dom.window.document.querySelector("#scene")!.textContent ?? "",
    /** The next poll of the room. */
    async poll() {
      for (const [id, timer] of Array.from(timers).filter(([, t]) => t.delay === 2000)) {
        if (!timer.repeats) timers.delete(id);
        await timer.fn();
      }
      await settle();
    },
  };
}

describe("the big screen when nobody answered", () => {
  it("says so, instead of counting zero answers out of zero", async () => {
    const { repo, session } = await triviaRoom();
    await lockLobby(repo, session.sessionId, session.hostToken);
    const [question] = (await prepareQuestions(repo, session.sessionId, session.hostToken, [{ promptText: "¿Capital de Honduras?", options: ["Tegucigalpa", "La Ceiba"], correctOptionIndex: 0, points: 10 }])).questions;
    const screen = await bigScreen(repo, session);
    await startSession(repo, session.sessionId, session.hostToken, { engineType: "MULTIPLE_CHOICE", preparedQuestionId: question!.preparedQuestionId }, "NEW_SEGMENT");
    await screen.poll();
    await closeSubmissions(repo, session.sessionId, session.hostToken);
    await revealResults(repo, session.sessionId, session.hostToken);
    await screen.poll();
    expect(screen.text()).toContain("Nadie respondió");
    expect(screen.text()).not.toContain("0 de 0");

    await completeSession(repo, session.sessionId, session.hostToken);
    await screen.poll();
    // Nobody scored, so the night ends on the plain closing, with nothing counted.
    expect(screen.text()).toContain("¡Gracias por jugar!");
    expect(screen.text()).not.toContain("acierto");
  });
});

// ---- the words --------------------------------------------------------------------------------------------------------------

function spanish(body: string) {
  const dom = new JSDOM(`<!doctype html><body><div class="brand"></div>${body}</body>`, { url: "http://localhost/participant.html", runScripts: "outside-only" });
  openWindows.push(dom.window);
  const w = dom.window as any;
  w.HTMLDialogElement.prototype.showModal = function () {};
  w.UrbanoI18n = { setLang: vi.fn() };
  w.eval(read("public/sessionSpanish.js"));
  return { w, text: (selector: string) => w.document.querySelector(selector).textContent as string };
}

describe("the Spanish of the session pages", () => {
  it("says the new sentences, calls them «anfitrión» and marks your own row, leaving a player's name as typed", () => {
    const page = spanish(
      '<p id="a">Whoever joins needs their URBANO account too.</p><p id="b">Have them scan this QR with their phone camera.</p>' +
        '<p id="c">Host controls</p><p id="d">. Waiting for the host to lock the lobby…</p><p id="e">No active room found for this code.</p>' +
        '<div id="standingsList"><span id="f">Home</span><span id="g" class="you">(you)</span></div>',
    );
    expect(page.text("#a")).toBe("Quienes entran a jugar también necesitan su cuenta URBANO.");
    expect(page.text("#b")).toBe("Que escanee este QR con la cámara de su teléfono.");
    expect(page.text("#c")).toBe("Controles del anfitrión");
    expect(page.text("#d")).toBe(". Esperando que el anfitrión cierre el lobby…");
    expect(page.text("#e")).toBe("No hay ninguna sala ni mesa activa con ese código.");
    expect(page.text("#f")).toBe("Home");
    expect(page.text("#g")).toBe("(vos)");
  });

  it("tells the account window's words when the language is changed in the menu", () => {
    const page = spanish("<p>Join</p>");
    page.w.document.querySelector('[data-session-lang="en"]').click();
    expect(page.w.UrbanoI18n.setLang).toHaveBeenCalledWith("en");
  });

  it("writes in Spanish what the host page draws from its stylesheet", () => {
    const host = read("public/host.html");
    expect(host).toContain('html[lang="es"] .room-code-card.compact::before { content: "Código de la sala"; }');
    expect(host).toContain('html[lang="es"] .participant-list:empty::before { content: "Esperando que entren los jugadores…"; }');
    expect(host).toMatch(/html\[lang="es"\] #triviaNextQuestionHint:empty::before \{ content: "[^"]*«Manejar contenido»\."; \}/);
  });
});

// ---- the colours and the header ---------------------------------------------------------------------------------------------

/** The body of the first rule written for exactly this selector. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(selector + " {");
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
}

describe("the shared look", () => {
  const shell = read("public/session-shell.css");

  it("keeps the logo and «Gaming» together in the middle of the shared header", () => {
    expect(rule(shell, "body.ug-site .ug-site-header > .brand")).toMatch(/width:\s*auto;\s*justify-content:\s*center/);
  });

  it("keeps gold for winners: the room code, the positions and your own row are purple", () => {
    for (const selector of [".standing-row.own", ".standing-score", ".result-card.own"]) {
      expect(rule(shell, selector), selector).toContain(selector);
      expect(rule(shell, selector), selector).not.toMatch(/--gold|--own\b|212,\s*175,\s*55/);
    }
    expect(rule(read("public/host.html"), ".room-code")).toContain("color: var(--exp-purple-soft)");
    expect(read("public/triviaReglas.js")).not.toContain("var(--accent");
  });
});
