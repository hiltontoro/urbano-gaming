import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { readdirSync, readFileSync } from "node:fs";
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
    for (const page of ["host.html", "participant.html", "poker-host.html", "poker-table.html"]) expect(read(page)).toContain('<script src="/sessionSpanish.js"></script>');
  });
});

// ---- the poker table: the real page and table module, with the translator over them ------------------------------------------
const seat = (seatNumber: number, displayName: string, o: object = {}) => ({ seatNumber, displayName, isDealer: false, inCurrentHand: true, stack: 1000, committedThisHand: 0, committedThisStreet: 0, folded: false, allIn: false, isCurrentActor: false, revealedHoleCards: null, ...o });
const table = (o: object = {}) => ({ pokerTableId: "t", roomCode: "ABC234", maxSeats: 6, closedAt: null, startingStack: 1000, smallBlind: 5, bigBlind: 10, seats: [], currentHandId: "h", currentHandOrdinal: 4, street: "FLOP", board: ["AS", "KD", "7C"], pot: 45, myHoleCards: ["AH", "QH"], myLegalActions: null, handResult: null, ...o });
const LEGAL = { canFold: true, canCheck: false, canCall: true, callAmount: 25, canBet: false, canRaise: true, minRaiseTo: 50, canAllIn: true, maxAmount: 1000 };
const myTurn = (legal: object = {}) => table({ seats: [seat(0, "Maya", { isCurrentActor: true, committedThisHand: 5 }), seat(1, "Sam", { committedThisHand: 10 }), seat(2, "Alex", { folded: true })], myLegalActions: { ...LEGAL, ...legal } });
const BOARD = ["AS", "KD", "7C", "2H", "9S"];
const DESCRS = ["Flush, Ah High", "Three of a Kind, K's", "Two Pair, 9's & 7's"];
const finished = (payouts: { seatNumber: number; amount: number }[], o: { showdown?: boolean; folded?: number[] } = {}) => table({
  street: "COMPLETE", board: BOARD, pot: 300,
  seats: ["Maya", "Sam", "Alex"].map((name, i) => seat(i, name, { committedThisHand: 100, folded: (o.folded ?? []).includes(i) })),
  handResult: {
    pokerHandId: "h", board: BOARD, completedAt: "x",
    showdownHands: o.showdown === false ? null : Object.fromEntries(DESCRS.map((descr, i) => [i, { cards: ["KH", "KC"], rankName: descr.split(",")[0], descr }])),
    pots: [{ amount: 300, eligibleSeatNumbers: o.showdown === false ? [payouts[0].seatNumber] : [0, 1, 2], payouts }],
  },
});
// English that is not one of the words players say (Fold, Check, Call, Bet, Raise, All-in, Flop, Turn, River, Pot, Stack, blind).
const ENGLISH = /\b(waiting|your|you|chips?|hand|room|players?|community|cards?|received|payout|put|choose|nothing|unknown|table|joins?|next|the|of|to|and|won|lost|showed|shared|without|only|see|yet|actions?|paid|left|ended|closed|details|information|date|spades|hearts|diamonds|clubs|ace|king|queen|jack|high|pair|kind|straight|flush|house|failed|not|is|are|this|seat|minimum|legal|owed)\b/i;

function shownText(root: Element): string[] {
  const out: string[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* text nodes */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!;
    if (!parent.closest("[hidden], [style*='display: none'], [style*='display:none'], script, style, #output, #syncDebugPanel")) out.push(node.textContent!);
  }
  root.querySelectorAll("[aria-label]").forEach((el) => out.push(el.getAttribute("aria-label")!));
  return out.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

async function seated(state: object, onPost: () => Promise<unknown> = () => Promise.reject(new Error("x"))) {
  const dom = new JSDOM(read("participant.html"), {
    url: "https://gaming.example/participant.html", runScripts: "dangerously",
    beforeParse(w: any) {
      w.fetch = (_url: string, init?: { method?: string }) => (init?.method === "POST" ? onPost() : Promise.resolve({ status: 200, ok: true, json: async () => state }));
      w.sessionStorage.setItem("urbano_gaming_active_runtime_type", "POKER_TABLE");
      w.eval(read("sessionSync.js"));
      w.eval(read("pokerParticipant.js"));
      w.PokerParticipant.savePokerSeat({ pokerTableId: "t", participantToken: "x", seatNumber: 0 });
    },
  });
  const window = dom.window as any;
  window.HTMLDialogElement.prototype.showModal = function () {};
  await tick();
  window.eval(SOURCE);
  const panel = window.document.getElementById("poker-panels") as Element;
  const english = () => shownText(panel).filter((s) => ENGLISH.test(s.replace(/\b(Maya|Sam|Alex|URBANO|Gaming)\b/g, "")));
  return { window, panel, english, text: () => shownText(panel).join(" | ") };
}

describe("Spanish at the Poker table", () => {
  it("shows a turn in Spanish, keeping the words players say, and the menu puts the English back", async () => {
    const page = await seated(myTurn());
    expect(page.english()).toEqual([]);
    const text = page.text();
    for (const said of ["As de picas", "Rey de diamantes", "Maya (vos)", "Fold", "Call 25", "Raise a", "Para el call: 25 · Pot 45", "Mín. 50 · Máx. 1,000 (all-in). Tu apuesta en esta ronda quedaría en 50 (50 fichas más)."]) expect(text).toContain(said);
    expect(text).not.toMatch(/igualar|subir/i);
    page.window.document.querySelector('[data-session-lang="en"]').click();
    expect(page.text()).toContain("Ace of spades");
    expect(page.text()).toContain("Maya (you)");
    page.window.close();
  });

  it("says who won, who lost and with which hand, to the person reading", async () => {
    const page = await seated(finished([{ seatNumber: 1, amount: 300 }]));
    expect(page.english()).toEqual([]);
    for (const said of ["Perdiste — Color al As", "Sam ganó — Trío de reyes", "Alex perdió — Doble par: nueves y sietes"]) expect(page.text()).toContain(said);
    page.window.close();

    const chop = await seated(finished([{ seatNumber: 0, amount: 150 }, { seatNumber: 1, amount: 150 }]));
    expect(chop.english()).toEqual([]);
    expect(chop.text()).toContain("Repartiste el pot — Color al As");
    chop.window.close();

    const folded = await seated(finished([{ seatNumber: 1, amount: 300 }], { showdown: false, folded: [0, 2] }));
    expect(folded.english()).toEqual([]);
    expect(folded.text()).toContain("Sam ganó: todos los demás hicieron fold");
    folded.window.close();
  });

  it("says a refused move and a move that never arrived in Spanish", async () => {
    for (const [post, said] of [
      [() => Promise.resolve({ status: 409, ok: false, json: async () => ({ error: "It is not this seat's turn to act." }) }), "No es tu turno."],
      [() => Promise.reject(new Error("offline")), "No pudimos llegar a la mesa."],
    ] as const) {
      const page = await seated(myTurn(), post);
      page.window.document.querySelector('[data-action="FOLD"]').click();
      await tick();
      expect(page.english()).toEqual([]);
      expect(page.text()).toContain(said);
      page.window.close();
    }
  });

  it("names the street in the host's status line, and leaves a seated player's name as typed", async () => {
    const page = load(`<p id="s"></p><table><tr><td class="seat-name" id="n">Home</td></tr></table>`);
    page.q("#s").textContent = "Hand #4 — COMPLETE — Pot: 300 chips";
    await tick();
    expect(page.q("#s").textContent).toBe("Mano #4 — Terminada — Pot: 300 fichas");
    expect(page.q("#n").textContent).toBe("Home");
    for (const file of ["host.html", "poker-host.html"]) expect(read(file)).toContain('tr.children[1].classList.add("seat-name")');
  });

  it("has a Spanish sentence for every refusal the Poker server can give a player or a host", () => {
    const sources = (dir: string): string[] => readdirSync(path.join(process.cwd(), dir), { recursive: true }).map(String).filter((f) => /\.(ts|sql)$/.test(f)).map((f) => readFileSync(path.join(process.cwd(), dir, f), "utf8"));
    const code = [...sources("lib/gaming/poker"), ...sources("app/api/gaming/poker")].join("\n");
    const messages = [
      ...code.matchAll(/(?:super\(|Error\(|error: )"([^"]+)"/g),
      ...sources("supabase/migrations").join("\n").matchAll(/'(?:ILLEGAL_ACTION|INVALID_AMOUNT): ([^']+)'/g),
    ].map((m) => m[1]);
    // Never shown to a person at a table: developer faults and internal consistency checks.
    const internal = /collision|52-card|reached showdown|do not match total|reported success|Seat \$|not found for table/;
    const page = load(`<p id="m"></p>`);
    const inEnglish = [...new Set(messages)].filter((message) => !internal.test(message)).filter((message) => {
      const p = page.window.document.createElement("p");
      p.textContent = message;
      page.window.document.body.appendChild(p);
      page.window.document.querySelector('[data-session-lang="es"]').click();
      return p.textContent === message;
    });
    expect(messages.length).toBeGreaterThan(30);
    expect(inEnglish).toEqual([]);
  });
});
