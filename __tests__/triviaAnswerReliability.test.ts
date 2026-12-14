import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

import { createSession } from "../lib/session/createSession";
import { setSessionCapabilities } from "../lib/session/setSessionCapabilities";
import { joinSession } from "../lib/session/joinSession";
import { lockLobby } from "../lib/session/lockLobby";
import { prepareQuestions } from "../lib/session/prepareQuestions";
import { startSession } from "../lib/session/startSession";
import { submitResponse } from "../lib/session/submitResponse";
import { closeSubmissions } from "../lib/session/closeSubmissions";
import { revealResults } from "../lib/session/revealResults";
import { getSession } from "../lib/session/getSession";
import { InMemorySessionRepository } from "../lib/session/db/inMemorySessionRepository";

/**
 * TRIVIA-ANSWER-RELIABILITY-001. A player's answer against the periodic read of the room.
 *
 * The shipped participant.html runs whole in jsdom, restored from storage into a live Session, with the real polling factory. Every
 * read is answered by the current model; every answer request waits until the test answers it, fails it or leaves it hanging.
 * `read()` runs the page's own refresh function — the one the polling tick calls. Where the shape of a read decides what the page
 * shows (the saved answer at reveal), the read comes from the real server code over the in-memory repository, not from a model.
 *
 * What a real browser does with a press on a button that is replaced meanwhile (in Chrome a mouse press or a key is lost) cannot be
 * shown by jsdom, which still runs the listener of a detached node. Here the property that prevents it is checked — the buttons of a
 * question stay the same nodes — and the browser behaviour itself is covered by the browser checks of this change.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PARTICIPANT_HTML = read("public/participant.html");
const SESSION_SYNC_JS = read("public/sessionSync.js");
const POKER_PARTICIPANT_JS = read("public/pokerParticipant.js");
const SESSION_SPANISH_JS = read("public/sessionSpanish.js");

const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const TOKEN = "synthetic-participant-token";
const ME = "pppppppp-0000-0000-0000-00000000000a";
const Q1 = "iiiiiiii-0000-0000-0000-000000000001";
const Q2 = "iiiiiiii-0000-0000-0000-000000000002";
const CLOSED_ERROR = "Cannot submit a response unless the current interaction is PROMPT_ACTIVE.";

type Post = {
  url: string;
  headers: Record<string, string>;
  body: any;
  answer(status: number, json: unknown): void;
  fail(): void;
};

function model(over: Record<string, unknown> = {}): Record<string, any> {
  return {
    sessionId: SESSION_ID,
    state: "LOBBY_LOCKED",
    participants: [],
    interactionNumber: 1,
    interactionState: "PROMPT_ACTIVE",
    currentInteractionInstanceId: Q1,
    currentEngineType: "MULTIPLE_CHOICE",
    currentPrompt: { text: "Which one?", options: ["Alpha", "Beta", "Gamma", "Delta"], correctOptionIndex: null },
    questionProgress: { current: 1, total: 3 },
    submittedCount: 0,
    eligibleParticipantCount: 1,
    submissions: null,
    standings: [],
    successorSessionId: null,
    successorRoomCode: null,
    currentQuiz: null,
    activeDuel: null,
    duelHistory: [],
    ...over,
  };
}
/** One player's reads of one question from the real server code: while open, and revealed after saving `choice` (or nothing). */
async function serverQuestion(choice: number | null) {
  const repo = new InMemorySessionRepository();
  const session = await createSession(repo);
  await setSessionCapabilities(repo, session.sessionId, session.hostToken, ["TRIVIA"]);
  const me = await joinSession(repo, session.roomCode, "Me");
  await lockLobby(repo, session.sessionId, session.hostToken);
  const prepared = await prepareQuestions(repo, session.sessionId, session.hostToken, [
    { promptText: "Which one?", options: ["Alpha", "Beta", "Gamma", "Delta"], correctOptionIndex: 1 },
  ]);
  const { preparedQuestionId } = prepared.questions[0];
  await startSession(repo, session.sessionId, session.hostToken, { engineType: "MULTIPLE_CHOICE", preparedQuestionId });
  const open = await getSession(repo, session.sessionId, me.participantToken);
  if (choice !== null) await submitResponse(repo, session.sessionId, me.participantToken, String(choice));
  await closeSubmissions(repo, session.sessionId, session.hostToken);
  await revealResults(repo, session.sessionId, session.hostToken);
  const revealed = await getSession(repo, session.sessionId, me.participantToken);
  return { participantId: me.participantId, open: open as unknown as Record<string, any>, revealed: revealed as unknown as Record<string, any> };
}

const second = (over: Record<string, unknown> = {}) => model({ interactionNumber: 2, currentInteractionInstanceId: Q2, ...over });
const accepted = (index: number, questionId = Q1) => ({
  submissionId: "s-1",
  sessionId: SESSION_ID,
  interactionInstanceId: questionId,
  participantId: ME,
  text: String(index),
  updatedAt: "2026-12-08T00:00:00.000Z",
});

const openWindows: Array<{ close(): void }> = [];
afterEach(() => {
  while (openWindows.length) openWindows.pop()!.close();
});

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
async function settle(times = 8) {
  for (let i = 0; i < times; i++) await tick();
}

type PlayerOptions = {
  /** Shortens the page's own time limit for an answer. Only for the test of a request that never answers: anywhere else it would make
   *  the outcome depend on how fast the machine is. */
  answerTimeoutMs?: number;
  participantId?: string;
  /** Runs the page's Spanish layer, as the live page does by default. */
  spanish?: boolean;
};

async function loadPlayer(initial = model(), opts: PlayerOptions = {}) {
  let current = initial;
  const posts: Post[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    if (!/Not implemented/.test(String(error?.message))) console.error(error);
  });
  const dom = new JSDOM(PARTICIPANT_HTML, {
    url: "http://localhost/participant.html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const w = window as any;
      w.scrollTo = () => {};
      w.sessionStorage.setItem("urbano_gaming_active_runtime_type", "SESSION");
      w.sessionStorage.setItem("urbano_gaming_dev_harness_participant", JSON.stringify({ sessionId: SESSION_ID, participantId: opts.participantId ?? ME, participantToken: TOKEN, displayName: "Me" }));
      const short = opts.answerTimeoutMs;
      if (short !== undefined) {
        // only waits of 5 s or more (the answer's time limit); the polling interval is untouched
        const realTimeout = w.setTimeout.bind(w);
        w.setTimeout = (fn: unknown, ms?: number, ...rest: unknown[]) => realTimeout(fn, ms !== undefined && ms >= 5000 ? short : ms, ...rest);
      }
      const reply = (status: number, json: unknown) => ({ status, json: async () => json });
      w.fetch = (url: string, init: any = {}) => {
        if ((init.method ?? "GET") === "GET") return Promise.resolve(reply(200, JSON.parse(JSON.stringify(current))));
        return new Promise((resolve, reject) => {
          posts.push({
            url: String(url),
            headers: init.headers ?? {},
            body: JSON.parse(init.body),
            answer: (status, json) => resolve(reply(status, json)),
            fail: () => reject(new TypeError("Failed to fetch")),
          });
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      };
      w.eval(SESSION_SYNC_JS);
      w.eval(POKER_PARTICIPANT_JS);
    },
  });
  openWindows.push(dom.window);
  if (opts.spanish) dom.window.eval(SESSION_SPANISH_JS);
  const win = dom.window as any;
  const doc = win.document as Document;
  await settle();
  await win.participantRefresh();
  const buttons = () => Array.from(doc.getElementById("optionsList")!.children) as HTMLButtonElement[];
  const marked = (cls: string) => buttons().map((b, i) => (b.classList.contains(cls) ? i : -1)).filter((i) => i >= 0);
  return {
    win,
    doc,
    posts,
    buttons,
    marked,
    note: () => {
      const el = doc.getElementById("optionsSubmittedNote")!;
      return el.style.display === "none" ? "" : (el.textContent ?? "");
    },
    banner: () => (doc.getElementById("status-banner")!.style.display === "none" ? "" : doc.getElementById("status-banner")!.textContent),
    async read(next?: Record<string, unknown>) {
      if (next) current = next;
      await win.participantRefresh();
      await settle(2);
    },
    async tap(i: number) {
      buttons()[i].click();
      await settle();
    },
  };
}

describe("participant.html — the periodic read and the controls in use", () => {
  it("keeps the same option buttons through the reads of one question, so the control under the finger is still there", async () => {
    const h = await loadPlayer();
    const nodes = h.buttons();
    for (let n = 1; n <= 3; n++) await h.read(model({ submittedCount: n }));
    expect(h.buttons().every((b, i) => b === nodes[i] && b.isConnected)).toBe(true);
    nodes[2].click();
    await settle();
    expect(h.posts.map((p) => p.body)).toEqual([{ text: "2" }]);
  });

  it("keeps keyboard focus on the option through a read", async () => {
    const h = await loadPlayer();
    const focused = h.buttons()[1];
    focused.focus();
    await h.read(model({ submittedCount: 1 }));
    expect(h.doc.activeElement === focused, "focus is still on the option").toBe(true);
  });

  it("builds new buttons for a new question, even with the same options: nothing held on the old ones carries over", async () => {
    const h = await loadPlayer();
    const nodes = h.buttons();
    await h.read(second());
    expect(h.buttons().some((b) => nodes.includes(b))).toBe(false);
    expect(h.buttons()).toHaveLength(4);
  });
});

describe("participant.html — confirmation only when the server accepts", () => {
  it("shows a choice on its way as being sent, through later reads, and as saved only once accepted", async () => {
    const h = await loadPlayer();
    await h.tap(2);
    await h.read(model({ submittedCount: 1 }));
    expect(h.marked("selected")).toEqual([]);
    expect(h.marked("pending")).toEqual([2]);
    expect(h.note()).toBe("Sending your answer…");
    expect(h.posts[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(h.posts[0].url).toBe(`/api/sessions/${SESSION_ID}/submit`);
    h.posts[0].answer(200, accepted(2));
    await settle();
    expect(h.marked("selected")).toEqual([2]);
    expect(h.marked("pending")).toEqual([]);
    expect(h.note()).toBe("Answer locked in — tap another option to change it until submissions close.");
  });

  it("keeps a choice whose fate is unknown, still says so after later reads, and a tap sends it again", async () => {
    const h = await loadPlayer();
    await h.tap(2);
    h.posts[0].fail();
    await settle();
    for (let n = 0; n < 3; n++) await h.read();
    expect(h.marked("selected")).toEqual([]);
    expect(h.marked("unconfirmed")).toEqual([2]);
    expect(h.note()).toMatch(/^Not confirmed/);
    expect(h.posts).toHaveLength(1); // nothing is sent again by itself
    await h.tap(2);
    expect(h.posts.map((p) => p.body)).toEqual([{ text: "2" }, { text: "2" }]);
    h.posts[1].answer(200, accepted(2));
    await settle();
    expect(h.marked("selected")).toEqual([2]);
    expect(h.marked("unconfirmed")).toEqual([]);
  });

  it("treats a server fault, an unreadable success and a request that never answers as unknown", async () => {
    for (const outcome of ["500", "unreadable", "hang"] as const) {
      const h = await loadPlayer(model(), outcome === "hang" ? { answerTimeoutMs: 25 } : {});
      await h.tap(1);
      if (outcome === "500") h.posts[0].answer(500, { error: "Failed to submit response." });
      if (outcome === "unreadable") h.posts[0].answer(200, null); // e.g. a captive portal's page instead of the answer
      if (outcome === "hang") await new Promise((r) => setTimeout(r, 120));
      await settle();
      await h.read();
      expect({ outcome, selected: h.marked("selected"), unconfirmed: h.marked("unconfirmed") }).toEqual({ outcome, selected: [], unconfirmed: [1] });
      expect(h.note()).toMatch(/^Not confirmed/);
    }
  });

  it("says that a tap arrived after submissions closed, keeps saying it, and keeps the saved answer highlighted", async () => {
    const h = await loadPlayer();
    await h.tap(1);
    h.posts[0].answer(200, accepted(1));
    await settle();
    await h.tap(3);
    h.posts[1].answer(409, { error: CLOSED_ERROR });
    await settle();
    await h.read(model({ interactionState: "SUBMISSIONS_CLOSED" }));
    await h.read();
    expect(h.marked("selected")).toEqual([1]);
    expect(h.note()).toMatch(/^Too late/);
    expect(h.buttons().every((b) => b.disabled)).toBe(true);
    await h.tap(2);
    expect(h.posts).toHaveLength(2);
  });

  it("does not claim that nothing arrived when an earlier tap was never confirmed", async () => {
    const h = await loadPlayer();
    await h.tap(1);
    h.posts[0].answer(200, accepted(1));
    await settle();
    await h.tap(2);
    h.posts[1].fail();
    await settle();
    await h.tap(2); // sent again after the question closed, before any read says so
    h.posts[2].answer(409, { error: CLOSED_ERROR });
    await settle();
    await h.read(model({ interactionState: "SUBMISSIONS_CLOSED" }));
    expect(h.note()).toBe("Closed. An earlier tap wasn't confirmed; results will show what was saved.");
    expect(h.buttons().every((b) => b.disabled)).toBe(true);
  });

  it("stops asking for a tap once submissions are closed", async () => {
    const late = await loadPlayer();
    await late.tap(1);
    late.posts[0].answer(200, accepted(1, Q2));
    await settle();
    await late.read(second());
    expect(late.note()).toMatch(/Tap another option/);
    await late.read(second({ interactionState: "SUBMISSIONS_CLOSED" }));
    expect(late.note()).toBe("A late tap was saved on this question.");

    const refused = await loadPlayer();
    await refused.tap(1);
    refused.posts[0].answer(403, { error: "Access denied." });
    await settle();
    expect(refused.note()).toMatch(/Tap an option/);
    await refused.read(model({ interactionState: "SUBMISSIONS_CLOSED" }));
    expect(refused.note()).toBe("Not saved. Submissions are closed.");
  });
});

describe("participant.html — one answer travels at a time", () => {
  it("sends a change made while the first answer travels after it, never alongside", async () => {
    const h = await loadPlayer();
    await h.tap(0);
    await h.tap(3);
    expect(h.posts).toHaveLength(1);
    expect(h.marked("pending")).toEqual([3]);
    h.posts[0].answer(200, accepted(0));
    await settle();
    expect(h.posts.map((p) => p.body)).toEqual([{ text: "0" }, { text: "3" }]);
    h.posts[1].answer(200, accepted(3));
    await settle();
    expect(h.marked("selected")).toEqual([3]);
    expect(h.marked("pending")).toEqual([]);
  });

  it("sends nothing by itself after an unknown outcome: the waiting change is shown as not confirmed", async () => {
    const h = await loadPlayer();
    await h.tap(0);
    await h.tap(3);
    h.posts[0].fail();
    await settle();
    expect(h.posts).toHaveLength(1);
    expect(h.marked("unconfirmed")).toEqual([3]);
    await h.tap(3);
    expect(h.posts.map((p) => p.body)).toEqual([{ text: "0" }, { text: "3" }]);
  });

  it("never sends a waiting change to a question that closed, and says it", async () => {
    const h = await loadPlayer();
    await h.tap(0);
    await h.tap(3);
    await h.read(model({ interactionState: "SUBMISSIONS_CLOSED" }));
    h.posts[0].answer(200, accepted(0));
    await settle();
    expect(h.posts).toHaveLength(1);
    expect(h.marked("selected")).toEqual([0]);
    expect(h.note()).toMatch(/^Too late/);
  });

  it("never sends a choice to another question, even if a read changes the question without a new number", async () => {
    for (const outcome of ["accepted", "failed"] as const) {
      const h = await loadPlayer();
      await h.tap(0);
      await h.tap(3);
      await h.read(model({ currentInteractionInstanceId: Q2 }));
      if (outcome === "accepted") h.posts[0].answer(200, accepted(0));
      else h.posts[0].fail();
      await settle();
      expect({ outcome, sent: h.posts.map((p) => p.body.text) }).toEqual({ outcome, sent: ["0"] });
    }
  });

  it("never sends a waiting change to the next question", async () => {
    const h = await loadPlayer();
    await h.tap(0);
    await h.tap(3);
    await h.read(second());
    h.posts[0].answer(200, accepted(0));
    await settle();
    expect(h.posts).toHaveLength(1);
    expect([h.marked("selected"), h.marked("pending"), h.marked("unconfirmed")]).toEqual([[], [], []]);
  });
});

describe("participant.html — what the server holds", () => {
  it("says it on the next question when the server saved a late tap there (the request names no question)", async () => {
    for (const pageAlreadyMoved of [false, true]) {
      const h = await loadPlayer();
      await h.tap(1);
      if (pageAlreadyMoved) await h.read(second());
      h.posts[0].answer(200, accepted(1, Q2));
      await settle();
      if (!pageAlreadyMoved) {
        expect(h.marked("selected")).toEqual([]); // not confirmed for the question it was tapped on
        await h.read(second());
      }
      expect({ pageAlreadyMoved, selected: h.marked("selected") }).toEqual({ pageAlreadyMoved, selected: [1] });
      expect(h.note()).toMatch(/late tap was saved on this question/);
    }
  });

  it("forgets an earlier late save once a newer tap has been sent and its fate is unknown", async () => {
    const h = await loadPlayer();
    await h.tap(0);
    h.posts[0].answer(200, accepted(0, Q2)); // saved on the next question, which this page has not read yet
    await settle();
    await h.tap(2); // the server may now hold this one instead
    h.posts[1].fail();
    await settle();
    await h.read(second());
    expect(h.marked("selected")).toEqual([]);
    expect(h.note()).not.toMatch(/late tap/);
  });

  it("at reveal highlights what the server holds, not what this page last saw", async () => {
    // the server saved 2; the page lost the reply to that change and last knew 0
    const changed = await serverQuestion(2);
    const h = await loadPlayer(changed.open, { participantId: changed.participantId });
    await h.tap(0);
    h.posts[0].answer(200, accepted(0, changed.open.currentInteractionInstanceId));
    await settle();
    await h.tap(2);
    h.posts[1].fail();
    await settle();
    await h.read(changed.revealed);
    expect(h.marked("selected")).toEqual([2]);
    expect(h.marked("is-wrong-selected")).toEqual([2]);
    expect(h.marked("unconfirmed")).toEqual([]);

    const nothingSaved = await serverQuestion(null);
    const n = await loadPlayer(nothingSaved.open, { participantId: nothingSaved.participantId });
    await n.tap(3);
    n.posts[0].fail();
    await settle();
    await n.read(nothingSaved.revealed);
    expect([n.marked("selected"), n.marked("unconfirmed"), n.marked("is-wrong-selected")]).toEqual([[], [], []]);
  });

  it("at reveal shows a saved answer this page never saw, as after a reload", async () => {
    for (const choice of [1, 3]) {
      const server = await serverQuestion(choice);
      const h = await loadPlayer(server.revealed, { participantId: server.participantId });
      expect({ choice, selected: h.marked("selected"), correct: h.marked("is-correct"), wrong: h.marked("is-wrong-selected") }).toEqual({
        choice,
        selected: [choice],
        correct: [1],
        wrong: choice === 1 ? [] : [choice],
      });
    }
  });
});

describe("participant.html — the answer's status in Spanish", () => {
  it("says it in Spanish and writes it once, however many reads follow", async () => {
    const h = await loadPlayer(model(), { spanish: true });
    await h.tap(1);
    expect(h.note()).toBe("Enviando tu respuesta…");
    h.posts[0].answer(200, accepted(1));
    await settle();
    expect(h.note()).toMatch(/^Respuesta guardada/);
    let writes = 0;
    new h.win.MutationObserver((records: unknown[]) => (writes += records.length)).observe(h.doc.getElementById("optionsSubmittedNote")!, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    await h.read();
    await h.read();
    expect({ writes, note: h.note().slice(0, 18) }).toEqual({ writes: 0, note: "Respuesta guardada" });
  });

  it("has a translation for everything the status line can say", async () => {
    const paint = PARTICIPANT_HTML.slice(PARTICIPANT_HTML.indexOf("function paintAnswerNote("), PARTICIPANT_HTML.indexOf("function tellAnswer("));
    const sentences = [...paint.matchAll(/"([^"\n]*)"/g)].map((m) => m[1]).filter((text) => text.trim().includes(" "));
    expect(sentences.length).toBeGreaterThanOrEqual(13);
    const dom = new JSDOM(`<!doctype html><body>${sentences.map(() => "<p></p>").join("")}</body>`, {
      url: "http://localhost/participant.html",
      runScripts: "outside-only",
    });
    openWindows.push(dom.window);
    const lines = Array.from(dom.window.document.querySelectorAll("p"));
    lines.forEach((line, i) => (line.textContent = sentences[i]));
    dom.window.eval(SESSION_SPANISH_JS);
    expect(sentences.filter((text, i) => lines[i].textContent === text)).toEqual([]);
  });
});
