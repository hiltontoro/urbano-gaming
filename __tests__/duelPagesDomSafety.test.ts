import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Duel rendering safety (Multiple Choice, Math Duel, Pulse and the container controls they share).
 *
 * A participant's display name is chosen by whoever joins; a Multiple Choice Duel's question and options are typed by the host. Both
 * pages show them to other people, so every Duel renderer must produce LITERAL text: no element, no attribute and no event handler
 * may come out of the data.
 *
 * As in triviaPagesDomSafety.test.ts, the ACTUAL shipped pages run whole in jsdom, restored from storage into a live Session and fed
 * through their own GET /api/sessions/:id polling path. Assertions are on DOM structure and exact text, and events are dispatched on
 * every rendered element so that a handler attribute which survived into the DOM would run and set `window.__xss`.
 *
 * jsdom's parser drops markup inside <option>, so for the competitor selects it is the exact-text assertion that carries the proof.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const HOST_HTML = read("public/host.html");
const PARTICIPANT_HTML = read("public/participant.html");
const SESSION_SYNC_JS = read("public/sessionSync.js");
const POKER_PARTICIPANT_JS = read("public/pokerParticipant.js");

const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const HOST_TOKEN = "synthetic-host-token";
const PARTICIPANT_TOKEN = "synthetic-participant-token";
const ME = "me-participant";

/** Harmless marker. Anything that runs it proves a handler was live. */
const MARK = "window.__xss=(window.__xss||0)+1";

const HOSTILE = [
  `<img src=x onerror="${MARK}">`,
  `"><script>${MARK}</script>`,
  `<svg onload="${MARK}">`,
  '<b id="duelB">bold</b>',
  `" onmouseover="${MARK}" x="`,
  `' onfocus='${MARK}' autofocus='`,
  `<a href="javascript:${MARK}">x</a>`,
  `</div><img src=x onerror=${MARK}>`,
  `</button><img src=x onerror=${MARK}>`,
  `</option></select><img src=x onerror=${MARK}>`,
  `</details><iframe srcdoc="<script>parent.${MARK}</script>"></iframe>`,
  "&lt;img src=x onerror=1&gt; &amp;",
];

/** Ordinary values that must be shown exactly as typed. */
const ORDINARY = ["Alex", "José María — Ñandú", "O'Brien's", 'Ben "The Bluff" Neil', "Tom & Jerry", "5 > 3 and 2 < 4", "<3 duels", "Pat 😀 李雷"];

const VALUES = [...HOSTILE, ...ORDINARY];
/** Every value once as competitor A and once as competitor B. */
const PAIRS = VALUES.map((a, i) => ({ i, a, b: VALUES[(i + 1) % VALUES.length] }));

type Call = { url: string; method: string; body: any };

const openWindows: Array<{ close(): void }> = [];
afterEach(() => {
  while (openWindows.length) openWindows.pop()!.close();
});

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
async function settle(times = 6) {
  for (let i = 0; i < times; i++) await tick();
}

interface Harness {
  win: any;
  calls: Call[];
  show(model: unknown): Promise<void>;
  byId(id: string): HTMLElement;
}

async function loadPage(kind: "host" | "participant", initialModel: unknown): Promise<Harness> {
  let current = JSON.stringify(initialModel);
  const calls: Call[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    if (!/Not implemented/.test(String(error?.message))) console.error(error);
  });
  const dom = new JSDOM(kind === "host" ? HOST_HTML : PARTICIPANT_HTML, {
    url: `http://localhost/${kind}.html`,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const w = window as any;
      w.scrollTo = () => {};
      if (kind === "host") {
        w.sessionStorage.setItem("urbano_gaming_active_host_runtime_type", "SESSION");
        w.sessionStorage.setItem("urbano_gaming_dev_harness_host", JSON.stringify({ sessionId: SESSION_ID, roomCode: "ABC234", hostToken: HOST_TOKEN }));
      } else {
        w.sessionStorage.setItem("urbano_gaming_active_runtime_type", "SESSION");
        w.sessionStorage.setItem(
          "urbano_gaming_dev_harness_participant",
          JSON.stringify({ sessionId: SESSION_ID, participantId: ME, participantToken: PARTICIPANT_TOKEN, displayName: "Me" })
        );
      }
      w.fetch = async (url: string, init: any = {}) => {
        const method = init.method ?? "GET";
        calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : undefined });
        const json = method === "GET" && url === `/api/sessions/${SESSION_ID}` ? JSON.parse(current) : {};
        return { status: 200, json: async () => json };
      };
      w.eval(SESSION_SYNC_JS);
      if (kind === "participant") w.eval(POKER_PARTICIPANT_JS);
    },
  });
  openWindows.push(dom.window);
  const win = dom.window as any;
  const refresh = () => win[kind === "host" ? "hostRefresh" : "participantRefresh"]();
  await settle();
  await refresh();
  return {
    win,
    calls,
    async show(model) {
      current = JSON.stringify(model);
      await refresh();
    },
    byId: (id) => win.document.getElementById(id) as HTMLElement,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Synthetic Session read models, shaped like getSession's response
// ---------------------------------------------------------------------------------------------------------------------------------

type Roster = Array<{ participantId: string; displayName: string }>;

function model(participants: Roster, over: Record<string, unknown> = {}) {
  return {
    sessionId: SESSION_ID,
    state: "LOBBY_LOCKED",
    stateVersion: 4,
    participants,
    interactionNumber: 0,
    segmentNumber: 0,
    interactionState: null,
    currentInteractionInstanceId: null,
    currentEngineType: null,
    currentPrompt: null,
    submittedCount: 0,
    eligibleParticipantCount: 0,
    submissions: null,
    standings: [],
    preparedQuestions: [],
    successorSessionId: null,
    successorRoomCode: null,
    currentVotingCandidates: null,
    myVoteCandidateId: null,
    votingResults: null,
    questionProgress: null,
    currentQuiz: null,
    declaredCapabilities: ["DUEL"],
    capabilitiesLocked: true,
    legacyUndeclared: false,
    activeDuel: null,
    duelHistory: [],
    ...over,
  };
}

/** Competitor ids: spectator surfaces use p-a / p-b; competitor surfaces make the viewer competitor A. */
const roster = (a: string, b: string, aId = "p-a"): Roster => [
  { participantId: aId, displayName: a },
  { participantId: "p-b", displayName: b },
];

function duel(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    duelId: "duel-1",
    mechanicKey: "MULTIPLE_CHOICE",
    competitorAParticipantId: "p-a",
    competitorBParticipantId: "p-b",
    lifecycleState: "ACTIVE",
    terminalResolution: null,
    winnerParticipantId: null,
    reason: null,
    startedAt: null,
    endedAt: null,
    ...over,
  };
}

const completed = (over: Record<string, unknown>) => duel({ lifecycleState: "COMPLETED", terminalResolution: "DRAW", ...over });

const multipleChoice = (promptText: string, options: string[], over: Record<string, unknown> = {}) => ({
  promptText,
  options,
  myResponseOptionIndex: null,
  competitorAOptionIndex: null,
  competitorBOptionIndex: null,
  ...over,
});

const challenge = (over: Record<string, unknown> = {}) => ({
  challengeOrdinal: 1,
  phase: "STANDARD",
  questionText: "7 + 5",
  myAnswer: null,
  myCorrect: null,
  competitorAAnswer: null,
  competitorACorrect: null,
  competitorBAnswer: null,
  competitorBCorrect: null,
  ...over,
});

const mathDuel = (over: Record<string, unknown> = {}) => ({
  phase: "STANDARD",
  challenges: [],
  myProgress: null,
  competitorASubmittedCount: 0,
  competitorBSubmittedCount: 0,
  standardCorrectCountA: null,
  standardCorrectCountB: null,
  ...over,
});

const pulse = (over: Record<string, unknown> = {}) => ({
  myCommittedAt: null,
  opponentCommittedAt: null,
  currentActorParticipantId: null,
  currentDeadline: null,
  myTargetCount: 0,
  opponentTargetCount: 0,
  myForms: null,
  opponentForms: null,
  myTargetHistory: [],
  opponentTargetHistory: [],
  ...over,
});

const FORMS = [{ formId: "f1", length: 2, cells: [{ row: 0, col: 0 }, { row: 0, col: 1 }] }];

// ---------------------------------------------------------------------------------------------------------------------------------
// Inertness checks
// ---------------------------------------------------------------------------------------------------------------------------------

/** The only inline handlers the Duel markup itself authors. None of them carries data. */
const AUTHORED_ONCLICK =
  /^(resolveDuel\(\)|resolveDuelExceptionally\('(CANCELLED|VOID|FORFEIT_A|FORFEIT_B)'\)|submitMathDuelAnswer\(\)|pulseConfirmTarget\(\)|pulseCancelTargetSelection\(\)|pulseGridCellClickTarget\([0-7],[0-7]\))$/;

function inertnessProblems(win: any, root: Element, allowedTags: string[]): string[] {
  const problems: string[] = [];
  const elements = Array.from(root.querySelectorAll("*"));
  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    if (!allowedTags.includes(tag)) problems.push(`unexpected <${tag}>`);
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") && !(name === "onclick" && AUTHORED_ONCLICK.test(attr.value))) problems.push(`<${tag}> carries ${name}`);
      if (/^\s*javascript:/i.test(attr.value)) problems.push(`<${tag}> ${name} is a script URL`);
    }
  }
  // Not `click`: legitimate controls act on it.
  for (const el of elements) {
    for (const type of ["error", "load", "mouseover", "mouseenter", "focus", "toggle", "animationstart"]) {
      el.dispatchEvent(new win.Event(type, { bubbles: false }));
    }
  }
  if (win.__xss !== undefined) problems.push("marker executed");
  return problems;
}

const texts = (els: ArrayLike<Element>) => Array.from(els).map((e) => e.textContent ?? "");
const childTexts = (el: Element) => texts(el.children);
/** The Duel arena as [class, text] per node, and the names it marks as the viewer, the winner or the loser. */
const arenaSides = (arena: Element) => Array.from(arena.children).map((c) => [c.className, c.textContent]);
const marked = (arena: Element, mark: string) => texts(arena.querySelectorAll(`.duel-side[data-${mark}]`));
const youSides = (arena: Element) => marked(arena, "you");

// ===============================================================================================================================
// host.html
// ===============================================================================================================================

describe("host.html — Duel setup: last result and competitor selects", () => {
  const summaries: Array<[string, (a: string, b: string) => string]> = [
    ["WON_LOST", (a, b) => `${a} won (${a} vs ${b}).`],
    ["FORFEIT", (a, b) => `${a} won by forfeit (${a} vs ${b}).`],
    ["DRAW", (a, b) => `Draw (${a} vs ${b}).`],
    ["VOID", (a, b) => `Void — no result (${a} vs ${b}).`],
    ["CANCELLED", (a, b) => `Cancelled (${a} vs ${b}).`],
  ];

  it.each(summaries)("shows the last Duel (%s) with both names as literal text", async (terminalResolution, expected) => {
    const h = await loadPage("host", model([]));
    for (const { i, a, b } of PAIRS) {
      await h.show(model(roster(a, b), { duelHistory: [completed({ duelId: `d-${i}`, terminalResolution, winnerParticipantId: "p-a" })] }));
      const strip = h.byId("duelLastResult");
      expect(strip.style.display).toBe("block");
      expect(inertnessProblems(h.win, strip, ["div"]), a).toEqual([]);
      expect(strip.children).toHaveLength(1);
      expect(strip.children[0].className).toBe("room-code-hint");
      expect(strip.children[0].children).toHaveLength(0);
      expect(strip.children[0].textContent).toBe(`Last Duel: ${expected(a, b)}`);
    }
  });

  it("lists every name as the literal text of its own option in both selects, and keeps the host's picks across polls", async () => {
    const people = VALUES.map((displayName, i) => ({ participantId: `p-${i}`, displayName }));
    const h = await loadPage("host", model(people));
    const selects = ["duelCompetitorA", "duelCompetitorB"].map((id) => h.byId(id) as HTMLSelectElement);
    for (const select of selects) {
      expect(inertnessProblems(h.win, select, ["option"])).toEqual([]);
      expect(texts(select.options)).toEqual(["Select…", ...VALUES]);
      expect(Array.from(select.options).map((o) => o.value)).toEqual(["", ...people.map((p) => p.participantId)]);
      expect(Array.from(select.options).every((o) => o.children.length === 0)).toBe(true);
      expect(select.value).toBe("");
    }
    expect(selects[0].options[1]).not.toBe(selects[1].options[1]);

    selects[0].value = "p-0";
    selects[1].value = "p-3";
    for (let i = 0; i < 3; i++) await h.show(model(people));
    expect(selects.map((s) => s.value)).toEqual(["p-0", "p-3"]);

    // A competitor who is no longer on the roster is dropped from the pick, not carried over.
    await h.show(model(people.slice(1)));
    expect(selects.map((s) => s.value)).toEqual(["", "p-3"]);
  });
});

describe("host.html — Duel controls in the Host controls dock", () => {
  const shown = (h: any, ids: string[]) => ids.map((id) => h.byId(id).style.display);
  const DOCK = ["duelDock", "duelDockSetup", "duelDockActive"];

  it("offers Start between Duels, then only the active controls, and nothing once the session ends", async () => {
    const people = roster("Ana", "Beto");
    const h = await loadPage("host", model(people));
    expect(shown(h, DOCK)).toEqual(["block", "block", "none"]);
    expect((h.byId("btn-start-duel") as HTMLButtonElement).disabled).toBe(true);
    expect(h.byId("duelSetupHint").textContent).toBe("Select both competitors.");

    await h.show(model(people, { activeDuel: duel({ multipleChoice: multipleChoice("Q", ["1", "2"]) }) }));
    expect(shown(h, DOCK)).toEqual(["block", "none", "block"]);

    await h.show(model(people, { state: "SESSION_COMPLETE" }));
    expect(shown(h, ["duelDock", "duelCard"])).toEqual(["none", "none"]);
  });

  it("shows no Duel controls in a session that never declared a Duel, or while the lobby is open", async () => {
    const people = roster("Ana", "Beto");
    const h = await loadPage("host", model(people, { declaredCapabilities: ["TRIVIA"] }));
    expect(shown(h, ["duelDock", "duelCard"])).toEqual(["none", "none"]);
    await h.show(model(people, { state: "LOBBY_OPEN" }));
    expect(shown(h, ["duelDock", "duelCard"])).toEqual(["none", "none"]);
  });
});

describe("host.html — active Duel", () => {
  it("shows Multiple Choice names and question as literal text, and Resolve still works", async () => {
    const h = await loadPage("host", model([]));
    for (const { i, a, b } of PAIRS) {
      await h.show(model(roster(a, b), { activeDuel: duel({ duelId: `d-${i}`, multipleChoice: multipleChoice(b, [a, b]) }) }));
      const body = h.byId("duelActiveBody");
      expect(inertnessProblems(h.win, body, ["div", "span"]), a).toEqual([]);
      expect(childTexts(body)).toEqual([`${a} vs ${b}`, b, "Waiting for responses — resolve whenever you're ready."]);
      expect(arenaSides(body.children[0])).toEqual([["duel-side duel-home", a], ["duel-vs", "vs"], ["duel-side duel-away", b]]);
      expect(body.children[1].className).toBe("prompt-text");
      expect(body.children[1].children).toHaveLength(0);
    }
    const resolve = h.byId("btn-resolve-duel") as HTMLButtonElement;
    expect(h.byId("hostDock").contains(resolve)).toBe(true);
    expect([resolve.textContent, resolve.style.display, h.byId("duelDockActive").style.display]).toEqual(["Resolve Duel", "block", "block"]);
    resolve.click();
    await settle();
    expect(h.calls.find((c) => c.method === "POST")?.url).toBe(`/api/sessions/${SESSION_ID}/duel/resolve`);
  });

  it("labels the Forfeit buttons with literal names, keeps a typed reason across polls, and forfeits the right side", async () => {
    const h = await loadPage("host", model([]));
    const view = (i: number, a: string, b: string) =>
      model(roster(a, b), { activeDuel: duel({ duelId: `d-${i}`, multipleChoice: multipleChoice("Q", ["1", "2"]) }) });
    for (const { i, a, b } of PAIRS) {
      await h.show(view(i, a, b));
      const controls = h.byId("duelExceptionalControls");
      expect(inertnessProblems(h.win, controls, ["details", "summary", "div", "input", "button"]), a).toEqual([]);
      expect(h.byId("hostDock").contains(controls)).toBe(true);
      const buttons = Array.from(controls.querySelectorAll("button"));
      expect(texts(buttons)).toEqual(["Cancel Duel", "Void Duel", `Forfeit ${a}`, `Forfeit ${b}`]);
      expect(buttons.every((btn) => btn.children.length === 0)).toBe(true);
    }

    const last = PAIRS[PAIRS.length - 1];
    const folded = h.byId("duelExceptionalControls").querySelector("details") as HTMLDetailsElement;
    expect(folded.open).toBe(false);
    folded.open = true;
    const reason = h.byId("duelExceptionalReason") as HTMLInputElement;
    reason.value = "left the room";
    for (let n = 0; n < 3; n++) await h.show(view(last.i, last.a, last.b));
    expect(h.byId("duelExceptionalReason")).toBe(reason);
    expect(reason.value).toBe("left the room");
    expect(folded.isConnected && folded.open).toBe(true);

    (h.byId("duelExceptionalControls").querySelectorAll("button")[3] as HTMLButtonElement).click();
    await settle();
    const post = h.calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe(`/api/sessions/${SESSION_ID}/duel/resolve-exceptionally`);
    expect(post.body).toMatchObject({ duelId: `d-${last.i}`, resolution: "FORFEIT_B", reason: "left the room" });
  });

  it("shows Math Duel names as literal text with each side's answered count", async () => {
    const h = await loadPage("host", model([]));
    for (const { i, a, b } of PAIRS) {
      const activeDuel = duel({ duelId: `d-${i}`, mechanicKey: "MATH_DUEL", mathDuel: mathDuel({ competitorASubmittedCount: 2, competitorBSubmittedCount: 4 }) });
      await h.show(model(roster(a, b), { activeDuel }));
      const body = h.byId("duelActiveBody");
      expect(inertnessProblems(h.win, body, ["div", "span"]), a).toEqual([]);
      expect(childTexts(body)).toEqual([`${a} vs ${b}`, "Standard phase", `${a}: 2 answered`, `${b}: 4 answered`, "Resolves automatically once both competitors answer."]);
      expect(h.byId("btn-resolve-duel").style.display).toBe("none");
    }
  });

  it("shows Pulse names, including whose turn it is, as literal text", async () => {
    const h = await loadPage("host", model([]));
    for (const { i, a, b } of PAIRS) {
      const view = (p: unknown) => model(roster(a, b), { activeDuel: duel({ duelId: `d-${i}`, mechanicKey: "PULSE", pulse: p }) });
      await h.show(view(pulse()));
      const body = h.byId("duelActiveBody");
      expect(inertnessProblems(h.win, body, ["div", "span"]), a).toEqual([]);
      expect(childTexts(body)).toEqual([`${a} vs ${b}`, "Both competitors are privately setting up their boards. Activates automatically once both have committed."]);

      await h.show(view(pulse({ currentActorParticipantId: "p-b" })));
      expect(inertnessProblems(h.win, body, ["div", "span"]), b).toEqual([]);
      expect(childTexts(body)).toEqual([`${a} vs ${b}`, `Current turn: ${b}`, "Resolves automatically — a completing hit, a timeout claim, or exceptional resolution in Host controls."]);
    }
  });
});

// ===============================================================================================================================
// participant.html — Multiple Choice Duel
// ===============================================================================================================================

describe("participant.html — Multiple Choice Duel", () => {
  it("shows the competitor the opponent, question and options as literal text, with taps still submitting that index", async () => {
    const h = await loadPage("participant", model([]));
    const view = (i: number, b: string, options: string[], promptText: string, myResponseOptionIndex: number | null) =>
      model(roster("Me", b, ME), {
        activeDuel: duel({ duelId: `d-${i}`, competitorAParticipantId: ME, multipleChoice: multipleChoice(promptText, options, { myResponseOptionIndex }) }),
      });
    for (const { i, a, b } of PAIRS) {
      await h.show(view(i, b, [a, b], a, null));
      const body = h.byId("duelBody");
      expect(inertnessProblems(h.win, body, ["div", "button", "span"]), a).toEqual([]);
      expect(childTexts(body).slice(0, 2)).toEqual([`Me vs ${b}`, a]);
      expect(body.children).toHaveLength(3);
      expect(arenaSides(body.children[0])).toEqual([["duel-side duel-home", "Me"], ["duel-vs", "vs"], ["duel-side duel-away", b]]);
      expect(youSides(body.children[0])).toEqual(["Me"]);
      expect(h.byId("duelOptionsList").dataset.side).toBe("home");
      expect(body.children[1].children).toHaveLength(0);
      const buttons = Array.from(h.byId("duelOptionsList").children);
      expect(buttons.map((btn) => childTexts(btn))).toEqual([["1", a], ["2", b]]);
      expect(buttons.every((btn) => btn.tagName === "BUTTON" && btn.className === "option-btn" && !btn.hasAttribute("onclick"))).toBe(true);
      expect(buttons.every((btn) => btn.children[1].children.length === 0)).toBe(true);
    }

    await h.show(view(999, "Ana", [HOSTILE[0], HOSTILE[3]], "Which?", null));
    (h.byId("duelOptionsList").children[1] as HTMLButtonElement).click();
    await settle();
    const post = h.calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe(`/api/sessions/${SESSION_ID}/duel/respond`);
    expect(post.body).toMatchObject({ duelId: "d-999", selectedOptionIndex: 1 });

    await h.show(view(999, "Ana", [HOSTILE[0], HOSTILE[3]], "Which?", 1));
    expect(Array.from(h.byId("duelOptionsList").children).map((btn) => btn.className)).toEqual(["option-btn", "option-btn selected"]);
    expect(h.byId("duelBody").querySelector(".submitted-note")?.textContent).toBe("Answer submitted — tap another option to change it until the Duel is resolved.");
    expect(h.win.__xss).toBeUndefined();
  });

  it("shows a spectator the names and question as literal text", async () => {
    const h = await loadPage("participant", model([]));
    for (const { i, a, b } of PAIRS) {
      await h.show(model(roster(a, b), { activeDuel: duel({ duelId: `d-${i}`, multipleChoice: multipleChoice(b, [a, b]) }) }));
      const body = h.byId("duelBody");
      expect(inertnessProblems(h.win, body, ["div", "span"]), a).toEqual([]);
      expect(childTexts(body)).toEqual([`${a} vs ${b}`, b, "Watching — waiting for the Duel to resolve…"]);
      expect(body.children[1].children).toHaveLength(0);
    }
  });

  it("shows the result, the question and both picks as literal text", async () => {
    const h = await loadPage("participant", model([]));
    for (const { i, a, b } of PAIRS) {
      const mc = multipleChoice(a, [b, a], { competitorAOptionIndex: 0, competitorBOptionIndex: 1 });
      for (const viewerCompetes of [false, true]) {
        const aId = viewerCompetes ? ME : "p-a";
        const last = completed({ duelId: `d-${i}`, competitorAParticipantId: aId, terminalResolution: "WON_LOST", winnerParticipantId: aId, multipleChoice: mc });
        await h.show(model(roster(a, b, aId), { duelHistory: [last] }));
        const body = h.byId("duelBody");
        expect(inertnessProblems(h.win, body, ["div", "span"]), a).toEqual([]);
        expect(childTexts(body)).toEqual([`${a} vs ${b}`, a, `${a} won (${a} vs ${b}).`, `${a}${viewerCompetes ? " (you)" : ""}${b}`, `${b}${a}`]);
        const [cardA, cardB] = Array.from(body.querySelectorAll(".result-card"));
        expect(cardA.classList.contains("own")).toBe(viewerCompetes);
        expect(cardA.querySelector(".you")?.textContent ?? null).toBe(viewerCompetes ? "(you)" : null);
        expect(childTexts(cardA)).toEqual([`${a}${viewerCompetes ? " (you)" : ""}`, b]);
        expect(childTexts(cardB)).toEqual([b, a]);
      }
    }
  });
});

describe("participant.html — Duel arena", () => {
  const sides = (a: string, b: string) => [["duel-side duel-home", a], ["duel-vs", "vs"], ["duel-side duel-away", b]];

  it("keeps competitor A on the home side for the away competitor too, and marks that viewer", async () => {
    const people: Roster = [{ participantId: "p-a", displayName: "Ana" }, { participantId: ME, displayName: "Beto" }];
    const activeDuel = duel({ competitorBParticipantId: ME, multipleChoice: multipleChoice("Q", ["1", "2"]) });
    const h = await loadPage("participant", model(people, { activeDuel }));
    const arena = h.byId("duelBody").children[0];
    expect(arenaSides(arena)).toEqual(sides("Ana", "Beto"));
    expect(youSides(arena)).toEqual(["Beto"]);
    expect([marked(arena, "won"), marked(arena, "lost")]).toEqual([[], []]);
    expect(h.byId("duelOptionsList").dataset.side).toBe("away");
  });

  it("marks the winner and the loser of a finished Duel, and neither on a draw", async () => {
    const h = await loadPage("participant", model([]));
    const picks = multipleChoice("Q", ["1", "2"], { competitorAOptionIndex: 0, competitorBOptionIndex: 1 });
    const view = (i: number, terminalResolution: string, winnerParticipantId: string | null) =>
      model(roster("Ana", "Beto"), { duelHistory: [completed({ duelId: `d-${i}`, terminalResolution, winnerParticipantId, multipleChoice: picks })] });

    await h.show(view(1, "WON_LOST", "p-b"));
    let arena = h.byId("duelBody").children[0];
    expect(arenaSides(arena)).toEqual(sides("Ana", "Beto"));
    expect([marked(arena, "won"), marked(arena, "lost"), youSides(arena)]).toEqual([["Beto"], ["Ana"], []]);
    expect(Array.from(h.byId("duelBody").querySelectorAll<HTMLElement>(".result-card")).map((c) => c.dataset.side)).toEqual(["home", "away"]);

    await h.show(view(2, "DRAW", null));
    arena = h.byId("duelBody").children[0];
    expect([marked(arena, "won"), marked(arena, "lost")]).toEqual([[], []]);
  });
});

// ===============================================================================================================================
// participant.html — Math Duel
// ===============================================================================================================================

describe("participant.html — Math Duel", () => {
  it("shows a spectator both names as literal text in either phase", async () => {
    const h = await loadPage("participant", model([]));
    for (const { i, a, b } of PAIRS) {
      for (const [phase, label] of [["STANDARD", "Standard"], ["SUDDEN_DEATH", "Sudden Death"]]) {
        await h.show(model(roster(a, b), { activeDuel: duel({ duelId: `d-${i}`, mechanicKey: "MATH_DUEL", mathDuel: mathDuel({ phase }) }) }));
        const body = h.byId("duelBody");
        expect(inertnessProblems(h.win, body, ["div", "span"]), a).toEqual([]);
        expect(childTexts(body)).toEqual([`${a} vs ${b} — ${label}`, "Watching — waiting for the Duel to resolve…"]);
      }
    }
  });

  it("names the opponent as literal text while the competitor waits", async () => {
    const h = await loadPage("participant", model([]));
    for (const { i, b } of PAIRS) {
      const waiting: Array<[string, Record<string, unknown>, string]> = [
        ["STANDARD", { answered: 5, total: 5 }, `You've finished the standard phase — waiting for ${b} to finish…`],
        ["SUDDEN_DEATH", { answered: 6, total: 6 }, `Waiting for ${b} to answer this round…`],
      ];
      for (const [phase, myProgress, expected] of waiting) {
        const activeDuel = duel({
          duelId: `d-${i}-${phase}`,
          competitorAParticipantId: ME,
          mechanicKey: "MATH_DUEL",
          mathDuel: mathDuel({ phase, myProgress, challenges: [challenge({ myAnswer: 12, myCorrect: true })] }),
        });
        await h.show(model(roster("Me", b, ME), { activeDuel }));
        const body = h.byId("duelBody");
        expect(inertnessProblems(h.win, body, ["div", "span"]), b).toEqual([]);
        const area = h.byId("mathDuelAnswerArea");
        expect(childTexts(area)).toEqual([expected]);
        expect(area.children[0].className).toBe("waiting");
        expect(area.children[0].children).toHaveLength(0);
        expect(h.byId("mathDuelOpponentName").textContent).toBe(b);
      }
    }
  });

  it("shows the finished Duel with literal names, and keeps the results disclosure open across polls", async () => {
    const h = await loadPage("participant", model([]));
    const view = (i: number, a: string, b: string) => {
      const last = completed({
        duelId: `d-${i}`,
        mechanicKey: "MATH_DUEL",
        terminalResolution: "WON_LOST",
        winnerParticipantId: "p-b",
        mathDuel: mathDuel({
          standardCorrectCountA: 3,
          standardCorrectCountB: 4,
          challenges: [
            challenge({ competitorAAnswer: 12, competitorACorrect: true, competitorBAnswer: 11, competitorBCorrect: false }),
            challenge({ challengeOrdinal: 6, phase: "SUDDEN_DEATH", questionText: "9 - 4", competitorBAnswer: 5, competitorBCorrect: true }),
          ],
        }),
      });
      return model(roster(a, b), { duelHistory: [last] });
    };
    for (const { i, a, b } of PAIRS) {
      await h.show(view(i, a, b));
      const body = h.byId("duelBody");
      expect(inertnessProblems(h.win, body, ["div", "span", "details", "summary"]), a).toEqual([]);
      expect(body.children).toHaveLength(3);
      const [versus, banner, details] = Array.from(body.children) as HTMLElement[];
      expect(versus.textContent).toBe(`${a} vs ${b}`);
      expect(banner.className).toBe("winner-banner tone-neutral");
      expect(banner.textContent).toBe(`${b} won (${a} vs ${b}).`);
      expect(banner.children).toHaveLength(0);
      expect((details as HTMLDetailsElement).open).toBe(false);
      expect(details.dataset.duelId).toBe(`d-${i}`);
      expect(childTexts(details).slice(0, 2)).toEqual(["View Duel Results", `Standard phase: ${a} 3/5 · ${b} 4/5`]);
      const cards = Array.from(details.querySelectorAll(".result-card"));
      expect(childTexts(cards[0])).toEqual(["Challenge 1 — 7 + 5", `${a}: 12 ✓`, `${b}: 11 ✗`]);
      expect(childTexts(cards[1])).toEqual(["Challenge 6 (sudden death) — 9 - 4", `${a}: no answer`, `${b}: 5 ✓`]);
    }

    const last = PAIRS[PAIRS.length - 1];
    (h.byId("duelBody").querySelector("details") as HTMLDetailsElement).open = true;
    await h.show(view(last.i, last.a, last.b));
    expect((h.byId("duelBody").querySelector("details") as HTMLDetailsElement).open).toBe(true);
    await h.show(view(500, last.a, last.b));
    expect((h.byId("duelBody").querySelector("details") as HTMLDetailsElement).open).toBe(false);
  });

  it("keeps the viewer-relative headline and its second line for a competitor", async () => {
    const [{ b }] = PAIRS;
    const last = completed({
      mechanicKey: "MATH_DUEL",
      competitorAParticipantId: ME,
      terminalResolution: "WON_LOST",
      winnerParticipantId: ME,
      mathDuel: mathDuel(),
    });
    const h = await loadPage("participant", model(roster("Me", b, ME), { duelHistory: [last] }));
    const banner = h.byId("duelBody").children[1];
    expect(banner.className).toBe("winner-banner tone-win exp-celebrate");
    expect(banner.firstChild!.textContent).toBe("YOU WON");
    expect(childTexts(banner)).toEqual(["+10 points"]);
    const details = h.byId("duelBody").querySelector("details")!;
    expect(childTexts(details)).toEqual(["View Duel Results"]);
  });
});

// ===============================================================================================================================
// participant.html — Pulse
// ===============================================================================================================================

describe("participant.html — Pulse", () => {
  const BOARD_TAGS = ["div", "span", "button"];

  it("shows a spectator both names, and whose turn it is, as literal text", async () => {
    const h = await loadPage("participant", model([]));
    for (const { i, a, b } of PAIRS) {
      const view = (p: unknown) => model(roster(a, b), { activeDuel: duel({ duelId: `d-${i}`, mechanicKey: "PULSE", pulse: p }) });
      await h.show(view(pulse()));
      const body = h.byId("duelBody");
      expect(inertnessProblems(h.win, body, ["div", "span"]), a).toEqual([]);
      expect(childTexts(body)).toEqual([`${a} vs ${b}`, "Both competitors are setting up their boards…"]);
      await h.show(view(pulse({ currentActorParticipantId: "p-b" })));
      expect(inertnessProblems(h.win, body, ["div", "span"]), b).toEqual([]);
      expect(childTexts(body)).toEqual([`${a} vs ${b}`, `${b}'s turn — watching…`]);
    }
  });

  it("names the opponent as literal text during play, with both boards and the confirm step intact", async () => {
    const h = await loadPage("participant", model([]));
    const view = (i: number, b: string) =>
      model(roster("Me", b, ME), {
        activeDuel: duel({
          duelId: `d-${i}`,
          competitorAParticipantId: ME,
          mechanicKey: "PULSE",
          pulse: pulse({ myCommittedAt: "2026-12-06T00:00:00Z", currentActorParticipantId: ME, myForms: FORMS }),
        }),
      });
    for (const { i, b } of PAIRS) {
      await h.show(view(i, b));
      const body = h.byId("duelBody");
      expect(inertnessProblems(h.win, body, BOARD_TAGS), b).toEqual([]);
      const labels = Array.from(body.querySelectorAll(".pulse-board-label"));
      expect(texts(labels)).toEqual([`Target Board (${b})`, "Your Board"]);
      expect(labels.every((l) => l.children.length === 0)).toBe(true);
      const hints = Array.from(body.querySelectorAll(".room-code-hint"));
      expect(texts(hints)).toEqual([`You vs ${b}`, "Your turn — tap a cell, then confirm"]);
      expect(hints[0].children).toHaveLength(0);
      expect(h.byId("pulseTargetBoard").querySelectorAll(".pulse-cell-targetable")).toHaveLength(64);
      expect(h.byId("pulseOwnBoard").querySelectorAll(".pulse-cell-own")).toHaveLength(2);
    }
    h.win.pulseGridCellClickTarget(2, 3);
    expect(h.byId("duelBody").querySelector(".pulse-confirm-bar span")?.textContent).toBe("Target D3?");
  });

  it("shows the finished Duel and both revealed boards with literal names", async () => {
    const h = await loadPage("participant", model([]));
    for (const { i, a, b } of PAIRS) {
      const last = (p: unknown) => completed({ duelId: `d-${i}`, mechanicKey: "PULSE", terminalResolution: "WON_LOST", winnerParticipantId: "p-a", pulse: p });
      await h.show(model(roster(a, b), { duelHistory: [last(pulse({ myForms: FORMS, opponentForms: FORMS }))] }));
      const body = h.byId("duelBody");
      expect(inertnessProblems(h.win, body, BOARD_TAGS), a).toEqual([]);
      expect(Array.from(body.children).map((c) => c.className)).toEqual(["duel-arena", "winner-banner tone-neutral", "pulse-board-label", "pulse-grid-wrap", "pulse-board-label", "pulse-grid-wrap"]);
      expect(body.children[0].textContent).toBe(`${a} vs ${b}`);
      expect(body.children[1].textContent).toBe(`${a} won (${a} vs ${b}).`);
      expect(body.children[1].children).toHaveLength(0);
      expect(texts(body.querySelectorAll(".pulse-board-label"))).toEqual([`${a}'s Board`, `${b}'s Board`]);

      await h.show(model(roster(a, b), { duelHistory: [last(pulse())] }));
      expect(Array.from(body.children).map((c) => c.className)).toEqual(["duel-arena", "winner-banner tone-neutral"]);
    }
  });

  it("keeps the second line of a competitor's headline", async () => {
    const last = completed({ mechanicKey: "PULSE", competitorAParticipantId: ME, terminalResolution: "WON_LOST", winnerParticipantId: ME, pulse: pulse() });
    const h = await loadPage("participant", model(roster("Me", HOSTILE[0], ME), { duelHistory: [last] }));
    const banner = h.byId("duelBody").children[1];
    expect(banner.className).toBe("winner-banner tone-win");
    expect(banner.firstChild!.textContent).toBe("YOU WON");
    expect(childTexts(banner)).toEqual(["+10 points"]);
  });
});
