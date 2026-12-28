import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

import { parseTournamentInput } from "../lib/gaming/poker/tournamentRules";

/**
 * Tournament tables on the screens: the host's «Tournament table» switch on the create form, and the tournament panel on the table
 * page (the level, the blinds in play, the countdowns, how the table ends, and the player's own place at the end). The actual shipped
 * files run in jsdom, as in pokerParticipantUi.test.ts; layout and colour are not asserted here.
 *
 * What is pinned: nothing about a table that is not a tournament changes (no panel, the same request); the panel says only what the
 * server said, escaped, and keeps its countdown elements across polls so the ticker has something to write into; the form sends the
 * settings and not the blinds typed beside them; and every English sentence these screens write has its Spanish.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const POKER_JS = read("public/pokerParticipant.js");
const SPANISH_JS = read("public/sessionSpanish.js");
const HOST_HTML = read("public/host.html");

const TABLE_ID = "11111111-2222-3333-4444-555555555555";
const HAND_ID = "66666666-7777-8888-9999-000000000000";
const SEAT = { pokerTableId: TABLE_ID, participantToken: "synthetic-seat-token", seatNumber: 0 };
const MIN = 60_000;

const windows: Array<{ close(): void }> = [];
afterEach(() => {
  while (windows.length) windows.pop()!.close();
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(predicate: () => boolean, label: string, timeoutMs = 3500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await tick();
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
  }
}
const quiet = () => {
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => {
    if ((e as { type?: string }).type !== "not-implemented") console.error(e);
  });
  return vc;
};
const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------------------------------------------------------------
// The table page
// ---------------------------------------------------------------------------------------------------------------------------------

const seat = (i: number, displayName: string, o: Record<string, unknown> = {}) => ({
  seatNumber: i, displayName, isDealer: false, inCurrentHand: true, stack: 1000, committedThisHand: 0, committedThisStreet: 0,
  folded: false, allIn: false, isCurrentActor: false, revealedHoleCards: null, ...o,
});
const tournament = (o: Record<string, unknown> = {}) => ({
  levelMinutes: 15, advanceCount: 1, timeLimitMinutes: null, started: true, level: 2,
  pendingBlinds: null, nextLevelBlinds: { smallBlind: 15, bigBlind: 30 }, nextLevelInMs: 11 * MIN, timeLeftMs: null, ...o,
});
const tableState = (o: Record<string, unknown> = {}) => ({
  pokerTableId: TABLE_ID, roomCode: "ABC234", maxSeats: 6, closedAt: null, startingStack: 1000, smallBlind: 10, bigBlind: 20,
  seats: [seat(0, "Maya"), seat(1, "Sam"), seat(2, "Alex")], currentHandId: HAND_ID, currentHandOrdinal: 4, street: "FLOP",
  board: ["AS", "KD", "7C"], pot: 0, myHoleCards: ["AH", "QH"], myLegalActions: null, handResult: null, ...o,
});

async function show(state: unknown, { spanish = false, viewer = SEAT }: { spanish?: boolean; viewer?: object } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div class="brand"></div><div id="c"></div></body></html>', {
    url: "http://localhost/participant.html", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: quiet(),
  });
  windows.push(dom.window);
  const win = dom.window as any;
  win.HTMLDialogElement.prototype.showModal = function () {};
  let body = state;
  win.fetch = async () => ({ status: 200, json: async () => body });
  win.eval(POKER_JS);
  if (spanish) win.eval(SPANISH_JS);
  else win.localStorage.setItem("urbano.lang", "en");
  const container = win.document.getElementById("c") as HTMLElement;
  const render = () => win.PokerParticipant.renderPokerTable(container, viewer) as Promise<void>;
  await render();
  await tick(spanish ? 30 : 0);
  const panel = () => container.querySelector<HTMLElement>(".pk-tournament");
  return { win, container, render, panel, set: (next: unknown) => (body = next) };
}

describe("the tournament panel on the table page", () => {
  it("a table that is not a tournament has none, and the room details are drawn as before", async () => {
    const { container, panel } = await show(tableState());
    expect(panel()).toBeNull();
    expect(norm(container.querySelector("#poker-info")?.textContent)).not.toMatch(/Tournament|Level \d/);
    expect(container.querySelector(".pk-room")).not.toBeNull();
  });

  it("before the first hand it says the clock has not started, and has no countdown", async () => {
    const { panel } = await show(tableState({ smallBlind: 5, bigBlind: 10, tournament: tournament({ started: false, level: 1, nextLevelInMs: null, timeLeftMs: null }) }));
    const text = norm(panel()!.textContent);
    expect(text).toContain("Tournament");
    expect(text).toContain("Level 1");
    expect(text).toContain("Blinds 5 / 10");
    expect(text).toContain("The clock starts with the first hand.");
    expect(text).toContain("The last player with chips wins.");
    expect(text).toContain("Players who stop playing still pay the blinds.");
    expect(panel()!.querySelector(".pk-level-clock")).toBeNull();
    expect(panel()!.querySelector(".pk-limit-clock")).toBeNull();
  });

  it("once started it shows the level, the blinds in play, the next blinds and when they come", async () => {
    const { panel } = await show(tableState({ tournament: tournament() }));
    const text = norm(panel()!.textContent);
    expect(text).toContain("Level 2");
    expect(text).toContain("Blinds 10 / 20");
    expect(text).toMatch(/Next level 15 \/ 30 in (11:00|10:5\d)/);
    expect(text).not.toContain("The clock starts with the first hand.");
    expect(text).not.toContain("Time left"); // no limit: no such countdown
  });

  it("with a time limit it counts the time left too", async () => {
    const { panel } = await show(tableState({ tournament: tournament({ timeLimitMinutes: 60, timeLeftMs: 56 * MIN }) }));
    expect(norm(panel()!.textContent)).toMatch(/Time left (56:00|55:5\d)/);
  });

  it("announces the blinds of the next hand when the clock is already at the next level", async () => {
    const { panel } = await show(tableState({ tournament: tournament({ pendingBlinds: { smallBlind: 15, bigBlind: 30 }, nextLevelBlinds: { smallBlind: 25, bigBlind: 50 } }) }));
    expect(norm(panel()!.textContent)).toContain("The blinds rise to 15 / 30 with the next hand.");
  });

  it("says how the table ends: the last player standing, or when a number of players are left", async () => {
    expect(norm((await show(tableState({ tournament: tournament() }))).panel()!.textContent)).toContain("The last player with chips wins.");
    const two = norm((await show(tableState({ tournament: tournament({ advanceCount: 2 }) }))).panel()!.textContent);
    expect(two).toContain("The table ends when 2 players are left.");
    expect(two).not.toContain("The last player with chips wins.");
  });

  it("when the table is over it says so, with the player's own place and no countdowns", async () => {
    const over = (place: number | null) => tableState({ closedAt: "2026-12-26T19:00:00.000Z", currentHandId: null, street: null, board: [], tournament: tournament({ nextLevelInMs: null, timeLeftMs: null }), myFinishPlace: place });
    const first = await show(over(1));
    expect(norm(first.panel()!.textContent)).toContain("The tournament is over.");
    expect(norm(first.panel()!.textContent)).toContain("You won the tournament!");
    const third = await show(over(3));
    expect(norm(third.panel()!.textContent)).toContain("You finished in place 3.");
    expect(third.panel()!.querySelector(".pk-level-clock, .pk-limit-clock")).toBeNull();
    // A screen that has no place (the host who does not sit, or a place not written yet) says only that it is over.
    const nobody = await show(over(null), { viewer: { pokerTableId: TABLE_ID, hostToken: "synthetic-host-token", spectator: true } });
    expect(norm(nobody.panel()!.textContent)).toContain("The tournament is over.");
    expect(norm(nobody.panel()!.textContent)).not.toMatch(/You won|You finished/);
    expect(norm(nobody.panel()!.textContent)).not.toContain("Players who stop playing");
  });

  it("the countdown is written into by the clock every second, and a poll does not replace it", async () => {
    const { panel, render } = await show(tableState({ tournament: tournament({ nextLevelInMs: 30_000 }) }));
    const clock = panel()!.querySelector<HTMLElement>(".pk-level-clock")!;
    expect(clock.textContent).toMatch(/^0:(30|29)$/);
    const first = clock.textContent;
    await until(() => clock.textContent !== first, "one second later");
    await render();
    expect(panel()!.querySelector(".pk-level-clock")).toBe(clock);
    expect(clock.textContent).toMatch(/^0:\d\d$/);
  });

  it("is made of plain spans and divs, and writes the numbers it is given as text", async () => {
    const { panel } = await show(tableState({ smallBlind: "<img src=x onerror=alert(1)>", tournament: tournament({ level: "<b>9</b>" }) }));
    const root = panel()!;
    for (const el of Array.from(root.querySelectorAll("*"))) {
      expect(["div", "span"]).toContain(el.tagName.toLowerCase());
      for (const attr of Array.from(el.attributes)) expect(attr.name.toLowerCase().startsWith("on")).toBe(false);
    }
    expect(root.querySelector("img, b")).toBeNull();
    expect(root.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("is told to a screen reader as a group of its own", async () => {
    const { panel } = await show(tableState({ tournament: tournament() }));
    expect(panel()!.getAttribute("role")).toBe("group");
    expect(panel()!.getAttribute("aria-label")).toBe("Tournament");
  });
});

describe("the tournament panel in Spanish", () => {
  const spanishText = async (state: unknown) => norm((await show(state, { spanish: true })).panel()!.textContent);

  it("every line the panel writes has its Spanish", async () => {
    const before = await spanishText(tableState({ smallBlind: 5, bigBlind: 10, tournament: tournament({ started: false, level: 1, nextLevelInMs: null }) }));
    expect(before).toContain("Torneo");
    expect(before).toContain("Nivel 1");
    expect(before).toContain("Blinds 5 / 10");
    expect(before).toContain("El reloj empieza con la primera mano.");
    expect(before).toContain("Gana el último jugador con fichas.");
    expect(before).toContain("Quien deja de jugar sigue pagando los blinds.");

    const running = await spanishText(tableState({ tournament: tournament({ advanceCount: 3, timeLimitMinutes: 30, timeLeftMs: 20 * MIN, pendingBlinds: { smallBlind: 15, bigBlind: 30 } }) }));
    expect(running).toMatch(/Siguiente nivel 15 \/ 30 en (11:00|10:5\d)/);
    expect(running).toMatch(/Tiempo restante (20:00|19:5\d)/);
    expect(running).toContain("Los blinds suben a 15 / 30 en la próxima mano.");
    expect(running).toContain("La mesa termina cuando quedan 3 jugadores.");

    const over = (place: number) => tableState({ closedAt: "2026-12-26T19:00:00.000Z", currentHandId: null, street: null, board: [], tournament: tournament({ nextLevelInMs: null }), myFinishPlace: place });
    expect(await spanishText(over(1))).toContain("El torneo terminó.");
    expect(await spanishText(over(1))).toContain("¡Ganaste el torneo!");
    expect(await spanishText(over(4))).toContain("Terminaste en el puesto 4.");
    // ...and none of the English is left over in any of them.
    for (const said of [before, running, await spanishText(over(2))]) {
      expect(said).not.toMatch(/Level|Next level|Time left|The clock|tournament|Players who|The blinds rise|The table ends|You finished|You won/);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The create form
// ---------------------------------------------------------------------------------------------------------------------------------

describe("the host page's «Tournament table» switch", () => {
  async function openHost() {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const dom = new JSDOM(HOST_HTML, {
      url: "http://localhost/host.html",
      runScripts: "dangerously",
      pretendToBeVisual: true,
      virtualConsole: quiet(),
      beforeParse(window) {
        const w = window as any;
        w.eval(read("public/sessionSync.js"));
        w.fetch = async (url: string, init: any = {}) => {
          if (init.method === "POST" && String(url) === "/api/gaming/poker/tables") {
            posts.push({ url: String(url), body: JSON.parse(init.body) });
            return { status: 400, json: async () => ({ error: "stop here" }) };
          }
          return { status: 404, json: async () => ({}) };
        };
        w.confirm = () => true;
      },
    });
    windows.push(dom.window);
    const win = dom.window as any;
    await tick(20);
    win.selectGame("poker");
    const doc = win.document as Document;
    const el = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T;
    // The page as a competition organizer sees it: only they are offered the switch (hostSignIn.test.ts pins who is).
    el("poker-tournament-option").hidden = false;
    const toggle = (checked: boolean) => {
      const box = el<HTMLInputElement>("cfg-poker-tournament");
      box.checked = checked;
      box.dispatchEvent(new win.Event("change", { bubbles: true }));
    };
    return { win, doc, posts, el, toggle };
  }

  it("is off by default, with its settings out of sight and the ordinary fields left alone", async () => {
    const { el } = await openHost();
    const box = el<HTMLInputElement>("cfg-poker-tournament");
    expect(box.type).toBe("checkbox");
    expect(box.checked).toBe(false);
    expect(box.closest("label")!.textContent).toContain("Tournament table");
    expect(el("cfg-poker-tournament-fields").hidden).toBe(true);
    expect(el<HTMLInputElement>("cfg-poker-sb").disabled).toBe(false);
    expect(el<HTMLInputElement>("cfg-poker-bb").disabled).toBe(false);
    expect(el<HTMLInputElement>("cfg-poker-history").disabled).toBe(false);
    expect(box.closest("#pokerConfigFields")).not.toBeNull();
  });

  it("an ordinary table is asked for exactly as before", async () => {
    const { win, posts } = await openHost();
    await win.createPokerTable();
    expect(Object.keys(posts[0].body).sort()).toEqual(["bigBlind", "smallBlind", "startingStack"]);
  });

  it("ticked, it shows its settings, takes over the history and the blinds, and gives them back when unticked", async () => {
    const { el, toggle } = await openHost();
    toggle(true);
    expect(el("cfg-poker-tournament-fields").hidden).toBe(false);
    expect(el<HTMLInputElement>("cfg-poker-history").checked).toBe(true);
    expect(el<HTMLInputElement>("cfg-poker-history").disabled).toBe(true);
    expect(el<HTMLInputElement>("cfg-poker-sb").disabled).toBe(true);
    expect(el<HTMLInputElement>("cfg-poker-bb").disabled).toBe(true);
    toggle(false);
    expect(el("cfg-poker-tournament-fields").hidden).toBe(true);
    expect(el<HTMLInputElement>("cfg-poker-history").checked).toBe(false); // what the host had before
    expect(el<HTMLInputElement>("cfg-poker-history").disabled).toBe(false);
    expect(el<HTMLInputElement>("cfg-poker-sb").disabled).toBe(false);
    expect(el<HTMLInputElement>("cfg-poker-bb").disabled).toBe(false);

    // A host who had asked for history keeps asking for it.
    const history = el<HTMLInputElement>("cfg-poker-history");
    history.checked = true;
    toggle(true);
    toggle(false);
    expect(history.checked).toBe(true);
  });

  it("offers the three speeds as the server knows them, standard first chosen", async () => {
    const { el } = await openHost();
    const select = el<HTMLSelectElement>("cfg-poker-speed");
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["quick", "standard", "slow"]);
    expect(select.value).toBe("standard");
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["10 minutes", "15 minutes", "20 minutes"]);
  });

  it("asks for a tournament with its settings, and not the blinds or the history typed beside them", async () => {
    const { win, posts, toggle } = await openHost();
    toggle(true);
    await win.createPokerTable();
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ startingStack: 1000, tournament: { preset: "standard", advanceCount: 1 } });
  });

  it("sends the speed, the number who advance and the time limit as they were set", async () => {
    const { win, posts, el, toggle } = await openHost();
    toggle(true);
    el<HTMLSelectElement>("cfg-poker-speed").value = "quick";
    el<HTMLInputElement>("cfg-poker-advance").value = "2";
    el<HTMLInputElement>("cfg-poker-limit").value = "45";
    el<HTMLInputElement>("cfg-poker-stack").value = "2000";
    await win.createPokerTable();
    expect(posts[0].body).toEqual({ startingStack: 2000, tournament: { preset: "quick", advanceCount: 2, timeLimitMinutes: 45 } });
  });

  it("an empty or nonsense count or limit is not sent as a number it is not", async () => {
    const { win, posts, el, toggle } = await openHost();
    toggle(true);
    el<HTMLInputElement>("cfg-poker-advance").value = "";
    el<HTMLInputElement>("cfg-poker-limit").value = "abc";
    await win.createPokerTable();
    expect((posts[0].body.tournament as Record<string, unknown>)).toEqual({ preset: "standard", advanceCount: 1 });
    el<HTMLInputElement>("cfg-poker-limit").value = "-5";
    await win.createPokerTable();
    expect(Object.keys(posts[1].body.tournament as object)).not.toContain("timeLimitMinutes");
  });

  it("what the form sends is what the server's own checks accept", async () => {
    const { win, posts, el, toggle } = await openHost();
    toggle(true);
    for (const preset of ["quick", "standard", "slow"]) {
      el<HTMLSelectElement>("cfg-poker-speed").value = preset;
      el<HTMLInputElement>("cfg-poker-advance").value = "5";
      el<HTMLInputElement>("cfg-poker-limit").value = "720";
      await win.createPokerTable();
      const sent = posts[posts.length - 1].body.tournament;
      expect(() => parseTournamentInput(sent, 6)).not.toThrow();
    }
  });
});

describe("Spanish on the create form and for the server's messages", () => {
  function spanishHost() {
    const dom = new JSDOM(HOST_HTML, { url: "http://localhost/host.html", runScripts: "outside-only", virtualConsole: quiet() });
    windows.push(dom.window);
    const win = dom.window as any;
    win.HTMLDialogElement.prototype.showModal = function () {};
    win.eval(SPANISH_JS);
    return win;
  }

  it("the switch, its settings and their explanations are in Spanish, and the values sent are still the English ones", async () => {
    const win = spanishHost();
    await tick(30);
    const doc = win.document as Document;
    const text = norm(doc.getElementById("pokerConfigFields")!.textContent);
    expect(text).toContain("Mesa de torneo");
    expect(text).toContain("Los blinds suben con un reloj, nadie se queda afuera y la mesa termina sola. También guarda el historial de cada jugador.");
    expect(text).toContain("Los blinds suben cada");
    expect(text).toContain("Jugadores que avanzan");
    expect(text).toContain("Límite de tiempo en minutos");
    expect(text).toContain("Los blinds empiezan en 5 / 10 y suben en cada nivel.");
    const select = doc.getElementById("cfg-poker-speed") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["10 minutos", "15 minutos", "20 minutos"]);
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["quick", "standard", "slow"]); // never the translated text
    expect((doc.getElementById("cfg-poker-limit") as HTMLInputElement).placeholder).toBe("Sin límite");
    expect(text).not.toMatch(/Tournament table|Players who advance|Time limit|Blinds rise every/);
  });

  it("every message the server can answer for the tournament settings is in Spanish", async () => {
    const win = spanishHost();
    const attempts: unknown[] = [
      "yes", { preset: "turbo" }, { levelMinutes: 0 }, { levels: [] }, { levels: [{ smallBlind: 10, bigBlind: 10 }] },
      { levels: [{ smallBlind: 10, bigBlind: 20 }, { smallBlind: 10, bigBlind: 30 }] }, { advanceCount: 0 }, { advanceCount: 9 }, { timeLimitMinutes: 0 },
    ];
    const messages: string[] = [];
    for (const attempt of attempts) {
      try {
        parseTournamentInput(attempt, 6);
      } catch (error) {
        messages.push((error as Error).message);
      }
    }
    expect(messages).toHaveLength(attempts.length);
    for (const message of messages) {
      expect(message).toMatch(/^Poker table tournament /);
      const p = win.document.createElement("p");
      p.className = "said";
      p.textContent = message;
      win.document.body.appendChild(p);
    }
    await tick(40); // the translator reads what the page writes a moment later
    const said = Array.from(win.document.querySelectorAll("p.said")).map((p: any) => norm(p.textContent));
    expect(said).toHaveLength(messages.length);
    said.forEach((spanish, i) => {
      expect(spanish, messages[i]).not.toMatch(/^Poker table tournament/);
      expect(spanish, messages[i]).not.toMatch(/\b(must|whole number|level)\b/);
    });
  });
});
