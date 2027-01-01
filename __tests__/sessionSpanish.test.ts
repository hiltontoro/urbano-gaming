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

  it("says how many chairs are free at a Poker table", async () => {
    const page = load(`<p id="a"></p>`);
    for (const [english, spanish] of [["3 free seats", "3 asientos libres"], ["1 free seat", "1 asiento libre"], ["Table full", "Mesa llena"]]) {
      page.q("#a").textContent = english;
      await tick();
      expect(page.q("#a").textContent).toBe(spanish);
    }
  });

  it("leaves people's own words and option values as they are", () => {
    const page = load(`<ul class="participant-list"><li id="n">Home</li></ul><button class="option-btn" id="o">Yes</button><select><option>Home</option></select>`);
    expect(page.q("#n").textContent).toBe("Home");
    expect(page.q("#o").textContent).toBe("Yes");
    expect(page.q("option").value).toBe("Home");
  });

  it("counts the votes of the results in Spanish, inside the lists that keep people's words as written", async () => {
    const page = load(`<div id="votingResultsList"></div><div id="resultsList"><div class="result-text" id="typed">2 votes</div></div>`);
    for (const [english, spanish] of [["0 votes", "0 votos"], ["1 vote", "1 voto"], ["2 votes", "2 votos"]]) {
      // As the pages draw it (participant.html and host.html, renderVotingResults).
      page.q("#votingResultsList").innerHTML = `<div class="result-card"><div class="result-name">#1 — Ana</div><div class="result-text vote-count">${english}</div></div>`;
      await tick();
      expect(page.q(".vote-count").textContent).toBe(spanish);
    }
    // Negative control: the same words without the page's mark are somebody's answer, and stay as typed.
    expect(page.q("#typed").textContent).toBe("2 votes");
    page.pick("en");
    expect(page.q(".vote-count").textContent).toBe("2 votes");
  });

  it("is the mark both pages put on their vote counts", () => {
    for (const page of ["participant.html", "host.html"]) expect(read(page)).toContain('domEl("div", "result-text vote-count", `${r.voteCount} vote${r.voteCount === 1 ? "" : "s"}`)');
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

async function seated(state: object, onPost: () => Promise<unknown> = () => Promise.reject(new Error("x")), stored: Record<string, string> = {}) {
  const dom = new JSDOM(read("participant.html"), {
    url: "https://gaming.example/participant.html", runScripts: "dangerously",
    beforeParse(w: any) {
      w.fetch = (_url: string, init?: { method?: string }) => (init?.method === "POST" ? onPost() : Promise.resolve({ status: 200, ok: true, json: async () => state }));
      w.sessionStorage.setItem("urbano_gaming_active_runtime_type", "POKER_TABLE");
      for (const [key, value] of Object.entries(stored)) w.sessionStorage.setItem(key, value);
      w.eval(read("sessionSync.js"));
      w.eval(read("pokerParticipant.js"));
      w.PokerParticipant.savePokerSeat({ pokerTableId: "t", participantToken: "x", seatNumber: 0 });
    },
  });
  const window = dom.window as any;
  window.HTMLDialogElement.prototype.showModal = function () {};
  await tick();
  window.eval(SOURCE);
  return { window, ...reading(window.document.getElementById("poker-panels") as Element) };
}

function reading(panel: Element) {
  const english = () => shownText(panel).filter((s) => ENGLISH.test(s.replace(/\b(Maya|Sam|Alex|URBANO|Gaming)\b/g, "")));
  return { panel, english, text: () => shownText(panel).join(" | ") };
}

describe("Spanish at the Poker table", () => {
  it("shows a turn in Spanish, keeping the words players say, and the menu puts the English back", async () => {
    const page = await seated(myTurn());
    expect(page.english()).toEqual([]);
    const text = page.text();
    // A Poker table is a «mesa» everywhere (H63): its code and its details are not a «sala»'s.
    for (const said of ["Datos de la mesa", "Mesa ABC234"]) expect(text).toContain(said);
    for (const before of ["Datos de la sala", "Sala ABC234"]) expect(text).not.toContain(before);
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

  // Nobody sits down without an account: the player in these two tests is signed in, or is told to be.
  const account = (signedIn: boolean) => ({
    attachSignInButton() {}, onIdentityReset: async () => {}, onIdentityChange: async () => {},
    getState: async () => (signedIn ? { status: "authenticated", displayName: "Maya" } : { status: "unauthenticated" }),
    getAccessToken: async () => (signedIn ? "account-token" : null),
  });

  it("shows the seat choice in Spanish, down to the seat somebody else took first", async () => {
    const taken = [{ seatNumber: 1, displayName: "Home" }];
    const dom = new JSDOM(read("participant.html"), {
      url: "https://gaming.example/participant.html", runScripts: "dangerously",
      beforeParse(w: any) {
        w.UrbanoAuth = account(true);
        w.scrollTo = () => {};
        w.fetch = async (url: string, init?: { method?: string }) => {
          const reply = (status: number, json: unknown) => ({ status, ok: status < 400, json: async () => json });
          if (init?.method === "POST") {
            taken.push({ seatNumber: 0, displayName: "Sam" });
            return reply(409, { error: "That seat is already taken." });
          }
          if (String(url).endsWith("/seats")) return reply(200, { maxSeats: 5, seats: taken });
          return reply(200, { roomCode: "ABC234", runtimeType: "POKER_TABLE", runtimeId: "t" });
        };
        w.eval(read("sessionSync.js"));
        w.eval(read("pokerParticipant.js"));
      },
    });
    const window = dom.window as any;
    window.HTMLDialogElement.prototype.showModal = function () {};
    window.eval(SOURCE);
    window.document.getElementById("p-roomCode").value = "ABC234";
    window.document.getElementById("p-displayName").value = "Maya";
    await window.joinSession();
    await tick();
    const picker = reading(window.document.getElementById("poker-seat-panel"));
    expect(picker.english()).toEqual([]);
    for (const said of ["Elegí tu asiento", "Sentate", "Sentate en el asiento 1", "Asiento 2: Home", "← Entrar a otra sala", "Te sentás como"]) expect(picker.text()).toContain(said);
    expect(picker.panel.querySelector(".pk-spot-name")!.textContent).toBe("Home"); // a typed name stays as typed
    (picker.panel.querySelector('button[data-seat="0"]') as HTMLElement).click();
    await tick();
    expect(picker.english()).toEqual([]);
    expect(picker.text()).toContain("Ese asiento se acaba de ocupar. Elegí otro.");
    window.close();
  });

  it("tells somebody who is not signed in, in Spanish, that sitting down needs the account, and sends nothing", async () => {
    let joins = 0;
    const dom = new JSDOM(read("participant.html"), {
      url: "https://gaming.example/participant.html", runScripts: "dangerously",
      beforeParse(w: any) {
        w.UrbanoAuth = account(false);
        w.scrollTo = () => {};
        w.fetch = async (url: string, init?: { method?: string }) => {
          const reply = (status: number, json: unknown) => ({ status, ok: status < 400, json: async () => json });
          if (init?.method === "POST") {
            joins += 1;
            return reply(401, { code: "POKER_ACCOUNT_REQUIRED", error: "Sign in with your URBANO Gaming account to sit at this table." });
          }
          if (String(url).endsWith("/seats")) return reply(200, { maxSeats: 5, seats: [] });
          return reply(200, { roomCode: "ABC234", runtimeType: "POKER_TABLE", runtimeId: "t" });
        };
        w.eval(read("sessionSync.js"));
        w.eval(read("pokerParticipant.js"));
      },
    });
    const window = dom.window as any;
    window.HTMLDialogElement.prototype.showModal = function () {};
    window.eval(SOURCE);
    window.document.getElementById("p-roomCode").value = "ABC234";
    window.document.getElementById("p-displayName").value = "Maya";
    await window.joinSession();
    await tick();
    const picker = reading(window.document.getElementById("poker-seat-panel"));
    expect(picker.english()).toEqual([]);
    expect(picker.text()).toContain("Necesitás tu cuenta URBANO para sentarte.");
    expect(picker.text()).toContain("Iniciar sesión con tu cuenta URBANO");
    (picker.panel.querySelector('button[data-seat="0"]') as HTMLElement).click();
    await tick();
    expect(joins).toBe(0);
    expect(reading(window.document.body).text()).toContain("Iniciá sesión con tu cuenta URBANO para sentarte en esta mesa.");
    // the server's own refusal, if it ever reaches the page, has its Spanish too
    expect(JSON.stringify(window.eval("translateKnownPokerError('Sign in with your URBANO Gaming account to sit at this table.')"))).toContain("Sign in with your URBANO account");
    window.close();
  });

  it("shows a dealt table, its places and the playing host's buttons in Spanish, and leaves names at the places alone", async () => {
    const dealt = table({
      street: "PRE_FLOP", board: [], pot: 1005, myLegalActions: LEGAL,
      seats: [
        seat(0, "Maya", { isCurrentActor: true, committedThisHand: 5, committedThisStreet: 5 }),
        seat(1, "Sam", { allIn: true, committedThisHand: 1000, committedThisStreet: 1000 }),
        seat(2, "Home", { isDealer: true, folded: true }),
        seat(3, "Alex", { inCurrentHand: false }),
      ],
    });
    const key = { urbano_poker_host: JSON.stringify({ pokerTableId: "t", roomCode: "ABC234", hostToken: "h" }) };
    const page = await seated(dealt, undefined, key);
    expect(page.english()).toEqual([]);
    for (const said of ["Asientos de la mesa", "Asiento 1: Maya (vos)", "Asiento 3: Home", "Asiento 5: libre", "Libre", "Vos", "Botón de dealer", "Entra en la siguiente", "Controles del anfitrión", "Sos el anfitrión", "Continuar", "Cerrar mesa"]) expect(page.text()).toContain(said);
    expect(Array.from(page.panel.querySelectorAll(".pk-spot-name")).map((e) => e.textContent)).toEqual(["Maya", "Sam", "Home", "Alex"]);
    page.window.close();

    const over = await seated(finished([{ seatNumber: 1, amount: 300 }]));
    expect(over.english()).toEqual([]);
    expect(over.panel.querySelector(".pk-spot-mark.is-win")!.textContent).toBe("Ganador");
    over.window.close();
  });

  it("shows the choice of first dealer in Spanish and leaves a player's name on its button as typed", async () => {
    const idle = table({ currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, seats: [seat(0, "Maya"), seat(1, "Home")] });
    const key = { urbano_poker_host: JSON.stringify({ pokerTableId: "t", roomCode: "ABC234", hostToken: "h", playing: true }) };
    const page = await seated(idle, undefined, key);
    expect(page.english()).toEqual([]);
    for (const said of ["Empezar juego", "¿Quién reparte primero?", "Automático", "Sos el anfitrión", "Cerrar mesa"]) expect(page.text()).toContain(said);
    expect(Array.from(page.panel.querySelectorAll(".pk-choice-name")).map((e) => e.textContent)).toEqual(["Maya", "Home"]);
    page.window.close();
  });

  it("offers a late host's Continue to a seated player in Spanish", async () => {
    const late = table({ ...finished([{ seatNumber: 1, amount: 300 }]), continueAvailableInMs: 0 });
    const page = await seated(late);
    expect(page.english()).toEqual([]);
    expect(page.panel.querySelector("#poker-continue .pk-continue-line")!.textContent).toBe("El anfitrión no siguió. Cualquiera de la mesa puede repartir.");
    expect(page.panel.querySelector("#poker-continue button")!.textContent).toBe("Continuar");
    page.window.close();
  });

  it("tells the creator which button to tap, and says the end of a game, in Spanish", async () => {
    const key = { urbano_poker_host: JSON.stringify({ pokerTableId: "t", roomCode: "ABC234", hostToken: "h", playing: true }) };
    const idle = table({ currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, seats: [seat(0, "Maya"), seat(1, "Sam")] });
    const over = (mine: number, theirs: number) => table({ street: "COMPLETE", board: BOARD, myHoleCards: null, seats: [seat(0, "Maya", { stack: mine }), seat(1, "Sam", { stack: theirs })] });
    for (const [state, stored, said] of [
      [idle, key, "Tocá «Empezar juego» abajo."],
      [over(1000, 1000), key, "Mano terminada. Tocá «Continuar» abajo."],
      [over(0, 2000), {}, "Sin fichas. Fin del juego. Sam tiene todas las fichas."],
      [over(2000, 0), {}, "Fin del juego. Tenés todas las fichas."],
      [table({ seats: [seat(0, "Maya", { stack: 0, inCurrentHand: false }), seat(1, "Sam"), seat(2, "Alex")] }), {}, "Sin fichas"],
    ] as const) {
      const page = await seated(state, undefined, stored as Record<string, string>);
      expect(page.english()).toEqual([]);
      expect(page.panel.querySelector(".pk-turn")!.textContent).toBe(said);
      page.window.close();
    }
  });

  it("says the way back to the table and the pointer to Host in Spanish", async () => {
    const page = load(`<p id="a"><a href="/host.html?experience=poker">Is this your table? Open it from Host</a></p><button id="b">Back to the table</button>`);
    await tick();
    expect(page.q("#a a").textContent).toBe("¿Es tu mesa? Abrila desde la pantalla del anfitrión");
    expect(page.q("#b").textContent).toBe("Volver a la mesa");
  });

  it("says the host screen's new words in Spanish, static and written later", async () => {
    const dom = new JSDOM(read("host.html"), { url: "https://gaming.example/host.html", runScripts: "outside-only" });
    const window = dom.window as any;
    window.HTMLDialogElement.prototype.showModal = function () {};
    window.eval(SOURCE);
    const q = (selector: string) => window.document.querySelector(selector);
    const said = (selector: string) => q(selector).textContent.replace(/\s+/g, " ").trim();
    expect(said(".poker-playing")).toBe("Yo también juego");
    expect(said(".poker-playing-hint")).toBe("Sin marcar, esta pantalla muestra la mesa sin cartas y se puede poner en un televisor.");
    expect(said("#btn-poker-open")).toBe("Abrir la mesa");
    expect(said(".poker-my-tables-title")).toBe("Tus mesas abiertas");

    q("#poker-my-tables-list").innerHTML = "<div><span>Table ABC234</span><button>Open my table</button></div>";
    q("#status-banner").textContent = "You have no open table with that id.";
    await tick();
    expect(said("#poker-my-tables-list span")).toBe("Mesa ABC234");
    expect(said("#poker-my-tables-list button")).toBe("Abrir mi mesa");
    expect(said("#pokerRoomCodeCard h2")).toBe("Código de la mesa");
    expect(said("#status-banner")).toBe("No tenés ninguna mesa abierta con ese identificador.");
    window.close();
  });

  it("names the street in the host's status line, and leaves a seated player's name as typed", async () => {
    const page = load(`<p id="s"></p><table><tr><td class="seat-name" id="n">Home</td></tr></table>`);
    page.q("#s").textContent = "Hand #4 — COMPLETE — Pot: 300 chips";
    await tick();
    expect(page.q("#s").textContent).toBe("Mano #4 — Terminada — Pot: 300 fichas");
    expect(page.q("#n").textContent).toBe("Home");
    for (const file of ["host.html", "poker-host.html"]) expect(read(file)).toContain('tr.children[1].classList.add("seat-name")');
  });

  it("says in Spanish what the clock, the creator's buttons and an ended table tell, whatever page they are on", () => {
    const sentences = [
      "10 seconds left to act.",
      "A hand is in progress. Continue works when it ends; you can end the table at any time.",
      "A hand is in progress. The next one can be dealt when it ends; you can end the table at any time.",
      "A hand is being played. If you end the table now, that hand is cancelled and its chips are not counted. End the table?",
      "This table has ended.",
      "Failed to time out the turn.",
    ];
    const page = load(`<p id="m"></p>`);
    const untranslated = sentences.filter((sentence) => {
      const p = page.window.document.createElement("p");
      p.textContent = sentence;
      page.window.document.body.appendChild(p);
      page.window.document.querySelector('[data-session-lang="es"]').click();
      return p.textContent === sentence;
    });
    expect(untranslated).toEqual([]);
  });

  it("says in Spanish what a player who is away reads, and the creator's reason for waiting", () => {
    const sentences = [
      "You're sitting out.",
      "Sitting out",
      "I'm back",
      "You're sitting out because your time ran out. Tap I'm back to be dealt into the next hand.",
      "Not enough players are ready. The others are away until they tap I'm back.",
    ];
    const page = load(`<p id="m"></p>`);
    const translated = sentences.map((sentence) => {
      const p = page.window.document.createElement("p");
      p.textContent = sentence;
      page.window.document.body.appendChild(p);
      page.window.document.querySelector('[data-session-lang="es"]').click();
      return p.textContent;
    });
    expect(translated).toEqual([
      "Estás ausente.",
      "Ausente",
      "Volví",
      "Estás ausente porque se te acabó el tiempo. Tocá «Volví» para que te repartan en la próxima mano.",
      "Faltan jugadores listos. Los demás están ausentes hasta que toquen «Volví».",
    ]);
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
