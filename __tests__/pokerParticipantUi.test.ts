import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Poker player table UI (Player Table UI Slice 001). These tests run the ACTUAL shipped files in jsdom — pokerParticipant.js evaluated into
 * a window exactly as a browser <script> tag would, the real sessionSync.js poller, and participant.html loaded whole — and assert on the
 * resulting DOM and on the requests the page makes. Layout and colour are NOT asserted here (jsdom has no layout); they are inspected
 * separately in a real browser (see POKER_PLAYER_UI_IMPLEMENTATION_RECORD.md).
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const POKER_JS = read("public/pokerParticipant.js");
const SESSION_SYNC_JS = read("public/sessionSync.js");
const PARTICIPANT_HTML = read("public/participant.html");
const POKER_TABLE_HTML = read("public/poker-table.html");

const TABLE_ID = "11111111-2222-3333-4444-555555555555";
const HAND_ID = "66666666-7777-8888-9999-000000000000";
const SEAT_TOKEN = "synthetic-seat-token";
const SEAT = { pokerTableId: TABLE_ID, participantToken: SEAT_TOKEN, seatNumber: 0 };
const ALLOWED_TAGS = ["div", "span", "p", "button", "input", "label"];

// ---------------------------------------------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------------------------------------------

type Call = { url: string; method: string; headers: Record<string, string>; body: any };
type Reply = { status: number; json: unknown };

/** What the pretend server does right now. `get` may return a promise (to hold a response back) or throw (a network failure). */
type Table = {
  state: unknown;
  online: boolean;
  getReply?: Reply;
  get?: (call: Call) => Promise<Reply>;
  post: (call: Call) => Promise<Reply>;
};

const windows: Array<{ close(): void }> = [];
afterEach(() => {
  while (windows.length) windows.pop()!.close();
});

const quiet = () => {
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => console.error(e));
  return vc;
};

function newTable(state: unknown): Table {
  return { state, online: true, post: async () => ({ status: 200, json: { pokerHandId: HAND_ID, alreadyApplied: false } }) };
}

function installFetch(win: any, table: Table): Call[] {
  const calls: Call[] = [];
  win.fetch = (url: string, init: any = {}) => {
    const call: Call = { url: String(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const settle = (reply: Reply) => ({ status: reply.status, json: async () => reply.json });
    if (call.method === "GET") {
      if (!table.online) return Promise.reject(new TypeError("offline"));
      if (table.get) return table.get(call).then(settle);
      const reply = table.getReply ?? { status: 200, json: table.state };
      return Promise.resolve(settle(reply));
    }
    if (!table.online) return Promise.reject(new TypeError("offline"));
    return table.post(call).then(settle);
  };
  return calls;
}

async function mount(table: Table) {
  const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: quiet() });
  windows.push(dom.window);
  const win = dom.window as any;
  const calls = installFetch(win, table);
  win.eval(POKER_JS);
  const container = win.document.getElementById("c") as HTMLElement;
  const render = () => win.PokerParticipant.renderPokerTable(container, SEAT) as Promise<void>;
  await render();
  return { win, container, calls, render, table };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(predicate: () => boolean, label: string, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await tick();
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
  }
}

function violations(root: Element, allowed = ALLOWED_TAGS): string[] {
  const out: string[] = [];
  for (const el of Array.from(root.querySelectorAll("*"))) {
    const tag = el.tagName.toLowerCase();
    if (!allowed.includes(tag)) out.push(`unexpected <${tag}>`);
    for (const attr of Array.from(el.attributes)) if (attr.name.toLowerCase().startsWith("on")) out.push(`<${tag}> carries ${attr.name}`);
  }
  return out;
}
const ownText = (el: Element) => Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? "").join("");
const text = (root: ParentNode, selector: string) => (root.querySelector(selector)?.textContent ?? "").replace(/\s+/g, " ").trim();
const allText = (root: Element) => (root.textContent ?? "").replace(/\s+/g, " ");
const actions = (container: Element) => Array.from(container.querySelectorAll<HTMLButtonElement>("#poker-action-area .action-btn"));
const actionNames = (container: Element) => actions(container).map((b) => b.dataset.action);
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");
const input = (container: Element) => container.querySelector<HTMLInputElement>("#amount-input")!;

// ---------------------------------------------------------------------------------------------------------------------------------
// Synthetic states shaped like getTableState's response (chip totals consistent with the read model)
// ---------------------------------------------------------------------------------------------------------------------------------

const seat = (i: number, displayName: string, o: Record<string, unknown> = {}) => ({
  seatNumber: i, displayName, isDealer: false, inCurrentHand: true, stack: 1000, committedThisHand: 0, committedThisStreet: 0,
  folded: false, allIn: false, isCurrentActor: false, revealedHoleCards: null, ...o,
});
const state = (o: Record<string, unknown> = {}) => ({
  pokerTableId: TABLE_ID, roomCode: "ABC234", maxSeats: 6, closedAt: null, startingStack: 1000, smallBlind: 5, bigBlind: 10, seats: [],
  currentHandId: HAND_ID, currentHandOrdinal: 4, street: "FLOP", board: ["AS", "KD", "7C"], pot: 0, myHoleCards: ["AH", "QH"],
  myLegalActions: null, handResult: null, ...o,
});
const legal = (o: Record<string, unknown> = {}) => ({
  canFold: true, canCheck: false, canCall: false, callAmount: 0, canBet: false, canRaise: false, minRaiseTo: null, canAllIn: true, maxAmount: 1000, ...o,
});

/** Viewer (seat 0) is the actor, facing a raise: has put in 5, owes 25 more, may raise to 50..1000 (a street TOTAL). */
const FACING = legal({ canCall: true, callAmount: 25, canRaise: true, minRaiseTo: 50, maxAmount: 1000 });
function turnState(la: Record<string, unknown> = FACING, o: Record<string, unknown> = {}, viewer: Record<string, unknown> = {}) {
  const seats = [
    seat(0, "Maya", { isCurrentActor: true, committedThisHand: 5, committedThisStreet: 5, ...viewer }),
    seat(1, "Sam", { committedThisHand: 10, committedThisStreet: 10 }),
    seat(2, "Alex", { committedThisHand: 30, committedThisStreet: 30 }),
    seat(3, "Jordan", { isDealer: true, folded: true }),
  ];
  return state({ street: "PRE_FLOP", board: [], pot: 45, seats, myLegalActions: la, ...o });
}
function waitingState(names: [string, string, string] = ["Maya", "Sam", "Alex"], o: Record<string, unknown> = {}) {
  const seats = [seat(0, names[0], { committedThisHand: 60 }), seat(1, names[1], { isCurrentActor: true, committedThisHand: 60 }), seat(2, names[2], { committedThisHand: 60 })];
  return state({ pot: 180, seats, ...o });
}

const FULL_BOARD = ["AS", "KD", "7C", "2H", "9S"];
type Hand = { cards: [string, string]; rankName: string; descr?: string };
/** A finished showdown: seats 0..2 each put in 120, seat 3 folded after 20 (two pots: 80 + 300). */
function showdownState(names: string[], winners: Array<{ seat: number; amount: number }[]>, hands?: Record<string, Hand>, o: Record<string, unknown> = {}) {
  const committed = [120, 120, 120, 20];
  const showdownHands = hands ?? Object.fromEntries([0, 1, 2].map((i) => [String(i), { cards: ["AH", "KH"], rankName: "Pair", descr: "Pair, A's" }]));
  const seats = names.map((n, i) => seat(i, n, { isDealer: i === 3, folded: i === 3, stack: 900, committedThisHand: committed[i], revealedHoleCards: i < 3 ? (showdownHands as any)[String(i)]?.cards ?? null : null }));
  const handResult = {
    pokerHandId: HAND_ID, board: FULL_BOARD, completedAt: "2026-11-05T21:00:00.000Z", showdownHands,
    pots: [
      { amount: 80, eligibleSeatNumbers: [0, 1, 2], payouts: winners[0].map((w) => ({ seatNumber: w.seat, amount: w.amount })) },
      { amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: winners[1].map((w) => ({ seatNumber: w.seat, amount: w.amount })) },
    ],
  };
  return state({ street: "COMPLETE", board: FULL_BOARD, pot: 380, seats, handResult, myHoleCards: ["AH", "QH"], ...o });
}
const SAM_WINS = [[{ seat: 1, amount: 80 }], [{ seat: 1, amount: 300 }]];

/** A hand that ended because everyone else folded: `winner` took both pots, which only that seat was eligible for. */
function foldWinState(names: string[], winner: number, o: Record<string, unknown> = {}) {
  const committed = [140, 140, 20, 20];
  const seats = names.map((n, i) => seat(i, n, { isDealer: i === 3, folded: i !== winner, stack: 1000 - committed[i] + (i === winner ? 320 : 0), committedThisHand: committed[i] }));
  const handResult = {
    pokerHandId: HAND_ID, board: ["AS", "KD", "7C"], completedAt: "2026-11-05T21:00:00.000Z", showdownHands: null,
    pots: [
      { amount: 80, eligibleSeatNumbers: [winner], payouts: [{ seatNumber: winner, amount: 80 }] },
      { amount: 240, eligibleSeatNumbers: [winner], payouts: [{ seatNumber: winner, amount: 240 }] },
    ],
  };
  return state({ street: "COMPLETE", board: ["AS", "KD", "7C"], pot: 320, seats, handResult, ...o });
}

const HANDS_3: Record<string, Hand> = {
  "0": { cards: ["AH", "QH"], rankName: "Pair", descr: "Pair, A's" },
  "1": { cards: ["KH", "KC"], rankName: "Two Pair", descr: "Two Pair, K's & 7's" },
  "2": { cards: ["7D", "7H"], rankName: "Pair", descr: "Pair, 7's" },
};
type Pot = { amount: number; eligibleSeatNumbers?: number[]; payouts: Array<{ seatNumber: number; amount: number }> };
/** A completed showdown among seats 0..2 (viewer = seat 0) with exactly the pots given; chip totals are not needed to word the result. */
function resultState(pots: Pot[], hands: Record<string, Hand> = HANDS_3, o: Record<string, unknown> = {}) {
  const seats = [seat(0, "Maya", { stack: 900, committedThisHand: 100 }), seat(1, "Sam", { stack: 900, committedThisHand: 100 }), seat(2, "Alex", { stack: 900, committedThisHand: 100 })];
  const handResult = { pokerHandId: HAND_ID, board: FULL_BOARD, completedAt: "x", showdownHands: hands, pots };
  return state({ street: "COMPLETE", board: FULL_BOARD, pot: 300, seats, handResult, ...o });
}
/** Seat `refundSeat` bet 300 and was called all-in for 100 by seat `other`, who wins the contested pots; the refund seat gets 200 back. */
function uncalledPots(refundSeat: number, other: number): Pot[] {
  return [
    { amount: 60, eligibleSeatNumbers: [refundSeat, other].sort(), payouts: [{ seatNumber: other, amount: 60 }] },
    { amount: 160, eligibleSeatNumbers: [refundSeat, other].sort(), payouts: [{ seatNumber: other, amount: 160 }] },
    { amount: 200, eligibleSeatNumbers: [refundSeat], payouts: [{ seatNumber: refundSeat, amount: 200 }] },
  ];
}
/** The verb on each seat's showdown line ("won" | "lost" | "showed" | "shared the pot"), keyed by who the line names. */
function verbsByName(container: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of Array.from(container.querySelectorAll(".pk-reveal-line"))) {
    const m = /^(.+?) (won|lost|showed|shared the pot) — /.exec(line.textContent ?? "");
    if (m) out[m[1]] = m[2];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 1. Which actions are offered, and exactly which command each one sends
// ---------------------------------------------------------------------------------------------------------------------------------

describe("legal-action combinations", () => {
  const CASES: Array<{ label: string; la: Record<string, unknown>; viewer?: Record<string, unknown>; expected: string[]; amountLabel: string | null }> = [
    { label: "facing a bet", la: FACING, expected: ["FOLD", "CALL", "RAISE", "ALL_IN"], amountLabel: "Raise to" },
    { label: "check or bet", la: legal({ canCheck: true, canBet: true, minRaiseTo: 10, maxAmount: 980 }), expected: ["FOLD", "CHECK", "BET", "ALL_IN"], amountLabel: "Bet" },
    { label: "the big-blind option (check or raise)", la: legal({ canCheck: true, canRaise: true, minRaiseTo: 20, maxAmount: 990 }), expected: ["FOLD", "CHECK", "RAISE", "ALL_IN"], amountLabel: "Raise to" },
    { label: "a call that uses the whole stack (cannot raise)", la: legal({ canCall: true, callAmount: 120, maxAmount: 120 }), viewer: { stack: 150, committedThisHand: 30, committedThisStreet: 0 }, expected: ["FOLD", "CALL", "ALL_IN"], amountLabel: null },
  ];

  it.each(CASES)("$label: offers exactly the server-authorized actions, in order, with an amount field only for Bet/Raise", async ({ la, viewer, expected, amountLabel }) => {
    const { container } = await mount(newTable(turnState(la, {}, viewer)));
    expect(actionNames(container)).toEqual(expected);
    if (amountLabel) {
      expect(text(container, "label.amount-label")).toBe(amountLabel);
      expect(input(container)).toBeTruthy();
    } else {
      expect(container.querySelector("#amount-input")).toBeNull();
    }
  });

  it.each(CASES)("$label: every button sends its own command type (All-in is never sent as Raise)", async ({ la, viewer, expected }) => {
    for (const name of expected) {
      const { container, calls } = await mount(newTable(turnState(la, {}, viewer)));
      if (input(container)) input(container).value = String(la.minRaiseTo ?? 10);
      container.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!.click();
      await until(() => posts(calls).length === 1, `${name} request`);
      const body = posts(calls)[0].body;
      expect(body.actionType).toBe(name);
      expect(body.pokerHandId).toBe(HAND_ID);
      expect(posts(calls)[0].headers.authorization).toBe(`Bearer ${SEAT_TOKEN}`);
      if (name === "BET" || name === "RAISE") expect(body.amount).toBe(Number(la.minRaiseTo));
      else expect(body.amount).toBeNull();
    }
  });

  it("All-in ignores whatever is typed in the Raise field and carries no amount", async () => {
    const { container, calls } = await mount(newTable(turnState()));
    input(container).value = "500";
    container.querySelector<HTMLButtonElement>('[data-action="ALL_IN"]')!.click();
    await until(() => posts(calls).length === 1, "All-in request");
    expect(posts(calls)[0].body).toMatchObject({ actionType: "ALL_IN", amount: null });
  });

  it("Raise is offered only when the server says canRaise, and Bet only when canBet", async () => {
    const noRaise = await mount(newTable(turnState(legal({ canCall: true, callAmount: 25, canRaise: false, maxAmount: 995 }))));
    expect(actionNames(noRaise.container)).not.toContain("RAISE");
    expect(actionNames(noRaise.container)).not.toContain("BET");
    expect(noRaise.container.querySelector("#amount-input")).toBeNull();
  });

  it("All-in shows the chips it puts in (remaining stack), not the street total; a call that uses the whole stack says so", async () => {
    const facing = await mount(newTable(turnState()));
    expect(text(facing.container, '[data-action="ALL_IN"]')).toBe("All-in 995"); // stack 1000 − 5 committed; maxAmount (a street total) is 1000
    expect(text(facing.container, '[data-action="CALL"]')).toBe("Call 25");
    expect(allText(facing.container)).toContain("To call 25");

    const short = await mount(newTable(turnState(legal({ canCall: true, callAmount: 120, maxAmount: 120 }), {}, { stack: 150, committedThisHand: 30 })));
    expect(text(short.container, '[data-action="CALL"]')).toBe("Call 120 (all-in)");
    expect(text(short.container, '[data-action="ALL_IN"]')).toBe("All-in 120");
  });

  it("never shows a table-wide 'bet to match', blinds, last actions or timers", async () => {
    const { container } = await mount(newTable(turnState()));
    const t = allText(container).toLowerCase();
    for (const forbidden of ["bet to match", "to match", "small blind", "big blind", "last action", "timer", "seconds left", "side pot"]) expect(t).not.toContain(forbidden);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 1b. Small-screen layout: reading order, tab order, and nothing pinned over the cards
// ---------------------------------------------------------------------------------------------------------------------------------

describe("action layout", () => {
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & 4); // b comes after a

  it("reads in playing order inside the one table (turn, pot, community cards, your cards, actions, connection notice), then the information panel", async () => {
    const { container } = await mount(newTable(turnState()));
    expect(Array.from(container.children).map((c) => c.id)).toEqual(["poker-live", "poker-table", "poker-info"]);
    const table = container.querySelector("#poker-table")!;
    expect(Array.from(table.children).map((c) => c.id)).toEqual(["poker-chrome", "poker-action-area", "poker-notice"]);
    const inOrder = [".pk-turn", ".pk-pot", ".pk-board", ".pk-hand", ".pk-actionbar", "#poker-notice"].map((sel) => table.querySelector(sel)!);
    inOrder.forEach((el, i) => {
      expect(el, String(i)).toBeTruthy();
      if (i > 0) expect(follows(inOrder[i - 1], el), `section ${i} follows section ${i - 1}`).toBe(true);
    });
    expect(follows(table, container.querySelector('[aria-label="Players"]')!)).toBe(true);
  });

  it("the amount field sits in the action grid between Call and Raise, so tab order is Fold, Call, amount, Raise, All-in", async () => {
    const { win, container } = await mount(newTable(turnState()));
    const grid = container.querySelector(".action-bar")!;
    const order = Array.from(grid.children).map((c) => (c.classList.contains("pk-amount") ? "amount" : (c as HTMLElement).dataset.action));
    expect(order).toEqual(["FOLD", "CALL", "amount", "RAISE", "ALL_IN"]);
    expect(grid.querySelector(".pk-amount #amount-input")).toBeTruthy();
    // the focusable controls in document order
    const focusable = Array.from(container.querySelectorAll<HTMLElement>("#poker-action-area button, #poker-action-area input")).map((e) => e.dataset.action ?? e.id);
    expect(focusable).toEqual(["FOLD", "CALL", "amount-input", "RAISE", "ALL_IN"]);
    expect(win.document.querySelector("#poker-action-area")!.contains(input(container))).toBe(true);
  });

  it("with no amount field the buttons form one group, and a group with an odd count gives its last button the full row", async () => {
    const odd = await mount(newTable(turnState(legal({ canCall: true, callAmount: 120, maxAmount: 120 }), {}, { stack: 150, committedThisHand: 30 })));
    expect(odd.container.querySelector(".pk-amount")).toBeNull();
    expect(actions(odd.container).map((b) => [b.dataset.action, b.classList.contains("pk-wide")])).toEqual([["FOLD", false], ["CALL", false], ["ALL_IN", true]]);
    const even = await mount(newTable(turnState()));
    expect(actions(even.container).some((b) => b.classList.contains("pk-wide"))).toBe(false);
    const bet = await mount(newTable(turnState(legal({ canCheck: true, canBet: true, minRaiseTo: 10, maxAmount: 980 }))));
    expect(actionNames(bet.container)).toEqual(["FOLD", "CHECK", "BET", "ALL_IN"]);
    expect(Array.from(bet.container.querySelector(".action-bar")!.children).map((c) => (c.classList.contains("pk-amount") ? "amount" : (c as HTMLElement).dataset.action))).toEqual(["FOLD", "CHECK", "amount", "BET", "ALL_IN"]);
  });

  it("has exactly one copy of the player's cards and one set of actions anywhere in the container", async () => {
    const { container } = await mount(newTable(turnState()));
    expect(container.querySelectorAll(".hole-cards")).toHaveLength(1);
    expect(container.querySelectorAll('[aria-label="Ace of hearts"]')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-label="Queen of hearts"]')).toHaveLength(1);
    expect(container.querySelectorAll("[data-action]")).toHaveLength(actions(container).length);
    expect(container.querySelectorAll("button")).toHaveLength(actions(container).length);
    expect(container.querySelectorAll("input")).toHaveLength(1);
  });

  it("the typed amount and the amount-to-Raise association survive polling and stale handling in the new grid", async () => {
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    const field = input(container);
    field.value = "88";
    await render();
    t.online = false;
    await render();
    t.online = true;
    await render();
    expect(input(container)).toBe(field);
    expect(field.value).toBe("88");
    expect(field.closest(".action-bar")).toBe(container.querySelector(".action-bar"));
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 1c. The unified green table: one felt surface holds everything needed to act; everything else is in the panel outside it
// ---------------------------------------------------------------------------------------------------------------------------------

/** What the Founder's hierarchy requires of the rendered DOM, as a list of problems (empty = correct). Used by the tests and by the mutation controls. */
function hierarchyProblems(container: Element, expectActions = true): string[] {
  const out: string[] = [];
  const table = container.querySelector("#poker-table");
  const info = container.querySelector("#poker-info");
  if (!table || !info) return ["missing #poker-table or #poker-info"];
  if (container.querySelectorAll(".felt, .pk-table").length !== 1) out.push("not exactly one felt element");
  if (table.contains(info) || info.contains(table)) out.push("the table and the information panel are nested");
  if (!(table.compareDocumentPosition(info) & 4)) out.push("the information panel does not come after the table");
  const inside: Array<[string, string]> = [[".pk-turn", "turn indication"], [".pk-pot-value", "pot"], [".board-cards", "community cards"], [".hole-cards", "private cards"], ["#amount-input", "amount field"], ["#action-msg", "action feedback"]];
  for (const [selector, label] of inside) if (!table.querySelector(selector)) out.push(`${label} is not inside the table`);
  if (expectActions && table.querySelectorAll(".action-btn").length !== 4) out.push("the four actions are not all inside the table");
  for (const selector of [".seat-list", ".status-pill", ".pk-room", ".poker-result-card", ".pk-info"]) if (table.querySelector(selector)) out.push(`${selector} is inside the table`);
  if (container.querySelectorAll(".hole-cards").length !== 1) out.push("the private cards are duplicated");
  if (container.querySelectorAll(".action-btn").length !== (expectActions ? 4 : 0)) out.push("the action controls are duplicated");
  if (table.lastElementChild?.id !== "poker-notice") out.push("the connection notice is not the last thing in the table");
  if (table.querySelectorAll(".pk-panel, .card, .poker-result-card, .pk-info").length) out.push("a nested card or panel is inside the table");
  return out;
}

/** Rules that would turn a section INSIDE the felt into its own card (a background, a full border, rounded corners or a shadow). */
function sectionCardProblems(html: string): string[] {
  const SECTIONS = /\.pk-(sec|pot|board|hand|actionbar|turnline|potrow)\b|\.board-cards\b|\.pk-board-label\b|\.pk-pot-|\.pk-amount\b|\.hole-cards\b/;
  const cardLike = /(?:^|[; ])(background|background-color|background-image|border|border-radius|border-left|border-right|border-bottom|box-shadow|outline|backdrop-filter)\s*:/;
  return pokerRules(html).filter((r) => r.selectors.some((x) => SECTIONS.test(x)) && cardLike.test(r.decl)).map((r) => r.selectors.join(", "));
}

describe("unified green table", () => {
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & 4);

  it("ONE green table root contains the turn indication, pot, community cards, the player's private cards, every action, the amount field with its hint, error and feedback", async () => {
    const { container } = await mount(newTable(turnState()));
    expect(container.querySelectorAll("#poker-table")).toHaveLength(1);
    expect(container.querySelectorAll(".pk-table")).toHaveLength(1);
    expect(container.querySelectorAll(".felt")).toHaveLength(1);
    const table = container.querySelector("#poker-table")!;
    expect(table.getAttribute("aria-label")).toBe("Poker table");
    expect(text(table, ".pk-turn")).toBe("Your turn");
    expect(text(table, ".pk-pot-value")).toBe("45");
    expect(table.querySelectorAll(".board-cards .playing-card")).toHaveLength(5);
    expect(Array.from(table.querySelectorAll('[aria-label="Your cards"] .playing-card')).map((c) => c.getAttribute("aria-label"))).toEqual(["Ace of hearts", "Queen of hearts"]);
    expect(Array.from(table.querySelectorAll<HTMLElement>(".action-btn")).map((b) => b.dataset.action)).toEqual(["FOLD", "CALL", "RAISE", "ALL_IN"]);
    for (const id of ["#amount-input", "#amount-help", "#amount-error", "#action-msg", "#poker-notice"]) expect(table.querySelector(id), id).toBeTruthy();
    // and nothing that belongs to the table is anywhere else
    expect(container.querySelectorAll(".action-btn")).toHaveLength(4);
    expect(container.querySelectorAll(".hole-cards")).toHaveLength(1);
    expect(container.querySelectorAll(".board-cards")).toHaveLength(1);
    expect(container.querySelectorAll(".pk-turn")).toHaveLength(1);
    expect(hierarchyProblems(container)).toEqual([]);
  });

  it("the players, their stacks and statuses, the room code, hand number and street are OUTSIDE the table, in the information panel below it", async () => {
    const { container } = await mount(newTable(turnState()));
    const table = container.querySelector("#poker-table")!;
    const info = container.querySelector("#poker-info")!;
    expect(table.contains(info)).toBe(false);
    expect(info.contains(table)).toBe(false);
    expect(follows(table, info)).toBe(true);
    for (const selector of [".seat-list", ".seat-row", ".seat-badge", ".status-pill", ".pk-room", ".pk-street", ".poker-result-card", ".pk-info"]) {
      expect(table.querySelector(selector), `${selector} must not be inside the table`).toBeNull();
    }
    expect(Array.from(info.querySelectorAll(".seat-name")).map(ownText)).toEqual(["Maya (you)", "Sam", "Alex", "Jordan"]);
    expect(Array.from(info.querySelectorAll(".status-pill")).map((e) => e.textContent)).toEqual(["Table ABC234", "Hand 4", "Pre-flop"]);
    expect(text(info, ".pk-street-note")).toBe("No community cards yet");
    expect(info.querySelector('[aria-label="Table details"]')).toBeTruthy();
    expect(info.querySelector('[aria-label="Players"]')).toBeTruthy();
    expect(info.querySelector(".pk-turn, .action-btn, input, .hole-cards, .board-cards")).toBeNull();
  });

  it("the table reads as one surface: sections told apart by labels, not nested cards or panels", async () => {
    const { container } = await mount(newTable(turnState()));
    const table = container.querySelector("#poker-table")!;
    expect(table.querySelectorAll(".pk-panel, .card, .poker-result-card, .pk-info")).toHaveLength(0);
    expect(table.querySelectorAll(".pk-sec").length).toBeGreaterThanOrEqual(3);
    for (const section of Array.from(table.querySelectorAll(".pk-sec"))) expect(section.parentElement).toBe(table.querySelector("#poker-chrome"));
    const labels = Array.from(table.querySelectorAll(".pk-title, .pk-board-label, .pk-pot-label, .pk-turnline .street-label")).map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim());
    for (const wanted of [/^Pot$/, /^Community cards/, /^Your cards/, /^Choose an action$/]) expect(labels.some((l) => wanted.test(l)), String(wanted)).toBe(true);
    // and the CSS does not turn those sections into cards either: no background, full border, rounded corners or shadow of their own
    expect(sectionCardProblems(PARTICIPANT_HTML)).toEqual([]);
    expect(sectionCardProblems(POKER_TABLE_HTML)).toEqual([]);
  });

  it("the turn indication is inside the table in every state, and the information panel never carries one", async () => {
    const seats = [seat(0, "Maya"), seat(1, "Sam")];
    const idle = state({ currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, seats });
    const cases: Array<[string, unknown, string]> = [
      ["your turn", turnState(), "Your turn"],
      ["waiting for someone", waitingState(), "Waiting for Sam to act"],
      ["no hand", idle, "Waiting for the host to deal."],
      ["showdown", showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS), "Hand complete. Waiting for the host to deal the next hand."],
      ["closed", showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS, undefined, { closedAt: "2026-11-05T21:10:00.000Z" }), "This table has ended. Thanks for playing."],
    ];
    for (const [label, s, expected] of cases) {
      const { container } = await mount(newTable(s));
      expect(text(container.querySelector("#poker-table")!, ".pk-turn"), label).toBe(expected);
      expect(container.querySelector("#poker-info .pk-turn"), label).toBeNull();
    }
  });

  it("when no action is available the table offers none: waiting, folded, all-in, joined mid-hand, showdown, closed", async () => {
    const folded = waitingState(["Maya", "Sam", "Alex"], { seats: [seat(0, "Maya", { folded: true, committedThisHand: 20 }), seat(1, "Sam", { isCurrentActor: true }), seat(2, "Alex")] });
    const allIn = waitingState(["Maya", "Sam", "Alex"], { seats: [seat(0, "Maya", { allIn: true, committedThisHand: 1000 }), seat(1, "Sam", { isCurrentActor: true }), seat(2, "Alex")] });
    const joiner = waitingState(["Maya", "Sam", "Alex"], { myHoleCards: null, seats: [seat(0, "Maya", { inCurrentHand: false }), seat(1, "Sam", { isCurrentActor: true }), seat(2, "Alex")] });
    for (const s of [waitingState(), folded, allIn, joiner, showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS), showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS, undefined, { closedAt: "x" })]) {
      const { container } = await mount(newTable(s));
      const table = container.querySelector("#poker-table")!;
      expect(table.querySelectorAll("button, input")).toHaveLength(0);
      expect(container.querySelector("#poker-action-area")!.innerHTML).toBe("");
    }
  });

  it("the hand result, when there is one, is outside the green table, in the information area", async () => {
    const { container } = await mount(newTable(showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS)));
    const table = container.querySelector("#poker-table")!;
    const info = container.querySelector("#poker-info")!;
    expect(table.querySelector(".poker-result-card")).toBeNull();
    expect(info.querySelector(".poker-result-card")).toBeTruthy();
    expect(follows(table, info.querySelector(".poker-result-card")!)).toBe(true);
    // the table keeps the final pot, the board and the player's own (now revealed) cards
    expect(text(table, ".pk-pot-label")).toBe("Final pot");
    expect(table.querySelectorAll(".board-cards .playing-card:not(.slot)")).toHaveLength(5);
    expect(table.querySelector(".hole-cards")).toBeTruthy();
  });

  it("the connection warning stays inside the table: the tag is out of the pot row's flow, one line under the controls says why, the full notice is last, and nothing above or among the controls moves", async () => {
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    const table = container.querySelector("#poker-table")!;
    const chrome = container.querySelector("#poker-chrome")!;
    const area = container.querySelector("#poker-action-area")!;
    const field = input(container);
    field.value = "77";
    const chromeBefore = chrome.innerHTML;
    // every control in the action area (everything except the message line), without the disabled flag
    const controls = () => Array.from(area.querySelectorAll(".pk-actionbar > :not(#action-msg)")).map((e) => e.outerHTML.replace(/ disabled=""/g, "")).join("");
    const controlsBefore = controls();
    expect(controlsBefore).toContain('id="amount-input"');
    t.online = false;
    await render();
    const notice = container.querySelector<HTMLElement>("#poker-notice")!;
    expect(notice.hidden).toBe(false);
    expect(table.contains(notice)).toBe(true);
    expect(table.lastElementChild).toBe(notice);
    expect(follows(area, notice)).toBe(true);
    expect(container.querySelector("#poker-info #poker-notice")).toBeNull();
    // the chrome (turn, pot, community cards, your cards) is exactly as it was, plus one small tag that is a direct child of the chrome:
    // not in the pot row, where a long pot on a narrow phone could push it onto a line of its own
    expect(chrome.innerHTML.replace('<span class="pk-stale-tag">Out of date</span>', "")).toBe(chromeBefore);
    const tag = chrome.querySelector(".pk-stale-tag")!;
    expect(tag.parentElement).toBe(chrome);
    expect(container.querySelector(".pk-potrow .pk-stale-tag")).toBeNull();
    // the controls are the same markup, merely disabled; the one-line reminder is the LAST thing in the action area, below them
    expect(controls()).toBe(controlsBefore);
    expect(actions(container).every((b) => b.disabled)).toBe(true);
    const msg = container.querySelector("#action-msg")!;
    expect(msg.textContent).toBe("Actions are paused until the table refreshes.");
    expect(area.querySelector(".pk-actionbar")!.lastElementChild).toBe(msg);
    expect(input(container)).toBe(field);
    expect(field.value).toBe("77");
    // recovery removes all three, again without touching the field
    t.online = true;
    await render();
    expect(container.querySelector<HTMLElement>("#poker-notice")!.hidden).toBe(true);
    expect(container.querySelector(".pk-stale-tag")).toBeNull();
    expect(container.querySelector("#action-msg")!.textContent).toBe("");
    expect(input(container)).toBe(field);
  });

  it("the connection warning also appears inside the table when there are no controls, and on a first load that failed", async () => {
    const t = newTable(waitingState());
    const { container, render } = await mount(t);
    t.online = false;
    await render();
    expect(container.querySelector("#poker-table #poker-notice:not([hidden])")).toBeTruthy();
    const first = newTable(turnState());
    first.getReply = { status: 500, json: { error: "Server error." } };
    const failed = await mount(first);
    expect(failed.container.querySelector("#poker-table #poker-notice:not([hidden])")).toBeTruthy();
    expect(failed.container.querySelector("#poker-table .pk-turn")).toBeNull(); // nothing to show yet
  });

  it("the felt is the green panel only: no green on the page, the root, or the information panel", () => {
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const rules = pokerRules(html);
      // only USES of the green are considered (the tokens are defined on .pk-root); ink/divider/shade are text, hairline and darkening
      const GREEN = /var\(--pk-felt\)|var\(--pk-felt-deep\)|var\(--pk-felt-line\)|radial-gradient/;
      const greenRules = rules.filter((r) => GREEN.test(r.decl));
      expect(greenRules.length).toBeGreaterThan(0);
      for (const r of greenRules) expect(r.selectors, r.decl).toEqual([".pk-root .pk-table"]);
      const rootDecl = rules.find((r) => r.selectors.includes(".pk-root"))!.decl;
      expect(rootDecl).not.toMatch(/background/);
      expect(rules.some((r) => r.selectors.some((x) => /^(body|html|:root)/.test(x)))).toBe(false);
      const info = rules.filter((r) => r.selectors.some((x) => /\.pk-info|\.pk-panel|\.pk-room/.test(x)));
      for (const r of info) expect(r.decl).not.toMatch(GREEN);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 2. Amount entry
// ---------------------------------------------------------------------------------------------------------------------------------

describe("amount entry", () => {
  it.each<[string, number]>([["50", 50], ["0050", 50], ["500", 500], ["1000", 1000]])("accepts the complete whole number %s and sends %i", async (typed, sent) => {
    const { container, calls } = await mount(newTable(turnState()));
    input(container).value = typed;
    container.querySelector<HTMLButtonElement>('[data-action="RAISE"]')!.click();
    await until(() => posts(calls).length === 1, "Raise request");
    expect(posts(calls)[0].body).toMatchObject({ actionType: "RAISE", amount: sent });
  });

  it.each<[string, string]>([
    ["", "Enter a whole number."],
    ["4.5", "Enter a whole number."],
    ["50.0", "Enter a whole number."],
    ["1e2", "Enter a whole number."],
    ["-60", "Enter a whole number."],
    ["49", "The minimum is 50."],
    ["0", "The minimum is 50."],
    ["1001", "The most you can raise to is 1,000 (all-in)."],
    ["9007199254740993", "The most you can raise to is 1,000 (all-in)."],
  ])("refuses %j with a reason, sends nothing, and leaves what was typed alone", async (typed, message) => {
    const { container, calls } = await mount(newTable(turnState()));
    const field = input(container);
    field.value = typed;
    container.querySelector<HTMLButtonElement>('[data-action="RAISE"]')!.click();
    await tick();
    expect(posts(calls)).toHaveLength(0);
    expect(text(container, "#amount-error")).toBe(message);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.value).toBe(typed);
    expect(container.ownerDocument.activeElement).toBe(field);
  });

  it("treats text a number field cannot hold as 'not a number' rather than guessing (parseInt would have read '60abc' as 60)", async () => {
    const { container, calls } = await mount(newTable(turnState()));
    input(container).value = "60abc"; // a number input sanitizes this to ""
    container.querySelector<HTMLButtonElement>('[data-action="RAISE"]')!.click();
    await tick();
    expect(posts(calls)).toHaveLength(0);
    expect(text(container, "#amount-error")).toBe("Enter a whole number.");
  });

  it("Enter in the field validates exactly like the button", async () => {
    const { win, container, calls } = await mount(newTable(turnState()));
    const press = () => input(container).dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    input(container).value = "4.5";
    press();
    await tick();
    expect(posts(calls)).toHaveLength(0);
    input(container).value = "75";
    press();
    await until(() => posts(calls).length === 1, "Enter submit");
    expect(posts(calls)[0].body).toMatchObject({ actionType: "RAISE", amount: 75 });
  });

  it("Bet uses the server's own minimum, and the field starts at it", async () => {
    const { container, calls } = await mount(newTable(turnState(legal({ canCheck: true, canBet: true, minRaiseTo: 10, maxAmount: 980 }))));
    expect(input(container).value).toBe("10");
    expect(input(container).min).toBe("10");
    expect(input(container).max).toBe("980");
    input(container).value = "9";
    container.querySelector<HTMLButtonElement>('[data-action="BET"]')!.click();
    await tick();
    expect(posts(calls)).toHaveLength(0);
    expect(text(container, "#amount-error")).toBe("The minimum is 10.");
  });

  it("explains a valid raise-to amount as a total (and how many more chips it is), and an invalid one by its reason, while typing", async () => {
    const { win, container } = await mount(newTable(turnState()));
    const field = input(container);
    field.value = "120";
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(text(container, "#amount-help")).toContain("Your total bet this round would be 120 (115 more chips).");
    expect(container.querySelector("#amount-error")!.hasAttribute("hidden")).toBe(true);
    field.value = "7";
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(text(container, "#amount-error")).toBe("The minimum is 50.");
    expect(field.value).toBe("7");
  });

  it("the amount error is an alert region, written only when its text changes, and announced afresh when the player submits again", async () => {
    const { win, container } = await mount(newTable(turnState()));
    const err = container.querySelector<HTMLElement>("#amount-error")!;
    expect(err.getAttribute("role")).toBe("alert");
    const field = input(container);
    field.value = "7";
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(err.textContent).toBe("The minimum is 50.");
    const written = err.firstChild;
    field.value = "8"; // the same message again: typing must not rewrite (and so re-announce) it
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(err.firstChild).toBe(written);
    // Enter with the same bad value: the region is cleared, then written again, so it is announced although focus does not move
    field.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(err.textContent).toBe("");
    await new Promise((r) => setTimeout(r, 150));
    expect(err.textContent).toBe("The minimum is 50.");
    expect(err.hidden).toBe(false);
    // a valid value clears and hides it
    field.value = "60";
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(err.hidden).toBe(true);
    expect(err.textContent).toBe("");
  });

  it("the amount field is labelled and described for assistive technology", async () => {
    const { container } = await mount(newTable(turnState()));
    const field = input(container);
    const label = container.querySelector<HTMLLabelElement>(`label[for="${field.id}"]`)!;
    expect(label.textContent).toBe("Raise to");
    expect(field.getAttribute("aria-describedby")).toBe("amount-help amount-error");
    expect(container.querySelector("#amount-help")).toBeTruthy();
    expect(container.querySelector("#amount-error")).toBeTruthy();
    expect(field.getAttribute("inputmode")).toBe("numeric");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 3. Polling: the typed amount survives the real poller
// ---------------------------------------------------------------------------------------------------------------------------------

describe("real polling", () => {
  it("keeps the same field, its value and its focus across many ticks of the shared poller", async () => {
    const { win, container, calls } = await mount(newTable(turnState()));
    const field = input(container);
    field.value = "77";
    field.focus();
    win.eval(SESSION_SYNC_JS); // the real shared polling factory, exactly as /sessionSync.js defines it
    const poller = win.createSessionSync(() => win.PokerParticipant.renderPokerTable(container, SEAT), 15);
    poller.start();
    const before = calls.filter((c) => c.method === "GET").length;
    await until(() => calls.filter((c) => c.method === "GET").length >= before + 4, "four poll ticks");
    poller.stop();
    expect(input(container)).toBe(field);
    expect(field.value).toBe("77");
    expect(win.document.activeElement).toBe(field);
  });

  it("the chrome refreshes while the field is left alone (a new pot appears, the typed value stays)", async () => {
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    input(container).value = "88";
    t.state = turnState(FACING, { pot: 46 });
    await render();
    expect(text(container, ".pk-pot-value")).toBe("46");
    expect(input(container).value).toBe("88");
  });

  it("a different hand with an identical decision starts with a fresh field", async () => {
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    input(container).value = "88";
    const old = input(container);
    t.state = turnState(FACING, { currentHandId: "another-hand" });
    await render();
    expect(input(container)).not.toBe(old);
    expect(input(container).value).toBe("50");
  });

  it("a response that arrives late can never overwrite a newer one", async () => {
    const pending: Array<(r: Reply) => void> = [];
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    t.get = () => new Promise<Reply>((resolve) => pending.push(resolve));
    const first = render();
    const second = render();
    await tick();
    pending[1]({ status: 200, json: turnState(FACING, { pot: 99 }) });
    await second;
    pending[0]({ status: 200, json: turnState(FACING, { pot: 45 }) });
    await first;
    expect(text(container, ".pk-pot-value")).toBe("99");
  });

  it("a response that arrives after the page left the table draws nothing", async () => {
    const pending: Array<(r: Reply) => void> = [];
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    t.get = () => new Promise<Reply>((resolve) => pending.push(resolve));
    const late = render();
    container.innerHTML = ""; // the page clears the container (e.g. "Join a different room") while the request is in flight
    pending[0]({ status: 200, json: turnState() });
    await late;
    expect(container.innerHTML).toBe("");
  });

  it.each<[string, Reply]>([["accepted", { status: 200, json: {} }], ["refused", { status: 409, json: { error: "It is not your turn." } }]])("an action answered after the page left the table (%s) draws nothing and asks for nothing", async (_label, reply) => {
    const r = await leaveWhileActionInFlight(POKER_JS, reply, false);
    expect(r.container.innerHTML).toBe("");
    expect(r.getsAfter).toBe(r.getsBefore);
  });

  it("an action answered after the page moved on to another table leaves that table alone", async () => {
    const r = await leaveWhileActionInFlight(POKER_JS, { status: 200, json: {} }, true);
    expect(r.getsAfter).toBe(r.getsBefore); // the late answer fetched nothing
    expect(actions(r.container).every((b) => !b.disabled)).toBe(true);
    expect(text(r.container, "#action-msg")).toBe("");
    expect(hierarchyProblems(r.container)).toEqual([]);
  });
});

/** Tap Call, hold the POST, clear the container (the page leaves the table), then let the POST answer. */
async function leaveWhileActionInFlight(source: string, reply: Reply, rejoin: boolean) {
  const t = newTable(turnState());
  const { win, container, calls } = await mountWith(source, t);
  let release!: (r: Reply) => void;
  t.post = () => new Promise<Reply>((resolve) => { release = resolve; });
  container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click();
  await tick();
  expect(posts(calls)).toHaveLength(1);
  container.innerHTML = ""; // "Join a different room" while the action is in flight
  if (rejoin) await win.PokerParticipant.renderPokerTable(container, SEAT); // and a table is rendered again before the answer arrives
  const getsBefore = calls.filter((c) => c.method === "GET").length;
  release(reply);
  await tick();
  await tick();
  return { container, getsBefore, getsAfter: calls.filter((c) => c.method === "GET").length };
}

/** Press Enter twice in the amount field while the first request is still pending; how many requests went out? */
async function postsAfterTwoEnters(source: string) {
  const t = newTable(turnState());
  const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: quiet() });
  windows.push(dom.window);
  const win = dom.window as any;
  const calls = installFetch(win, t);
  win.eval(source);
  const container = win.document.getElementById("c") as HTMLElement;
  await win.PokerParticipant.renderPokerTable(container, SEAT);
  let release!: (r: Reply) => void;
  t.post = () => new Promise<Reply>((resolve) => { release = resolve; });
  input(container).value = "75";
  const press = () => input(container).dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  press();
  await tick();
  press();
  press();
  await tick();
  const count = posts(calls).length;
  release({ status: 200, json: {} });
  await tick();
  return { count };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 4. A failed poll: the table and the input stay, actions are blocked, nothing is replayed, and recovery is safe
// ---------------------------------------------------------------------------------------------------------------------------------

describe("poll failure", () => {
  it("keeps the table and the typed amount, labels it as out of date, and blocks every consequential action", async () => {
    const t = newTable(turnState());
    const { win, container, calls, render } = await mount(t);
    const field = input(container);
    field.value = "77";
    t.online = false;
    await render();

    expect(text(container, ".pk-pot-value")).toBe("45"); // the last table is still on screen
    expect(input(container)).toBe(field);
    expect(field.value).toBe("77");
    const notice = container.querySelector<HTMLElement>("#poker-notice")!;
    expect(notice.hidden).toBe(false);
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toContain("This table may be out of date");
    expect(notice.textContent).toMatch(/as of \d/);
    expect(notice.textContent).toContain("Actions are paused");
    expect(actions(container).every((b) => b.disabled)).toBe(true);
    expect(text(container, ".pk-stale-tag")).toBe("Out of date");

    // clicking a disabled button, or pressing Enter in the field, makes no request
    actions(container).forEach((b) => b.click());
    input(container).dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await tick();
    expect(posts(calls)).toHaveLength(0);
    expect(text(container, "#action-msg")).toBe("Actions are paused until the table refreshes.");
  });

  it("never replays anything by itself, and recovers on the next successful poll with the same field and value", async () => {
    const t = newTable(turnState());
    const { container, calls, render } = await mount(t);
    const field = input(container);
    field.value = "77";
    t.online = false;
    await render();
    await render();
    expect(posts(calls)).toHaveLength(0);

    t.online = true;
    await render();
    expect(posts(calls)).toHaveLength(0);
    expect(container.querySelector<HTMLElement>("#poker-notice")!.hidden).toBe(true);
    expect(container.querySelector("#poker-notice")!.textContent).toBe("");
    expect(actions(container).every((b) => !b.disabled)).toBe(true);
    expect(container.querySelector(".pk-stale-tag")).toBeNull();
    expect(input(container)).toBe(field);
    expect(field.value).toBe("77");

    container.querySelector<HTMLButtonElement>('[data-action="RAISE"]')!.click();
    await until(() => posts(calls).length === 1, "Raise after recovery");
    expect(posts(calls)[0].body).toMatchObject({ actionType: "RAISE", amount: 77 });
  });

  it("if the decision changed while the connection was down, recovery rebuilds the actions for the new decision", async () => {
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    input(container).value = "77";
    t.online = false;
    await render();
    t.online = true;
    t.state = waitingState();
    await render();
    expect(container.querySelector("#poker-action-area")!.innerHTML).toBe("");
    expect(container.querySelector<HTMLElement>("#poker-notice")!.hidden).toBe(true);
  });

  describe("the reminder line under the controls", () => {
    const PAUSED = "Actions are paused until the table refreshes.";
    const msg = (container: Element) => text(container, "#action-msg");

    it("appears while the table is out of date, and is taken back when it refreshes", async () => {
      const t = newTable(turnState());
      const { container, render } = await mount(t);
      expect(msg(container)).toBe("");
      t.online = false;
      await render();
      expect(msg(container)).toBe(PAUSED);
      expect(container.querySelector("#action-msg")!.className).toBe("msg error");
      await render();
      expect(msg(container)).toBe(PAUSED);
      t.online = true;
      await render();
      expect(msg(container)).toBe("");
      expect(container.querySelector("#action-msg")!.className).toBe("msg");
    });

    it("never replaces the failure message of an earlier action (not by the poll, not by a press of Enter), and does not take that message back either", async () => {
      const t = newTable(turnState());
      const { win, container, calls, render } = await mount(t);
      t.post = async () => ({ status: 409, json: { error: "It is not your turn." } });
      container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click();
      await until(() => msg(container) === "It is not your turn.", "the refusal");
      t.online = false;
      await render();
      expect(msg(container)).toBe("It is not your turn.");
      input(container).dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await tick();
      expect(msg(container)).toBe("It is not your turn."); // Enter while out of date sends nothing and keeps the earlier message
      expect(posts(calls)).toHaveLength(1);
      t.online = true;
      await render();
      expect(msg(container)).toBe("It is not your turn.");
    });

    it("pressing Enter while out of date sends nothing and leaves the reminder in place, which recovery then takes back", async () => {
      const t = newTable(turnState());
      const { win, container, calls, render } = await mount(t);
      t.online = false;
      await render();
      input(container).dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await tick();
      expect(posts(calls)).toHaveLength(0);
      expect(msg(container)).toBe("Actions are paused until the table refreshes.");
      t.online = true;
      await render();
      expect(msg(container)).toBe("");
    });

    it("an accepted action whose refresh then fails no longer says 'Sending…': it says the table is out of date, and clears when it refreshes", async () => {
      const t = newTable(turnState());
      const { container, calls, render } = await mount(t);
      t.post = async () => {
        t.get = () => Promise.reject(new TypeError("offline")); // the connection drops right after the action was accepted
        return { status: 200, json: { pokerHandId: HAND_ID, alreadyApplied: false } };
      };
      container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click();
      await until(() => msg(container) === PAUSED, "the out-of-date line");
      expect(text(container, "#action-msg")).not.toContain("Sending");
      expect(actions(container).every((b) => b.disabled)).toBe(true);
      expect(posts(calls)).toHaveLength(1);
      t.get = undefined;
      await render();
      expect(msg(container)).toBe("");
      expect(actions(container).every((b) => !b.disabled)).toBe(true);
    });

    it("an accepted action whose refresh succeeds with the same decision on screen no longer says 'Sending…'", async () => {
      const t = newTable(turnState());
      const { container, calls } = await mount(t);
      container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click();
      await until(() => posts(calls).length === 1 && !actions(container)[0].disabled, "the action to finish");
      expect(msg(container)).toBe("");
    });

    it("an answer to an earlier action does not release the in-flight lock of an action on a newer table in the same container", async () => {
      const run = async (source: string) => {
        const t = newTable(turnState());
        const { win, container, calls } = await mountWith(source, t);
        const release: Array<(r: Reply) => void> = [];
        t.post = () => new Promise<Reply>((resolve) => release.push(resolve));
        container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click(); // action A, held
        await tick();
        container.innerHTML = ""; // the page leaves the table...
        await win.PokerParticipant.renderPokerTable(container, SEAT); // ...and a table is rendered again
        container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click(); // action B on the new table, held
        await tick();
        expect(posts(calls)).toHaveLength(2);
        release[0]({ status: 200, json: {} }); // A is answered late
        await tick();
        await tick();
        // B is still in flight, so Enter in the amount field (which bypasses the disabled buttons) must send nothing more
        input(container).dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await tick();
        return { postsSent: posts(calls).length };
      };
      expect(await run(POKER_JS)).toEqual({ postsSent: 2 });
      const releasing = unsafeCopy(POKER_JS, "if (!container.contains(actionAreaEl)) return;", "if (!container.contains(actionAreaEl)) { ctx.busy = false; return; }");
      expect((await run(releasing)).postsSent).toBe(3);
    });

    it("the single-tag guard: repeated failed polls leave exactly one 'Out of date' tag", async () => {
      const count = async (source: string) => {
        const t = newTable(turnState());
        const { win, container } = await mountWith(source, t);
        t.online = false;
        for (let i = 0; i < 3; i++) await win.PokerParticipant.renderPokerTable(container, SEAT);
        return container.querySelectorAll(".pk-stale-tag").length;
      };
      expect(await count(POKER_JS)).toBe(1);
      expect(await count(unsafeCopy(POKER_JS, 'if (!chrome.querySelector(".pk-stale-tag")) {', "if (true) {"))).toBe(3);
    });

    it("without the guard on the answer, an action answered after leaving the table redraws it (the check above is what catches that)", async () => {
      const unsafe = unsafeCopy(POKER_JS, "if (!container.contains(actionAreaEl)) return;", "if (false) return;");
      const r = await leaveWhileActionInFlight(unsafe, { status: 200, json: {} }, false);
      expect(r.getsAfter).toBeGreaterThan(r.getsBefore);
      expect(r.container.innerHTML).not.toBe("");
    });
  });

  it.each<[number, string]>([[403, "Not a member of this table."], [404, "Table not found."], [500, "Server error."]])("an HTTP %i is handled the same way, and the server's message is shown as text", async (status, error) => {
    const t = newTable(turnState());
    const { container, render } = await mount(t);
    t.getReply = { status, json: { error } };
    await render();
    expect(text(container, ".pk-pot-value")).toBe("45");
    expect(actions(container).every((b) => b.disabled)).toBe(true);
    expect(container.querySelector("#poker-notice")!.textContent).toContain(`The server said: ${error}`);
  });

  it("a first load that fails shows why, with nothing else to preserve", async () => {
    const t = newTable(turnState());
    t.getReply = { status: 404, json: { error: "Table not found." } };
    const { container } = await mount(t);
    expect(container.querySelector<HTMLElement>("#poker-notice")!.hidden).toBe(false);
    expect(text(container, "#poker-notice")).toContain("Couldn't load the table.");
    expect(text(container, "#poker-notice")).toContain("Table not found.");
    expect(container.querySelector("#poker-chrome")!.innerHTML).toBe("");
  });

  it("an action in flight blocks a second tap; a failed action re-enables the buttons and says why", async () => {
    const t = newTable(turnState());
    const { container, calls } = await mount(t);
    let release!: (r: Reply) => void;
    t.post = () => new Promise<Reply>((resolve) => { release = resolve; });
    const call = container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!;
    call.click();
    await tick();
    expect(actions(container).every((b) => b.disabled)).toBe(true);
    call.click();
    container.querySelector<HTMLButtonElement>('[data-action="FOLD"]')!.click();
    await tick();
    expect(posts(calls)).toHaveLength(1);
    release({ status: 409, json: { error: "It is not your turn." } });
    await until(() => !actions(container)[0].disabled, "buttons re-enabled");
    expect(text(container, "#action-msg")).toBe("It is not your turn.");
  });

  it("pressing Enter again while an action is in flight sends nothing more", async () => {
    expect((await postsAfterTwoEnters(POKER_JS)).count).toBe(1);
  });

  it("a request that never reached the server says the action may not have arrived (and is not retried)", async () => {
    const t = newTable(turnState());
    const { container, calls } = await mount(t);
    t.post = () => Promise.reject(new TypeError("offline"));
    container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click();
    await until(() => text(container, "#action-msg").includes("may not have been received"), "offline action message");
    expect(posts(calls)).toHaveLength(1);
    expect(actions(container).every((b) => !b.disabled)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 5. What is shown, in each state
// ---------------------------------------------------------------------------------------------------------------------------------

describe("table content", () => {
  it("keeps the community cards and the player's private cards in separate, labelled areas", async () => {
    const { container } = await mount(newTable(turnState(FACING, { street: "FLOP", board: ["AS", "KD", "7C"] })));
    const board = container.querySelector<HTMLElement>('.board-cards')!;
    const hand = container.querySelector<HTMLElement>('[aria-label="Your cards"]')!;
    expect(board.getAttribute("aria-label")).toBe("Community cards: Ace of spades, King of diamonds, Seven of clubs");
    expect(board.querySelectorAll(".playing-card:not(.slot)")).toHaveLength(3);
    expect(board.querySelectorAll(".playing-card.slot")).toHaveLength(2);
    expect(Array.from(hand.querySelectorAll("[aria-label]")).map((e) => e.getAttribute("aria-label"))).toEqual(["Ace of hearts", "Queen of hearts"]);
    expect(hand.contains(board)).toBe(false);
    expect(board.contains(hand)).toBe(false);
    expect(allText(container)).toContain("Only you can see these");
    expect(text(container, ".pk-board-label")).toBe("Community cards 3 of 5");
  });

  it("suits are written as symbols (not colour alone) and a Ten reads as 10", async () => {
    const { container } = await mount(newTable(turnState(FACING, { myHoleCards: ["TD", "2C"], street: "FLOP", board: ["TS", "3H", "JC"] })));
    expect(Array.from(container.querySelectorAll(".pk-hand .playing-card")).map((c) => c.textContent)).toEqual(["10♦", "2♣"]);
    expect(Array.from(container.querySelectorAll(".board-cards .playing-card:not(.slot)")).map((c) => c.textContent)).toEqual(["10♠", "3♥", "J♣"]);
    expect(container.querySelector(".pk-hand .playing-card")!.classList.contains("red")).toBe(true);
  });

  it.each<[string, string, string[]]>([
    ["PRE_FLOP", "Pre-flop", []],
    ["FLOP", "Flop", ["AS", "KD", "7C"]],
    ["TURN", "Turn", ["AS", "KD", "7C", "2H"]],
    ["RIVER", "River", FULL_BOARD],
  ])("shows %s as a plain label with the matching number of board cards", async (street, label, board) => {
    const { container } = await mount(newTable(waitingState(["Maya", "Sam", "Alex"], { street, board })));
    expect(text(container, ".pk-street")).toBe(label);
    expect(text(container, ".pk-board-label")).toBe(`Community cards ${board.length} of 5`);
  });

  it("whose turn it is: yours (stated in text at the top and in the action panel), someone's, folded, all-in, mid-hand joiner", async () => {
    const mine = await mount(newTable(turnState()));
    expect(text(mine.container, ".pk-turn")).toBe("Your turn");
    expect(mine.container.querySelector(".pk-turn")!.classList.contains("is-mine")).toBe(true);
    expect(text(mine.container, ".pk-actionbar .street-label")).toBe("Choose an action");
    expect(text(mine.container, "#poker-live")).toBe("Your turn");
    expect(text(mine.container, ".seat-row.is-turn .seat-badge.turn")).toBe("Acting");

    const waiting = await mount(newTable(waitingState()));
    expect(text(waiting.container, ".pk-turn")).toBe("Waiting for Sam to act");
    expect(text(waiting.container, ".seat-row.is-turn .seat-name")).toBe("Sam");
    expect(waiting.container.querySelector("#poker-action-area")!.innerHTML).toBe("");

    const folded = await mount(newTable(waitingState(["Maya", "Sam", "Alex"], { seats: [seat(0, "Maya", { folded: true, committedThisHand: 20 }), seat(1, "Sam", { isCurrentActor: true }), seat(2, "Alex")] })));
    expect(text(folded.container, ".pk-turn")).toBe("You folded. Waiting for Sam to act");
    expect(text(folded.container, ".pk-hand .seat-badge")).toBe("Folded");

    const allIn = await mount(newTable(waitingState(["Maya", "Sam", "Alex"], { seats: [seat(0, "Maya", { allIn: true, committedThisHand: 1000 }), seat(1, "Sam", { isCurrentActor: true }), seat(2, "Alex")] })));
    expect(text(allIn.container, ".pk-turn")).toBe("You're all-in. Waiting for Sam to act");

    const joiner = await mount(newTable(waitingState(["Maya", "Sam", "Alex"], { myHoleCards: null, seats: [seat(0, "Maya", { inCurrentHand: false }), seat(1, "Sam", { isCurrentActor: true }), seat(2, "Alex")] })));
    expect(text(joiner.container, ".pk-turn")).toBe("You'll join the next hand.");
    expect(joiner.container.querySelector(".pk-hand")).toBeNull();
    expect(text(joiner.container, ".seat-row.is-me .seat-badge.wait")).toBe("Joins next hand");
  });

  it("at SHOWDOWN there is no acting-player instruction and no Acting badge, even if a stale actor flag is present", async () => {
    const seats = [seat(0, "Maya", { committedThisHand: 120 }), seat(1, "Sam", { isCurrentActor: true, committedThisHand: 120 }), seat(2, "Alex", { committedThisHand: 120 })];
    const { container } = await mount(newTable(state({ street: "SHOWDOWN", board: FULL_BOARD, pot: 360, seats })));
    const t = allText(container);
    expect(text(container, ".pk-turn")).toBe("Showdown. Waiting for the result.");
    expect(t).not.toMatch(/Waiting for Sam/);
    expect(t).not.toContain("Acting");
    expect(container.querySelector(".seat-row.is-turn")).toBeNull();
    expect(container.querySelector("#poker-action-area")!.innerHTML).toBe("");
  });

  it("when no hand is in progress there is no pot or board, just the wait message", async () => {
    const seats = [seat(0, "Maya"), seat(1, "Sam")];
    const { container } = await mount(newTable(state({ currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, seats })));
    expect(text(container, ".pk-turn")).toBe("Waiting for the host to deal.");
    expect(container.querySelector("#poker-table")).toBeTruthy(); // the green table is always there, here with only its turn line
    expect(container.querySelector(".pk-potrow")).toBeNull();
    expect(container.querySelector(".board-cards")).toBeNull();
    expect(text(container, ".pk-street")).toBe("No hand in progress");
    expect(Array.from(container.querySelectorAll(".seat-row")).map((r) => text(r, ".pk-seat-chips"))).toEqual(["1,000 chips", "1,000 chips"]);
  });

  it("chips left: stack minus what is committed while the hand is live; the settled stack once it is finished", async () => {
    const live = await mount(newTable(turnState()));
    expect(Array.from(live.container.querySelectorAll(".seat-row")).map((r) => text(r, ".pk-seat-chips"))).toEqual([
      "995 chips left 5 in the pot", "990 chips left 10 in the pot", "970 chips left 30 in the pot", "1,000 chips left",
    ]);
    const done = await mount(newTable(showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS)));
    expect(Array.from(done.container.querySelectorAll(".seat-row")).map((r) => text(r, ".pk-seat-chips"))).toEqual(["900 chips", "900 chips", "900 chips", "900 chips"]);
  });

  it("labels the pot as live while the hand is in progress and as final, already paid out, once it is finished", async () => {
    const live = await mount(newTable(turnState()));
    expect(text(live.container, ".pk-pot-label")).toBe("Pot");
    expect(text(live.container, ".pk-pot-value")).toBe("45");
    expect(live.container.querySelector(".pk-pot-note")).toBeNull();
    const done = await mount(newTable(showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS)));
    expect(text(done.container, ".pk-pot-label")).toBe("Final pot");
    expect(text(done.container, ".pk-pot-note")).toBe("All the chips bet this hand, already paid out.");
  });

  it("groups large chip counts for reading, and shows them in full", async () => {
    const seats = [seat(0, "Maya", { stack: 1250000, isCurrentActor: false }), seat(1, "Sam", { isCurrentActor: true, stack: 1250000 })];
    const { container } = await mount(newTable(state({ pot: 2500000, seats })));
    expect(text(container, ".pk-pot-value")).toBe("2,500,000");
    expect(text(container, ".seat-row", )).toContain("1,250,000");
  });

  it("a closed table shows the end message and the last result, and offers no private cards or actions", async () => {
    const { container } = await mount(newTable(showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS, undefined, { closedAt: "2026-11-05T21:10:00.000Z" })));
    expect(text(container, ".pk-turn")).toBe("This table has ended. Thanks for playing.");
    expect(text(container, ".pk-street")).toBe("Table ended");
    expect(container.querySelector(".pk-hand")).toBeNull();
    expect(container.querySelector("#poker-action-area")!.innerHTML).toBe("");
    expect(container.querySelector(".poker-result-card")).toBeTruthy();
    expect(allText(container)).not.toMatch(/host deals|waiting for the host/i);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 6. Results, from the evidence in the read model
// ---------------------------------------------------------------------------------------------------------------------------------

describe("hand results", () => {
  const NAMES = ["Maya", "Sam", "Alex", "Jordan"];
  const rows = (container: Element) => Array.from(container.querySelectorAll(".poker-result-row")).map((r) => r.textContent!.replace(/\s+/g, " ").trim());
  const CAPTION = 'Payout is the number of chips a player received this hand. "Put in" is the chips that player bet.';

  it("a showdown where the viewer received nothing: a neutral headline, who won, each hand, and each player's own gross payout and stake", async () => {
    const hands: Record<string, Hand> = {
      "0": { cards: ["AH", "QH"], rankName: "Pair", descr: "Pair, A's" },
      "1": { cards: ["KH", "KC"], rankName: "Three of a Kind", descr: "Three of a Kind, K's" },
      "2": { cards: ["7D", "7H"], rankName: "Three of a Kind", descr: "Three of a Kind, 7's" },
    };
    const { container } = await mount(newTable(showdownState(NAMES, SAM_WINS, hands)));
    expect(text(container, ".pk-result-headline")).toBe("Hand complete");
    expect(text(container, ".pk-result-detail")).toBe("You received no chips this hand.");
    expect(rows(container)).toEqual([
      "You lost — Pair, A'sA♥Q♥",
      "Sam won — Three of a Kind, K'sK♥K♣Payout 380 chips · put in 120",
      "Alex lost — Three of a Kind, 7's7♦7♥",
    ]);
    expect(allText(container)).toContain(CAPTION);
    expect(container.querySelector(".poker-result-card")!.classList.contains("poker-result-win")).toBe(false);
  });

  it("a showdown the viewer won: the neutral headline, the viewer's own payout and stake, and an explicit 'won' on the viewer's own line", async () => {
    const { container } = await mount(newTable(showdownState(NAMES, [[{ seat: 0, amount: 80 }], [{ seat: 0, amount: 300 }]])));
    expect(text(container, ".pk-result-headline")).toBe("Hand complete");
    expect(text(container, ".pk-result-detail")).toBe("Your payout: 380 chips (you put in 120)");
    expect(rows(container)[0]).toBe("You won — Pair, A'sA♥K♥Payout 380 chips · put in 120");
    expect(container.querySelector(".poker-result-card")!.classList.contains("poker-result-win")).toBe(true);
  });

  it("a tied pot is 'shared', with each player's own payout and never one player's total", async () => {
    const split = [[{ seat: 0, amount: 40 }, { seat: 1, amount: 40 }], [{ seat: 0, amount: 150 }, { seat: 1, amount: 150 }]];
    const { container } = await mount(newTable(showdownState(NAMES, split)));
    const t = rows(container).join(" | ");
    expect(text(container, ".pk-result-headline")).toBe("Hand complete");
    expect(t).toContain("You shared the pot — Pair, A'sA♥K♥Payout 190 chips · put in 120");
    expect(t).toContain("Sam shared the pot — Pair, A'sA♥K♥Payout 190 chips · put in 120");
    expect(t).not.toMatch(/(You|Sam) won —/);
    expect(t).toContain("Alex lost");
    expect(text(container, ".pk-result-detail")).toBe("Your payout: 190 chips (you put in 120)");
    expect(allText(container.querySelector(".poker-result-card")!)).not.toContain("380");
  });

  it("chips received only from a part of the pot nobody else could take are a payout: neither a win nor a loss", async () => {
    // seat 0 bet 300, seat 1 called all-in for 100: seat 1 wins the pots both could contest (60 + 160); seat 0 is paid the 200 only it could take.
    const hands: Record<string, Hand> = { "0": { cards: ["AH", "QH"], rankName: "Pair", descr: "Pair, A's" }, "1": { cards: ["KH", "KC"], rankName: "Two Pair", descr: "Two Pair, K's & 7's" } };
    const seats = [seat(0, "Maya", { stack: 900, committedThisHand: 300 }), seat(1, "Sam", { stack: 1120, committedThisHand: 100 }), seat(2, "Alex", { isDealer: true, folded: true, stack: 980, committedThisHand: 20 })];
    const handResult = {
      pokerHandId: HAND_ID, board: FULL_BOARD, completedAt: "x", showdownHands: hands,
      pots: [
        { amount: 60, eligibleSeatNumbers: [0, 1], payouts: [{ seatNumber: 1, amount: 60 }] },
        { amount: 160, eligibleSeatNumbers: [0, 1], payouts: [{ seatNumber: 1, amount: 160 }] },
        { amount: 200, eligibleSeatNumbers: [0], payouts: [{ seatNumber: 0, amount: 200 }] },
      ],
    };
    const { container } = await mount(newTable(state({ street: "COMPLETE", board: FULL_BOARD, pot: 420, seats, handResult })));
    expect(text(container, ".pk-result-headline")).toBe("Hand complete");
    expect(text(container, ".pk-result-detail")).toBe("Your payout: 200 chips (you put in 300)");
    const t = rows(container);
    expect(t[0]).toBe("You showed — Pair, A'sA♥Q♥Payout 200 chips · put in 300");
    expect(container.querySelector(".poker-result-card")!.classList.contains("poker-result-win")).toBe(false);
    expect(t[1]).toBe("Sam won — Two Pair, K's & 7'sK♥K♣Payout 220 chips · put in 100");
    expect(allText(container)).not.toMatch(/side pot/i);
  });

  it("older hands without a hand description fall back to the hand category", async () => {
    const hands: Record<string, Hand> = { "0": { cards: ["AH", "QH"], rankName: "Pair" }, "1": { cards: ["KH", "KC"], rankName: "Flush" }, "2": { cards: ["7D", "7H"], rankName: "Pair" } };
    const { container } = await mount(newTable(showdownState(NAMES, SAM_WINS, hands)));
    expect(rows(container)[1]).toContain("Sam won — Flush");
  });

  it("flush descriptions embedding an internal card token are reformatted", async () => {
    const hands: Record<string, Hand> = { "0": { cards: ["AH", "QH"], rankName: "Flush", descr: "Flush, Kh High" }, "1": { cards: ["KH", "KC"], rankName: "Pair", descr: "Pair, K's" }, "2": { cards: ["7D", "7H"], rankName: "Pair", descr: "Pair, 7's" } };
    const { container } = await mount(newTable(showdownState(NAMES, [[{ seat: 0, amount: 80 }], [{ seat: 0, amount: 300 }]], hands)));
    expect(rows(container)[0]).toContain("You won — Flush, King High");
  });

  it("no showdown: names the winner only when the evidence is unambiguous, and says 'everyone else in the hand folded'", async () => {
    const me = await mount(newTable(foldWinState(NAMES, 0)));
    expect(text(me.container, ".pk-result-headline")).toBe("You won — everyone else in the hand folded");
    expect(text(me.container, ".pk-result-detail")).toBe("Your payout: 320 chips (you put in 140)");
    expect(me.container.querySelectorAll(".poker-result-row")).toHaveLength(0); // the headline already says it; no second line

    const other = await mount(newTable(foldWinState(NAMES, 1)));
    expect(text(other.container, ".pk-result-headline")).toBe("Sam won — everyone else in the hand folded");
    expect(rows(other.container)).toEqual(["Sam received 320 chips (put in 140)"]);
    expect(text(other.container, ".pk-result-sub")).toBe("Hand 4 · Ended without a showdown");
  });

  it("does not name a fold winner when payouts go to several seats, when the payee is marked folded, when others were eligible, or when another dealt-in seat did not fold", async () => {
    const several = foldWinState(NAMES, 0) as any;
    several.handResult.pots[1].payouts = [{ seatNumber: 1, amount: 240 }];
    several.handResult.pots[1].eligibleSeatNumbers = [1];
    const a = await mount(newTable(several));
    expect(text(a.container, ".pk-result-headline")).toBe("Hand complete");
    expect(rows(a.container)).toEqual(["You received 80 chips (put in 140)", "Sam received 240 chips (put in 140)"]);

    const folded = foldWinState(NAMES, 1) as any;
    folded.seats[1].folded = true;
    expect(text((await mount(newTable(folded))).container, ".pk-result-headline")).toBe("Hand complete");

    const contested = foldWinState(NAMES, 1) as any;
    contested.handResult.pots[0].eligibleSeatNumbers = [1, 2];
    expect(text((await mount(newTable(contested))).container, ".pk-result-headline")).toBe("Hand complete");

    // another seat that was dealt in is not marked folded, so "everyone else in the hand folded" cannot be said
    const unfolded = foldWinState(NAMES, 1) as any;
    unfolded.seats[2].folded = false;
    expect(text((await mount(newTable(unfolded))).container, ".pk-result-headline")).toBe("Hand complete");
  });

  it("a player who joined mid-hand never folded, and the sentence says 'in the hand' so it stays true for them", async () => {
    const s = foldWinState(NAMES, 1) as any;
    s.seats.push(seat(4, "Casey", { inCurrentHand: false, folded: false, stack: 1000 }));
    const { container } = await mount(newTable(s));
    expect(text(container, ".pk-result-headline")).toBe("Sam won — everyone else in the hand folded");
    expect(text(container, ".pk-result-headline")).not.toMatch(/everyone else folded/);
  });

  it("another player who chose the display name 'You' cannot be read as the viewer", async () => {
    const fold = await mount(newTable(foldWinState(["Maya", "You", "Alex", "Jordan"], 1)));
    expect(text(fold.container, ".pk-result-headline")).toBe("You (another player) won — everyone else in the hand folded");
    expect(rows(fold.container)).toEqual(["You (another player) received 320 chips (put in 140)"]);
    const show = await mount(newTable(showdownState(["Maya", "YOU", "Alex", "Jordan"], SAM_WINS)));
    expect(Array.from(show.container.querySelectorAll(".pk-reveal-line")).map((e) => e.textContent)).toEqual([
      "You lost — Pair, A's",
      "YOU (another player) won — Pair, A's",
      "Alex lost — Pair, A's",
    ]);
    // the viewer's own name is untouched
    const mine = await mount(newTable(foldWinState(["You", "Sam", "Alex", "Jordan"], 0)));
    expect(text(mine.container, ".pk-result-headline")).toBe("You won — everyone else in the hand folded");
  });

  it("a player who was not dealt in sees only that the hand is complete", async () => {
    const s = showdownState(NAMES, SAM_WINS) as any;
    s.seats[0].inCurrentHand = false;
    s.myHoleCards = null;
    const { container } = await mount(newTable(s));
    expect(text(container, ".pk-result-headline")).toBe("Hand complete");
    expect(text(container, ".pk-result-detail")).toBe("");
  });

  it("never presents a payout as profit", async () => {
    const { container } = await mount(newTable(showdownState(NAMES, SAM_WINS)));
    const t = allText(container).toLowerCase();
    expect(t).not.toContain("profit");
    expect(t).not.toMatch(/\+\d/);
    expect(t).not.toMatch(/net |gain|winnings/);
  });

  describe("wording never claims more than the result record supports", () => {
    const scenarios: Array<[string, Pot[]]> = [
      ["the viewer received nothing", [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 1, amount: 300 }] }]],
      ["the viewer took the pot", [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 0, amount: 300 }] }]],
      ["a split pot", [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 0, amount: 150 }, { seatNumber: 1, amount: 150 }] }]],
      ["the viewer was handed chips back", uncalledPots(0, 1)],
    ];
    it.each(scenarios)("every showdown has the same neutral headline, whatever happened: %s", async (_label, pots) => {
      const { container } = await mount(newTable(resultState(pots)));
      expect(text(container, ".pk-result-headline")).toBe("Hand complete");
      expect(text(container, ".pk-result-detail")).toMatch(/^(Your payout: [\d,]+ chips \(you put in [\d,]+\)|You received no chips this hand\.)$/);
    });

    it("a player who only received chips from a part of the pot nobody else could take is neither a winner nor a loser", async () => {
      const mine = await mount(newTable(resultState(uncalledPots(0, 1))));
      expect(verbsByName(mine.container)).toEqual({ You: "showed", Sam: "won", Alex: "lost" });
      expect(text(mine.container, ".pk-result-detail")).toBe("Your payout: 200 chips (you put in 100)");
      expect(container0(mine.container).classList.contains("poker-result-win")).toBe(false);

      // the same, seen from another seat's line
      const other = await mount(newTable(resultState(uncalledPots(1, 0))));
      expect(verbsByName(other.container)).toEqual({ You: "won", Sam: "showed", Alex: "lost" });
      expect(rows(other.container)[1]).toBe("Sam showed — Two Pair, K's & 7'sK♥K♣Payout 200 chips · put in 100");
      expect(allText(other.container)).not.toMatch(/Sam (won|lost) —/);
    });

    it("a pot only one seat was eligible for is not a win, however large (seats that received nothing keep the original 'lost' rule)", async () => {
      const { container } = await mount(newTable(resultState([{ amount: 300, eligibleSeatNumbers: [1], payouts: [{ seatNumber: 1, amount: 300 }] }])));
      expect(verbsByName(container)).toEqual({ You: "lost", Sam: "showed", Alex: "lost" });
    });

    it("the gold row marker follows 'won' and 'shared the pot' only, never a player who merely received chips", async () => {
      const gold = (container: Element) => Array.from(container.querySelectorAll(".poker-result-row.pk-winner .pk-reveal-line")).map((e) => (e.textContent ?? "").split(" — ")[0]);
      expect(gold((await mount(newTable(resultState(uncalledPots(0, 1))))).container)).toEqual(["Sam won"]);
      expect(gold((await mount(newTable(resultState([{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 0, amount: 150 }, { seatNumber: 1, amount: 150 }] }])))).container)).toEqual(["You shared the pot", "Sam shared the pot"]);
      expect(gold((await mount(newTable(resultState([{ amount: 300, eligibleSeatNumbers: [1], payouts: [{ seatNumber: 1, amount: 300 }] }])))).container)).toEqual([]);
      expect(gold((await mount(newTable(resultState([{ amount: 300, payouts: [{ seatNumber: 1, amount: 300 }] }])))).container)).toEqual([]);
    });

    it("a record that cannot be read for who could contest what names nobody a winner or a loser", async () => {
      const noEligibility = await mount(newTable(resultState([{ amount: 300, payouts: [{ seatNumber: 1, amount: 300 }] }])));
      expect(verbsByName(noEligibility.container)).toEqual({ You: "showed", Sam: "showed", Alex: "showed" });
      expect(text(noEligibility.container, ".pk-result-headline")).toBe("Hand complete");
      expect(noEligibility.container.querySelector(".poker-result-card")!.classList.contains("poker-result-win")).toBe(false);
      expect(text(noEligibility.container, ".pk-result-detail")).toBe("");
      expect(rows(noEligibility.container)[1]).toContain("Payout 300 chips");

      // no pots at all: zero payouts here would be missing data, not a result
      const noPots = await mount(newTable(resultState([])));
      expect(verbsByName(noPots.container)).toEqual({ You: "showed", Sam: "showed", Alex: "showed" });
      expect(allText(noPots.container.querySelector(".poker-result-card")!)).not.toMatch(/received no chips|\blost\b|\bwon\b/);

      // a pot without a payout list
      const badPot = await mount(newTable(resultState([{ amount: 300, eligibleSeatNumbers: [0, 1, 2] } as any])));
      expect(verbsByName(badPot.container)).toEqual({ You: "showed", Sam: "showed", Alex: "showed" });

      // payouts that are not positive whole amounts, or do not add up to their pot
      for (const pots of [
        [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 1, amount: 200 }] }],
        [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 1, amount: 350 }, { seatNumber: 0, amount: -50 }] }],
        [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 1, amount: "300" }] }],
      ] as Pot[][]) {
        const { container } = await mount(newTable(resultState(pots)));
        expect(verbsByName(container)).toEqual({ You: "showed", Sam: "showed", Alex: "showed" });
      }
    });

    it("a player who lost the only comparison among all contenders but is paid from parts only they could take is not called a loser", async () => {
      // A shoves 100, B and C call; C bets 100 on the flop, B raises to 300, C folds: A takes the pot every contender was in, B is paid 400 from parts only B could take
      const pots: Pot[] = [
        { amount: 300, eligibleSeatNumbers: [0, 1], payouts: [{ seatNumber: 0, amount: 300 }] },
        { amount: 200, eligibleSeatNumbers: [1], payouts: [{ seatNumber: 1, amount: 200 }] },
        { amount: 200, eligibleSeatNumbers: [1], payouts: [{ seatNumber: 1, amount: 200 }] },
      ];
      const { container } = await mount(newTable(resultState(pots, { "0": HANDS_3["0"], "1": HANDS_3["1"] })));
      expect(verbsByName(container)).toEqual({ You: "won", Sam: "showed" });
      expect(rows(container)[1]).toBe("Sam showed — Two Pair, K's & 7'sK♥K♣Payout 400 chips · put in 100");
    });

    it("winning, or even tying for, a smaller part of the chips does not make a player the winner: only the pot every contender was in does", async () => {
      const tied: Pot[] = [
        { amount: 240, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 0, amount: 240 }] },
        { amount: 100, eligibleSeatNumbers: [0, 1], payouts: [{ seatNumber: 0, amount: 50 }, { seatNumber: 1, amount: 50 }] },
      ];
      expect(verbsByName((await mount(newTable(resultState(tied)))).container)).toEqual({ You: "won", Sam: "showed", Alex: "lost" });

      const layered: Pot[] = [
        { amount: 240, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 0, amount: 240 }] },
        { amount: 100, eligibleSeatNumbers: [1, 2], payouts: [{ seatNumber: 1, amount: 100 }] },
      ];
      const { container } = await mount(newTable(resultState(layered)));
      expect(verbsByName(container)).toEqual({ You: "won", Sam: "showed", Alex: "lost" });
      expect(rows(container)[1]).toContain("Payout 100 chips");
      expect(allText(container)).not.toMatch(/side pot|main pot|overall|winner of the hand/i);
      expect(text(container, ".pk-result-headline")).toBe("Hand complete");
    });

    it("a deep stack paid a small part while a stronger hand took the main pot is not styled or worded as a win", async () => {
      // seat 1 holds the best hand and takes the 300 every contender was in; seat 0 put in 110 and wins only the 20 between two deep stacks
      const pots: Pot[] = [
        { amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 1, amount: 300 }] },
        { amount: 20, eligibleSeatNumbers: [0, 2], payouts: [{ seatNumber: 0, amount: 20 }] },
      ];
      const seats = [seat(0, "Maya", { stack: 890, committedThisHand: 110 }), seat(1, "Sam", { stack: 1200, committedThisHand: 100 }), seat(2, "Alex", { stack: 890, committedThisHand: 110 })];
      const { container } = await mount(newTable(resultState(pots, HANDS_3, { seats, pot: 320 })));
      expect(verbsByName(container)).toEqual({ You: "showed", Sam: "won", Alex: "lost" });
      expect(text(container, ".pk-result-headline")).toBe("Hand complete");
      expect(text(container, ".pk-result-detail")).toBe("Your payout: 20 chips (you put in 110)");
      expect(container0(container).classList.contains("poker-result-win")).toBe(false);
      expect(allText(container.querySelector(".poker-result-card")!)).toContain("Chips are paid out in separate parts.");
    });

    it("a stronger hand shown as 'lost' beside a weaker hand paid from a part it was not in is explained, and the weaker hand is not 'won'", async () => {
      const hands: Record<string, Hand> = {
        "0": { cards: ["AH", "AC"], rankName: "Three of a Kind", descr: "Three of a Kind, A's" },
        "1": { cards: ["9H", "8H"], rankName: "Straight", descr: "Straight, 10 High" },
        "2": { cards: ["KH", "2C"], rankName: "Pair", descr: "Pair, 9's" },
        "3": { cards: ["3H", "4C"], rankName: "High Card", descr: "High Card" },
      };
      const seats = [0, 1, 2, 3].map((i) => seat(i, NAMES[i], { stack: 800, committedThisHand: [100, 100, 300, 300][i] }));
      const pots: Pot[] = [
        { amount: 400, eligibleSeatNumbers: [0, 1, 2, 3], payouts: [{ seatNumber: 0, amount: 400 }] },
        { amount: 400, eligibleSeatNumbers: [2, 3], payouts: [{ seatNumber: 2, amount: 400 }] },
      ];
      const { container } = await mount(newTable(state({ street: "COMPLETE", board: FULL_BOARD, pot: 800, seats, handResult: { pokerHandId: HAND_ID, board: FULL_BOARD, completedAt: "x", showdownHands: hands, pots } })));
      expect(verbsByName(container)).toEqual({ You: "won", Sam: "lost", Alex: "showed", Jordan: "lost" });
      const t = allText(container.querySelector(".poker-result-card")!);
      expect(t).toContain("Chips are paid out in separate parts. A hand can be paid from a part that a stronger hand could not take part in.");
      expect(t).not.toMatch(/side pot|main pot/i);
    });

    it("the 'separate parts' note appears only when the chips really were paid in parts", async () => {
      const single = await mount(newTable(resultState([{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 1, amount: 300 }] }])));
      expect(allText(single.container)).not.toContain("separate parts");
      const same = await mount(newTable(resultState([
        { amount: 150, eligibleSeatNumbers: [0, 1], payouts: [{ seatNumber: 1, amount: 150 }] },
        { amount: 150, eligibleSeatNumbers: [0, 1], payouts: [{ seatNumber: 1, amount: 150 }] },
      ])));
      expect(allText(same.container)).not.toContain("separate parts");
    });

    it("amounts are chips received (a payout) plus the player's own stake, per player; nothing is summed across players or subtracted into a profit", async () => {
      const { container } = await mount(newTable(resultState(uncalledPots(0, 1))));
      const t = allText(container.querySelector(".poker-result-card")!);
      expect(t).toContain("Payout 200 chips · put in 100");
      expect(t).toContain("Payout 220 chips · put in 100");
      expect(t).not.toMatch(/420/);
      expect(t).not.toMatch(/profit|\bnet\b|won \d|\+\d|[−-]\d/i);
      expect(t).toContain(CAPTION);
      expect(t).not.toMatch(/refund|returned/i);
    });

    it("the unambiguous no-showdown win keeps its presentation, and ambiguous ones stay neutral", async () => {
      const clear = await mount(newTable(foldWinState(["Maya", "Sam", "Alex", "Jordan"], 1)));
      expect(text(clear.container, ".pk-result-headline")).toBe("Sam won — everyone else in the hand folded");
      const noList = foldWinState(["Maya", "Sam", "Alex", "Jordan"], 1) as any;
      noList.handResult.pots.forEach((p: any) => delete p.eligibleSeatNumbers);
      const ambiguous = await mount(newTable(noList));
      expect(text(ambiguous.container, ".pk-result-headline")).toBe("Hand complete");
      expect(rows(ambiguous.container)).toEqual(["Sam received 320 chips (put in 140)"]);
    });
  });
});

const container0 = (c: Element) => c.querySelector(".poker-result-card") as Element;

// ---------------------------------------------------------------------------------------------------------------------------------
// 7. Hostile player names, on every path that now renders one
// ---------------------------------------------------------------------------------------------------------------------------------

const HOSTILE: Array<{ label: string; value: string }> = [
  { label: "img onerror", value: '<img src=x onerror="window.__xss=1">' },
  { label: "attribute-breakout script", value: '"><script>window.__xss=1</script>' },
  { label: "svg onload", value: '<svg onload="window.__xss=1">' },
  { label: "benign tag", value: "<b>bold</b>" },
  { label: "bare attribute-breakout", value: '" onmouseover="window.__xss=1" x="' },
  { label: "javascript link", value: '<a href="javascript:window.__xss=1">x</a>' },
  { label: "container breakout", value: "</span></div><img src=x onerror=1>" },
  { label: "table-cell breakout", value: "</td><td><img src=x onerror=1>" },
];
const ORDINARY = ["María José", "李雷", "O'Brien", "Tom & Jerry", "5 > 3 and 2 < 4", "&lt;b&gt; &amp; &#39;"];

/** Each scenario puts the name where one rendering path writes it, and names the element whose text must be exactly the literal name. */
const PATHS: Array<{ path: string; build: (name: string) => unknown; check: (container: HTMLElement, name: string) => void }> = [
  {
    path: "the seat list",
    build: (n) => waitingState(["Maya", n, "Alex"]),
    check: (c, n) => expect(Array.from(c.querySelectorAll(".seat-name")).map(ownText)).toEqual(["Maya (you)", n, "Alex"]),
  },
  {
    path: "the 'waiting for' turn line and the screen-reader announcement",
    build: (n) => waitingState(["Maya", n, "Alex"]),
    check: (c, n) => {
      expect(text(c, ".pk-turn")).toBe(`Waiting for ${n} to act`.replace(/\s+/g, " ").trim());
      expect(c.querySelector("#poker-live")!.textContent).toBe(`Waiting for ${n} to act`);
    },
  },
  {
    path: "a showdown line",
    build: (n) => showdownState(["Maya", n, "Alex", "Jordan"], SAM_WINS),
    check: (c, n) => expect(Array.from(c.querySelectorAll(".pk-reveal-line")).map((e) => e.textContent)).toContain(`${n} won — Pair, A's`),
  },
  {
    path: "the fold-win headline and the payout line",
    build: (n) => foldWinState(["Maya", n, "Alex", "Jordan"], 1),
    check: (c, n) => {
      expect(c.querySelector(".pk-result-headline")!.textContent).toBe(`${n} won — everyone else in the hand folded`);
      expect(c.querySelector(".pk-payee")!.textContent).toBe(`${n} received 320 chips (put in 140)`);
    },
  },
];

describe("player names are literal text on every path", () => {
  describe.each(PATHS)("$path", ({ build, check }) => {
    it.each(HOSTILE)("hostile name: $label", async ({ value }) => {
      const { win, container } = await mount(newTable(build(value)));
      expect(violations(container)).toEqual([]);
      check(container, value);
      expect(win.__xss).toBeUndefined();
    });
    it.each(ORDINARY)("ordinary name %j is shown exactly as typed", async (value) => {
      const { container } = await mount(newTable(build(value)));
      expect(violations(container)).toEqual([]);
      check(container, value);
    });
  });

  it.each(HOSTILE)("a server message in the connection notice is text, never markup: $label", async ({ value }) => {
    const t = newTable(turnState());
    const { win, container, render } = await mount(t);
    t.getReply = { status: 500, json: { error: value } };
    await render();
    expect(violations(container)).toEqual([]);
    expect(container.querySelector(".pk-notice-line:last-child")!.textContent).toBe(`The server said: ${value}`);
    expect(win.__xss).toBeUndefined();

    const first = newTable(turnState());
    first.getReply = { status: 500, json: { error: value } };
    const fresh = await mount(first);
    expect(violations(fresh.container)).toEqual([]);
    expect(fresh.container.querySelector(".pk-notice-line")!.textContent).toBe(value);
  });

  it.each(HOSTILE)("a server message after a failed action is text: $label", async ({ value }) => {
    const t = newTable(turnState());
    const { win, container } = await mount(t);
    t.post = async () => ({ status: 409, json: { error: value } });
    container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click();
    await until(() => text(container, "#action-msg") === value.replace(/\s+/g, " ").trim(), "error message");
    expect(violations(container)).toEqual([]);
    expect(win.__xss).toBeUndefined();
  });
});

describe("server-derived values are escaped as well", () => {
  const evil = HOSTILE[0].value;
  it.each(HOSTILE)("room code, hand number, pot and hand description written as hostile text stay text: $label", async ({ value }) => {
    const { win, container } = await mount(newTable(waitingState(["Maya", "Sam", "Alex"], { roomCode: value, currentHandOrdinal: value, pot: value })));
    expect(violations(container)).toEqual([]);
    expect(text(container, ".status-pill")).toBe(`Table ${value}`.replace(/\s+/g, " ").trim());
    expect(container.querySelector(".pk-pot-value")!.textContent).toBe(value);
    expect(win.__xss).toBeUndefined();

    const hands: Record<string, Hand> = { "0": { cards: ["AH", "QH"], rankName: "Pair", descr: value }, "1": { cards: ["KH", "KC"], rankName: "Pair", descr: value }, "2": { cards: ["7D", "7H"], rankName: "Pair", descr: value } };
    const shown = await mount(newTable(showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS, hands, { currentHandOrdinal: value })));
    expect(violations(shown.container)).toEqual([]);
    expect(Array.from(shown.container.querySelectorAll(".pk-reveal-line")).map((e) => e.textContent)).toContain(`Sam won — ${value}`);
    expect(text(shown.container, ".pk-result-sub")).toBe(`Hand ${value} · Showdown`.replace(/\s+/g, " ").trim());
  });
  it("a chip amount that is not a number (a malformed server value) is shown as text, never as markup", async () => {
    const { container } = await mount(newTable(turnState(legal({ canCall: true, callAmount: evil as any, canRaise: true, minRaiseTo: 50, maxAmount: 1000 }))));
    expect(violations(container)).toEqual([]);
    expect(text(container, '[data-action="CALL"]')).toContain(evil.replace(/\s+/g, " "));
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Negative controls: each protection is removed from a COPY of the shipped source and the same checks are shown to catch it.
// ---------------------------------------------------------------------------------------------------------------------------------

function unsafeCopy(source: string, anchor: string, replacement: string): string {
  const count = source.split(anchor).length - 1;
  expect(count, `mutation anchor must occur exactly once: ${anchor}`).toBe(1);
  const mutated = source.replace(anchor, () => replacement);
  expect(mutated).not.toBe(source);
  return mutated;
}

async function mountWith(source: string, table: Table) {
  const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: quiet() });
  windows.push(dom.window);
  const win = dom.window as any;
  const calls = installFetch(win, table);
  win.eval(source);
  const container = win.document.getElementById("c") as HTMLElement;
  await win.PokerParticipant.renderPokerTable(container, SEAT);
  return { win, container, calls };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The shared glow (public/glow.css): purple behind the cards, gold only on a result card that names who won
// ---------------------------------------------------------------------------------------------------------------------------------

describe("the shared glow", () => {
  const NAMES = ["Maya", "Sam", "Alex", "Jordan"];
  const card = async (s: unknown) => (await mount(newTable(s))).container.querySelector(".poker-result-card")!;
  const split = [[{ seat: 0, amount: 40 }, { seat: 1, amount: 40 }], [{ seat: 0, amount: 150 }, { seat: 1, amount: 150 }]];

  it.each<[string, () => unknown]>([
    ["a showdown somebody else won", () => showdownState(NAMES, SAM_WINS)],
    ["a showdown the viewer won", () => showdownState(NAMES, [[{ seat: 0, amount: 80 }], [{ seat: 0, amount: 300 }]])],
    ["a tied pot", () => showdownState(NAMES, split)],
    ["a fold the viewer won", () => foldWinState(NAMES, 0)],
    ["a fold somebody else won", () => foldWinState(NAMES, 1)],
    ["a fold watched by a viewer who was not dealt in", () => {
      const s: any = foldWinState(NAMES, 1);
      s.seats[0].inCurrentHand = false;
      return s;
    }],
  ])("the card that names a winner is gold: %s", async (_label, make) => {
    expect((await card(make())).classList.contains("ug-win")).toBe(true);
  });

  it.each<[string, () => unknown]>([
    ["no eligibility on the pots", () => resultState([{ amount: 300, payouts: [{ seatNumber: 1, amount: 300 }] }])],
    ["no pots at all", () => resultState([])],
    ["a pot without a payout list", () => resultState([{ amount: 300, eligibleSeatNumbers: [0, 1, 2] } as any])],
    ["a pot only one seat could take", () => resultState([{ amount: 300, eligibleSeatNumbers: [1], payouts: [{ seatNumber: 1, amount: 300 }] }])],
    ["a fold with payouts to two seats", () => {
      const s: any = foldWinState(NAMES, 1);
      s.handResult.pots[0] = { amount: 80, eligibleSeatNumbers: [2], payouts: [{ seatNumber: 2, amount: 80 }] };
      return s;
    }],
  ])("a card that names nobody is not gold: %s", async (_label, make) => {
    expect((await card(make())).classList.contains("ug-win")).toBe(false);
  });

  // A var() with no definition voids the whole declaration (background, border, shadow), and the CSS guards above read literal text
  // only, so the sheet itself and the pages that depend on it are checked here.
  const GLOW_CSS = read("public/glow.css");
  const PAGES = ["participant.html", "poker-table.html", "poker-host.html", "poker.html"]; // host.html: the session shell glows its cards

  it.each(PAGES)("%s uses the shared variables and links the sheet before any sheet or style of its own", (name) => {
    const html = read(`public/${name}`);
    const used = Array.from(new Set(Array.from(html.matchAll(/var\((--ug-[a-z-]+)\)/g), (m) => m[1])));
    expect(used.length).toBeGreaterThan(0);
    for (const token of used) expect(GLOW_CSS, `${token} is not defined in glow.css`).toContain(`${token}:`);
    const link = html.indexOf('<link rel="stylesheet" href="/glow.css">');
    expect(link).toBeGreaterThan(-1);
    const own = [html.indexOf("<style>"), html.indexOf('href="/session-shell.css"'), html.indexOf('href="/experience.css"')].filter((i) => i >= 0);
    expect(link).toBeLessThan(Math.min(...own));
  });

  it("the sheet paints no felt green and no shadow that reaches further than its own blur", () => {
    expect(GLOW_CSS).not.toMatch(/#0f3a28|#0a2a1d|#1f5a40|--pk-felt/);
    const shadows = Array.from(GLOW_CSS.matchAll(/--ug-[a-z]+-shadow:\s*([^;]+);/g), (m) => m[1].replace(/rgba\([^)]*\)/g, "").trim().split(/\s+/).map(parseFloat));
    expect(shadows.length).toBe(2);
    for (const lengths of shadows) expect(lengths[3] ?? 0).toBeLessThanOrEqual(0);
  });
});

describe("negative controls — removing a protection is caught by the checks above", () => {
  const hostile = HOSTILE[0].value;
  const INJECTED = expect.arrayContaining(["unexpected <img>", "<img> carries onerror"]);

  it("the 'waiting for' turn line: an unescaped name injects an element and a handler", async () => {
    const unsafe = unsafeCopy(POKER_JS, 'escapeHtml(turn.name || "")', '(turn.name || "")');
    const { container } = await mountWith(unsafe, newTable(waitingState(["Maya", hostile, "Alex"])));
    expect(violations(container)).toEqual(INJECTED);
  });

  it("the fold-win headline: an unescaped name injects an element and a handler", async () => {
    const unsafe = unsafeCopy(POKER_JS, "${escapeHtml(winnerName)} won", "${winnerName} won");
    const { container } = await mountWith(unsafe, newTable(foldWinState(["Maya", hostile, "Alex", "Jordan"], 1)));
    expect(violations(container)).toEqual(INJECTED);
  });

  it("the payout line: an unescaped name injects an element and a handler", async () => {
    const unsafe = unsafeCopy(POKER_JS, "${escapeHtml(payeeName)} received", "${payeeName} received");
    const { container } = await mountWith(unsafe, newTable(foldWinState(["Maya", hostile, "Alex", "Jordan"], 1)));
    expect(violations(container)).toEqual(INJECTED);
  });

  it("the connection notice: writing a server message as markup injects an element and a handler", async () => {
    const unsafe = unsafeCopy(POKER_JS, "p.textContent = line;", "p.innerHTML = line;");
    const t = newTable(turnState());
    t.getReply = { status: 500, json: { error: hostile } };
    const { container } = await mountWith(unsafe, t);
    expect(violations(container)).toEqual(INJECTED);
  });

  it("the failed-action message: writing a server message as markup injects an element and a handler", async () => {
    const unsafe = unsafeCopy(POKER_JS, "actionMsg.textContent = text;", "actionMsg.innerHTML = text;");
    const t = newTable(turnState());
    const { container } = await mountWith(unsafe, t);
    t.post = async () => ({ status: 409, json: { error: hostile } });
    container.querySelector<HTMLButtonElement>('[data-action="CALL"]')!.click();
    await until(() => container.querySelector("#action-msg img") !== null, "injected element");
    expect(violations(container)).toEqual(INJECTED);
  });

  /** The command(s) a click on All-in sends, or the bodies sent for a typed Raise amount: the very checks the shipped source must pass. */
  async function sentBodies(source: string, click: string, typed?: string) {
    const bodies: any[] = [];
    const t = newTable(turnState());
    t.post = async (call) => { bodies.push(call.body); return { status: 200, json: {} }; };
    const { container } = await mountWith(source, t);
    if (typed !== undefined) container.querySelector<HTMLInputElement>("#amount-input")!.value = typed;
    container.querySelector<HTMLButtonElement>(`[data-action="${click}"]`)!.click();
    await tick();
    await tick();
    return bodies;
  }

  it("All-in must send ALL_IN: the shipped source does, and a copy that routes it through Raise is caught", async () => {
    expect((await sentBodies(POKER_JS, "ALL_IN", "500")).map((b) => [b.actionType, b.amount])).toEqual([["ALL_IN", null]]);
    const unsafe = unsafeCopy(POKER_JS, "submit(actionType, null);", 'submit(actionType === "ALL_IN" ? "RAISE" : actionType, null);');
    expect((await sentBodies(unsafe, "ALL_IN", "500")).map((b) => b.actionType)).toEqual(["RAISE"]);
  });

  it("'60.9' must be refused: the shipped source sends nothing, and a copy using truncating parseInt would wager 60", async () => {
    expect(await sentBodies(POKER_JS, "RAISE", "60.9")).toEqual([]);
    const unsafe = unsafeCopy(
      POKER_JS,
      'if (!/^\\d+$/.test(text)) return { ok: false, message: "Enter a whole number." };\n      const value = Number(text);',
      'const value = parseInt(text, 10); if (Number.isNaN(value)) return { ok: false, message: "Enter a whole number." };'
    );
    expect((await sentBodies(unsafe, "RAISE", "60.9")).map((b) => b.amount)).toEqual([60]);
  });

  it("the result verbs are only as strong as the evidence: the shipped source is exact, and copies that blur a distinction are caught", async () => {
    const verbsFor = async (source: string, pots: Pot[], o: Record<string, unknown> = {}) => {
      const { container } = await mountWith(source, newTable(resultState(pots, HANDS_3, o)));
      return verbsByName(container);
    };
    const chop: Pot[] = [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 0, amount: 150 }, { seatNumber: 1, amount: 150 }] }];
    const refund = uncalledPots(0, 1);
    const smallerPart: Pot[] = [
      { amount: 240, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 0, amount: 240 }] },
      { amount: 100, eligibleSeatNumbers: [1, 2], payouts: [{ seatNumber: 1, amount: 100 }] },
    ];
    expect(await verbsFor(POKER_JS, refund)).toEqual({ You: "showed", Sam: "won", Alex: "lost" });
    expect(await verbsFor(POKER_JS, chop)).toEqual({ You: "shared the pot", Sam: "shared the pot", Alex: "lost" });
    expect(await verbsFor(POKER_JS, [])).toEqual({ You: "showed", Sam: "showed", Alex: "showed" });
    expect(await verbsFor(POKER_JS, smallerPart)).toEqual({ You: "won", Sam: "showed", Alex: "lost" });

    // chips from a part only one seat could take, or a smaller contest, counted as a win
    const partIsWin = unsafeCopy(POKER_JS, "if (pot.eligibleSeatNumbers.length !== widest) continue;", "if (pot.eligibleSeatNumbers.length < 2) continue;");
    expect((await verbsFor(partIsWin, smallerPart)).Sam).toBe("won");
    const anyPartIsWin = unsafeCopy(POKER_JS, "if (pot.eligibleSeatNumbers.length !== widest) continue;", "");
    expect((await verbsFor(anyPartIsWin, refund)).You).toBe("won");
    // chips from an uncontested layer read as a loss
    const refundIsLoss = unsafeCopy(POKER_JS, '(payout[seatNumber] || 0) > 0 ? "showed" : "lost"', '"lost"');
    expect((await verbsFor(refundIsLoss, refund)).You).toBe("lost");
    // a tie read as a win
    const chopIsWin = unsafeCopy(POKER_JS, "(payees.length === 1 ? soleWinners : sharers).add(seatNumber)", "soleWinners.add(seatNumber)");
    expect((await verbsFor(chopIsWin, chop)).You).toBe("won");
    // missing data read as a loss for everyone
    const emptyIsLoss = unsafeCopy(POKER_JS, "const usable = pots.length > 0 && pots.every(wellFormed);", "const usable = pots.every(wellFormed);");
    expect((await verbsFor(emptyIsLoss, [])).You).toBe("lost");
    // payouts that do not add up to their pot trusted anyway
    const unbalanced: Pot[] = [{ amount: 300, eligibleSeatNumbers: [0, 1, 2], payouts: [{ seatNumber: 1, amount: 200 }] }];
    expect(await verbsFor(POKER_JS, unbalanced)).toEqual({ You: "showed", Sam: "showed", Alex: "showed" });
    const trustsSums = unsafeCopy(POKER_JS, "p.payouts.reduce((n, x) => n + x.amount, 0) === p.amount", "true");
    expect((await verbsFor(trustsSums, unbalanced)).You).toBe("lost");
  });

  it("'everyone else in the hand folded' needs every other dealt-in seat to be folded, and another player named 'You' is told apart from the viewer", async () => {
    const headline = async (source: string, s: unknown) => {
      const { container } = await mountWith(source, newTable(s));
      return text(container, ".pk-result-headline");
    };
    const unfolded = foldWinState(["Maya", "Sam", "Alex", "Jordan"], 1) as any;
    unfolded.seats[2].folded = false;
    expect(await headline(POKER_JS, unfolded)).toBe("Hand complete");
    const noFoldCheck = unsafeCopy(POKER_JS, " &&\n        (state.seats || []).every((x) => x.seatNumber === sole || !x.inCurrentHand || x.folded)", "");
    expect(await headline(noFoldCheck, unfolded)).toBe("Sam won — everyone else in the hand folded");

    const spoof = foldWinState(["Maya", "You", "Alex", "Jordan"], 1);
    expect(await headline(POKER_JS, spoof)).toBe("You (another player) won — everyone else in the hand folded");
    const noSpoofGuard = unsafeCopy(POKER_JS, "/^\\s*you\\s*$/i.test(seatInfo.displayName)", "false");
    expect(await headline(noSpoofGuard, spoof)).toBe("You won — everyone else in the hand folded");
  });

  it("the in-flight guard is what stops a second Enter: without it a second request goes out", async () => {
    expect((await postsAfterTwoEnters(POKER_JS)).count).toBe(1);
    const unguarded = unsafeCopy(POKER_JS, "if (ctx.busy) return;", "");
    expect((await postsAfterTwoEnters(unguarded)).count).toBeGreaterThan(1);
  });

  it("the gold row marker is tied to the verb: a copy that marks every payee is caught", async () => {
    const gold = async (source: string) => {
      const { container } = await mountWith(source, newTable(resultState(uncalledPots(0, 1))));
      return Array.from(container.querySelectorAll(".poker-result-row.pk-winner .pk-reveal-line")).map((e) => (e.textContent ?? "").split(" — ")[0]);
    };
    expect(await gold(POKER_JS)).toEqual(["Sam won"]);
    const everyPayee = unsafeCopy(POKER_JS, 'verbs.explicitWinners.has(seatNumber) ? " pk-winner" : ""', 'payout > 0 ? " pk-winner" : ""');
    expect(await gold(everyPayee)).toEqual(["You showed", "Sam won"]);
  });

  it("server-derived text is escaped: copies that trust a non-number or a hand description are caught", async () => {
    const evil = HOSTILE[0].value;
    const potState = waitingState(["Maya", "Sam", "Alex"], { pot: evil });
    const showState = () => {
      const hands: Record<string, Hand> = { "0": { cards: ["AH", "QH"], rankName: "Pair", descr: evil }, "1": { cards: ["KH", "KC"], rankName: "Pair", descr: "Pair, K's" }, "2": { cards: ["7D", "7H"], rankName: "Pair", descr: "Pair, 7's" } };
      return showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS, hands);
    };
    expect(violations((await mountWith(POKER_JS, newTable(potState))).container)).toEqual([]);
    expect(violations((await mountWith(POKER_JS, newTable(showState()))).container)).toEqual([]);
    const trustsNonNumbers = unsafeCopy(POKER_JS, "return escapeHtml(String(n));", "return String(n);");
    expect(violations((await mountWith(trustsNonNumbers, newTable(potState))).container)).toEqual(INJECTED);
    const trustsDescr = unsafeCopy(POKER_JS, "— ${escapeHtml(descr)}", "— ${descr}");
    expect(violations((await mountWith(trustsDescr, newTable(showState()))).container)).toEqual(INJECTED);
  });

  it("blocking is what stops actions while stale: without it a disabled-state check would fail", async () => {
    const unsafe = unsafeCopy(POKER_JS, "const blocked = ctx.busy || ctx.stale;", "const blocked = false;");
    const t = newTable(turnState());
    const { container } = await mountWith(unsafe, t);
    t.online = false;
    await (container.ownerDocument.defaultView as any).PokerParticipant.renderPokerTable(container, SEAT);
    expect(actions(container).some((b) => !b.disabled)).toBe(true);
  });

  describe("the hierarchy checks catch each way of breaking the unified table", () => {
    const problemsOf = async (source: string) => hierarchyProblems((await mountWith(source, newTable(turnState()))).container);
    const NOTICE = '`<div id="poker-notice" class="pk-notice" role="alert" hidden></div>` +';
    const AREA = '`<div id="poker-action-area"></div>` +';

    it("the shipped source has none of them", async () => {
      expect(await problemsOf(POKER_JS)).toEqual([]);
    });

    it("moving the information panel into the green table is caught", async () => {
      const inside = unsafeCopy(unsafeCopy(POKER_JS, NOTICE, '`<div id="poker-notice" class="pk-notice" role="alert" hidden></div><div id="poker-info"></div>` +'), '`<div id="poker-info"></div>`;', "``;");
      const problems = await problemsOf(inside);
      expect(problems).toContain("the table and the information panel are nested");
    });

    it("putting the connection notice before the controls is caught", async () => {
      const swapped = unsafeCopy(POKER_JS, AREA + "\n        " + NOTICE, NOTICE + "\n        " + AREA);
      expect(await problemsOf(swapped)).toContain("the connection notice is not the last thing in the table");
    });

    it("a second felt element is caught", async () => {
      const twoFelts = unsafeCopy(POKER_JS, '`<div id="poker-info"></div>`;', '`<div id="poker-info" class="felt"></div>`;');
      expect(await problemsOf(twoFelts)).toContain("not exactly one felt element");
    });

    it("repeating the private cards in the information panel is caught", async () => {
      const twice = unsafeCopy(POKER_JS, '${buildSeatsHtml(state, mySeatNumber)}${buildRoomHtml(state)}</div>`', '${buildSeatsHtml(state, mySeatNumber)}${buildHandHtml(state, mySeatNumber)}${buildRoomHtml(state)}</div>`');
      expect(await problemsOf(twice)).toContain("the private cards are duplicated");
    });

    const CHROME = "return [buildTurnHtml(turn), buildDealerHtml(), buildPotHtml(state), buildBoardHtml(state), buildRingHtml(state, mySeatNumber), buildHandHtml(state, mySeatNumber)].join(\"\");";

    it("the player list inside the green table is caught", async () => {
      const unsafe = unsafeCopy(POKER_JS, CHROME, "return [buildTurnHtml(turn), buildDealerHtml(), buildPotHtml(state), buildBoardHtml(state), buildRingHtml(state, mySeatNumber), buildHandHtml(state, mySeatNumber), buildSeatsHtml(state, mySeatNumber)].join(\"\");");
      expect(await problemsOf(unsafe)).toContain(".seat-list is inside the table");
    });

    it("a nested card or panel inside the green table is caught", async () => {
      const unsafe = unsafeCopy(POKER_JS, CHROME, "return [buildTurnHtml(turn), buildDealerHtml(), buildPotHtml(state), buildBoardHtml(state), buildRingHtml(state, mySeatNumber), buildHandHtml(state, mySeatNumber)].join(\"\") + '<div class=\"pk-panel\"></div>';");
      expect(await problemsOf(unsafe)).toContain("a nested card or panel is inside the table");
    });

    it("a table without its community cards (or its pot, or its turn indication) is caught", async () => {
      const noBoard = unsafeCopy(POKER_JS, CHROME, "return [buildTurnHtml(turn), buildDealerHtml(), buildPotHtml(state), buildRingHtml(state, mySeatNumber), buildHandHtml(state, mySeatNumber)].join(\"\");");
      expect(await problemsOf(noBoard)).toContain("community cards is not inside the table");
      const noPot = unsafeCopy(POKER_JS, CHROME, "return [buildTurnHtml(turn), buildDealerHtml(), buildBoardHtml(state), buildRingHtml(state, mySeatNumber), buildHandHtml(state, mySeatNumber)].join(\"\");");
      expect(await problemsOf(noPot)).toContain("pot is not inside the table");
      const noTurn = unsafeCopy(POKER_JS, CHROME, "return [buildDealerHtml(), buildPotHtml(state), buildBoardHtml(state), buildRingHtml(state, mySeatNumber), buildHandHtml(state, mySeatNumber)].join(\"\");");
      expect(await problemsOf(noTurn)).toContain("turn indication is not inside the table");
    });

    it("turning a section inside the felt into its own card (background, border, rounded corners) is caught", () => {
      expect(sectionCardProblems(PARTICIPANT_HTML)).toEqual([]);
      for (const added of [".pk-root .pk-table .pk-sec { background: var(--pk-surface); }", ".pk-root .pk-hand { border: 1px solid var(--pk-line); }", ".pk-root .pk-actionbar { border-radius: 14px; }", ".pk-root .pk-potrow { box-shadow: 0 0 4px #000; }", ".pk-root .pk-board { background: var(--pk-surface); border: 1px solid var(--pk-line); border-radius: 12px; }", ".pk-root .pk-pot { background: var(--pk-surface); }", ".pk-root .pk-turnline { border-left: 3px solid #fff; }", ".pk-root .pk-hand { outline: 1px solid #fff; }"]) {
        const mutated = PARTICIPANT_HTML.replace("/* POKER-PLAYER-TABLE-UI:END */", `${added}\n  /* POKER-PLAYER-TABLE-UI:END */`);
        expect(mutated).not.toBe(PARTICIPANT_HTML);
        expect(sectionCardProblems(mutated), added).not.toEqual([]);
      }
    });

    it("a green background anywhere but the table panel is caught by the felt-only check", () => {
      const GREEN = /var\(--pk-felt\)|var\(--pk-felt-deep\)|var\(--pk-felt-line\)|radial-gradient/;
      const offenders = (html: string) => pokerRules(html).filter((r) => GREEN.test(r.decl) && !(r.selectors.length === 1 && r.selectors[0] === ".pk-root .pk-table")).map((r) => r.selectors.join(", "));
      expect(offenders(PARTICIPANT_HTML)).toEqual([]);
      const mutated = PARTICIPANT_HTML.replace("/* POKER-PLAYER-TABLE-UI:END */", ".pk-root { background: var(--pk-felt); }\n  /* POKER-PLAYER-TABLE-UI:END */");
      expect(offenders(mutated)).toEqual([".pk-root"]);
    });
  });

  it("a card code that is not a card is shown as a face-down 'Unknown card', never as text or markup, on the board, in the hand and at showdown", async () => {
    const codes = ['<img src=x onerror="window.__xss=1">', 'AS"><b>', "ZZ", 7 as any, { a: 1 } as any];
    const hands: Record<string, Hand> = { "0": { cards: [codes[0], codes[1]] as any, rankName: "Pair", descr: "Pair" }, "1": { cards: ["KH", "KC"], rankName: "Pair", descr: "Pair" } };
    const board = turnState(FACING, { board: codes, myHoleCards: [codes[0], "QH"] });
    for (const s of [board, showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS, hands)]) {
      const { win, container } = await mount(newTable(s));
      expect(violations(container)).toEqual([]);
      expect(win.__xss).toBeUndefined();
      expect(container.querySelectorAll('.playing-card.face-down[aria-label="Unknown card"]').length).toBeGreaterThanOrEqual(2);
      expect(container.querySelector(".playing-card:not(.face-down) .pk-rank")?.textContent ?? "").not.toMatch(/[<">]/);
    }
    // without the early guard those codes are drawn as faces (with a rank and an "undefined" suit) instead of face-down cards
    const unguarded = unsafeCopy(POKER_JS, 'if (typeof code !== "string" || !CARD_CODE.test(code)) {', "if (false) {");
    const { container } = await mountWith(unguarded, newTable(board));
    expect(container.querySelectorAll('.playing-card.face-down[aria-label="Unknown card"]').length).toBe(0);
    expect(allText(container)).toContain("undefined");
  });

  it("the controls change only their own copies: the shipped source still contains every protection", () => {
    for (const protection of ['escapeHtml(turn.name || "")', "${escapeHtml(winnerName)} won", "${escapeHtml(payeeName)} received", "p.textContent = line;", "actionMsg.textContent = text;", "const blocked = ctx.busy || ctx.stale;", "if (pot.eligibleSeatNumbers.length !== widest) continue;", '(payout[seatNumber] || 0) > 0 ? "showed" : "lost"', "(payees.length === 1 ? soleWinners : sharers).add(seatNumber)", "const usable = pots.length > 0 && pots.every(wellFormed);", "p.payouts.reduce((n, x) => n + x.amount, 0) === p.amount", "(state.seats || []).every((x) => x.seatNumber === sole || !x.inCurrentHand || x.folded)", "${escapeHtml(winnerName)} won", "if (ctx.busy) return;", 'verbs.explicitWinners.has(seatNumber) ? " pk-winner" : ""', "return escapeHtml(String(n));", "— ${escapeHtml(descr)}", "if (!container.contains(actionAreaEl)) return;", 'if (typeof code !== "string" || !CARD_CODE.test(code)) {']) {
      expect(POKER_JS).toContain(protection);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 8. Styling stays Poker-scoped and identical in both pages
// ---------------------------------------------------------------------------------------------------------------------------------

function pokerBlock(html: string): string {
  const begin = html.indexOf("/* POKER-PLAYER-TABLE-UI:BEGIN");
  const end = html.indexOf("/* POKER-PLAYER-TABLE-UI:END */");
  expect(begin, "begin marker").toBeGreaterThan(-1);
  expect(end, "end marker").toBeGreaterThan(begin);
  return html.slice(begin, end + "/* POKER-PLAYER-TABLE-UI:END */".length);
}

/** "0%", "50%", "from", "to": the steps of an @keyframes block. */
const KEYFRAME_STEP = /^(\d+%|from|to)$/;

/** The rules of the Poker CSS block (comments stripped, @media flattened): each rule's selector list and its declarations. */
function pokerRules(html: string): Array<{ selectors: string[]; decl: string }> {
  const css = pokerBlock(html).replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<{ selectors: string[]; decl: string }> = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const head = m[1].trim();
    if (head.startsWith("@") || KEYFRAME_STEP.test(head)) continue;
    out.push({ selectors: head.split(",").map((x) => x.trim()), decl: m[2].replace(/\s+/g, " ").trim() });
  }
  return out;
}
/** The style text of participant.html with the Poker block cut out: what the rest of the page (including Session) still styles. */
function styleOutsideBlock(html: string): string {
  const begin = html.indexOf("/* POKER-PLAYER-TABLE-UI:BEGIN");
  const end = html.indexOf("/* POKER-PLAYER-TABLE-UI:END */") + "/* POKER-PLAYER-TABLE-UI:END */".length;
  const without = html.slice(0, begin) + html.slice(end);
  return without.slice(without.indexOf("<style>") + 7, without.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("Poker styling", () => {
  it("is the same block in participant.html and poker-table.html, so the two pages cannot drift apart", () => {
    expect(pokerBlock(PARTICIPANT_HTML)).toBe(pokerBlock(POKER_TABLE_HTML));
  });

  it("every selector hangs off .pk-root, so it cannot reach Session UI or any shared rule", () => {
    const css = pokerBlock(PARTICIPANT_HTML).replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors: string[] = [];
    // flatten @media: take every `selector {` that is not an at-rule, and every `{` that opens a declaration block
    for (const match of css.matchAll(/([^{}]+)\{/g)) {
      const head = match[1].trim();
      if (head.startsWith("@") || KEYFRAME_STEP.test(head)) continue; // a step inside @keyframes matches no element
      selectors.push(...head.split(",").map((x) => x.trim()));
    }
    // keyframe names are global to the page, so each one is Poker's own by name
    for (const name of Array.from(css.matchAll(/@keyframes\s+([\w-]+)/g), (m) => m[1])) expect(name).toMatch(/^pk-/);
    expect(selectors.length).toBeGreaterThan(40);
    expect(selectors.filter((x) => !x.startsWith(".pk-root"))).toEqual([]);
    // the one selector that leaves the .pk-root subtree (a sibling combinator) is the room's own exit button, on purpose
    expect(selectors.filter((x) => /[~+](?!\d)/.test(x) && x.startsWith(".pk-root ~"))).toEqual([".pk-root ~ .btn-ghost"]);
    expect(selectors.filter((x) => /^\.pk-root\s*[~+>]/.test(x))).toEqual([".pk-root ~ .btn-ghost"]);
  });

  it("pins and overlays nothing: no sticky or fixed positioning (prefixed or not), no clip-path, no z-index, two absolutely positioned elements (the hidden live region and the small stale tag inside the table's own reserved band), no shadow spread beyond a 6px focus ring", () => {
    const css = pokerBlock(PARTICIPANT_HTML).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/position\s*:\s*(-webkit-)?(sticky|fixed)/);
    expect(css).not.toMatch(/clip-path|100vmax|z-index/);
    // the only absolutely positioned elements are the visually hidden live region and the "Out of date" tag
    const absolute = css.match(/[^{}]*\{[^{}]*position\s*:\s*absolute[^{}]*\}/g) ?? [];
    expect(absolute).toHaveLength(2);
    expect(absolute.filter((r) => r.includes(".pk-sr-only"))).toHaveLength(1);
    expect(absolute.filter((r) => r.includes(".pk-stale-tag"))).toHaveLength(1);
    // the tag lies wholly inside the band the table reserves for it (its top padding), so it covers no content, and it takes no taps
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const rules = pokerRules(html);
      const tag = rules.find((r) => r.selectors.includes(".pk-root .pk-stale-tag"))!.decl;
      const table = rules.find((r) => r.selectors.includes(".pk-root .pk-table"))!.decl;
      expect(table).toMatch(/position:\s*relative/);
      expect(tag).toContain("pointer-events: none");
      const top = Number(/(?:^|[; ])top:\s*(\d+)px/.exec(tag)?.[1]);
      const line = Number(/line-height:\s*(\d+)px/.exec(tag)?.[1]);
      const border = Number(/border:\s*(\d+)px/.exec(tag)?.[1]);
      const tagPad = Number(/padding:\s*(\d+)/.exec(tag)?.[1]); // the first value of the shorthand is the vertical padding
      const band = Number(/padding:\s*(\d+)px/.exec(table)?.[1]); // the first value of the shorthand is the top padding
      expect(top + line + 2 * tagPad + 2 * border).toBeLessThanOrEqual(band);
    }
    // a box-shadow with a spread (its 4th length) is how a bar could be painted past the page; only the focus ring may have one
    for (const rule of pokerRules(PARTICIPANT_HTML)) {
      for (const m of rule.decl.matchAll(/box-shadow\s*:\s*([^;]+)/g)) {
        let depth = 0;
        let current = "";
        const layers: string[] = [];
        for (const ch of m[1]) {
          if (ch === "(") depth++;
          if (ch === ")") depth--;
          if (ch === "," && depth === 0) { layers.push(current); current = ""; } else current += ch;
        }
        layers.push(current);
        for (const layer of layers) {
          const lengths = layer.replace(/(rgba?|var)\([^)]*\)/g, "").split(/\s+/).filter((t) => /^-?\d/.test(t)).map(parseFloat);
          if (lengths.length >= 4) expect(Math.abs(lengths[3]), layer).toBeLessThanOrEqual(6);
        }
      }
    }
  });

  it("keeps what the small-screen gate asks to preserve: touch targets, visible focus, scroll margin, font inheritance, wrapping", () => {
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const rules = pokerRules(html);
      const decl = (selector: string) => rules.find((r) => r.selectors.includes(selector))?.decl ?? "";
      const px = (d: string, prop: string) => Number(new RegExp(`(?:^|[; ])${prop}\\s*:\\s*(\\d+)px`).exec(d)?.[1]);
      // touch targets
      expect(px(decl(".pk-root .action-btn"), "min-height")).toBeGreaterThanOrEqual(44);
      expect(px(decl(".pk-root #amount-input"), "min-height")).toBeGreaterThanOrEqual(44);
      // the page's own "Join a different room" button follows the Poker container and gets the same minimum
      expect(px(decl(".pk-root ~ .btn-ghost"), "min-height")).toBeGreaterThanOrEqual(44);
      // the Poker controls inherit the page font (poker-table.html has no global button/input font rule)
      expect(decl(".pk-root .action-btn")).toContain("font-family: inherit");
      expect(decl(".pk-root #amount-input")).toContain("font-family: inherit");
      // visible keyboard focus
      expect(decl(".pk-root button:focus-visible")).toMatch(/outline:\s*3px solid/);
      expect(decl(".pk-root input:focus-visible")).toMatch(/outline:\s*3px solid/);
      // a focused amount field scrolls into view with room below it for the help line and the Bet/Raise button it feeds
      const margin = /scroll-margin\s*:\s*(\d+)px\s+\d+(?:px)?\s+(\d+)px/.exec(decl(".pk-root #amount-input"));
      expect(Number(margin?.[2])).toBeGreaterThanOrEqual(100);
      // no horizontal overflow from long names, large numbers or a narrow phone
      expect(decl(".pk-root .seat-name")).toContain("overflow-wrap: anywhere");
      expect(decl(".pk-root .seat-name")).toContain("min-width: 0");
      expect(decl(".pk-root .action-bar")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
      expect(decl(".pk-root .action-btn")).toContain("overflow-wrap: anywhere");
      expect(decl(".pk-root .pk-title")).toContain("flex-wrap: wrap");
      // hidden stays hidden, and a disabled button stays readable
      expect(decl(".pk-root [hidden]")).toMatch(/display:\s*none\s*!important/);
      expect(decl(".pk-root .action-btn:disabled")).toContain("opacity: 1");
      // the action panel is ordinary flow
      expect(decl(".pk-root .pk-actionbar")).not.toContain("position");
    }
  });

  it("brings in nothing from outside (its one picture is the local dealer art), and animates only the dealing, which reduced motion turns off", () => {
    const css = pokerBlock(PARTICIPANT_HTML).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/@import|https?:/);
    expect(Array.from(css.matchAll(/url\(([^)]*)\)/g), (m) => m[1])).toEqual(['"/poker-dealer.svg"']);
    expect(Array.from(css.matchAll(/@keyframes\s+([\w-]+)/g), (m) => m[1])).toEqual(["pk-fly", "pk-flip", "pk-throw", "pk-reveal", "pk-plain-face", "pk-plain-name"]);
    const animated = pokerRules(PARTICIPANT_HTML).filter((r) => /(?:^|[; ])animation\s*:/.test(r.decl));
    expect(animated.map((r) => [r.selectors.join(", "), /animation:\s*(none|pk-[\w-]+)/.exec(r.decl)?.[1]])).toEqual([
      [".pk-root .pk-deal", "pk-fly"],
      [".pk-root .pk-flip", "pk-flip"],
      [".pk-root .pk-reveal", "pk-reveal"],
      [".pk-root .pk-throwing", "pk-throw"],
      [".pk-root .pk-deal, .pk-root .pk-flip, .pk-root .pk-throwing, .pk-root .pk-reveal", "none"],
    ]);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.pk-root \.pk-deal, \.pk-root \.pk-flip, \.pk-root \.pk-throwing, \.pk-root \.pk-reveal \{ animation: none; \}/);
    // nothing loops, and nothing is left hidden once its turn has passed
    expect(css).not.toMatch(/infinite|animation-fill-mode\s*:\s*(forwards|both)|\b(forwards|both)\s*;/);
  });

  it("the dealer art is a self-contained drawing: no script, no handler, nothing fetched", () => {
    const svg = read("public/poker-dealer.svg");
    expect(svg).toContain("<svg");
    expect(svg).not.toMatch(/<script|<image|<foreignObject|\son\w+=|href=|url\(|@import/i);
  });

  /** The rules of a stylesheet text as [selector list, declarations] pairs (flattening @media). */
  const rulesOf = (css: string) => Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g)).filter((m) => !m[1].trim().startsWith("@") && !/^\d+%$|^(from|to)$/.test(m[1].trim())).map((m) => ({ selectors: m[1].split(",").map((x) => x.trim()), decl: m[2].replace(/\s+/g, " ").trim() }));

  it("in either page, no rule outside the Poker block styles a Poker class or element id, or uses the felt colours", () => {
    const POKER_CLASSES = ["seat-row", "seat-name", "seat-stack", "seat-badge", "seat-list", "action-btn", "action-bar", "amount-row", "amount-label", "amount-help", "playing-card", "hole-cards", "board-cards", "felt", "pot-row", "street-label", "status-pill", "poker-result-card", "poker-result-row", "poker-result-win", "pk-root"];
    const POKER_IDS = ["poker-container", "poker-panels", "table-card", "poker-table", "poker-info", "poker-chrome", "poker-action-area", "poker-notice", "poker-live", "amount-input"];
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const outside = rulesOf(styleOutsideBlock(html));
      expect(outside.length).toBeGreaterThan(15); // a real stylesheet was scanned (poker-table.html has about 26 rules outside the block, participant.html about 105)
      const selectors = outside.flatMap((r) => r.selectors);
      expect(selectors.filter((sel) => POKER_CLASSES.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(sel)))).toEqual([]);
      expect(selectors.filter((sel) => POKER_IDS.some((id) => new RegExp(`#${id}(?![\\w-])`).test(sel)))).toEqual([]);
      // nothing outside the block paints the felt: no felt colour, and no gradient on the page itself
      for (const r of outside) {
        expect(r.decl, r.selectors.join(", ")).not.toMatch(/#0f3a28|#0a2a1d|#1f5a40|pk-felt/i);
        if (r.selectors.some((x) => /^(html|body|:root)\b/.test(x))) expect(r.decl, r.selectors.join(", ")).not.toMatch(/gradient|green/i);
      }
    }
    // the module sets no inline style and no style property of its own, so there is no way to paint outside the stylesheet
    expect(POKER_JS).not.toMatch(/\.style\b|\bstyle=|cssText|setAttribute\(\s*["']style/);
  });

  it("the Session selectors beside the Poker block are still there (in the page's own style or in the shared sheet it links)", () => {
    for (const html of [PARTICIPANT_HTML]) {
      // the shared sheet only counts while the page actually links it
      const linksShell = html.includes('<link rel="stylesheet" href="/session-shell.css">');
      const css = styleOutsideBlock(html) + (linksShell ? "\n" + read("public/session-shell.css") : "");
      const selectors = rulesOf(css.replace(/\/\*[\s\S]*?\*\//g, "")).flatMap((r) => r.selectors);
      for (const sessionSelector of [".card", ".option-btn", ".stepper", ".prompt-text", ".sr-only", ".winner-banner.tone-neutral"]) {
        expect(selectors, sessionSelector).toContain(sessionSelector);
      }
    }
  });

  it("keeps the retained .msg rules and the --good/--bad tokens unchanged (whitespace aside) in both pages, and the Poker block overrides every property they declare", () => {
    const RETAINED = [".msg { font-size: 13px; color: var(--muted); margin: 10px 0 0; line-height: 1.5; }", ".msg.error { color: var(--bad); }", ".msg.success { color: var(--good); }", "--good: #4ade80; --bad: #f87171;"];
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const outside = styleOutsideBlock(html).replace(/\s+/g, " ");
      for (const rule of RETAINED) expect(outside, rule).toContain(rule);
      // inside Poker the retained .msg is fully overridden (same properties, higher specificity), and .msg.error too
      const rules = pokerRules(html);
      const poker = rules.find((r) => r.selectors.includes(".pk-root .msg"))!.decl;
      for (const property of ["font-size", "color", "margin", "line-height"]) expect(poker, property).toContain(`${property}:`);
      expect(rules.find((r) => r.selectors.includes(".pk-root .msg.error"))!.decl).toContain("color:");
      // .msg.success ties .pk-root .msg on specificity and loses only on source order, so the Poker block must come later
      expect(html.indexOf(".msg.success {")).toBeLessThan(html.indexOf("/* POKER-PLAYER-TABLE-UI:BEGIN"));
    }
    // and the module never emits a success message, which is the only way that tie could show
    expect(POKER_JS).not.toMatch(/msg success/);
  });

  it("the module is the only place Poker markup is produced: both pages still just call it", () => {
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      expect(html).toContain('<script src="/pokerParticipant.js"></script>');
      expect(html).toContain("PokerParticipant.renderPokerTable(");
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 9. participant.html, loaded whole: the shared page still routes Poker and Session separately
// ---------------------------------------------------------------------------------------------------------------------------------

type PageOptions = {
  runtime: "POKER_TABLE" | "SESSION" | null; table?: Table; sessionReply?: Reply; seat?: object; auth?: object;
  /** What the leave route answers (default: 200, chair 0). `offline` makes the request itself fail. */
  leave?: Reply | "offline";
  /** The key host.html keeps in the creator's own tab. */
  creatorKey?: object;
  /** What the table's seats list answers, and how the join answers (the seat choice). */
  seats?: object;
  join?: (call: Call) => Reply;
};

async function loadParticipantPage({ runtime, table, sessionReply, seat = SEAT, auth, leave, creatorKey, seats, join }: PageOptions) {
  const calls: Call[] = [];
  const dom = new JSDOM(PARTICIPANT_HTML, {
    url: "http://localhost/participant.html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: quiet(),
    beforeParse(window) {
      const w = window as any;
      w.scrollTo = () => {}; // jsdom does not implement it; the page calls it when it shows a panel
      if (auth) w.UrbanoAuth = auth; // the shared sign-in client, as the page finds it when it opens
      if (creatorKey) w.sessionStorage.setItem("urbano_poker_host", JSON.stringify(creatorKey));
      if (runtime === "POKER_TABLE") {
        w.sessionStorage.setItem("urbano_gaming_active_runtime_type", "POKER_TABLE");
        w.sessionStorage.setItem("urbano_poker_seat", JSON.stringify(seat));
      } else if (runtime === "SESSION") {
        w.sessionStorage.setItem("urbano_gaming_active_runtime_type", "SESSION");
        w.sessionStorage.setItem("urbano_gaming_dev_harness_participant", JSON.stringify({ sessionId: "sess-1", participantId: "p-1", participantToken: "tok", displayName: "Pat" }));
      }
      w.fetch = (url: string, init: any = {}) => {
        const call: Call = { url: String(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined };
        calls.push(call);
        const reply = (r: Reply) => Promise.resolve({ status: r.status, json: async () => r.json });
        if (seats && /\/api\/gaming\/poker\/tables\/[^/]+\/seats$/.test(call.url)) return reply({ status: 200, json: seats });
        if (join && call.method === "POST" && /\/api\/gaming\/poker\/tables\/[^/]+\/join$/.test(call.url)) return reply(join(call));
        if (/\/api\/gaming\/poker\/tables\/[^/]+\/leave$/.test(call.url)) {
          if (leave === "offline") return Promise.reject(new TypeError("offline"));
          return reply(leave ?? { status: 200, json: { seatNumber: 0 } });
        }
        if (/\/api\/gaming\/poker\/tables\/[^/]+$/.test(call.url) && table) return reply(table.getReply ?? { status: 200, json: table.state });
        if (/\/api\/sessions\/sess-1$/.test(call.url) && sessionReply) return reply(sessionReply);
        return reply({ status: 404, json: { error: "not available in this test" } });
      };
      w.eval(SESSION_SYNC_JS);
      w.eval(POKER_JS);
    },
  });
  windows.push(dom.window);
  return { win: dom.window as any, doc: dom.window.document, calls };
}

describe("participant.html (whole page)", () => {
  it("restores a Poker seat: the Poker panel shows the table through the shared module and Session UI stays out of the way", async () => {
    const { win, doc, calls } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(turnState()) });
    const container = doc.getElementById("poker-container")!;
    await until(() => container.querySelector("#poker-chrome .pk-pot-value") !== null, "Poker table rendered");
    // the page's own exit button is the next sibling of the Poker container, and the Poker block gives it a 44px touch target;
    // while the table is on, whoever sits at it stays at it: the button is there for when it is over, and not shown
    const exit = doc.querySelector("#poker-container ~ .btn-ghost") as HTMLElement;
    expect(exit.id).toBe("btn-poker-exit");
    expect(exit.textContent).toContain("Join a different room");
    expect(exit.style.display).toBe("none");
    // and it is hidden from the first paint, before the table has been drawn once (the page's own markup, scripts not run)
    expect(PARTICIPANT_HTML).toMatch(/<button[^>]*id="btn-poker-exit"[^>]*style="display:none;/);
    expect(win.getComputedStyle(exit).minHeight).toBe("44px");
    expect((doc.getElementById("poker-panels") as HTMLElement).style.display).toBe("block");
    expect((doc.getElementById("game-panels") as HTMLElement).style.display).not.toBe("block");
    expect(container.classList.contains("pk-root")).toBe(true);
    expect(actionNames(container)).toEqual(["FOLD", "CALL", "RAISE", "ALL_IN"]);
    expect(calls.some((c) => /\/api\/sessions\//.test(c.url))).toBe(false);
    expect(doc.getElementById("btn-poker-exit")!.textContent).toContain("Join a different room");
    // the way to leave a table that has not started is a button of its own, also hidden from the first paint
    const leave = doc.getElementById("btn-poker-leave") as HTMLElement;
    expect(leave.textContent).toContain("Leave the table");
    expect(leave.className).toContain("btn-ghost");
    expect(leave.style.display).toBe("none");
    expect(PARTICIPANT_HTML).toMatch(/<button[^>]*id="btn-poker-leave"[^>]*style="display:none;/);
    expect(win.getComputedStyle(leave).minHeight).toBe("44px");
  });

  it("the page's own poller keeps a typed amount, and a failed poll keeps the table and blocks actions", async () => {
    const t = newTable(turnState());
    const { win, doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: t });
    const container = doc.getElementById("poker-container")!;
    await until(() => container.querySelector("#amount-input") !== null, "Poker table rendered");
    const field = input(container);
    field.value = "91";
    await win.eval("pokerSync.refreshNow()");
    await until(() => true, "poll");
    expect(input(container)).toBe(field);
    expect(field.value).toBe("91");

    t.getReply = { status: 500, json: { error: "Server error." } };
    await win.eval("pokerSync.refreshNow()");
    await until(() => !(container.querySelector("#poker-notice") as HTMLElement).hidden, "notice");
    expect(actions(container).every((b) => b.disabled)).toBe(true);
    expect(input(container)).toBe(field);
    expect(field.value).toBe("91");
  });

  it("poker-table.html (the standalone page) renders the same table through the same module", async () => {
    const dom = new JSDOM(POKER_TABLE_HTML, {
      url: "http://localhost/poker-table.html",
      runScripts: "dangerously",
      pretendToBeVisual: true,
      virtualConsole: quiet(),
      beforeParse(window) {
        const w = window as any;
        w.scrollTo = () => {};
        w.sessionStorage.setItem("urbano_poker_seat", JSON.stringify(SEAT));
        installFetch(w, newTable(turnState()));
        w.eval(SESSION_SYNC_JS);
        w.eval(POKER_JS);
      },
    });
    windows.push(dom.window);
    const doc = dom.window.document;
    const container = doc.getElementById("table-card")!;
    await until(() => container.querySelector(".pk-pot-value") !== null, "table rendered");
    expect(container.classList.contains("pk-root")).toBe(true);
    expect(actionNames(container)).toEqual(["FOLD", "CALL", "RAISE", "ALL_IN"]);
    expect((doc.getElementById("join-card") as HTMLElement).style.display).toBe("none");
    expect((doc.getElementById("table-card") as HTMLElement).style.display).toBe("block");
  });

  it("restores a Session: the Poker panel stays hidden, no Poker request is made, and no Poker styling hook is applied on load", async () => {
    const session = {
      sessionId: "sess-1", state: "LOBBY_OPEN", participants: [{ participantId: "p-1", displayName: "Pat" }], interactions: [], currentInteraction: null,
      title: "Synthetic", roomCode: "ABC234",
    };
    const { doc, calls } = await loadParticipantPage({ runtime: "SESSION", sessionReply: { status: 200, json: session } });
    await until(() => calls.some((c) => /\/api\/sessions\/sess-1$/.test(c.url)), "Session fetched");
    // the Session itself was restored: its panels are shown and the join form is not (so this is not just the untouched markup)
    await until(() => (doc.getElementById("game-panels") as HTMLElement).style.display === "block", "Session panels shown");
    expect((doc.getElementById("join-panel") as HTMLElement).style.display).toBe("none");
    expect((doc.getElementById("poker-panels") as HTMLElement).style.display).toBe("none");
    expect(calls.some((c) => /\/api\/gaming\/poker\//.test(c.url))).toBe(false);
    expect(doc.querySelector(".pk-root")).toBeNull();
    expect(doc.getElementById("poker-container")!.innerHTML).toBe("");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 10. The casino table: five places, cards dealt one by one (each exactly once), the seat choice, and the playing host
// ---------------------------------------------------------------------------------------------------------------------------------

const spot = (container: Element, n: number) => container.querySelector<HTMLElement>(`#poker-chrome .pk-spot.pk-p${n}`)!;
const spotCards = (container: Element, n: number) => Array.from(spot(container, n).querySelectorAll<HTMLElement>(".playing-card"));
const boardCards = (container: Element) => Array.from(container.querySelectorAll<HTMLElement>(".board-cards > .playing-card"));
const holeCards = (container: Element) => Array.from(container.querySelectorAll<HTMLElement>(".hole-cards > .playing-card"));
/** The card's turn in the dealing queue, or null when it is not animated. */
const turnOf = (card: Element) => {
  const found = /(?:^| )pk-d(\d+)(?: |$)/.exec(card.className);
  return found ? Number(found[1]) : null;
};
const moving = (container: Element) => Array.from(container.querySelectorAll(".pk-deal, .pk-flip, .pk-throwing"));
const throwsOf = (container: Element) => /pk-throws-(\d+)/.exec(container.querySelector(".pk-dealer-art")!.className)?.[1] ?? null;

/** A new hand at a table of three: seats 0, 1 and 3 (seat 2 is empty), the dealer button at `dealer`. */
function freshHand(dealer: number, o: Record<string, unknown> = {}) {
  const seats = [0, 1, 3].map((n) => seat(n, ["Maya", "Sam", "", "Alex"][n], { isDealer: n === dealer }));
  return state({ currentHandId: "hand-2", currentHandOrdinal: 5, street: "PRE_FLOP", board: [], pot: 15, seats, myHoleCards: ["9S", "9H"], ...o });
}
const idleTable = () => state({ currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, seats: [seat(0, "Maya"), seat(1, "Sam"), seat(3, "Alex")] });

describe("six places around the table", () => {
  it("has six places in fixed positions, seat 1 first, empty ones looking empty and the viewer's own marked", async () => {
    const { container } = await mount(newTable(freshHand(0)));
    const places = Array.from(container.querySelectorAll<HTMLElement>("#poker-chrome .pk-spot"));
    expect(places.map((p) => /pk-p(\d)/.exec(p.className)![1])).toEqual(["0", "1", "2", "3", "4", "5"]);
    expect(places.map((p) => p.getAttribute("aria-label"))).toEqual(["Seat 1: Maya (you)", "Seat 2: Sam", "Seat 3: empty", "Seat 4: Alex", "Seat 5: empty", "Seat 6: empty"]);
    expect(places.map((p) => p.classList.contains("is-empty"))).toEqual([false, false, true, false, true, true]);
    expect(places.map((p) => p.classList.contains("is-me"))).toEqual([true, false, false, false, false, false]);
    expect(spot(container, 2).querySelectorAll(".playing-card, .pk-spot-name, .pk-spot-chips")).toHaveLength(0);
    expect(text(spot(container, 1), ".pk-spot-initial")).toBe("S");
    expect(text(spot(container, 1), ".pk-spot-name")).toBe("Sam");
    expect(spot(container, 1).querySelectorAll(".playing-card.face-down")).toHaveLength(2);
  });

  it("seat 1 is at the right end and seat 6 at the left, the ends higher than the middle, in both pages", () => {
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const rules = pokerRules(html);
      const all = (n: number) => rules.filter((r) => r.selectors.includes(`.pk-root .pk-p${n}`)).map((r) => r.decl).join(" ");
      const column = (n: number) => Number(/grid-column:\s*(\d)/.exec(all(n))![1]);
      const drop = (n: number) => Number(/margin-top:\s*(\d+)px/.exec(all(n))?.[1] ?? 0);
      expect([0, 1, 2, 3, 4, 5].map(column)).toEqual([6, 5, 4, 3, 2, 1]);
      expect(drop(0)).toBe(drop(5));
      expect(drop(1)).toBe(drop(4));
      expect(drop(2)).toBe(drop(3));
      expect(drop(1)).toBeGreaterThan(drop(0));
      expect(drop(2)).toBeGreaterThan(drop(1));
      expect(rules.find((r) => r.selectors.includes(".pk-root .pk-ring"))!.decl).toContain("repeat(6, minmax(0, 1fr))");
      // A place is narrow with six of them: the little labels (a bet, all-in, "Ganador") stay on one line instead of breaking a word.
      const mark = rules.find((r) => r.selectors.includes(".pk-root .pk-spot-mark"))!.decl;
      expect(mark).toContain("white-space: nowrap");
      expect(mark).not.toContain("overflow-wrap");
    }
  });

  it("shows chips, the dealer button, the turn, a fold, an all-in and the chips bet this round at the places", async () => {
    const seats = [
      seat(0, "Maya", { isCurrentActor: true, committedThisHand: 5, committedThisStreet: 5 }),
      seat(1, "Sam", { allIn: true, committedThisHand: 1000, committedThisStreet: 1000 }),
      seat(2, "Alex", { isDealer: true, folded: true }),
      seat(3, "Jordan", { inCurrentHand: false }),
    ];
    const { container } = await mount(newTable(state({ street: "PRE_FLOP", board: [], pot: 1005, seats, myLegalActions: FACING })));
    expect(spot(container, 0).classList.contains("is-turn")).toBe(true);
    expect(text(spot(container, 0), ".pk-spot-chips")).toBe("995 chips");
    expect(text(spot(container, 0), ".pk-spot-mark.is-bet")).toBe("Bet 5");
    expect(text(spot(container, 1), ".pk-spot-mark.is-allin")).toBe("All-in");
    expect(spot(container, 2).classList.contains("is-folded")).toBe(true);
    expect(spot(container, 2).querySelectorAll(".playing-card")).toHaveLength(0);
    expect(text(spot(container, 2), ".pk-spot-button span[aria-hidden]")).toBe("D");
    expect(container.querySelectorAll(".pk-spot-button")).toHaveLength(1);
    expect(spot(container, 3).classList.contains("is-waiting")).toBe(true);
    expect(spot(container, 3).querySelectorAll(".playing-card")).toHaveLength(0);
  });

  it("at showdown the places show the revealed cards, and gold follows the same evidence as the result card", async () => {
    const show = await mount(newTable(showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS)));
    expect([0, 1, 2, 3].map((n) => spot(show.container, n).classList.contains("is-winner"))).toEqual([false, true, false, false]);
    expect(spotCards(show.container, 1).map((c) => c.getAttribute("aria-label"))).toEqual(["Ace of hearts", "King of hearts"]);
    expect(spotCards(show.container, 3)).toHaveLength(0);
    const folds = await mount(newTable(foldWinState(["Maya", "Sam", "Alex", "Jordan"], 1)));
    expect(Array.from(folds.container.querySelectorAll(".pk-spot.is-winner")).map((e) => e.getAttribute("aria-label"))).toEqual(["Seat 2: Sam"]);
    const unclear = await mount(newTable(resultState([{ amount: 300, payouts: [{ seatNumber: 1, amount: 300 }] }])));
    expect(unclear.container.querySelectorAll(".pk-spot.is-winner")).toHaveLength(0);
  });

  it("names at the places are text: an unescaped copy is caught", async () => {
    const hostile = HOSTILE[0].value;
    const safe = await mount(newTable(waitingState(["Maya", hostile, "Alex"])));
    expect(violations(safe.container)).toEqual([]);
    expect(spot(safe.container, 1).querySelector(".pk-spot-name")!.textContent).toBe(hostile);
    expect(spot(safe.container, 1).getAttribute("aria-label")).toBe(`Seat 2: ${hostile}`);
    const unsafe = unsafeCopy(POKER_JS, '<span class="pk-spot-name" aria-hidden="true">${escapeHtml(player.displayName)}</span>` +\n        (me', '<span class="pk-spot-name" aria-hidden="true">${player.displayName}</span>` +\n        (me');
    const { container } = await mountWith(unsafe, newTable(waitingState(["Maya", hostile, "Alex"])));
    expect(violations(container)).toEqual(expect.arrayContaining(["unexpected <img>", "<img> carries onerror"]));
  });
});

describe("dealing", () => {
  it("a first render (a reload, a late join, a container used again) replays nothing", async () => {
    for (const s of [freshHand(0), turnState(), showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS)]) {
      const { container, render } = await mount(newTable(s));
      expect(moving(container)).toHaveLength(0);
      container.innerHTML = ""; // "Join a different room", then back
      await render();
      expect(boardCards(container).length + holeCards(container).length).toBeGreaterThan(0);
      expect(moving(container)).toHaveLength(0);
    }
  });

  it("a new hand goes round the places twice starting after the dealer button, then the player's two cards turn face up", async () => {
    const t = newTable(idleTable());
    const { container, render } = await mount(t);
    t.state = freshHand(1); // the button at seat 1, so the deal starts at seat 3, then 0, then 1
    await render();
    expect(spotCards(container, 3).map(turnOf)).toEqual([0, 3]);
    expect(spotCards(container, 0).map(turnOf)).toEqual([1, 4]);
    expect(spotCards(container, 1).map(turnOf)).toEqual([2, 5]);
    expect(spotCards(container, 3).every((c) => c.classList.contains("pk-deal") && c.classList.contains("face-down"))).toBe(true);
    expect(holeCards(container).map(turnOf)).toEqual([6, 7]);
    expect(holeCards(container).every((c) => c.classList.contains("pk-flip"))).toBe(true);
    expect(holeCards(container).map((c) => c.getAttribute("aria-label"))).toEqual(["Nine of spades", "Nine of hearts"]);
    expect(throwsOf(container)).toBe("6");
  });

  it("the flop is three cards one after another, then the turn and the river each alone", async () => {
    const t = newTable(freshHand(0));
    const { container, render } = await mount(t);
    t.state = freshHand(0, { street: "FLOP", board: ["AS", "KD", "7C"] });
    await render();
    expect(boardCards(container).map(turnOf)).toEqual([0, 1, 2, null, null]);
    expect(throwsOf(container)).toBe("3");
    const flop = boardCards(container).slice(0, 3);
    t.state = freshHand(0, { street: "TURN", board: ["AS", "KD", "7C", "2H"] });
    await render();
    expect(flop.every((c, i) => boardCards(container)[i] === c)).toBe(true); // the same elements: neither restarted nor cut
    expect(boardCards(container).map(turnOf)).toEqual([0, 1, 2, 0, null]);
    expect(throwsOf(container)).toBe("1");
    const fourth = boardCards(container)[3];
    t.state = freshHand(0, { street: "RIVER", board: FULL_BOARD });
    await render();
    expect(boardCards(container)[3]).toBe(fourth);
    expect(boardCards(container).map(turnOf)).toEqual([0, 1, 2, 0, 0]);
  });

  it("a board that jumps several cards at once (all-in) deals them one by one", async () => {
    const t = newTable(freshHand(0));
    const { container, render } = await mount(t);
    t.state = freshHand(0, { street: "COMPLETE", board: FULL_BOARD });
    await render();
    expect(boardCards(container).map(turnOf)).toEqual([0, 1, 2, 3, 4]);
    expect(throwsOf(container)).toBe("5");
  });

  it("each card animates exactly once: more polls, a fold, a bet or a failed poll leave the very same elements alone", async () => {
    const t = newTable(idleTable());
    const { container, render } = await mount(t);
    t.state = freshHand(0);
    await render();
    const cards = () => [...spotCards(container, 0), ...spotCards(container, 1), ...holeCards(container)];
    const before = cards();
    const classes = before.map((c) => c.className);
    const art = container.querySelector(".pk-dealer-art")!;
    let added = 0;
    const observer = new (container.ownerDocument.defaultView as any).MutationObserver((records: any[]) => {
      for (const r of records) added += r.addedNodes.length;
    });
    await render();
    observer.observe(container.querySelector("#poker-chrome")!, { childList: true, subtree: true });
    await render();
    await tick();
    expect(added).toBe(0); // an unchanged response touches no element of the table
    // somebody else folds, bets, and it is another seat's turn: their places change, nobody else's cards do
    const changed = freshHand(0) as any;
    changed.seats[2].folded = true;
    changed.seats[1].isCurrentActor = true;
    changed.seats[1].committedThisStreet = 20;
    changed.pot = 35;
    t.state = changed;
    await render();
    t.online = false;
    await render();
    t.online = true;
    await render();
    expect(cards().every((c, i) => c === before[i])).toBe(true);
    expect(cards().map((c) => c.className)).toEqual(classes);
    expect(container.querySelector(".pk-dealer-art")).toBe(art);
    expect(spotCards(container, 3)).toHaveLength(0);
    observer.disconnect();
  });

  it("text the translator has rewritten does not make anything look changed", async () => {
    const t = newTable(idleTable());
    const { container, render } = await mount(t);
    t.state = freshHand(0, { street: "FLOP", board: ["AS", "KD", "7C"] });
    await render();
    const cards = [...boardCards(container), ...holeCards(container), ...spotCards(container, 1)];
    const rewrite = (el: Element) => {
      for (const node of Array.from(el.childNodes)) if (node.nodeType === 3) node.nodeValue = `es:${node.nodeValue}`;
      const label = el.getAttribute("aria-label");
      if (label) el.setAttribute("aria-label", `es:${label}`);
    };
    container.querySelectorAll("#poker-chrome *").forEach(rewrite);
    await render();
    expect([...boardCards(container), ...holeCards(container), ...spotCards(container, 1)].every((c, i) => c === cards[i])).toBe(true);
    expect(spot(container, 1).getAttribute("aria-label")).toBe("es:Seat 2: Sam");
  });

  it("the next hand deals again, on new elements, even though its face-down cards look the same", async () => {
    const t = newTable(freshHand(0));
    const { container, render } = await mount(t);
    const old = spotCards(container, 1);
    t.state = freshHand(1, { currentHandId: "hand-3", myHoleCards: ["9S", "9H"] });
    await render();
    expect(spotCards(container, 1).some((c) => old.includes(c))).toBe(false);
    expect(spotCards(container, 1).map(turnOf)).toEqual([2, 5]);
  });

  it("without keeping unchanged elements, a second poll would restart the deal (the check above is what catches that)", async () => {
    const source = unsafeCopy(POKER_JS, "if (was.outerHTML === next.outerHTML) return;", "if (was.outerHTML === next.outerHTML) { onScreen.replaceWith(adopt(next)); return; }");
    const t = newTable(idleTable());
    const { win, container } = await mountWith(source, t);
    t.state = freshHand(0);
    await win.PokerParticipant.renderPokerTable(container, SEAT);
    const first = holeCards(container)[0];
    await win.PokerParticipant.renderPokerTable(container, SEAT);
    expect(holeCards(container)[0]).not.toBe(first);
  });

  it("a full table of six deals twelve cards in order, and every turn in the queue has a delay in the stylesheet", async () => {
    const six = [0, 1, 2, 3, 4, 5];
    const t = newTable(state({ currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, seats: six.map((n) => seat(n, `P${n}`)) }));
    const { container, render } = await mount(t);
    t.state = state({ currentHandId: "hand-2", street: "COMPLETE", board: FULL_BOARD, seats: six.map((n) => seat(n, `P${n}`, { isDealer: n === 5 })) });
    await render();
    expect(six.map((n) => spotCards(container, n).map(turnOf))).toEqual([[0, 6], [1, 7], [2, 8], [3, 9], [4, 10], [5, 11]]);
    expect(holeCards(container).map(turnOf)).toEqual([12, 13]);
    expect(boardCards(container).map(turnOf)).toEqual([14, 15, 16, 17, 18]);
    expect(throwsOf(container)).toBe("17");
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const rules = pokerRules(html);
      for (let i = 0; i <= 18; i++) expect(rules.some((r) => r.selectors.includes(`.pk-root .pk-d${i}`) && /animation-delay/.test(r.decl)), `pk-d${i}`).toBe(true);
      for (let i = 1; i <= 17; i++) expect(rules.some((r) => r.selectors.includes(`.pk-root .pk-throws-${i}`)), `pk-throws-${i}`).toBe(true);
    }
  });
});

describe("choosing a seat", () => {
  const seatsReply = (taken: Array<[number, string]>, maxSeats = 6) => ({ maxSeats, seats: taken.map(([seatNumber, displayName]) => ({ seatNumber, displayName })) });
  async function picker(reply: unknown, onPick: (n: number) => unknown = () => {}) {
    const t = newTable(reply);
    const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", virtualConsole: quiet() });
    windows.push(dom.window);
    const win = dom.window as any;
    const calls = installFetch(win, t);
    win.eval(POKER_JS);
    const container = win.document.getElementById("c") as HTMLElement;
    const draw = (roomCode = "ABC234") => win.PokerParticipant.renderSeatPicker(container, { roomCode, onPick }) as Promise<unknown>;
    await draw();
    return { win, container, calls, draw, table: t };
  }
  const free = (c: Element) => Array.from(c.querySelectorAll<HTMLButtonElement>("button[data-seat]"));

  it("asks for the seats without any token, offers the free ones as labelled buttons and shows who holds the others", async () => {
    const { container, calls } = await picker(seatsReply([[1, "Sam"], [3, "Alex"]]));
    expect(calls.map((c) => [c.method, c.url, c.headers.authorization])).toEqual([["GET", "/api/gaming/poker/tables/ABC234/seats", undefined]]);
    expect(free(container).map((b) => b.getAttribute("aria-label"))).toEqual(["Sit in seat 1", "Sit in seat 3", "Sit in seat 5", "Sit in seat 6"]);
    expect(Array.from(container.querySelectorAll(".pk-spot.is-taken")).map((e) => e.getAttribute("aria-label"))).toEqual(["Seat 2: Sam", "Seat 4: Alex"]);
    expect(Array.from(container.querySelectorAll(".pk-spot-name")).map((e) => e.textContent)).toEqual(["Sam", "Alex"]);
    expect(violations(container)).toEqual([]);
  });

  it("a tap reports the seat number (0 to 5), and a second tap while the join is pending chooses nothing", async () => {
    const picked: number[] = [];
    let release!: () => void;
    const { container } = await picker(seatsReply([]), (n) => {
      picked.push(n);
      return new Promise<void>((resolve) => { release = resolve; });
    });
    free(container)[4].click();
    free(container)[0].click();
    expect(picked).toEqual([4]);
    release();
    await tick();
    free(container)[0].click();
    expect(picked).toEqual([4, 0]);
  });

  it("drawing again refreshes the places, keeps the untouched buttons, and says when the chosen seat was taken", async () => {
    const { container, draw, table } = await picker(seatsReply([]));
    const last = free(container)[5];
    free(container)[2].click();
    table.state = seatsReply([[2, "Robin"]]);
    await draw();
    expect(container.querySelectorAll("button[data-seat]")).toHaveLength(5);
    expect(free(container)[4]).toBe(last);
    expect(text(container, ".msg")).toBe("That seat was just taken. Pick another one.");
    await draw();
    expect(text(container, ".msg")).toBe("");
    expect(container.querySelectorAll(".pk-picker")).toHaveLength(1);
  });

  it("a full table says so; a table that cannot be read shows the server's words as text, with a way to try again", async () => {
    const full = await picker(seatsReply([0, 1, 2, 3, 4, 5].map((n) => [n, `P${n}`])));
    expect(free(full.container)).toHaveLength(0);
    expect(text(full.container, ".msg")).toBe("This Poker table is full.");
    const t = await picker(seatsReply([]));
    t.table.getReply = { status: 404, json: { error: HOSTILE[0].value } };
    await t.draw("ZZZ999");
    expect(violations(t.container)).toEqual([]);
    expect(t.container.querySelector(".msg")!.textContent).toBe(HOSTILE[0].value);
    expect(free(t.container)).toHaveLength(0);
    t.table.getReply = undefined;
    t.container.querySelector<HTMLButtonElement>("[data-retry]")!.click();
    await until(() => free(t.container).length === 6, "the seats after trying again");
  });

  it("an answer that arrives after the page put the choice away draws nothing", async () => {
    const { container, draw, table } = await picker(seatsReply([]));
    let answer!: (r: Reply) => void;
    table.get = () => new Promise<Reply>((resolve) => { answer = resolve; });
    const late = draw();
    container.innerHTML = "";
    answer({ status: 200, json: seatsReply([]) });
    await late;
    expect(container.innerHTML).toBe("");
  });

  it("join sends the chosen seat, and no seat at all when none was chosen", async () => {
    const { win, calls } = await picker(seatsReply([]));
    await win.PokerParticipant.joinPokerTable("ABC234", "Maya", 0);
    await win.PokerParticipant.joinPokerTable("ABC234", "Maya");
    expect(posts(calls).map((c) => c.body)).toEqual([{ displayName: "Maya", seatNumber: 0 }, { displayName: "Maya" }]);
  });

  describe("at a table that keeps each player's history", () => {
    const historyReply = (extra: Record<string, unknown> = {}) => ({ ...seatsReply([[1, "Sam"]]), recordsHistory: true, ...extra });
    const note = (c: Element) => c.querySelector("[data-history-note]") as HTMLElement;
    const signInButton = (c: Element) => c.querySelector("[data-sign-in]") as HTMLButtonElement;
    async function historyPicker(reply: unknown, extra: Record<string, unknown> = {}, onPick: (n: number, info?: unknown) => unknown = () => {}) {
      const t = newTable(reply);
      const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", virtualConsole: quiet() });
      windows.push(dom.window);
      const win = dom.window as any;
      const calls = installFetch(win, t);
      win.eval(POKER_JS);
      const container = win.document.getElementById("c") as HTMLElement;
      const options = { roomCode: "ABC234", onPick, ...extra };
      const draw = () => win.PokerParticipant.renderSeatPicker(container, options) as Promise<unknown>;
      await draw();
      return { win, container, calls, draw, table: t };
    }

    it("an ordinary table needs the account too: it says who the player would sit as, and tells the page the table keeps no history", async () => {
      const told: unknown[] = [];
      const { container } = await historyPicker(seatsReply([]), { accountName: async () => "Ana", signIn: () => {} }, (_n, info) => told.push(info));
      expect(note(container).hidden).toBe(false);
      expect(note(container).textContent).toBe("You will sit as Ana");
      expect(note(container).querySelector(".pk-history-name")!.textContent).toBe("Ana");
      expect(signInButton(container).hidden).toBe(true);
      free(container)[0].click();
      expect(told).toEqual([{ recordsHistory: false }]);
    });

    it("an ordinary table, signed out: says an account is needed (not the history rule) and offers to sign in", async () => {
      let opened = 0;
      const { container } = await historyPicker(seatsReply([]), { accountName: async () => "", signIn: () => (opened += 1) });
      expect(note(container).textContent).toBe("You need your URBANO account to sit down.");
      expect(signInButton(container).hidden).toBe(false);
      signInButton(container).click();
      expect(opened).toBe(1);
      // without a way to sign in the rule is still said, with no button
      const bare = await historyPicker(seatsReply([]));
      expect(note(bare.container).textContent).toBe("You need your URBANO account to sit down.");
      expect(signInButton(bare.container).hidden).toBe(true);
    });

    it("signed out: says the table needs the account, offers to sign in, and the button asks the page to open sign-in", async () => {
      let opened = 0;
      const { container } = await historyPicker(historyReply(), { accountName: async () => "", signIn: () => (opened += 1) });
      expect(note(container).hidden).toBe(false);
      expect(note(container).textContent).toBe("This table keeps each player's history, so you need your URBANO account to sit down.");
      expect(signInButton(container).hidden).toBe(false);
      signInButton(container).click();
      expect(opened).toBe(1);
      expect(free(container)).toHaveLength(5); // the seats are still drawn; the join itself asks for the account
    });

    it("signed in: says under whose name they would sit, as text, and offers no sign-in", async () => {
      const { container } = await historyPicker(historyReply(), { accountName: async () => HOSTILE[0].value, signIn: () => {} });
      expect(note(container).textContent).toBe(`This table keeps each player's history. You will sit as ${HOSTILE[0].value}`);
      expect(note(container).querySelector(".pk-history-name")!.textContent).toBe(HOSTILE[0].value);
      expect(violations(container)).toEqual([]);
      expect(signInButton(container).hidden).toBe(true);
    });

    it("a page with no way to sign in (the guest-only page) gets the rule without a button", async () => {
      const { container } = await historyPicker(historyReply());
      expect(note(container).textContent).toBe("This table keeps each player's history, so you need your URBANO account to sit down.");
      expect(signInButton(container).hidden).toBe(true);
    });

    it("a game that has started says that only players who were seated can come back", async () => {
      const { container } = await historyPicker(historyReply({ started: true }), { accountName: async () => "Ana", signIn: () => {} });
      expect(note(container).textContent).toBe("This game has already started. If you were playing, sign in and tap any free seat to come back to yours.");
    });

    it("a full table that has started gives the account that holds a seat a way back to it, and nobody else", async () => {
      const seats = Array.from({ length: 5 }, (_, n) => ({ seatNumber: n, displayName: n === 2 ? "Ana" : `P${n}` }));
      const full = { maxSeats: 5, seats, recordsHistory: true, started: true };
      const picked: number[] = [];
      const mine = await historyPicker(full, { accountName: async () => "Ana" }, (n) => picked.push(n));
      const back = mine.container.querySelector<HTMLButtonElement>("[data-recover]")!;
      expect(back.hidden).toBe(false);
      expect(mine.container.querySelector(".msg")!.textContent).toBe("");
      back.click();
      expect(picked).toEqual([2]);

      const other = await historyPicker(full, { accountName: async () => "Zoe" });
      expect(other.container.querySelector<HTMLButtonElement>("[data-recover]")!.hidden).toBe(true);
      expect(other.container.querySelector(".msg")!.textContent).toBe("This Poker table is full.");
    });

    it("tells the page, on a tap, that the table keeps history; drawing again after signing in changes the note", async () => {
      const told: unknown[] = [];
      let name = "";
      const { container, draw } = await historyPicker(historyReply(), { accountName: async () => name, signIn: () => {} }, (_n, info) => told.push(info));
      free(container)[0].click();
      expect(told).toEqual([{ recordsHistory: true }]);
      expect(signInButton(container).hidden).toBe(false);
      name = "Ana";
      await draw();
      expect(note(container).textContent).toContain("You will sit as");
      expect(signInButton(container).hidden).toBe(true);
    });

    it("a name that cannot be read counts as signed out, and the note changes to the ordinary rule when the table is not one with history", async () => {
      const { container, draw, table } = await historyPicker(historyReply(), {
        accountName: async () => {
          throw new Error("no account");
        },
        signIn: () => {},
      });
      expect(note(container).hidden).toBe(false);
      expect(signInButton(container).hidden).toBe(false);
      table.state = seatsReply([]);
      await draw();
      expect(note(container).textContent).toBe("You need your URBANO account to sit down.");
      expect(signInButton(container).hidden).toBe(false);
    });

    it("«My poker history» is offered only at a table with history, and only when the page can open it; a tap opens it", async () => {
      const link = (c: Element) => c.querySelector("[data-history-link]") as HTMLButtonElement;
      let opened = 0;
      const withHistory = await historyPicker(historyReply(), { accountName: async () => "Ana", signIn: () => {}, openHistory: () => (opened += 1) });
      expect(link(withHistory.container).hidden).toBe(false);
      expect(link(withHistory.container).textContent).toBe("My poker history");
      link(withHistory.container).click();
      expect(opened).toBe(1);

      // The same table, but the page gave no way to open it: nothing is offered that would do nothing.
      const noWay = await historyPicker(historyReply(), { accountName: async () => "Ana", signIn: () => {} });
      expect(link(noWay.container).hidden).toBe(true);

      // An ordinary table keeps nothing to show, so there is nothing to open.
      const ordinary = await historyPicker(seatsReply([]), { accountName: async () => "Ana", signIn: () => {}, openHistory: () => (opened += 1) });
      expect(link(ordinary.container).hidden).toBe(true);

      // A table that was a history table and is no longer drawn as one puts the link away again.
      withHistory.table.state = seatsReply([]);
      await withHistory.draw();
      expect(link(withHistory.container).hidden).toBe(true);
    });

    it("the join carries the account only when one is given, and leaves a blank name out then", async () => {
      const { win, calls } = await historyPicker(historyReply());
      await win.PokerParticipant.joinPokerTable("ABC234", "Maya", 0);
      await win.PokerParticipant.joinPokerTable("ABC234", "  ", 1, undefined, "account-token");
      await win.PokerParticipant.joinPokerTable("ABC234", "Maya", 2, undefined, "account-token");
      expect(posts(calls).map((c) => c.body)).toEqual([{ displayName: "Maya", seatNumber: 0 }, { seatNumber: 1 }, { displayName: "Maya", seatNumber: 2 }]);
      expect(posts(calls).map((c) => c.headers.authorization)).toEqual([undefined, "Bearer account-token", "Bearer account-token"]);
    });
  });
});

describe("the playing host", () => {
  const KEY = "urbano_poker_host";
  const hostKey = (pokerTableId = TABLE_ID) => JSON.stringify({ pokerTableId, roomCode: "ABC234", hostToken: "synthetic-host-token" });
  async function atTable(s: unknown, stored: string | null) {
    const t = newTable(s);
    const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", virtualConsole: quiet() });
    windows.push(dom.window);
    const win = dom.window as any;
    if (stored !== null) win.sessionStorage.setItem(KEY, stored);
    const calls = installFetch(win, t);
    win.eval(POKER_JS);
    const container = win.document.getElementById("c") as HTMLElement;
    const render = () => win.PokerParticipant.renderPokerTable(container, SEAT) as Promise<void>;
    await render();
    return { win, container, calls, render, table: t };
  }
  const host = (c: Element, command: "hand" | "close") => c.querySelector<HTMLButtonElement>(`#poker-host-controls [data-host="${command}"]`)!;
  const between = () => idleTable();

  it.each<[string, string | null]>([["no key", null], ["the key of another table", hostKey("another-table")], ["a damaged key", "{"]])("adds nothing with %s", async (_label, stored) => {
    const { container } = await atTable(between(), stored);
    expect(container.querySelector("#poker-host-controls")).toBeNull();
    expect(Array.from(container.children).map((c) => c.id)).toEqual(["poker-live", "poker-table", "poker-info"]);
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("with this table's key, offers Start game (then Continue) under the table only between hands, and End Table always", async () => {
    const { container, table, render } = await atTable(between(), hostKey());
    expect(Array.from(container.children).map((c) => c.id)).toEqual(["poker-live", "poker-room-code", "poker-table", "poker-host-controls", "poker-info"]);
    expect(host(container, "hand").textContent).toBe("Start game");
    expect([host(container, "hand").disabled, host(container, "close").disabled]).toEqual([false, false]);
    table.state = turnState();
    await render();
    // In the middle of a hand Continue waits; End Table does not (a table somebody stopped playing at must be possible to end).
    expect([host(container, "hand").disabled, host(container, "close").disabled]).toEqual([true, false]);
    table.state = showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS);
    await render();
    expect(host(container, "hand").textContent).toBe("Continue");
    expect(host(container, "hand").disabled).toBe(false);
    table.online = false;
    await render();
    expect([host(container, "hand").disabled, host(container, "close").disabled]).toEqual([true, false]);
    table.online = true;
    table.state = { ...(between() as any), closedAt: "x" };
    await render();
    expect(container.querySelector("#poker-host-controls")).toBeNull();
  });

  it("Start game posts with the host token, refreshes the table, and shows a refusal as a line of text", async () => {
    const { container, calls, table } = await atTable(between(), hostKey());
    table.post = async () => ({ status: 409, json: { error: "At least two seated players are required to deal a hand." } });
    host(container, "hand").click();
    await until(() => text(container, "#poker-host-controls .msg").startsWith("At least two"), "the refusal");
    expect(posts(calls)[0].url).toBe(`/api/gaming/poker/tables/${TABLE_ID}/hand`);
    expect(posts(calls)[0].headers.authorization).toBe("Bearer synthetic-host-token");
    expect(host(container, "hand").disabled).toBe(false);
    table.post = async () => {
      table.state = freshHand(0);
      return { status: 200, json: { pokerHandId: "hand-2", alreadyStarted: false } };
    };
    host(container, "hand").click();
    await until(() => container.querySelector(".hole-cards") !== null, "the dealt hand");
    await tick();
    expect(text(container, "#poker-host-controls .msg")).toBe("");
    expect(holeCards(container).every((c) => c.classList.contains("pk-flip"))).toBe(true);
    expect(host(container, "hand").disabled).toBe(true);
  });

  it("End Table asks first: cancelled, nothing is sent; confirmed, it posts with the host token", async () => {
    const { win, container, calls } = await atTable(between(), hostKey());
    const asked: string[] = [];
    win.confirm = (q: string) => { asked.push(q); return false; };
    host(container, "close").click();
    await tick();
    expect(asked).toEqual(["End this table? Players will no longer be able to join or start a new hand. This cannot be undone."]);
    expect(posts(calls)).toHaveLength(0);
    win.confirm = () => true;
    host(container, "close").click();
    await until(() => posts(calls).length === 1, "End Table request");
    expect(posts(calls)[0].url).toBe(`/api/gaming/poker/tables/${TABLE_ID}/close`);
    expect(posts(calls)[0].headers.authorization).toBe("Bearer synthetic-host-token");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 11. One table screen for everyone: who deals first, a late host, and the screen that is nobody's seat
// ---------------------------------------------------------------------------------------------------------------------------------

const HOST_TOKEN = "synthetic-host-token";
const HOST_VIEWER = { pokerTableId: TABLE_ID, hostToken: HOST_TOKEN, spectator: true };

/** A page with one container; `stored` is what the tab already holds under the host key. */
async function viewing(s: unknown, viewer: object = SEAT, stored: string | null = null, source = POKER_JS) {
  const t = newTable(s);
  const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", virtualConsole: quiet() });
  windows.push(dom.window);
  const win = dom.window as any;
  if (stored !== null) win.sessionStorage.setItem("urbano_poker_host", stored);
  const calls = installFetch(win, t);
  win.eval(source);
  const container = win.document.getElementById("c") as HTMLElement;
  const render = (who: object = viewer) => win.PokerParticipant.renderPokerTable(container, who) as Promise<void>;
  await render();
  return { win, container, calls, render, table: t };
}
const STORED_KEY = JSON.stringify({ pokerTableId: TABLE_ID, roomCode: "ABC234", hostToken: HOST_TOKEN, playing: true });
const startButton = (c: Element) => c.querySelector<HTMLButtonElement>('#poker-host-controls [data-host="hand"]')!;
const choices = (c: Element) => Array.from(c.querySelectorAll<HTMLButtonElement>("#poker-host-controls .pk-choice"));
const chosen = (c: Element) => choices(c).filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent);
const childIds = (c: Element) => Array.from(c.children).map((e) => e.id);

describe("who deals first", () => {
  it("before the first hand offers Automatic and each seated player as toggle buttons, without any select", async () => {
    const { container } = await viewing(idleTable(), SEAT, STORED_KEY);
    expect(container.querySelector<HTMLElement>(".pk-first-dealer")!.hidden).toBe(false);
    expect(text(container, ".pk-first-dealer .pk-title")).toBe("Who deals first?");
    expect(choices(container).map((b) => [b.textContent, b.getAttribute("aria-pressed"), b.type])).toEqual([
      ["Automatic", "true", "button"], ["Maya", "false", "button"], ["Sam", "false", "button"], ["Alex", "false", "button"],
    ]);
    expect(container.querySelector("select")).toBeNull();
    expect(violations(container)).toEqual([]);
  });

  it("Automatic sends no body; a chosen player is sent as dealerSeatNumber", async () => {
    const auto = await viewing(idleTable(), SEAT, STORED_KEY);
    startButton(auto.container).click();
    await until(() => posts(auto.calls).length === 1, "the first hand");
    expect(posts(auto.calls)[0].body).toBeUndefined();

    const picked = await viewing(idleTable(), SEAT, STORED_KEY);
    choices(picked.container)[3].click();
    expect(chosen(picked.container)).toEqual(["Alex"]);
    expect(posts(picked.calls)).toHaveLength(0); // choosing deals nothing
    startButton(picked.container).click();
    await until(() => posts(picked.calls).length === 1, "the first hand");
    expect(posts(picked.calls)[0].url).toBe(`/api/gaming/poker/tables/${TABLE_ID}/hand`);
    expect(posts(picked.calls)[0].body).toEqual({ dealerSeatNumber: 3 });
    expect(posts(picked.calls)[0].headers).toEqual({ authorization: `Bearer ${HOST_TOKEN}`, "content-type": "application/json" });
  });

  it("polls keep the choice and the same buttons; a newcomer is added; the choice is gone once a hand exists and Continue sends no body", async () => {
    const { container, render, table, calls } = await viewing(idleTable(), SEAT, STORED_KEY);
    choices(container)[2].click();
    const sam = choices(container)[2];
    await render();
    table.state = { ...(idleTable() as any), seats: [seat(0, "Maya"), seat(1, "Sam"), seat(2, "Robin"), seat(3, "Alex"), seat(4, "Broke", { stack: 0 })] };
    await render();
    expect(choices(container).map((b) => b.textContent)).toEqual(["Automatic", "Maya", "Sam", "Robin", "Alex"]); // no chips, no choice
    expect(choices(container)[2]).toBe(sam);
    expect(chosen(container)).toEqual(["Sam"]);
    table.state = showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS);
    await render();
    expect(container.querySelector<HTMLElement>(".pk-first-dealer")!.hidden).toBe(true);
    expect(choices(container)).toHaveLength(0);
    startButton(container).click();
    await until(() => posts(calls).length === 1, "the next hand");
    expect(posts(calls)[0].body).toBeUndefined();
  });

  it("a typed name on a choice button is text", async () => {
    const hostile = HOSTILE[0].value;
    const { container } = await viewing({ ...(idleTable() as any), seats: [seat(0, hostile), seat(1, "Sam")] }, SEAT, STORED_KEY);
    expect(violations(container)).toEqual([]);
    expect(container.querySelector(".pk-choice-name")!.textContent).toBe(hostile);
  });
});

describe("a host who has not continued", () => {
  const over = (continueAvailableInMs?: number | null) => ({ ...(showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS) as any), continueAvailableInMs });
  const late = (c: Element) => c.querySelector<HTMLButtonElement>("#poker-continue button");

  it.each<[string, number | null | undefined]>([["no field", undefined], ["not applicable", null], ["still waiting", 12000], ["one millisecond left", 1]])("shows nothing to another seat: %s", async (_label, value) => {
    const { container } = await viewing(over(value));
    expect(container.querySelector("#poker-continue")).toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("at 0 another seated player gets Continue with the reason, and deals with their own token and no body", async () => {
    const { container, calls, table } = await viewing(over(0));
    expect(childIds(container)).toEqual(["poker-live", "poker-table", "poker-continue", "poker-info"]);
    expect(text(container, "#poker-continue p.pk-continue-line")).toBe("The host hasn't continued. Anyone at the table can deal.");
    expect(late(container)!.textContent).toBe("Continue");
    table.post = async () => {
      table.state = { ...(freshHand(0) as any), continueAvailableInMs: null };
      return { status: 200, json: { pokerHandId: "hand-2" } };
    };
    late(container)!.click();
    late(container)!.click();
    await until(() => container.querySelector("#poker-continue") === null, "the dealt hand");
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0].url).toBe(`/api/gaming/poker/tables/${TABLE_ID}/hand`);
    expect(posts(calls)[0].headers).toEqual({ authorization: `Bearer ${SEAT_TOKEN}` });
    expect(posts(calls)[0].body).toBeUndefined();
    expect(holeCards(container).every((c) => c.classList.contains("pk-flip"))).toBe(true);
  });

  it("shows a refusal as text, and cannot be pressed while the table is out of date", async () => {
    const { container, table, render } = await viewing(over(0));
    table.post = async () => ({ status: 403, json: { error: "The host can still deal the next hand." } });
    late(container)!.click();
    await until(() => text(container, "#poker-continue .msg") === "The host can still deal the next hand.", "the refusal");
    expect(late(container)!.disabled).toBe(false);
    table.online = false;
    await render();
    expect(late(container)!.disabled).toBe(true);
    table.online = true;
    await render();
    expect(late(container)!.disabled).toBe(false);
  });

  it("the creator's own tab keeps its own Continue and gets no second one; a closed table offers nothing", async () => {
    const creator = await viewing(over(0), SEAT, STORED_KEY);
    expect(creator.container.querySelector("#poker-continue")).toBeNull();
    expect(startButton(creator.container).textContent).toBe("Continue");
    const closed = await viewing({ ...over(0), closedAt: "x" });
    expect(closed.container.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("joining as the creator, and a payee who is no longer listed", () => {
  it("join carries the host token only when there is one", async () => {
    const { win, calls } = await viewing(idleTable());
    await win.PokerParticipant.joinPokerTable("ABC234", "Maya", 2, HOST_TOKEN);
    await win.PokerParticipant.joinPokerTable("ABC234", "Maya", undefined, HOST_TOKEN);
    await win.PokerParticipant.joinPokerTable("ABC234", "Maya", 2, null);
    expect(posts(calls).map((c) => c.body)).toEqual([
      { displayName: "Maya", seatNumber: 2, hostToken: HOST_TOKEN }, { displayName: "Maya", hostToken: HOST_TOKEN }, { displayName: "Maya", seatNumber: 2 },
    ]);
  });

  it("is named by the seat number people see (1 to 5)", async () => {
    const { container } = await viewing(resultState([{ amount: 300, eligibleSeatNumbers: [0, 4], payouts: [{ seatNumber: 4, amount: 300 }] }], {}));
    expect(text(container, ".pk-payee")).toBe("Seat 5 received 300 chips");
  });
});

describe("the screen that is nobody's seat (a creator who only hosts)", () => {
  it("draws the same table with the host token: the room code large, the creator's buttons, no own hand and no action, whatever is sent", async () => {
    // even a response that carried a hand and legal actions would draw neither
    const { container, calls } = await viewing(turnState(), HOST_VIEWER);
    expect(calls.map((c) => [c.method, c.headers.authorization])).toEqual([["GET", `Bearer ${HOST_TOKEN}`]]);
    expect(container.classList.contains("pk-spectator")).toBe(true);
    expect(childIds(container)).toEqual(["poker-live", "poker-room-code", "poker-table", "poker-host-controls", "poker-info"]);
    expect(text(container, "#poker-room-code .pk-code-value")).toBe("ABC234");
    expect(container.querySelector(".hole-cards, .action-btn, input, .pk-spot.is-me, .pk-spot-you")).toBeNull();
    expect(container.querySelectorAll("#poker-chrome .pk-spot")).toHaveLength(6);
    expect(text(container, ".pk-turn")).toBe("Waiting for Maya to act");
    expect(allText(container)).not.toContain("(you)");
    expect(startButton(container).textContent).toBe("Continue");
    expect(startButton(container).disabled).toBe(true);
    expect(violations(container)).toEqual([]);
  });

  it("starts the game with the chosen dealer, and deals the places one by one", async () => {
    const { container, calls, table } = await viewing(idleTable(), HOST_VIEWER);
    expect(text(container, ".pk-turn")).toBe("Tap Start game below.");
    choices(container)[2].click();
    table.post = async () => {
      table.state = freshHand(1, { myHoleCards: null });
      return { status: 200, json: { pokerHandId: "hand-2" } };
    };
    startButton(container).click();
    await until(() => spotCards(container, 1).length === 2, "the dealt hand");
    expect(posts(calls)[0].headers.authorization).toBe(`Bearer ${HOST_TOKEN}`);
    expect(posts(calls)[0].body).toEqual({ dealerSeatNumber: 1 });
    expect([3, 0, 1].map((n) => spotCards(container, n).map(turnOf))).toEqual([[0, 3], [1, 4], [2, 5]]);
  });

  it("a closed table loses the code and the buttons; the same container used for a seat afterwards is an ordinary table", async () => {
    const { container, table, render } = await viewing(idleTable(), HOST_VIEWER);
    table.state = { ...(idleTable() as any), closedAt: "x" };
    await render();
    expect(childIds(container)).toEqual(["poker-live", "poker-table", "poker-info"]);
    container.innerHTML = "";
    table.state = turnState();
    await render(SEAT);
    expect(container.classList.contains("pk-spectator")).toBe(false);
    expect(childIds(container)).toEqual(["poker-live", "poker-table", "poker-info"]);
    expect(container.querySelector(".hole-cards")).toBeTruthy();
  });

  it("is bigger only on a wide screen, in both pages, and only for that screen", () => {
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const block = pokerBlock(html);
      const wide = block.slice(block.indexOf("@media (min-width: 800px) {"));
      const selectors = Array.from(wide.slice(wide.indexOf("{") + 1).matchAll(/([^{}]+)\{[^{}]*\}/g), (m) => m[1].trim()).flatMap((head) => head.split(",").map((x) => x.trim()));
      expect(selectors.length).toBeGreaterThan(10);
      expect(selectors.filter((x) => !x.startsWith(".pk-root.pk-spectator"))).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 12. The creator's own screen, the end of a game, and a winner told only after the cards
// ---------------------------------------------------------------------------------------------------------------------------------

describe("the creator's room code", () => {
  it("is above the table for the creator who plays, in every hand state, and nobody else's", async () => {
    const { container, table, render } = await viewing(idleTable(), SEAT, STORED_KEY);
    for (const s of [idleTable(), turnState(), showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS)]) {
      table.state = s;
      await render();
      expect(childIds(container).indexOf("poker-room-code")).toBe(childIds(container).indexOf("poker-table") - 1);
      expect(text(container, "#poker-room-code .pk-code-value")).toBe("ABC234");
    }
    table.state = { ...(idleTable() as any), closedAt: "x" };
    await render();
    expect(container.querySelector("#poker-room-code")).toBeNull();
    for (const stored of [null, JSON.stringify({ pokerTableId: "another-table", roomCode: "ABC234", hostToken: HOST_TOKEN })]) {
      const guest = await viewing(idleTable(), SEAT, stored);
      expect(guest.container.querySelector("#poker-room-code, .pk-code-value")).toBeNull();
    }
  });

  it.each<[string, string | null, string | null]>([
    ["the creator", STORED_KEY, "ABC234"],
    ["a guest", null, null],
    ["the creator of another room", JSON.stringify({ pokerTableId: TABLE_ID, roomCode: "XYZ789", hostToken: HOST_TOKEN }), null],
    ["a damaged key", "{", null],
  ])("the seat choice shows it to %s accordingly", async (_label, stored, shown) => {
    const t = newTable({ maxSeats: 5, seats: [] });
    const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", virtualConsole: quiet() });
    windows.push(dom.window);
    const win = dom.window as any;
    if (stored !== null) win.sessionStorage.setItem("urbano_poker_host", stored);
    installFetch(win, t);
    win.eval(POKER_JS);
    const container = win.document.getElementById("c") as HTMLElement;
    await win.PokerParticipant.renderSeatPicker(container, { roomCode: "ABC234", onPick: () => {} });
    expect(container.querySelector(".pk-picker .pk-code-value")?.textContent ?? null).toBe(shown);
    expect(violations(container)).toEqual([]);
  });
});

describe("the creator is never told to wait for the host", () => {
  const settled = () => showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS);
  it.each<[string, object, string | null]>([["playing", SEAT, STORED_KEY], ["only hosting", HOST_VIEWER, null]])("%s: the button below instead", async (_label, viewer, stored) => {
    const { container, table, render } = await viewing(idleTable(), viewer, stored);
    expect(text(container, ".pk-turn")).toBe("Tap Start game below.");
    table.state = settled();
    await render();
    expect(text(container, ".pk-turn")).toBe("Hand complete. Tap Continue below.");
    expect(startButton(container).textContent).toBe("Continue");
    expect(startButton(container).disabled).toBe(false);
    expect(allText(container)).not.toContain("Waiting for the host");
  });

  it("also when they sat down in the middle of the hand that just ended", async () => {
    const late = { ...(settled() as any), seats: [seat(0, "Maya", { inCurrentHand: false }), seat(1, "Sam"), seat(2, "Alex")] };
    const { container } = await viewing(late, SEAT, STORED_KEY);
    expect(text(container, ".pk-turn")).toBe("Hand complete. Tap Continue below.");
  });
});

describe("one seat has every chip", () => {
  const over = (more: unknown[] = [], o: Record<string, unknown> = {}) =>
    state({ street: "COMPLETE", board: FULL_BOARD, pot: 2000, myHoleCards: null, seats: [seat(0, "Maya", { stack: 0 }), seat(1, "Sam", { stack: 2000 }), ...more], ...o });
  const SAM = { ...SEAT, seatNumber: 1 };
  const endButton = (c: Element) => c.querySelector<HTMLButtonElement>('#poker-host-controls [data-host="close"]')!;

  it.each<[string, object, string]>([
    ["the player with no chips", SEAT, "Out of chips. Game over. Sam has all the chips."],
    ["the player with them all", SAM, "Game over. You have all the chips."],
    ["the screen with nobody's cards", HOST_VIEWER, "Game over. Sam has all the chips."],
  ])("says the game is over to %s", async (_label, viewer, said) => {
    const { container } = await viewing(over(), viewer);
    expect(text(container, ".pk-turn")).toBe(said);
    expect(text(container, "#poker-live")).toBe(said);
  });

  it("disables the creator's Continue, not End Table, until somebody brings chips", async () => {
    const { container, table, render, calls } = await viewing(over(), HOST_VIEWER);
    expect([startButton(container).disabled, endButton(container).disabled]).toEqual([true, false]);
    startButton(container).click();
    await tick();
    expect(posts(calls)).toHaveLength(0);
    table.state = over([seat(2, "Robin", { inCurrentHand: false })]);
    await render();
    expect(startButton(container).disabled).toBe(false);
    expect(text(container, ".pk-turn")).toBe("Hand complete. Tap Continue below.");
  });

  it("a player with no chips reads 'Out of chips', never that they join the next hand", async () => {
    const robin = seat(2, "Robin", { inCurrentHand: false });
    const { container, table, render } = await viewing(over([robin]));
    expect(text(container, ".pk-turn")).toBe("Out of chips");
    table.state = over([seat(2, "Robin")], { currentHandId: "hand-2", street: "FLOP", board: ["AS", "KD", "7C"], seats: [seat(0, "Maya", { stack: 0, inCurrentHand: false }), seat(1, "Sam"), seat(2, "Robin")] });
    await render();
    expect(text(container, ".pk-turn")).toBe("Out of chips");
    expect(text(container, ".seat-row.is-me .seat-badge.wait")).toBe("Out of chips");
    expect(text(container, ".pk-spot.pk-p0 .pk-spot-info > .pk-sr-only")).toBe("Out of chips");
    expect(allText(container)).not.toMatch(/next hand/i);
    const host = await viewing(over([robin]), SEAT, STORED_KEY);
    expect(text(host.container, ".pk-turn")).toBe("Out of chips. Tap Continue below.");
  });

  it("a name in the sentence is text, and another player called 'You' is told apart", async () => {
    const hostile = await viewing(state({ street: "COMPLETE", seats: [seat(0, "Maya", { stack: 0 }), seat(1, HOSTILE[0].value)] }));
    expect(violations(hostile.container)).toEqual([]);
    expect(hostile.container.querySelector(".pk-turn")!.textContent).toContain(HOSTILE[0].value);
    const you = await viewing(state({ street: "COMPLETE", seats: [seat(0, "Maya", { stack: 0 }), seat(1, "You")] }));
    expect(text(you.container, ".pk-turn")).toBe("Out of chips. Game over. You (another player) has all the chips.");
  });
});

describe("the winner is told after the community cards have landed", () => {
  const names = ["Maya", "Sam", "Alex", "Jordan"];
  const before = (board: string[] = [], street = "PRE_FLOP") => {
    const s = showdownState(names, SAM_WINS) as any;
    return { ...s, street, board, handResult: null, seats: s.seats.map((x: any) => ({ ...x, revealedHoleCards: null })) };
  };
  const done = () => showdownState(names, SAM_WINS);
  const held = (c: Element) => Array.from(c.querySelectorAll(".pk-reveal"));
  const parts = (c: Element) => [".pk-turn", ".pk-spot.pk-p1 .pk-spot-initial", ".pk-spot.pk-p1 .pk-spot-name", ".pk-spot-mark.is-win", ".poker-result-card"].map((q) => c.querySelector(q)!);

  it("holds the turn line, the gold at the seat and the result card for as long as the queued cards, and only those", async () => {
    const t = newTable(before());
    const { container, render } = await mount(t);
    expect(held(container)).toHaveLength(0);
    t.state = done();
    await render();
    expect(boardCards(container).map(turnOf)).toEqual([0, 1, 2, 3, 4]);
    expect(held(container)).toHaveLength(5);
    for (const part of parts(container)) expect([part.classList.contains("pk-reveal"), turnOf(part)]).toEqual([true, 7]);
    // another poll keeps the very same elements: nothing is hidden again and nothing new is held
    const shown = parts(container);
    await render();
    expect(parts(container).every((part, i) => part === shown[i])).toBe(true);
    expect(held(container)).toHaveLength(5);
  });

  it("a result that arrives while the cards are still flying waits for what is left", async () => {
    const t = newTable(before());
    const { container, render } = await mount(t);
    t.state = before(FULL_BOARD, "SHOWDOWN");
    await render();
    expect(held(container)).toHaveLength(0);
    t.state = done();
    await render();
    for (const part of parts(container)) {
      expect(part.classList.contains("pk-reveal")).toBe(true);
      expect(turnOf(part)).toBeGreaterThan(0);
      expect(turnOf(part)).toBeLessThanOrEqual(7);
    }
  });

  it("delays nothing on a first render, a reload, or a hand decided with the cards already on the table", async () => {
    const first = await mount(newTable(done()));
    expect(held(first.container)).toHaveLength(0);
    first.container.innerHTML = "";
    await first.render();
    expect(held(first.container)).toHaveLength(0);
    const t = newTable(before(FULL_BOARD, "RIVER"));
    const { container, render } = await mount(t);
    t.state = done();
    await render();
    expect(container.querySelector(".poker-result-card")).not.toBeNull();
    expect(held(container)).toHaveLength(0);
  });

  it("both pages have a wait for every turn it can ask for", () => {
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const rules = pokerRules(html);
      for (let i = 0; i <= 19; i++) expect(rules.some((r) => r.selectors.includes(`.pk-root .pk-d${i}`) && /animation-delay/.test(r.decl)), `pk-d${i}`).toBe(true);
    }
  });
});

describe("the creator's room code opens before the game and shuts by itself", () => {
  const panel = (c: Element) => c.querySelector<HTMLElement>("#poker-room-code")!;
  const toggle = (c: Element) => c.querySelector<HTMLButtonElement>("#poker-room-code .pk-code-toggle")!;
  const value = (c: Element) => c.querySelector<HTMLElement>("#poker-room-code .pk-code-value")!;
  const isOpen = (c: Element) => !value(c).hidden && toggle(c).getAttribute("aria-expanded") === "true" && panel(c).getAttribute("data-open") === "true";
  const isShut = (c: Element) => value(c).hidden && toggle(c).getAttribute("aria-expanded") === "false" && panel(c).getAttribute("data-open") === "false";
  const hint = (c: Element) => text(c, "#poker-room-code .pk-code-hint");

  it.each<[string, object, string | null]>([["the creator who plays", SEAT, STORED_KEY], ["the creator who only hosts", HOST_VIEWER, null]])(
    "for %s: open until the first hand, shut when a hand begins, a tap opens it, it stays as left through the hand and shuts again for the next",
    async (_who, viewer, stored) => {
      const { container, table, render } = await viewing(idleTable(), viewer, stored);
      expect(isOpen(container)).toBe(true);
      expect(text(container, "#poker-room-code .pk-code-value")).toBe("ABC234");

      table.state = turnState();
      await render();
      expect(isShut(container)).toBe(true);
      expect(text(container, "#poker-room-code .pk-code-value")).toBe("ABC234"); // still there for the tap, but not shown
      expect(toggle(container).getAttribute("aria-controls")).toBe(value(container).id);

      toggle(container).click(); // between hands, for somebody who is arriving
      expect(isOpen(container)).toBe(true);
      table.state = { ...(turnState() as any), street: "TURN" }; // a later look at the same hand
      await render();
      expect(isOpen(container)).toBe(true);

      table.state = freshHand(1); // the next hand begins
      await render();
      expect(isShut(container)).toBe(true);
      toggle(container).click();
      toggle(container).click();
      expect(isShut(container)).toBe(true); // a tap shuts it too
    },
  );

  it("a phone that arrives in the middle of a game starts with it shut, and opens it on a tap", async () => {
    const { container } = await viewing(turnState(), SEAT, STORED_KEY);
    expect(isShut(container)).toBe(true);
    toggle(container).click();
    expect(isOpen(container)).toBe(true);
  });

  it("says how many chairs are free, or that the table is full, and keeps saying it while shut", async () => {
    const some = (n: number) => state({ currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, seats: Array.from({ length: n }, (_v, i) => seat(i, `P${i}`)) });
    const { container, table, render } = await viewing(some(3), SEAT, STORED_KEY);
    expect(hint(container)).toBe("3 free seats");
    for (const [n, said] of [[5, "1 free seat"], [6, "Table full"], [1, "5 free seats"]] as const) {
      table.state = some(n);
      await render();
      expect(hint(container)).toBe(said);
    }
    table.state = turnState();
    await render();
    expect(isShut(container)).toBe(true);
    expect(hint(container)).toBe("2 free seats"); // the four seats of the hand in progress
  });

  it("is the creator's alone, and a closed table takes it away", async () => {
    const guest = await viewing(idleTable(), SEAT, null);
    expect(guest.container.querySelector("#poker-room-code")).toBeNull();
    const { container, table, render } = await viewing(idleTable(), SEAT, STORED_KEY);
    table.state = { ...(idleTable() as any), closedAt: "x" };
    await render();
    expect(container.querySelector("#poker-room-code")).toBeNull();
  });

  it("is styled the same in both pages and keeps the shut row at least 44 px tall", () => {
    for (const html of [PARTICIPANT_HTML, POKER_TABLE_HTML]) {
      const block = pokerBlock(html);
      expect(block).toMatch(/\.pk-root \.pk-code-toggle \{[^}]*min-height: 44px/);
      expect(block).toContain('.pk-root .pk-code[data-open="true"] .pk-code-chev::before');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 12. URBANO Poker v1.1: the turn clock, ending the table in the middle of a hand, and forgetting a table whose end was shown
// ---------------------------------------------------------------------------------------------------------------------------------

describe("the turn clock", () => {
  const clock = (c: Element) => c.querySelector<HTMLElement>("#poker-chrome .pk-turn .pk-clock");
  const asks = (calls: Call[]) => posts(calls).filter((c) => c.url.endsWith("/turn-timeout"));
  const mine = (left: unknown) => turnState(FACING, { turnRemainingMs: left });
  const closed = (o: Record<string, unknown> = {}) => ({ ...(turnState(FACING, o) as any), closedAt: "2026-12-19T00:00:00.000Z" });

  it.each<[number, string, boolean]>([[54_000, "0:54", false], [30_000, "0:30", false], [10_000, "0:10", true], [8_000, "0:08", true], [900, "0:01", true]])(
    "shows %i ms left as %s, in red from ten seconds",
    async (left, said, low) => {
      const { container } = await viewing(mine(left));
      expect(clock(container)!.textContent).toBe(said);
      expect(clock(container)!.classList.contains("is-low")).toBe(low);
    }
  );

  it("is part of the turn line, whoever's turn it is, and on the screen that is nobody's seat", async () => {
    const own = await viewing(mine(30_000));
    expect(ownText(own.container.querySelector(".pk-turn")!)).toBe("Your turn");
    expect(text(own.container, "#poker-live")).toBe("Your turn"); // the seconds are for the eyes: the live line does not read them
    expect(own.container.querySelector(".pk-clock")!.getAttribute("aria-hidden")).toBe("true");

    const others = await viewing(waitingState(["Maya", "Sam", "Alex"], { turnRemainingMs: 42_000 }));
    expect(ownText(others.container.querySelector(".pk-turn")!)).toBe("Waiting for Sam to act");
    expect(clock(others.container)!.textContent).toBe("0:42");

    const nobody = await viewing(turnState(FACING, { turnRemainingMs: 20_000 }), HOST_VIEWER);
    expect(clock(nobody.container)!.textContent).toBe("0:20");
  });

  it.each<[string, Record<string, unknown>]>([
    ["a server that sends no figure", {}],
    ["nobody to act", { turnRemainingMs: null }],
    ["a table that has ended", { turnRemainingMs: 20_000, closedAt: "2026-12-19T00:00:00.000Z" }],
    ["a hand that is complete", { turnRemainingMs: 20_000, street: "COMPLETE" }],
  ])("has no clock for %s", async (_label, o) => {
    const { container } = await viewing(turnState(FACING, o));
    expect(clock(container)).toBeNull();
    expect(container.querySelector(".pk-clock")).toBeNull();
  });

  it("counts down by itself between polls, and a poll does not replace it", async () => {
    const { container, render } = await viewing(mine(30_000));
    const el = clock(container)!;
    expect(el.textContent).toBe("0:30");
    await until(() => el.textContent === "0:29", "one second later", 3500);
    await render(); // the same turn, drawn again from a fresh answer: still the same element, and its seconds are the current ones
    expect(clock(container)).toBe(el);
    expect(["0:29", "0:30"]).toContain(el.textContent);
  });

  it("tells the player on turn once, on the live line, that ten seconds are left, and nobody else", async () => {
    const own = await viewing(mine(8_000));
    expect(text(own.container, "#poker-live")).toBe("10 seconds left to act.");
    own.table.state = mine(6_000);
    await own.render();
    expect(text(own.container, "#poker-live")).toBe("Your turn"); // said again by the next poll, not repeated as a warning
    own.table.state = mine(4_000);
    await own.render();
    expect(text(own.container, "#poker-live")).toBe("Your turn");

    const early = await viewing(mine(30_000));
    expect(text(early.container, "#poker-live")).toBe("Your turn");
    const others = await viewing(waitingState(["Maya", "Sam", "Alex"], { turnRemainingMs: 5_000 }));
    expect(text(others.container, "#poker-live")).toBe("Waiting for Sam to act");
  });

  it("asks the server to act when the time is up, with the viewer's own token and the hand, and only once in a while", async () => {
    const { container, calls, render } = await viewing(mine(0));
    await until(() => asks(calls).length === 1, "the request");
    expect(asks(calls)[0]).toMatchObject({
      url: `/api/gaming/poker/tables/${TABLE_ID}/turn-timeout`,
      method: "POST",
      headers: { authorization: `Bearer ${SEAT_TOKEN}`, "content-type": "application/json" },
      body: { pokerHandId: HAND_ID },
    });
    expect(clock(container)!.textContent).toBe("0:00");
    await render();
    await render();
    await tick();
    expect(asks(calls)).toHaveLength(1); // the next polls come two seconds apart: no new request until a few seconds have passed
  });

  it("the screen that is nobody's seat asks with the host key", async () => {
    const { calls } = await viewing(mine(0), HOST_VIEWER);
    await until(() => asks(calls).length === 1, "the request");
    expect(asks(calls)[0].headers.authorization).toBe(`Bearer ${HOST_TOKEN}`);
  });

  it.each<[string, Record<string, unknown>]>([
    ["time is left", { turnRemainingMs: 1 }],
    ["the server sends no figure", {}],
    ["nobody is to act", { turnRemainingMs: null }],
  ])("does not ask while %s", async (_label, o) => {
    const { calls } = await viewing(turnState(FACING, o));
    await tick();
    await tick();
    expect(asks(calls)).toHaveLength(0);
  });

  it("does not ask at a table that has ended", async () => {
    const { calls } = await viewing(closed({ turnRemainingMs: 0 }));
    await tick();
    await tick();
    expect(asks(calls)).toHaveLength(0);
  });

  it("draws the table again at once when the server acted", async () => {
    const table = newTable(mine(0));
    table.post = async () => {
      table.state = waitingState(["Maya", "Sam", "Alex"], { turnRemainingMs: 45_000 });
      return { status: 200, json: { applied: true, seatNumber: 0, actionType: "FOLD" } };
    };
    const { container, calls } = await mount(table);
    await until(() => text(container, ".pk-turn").startsWith("Waiting for Sam"), "the new turn");
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(2); // the poll, and the one made the moment the server answered
    expect(asks(calls)).toHaveLength(1);
    expect(clock(container)!.textContent).toBe("0:45");
  });

  it("says nothing when the server did not act or could not be reached", async () => {
    for (const reply of [
      async () => ({ status: 200, json: { applied: false, reason: "ALREADY_MOVED", remainingMs: null } }),
      async () => ({ status: 500, json: { error: "boom" } }),
      async () => { throw new TypeError("offline"); },
    ]) {
      const table = newTable(mine(0));
      table.post = reply as any;
      const { container, calls } = await mount(table);
      await until(() => asks(calls).length === 1, "the request");
      await tick();
      await tick();
      expect((container.querySelector("#poker-notice") as HTMLElement).hidden).toBe(true);
      expect(text(container, ".pk-turn")).toContain("Your turn");
      expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    }
  });
});

describe("the creator's buttons in the middle of a hand", () => {
  const endButton = (c: Element) => c.querySelector<HTMLButtonElement>('#poker-host-controls [data-host="close"]')!;
  const hint = (c: Element) => text(c, "#poker-host-controls .pk-host-hint");
  const HINT = "A hand is in progress. Continue works when it ends; you can end the table at any time.";
  const MID_HAND_QUESTION = "A hand is being played. If you end the table now, that hand is cancelled and its chips are not counted. End the table?";

  it("keeps End Table available and says why Continue waits, and says nothing between hands", async () => {
    const { container, table, render } = await viewing(turnState(), SEAT, STORED_KEY);
    expect([startButton(container).disabled, endButton(container).disabled]).toEqual([true, false]);
    expect(hint(container)).toBe(HINT);

    table.state = showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS);
    await render();
    expect([startButton(container).disabled, endButton(container).disabled]).toEqual([false, false]);
    expect(hint(container)).toBe("");

    table.state = idleTable();
    await render();
    expect(hint(container)).toBe("");
    table.state = turnState();
    await render();
    expect(hint(container)).toBe(HINT);
  });

  it("asks a different question in the middle of a hand, and sends nothing when it is cancelled", async () => {
    const { win, container, calls, table } = await viewing(turnState(), SEAT, STORED_KEY);
    const asked: string[] = [];
    win.confirm = (q: string) => { asked.push(q); return false; };
    endButton(container).click();
    await tick();
    expect(asked).toEqual([MID_HAND_QUESTION]);
    expect(posts(calls)).toHaveLength(0);

    win.confirm = (q: string) => { asked.push(q); return true; };
    table.post = async () => {
      table.state = { ...(turnState() as any), closedAt: "2026-12-19T00:00:00.000Z" };
      return { status: 200, json: { pokerTableId: TABLE_ID, closedAt: "2026-12-19T00:00:00.000Z", alreadyClosed: false } };
    };
    endButton(container).click();
    await until(() => posts(calls).length === 1, "the request");
    expect(posts(calls)[0].url).toBe(`/api/gaming/poker/tables/${TABLE_ID}/close`);
    expect(posts(calls)[0].headers.authorization).toBe(`Bearer ${HOST_TOKEN}`);
    await until(() => container.querySelector("#poker-host-controls") === null, "the table ended");
    expect(text(container, ".pk-turn")).toBe("This table has ended. Thanks for playing.");
  });

  it("asks the usual question between hands", async () => {
    const { win, container } = await viewing(idleTable(), SEAT, STORED_KEY);
    const asked: string[] = [];
    win.confirm = (q: string) => { asked.push(q); return false; };
    endButton(container).click();
    await tick();
    expect(asked).toEqual(["End this table? Players will no longer be able to join or start a new hand. This cannot be undone."]);
  });

  it("still works while the table on screen is out of date, and says so plainly if the request cannot be sent", async () => {
    const { win, container, calls, table, render } = await viewing(turnState(), SEAT, STORED_KEY);
    win.confirm = () => true;
    table.online = false;
    await render();
    expect([startButton(container).disabled, endButton(container).disabled]).toEqual([true, false]);
    endButton(container).click();
    await until(() => text(container, "#poker-host-controls .msg").startsWith("Could not reach the server"), "the refusal");
    expect(endButton(container).disabled).toBe(false);
    expect(posts(calls)).toHaveLength(1); // the attempt, which did not get through

    table.online = true;
    table.post = async () => ({ status: 200, json: { alreadyClosed: false } });
    endButton(container).click();
    await until(() => posts(calls).length === 2, "the request once the connection is back");
  });
});

describe("leaving a table before its first hand", () => {
  /** A table that has not dealt: nobody has cards, "Waiting for the host to deal". */
  const IDLE = () =>
    state({
      currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, myLegalActions: null,
      seats: [seat(0, "Maya", { inCurrentHand: false }), seat(1, "Sam", { inCurrentHand: false })],
    });
  const stored = (win: any) => win.sessionStorage.getItem("urbano_poker_seat");
  const leaveBtn = (doc: Document) => doc.getElementById("btn-poker-leave") as HTMLButtonElement;
  const exitBtn = (doc: Document) => doc.getElementById("btn-poker-exit") as HTMLElement;
  const drawn = async (doc: Document, what = ".pk-turn") => until(() => doc.getElementById("poker-container")!.querySelector(what) !== null, "the table");

  it("is offered while the table waits for its first hand, and only then", async () => {
    const idle = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(IDLE()) });
    await drawn(idle.doc, ".pk-turn.is-idle");
    expect(leaveBtn(idle.doc).style.display).toBe("");
    expect(exitBtn(idle.doc).style.display).toBe("none"); // the table is on: "another room" is not the way out of it

    const playing = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(turnState()) });
    await until(() => playing.doc.getElementById("poker-container")!.querySelector("#poker-chrome .pk-pot-value") !== null, "the live table");
    await tick();
    expect(leaveBtn(playing.doc).style.display).toBe("none");

    const over = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable({ ...IDLE(), closedAt: "2026-12-19T00:00:00.000Z" }) });
    await drawn(over.doc, ".pk-turn.is-closed");
    expect(leaveBtn(over.doc).style.display).toBe("none");
    expect(exitBtn(over.doc).style.display).toBe("");
  });

  it("is not the creator's: their tab holds the table's key, and their way out is to end the table", async () => {
    const creator = await loadParticipantPage({
      runtime: "POKER_TABLE", table: newTable(IDLE()), creatorKey: { pokerTableId: TABLE_ID, roomCode: "ABC234", hostToken: "host-key", playing: true },
    });
    await drawn(creator.doc, ".pk-turn.is-idle");
    await tick();
    expect(leaveBtn(creator.doc).style.display).toBe("none");
    // the key of ANOTHER table does not take it away from this one
    const other = await loadParticipantPage({
      runtime: "POKER_TABLE", table: newTable(IDLE()), creatorKey: { pokerTableId: "some-other-table", roomCode: "ZZZ999", hostToken: "host-key", playing: true },
    });
    await drawn(other.doc, ".pk-turn.is-idle");
    expect(leaveBtn(other.doc).style.display).toBe("");
  });

  it("sends the seat's own token to the leave route and nothing else, then the join form is back with nothing of the table kept", async () => {
    const { win, doc, calls } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(IDLE()) });
    await drawn(doc, ".pk-turn.is-idle");
    leaveBtn(doc).click();
    await until(() => (doc.getElementById("join-panel") as HTMLElement).style.display === "block", "the join form");
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`/api/gaming/poker/tables/${TABLE_ID}/leave`);
    expect(sent[0].headers).toEqual({ authorization: "Bearer " + SEAT_TOKEN });
    expect(sent[0].body).toBeUndefined();
    expect((doc.getElementById("poker-panels") as HTMLElement).style.display).toBe("none");
    expect(doc.getElementById("poker-container")!.innerHTML).toBe("");
    expect(stored(win)).toBeNull();
    expect(win.sessionStorage.getItem("urbano_gaming_active_runtime_type")).toBeNull();
    expect(leaveBtn(doc).style.display).toBe("none"); // the next table starts without it
  });

  it("asks once however many times it is tapped", async () => {
    const { doc, calls } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(IDLE()) });
    await drawn(doc, ".pk-turn.is-idle");
    leaveBtn(doc).click();
    leaveBtn(doc).click();
    await until(() => (doc.getElementById("join-panel") as HTMLElement).style.display === "block", "the join form");
    expect(posts(calls)).toHaveLength(1);
  });

  it("a table that dealt meanwhile keeps the seat, says why, and goes on with the game", async () => {
    const locked = { status: 409, json: { error: "The first hand has been dealt, so this seat can no longer be left.", code: "SEAT_LOCKED" } };
    const table = newTable(IDLE());
    const { win, doc, calls } = await loadParticipantPage({ runtime: "POKER_TABLE", table, leave: locked });
    await drawn(doc, ".pk-turn.is-idle");
    table.state = turnState(); // the host dealt between the last poll and the tap
    const reads = () => calls.filter((c) => c.method === "GET" && /\/api\/gaming\/poker\/tables\/[^/]+$/.test(c.url)).length;
    const before = reads();
    leaveBtn(doc).click();
    // the table is read again AT ONCE (the page's own poll is two seconds away), so the hand and the missing way out show straight away
    await until(() => reads() > before, "the table read again at once", 600);
    await until(() => (doc.getElementById("status-banner") as HTMLElement).style.display === "block", "the notice");
    expect(doc.getElementById("status-banner")!.textContent).toBe("The first hand has been dealt, so you can no longer leave this table.");
    expect(stored(win)).not.toBeNull();
    expect((doc.getElementById("join-panel") as HTMLElement).style.display).not.toBe("block");
    await until(() => doc.getElementById("poker-container")!.querySelector("#poker-chrome .pk-pot-value") !== null, "the hand on screen");
    expect(leaveBtn(doc).style.display).toBe("none");
  });

  it("a connection that fails keeps the seat and says so, and the button works again", async () => {
    const { win, doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(IDLE()), leave: "offline" });
    await drawn(doc, ".pk-turn.is-idle");
    leaveBtn(doc).click();
    await until(() => (doc.getElementById("status-banner") as HTMLElement).style.display === "block", "the notice");
    expect(doc.getElementById("status-banner")!.textContent).toBe("Could not reach the server. Check your connection and try again.");
    expect(stored(win)).not.toBeNull();
    expect(leaveBtn(doc).disabled).toBe(false);
  });

  it("a seat that is already gone (the server no longer knows the token) counts as left", async () => {
    for (const status of [403, 404]) {
      const { doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(IDLE()), leave: { status, json: { error: "gone" } } });
      await drawn(doc, ".pk-turn.is-idle");
      leaveBtn(doc).click();
      await until(() => (doc.getElementById("join-panel") as HTMLElement).style.display === "block", `the join form after a ${status}`);
    }
  });

  it("an answer the page does not know is shown as a plain failure, with the seat kept", async () => {
    const { win, doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(IDLE()), leave: { status: 500, json: { error: "Failed to leave the table." } } });
    await drawn(doc, ".pk-turn.is-idle");
    leaveBtn(doc).click();
    await until(() => (doc.getElementById("status-banner") as HTMLElement).style.display === "block", "the notice");
    expect(doc.getElementById("status-banner")!.textContent).toBe("Could not leave the table. Please try again.");
    expect(stored(win)).not.toBeNull();
  });
});

describe("a table whose end has been shown is not opened again", () => {
  const ENDED = () => ({ ...(turnState() as any), closedAt: "2026-12-19T00:00:00.000Z" });
  const stored = (win: any) => JSON.parse(win.sessionStorage.getItem("urbano_poker_seat") || "null");

  it("shows the end once, and remembers that it did", async () => {
    const { win, doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(ENDED()) });
    const container = doc.getElementById("poker-container")!;
    await until(() => container.querySelector(".pk-turn.is-closed") !== null, "the end of the table");
    expect(text(container, ".pk-turn")).toBe("This table has ended. Thanks for playing.");
    await until(() => stored(win)?.closedSeen === true, "the memory of it");
    expect(stored(win)).toMatchObject({ pokerTableId: TABLE_ID, participantToken: SEAT_TOKEN, closedSeen: true });
    expect((doc.getElementById("poker-panels") as HTMLElement).style.display).toBe("block");
  });

  it("the next time the page opens it is the join form, with nothing of the old table kept or asked for", async () => {
    const { win, doc, calls } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(ENDED()), seat: { ...SEAT, closedSeen: true } });
    await tick();
    await tick();
    expect((doc.getElementById("join-panel") as HTMLElement).style.display).toBe("block");
    expect((doc.getElementById("poker-panels") as HTMLElement).style.display).toBe("none");
    expect(doc.getElementById("poker-container")!.innerHTML).toBe("");
    expect(win.sessionStorage.getItem("urbano_poker_seat")).toBeNull();
    expect(win.sessionStorage.getItem("urbano_gaming_active_runtime_type")).toBeNull();
    expect(calls.filter((c) => /\/api\/gaming\/poker\/tables\//.test(c.url))).toHaveLength(0);
  });

  it("the way to another room is shown only once the table is over; before that nobody leaves a table they sit at by forgetting it", async () => {
    const live = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(turnState()) });
    const liveContainer = live.doc.getElementById("poker-container")!;
    await until(() => liveContainer.querySelector("#poker-chrome .pk-pot-value") !== null, "the live table");
    await tick();
    expect((live.doc.getElementById("btn-poker-exit") as HTMLElement).style.display).toBe("none");

    const ended = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(ENDED()) });
    const endedContainer = ended.doc.getElementById("poker-container")!;
    await until(() => endedContainer.querySelector(".pk-turn.is-closed") !== null, "the end of the table");
    const exit = ended.doc.getElementById("btn-poker-exit") as HTMLElement;
    expect(exit.style.display).toBe("");
    exit.click();
    expect((ended.doc.getElementById("join-panel") as HTMLElement).style.display).toBe("block");
    expect((ended.doc.getElementById("poker-panels") as HTMLElement).style.display).toBe("none");
    expect(exit.style.display).toBe("none"); // the next table starts without it, too
  });

  it("a table that cannot be drawn leaves the way out open, so nobody is stuck on an empty screen", async () => {
    const broken = await loadParticipantPage({ runtime: "POKER_TABLE", table: { ...newTable(turnState()), getReply: { status: 500, json: { error: "down" } } } });
    await until(() => (broken.doc.getElementById("btn-poker-exit") as HTMLElement).style.display === "", "the way out");
    expect(broken.doc.getElementById("poker-container")!.querySelector(".pk-turn:not(.is-closed)")).toBeNull();
  });

  it("a draw that fails outright leaves the way out open as well", async () => {
    const { win, doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(turnState()) });
    const container = doc.getElementById("poker-container")!;
    await until(() => container.querySelector("#poker-chrome .pk-pot-value") !== null, "the live table");
    await tick();
    const exit = doc.getElementById("btn-poker-exit") as HTMLElement;
    expect(exit.style.display).toBe("none");
    container.innerHTML = ""; // nothing live on screen, and the module now fails instead of drawing
    win.PokerParticipant.renderPokerTable = () => Promise.reject(new Error("the module failed"));
    await expect(win.drawPokerTable()).rejects.toThrow("the module failed");
    expect(exit.style.display).toBe("");
  });

  it("signed in, the join form is the account's own name again after the page forgets a table", async () => {
    const { win, doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(ENDED()) });
    win.UrbanoAuth = { getState: async () => ({ status: "authenticated", displayName: "Hilton Toro" }), getAccessToken: async () => "token" };
    const container = doc.getElementById("poker-container")!;
    await until(() => container.querySelector(".pk-turn.is-closed") !== null, "the end of the table");
    (doc.getElementById("btn-poker-exit") as HTMLElement).click();
    await until(() => (doc.getElementById("p-displayName") as HTMLInputElement).value === "Hilton Toro", "the account's name in the form");
    expect((doc.getElementById("p-roomCode") as HTMLInputElement).value).toBe("");
    expect((doc.getElementById("p-displayName") as HTMLInputElement).readOnly).toBe(true);
  });

  it("signed in, the name on both join forms is the account's own and locked; signing out, or another person, frees it", async () => {
    let status = "authenticated";
    const listeners: Array<(state: unknown) => unknown> = []; // the page listens twice: for the name and for an open seat choice
    const changed = async (state: unknown) => { for (const listener of listeners) await listener(state); };
    let reset: () => void = () => {};
    const auth = {
      attachSignInButton() {},
      onIdentityReset: async (f: () => void) => { reset = f; },
      onIdentityChange: async (f: (state: unknown) => unknown) => { listeners.push(f); },
      getState: async () => (status === "authenticated" ? { status, displayName: "Hilton Toro" } : { status }),
      getAccessToken: async () => (status === "authenticated" ? "token" : null),
    };
    const { doc } = await loadParticipantPage({ runtime: null, auth });
    const name = doc.getElementById("p-displayName") as HTMLInputElement;
    const again = doc.getElementById("ja-displayName") as HTMLInputElement;
    const note = doc.getElementById("p-name-note") as HTMLElement;
    expect(note.hidden).toBe(true); // nothing is said before the page knows who it is
    await until(() => name.value === "Hilton Toro", "the account's name");
    expect([name.readOnly, again.readOnly, again.value, note.hidden]).toEqual([true, true, "Hilton Toro", false]);

    status = "unauthenticated";
    await changed({ status });
    await until(() => !name.readOnly, "the field freed");
    expect([name.value, again.value, again.readOnly, note.hidden]).toEqual(["", "", false, true]);
    name.value = "Alex"; // a name typed by hand while signed out is theirs to keep
    status = "authenticated";
    await changed({ status });
    await until(() => name.readOnly, "the field locked again");
    expect(name.value).toBe("Hilton Toro");

    reset(); // somebody else is about to sign in: nothing of this account stays in the form
    expect([name.readOnly, name.value, note.hidden]).toEqual([false, "", true]);
  });

  describe("nobody sits down at a table without an account", () => {
    // Every table needs one (Founder, 2026-12-27). The page asks for it before it sends anything; the server seats the account under
    // its own name, so the second try the page used to make for an account whose name was already seated is the server's job now.
    const TAKEN = { status: 409, json: { error: "This display name is already seated at this table." } };
    const SEATED = { status: 201, json: { pokerSeatId: "s2", pokerTableId: "t-1", seatNumber: 1, displayName: "Hilton Toro 2", participantToken: "tok-2", stack: 1000 } };
    const signedIn = {
      attachSignInButton() {}, onIdentityReset: async () => {}, onIdentityChange: async () => {},
      getState: async () => ({ status: "authenticated", displayName: "Hilton Toro" }), getAccessToken: async () => "account-token",
    };
    const signedOut = { ...signedIn, getState: async () => ({ status: "unauthenticated" }), getAccessToken: async () => null };
    const joins = (calls: Call[]) => calls.filter((c) => c.method === "POST" && /\/join$/.test(c.url));
    const banner = (doc: Document) => doc.getElementById("status-banner") as HTMLElement;

    async function pickAChair(auth: object, join: (call: Call) => Reply) {
      const page = await loadParticipantPage({ runtime: null, auth, seats: { maxSeats: 6, seats: [{ seatNumber: 0, displayName: "Hilton Toro" }] }, join });
      const name = page.doc.getElementById("p-displayName") as HTMLInputElement;
      page.win.openSeatPicker("ABC234", name.value || "Alex");
      await until(() => page.doc.querySelector("#poker-seat-picker button[data-seat]") !== null, "the free chairs");
      return { ...page, name, pick: () => (page.doc.querySelector("#poker-seat-picker button[data-seat]") as HTMLElement).click() };
    }

    it("signed in, a chair taken sends the join once, with the account, and keeps the seat the server gives", async () => {
      const { win, calls, pick } = await pickAChair(signedIn, (call) => ((call.headers as Record<string, string>).authorization ? SEATED : TAKEN));
      pick();
      await until(() => /tok-2/.test(win.sessionStorage.getItem("urbano_poker_seat") ?? ""), "the seat kept");
      expect(joins(calls)).toHaveLength(1);
      expect((joins(calls)[0].headers as Record<string, string>).authorization).toBe("Bearer account-token");
    });

    it("a refusal is the answer: nothing is sent again, whatever it says", async () => {
      const { doc, calls, pick } = await pickAChair(signedIn, () => TAKEN);
      pick();
      await until(() => banner(doc).style.display === "block", "the notice");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(joins(calls)).toHaveLength(1);
      expect(banner(doc).textContent).toContain("already seated at this table");
    });

    it("signed out, a tap on a chair asks for the account and sends nothing", async () => {
      const { win, doc, calls, pick } = await pickAChair(signedOut, () => SEATED);
      pick();
      await until(() => banner(doc).style.display === "block", "the notice");
      expect(banner(doc).textContent).toBe("Sign in with your URBANO account to sit at this table.");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(joins(calls)).toHaveLength(0);
      expect(win.sessionStorage.getItem("urbano_poker_seat")).toBeNull();
      // and the chairs can be tapped again once the player has signed in (the join is not left waiting)
      expect((doc.getElementById("btn-leave-seats") as HTMLButtonElement).disabled).toBe(false);
    });

    it("the seat choice says who the player would sit as, or offers to sign in, and does it at an ordinary table too", async () => {
      const inPage = await pickAChair(signedIn, () => SEATED);
      await until(() => /You will sit as/.test(inPage.doc.querySelector("#poker-seat-picker [data-history-note]")?.textContent ?? ""), "the note");
      expect(inPage.doc.querySelector("#poker-seat-picker [data-history-note]")!.textContent).toBe("You will sit as Hilton Toro");
      expect((inPage.doc.querySelector("#poker-seat-picker [data-sign-in]") as HTMLElement).hidden).toBe(true);
      const outPage = await pickAChair(signedOut, () => SEATED);
      await until(() => /need your URBANO account/.test(outPage.doc.querySelector("#poker-seat-picker [data-history-note]")?.textContent ?? ""), "the note");
      expect((outPage.doc.querySelector("#poker-seat-picker [data-sign-in]") as HTMLElement).hidden).toBe(false);
    });
  });

  it("a seat at a table that is still open is restored as before, and is not marked", async () => {
    const { win, doc } = await loadParticipantPage({ runtime: "POKER_TABLE", table: newTable(turnState()) });
    const container = doc.getElementById("poker-container")!;
    await until(() => container.querySelector("#poker-chrome .pk-pot-value") !== null, "the table");
    await tick();
    expect(stored(win).closedSeen).toBeUndefined();
    expect((doc.getElementById("poker-panels") as HTMLElement).style.display).toBe("block");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// URBANO Poker v1.2: a player whose time ran out turn after turn sits out
// ---------------------------------------------------------------------------------------------------------------------------------

describe("a player who is away", () => {
  const AWAY_LINE = "You're sitting out because your time ran out. Tap I'm back to be dealt into the next hand.";
  /** A hand in progress that Maya (seat 0) is not in: her time ran out, so she was left out of it. */
  const awayWhileOthersPlay = (o: Record<string, unknown> = {}) => {
    const s = waitingState(["Maya", "Sam", "Alex"]) as any;
    s.seats[0] = { ...s.seats[0], away: true, inCurrentHand: false, committedThisHand: 0 };
    return { ...s, myHoleCards: null, pot: 120, ...o };
  };
  const panel = (c: Element) => c.querySelector<HTMLElement>("#poker-away");
  const backButton = (c: Element) => c.querySelector<HTMLButtonElement>("#poker-away button");
  const row = (c: Element, name: string) => Array.from(c.querySelectorAll(".seat-row")).find((r) => r.querySelector(".seat-name")?.textContent?.startsWith(name))!;
  const SAM = { ...SEAT, seatNumber: 1, participantToken: "synthetic-other-token" };

  it("is told so, and given the one button that brings them back", async () => {
    const { container } = await viewing(awayWhileOthersPlay());
    expect(text(container, ".pk-turn")).toBe("You're sitting out.");
    expect(panel(container)).not.toBeNull();
    expect(text(container, "#poker-away .pk-continue-line")).toBe(AWAY_LINE);
    expect(backButton(container)!.textContent).toBe("I'm back");
    expect(Array.from(container.querySelectorAll("#poker-away button"))).toHaveLength(1);
    expect(container.querySelector("#poker-away")!.getAttribute("aria-label")).toBe("Sitting out");
    // Not "you'll join the next hand": that would be untrue until they tap.
    expect(allText(container)).not.toContain("You'll join the next hand");
    expect(violations(container)).toEqual([]);
  });

  it("is marked in the players list and at their place, instead of 'Joins next hand'", async () => {
    const { container } = await viewing(awayWhileOthersPlay());
    expect(text(row(container, "Maya"), ".pk-seat-tags")).toBe("Sitting out");
    expect(text(container, ".pk-spot.pk-p0 .pk-spot-mark.is-out")).toBe("Sitting out");
    expect(container.querySelector(".pk-spot.pk-p0")!.classList.contains("is-away")).toBe(true);
    expect(allText(container)).not.toContain("Joins next hand");
  });

  it("is the only one who gets the button; the others only see the mark", async () => {
    const other = await viewing(awayWhileOthersPlay(), SAM);
    expect(panel(other.container)).toBeNull();
    expect(text(row(other.container, "Maya"), ".pk-seat-tags")).toBe("Sitting out");
    expect(other.container.querySelectorAll("button")).toHaveLength(0);

    const nobody = await viewing(awayWhileOthersPlay(), HOST_VIEWER);
    expect(panel(nobody.container)).toBeNull();
    expect(text(row(nobody.container, "Maya"), ".pk-seat-tags")).toBe("Sitting out");
  });

  it("shows nothing for a player who is not away, an away player who has no chips, or a table that has ended", async () => {
    expect(panel((await viewing(waitingState())).container)).toBeNull();
    expect(panel((await viewing(awayWhileOthersPlay({ closedAt: "2026-12-20T00:00:00.000Z" }))).container)).toBeNull();
    const broke = awayWhileOthersPlay() as any;
    broke.seats[0].stack = 0;
    const out = await viewing(broke, SAM);
    expect(text(row(out.container, "Maya"), ".pk-seat-tags")).toBe("Out of chips");
  });

  it("brings the player back with their own seat key and nothing else, and the table is drawn again at once", async () => {
    const { container, calls, table } = await viewing(awayWhileOthersPlay());
    table.post = async () => {
      const back = awayWhileOthersPlay() as any;
      back.seats[0].away = false;
      table.state = back;
      return { status: 200, json: { seatNumber: 0, wasAway: true } };
    };
    backButton(container)!.click();
    expect(backButton(container)!.disabled).toBe(true); // one tap, one request
    await until(() => panel(container) === null, "the table without the panel");

    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]).toMatchObject({ url: `/api/gaming/poker/tables/${TABLE_ID}/sit-in`, method: "POST", headers: { authorization: `Bearer ${SEAT_TOKEN}` } });
    expect(posts(calls)[0].body).toBeUndefined();
    expect(text(container, ".pk-turn")).toBe("You'll join the next hand.");
    expect(container.querySelector(".pk-spot.pk-p0")!.classList.contains("is-away")).toBe(false);
    expect(allText(container)).not.toContain("Sitting out");
  });

  it("says what went wrong and keeps the button, when the server refuses or cannot be reached", async () => {
    const { container, table } = await viewing(awayWhileOthersPlay());
    table.post = async () => ({ status: 500, json: { error: "Failed to sit back in." } });
    backButton(container)!.click();
    await until(() => text(container, "#poker-away .msg") === "Failed to sit back in.", "the refusal");
    expect(container.querySelector("#poker-away .msg")!.classList.contains("error")).toBe(true);
    expect(backButton(container)!.disabled).toBe(false);

    table.online = false;
    backButton(container)!.click();
    await until(() => text(container, "#poker-away .msg") === "Could not reach the server. Check your connection and try again.", "the offline notice");
    expect(panel(container)).not.toBeNull();
  });

  it("keeps the panel across polls, as the same element", async () => {
    const { container, render } = await viewing(awayWhileOthersPlay());
    const first = panel(container);
    await render();
    await render();
    expect(panel(container)).toBe(first);
    expect(Array.from(container.querySelectorAll("#poker-away"))).toHaveLength(1);
  });

  it("is also marked while still in the hand under way (the server plays their turns at once)", async () => {
    const s = waitingState(["Maya", "Sam", "Alex"]) as any;
    s.seats[1] = { ...s.seats[1], away: true }; // Sam is on turn, away, and still in the hand
    s.turnRemainingMs = 0;
    const { container } = await viewing(s);
    expect(text(row(container, "Sam"), ".pk-seat-tags")).toContain("Sitting out");
    expect(panel(container)).toBeNull(); // Maya is not the one who is away
    const own = await viewing(s, SAM);
    expect(panel(own.container)).not.toBeNull();
  });
});

describe("the creator, while players are away", () => {
  const HINT = "Not enough players are ready. The others are away until they tap I'm back.";
  const between = (away: number[]) => {
    const s = showdownState(["Maya", "Sam", "Alex", "Jordan"], SAM_WINS) as any;
    s.seats = s.seats.slice(0, 3).map((x: any) => ({ ...x, stack: 1000, away: away.includes(x.seatNumber) }));
    return s;
  };
  const hint = (c: Element) => text(c, "#poker-host-controls .pk-host-hint");

  it("is told why Continue cannot deal while fewer than two players are ready", async () => {
    const { container } = await viewing(between([1, 2]), SEAT, STORED_KEY);
    expect(hint(container)).toBe(HINT);
    expect(startButton(container).disabled).toBe(false); // the server decides, and says so if asked
  });

  it("says nothing when two players are ready, between hands or in the middle of one", async () => {
    expect(hint((await viewing(between([2]), SEAT, STORED_KEY)).container)).toBe("");
    expect(hint((await viewing(between([]), SEAT, STORED_KEY)).container)).toBe("");
    const playing = waitingState(["Maya", "Sam", "Alex"]) as any;
    playing.seats[1].away = true;
    expect(hint((await viewing(playing, SEAT, STORED_KEY)).container)).toBe("A hand is in progress. Continue works when it ends; you can end the table at any time.");
  });

  it("clears the hint when a player comes back", async () => {
    const { container, render, table } = await viewing(between([1, 2]), SEAT, STORED_KEY);
    expect(hint(container)).toBe(HINT);
    table.state = between([2]);
    await render();
    expect(hint(container)).toBe("");
  });
});

describe("the QR of a table, for its creator", () => {
  // The shared QR pieces, as the page loads them before pokerParticipant.js (triviaScreenQr.js, roomShare.js, pokerShare.js).
  const QR_JS = ["public/triviaScreenQr.js", "public/roomShare.js", "public/pokerShare.js"].map(read).join("\n;\n");
  const WITH_QR = `${QR_JS}\n;\n${POKER_JS}`;
  const picture = (c: Element, within: string) => c.querySelector(`${within} .poker-share svg.rs-qr`);

  async function choosing(stored: string | null, source: string) {
    const t = newTable({ maxSeats: 5, seats: [] });
    const dom = new JSDOM('<!doctype html><html><body><div id="c"></div></body></html>', { url: "http://localhost/participant.html", runScripts: "outside-only", virtualConsole: quiet() });
    windows.push(dom.window);
    const win = dom.window as any;
    if (stored !== null) win.sessionStorage.setItem("urbano_poker_host", stored);
    installFetch(win, t);
    win.eval(source);
    const links: string[] = [];
    if (win.TriviaScreenQr) {
      const real = win.TriviaScreenQr.matrix;
      win.TriviaScreenQr.matrix = (link: string) => (links.push(link), real(link));
    }
    const container = win.document.getElementById("c") as HTMLElement;
    await win.PokerParticipant.renderSeatPicker(container, { roomCode: "ABC234", onPick: () => {} });
    return { win, container, links };
  }

  it("the creator choosing a seat sees the QR of the entry link under the code, and the code is not said twice", async () => {
    const { container, links } = await choosing(JSON.stringify({ pokerTableId: TABLE_ID, roomCode: "ABC234", hostToken: HOST_TOKEN }), WITH_QR);
    expect(picture(container, ".pk-picker .pk-code")).not.toBeNull();
    expect(links).toEqual(["http://localhost/participant.html?code=ABC234"]);
    expect(container.querySelector(".pk-picker .pk-code-value")!.textContent).toBe("ABC234");
    // roomShare also writes the code in large letters: here the code is already on the screen, so only the picture and its line stay
    expect(Array.from(container.querySelectorAll(".pk-picker .poker-share .rs-code, .pk-picker .poker-share .rs-label")).every((n) => (n as HTMLElement).hidden)).toBe(true);
    expect(container.querySelector(".pk-picker .poker-share .rs-help")!.textContent).toMatch(/QR/);
  });

  it.each<[string, string | null]>([
    ["a guest", null],
    ["the creator of another room", JSON.stringify({ pokerTableId: TABLE_ID, roomCode: "XYZ789", hostToken: HOST_TOKEN })],
  ])("%s is not shown the table's QR", async (_label, stored) => {
    const { container, links } = await choosing(stored, WITH_QR);
    expect(container.querySelector(".pk-picker .pk-share, .pk-picker .poker-share")).toBeNull();
    expect(links).toEqual([]);
  });

  it("a page without the shared QR pieces still shows the code, and nothing breaks", async () => {
    const { container } = await choosing(JSON.stringify({ pokerTableId: TABLE_ID, roomCode: "ABC234", hostToken: HOST_TOKEN }), POKER_JS);
    expect(container.querySelector(".pk-picker .pk-code-value")!.textContent).toBe("ABC234");
    expect(container.querySelector(".pk-picker .pk-share")!.children).toHaveLength(0);
  });

  it("in the table the QR lives in the creator's room-code panel: shown while it is open, put away with it", async () => {
    const { container, table, render, win } = await viewing(idleTable(), SEAT, STORED_KEY, WITH_QR);
    const share = () => container.querySelector<HTMLElement>("#poker-room-code .pk-share")!;
    expect(picture(container, "#poker-room-code")).not.toBeNull();
    expect(share().hidden).toBe(false);
    expect(container.querySelector("#poker-room-code .pk-code-value")!.textContent).toBe("ABC234");

    table.state = turnState();
    await render(); // a hand begins: the panel shuts itself, and the picture goes with the code
    expect(share().hidden).toBe(true);
    expect(container.querySelectorAll("#poker-room-code svg.rs-qr")).toHaveLength(1); // drawn once, not again on every poll

    container.querySelector<HTMLButtonElement>("#poker-room-code .pk-code-toggle")!.click();
    expect(share().hidden).toBe(false);
    expect(win.document.querySelectorAll("svg.rs-qr")).toHaveLength(1);
  });

  it("a player who is not the creator has no room-code panel, so no QR; a page without the pieces shows the code alone", async () => {
    const guest = await viewing(idleTable(), SEAT, null, WITH_QR);
    expect(guest.container.querySelector("#poker-room-code, .pk-share, svg.rs-qr")).toBeNull();
    const bare = await viewing(idleTable(), SEAT, STORED_KEY, POKER_JS);
    expect(bare.container.querySelector("#poker-room-code .pk-code-value")!.textContent).toBe("ABC234");
    expect(bare.container.querySelector("#poker-room-code .pk-share")!.children).toHaveLength(0);
  });
});
