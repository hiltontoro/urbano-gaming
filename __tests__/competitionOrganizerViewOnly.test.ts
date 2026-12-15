import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { openAdminPage, type AdminPage, type PageTransport } from "./helpers/competitionAdminPageHarness";

/**
 * Founder decision 2026-12-11 — a finished or cancelled tournament stays readable for its organizer, and nothing on the page can change it.
 * The SHIPPED /competitions-admin.html (and competitionCaptainResults.js) run whole in jsdom; the server is played by the test. A page that says ORGANIZER_VIEW_ONLY in its
 * list must show the teams, the results and the champion with no form, field or decision, and must ask the server for nothing but the list, the view and the standings.
 * The same data listed as ORGANIZER is the negative control: the detector used here does see the organizer controls when they are there.
 */

const CAPTAIN_RESULTS = readFileSync(path.join(process.cwd(), "public/competitionCaptainResults.js"), "utf8");
const DONE = "c-done";
const LIVE = "c-live";
const SIGNED_IN = { status: "authenticated", email: "a@example.com", gamingMemberId: "m-1", displayName: "Pat Organizer" };
const NAMES = ["Los Halcones", "Los Pumas", "Los Toros", "Los Lobos"];
const teamId = (n: number) => `team-${n}`;

function view(competitionId: string, over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const fixture = (role: string, id: string, a: number, b: number, score: [number, number], winner: number, state = "FINALIZED") => ({
    fixture: { competitionFixtureId: id, competitionId, fixtureRole: role, state, scheduledAt: "2026-11-01T10:00:00Z", teamACompetitionTeamId: teamId(a), teamBCompetitionTeamId: teamId(b), scorekeeperGamingMemberId: null },
    myRoster: null, opponentRosterDeclared: false, score: { competitionFixtureEvidenceId: `ev-${id}`, teamAScore: score[0], teamBScore: score[1] },
    finalization: { winningCompetitionTeamId: teamId(winner), outcomeType: state === "FORFEIT_FINALIZED" ? "FORFEIT" : "NORMAL" },
  });
  return {
    view: {
      competition: { competitionId, publicCode: "AbCdEfGhIjKlMnOpQrStUv", activityKey: "SOCCER_5V5", name: `Cup ${competitionId}`, organizerGamingMemberId: "m-1", state: "COMPLETE", cancelledReason: null, createdAt: "2026-10-01T00:00:00Z", publishedAt: null, ...over },
      teams: NAMES.map((name, i) => ({ competitionTeamId: teamId(i + 1), name, captainDisplayName: `Captain ${i + 1}`, publicCode: `code-${i + 1}` })),
      pendingTeamProposals: [], rejectedTeamProposals: [],
      fixtures: [fixture("FINAL", "fx-f", 1, 3, [1, 1], 1), fixture("SEMIFINAL_1", "fx-1", 1, 2, [2, 1], 1), fixture("SEMIFINAL_2", "fx-2", 3, 4, [3, 0], 3, "FORFEIT_FINALIZED")],
      isOrganizer: true,
      ...extra,
    },
  };
}

const ADMIN = "/api/gaming/competitions/administration";
type Entry = { competitionId: string; name: string; state: string; access: string };
const entry = (competitionId: string, state: string, access: string): Entry => ({ competitionId, name: `Cup ${competitionId}`, state, access });

function server(entries: Entry[], views: Record<string, unknown>, rounds?: unknown): PageTransport {
  return ({ url }) => {
    if (url === ADMIN) return { status: 200, json: { competitions: entries, operations: { createCompetition: false } } };
    const detail = /^\/api\/gaming\/competitions\/([a-z0-9-]+)$/.exec(url);
    if (detail && views[detail[1]]) return { status: 200, json: views[detail[1]] };
    if (rounds && /\/rounds$/.test(url)) return { status: 200, json: rounds };
    const flow = /^\/api\/gaming\/competitions\/([a-z0-9-]+)\/lifetime-entry-flow$/.exec(url);
    if (flow) return { status: 200, json: { registrationState: { competitionId: flow[1], flow: "V1", phase: null, frozenAt: null } } };
    return { status: 404, json: { error: "unexpected request" } };
  };
}

async function open(transport: PageTransport, scripts: string[] = []): Promise<AdminPage> {
  const page = await openAdminPage({ auth: SIGNED_IN, transport, scripts });
  await page.settle(() => page.doc.querySelectorAll("#comp-select option").length > 0, "the list");
  return page;
}

async function load(page: AdminPage, competitionId: string, ready: () => boolean) {
  (page.doc.getElementById("comp-select") as HTMLSelectElement).value = competitionId;
  (page.doc.getElementById("btn-load-competition") as HTMLButtonElement).click();
  await page.settle(ready, `the competition ${competitionId}`);
  await new Promise((r) => setTimeout(r, 40)); // anything late has its chance to appear
}

const summary = (page: AdminPage) => page.doc.getElementById("finished-summary") as HTMLElement;
const inDetail = (page: AdminPage, selector: string) => Array.from(page.doc.getElementById("competition-detail")!.querySelectorAll(selector)).filter((el) => !el.closest("[hidden]") && !(el as HTMLElement).closest('[style*="display: none"]'));
const controlsInDetail = (page: AdminPage) => inDetail(page, "button, input, select, textarea, form, a[href]").map((el) => `${el.tagName.toLowerCase()}:${(el.textContent ?? "").trim()}`);
const urls = (page: AdminPage) => page.requests.map((r) => `${r.method} ${r.url}`);

describe("a finished tournament in the organizer panel", () => {
  it("is offered in the list as view only and shows teams, results and champion without any control that changes something", async () => {
    const page = await open(server([entry(DONE, "COMPLETE", "ORGANIZER_VIEW_ONLY")], { [DONE]: view(DONE) }));
    expect(page.doc.querySelector("#comp-select option")!.textContent).toBe("Cup c-done (Complete · view only)");
    await load(page, DONE, () => !summary(page).hidden);
    const text = summary(page).textContent!;
    expect(text).toContain("This tournament is over. You can look at it, but nothing can be changed.");
    expect(Array.from(summary(page).querySelectorAll("li")).map((li) => li.textContent)).toEqual(NAMES);
    expect(text).toContain("Champion: Los Halcones");
    expect(Array.from(summary(page).querySelectorAll(".fixture-block")).map((b) => b.textContent!.replace(/\s+/g, " ").trim())).toEqual([
      expect.stringContaining("Los Halcones vs Los Pumas2 – 1"),
      expect.stringContaining("Los Toros vs Los Lobos3 – 0Winner by forfeit: Los Toros"),
      expect.stringContaining("Los Halcones vs Los Toros1 – 1Winner: Los Halcones"),
    ]);
    expect(controlsInDetail(page)).toEqual([]);
    expect((page.doc.getElementById("organizer-only") as HTMLElement).hidden).toBe(true);
    // Only the list and the view are read: no registration state, plan, draw, entries or anything that could offer a write; and nothing is ever written.
    expect(urls(page)).toEqual([`GET ${ADMIN}`, `GET /api/gaming/competitions/${DONE}`]);
    page.close();
  });

  it("NEGATIVE CONTROL: the same tournament listed as ORGANIZER does show organizer controls, so the check above can fail", async () => {
    const page = await open(server([entry(DONE, "COMPLETE", "ORGANIZER")], { [DONE]: view(DONE) }));
    await load(page, DONE, () => page.doc.querySelectorAll("#fixtures-list button").length > 0);
    expect(controlsInDetail(page).join(" ")).toContain("button:Load Fixture Detail");
    expect(summary(page).hidden).toBe(true);
    page.close();
  });

  it("keeps a cancelled tournament out of the list until the organizer asks to see it", async () => {
    let calls = 0;
    const page = await openAdminPage({ auth: SIGNED_IN, transport: async (request) => {
      if (!request.url.endsWith("/competitions/administration")) return { status: 404, json: { error: "unexpected request" } };
      calls += 1;
      return { status: 200, json: { operations: { createCompetition: true }, competitions: [
        { competitionId: "c-live", name: "Live Cup", state: "PUBLISHED", access: "ORGANIZER" },
        { competitionId: "c-old", name: "Old Cup", state: "CANCELLED_WITHOUT_CHAMPION", access: "ORGANIZER_VIEW_ONLY" },
      ] } };
    } });
    const box = page.doc.getElementById("show-cancelled") as HTMLInputElement;
    const names = () => [...page.doc.querySelectorAll("#comp-select option")].map((o) => o.textContent!.split(" (")[0]);
    await page.settle(() => names().length > 0, "the list");
    box.checked = false; // the harness opens the panel with the box ticked; this is the page as shipped
    box.dispatchEvent(new (page.doc.defaultView as unknown as Window & typeof globalThis).Event("change", { bubbles: true }));
    await page.settle(() => names().length === 1, "the list without the cancelled one");
    expect(names()).toEqual(["Live Cup"]);
    expect((page.doc.getElementById("show-cancelled-row") as HTMLElement).hidden).toBe(false);
    expect(calls).toBeGreaterThan(1);
  });

  it("a cancelled tournament says so with its reason, keeps the teams and names no champion", async () => {
    const page = await open(server([entry(DONE, "CANCELLED_WITHOUT_CHAMPION", "ORGANIZER_VIEW_ONLY")], { [DONE]: view(DONE, { state: "CANCELLED_WITHOUT_CHAMPION", cancelledReason: "Rain all month." }) }));
    expect(page.doc.querySelector("#comp-select option")!.textContent).toBe("Cup c-done (Cancelled · view only)");
    await load(page, DONE, () => !summary(page).hidden);
    expect(page.doc.getElementById("cancelled-reason-text")!.textContent).toBe("Rain all month.");
    expect((page.doc.getElementById("cancelled-banner") as HTMLElement).style.display).toBe("block");
    expect(summary(page).textContent).not.toContain("Champion:");
    expect(summary(page).querySelectorAll("li")).toHaveLength(4);
    expect(controlsInDetail(page)).toEqual([]);
    page.close();
  });

  it("team names are text only, however hostile", async () => {
    const hostile = '"><img src=x onerror="window.__xss=1"><script>window.__xss=1</script>';
    const data = view(DONE);
    data.view.teams[0].name = hostile;
    const page = await open(server([entry(DONE, "COMPLETE", "ORGANIZER_VIEW_ONLY")], { [DONE]: data }));
    await load(page, DONE, () => !summary(page).hidden);
    expect(summary(page).textContent).toContain(hostile);
    expect(summary(page).querySelectorAll("img, script")).toHaveLength(0);
    expect((page.win as unknown as Record<string, unknown>).__xss).toBeUndefined();
    page.close();
  });

  it("going on to a running competition brings the organizer controls back and removes the summary; an entry the server never listed cannot be opened", async () => {
    const page = await open(server([entry(LIVE, "DRAFT", "ORGANIZER"), entry(DONE, "COMPLETE", "ORGANIZER_VIEW_ONLY")], {
      [DONE]: view(DONE), [LIVE]: view(LIVE, { state: "DRAFT", name: "Cup c-live" }, { fixtures: [] }),
    }));
    await load(page, DONE, () => !summary(page).hidden);
    await load(page, LIVE, () => (page.doc.getElementById("organizer-only") as HTMLElement).hidden === false && page.doc.getElementById("comp-title")!.textContent === "Cup c-live");
    expect(summary(page).hidden).toBe(true);
    expect(summary(page).textContent).toBe("");
    expect(controlsInDetail(page).join(" ")).toContain("button:Open Team Registration");
    page.close();
  });

  it("an authorization event removes the summary and brings it back only from the server's list; a different or signed-out member gets none of it", async () => {
    const session: { auth: unknown } = { auth: SIGNED_IN };
    const page = await openAdminPage({
      auth: SIGNED_IN, transport: server([entry(DONE, "COMPLETE", "ORGANIZER_VIEW_ONLY")], { [DONE]: view(DONE) }),
    });
    await page.settle(() => page.doc.querySelectorAll("#comp-select option").length > 0, "the list");
    await load(page, DONE, () => !summary(page).hidden);
    const before = page.requests.length;
    await page.fireAuthChange();
    await page.settle(() => !summary(page).hidden && page.requests.length >= before + 2, "the summary again");
    expect(summary(page).textContent).toContain("Champion: Los Halcones");
    expect(page.requests.slice(before).map((r) => r.url)).toEqual([ADMIN, `/api/gaming/competitions/${DONE}`]);
    session.auth = { status: "signed_out" };
    (page.win as unknown as { UrbanoAuth: { getState: () => Promise<unknown> } }).UrbanoAuth.getState = async () => session.auth;
    await page.fireAuthChange();
    await new Promise((r) => setTimeout(r, 60));
    expect(summary(page).hidden).toBe(true);
    expect(summary(page).textContent).toBe("");
    page.close();
  });
});

describe("a finished configured cup: the standings and bracket, read only", () => {
  const match = (id: string, round: number, a: string, b: string, result: [number, number], controls: boolean) => ({
    id, round, number: 1, A: a, B: b, date: "2026-11-01", status: "CLOSED", result: { a: result[0], b: result[1], shootout: null }, winner: result[0] > result[1] ? a : b, controls,
  });
  const ROUNDS = {
    teams: NAMES.map((name, i) => ({ id: teamId(i + 1), name })), table: [], complete: true, champion: teamId(1), canDraw: true,
    matches: [match("m1", 1, teamId(1), teamId(2), [2, 0], true), match("m2", 2, teamId(1), teamId(3), [1, 0], true)],
  };
  const cup = () => view(DONE, { structure: { kind: "KNOCKOUT", teamCount: 8 } }, { fixtures: [] });

  it("shows the champion and scores with no reports, decisions, draw or correction offered", async () => {
    const page = await open(server([entry(DONE, "COMPLETE", "ORGANIZER_VIEW_ONLY")], { [DONE]: cup() }, ROUNDS), [CAPTAIN_RESULTS]);
    await load(page, DONE, () => /Champion: Los Halcones/.test(summary(page).textContent ?? ""));
    expect(summary(page).textContent).toContain("Los Halcones 2 – 0 Los Pumas");
    expect(controlsInDetail(page)).toEqual(["button:Refresh results"]);
    expect(urls(page)).toEqual([`GET ${ADMIN}`, `GET /api/gaming/competitions/${DONE}`, `GET /api/gaming/competitions/${DONE}/rounds`]);
    page.close();
  });

  it("NEGATIVE CONTROL: the same rounds panel outside read-only mode does offer match reports", async () => {
    const page = await open(server([entry(DONE, "COMPLETE", "ORGANIZER_VIEW_ONLY")], { [DONE]: cup() }, ROUNDS), [CAPTAIN_RESULTS]);
    const host = page.doc.createElement("div");
    page.doc.body.appendChild(host);
    const results = (page.win as unknown as { CompetitionCaptainResults: { rounds: (...a: unknown[]) => Promise<void> } }).CompetitionCaptainResults;
    await results.rounds(host, { competitionId: DONE, structure: { kind: "KNOCKOUT", teamCount: 8 } }, async () => ({ status: 200, json: ROUNDS }), async () => {});
    expect(Array.from(host.querySelectorAll("button")).map((b) => b.textContent)).toEqual(expect.arrayContaining(["Match reports"]));
    page.close();
  });
});
