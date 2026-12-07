import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Quiz and Voting rendering safety.
 *
 * A participant's display name is chosen by whoever joins; a Voting candidate's label is a participant's name or answer, or text the
 * host typed; a Quiz option is typed or imported by the host. Both pages show them to other people, so these renderers must produce
 * LITERAL text: no element, no attribute and no event handler may come out of the data.
 *
 * As in triviaPagesDomSafety.test.ts, the ACTUAL shipped pages run whole in jsdom, restored from storage into a live Session and fed
 * through their own GET /api/sessions/:id polling path. Assertions are on DOM structure and exact text, and events are dispatched on
 * every rendered element so that a handler attribute which survived into the DOM would run and set `window.__xss`.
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
  '<b id="quizB">bold</b>',
  `" onmouseover="${MARK}" x="`,
  `' onfocus='${MARK}' autofocus='`,
  `<a href="javascript:${MARK}">x</a>`,
  `</div><img src=x onerror=${MARK}>`,
  `</button><img src=x onerror=${MARK}>`,
  `</li></ul><img src=x onerror=${MARK}>`,
  `<iframe srcdoc="<script>parent.${MARK}</script>"></iframe>`,
  "&lt;img src=x onerror=1&gt; &amp;",
];

/** Ordinary values that must be shown exactly as typed. */
const ORDINARY = ["Alex", "José María — Ñandú", "O'Brien's", 'Ben "The Bluff" Neil', "Tom & Jerry", "5 > 3 and 2 < 4", "<3 quizzes", "Pat 😀 李雷"];

const VALUES = [...HOSTILE, ...ORDINARY];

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

function model(over: Record<string, unknown> = {}) {
  return {
    sessionId: SESSION_ID,
    state: "LOBBY_LOCKED",
    stateVersion: 4,
    participants: [{ participantId: ME, displayName: "Me" }],
    interactionNumber: 1,
    segmentNumber: 1,
    interactionState: null,
    currentInteractionInstanceId: null,
    currentEngineType: null,
    currentPrompt: null,
    submittedCount: null,
    eligibleParticipantCount: null,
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
    declaredCapabilities: ["QUIZ", "VOTING"],
    capabilitiesLocked: true,
    legacyUndeclared: false,
    activeDuel: null,
    duelHistory: [],
    ...over,
  };
}

const candidates = (labels: string[]) => labels.map((label, i) => ({ candidateId: `c-${i}`, ordinal: i, label }));

const votingRound = (labels: string[], interactionState: string, over: Record<string, unknown> = {}) =>
  model({
    interactionState,
    currentInteractionInstanceId: "i-1",
    currentEngineType: "VOTING",
    currentPrompt: { text: "Who wins?" },
    currentVotingCandidates: candidates(labels),
    ...over,
  });

const votingResults = (labels: string[]) => labels.map((label, i) => ({ candidateId: `c-${i}`, rank: i + 1, label, voteCount: i === 0 ? 1 : 0 }));

const question = (options: string[], over: Record<string, unknown> = {}) => ({
  interactionInstanceId: "q-1",
  promptText: "Which one?",
  options,
  pointsForCorrect: 10,
  answered: false,
  selectedOptionIndex: null,
  correctOptionIndex: null,
  isCorrect: null,
  ...over,
});

/** closesAt is far away so the page's own timer never closes the Quiz during a test. */
const quiz = (over: Record<string, unknown> = {}) => ({
  segmentId: "seg-1",
  closed: false,
  closesAt: "2999-01-01T00:00:00.000Z",
  questions: [],
  myProgress: { answered: 0, total: 1 },
  participantProgress: [],
  ...over,
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Inertness checks
// ---------------------------------------------------------------------------------------------------------------------------------

/** None of the markup under test authors an inline handler, so any on* attribute came from data. */
function inertnessProblems(win: any, root: Element, allowedTags: string[]): string[] {
  const problems: string[] = [];
  const elements = Array.from(root.querySelectorAll("*"));
  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    if (!allowedTags.includes(tag)) problems.push(`unexpected <${tag}>`);
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) problems.push(`<${tag}> carries ${name}`);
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
const buttons = (el: Element) => Array.from(el.querySelectorAll("button"));
const posts = (h: Harness) => h.calls.filter((c) => c.method === "POST");

// ===============================================================================================================================
// host.html
// ===============================================================================================================================

describe("host.html — Quiz progress", () => {
  it("shows every participant's name as literal text beside their count", async () => {
    const participantProgress = VALUES.map((displayName, i) => ({ participantId: `p-${i}`, displayName, answered: i % 3, total: 3 }));
    const h = await loadPage("host", model({ currentQuiz: quiz({ participantProgress }) }));
    const list = h.byId("quizParticipantProgress");
    expect(inertnessProblems(h.win, list, ["div"])).toEqual([]);
    expect(texts(list.querySelectorAll(".standing-name"))).toEqual(VALUES);
    expect(texts(list.querySelectorAll(".standing-score"))).toEqual(VALUES.map((_, i) => `${i % 3} / 3`));
    expect(Array.from(list.children).every((row) => row.className === "standing-row" && row.children.length === 2)).toBe(true);
    expect(Array.from(list.querySelectorAll(".standing-name")).every((name) => name.children.length === 0)).toBe(true);

    await h.show(model({ currentQuiz: quiz({ participantProgress: [] }) }));
    expect(list.childNodes).toHaveLength(0);
  });
});

describe("host.html — Voting", () => {
  it("lists candidate labels as literal text in the current turn", async () => {
    const h = await loadPage("host", votingRound(VALUES, "PROMPT_ACTIVE"));
    const list = h.byId("promptOptionsList");
    expect(inertnessProblems(h.win, list, ["li", "span"])).toEqual([]);
    expect(list.children).toHaveLength(VALUES.length);
    Array.from(list.children).forEach((row, i) => {
      expect(row.className).toBe("option-row");
      expect(texts(row.children)).toEqual([String(i + 1), VALUES[i]]);
      expect(row.children[0].className).toBe("option-index-badge");
      expect(row.children[1].children).toHaveLength(0);
    });
  });

  it("shows result labels as literal text with their vote counts", async () => {
    const h = await loadPage("host", votingRound(VALUES, "RESULT_REVEAL", { votingResults: votingResults(VALUES) }));
    const list = h.byId("votingResultsList");
    expect(inertnessProblems(h.win, list, ["div"])).toEqual([]);
    expect(texts(list.querySelectorAll(".result-name"))).toEqual(VALUES.map((label, i) => `#${i + 1} — ${label}`));
    expect(texts(list.querySelectorAll(".result-text"))).toEqual(VALUES.map((_, i) => (i === 0 ? "1 vote" : "0 votes")));
    expect(Array.from(list.children).every((card) => card.className === "result-card" && card.children.length === 2)).toBe(true);

    await h.show(votingRound(VALUES, "RESULT_REVEAL", { votingResults: [] }));
    expect(texts(list.children)).toEqual(["No votes were cast."]);
    expect(list.children[0].className).toBe("waiting");
  });
});

// ===============================================================================================================================
// participant.html
// ===============================================================================================================================

describe("participant.html — Voting", () => {
  it("draws each candidate as a button with a literal label, and a tap votes for that candidate", async () => {
    const h = await loadPage("participant", votingRound(VALUES, "PROMPT_ACTIVE", { myVoteCandidateId: "c-1" }));
    const list = h.byId("votingCandidatesList");
    expect(inertnessProblems(h.win, list, ["button", "span"])).toEqual([]);
    const rows = buttons(list);
    expect(rows).toHaveLength(VALUES.length);
    rows.forEach((button, i) => {
      expect(texts(button.children)).toEqual([String(i + 1), VALUES[i]]);
      expect(button.children[0].className).toBe("option-index-badge");
      expect(button.children[1].children).toHaveLength(0);
      expect(button.className).toBe(i === 1 ? "option-btn selected" : "option-btn");
      expect(button.disabled).toBe(false);
    });

    expect(posts(h)).toEqual([]);
    rows[3].click();
    await settle();
    expect(posts(h).map((c) => [c.url, c.body])).toEqual([[`/api/sessions/${SESSION_ID}/cast-vote`, { candidateId: "c-3" }]]);
  });

  it("disables the buttons once submissions are closed, and a tap sends nothing", async () => {
    const h = await loadPage("participant", votingRound(VALUES, "SUBMISSIONS_CLOSED"));
    const rows = buttons(h.byId("votingCandidatesList"));
    expect(rows).toHaveLength(VALUES.length);
    expect(rows.every((b) => b.disabled)).toBe(true);
    rows[0].click();
    await settle();
    expect(posts(h)).toEqual([]);
  });

  it("shows result labels as literal text and marks the viewer's own vote", async () => {
    const h = await loadPage(
      "participant",
      votingRound(VALUES, "RESULT_REVEAL", { votingResults: votingResults(VALUES), myVoteCandidateId: "c-2" })
    );
    const list = h.byId("votingResultsList");
    expect(inertnessProblems(h.win, list, ["div", "span"])).toEqual([]);
    expect(texts(list.querySelectorAll(".result-name"))).toEqual(
      VALUES.map((label, i) => `#${i + 1} — ${label}${i === 2 ? " (your vote)" : ""}`)
    );
    expect(texts(list.querySelectorAll(".result-text"))).toEqual(VALUES.map((_, i) => (i === 0 ? "1 vote" : "0 votes")));
    expect(Array.from(list.children).map((card) => card.className)).toEqual(VALUES.map((_, i) => (i === 2 ? "result-card own" : "result-card")));
    expect(texts(list.querySelectorAll("span.you"))).toEqual(["(your vote)"]);

    await h.show(votingRound(VALUES, "RESULT_REVEAL", { votingResults: [] }));
    expect(texts(list.children)).toEqual(["No votes were cast."]);
    expect(list.children[0].className).toBe("waiting");
  });
});

describe("participant.html — Quiz", () => {
  it("draws each option as a button with literal text, and a tap submits that option for that question", async () => {
    const h = await loadPage("participant", model({ currentQuiz: quiz({ questions: [question(VALUES)] }) }));
    const list = h.byId("quizOptionsList");
    expect(inertnessProblems(h.win, list, ["button", "span"])).toEqual([]);
    const rows = buttons(list);
    expect(rows).toHaveLength(VALUES.length);
    rows.forEach((button, i) => {
      expect(texts(button.children)).toEqual([String(i + 1), VALUES[i]]);
      expect(button.children[0].className).toBe("option-index-badge");
      expect(button.children[1].children).toHaveLength(0);
      expect(button.className).toBe("option-btn");
      expect(button.disabled).toBe(false);
    });

    expect(posts(h)).toEqual([]);
    rows[4].click();
    await settle();
    expect(posts(h).map((c) => [c.url, c.body])).toEqual([
      [`/api/sessions/${SESSION_ID}/submit-quiz`, { interactionInstanceId: "q-1", selectedOptionIndex: 4 }],
    ]);
  });

  it("keeps the selected, correct and wrong markings on the options", async () => {
    const h = await loadPage(
      "participant",
      model({ currentQuiz: quiz({ questions: [question(["a", "b", "c"], { answered: true, selectedOptionIndex: 0, correctOptionIndex: 2 })] }) })
    );
    expect(buttons(h.byId("quizOptionsList")).map((b) => b.className)).toEqual([
      "option-btn selected is-wrong-selected",
      "option-btn",
      "option-btn is-correct",
    ]);
  });

  it("shows every name in the Quiz standings as literal text and marks the viewer", async () => {
    const standings = [
      ...VALUES.map((displayName, i) => ({ participantId: `p-${i}`, displayName, score: 100 - i })),
      { participantId: ME, displayName: HOSTILE[0], score: 1 },
    ];
    const h = await loadPage("participant", model({ currentQuiz: quiz({ closed: true, questions: [question(["a", "b"])] }), standings }));
    const list = h.byId("quizCompleteStandingsList");
    expect(inertnessProblems(h.win, list, ["div", "span"])).toEqual([]);
    expect(texts(list.querySelectorAll(".standing-name"))).toEqual([...VALUES, `${HOSTILE[0]} (you)`]);
    expect(texts(list.querySelectorAll(".standing-score"))).toEqual(standings.map((s) => String(s.score)));
    const rowClasses = Array.from(list.children).map((row) => row.className);
    expect(rowClasses).toEqual([...VALUES.map(() => "standing-row"), "standing-row own"]);
    expect(texts(list.querySelectorAll("span.you"))).toEqual(["(you)"]);
  });
});
