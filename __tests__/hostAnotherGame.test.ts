import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";

/**
 * public/host.html run whole. A game is chosen on the Home, never on this page: "Change Game" goes back there, and so does an
 * address that names no game. What was one tap on the old in-page list (another room, another table) is still one tap.
 */
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const HTML = read("public/host.html");
const SESSION_SYNC_JS = read("public/sessionSync.js");
// jsdom cannot navigate, so where the page would go is written down instead. "replace" leaves nothing behind for "back".
const TO_HOME = /location\.replace\("\/"\)/g;
const TO_URL = /location\.replace\(url\.href\)/g;

const openWindows: Array<{ close(): void }> = [];
afterEach(() => {
  while (openWindows.length) openWindows.pop()!.close();
});

async function until(predicate: () => boolean, label: string) {
  const deadline = Date.now() + 3000;
  for (;;) {
    await new Promise((r) => setTimeout(r, 0));
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
  }
}

type Server = { tableClosed?: boolean; handInProgress?: boolean; session?: Record<string, unknown> };

function openHostPage(search: string, stored: Record<string, string> = {}, server: Server = {}) {
  const calls: Array<{ request: string; body: any }> = [];
  const left: string[] = [];
  let closedAt: string | null = server.tableClosed ? "2026-12-14T00:00:00.000Z" : null;
  const respond = (method: string, url: string) => {
    if (method === "POST" && url === "/api/gaming/poker/tables") return { status: 201, json: { pokerTableId: "t1", roomCode: "ABC234", hostToken: "h1" } };
    if (url.endsWith("/close")) {
      closedAt = "2026-12-14T00:00:00.000Z";
      return { status: 200, json: { pokerTableId: "t1", closedAt, alreadyClosed: false } };
    }
    if (method === "GET" && url.startsWith("/api/gaming/poker/tables/t1")) {
      return server.handInProgress
        ? { status: 200, json: { currentHandId: "h-1", currentHandOrdinal: 1, street: "FLOP", board: [], pot: 30, seats: [], closedAt } }
        : { status: 200, json: { currentHandId: null, street: null, board: [], pot: 0, seats: [], closedAt } };
    }
    if (method === "POST" && url === "/api/sessions") return { status: 201, json: { sessionId: "s2", roomCode: "QRS567", hostToken: "h2" } };
    if (url.endsWith("/capabilities")) return { status: 200, json: {} };
    if (method === "GET" && url === "/api/sessions/s1" && server.session) return { status: 200, json: server.session };
    return { status: 404, json: { error: "unexpected" } };
  };
  const html = HTML.replace(TO_HOME, 'window.__left("home")').replace(TO_URL, "window.__left(url.href)");
  const dom = new JSDOM(html, {
    url: "http://localhost/host.html" + search,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      const w = window as any;
      w.confirm = () => true;
      w.__left = (way: string) => left.push(way);
      for (const [key, value] of Object.entries(stored)) w.sessionStorage.setItem(key, value);
      w.fetch = async (url: string, init: any = {}) => {
        const method = init.method ?? "GET";
        calls.push({ request: `${method} ${url}`, body: init.body ? JSON.parse(init.body) : null });
        const out = respond(method, String(url));
        return { status: out.status, json: async () => out.json };
      };
      w.eval(SESSION_SYNC_JS);
    },
  });
  openWindows.push(dom.window);
  const doc = dom.window.document;
  const byId = (id: string) => doc.getElementById(id) as HTMLButtonElement;
  const sent = (request: string) => calls.filter((c) => c.request === request);
  const storage = () => ({ ...dom.window.sessionStorage }) as unknown as Record<string, string>;
  const kept = () => Object.keys(storage()).filter((k) => k.startsWith("urbano_gaming"));
  return { win: dom.window as any, doc, byId, sent, left, storage, kept };
}

/** A tab whose Trivia room has finished, saved under the given page's slot. */
const finishedTrivia = (slot: string) => ({
  stored: {
    ["urbano_gaming_active_host_runtime_type:" + slot]: "SESSION",
    ["urbano_gaming_dev_harness_host:" + slot]: JSON.stringify({ sessionId: "s1", roomCode: "QRS567", hostToken: "h1" }),
  },
  server: { session: { state: "SESSION_COMPLETE", declaredCapabilities: ["TRIVIA"], participants: [] } },
});

/** A tab that opened a Poker table and ended it. */
async function endedTable() {
  const page = openHostPage("?experience=poker");
  page.byId("btn-create-runtime").click();
  await until(() => page.byId("poker-host-panels").style.display === "block", "the table");
  page.byId("btn-poker-end-table").click();
  await until(() => page.byId("btn-change-game-poker").style.display === "block", "the ended table");
  return page;
}

describe("host page: the games are chosen on the Home", () => {
  it("has no list of games of its own", () => {
    expect(HTML).not.toContain("selectGame('");
    expect(HTML).not.toContain('id="picker"');
    expect(HTML.match(TO_HOME)).toHaveLength(2); // the two ways to the Home the tests below observe
  });

  it.each([
    ["poker", "Host Poker", "Create Poker Table"],
    ["trivia", "Host Trivia", "Create Trivia Session"],
    ["quiz", "Host Quiz", "Create Quiz Session"],
    ["duel", "Host Duel", "Create Duel Session"],
  ])("opened for %s it shows that game's setup and stays", (game, title, button) => {
    const page = openHostPage("?experience=" + game);
    expect(page.byId("pre-create").style.display).toBe("block");
    expect(page.byId("preCreateTitle").textContent).toBe(title);
    expect(page.byId("btn-create-runtime").textContent).toBe(button);
    expect(page.left).toEqual([]);
  });

  it.each(["", "?experience=nope"])("with no game in the address (%j) and no room to restore it goes to the Home", (search) => {
    expect(openHostPage(search).left).toEqual(["home"]);
  });

  it("a saved kind of room with nothing behind it goes to the Home too", () => {
    const page = openHostPage("", { urbano_gaming_active_host_runtime_type: "POKER_TABLE" });
    expect(page.left).toEqual(["home"]);
  });

  it("an open room is restored, not sent away, even where the address names no game", async () => {
    const page = openHostPage("", {
      urbano_gaming_active_host_runtime_type: "POKER_TABLE",
      urbano_gaming_host_poker: JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h1" }),
    });
    await until(() => page.byId("poker-host-panels").style.display === "block", "the table");
    expect(page.left).toEqual([]);
  });

  it("'Change Game' before opening anything goes to the Home", () => {
    const page = openHostPage("?experience=trivia");
    (page.doc.querySelector("#pre-create .btn-change-game") as HTMLButtonElement).click();
    expect(page.left).toEqual(["home"]);
  });

  it("'Change Game' on a finished room forgets it and goes to the Home", async () => {
    const { stored, server } = finishedTrivia("trivia");
    const page = openHostPage("?experience=trivia", stored, server);
    await until(() => page.byId("btn-change-game-session").style.display === "inline-block", "Change Game");
    page.byId("btn-change-game-session").click();
    expect(page.left).toEqual(["home"]);
    expect(page.kept()).toEqual([]);
  });

  it("'Change Game' after ending a Poker table forgets the table and goes to the Home", async () => {
    const page = await endedTable();
    expect(page.kept()).toContain("urbano_gaming_host_poker:poker");
    page.byId("btn-change-game-poker").click();
    expect(page.left).toEqual(["home"]);
    expect(page.kept()).toEqual([]);
  });
});

describe("host page: another room of the same game, without leaving", () => {
  it("an open table offers no new one", async () => {
    const page = openHostPage("?experience=poker");
    page.byId("btn-create-runtime").click();
    await until(() => page.byId("btn-poker-end-table").style.display === "block", "the open table");
    expect(page.byId("btn-poker-new-table").style.display).toBe("none");
  });

  it("'Create New Table' forgets the ended table and loads a clean Poker setup", async () => {
    const page = await endedTable();
    expect(page.byId("btn-poker-new-table").style.display).toBe("block");
    page.byId("btn-poker-new-table").click();
    expect(page.left).toEqual(["http://localhost/host.html?experience=poker"]);
    expect(page.kept()).toEqual([]);

    const reloaded = openHostPage("?experience=poker", page.storage());
    expect(reloaded.byId("pre-create").style.display).toBe("block");
    expect(reloaded.byId("btn-create-runtime").disabled).toBe(false);
    expect(reloaded.left).toEqual([]);
  });

  it("'Create New Table' opens the Poker setup even for a table made on another game's address, keeping the way back to admin", async () => {
    const page = openHostPage(
      "?experience=trivia&from=admin",
      {
        "urbano_gaming_active_host_runtime_type:trivia": "POKER_TABLE",
        "urbano_gaming_host_poker:trivia": JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h1" }),
      },
      { tableClosed: true },
    );
    await until(() => page.byId("btn-poker-new-table").style.display === "block", "Create New Table");
    page.byId("btn-poker-new-table").click();
    expect(page.left).toEqual(["http://localhost/host.html?experience=poker&from=admin"]);
  });

  it("coming back to an ended table still offers a new one", async () => {
    const page = openHostPage(
      "?experience=poker",
      {
        "urbano_gaming_active_host_runtime_type:poker": "POKER_TABLE",
        "urbano_gaming_host_poker:poker": JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h1" }),
      },
      { tableClosed: true },
    );
    await until(() => page.byId("btn-poker-new-table").style.display === "block", "Create New Table");
    expect(page.left).toEqual([]);
  });

  it("an ended table is shown once: the next time the page opens in the tab it is the setup, not the old table", async () => {
    const poker = (slot: string) => ({
      ["urbano_gaming_active_host_runtime_type:" + slot]: "POKER_TABLE",
      ["urbano_gaming_host_poker:" + slot]: JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h1" }),
    });
    const first = openHostPage("?experience=poker", poker("poker"), { tableClosed: true });
    await until(() => first.byId("btn-poker-new-table").style.display === "block", "the ended table");
    expect(JSON.parse(first.storage()["urbano_gaming_host_poker:poker"]).closedSeen).toBe(true);

    const second = openHostPage("?experience=poker", first.storage(), { tableClosed: true });
    expect(second.byId("pre-create").style.display).toBe("block");
    expect(second.byId("btn-create-runtime").textContent).toBe("Create Poker Table");
    expect(second.byId("poker-host-panels").style.display).not.toBe("block");
    expect(second.sent("GET /api/gaming/poker/tables/t1")).toHaveLength(0);
    expect(second.kept().filter((k) => k.startsWith("urbano_gaming_host_poker"))).toEqual([]);
    expect(second.left).toEqual([]);
  });

  it("a table that is still open is restored every time", async () => {
    const stored = {
      "urbano_gaming_active_host_runtime_type:poker": "POKER_TABLE",
      "urbano_gaming_host_poker:poker": JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h1" }),
    };
    const first = openHostPage("?experience=poker", stored);
    await until(() => first.byId("btn-poker-end-table").style.display === "block", "the open table");
    const second = openHostPage("?experience=poker", first.storage());
    await until(() => second.byId("btn-poker-end-table").style.display === "block", "the open table again");
    expect(JSON.parse(second.storage()["urbano_gaming_host_poker:poker"]).closedSeen).toBeUndefined();
    expect(second.byId("pokerHandHint").textContent).toBe(""); // no hand, nothing to explain
  });

  it("End Table is available in the middle of a hand, and asks what ending it then means", async () => {
    const asked: string[] = [];
    const page = openHostPage("?experience=poker", {
      "urbano_gaming_active_host_runtime_type:poker": "POKER_TABLE",
      "urbano_gaming_host_poker:poker": JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h1" }),
    }, { handInProgress: true });
    await until(() => page.byId("btn-poker-end-table").style.display === "block", "the table");
    expect(page.byId("btn-poker-start-hand").disabled).toBe(true);
    expect(page.byId("btn-poker-end-table").disabled).toBe(false);
    expect(page.byId("pokerHandHint").textContent).toBe("A hand is in progress. The next one can be dealt when it ends; you can end the table at any time.");
    page.win.confirm = (q: string) => { asked.push(q); return true; };
    page.byId("btn-poker-end-table").click();
    await until(() => page.sent("POST /api/gaming/poker/tables/t1/close").length === 1, "the request");
    expect(asked).toEqual(["A hand is being played. If you end the table now, that hand is cancelled and its chips are not counted. End the table?"]);
  });

  it("'Create New Session' after a reload opens another room of the same game", async () => {
    const { stored, server } = finishedTrivia("trivia");
    const page = openHostPage("?experience=trivia", stored, server);
    await until(() => page.byId("btn-new-session").style.display === "inline-block", "Create New Session");
    page.byId("btn-new-session").click();
    await until(() => page.sent("POST /api/sessions/s2/capabilities").length === 1, "the new room's game");
    expect(page.sent("POST /api/sessions")).toHaveLength(1);
    expect(page.sent("POST /api/sessions/s2/capabilities")[0].body.capabilities).toEqual(["TRIVIA"]);
  });

  it("repeats the game of the room on screen, not of the address (a Trivia room made from the old list on the Poker address)", async () => {
    const { stored, server } = finishedTrivia("poker");
    const page = openHostPage("?experience=poker", stored, server);
    await until(() => page.byId("btn-new-session").style.display === "inline-block", "Create New Session");
    page.byId("btn-new-session").click();
    await until(() => page.sent("POST /api/sessions/s2/capabilities").length === 1, "the new room's game");
    expect(page.sent("POST /api/sessions/s2/capabilities")[0].body.capabilities).toEqual(["TRIVIA"]);
    expect(page.sent("POST /api/gaming/poker/tables")).toEqual([]);
  });
});
