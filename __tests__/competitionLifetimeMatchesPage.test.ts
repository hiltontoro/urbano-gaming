import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { LifetimeMatchError, LifetimeMatchValidationError, lifetimeMatchesFailure, parseMatchDetails, parseOpenMatchesRequest } from "../lib/gaming/competitions/lifetimeMatches";
import type { CompetitionDrawRecord } from "../lib/gaming/competitions/types";
import {
  ADMIN_HTML, API, CID, CODE, ORG, PAT, V1_STATE, competitionView, defer, lifetimeState, memberBase, newWorld, openAdminPage, openMemberPage, organizerEntry, signedIn, transportOf,
} from "./helpers/competitionEntriesPageHarness";
import type { EntriesPage, EntriesReply, EntriesRequest, World } from "./helpers/competitionEntriesPageHarness";
import { drawWire, makeDrawRecord, seedFor } from "./helpers/competitionDrawOrganizerPageHarness";

/**
 * UG-CR-GATE-CFM-027 — the matches of an invite-only pilot, on the SHIPPED /competitions-admin.html and /competitions.html, run whole in jsdom.
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT. Everything here proves what the PAGES do with the answers a server gives them: when the organizer is offered the matches and when
 * never, what the one request carries (nothing), which players a result may name, what a result carries with it (the date, time and venue it was played at, and no zone),
 * how every refusal and every silence is said, what is shown of each match and of the champion, and that nothing a server sends can become markup. The server is a DOUBLE
 * — but a faithful one where it matters: every request the page sends is judged by the REAL strict parsers (`parseOpenMatchesRequest`, `parseMatchDetails`) and every refusal
 * is the real mapper's own status and body (`lifetimeMatchesFailure`). It is NOT evidence about the real database, which decides who may open the matches, which teams meet,
 * who the eligible players are, who may submit and finalize, the advancement and the champion; the loopback contract suite proves that separately
 * (competitionLifetimeResultsSupabase.contract.test.ts). And it is not a browser.
 *
 * Every test begins from a POSITIVE CONTROL (the surface does appear when the server confirms everything) so that a test of a refusal can never pass merely because the
 * surface does not exist at all.
 */

const sha =(text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const FREEZE_DIGEST = sha("pilot-lifetime-freeze");
const UUID_ANY = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

it("date approval identifies the pending request and sends a date without a time or venue", async () => {
  const dom = new JSDOM("<main></main>", { runScripts: "outside-only" });
  try {
    dom.window.eval(readFileSync("public/competitionCaptainResults.js", "utf8"));
    const main = dom.window.document.querySelector("main")!;
    const writes: unknown[] = [];
    const request = async (_path: string, options: RequestInit) => {
      if (options.method === "POST") {
        writes.push(JSON.parse(String(options.body)));
        return { status: 200, json: { status: "DATE_SAVED" } };
      }
      return { status: 200, json: writes.length
        ? { status: "OPEN", matchDate: "2026-12-02", dateStatus: "APPROVE" }
        : { status: "OPEN", matchDate: "2026-12-01", dateStatus: "REQUEST", proposedDate: "2026-12-02",
          dateReason: "Court unavailable", requestId: "91", canDecideDate: true } };
    };
    dom.window.CompetitionCaptainResults.mount(main, "fixture", "Alfa", "Bravo", request, async () => {});
    main.querySelector("button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(main.textContent).toContain("Match date: 2026-12-01");
    expect(main.textContent).toContain("Court unavailable");
    expect(main.querySelector<HTMLInputElement>('input[type="date"]')!.value).toBe("2026-12-02");
    expect(main.querySelector('input[type="time"]')).toBeNull();
    main.querySelector<HTMLButtonElement>('button[value="APPROVE"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toEqual([{ dateAction: "APPROVE", matchDate: "2026-12-02", reason: null, requestId: "91" }]);
    expect(main.textContent).toContain("Match date: 2026-12-02");
  } finally {
    dom.window.close();
  }
});

it("captain report form sends exactly the four checked roster players and no goal events", async () => {
  const dom = new JSDOM("<main></main>", { runScripts: "outside-only" });
  try {
    dom.window.eval(readFileSync("public/competitionCaptainResults.js", "utf8"));
    const main = dom.window.document.querySelector("main")!;
    const roster = [1, 2, 3, 4, 5].map((n) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, name: `Player ${n}` }));
    const writes: unknown[] = [];
    const request = async (_path: string, options: RequestInit) => {
      if (options.method === "POST") writes.push(JSON.parse(String(options.body)));
      return { status: 200, json: options.method === "POST" ? { status: "CLOSED" } : { status: "OPEN", canReport: true, roster } };
    };
    dom.window.CompetitionCaptainResults.mount(main, "fixture", "Alfa", "Bravo", request, async () => {});
    main.querySelector("button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const form = main.querySelector("form")!;
    const checks = [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checks.map((field) => field.value)).toEqual(roster.map((person) => person.id));
    expect(form.querySelector("button")!.disabled).toBe(true);
    for (const checkbox of checks.slice(0, 4)) checkbox.click();
    expect(form.querySelector("button")!.disabled).toBe(false);
    const scores = form.querySelectorAll<HTMLInputElement>('input[type="number"]');
    scores[0].value = "2";
    scores[1].value = "1";
    expect(form.querySelector('input[type="date"], input[type="time"], input[type="text"]')).toBeNull();
    form.querySelector("button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toEqual([{ teamAScore: 2, teamBScore: 1, shootoutWinner: null, participantIds: roster.slice(0, 4).map((person) => person.id) }]);
    expect(main.textContent).toContain("Match closed.");
  } finally {
    dom.window.close();
  }
});

/** The four frozen teams (as the accepted entries the competition holds) and the players of each frozen roster. */
const TEAM_IDS = [1, 2, 3, 4].map((n) => `e0000000-0000-4000-8000-00000000000${n}`);
const NAMES = ["Los Halcones", "Los Pumas", "Los Toros", "Los Zorros"];
const SHORT = ["Halcon", "Puma", "Toro", "Zorro"];
const ROSTERS: Array<Array<{ id: string; name: string }>> = TEAM_IDS.map((_, t) => [1, 2, 3, 4, 5].map((n) => ({ id: `play-${t}-${n}`, name: `${SHORT[t]} ${n}` })));
const OUTSIDER = { id: "play-out-1", name: "Una Persona Ajena" };
const SCOREKEEPER_PERSON = { id: "play-sk-1", name: "Sofia Scorekeeper" };
const REGISTRANTS = [...ROSTERS.flat(), OUTSIDER, SCOREKEEPER_PERSON];
const NAME_OF: Record<string, string> = Object.fromEntries(REGISTRANTS.map((p) => [p.id, p.name]));

const FX_ID = { SEMIFINAL_1: "f1000000-0000-4000-8000-000000000001", SEMIFINAL_2: "f2000000-0000-4000-8000-000000000002", FINAL: "f3000000-0000-4000-8000-000000000003" } as const;
type Role = keyof typeof FX_ID;
const ROLES: Role[] = ["SEMIFINAL_1", "SEMIFINAL_2", "FINAL"];
const TIME_ZONE = "America/Costa_Rica";
const MATCHES_URL = `${API}/${CID}/lifetime-matches`;
const DRAW_URL = `${API}/${CID}/draw`;
const HOSTILE = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';

/** The permanent draw of the four entries: the canonical identity order, so positions 1 and 2 are the first two teams and 3 and 4 the other two. */
const DRAW: CompetitionDrawRecord = makeDrawRecord({ competitionId: CID, teamIds: TEAM_IDS, teamNames: NAMES, seed: seedFor(0), freezeDigest: FREEZE_DIGEST });

interface Fx { id: string; role: Role; teamA: string | null; teamB: string | null; state: string; scorekeeper: string | null }
interface Result { a: number; b: number; shootoutWinner: string | null }

/**
 * The server behind the pilot's routes: the draw, the three matches the draw makes, and what a result and a finalization do to them. Each request is judged by the real
 * strict parsers and each refusal is the real mapper's. It records every request it receives, and has no clock of its own.
 */
class PilotServer {
  competitionState = "TEAM_REGISTRATION_OPEN";
  draw: CompetitionDrawRecord | null = DRAW;
  drawReply: (() => EntriesReply) | null = null;
  fixtures: Fx[] = [];
  results = new Map<string, Result>();
  records = new Map<string, { assignedDate?: string; playedLocal: string | null; timeZone: string; venue: string }>();
  winners = new Map<string, string>();
  teamNames = NAMES.slice();
  displayNames: Record<string, string> = { ...NAME_OF };
  /** Replaces the answer of one operation (null: the faithful answer). */
  override: Partial<Record<"open" | "evidence" | "finalize" | "forfeit" | "scorekeeper" | "detail" | "view", (request: EntriesRequest) => EntriesReply | Promise<EntriesReply>>> = {};
  matchCalls: EntriesRequest[] = [];
  evidenceBodies: any[] = [];

  /** The matches exist already (a pilot whose organizer has opened them). */
  withMatches(): this { this.make(); return this; }

  private make() {
    const order = this.draw!.order.map((o) => o.teamId);
    this.fixtures = [
      { id: FX_ID.SEMIFINAL_1, role: "SEMIFINAL_1", teamA: order[0], teamB: order[1], state: "SCHEDULED", scorekeeper: null },
      { id: FX_ID.SEMIFINAL_2, role: "SEMIFINAL_2", teamA: order[2], teamB: order[3], state: "SCHEDULED", scorekeeper: null },
      { id: FX_ID.FINAL, role: "FINAL", teamA: null, teamB: null, state: "SCHEDULED", scorekeeper: null },
    ];
  }

  fx(id: string): Fx | undefined { return this.fixtures.find((f) => f.id === id); }
  fixtureRecord(f: Fx) {
    return {
      competitionFixtureId: f.id, competitionId: CID, fixtureRole: f.role, scheduledAt: null, teamACompetitionTeamId: f.teamA, teamBCompetitionTeamId: f.teamB,
      teamASourceFixtureId: f.role === "FINAL" ? FX_ID.SEMIFINAL_1 : null, teamBSourceFixtureId: f.role === "FINAL" ? FX_ID.SEMIFINAL_2 : null, state: f.state,
      scorekeeperGamingMemberId: f.scorekeeper, createdAt: "2026-12-05T10:00:00+00:00",
    };
  }
  private visible(f: Fx) { return ["EVIDENCE_SUBMITTED", "UNDER_REVIEW", "FINALIZED", "CORRECTED_AND_FINALIZED", "FORFEIT_FINALIZED"].includes(f.state); }
  private finalization(f: Fx) { const winner = this.winners.get(f.id); return winner ? { winningCompetitionTeamId: winner, forfeit: f.state === "FORFEIT_FINALIZED" } : null; }

  view(): { view: any } {
    const body = competitionView({ state: this.competitionState, organizer: true });
    body.view.competition.name = "Pilot Cup";
    body.view.teams = TEAM_IDS.map((id, i) => ({ competitionTeamId: id, name: this.teamNames[i], captainDisplayName: `Capitan ${i + 1}`, publicCode: `ENTRYCODE_${i}_aaaaaaaaaaa`, captainGamingMemberId: `cap-${i}` }));
    const fixtures = this.fixtures.map((f) => {
      const result = this.results.get(f.id);
      const record = this.records.get(f.id);
      const visible = this.visible(f);
      return {
        fixture: this.fixtureRecord(f), myRoster: null, opponentRosterDeclared: false,
        score: visible && result ? { competitionFixtureEvidenceId: `ev-${f.id}`, teamAScore: result.a, teamBScore: result.b } : null,
        goalScorers: visible ? [] : null, assistProviders: visible ? [] : null, finalization: visible ? this.finalization(f) : null, myDisputableFacts: null,
        ...(visible && record ? { matchRecord: record } : {}),
      };
    });
    return { view: { ...body.view, fixtures } };
  }

  private detail(f: Fx): EntriesReply {
    const roster = (teamId: string | null) => (teamId ? { gamingMemberIds: ROSTERS[TEAM_IDS.indexOf(teamId)].map((p) => p.id) } : null);
    const result = this.results.get(f.id);
    const record = this.records.get(f.id);
    return {
      status: 200,
      json: {
        fixture: this.fixtureRecord(f), teamARoster: roster(f.teamA), teamBRoster: roster(f.teamB), checkIns: [], attestations: [],
        evidence: result ? { competitionFixtureEvidenceId: `ev-${f.id}`, teamAScore: result.a, teamBScore: result.b } : null, goalEvents: [], assistEvents: [],
        shootout: result && result.shootoutWinner ? { winningCompetitionTeamId: result.shootoutWinner } : null, disputes: [], finalization: this.finalization(f),
        eligibleMembers: REGISTRANTS.map((p) => ({ gamingMemberId: p.id, displayName: this.displayNames[p.id] ?? p.name })).sort((x, y) => x.displayName.localeCompare(y.displayName)),
        displayNames: this.displayNames, ...(record ? { matchRecord: record } : {}),
      },
    };
  }

  private open(request: EntriesRequest): EntriesReply {
    this.matchCalls.push(request);
    try {
      parseOpenMatchesRequest(request.body === undefined || String(request.body).trim() === "" ? undefined : JSON.parse(request.body));
    } catch (err) {
      const failure = lifetimeMatchesFailure(err);
      if (!failure) throw err;
      return { status: failure.status, json: JSON.parse(JSON.stringify(failure.body)) };
    }
    const already = this.fixtures.length > 0;
    if (!already) this.make();
    return { status: already ? 200 : 201, json: { alreadyCreated: already, fixtures: this.fixtures.map((f) => ({ competitionFixtureId: f.id, fixtureRole: f.role })) } };
  }

  private refuse(error: Error): EntriesReply {
    const failure = lifetimeMatchesFailure(error);
    return failure ? { status: failure.status, json: JSON.parse(JSON.stringify(failure.body)) } : { status: 409, json: { error: error.message } };
  }

  advance(f: Fx, winner: string) {
    this.winners.set(f.id, winner);
    const final = this.fixtures.find((x) => x.role === "FINAL")!;
    if (f.role === "SEMIFINAL_1") final.teamA = winner;
    if (f.role === "SEMIFINAL_2") final.teamB = winner;
    if (f.role === "FINAL") this.competitionState = "COMPLETE";
  }

  /** The transport of everything outside the lifetime-entry routes. */
  handle = (request: EntriesRequest): EntriesReply | Promise<EntriesReply> => {
    const url = request.url.replace(/\?.*$/, "");
    if (url === `${API}/administration`) return { status: 200, json: { competitions: [{ competitionId: CID, name: "Pilot Cup", state: this.competitionState, access: "ORGANIZER" }], operations: { createCompetition: false } } };
    if (url === `${API}/${CID}` && request.method === "GET") return this.override.view ? this.override.view(request) : { status: 200, json: this.view() };
    if (url === DRAW_URL && request.method === "GET") return this.drawReply ? this.drawReply() : { status: 200, json: { draw: this.draw ? drawWire(this.draw) : null } };
    if (url === MATCHES_URL && request.method === "POST") return this.override.open ? (this.matchCalls.push(request), this.override.open(request)) : this.open(request);
    const m = /^\/api\/gaming\/competitions\/fixtures\/([^/]+)\/(admin-detail|scorekeeper|evidence|finalize|forfeit|void)$/.exec(url);
    const f = m ? this.fx(m[1]) : undefined;
    if (!m || !f) return { status: 404, json: { error: "unexpected request" } };
    switch (m[2]) {
      case "admin-detail": return this.override.detail ? this.override.detail(request) : this.detail(f);
      case "scorekeeper": {
        if (this.override.scorekeeper) return this.override.scorekeeper(request);
        f.scorekeeper = request.json().scorekeeperGamingMemberId;
        return { status: 200, json: { result: { appointed: true } } };
      }
      case "evidence": {
        if (this.override.evidence) return this.override.evidence(request);
        const body = request.json();
        this.evidenceBodies.push(body);
        if (body.matchDetails === undefined || body.matchDetails === null) return { status: 400, json: { error: new LifetimeMatchError("DETAILS_REQUIRED").message } };
        let details;
        try { details = parseMatchDetails(body.matchDetails); } catch (err) {
          if (err instanceof LifetimeMatchValidationError) return { status: 400, json: { error: err.message, problems: JSON.parse(JSON.stringify(err.violations)) } };
          throw err;
        }
        this.results.set(f.id, { a: body.teamAScore, b: body.teamBScore, shootoutWinner: body.penaltyShootoutWinningTeamId ?? null });
        this.records.set(f.id, { playedLocal: `${details.playedOn}T${details.playedAt}`, timeZone: TIME_ZONE, venue: details.venue });
        f.state = "EVIDENCE_SUBMITTED";
        return { status: 201, json: { result: { competitionFixtureEvidenceId: `ev-${f.id}`, fixtureState: "EVIDENCE_SUBMITTED", alreadySubmitted: false } } };
      }
      case "finalize": {
        if (this.override.finalize) return this.override.finalize(request);
        if (f.role === "FINAL" && (!f.teamA || !f.teamB)) return this.refuse(new LifetimeMatchError("TEAMS_NOT_KNOWN"));
        if (f.state !== "EVIDENCE_SUBMITTED") return { status: 409, json: { error: "This fixture is not ready to finalize." } };
        const result = this.results.get(f.id)!;
        const winner = result.a > result.b ? f.teamA! : result.b > result.a ? f.teamB! : result.shootoutWinner!;
        f.state = "FINALIZED";
        this.advance(f, winner);
        return { status: 200, json: { result: { winningCompetitionTeamId: winner } } };
      }
      case "forfeit": {
        if (this.override.forfeit) return this.override.forfeit(request);
        const body = request.json();
        const winner = body.forfeitingCompetitionTeamId === f.teamA ? f.teamB : f.teamA;
        f.state = "FORFEIT_FINALIZED";
        this.advance(f, winner!);
        return { status: 200, json: { result: { winningCompetitionTeamId: winner } } };
      }
      default: return { status: 409, json: { error: "not offered here" } };
    }
  };
}

const FOUR = () => TEAM_IDS.map((competitionTeamId, i) => organizerEntry({ competitionTeamId, publicCode: `ENTRYCODE_${"ABCD"[i]}_aaaaaaaaaaa`, name: NAMES[i], status: "ACCEPTED", acceptedPlayers: 5, proposedPlayers: 0 }));

/** A pilot as its organizer's page reads it: frozen team entries, a permanent draw, and (optionally) the matches already opened. */
function pilot(options: { server?: PilotServer; registration?: ReturnType<typeof lifetimeState> | typeof V1_STATE; matches?: boolean } = {}) {
  const server = options.server ?? new PilotServer();
  if (options.matches) server.withMatches();
  const world = newWorld();
  world.registration = options.registration ?? lifetimeState("FROZEN");
  world.organizerEntries = FOUR();
  world.base = server.handle;
  return { world, server };
}

async function loadCompetition(page: EntriesPage): Promise<void> {
  await page.settle(() => page.$$("#comp-select option").length > 0, "the competition list");
  page.$("#comp-select").value = CID;
  page.click(page.$("#btn-load-competition"));
  await page.settle(() => page.visible(page.$("#competition-detail")), "the competition detail");
}
async function openAsOrganizer(world: World): Promise<EntriesPage> {
  const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
  page.run(readFileSync("public/competitionCaptainResults.js", "utf8"));
  await loadCompetition(page);
  return page;
}
/** The organizer's page once the matches section is on screen (the positive control of every test). */
async function matchesPage(options: Parameters<typeof pilot>[0] = {}) {
  const made = pilot(options);
  const page = await openAsOrganizer(made.world);
  await page.settle(() => !!page.$("#matches-section"), "the matches section");
  return { ...made, page };
}

const section = (page: EntriesPage): HTMLElement | null => page.$("#matches-section");
const said = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const status = (page: EntriesPage) => said(page.$("#matches-status"));
const matchCalls = (page: EntriesPage) => page.requests.filter((r) => r.url === MATCHES_URL);
const blocks = (page: EntriesPage): HTMLElement[] => page.$$("#matches-section .fixture-block");
const block = (page: EntriesPage, role: Role): HTMLElement => blocks(page)[ROLES.indexOf(role)];
const clickAndSettle = async (page: EntriesPage, el: Element | null, until: () => boolean, label: string) => { expect(el, label).not.toBeNull(); page.click(el); await page.settle(until, label); };

const setField = (page: EntriesPage, root: Element, selector: string, value: string) => page.setValue(root.querySelector(selector), value);
const evidenceCalls = (page: EntriesPage) => page.requests.filter((request) => /\/evidence$/.test(request.url));

function assertNoLiveInjection(root: Element) {
  expect(root.querySelector("script, img, svg, iframe")).toBeNull();
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) for (const attr of Array.from(el.attributes || [])) expect(attr.name.toLowerCase().startsWith("on")).toBe(false);
}

// =============================================================================================================================================
describe("when the organizer is offered the matches — and when never", () => {
  it("1. nothing about the matches is on first paint: the shipped host is empty and hidden, and nothing is asked before the organizer confirms everything", async () => {
    const shipped = new JSDOM(ADMIN_HTML).window.document;
    const host = shipped.getElementById("matches-host");
    expect(host, "the one empty host the script builds into").not.toBeNull();
    expect(host!.hasAttribute("hidden")).toBe(true);
    expect(host!.children).toHaveLength(0);
    expect((host!.textContent ?? "").trim()).toBe("");
    expect(shipped.querySelectorAll('[id^="matches-"]:not(#matches-host), #matches-section, #matches-open')).toHaveLength(0);

    const { world } = pilot();
    const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
    await page.settle(() => page.$$("#comp-select option").length > 0, "the competition list");
    expect(page.$$('[id^="matches-"]:not(#matches-host)')).toHaveLength(0);
    expect(matchCalls(page)).toEqual([]);
    // positive control
    await loadCompetition(page);
    await page.settle(() => !!section(page), "the matches section once the server has confirmed everything");
    expect(page.visible(page.$("#matches-host"))).toBe(true);
    page.close();
  });

  it("2. a pilot whose permanent draw is confirmed is offered the matches, and nothing else about them: an explanation, one action, no match yet", async () => {
    const { page } = await matchesPage();
    expect(said(page.$("#matches-heading"))).toBe("Matches");
    expect(said(section(page))).toContain("The host assigns the match date. Teams coordinate the time and court directly, outside the platform.");
    expect(said(section(page))).toContain("Positions 1 and 2 play Semifinal 1, positions 3 and 4 play Semifinal 2, and the winners of the two semifinals play the Final. Nothing is chosen: the server makes them.");
    expect(said(page.$("#matches-open"))).toBe("Open the Matches");
    expect(page.$$("#matches-section button")).toHaveLength(1);
    expect(page.$$("#matches-section input, #matches-section select, #matches-section textarea")).toHaveLength(0);
    expect(blocks(page)).toHaveLength(0);
    expect(matchCalls(page)).toEqual([]);
    expect(section(page)!.getAttribute("aria-labelledby")).toBe("matches-heading");
    page.close();
  });

  it("3. it is never offered for the V1 flow, a flow not yet frozen, a competition with no draw, a draw that cannot be read, or a state the matches cannot be opened in", async () => {
    await (await matchesPage()).page.close();
    const cases: Array<[string, (made: ReturnType<typeof pilot>) => void]> = [
      ["the V1 flow", ({ world }) => { world.registration = V1_STATE; }],
      ["entries still open", ({ world }) => { world.registration = lifetimeState("OPEN"); }],
      ["entries awaiting the freeze", ({ world }) => { world.registration = lifetimeState("AWAITING_FREEZE"); }],
      ["no draw yet", ({ server }) => { server.draw = null; }],
      ["a draw read that fails", ({ server }) => { server.drawReply = () => ({ status: 500, json: { error: "boom" } }); }],
      ["a draw read that is malformed", ({ server }) => { server.drawReply = () => ({ status: 200, json: { draw: { order: "nonsense" } } }); }],
      ["a registration state that cannot be read", ({ world }) => { world.read.registration = { status: 500, json: { error: "boom" } }; }],
      ["a draft", ({ server }) => { server.competitionState = "DRAFT"; }],
      ["a published competition", ({ server }) => { server.competitionState = "PUBLISHED"; }],
      ["a competition ready to publish", ({ server }) => { server.competitionState = "READY_TO_PUBLISH"; }],
      ["a cancelled competition", ({ server }) => { server.competitionState = "CANCELLED_WITHOUT_CHAMPION"; }],
    ];
    for (const [label, change] of cases) {
      const made = pilot();
      change(made);
      const page = await openAsOrganizer(made.world);
      await page.idle(160);
      expect(section(page), label).toBeNull();
      expect(page.$$('[id^="matches-"]:not(#matches-host)'), label).toHaveLength(0);
      expect(page.visible(page.$("#matches-host")), label).toBe(false);
      expect(matchCalls(page), label).toEqual([]);
      page.close();
    }
  });

  it("4. a pilot whose matches exist keeps them on screen — even if the draw cannot be read again — and a V1 fixture never counts as a pilot's match", async () => {
    const made = pilot({ matches: true });
    made.server.drawReply = () => ({ status: 500, json: { error: "boom" } });
    const page = await openAsOrganizer(made.world);
    await page.settle(() => !!section(page), "the matches section");
    expect(blocks(page)).toHaveLength(3);
    expect(page.$("#matches-open")).toBeNull();
    page.close();

    const v1 = pilot({ matches: true, registration: V1_STATE });
    const v1Body = v1.server.view();
    for (const entry of v1Body.view.fixtures) entry.fixture.scheduledAt = "2026-12-20T20:30:00.000Z";
    v1.server.override.view = () => ({ status: 200, json: v1Body });
    const v1Page = await openAsOrganizer(v1.world);
    await v1Page.idle(160);
    expect(section(v1Page)).toBeNull();
    expect(v1Page.visible(v1Page.$("#matches-host"))).toBe(false);
    v1Page.close();
  });
});

// =============================================================================================================================================
describe("opening the matches: one request, nothing in it, and only what the server confirms is believed", () => {
  it("5. one request, a POST with no body, no store caching and the session's token — and nothing the page chose, named or computed", async () => {
    const { page, server } = await matchesPage();
    page.click(page.$("#matches-open"));
    await page.settle(() => blocks(page).length === 3, "the three matches");
    expect(matchCalls(page)).toHaveLength(1);
    const call = matchCalls(page)[0];
    expect(call.method).toBe("POST");
    expect(call.body).toBeUndefined();
    expect(call.cache).toBe("no-store");
    expect(call.token()).toBe("token-1");
    expect(server.matchCalls).toHaveLength(1);
    expect(page.requests.filter((r) => r.method === "POST").map((r) => r.url)).toEqual([MATCHES_URL]);
    page.close();
  });

  it("6. after the server confirms, the page reads the competition again and shows exactly the three matches the draw made, in order, with team names and no identifiers", async () => {
    const { page } = await matchesPage();
    page.click(page.$("#matches-open"));
    await page.settle(() => blocks(page).length === 3, "the three matches");
    expect(page.$("#matches-open")).toBeNull();
    expect(status(page)).toBe("The matches were opened. Assign a date when both teams are known.");
    expect(page.$("#matches-status")!.className).toContain("success");
    const headers = blocks(page).map((b) => said(b.querySelector(".fixture-heading")));
    expect(headers).toEqual(["Semifinal 1", "Semifinal 2", "Final"]);
    const matchups = blocks(page).map((b) => said(b.querySelector(".fixture-matchup")));
    // the identity draw: positions 1 and 2 meet, positions 3 and 4 meet, and the final waits for both semifinal winners
    expect(matchups).toEqual(["Los Halcones vs Los Pumas", "Los Toros vs Los Zorros", "TBD vs TBD"]);
    for (const b of blocks(page)) {
      expect(said(b)).not.toMatch(/1970|Invalid Date|NaN|undefined|null/);
    }
    expect(said(section(page))).not.toMatch(UUID_ANY);
    // the competition was read again: the second read of the view is what the sections were built from
    expect(page.requests.filter((r) => r.url === `${API}/${CID}` && r.method === "GET").length).toBeGreaterThanOrEqual(2);
    page.close();
  });

  it("7. an exact replay (200) says nothing new was made", async () => {
    const server = new PilotServer();
    const made = pilot({ server });
    const second = await openAsOrganizer(made.world);
    await second.settle(() => !!second.$("#matches-open"), "the offer");
    server.withMatches(); // another window opened them first
    second.click(second.$("#matches-open"));
    await second.settle(() => blocks(second).length === 3, "the matches");
    expect(status(second)).toBe("The matches had already been opened, so nothing new was made.");
    second.close();
  });

  it("8. while the request is out the action cannot be repeated: a second click sends nothing, and the page says it is opening", async () => {
    const held = defer<EntriesReply>();
    const { page, server } = await matchesPage();
    server.override.open = () => held.promise;
    const open = page.$("#matches-open");
    page.click(open);
    page.click(open);
    await page.idle(40);
    expect(matchCalls(page)).toHaveLength(1);
    expect(status(page)).toBe("Opening the matches…");
    expect(open.disabled).toBe(true);
    held.resolve({ status: 201, json: { alreadyCreated: false, fixtures: ROLES.map((role) => ({ competitionFixtureId: FX_ID[role], fixtureRole: role })) } });
    server.withMatches();
    await page.settle(() => blocks(page).length === 3, "the matches once the server answered");
    expect(matchCalls(page)).toHaveLength(1);
    page.close();
  });

  it("9. every definite refusal is said in the page's own words — never the server's — and the action can be tried again", async () => {
    const WORDS: Array<[number, any, string]> = [
      [400, { error: "SERVER WORDS 400 teams", code: "X" }, "The server did not accept the request. No matches were made."],
      [401, { error: "SERVER WORDS 401 token" }, "Your session could not be confirmed, so no matches were made. Sign in again, then choose Load."],
      [404, { error: "SERVER WORDS 404 organizer" }, "The matches are not available to you for this competition. None were made."],
      [409, { error: "SERVER WORDS 409", code: "DRAW_REQUIRED" }, "The matches are made from the permanent draw, and no draw has been made yet. None were made."],
      [409, { error: "SERVER WORDS 409", code: "UNAVAILABLE" }, "The matches cannot be opened in this state of the competition. None were made."],
      [409, { error: "SERVER WORDS 409", code: "NOT_ENABLED" }, "This competition does not have team entries, so it has no draw to make matches from. None were made."],
      [409, { error: "SERVER WORDS 409", code: "CANCELLED" }, "This competition has been cancelled, so its matches are not opened. None were made."],
      [409, { error: "SERVER WORDS 409", code: "SOMETHING_ELSE" }, "The server refused to open the matches. None were made."],
      [409, { error: "SERVER WORDS 409" }, "The server refused to open the matches. None were made."],
    ];
    for (const [httpStatus, json, words] of WORDS) {
      const { page, server } = await matchesPage();
      server.override.open = () => ({ status: httpStatus, json });
      page.click(page.$("#matches-open"));
      await page.settle(() => status(page) !== "" && status(page) !== "Opening the matches…", "the refusal");
      expect(status(page), `${httpStatus} ${json.code ?? ""}`).toBe(words);
      expect(page.$("#matches-status")!.className).toContain("error");
      expect(page.text()).not.toContain("SERVER WORDS");
      expect(page.$("#matches-open").disabled).toBe(false);
      expect(blocks(page)).toHaveLength(0);
      // it may be asked again, and the same request is sent
      server.override.open = undefined;
      page.click(page.$("#matches-open"));
      await page.settle(() => blocks(page).length === 3, "the matches on the second try");
      expect(matchCalls(page)).toHaveLength(2);
      page.close();
    }
  });

  it("10. a silence, a server error, a lost connection or an answer that cannot be believed is never taken for success: what the server holds is read again, and the page claims nothing", async () => {
    const answers: Array<[string, (request: EntriesRequest) => EntriesReply | Promise<EntriesReply>]> = [
      ["a 500", () => ({ status: 500, json: { error: "SERVER WORDS 500" } })],
      ["a 503", () => ({ status: 503, json: { error: "SERVER WORDS 503" } })],
      ["a lost connection", () => Promise.reject(new Error("network down"))],
      ["a 201 without a body", () => ({ status: 201 })],
      ["a 201 that is not the matches", () => ({ status: 201, json: { alreadyCreated: false, fixtures: [] } })],
      ["a 201 that says replay", () => ({ status: 201, json: { alreadyCreated: true, fixtures: ROLES.map((role) => ({ competitionFixtureId: FX_ID[role], fixtureRole: role })) } })],
      ["a 200 that says new", () => ({ status: 200, json: { alreadyCreated: false, fixtures: ROLES.map((role) => ({ competitionFixtureId: FX_ID[role], fixtureRole: role })) } })],
      ["a 201 with two matches", () => ({ status: 201, json: { alreadyCreated: false, fixtures: [{ competitionFixtureId: FX_ID.FINAL, fixtureRole: "FINAL" }, { competitionFixtureId: FX_ID.FINAL, fixtureRole: "FINAL" }, { competitionFixtureId: FX_ID.SEMIFINAL_1, fixtureRole: "SEMIFINAL_1" }] } })],
      ["a 204", () => ({ status: 204 })],
    ];
    for (const [label, answer] of answers) {
      const { page, server } = await matchesPage();
      server.override.open = answer;
      const viewReads = () => page.requests.filter((r) => r.url === `${API}/${CID}` && r.method === "GET").length;
      const before = viewReads();
      page.click(page.$("#matches-open"));
      await page.settle(() => status(page) === "The server did not confirm whether the matches were opened. What it holds is shown here now.", `the unknown outcome of ${label}`);
      expect(page.$("#matches-status")!.className, label).toContain("error");
      expect(viewReads(), label).toBeGreaterThan(before);
      expect(status(page), label).not.toMatch(/were opened\. Appoint|SERVER WORDS/);
      // the server holds no matches (the double never made any), so the offer is still there to be tried again
      expect(page.$("#matches-open"), label).not.toBeNull();
      page.close();
    }
  });
});

// =============================================================================================================================================
describe("an authorization event takes the matches away in the same turn, and no late answer brings anything back", () => {
  it("11. signing out removes the section and its host at once; a request still out cannot show anything when it answers", async () => {
    const held = defer<EntriesReply>();
    const { page, server } = await matchesPage();
    server.override.open = () => held.promise;
    page.click(page.$("#matches-open"));
    await page.idle(30);
    expect(matchCalls(page)).toHaveLength(1);
    await page.switchSession({ status: "unauthenticated" });
    expect(section(page)).toBeNull();
    expect(page.$$('[id^="matches-"]:not(#matches-host)')).toHaveLength(0);
    expect(page.visible(page.$("#matches-host"))).toBe(false);
    server.withMatches();
    held.resolve({ status: 201, json: { alreadyCreated: false, fixtures: ROLES.map((role) => ({ competitionFixtureId: FX_ID[role], fixtureRole: role })) } });
    await page.idle(80);
    expect(section(page)).toBeNull();
    expect(page.text()).not.toMatch(/The matches were opened|Los Halcones vs/);
    page.close();
  });

  it("12. choosing in the selector takes the offer away in the same turn (it rests on the confirmed draw), and loading again brings it back from a fresh read", async () => {
    const { page } = await matchesPage();
    expect(page.$("#matches-open")).not.toBeNull();
    page.$("#comp-select").dispatchEvent(new page.win.Event("change", { bubbles: true }));
    expect(section(page)).toBeNull();
    expect(page.visible(page.$("#matches-host"))).toBe(false);
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => !!page.$("#matches-open"), "the offer again, from a fresh read of the draw");
    expect(page.requests.filter((r) => r.url === DRAW_URL && r.method === "GET").length).toBeGreaterThanOrEqual(2);
    page.close();
  });

  it("13. a reload of the competition rebuilds the section from what the server says now: a match that is no longer there is no longer shown", async () => {
    const { page, server } = await matchesPage({ matches: true });
    expect(blocks(page)).toHaveLength(3);
    server.fixtures = [];
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => !!page.$("#matches-open"), "the offer again");
    expect(blocks(page)).toHaveLength(0);
    page.close();
  });
});

// =============================================================================================================================================
describe("captain-report matches in the organizer page", () => {
  it("shows the date and result, and treats team names and clubhouse as text", async () => {
    const server = new PilotServer();
    server.teamNames = [HOSTILE, "Los Pumas", "Los Toros", "Los Zorros"];
    server.withMatches();
    server.fx(FX_ID.SEMIFINAL_1)!.state = "FINALIZED";
    server.results.set(FX_ID.SEMIFINAL_1, { a: 2, b: 1, shootoutWinner: null });
    server.records.set(FX_ID.SEMIFINAL_1, { assignedDate: "2026-12-05", playedLocal: null, timeZone: TIME_ZONE, venue: HOSTILE });
    const { page } = await matchesPage({ server });
    const first = blocks(page)[0];
    expect(said(first)).toContain("2 – 1");
    expect(said(first)).toContain("Match date: 2026-12-05");
    expect(said(first)).toContain(HOSTILE);
    assertNoLiveInjection(section(page)!);
    expect(said(section(page))).not.toMatch(UUID_ANY);
    page.close();
  });

  it("fails closed when the captain-report script fails to load", async () => {
    const { world, server } = pilot({ matches: true });
    server.fx(FX_ID.SEMIFINAL_1)!.state = "ROSTER_DECLARED";
    const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
    await loadCompetition(page);
    await page.settle(() => blocks(page).length === 3, "the three matches");
    expect(said(blocks(page)[0])).toContain("Match reports could not load");
    expect(blocks(page)[0].querySelector("button, form")).toBeNull();
    page.close();
  });
});

describe("scheduled V1 scorekeeping", () => {
  const SCORED = (over: Record<string, unknown> = {}) => ({
    competitionFixtureId: FX_ID.SEMIFINAL_1, competitionId: CID, fixtureRole: "SEMIFINAL_1", scheduledAt: null, teamACompetitionTeamId: TEAM_IDS[0], teamBCompetitionTeamId: TEAM_IDS[1],
    teamASourceFixtureId: null, teamBSourceFixtureId: null, state: "SCHEDULED", scorekeeperGamingMemberId: PAT, createdAt: "2026-12-05T10:00:00+00:00", ...over,
  });

  function scorekeeperPage(server: PilotServer, fixtures: unknown[]) {
    const world = newWorld();
    world.registration = lifetimeState("FROZEN");
    world.base = (r) => {
      const url = r.url.replace(/\?.*$/, "");
      if (url.startsWith(`${API}/resolve`)) return { status: 200, json: { competitionId: CID } };
      if (url === `${API}/${CID}/scorekeeper-administration`) {
        return { status: 200, json: { competition: { name: "Pilot Cup", state: "TEAM_REGISTRATION_OPEN" }, fixtures, teams: TEAM_IDS.map((id, i) => ({ competitionTeamId: id, name: NAMES[i] })) } };
      }
      return server.handle(r);
    };
    return openAdminPage({ auth: signedIn(PAT, "Pat"), transport: transportOf(world), search: `?c=${CODE}` });
  }

  it("28. a scheduled V1 fixture keeps exactly what it had: its time, no date, time or venue to give, and a payload without match details", async () => {
    const server = new PilotServer().withMatches();
    const page = scorekeeperPage(server, [SCORED({ scheduledAt: "2026-12-20T20:30:00.000Z" })]);
    await page.settle(() => page.$$(".fixture-block").length === 1, "the scorekeeper's fixture");
    const b = page.$(".fixture-block");
    expect(said(b)).not.toContain("arranged by the teams");
    page.click(b.querySelector(".btn-load-detail"));
    await page.settle(() => !!b.querySelector(".btn-submit-evidence"), "the detail");
    for (const selector of [".ev-played-on", ".ev-played-at", ".ev-venue", ".fixture-played"]) expect(b.querySelector(selector), selector).toBeNull();
    setField(page, b, ".ev-score-a", "1");
    setField(page, b, ".ev-score-b", "0");
    page.click(b.querySelector(".btn-submit-evidence"));
    await page.settle(() => evidenceCalls(page).length === 1, "the submission");
    expect(Object.keys(evidenceCalls(page)[0].json()).sort()).toEqual(["assistEvents", "goalEvents", "participationAttestations", "penaltyShootoutWinningTeamId", "teamAScore", "teamBScore"]);
    page.close();
  });
});

// =============================================================================================================================================
describe("every registered member sees the pilot's matches and its champion, and acts on none of them", () => {
  const memberView = (server: PilotServer, extra: Record<string, unknown> = {}) => {
    const body = server.view();
    body.view.isOrganizer = false;
    Object.assign(body.view, extra);
    return body;
  };
  async function memberPage(server: PilotServer, extra: Record<string, unknown> = {}, registration = lifetimeState("FROZEN")) {
    const world = newWorld();
    world.registration = registration;
    world.base = memberBase({ view: memberView(server, extra) as never });
    const page = openMemberPage({ auth: signedIn(PAT, "Pat"), transport: transportOf(world), search: `?c=${CODE}` });
    await page.settle(() => !!page.$("#content .competition-title"), "the competition");
    await page.idle(80);
    return page;
  }

  it("29. before the matches exist there is no matches card; after, it lists them with their teams, results and when and where they were played", async () => {
    const before = await memberPage(new PilotServer());
    expect(before.$("#lifetime-matches-card")).toBeNull();
    before.close();

    const server = new PilotServer().withMatches();
    server.results.set(FX_ID.SEMIFINAL_1, { a: 2, b: 1, shootoutWinner: null });
    server.records.set(FX_ID.SEMIFINAL_1, { playedLocal: "2026-12-05T14:30", timeZone: TIME_ZONE, venue: "Cancha Sur" });
    server.fx(FX_ID.SEMIFINAL_1)!.state = "FINALIZED";
    server.advance(server.fx(FX_ID.SEMIFINAL_1)!, TEAM_IDS[0]);
    const page = await memberPage(server);
    const card = page.$("#lifetime-matches-card");
    expect(card).not.toBeNull();
    const rows = page.$$("#lifetime-matches-card .fixture-card");
    expect(rows.map((r) => said(r.querySelector(".fixture-title")))).toEqual(["Semifinal 1 — FINALIZED", "Semifinal 2 — SCHEDULED", "Final — SCHEDULED"]);
    expect(rows.map((r) => said(r.querySelector(".fixture-matchup")))).toEqual(["Los Halcones vs Los Pumas", "Los Toros vs Los Zorros", "Los Halcones vs TBD"]);
    expect(said(rows[0].querySelector(".match-played"))).toBe("Played on 2026-12-05 at 14:30 (venue time) at Cancha Sur.");
    expect(said(rows[0].querySelector(".fixture-score"))).toBe("2 – 1");
    expect(said(rows[0])).toContain("Winner: Los Halcones");
    expect(said(rows[1].querySelector(".match-played"))).toBe("");
    // read-only: the card carries no control, and the page names no identifier
    expect(card!.querySelectorAll("button, input, select, textarea, a[href]")).toHaveLength(0);
    expect(said(card)).not.toMatch(UUID_ANY);
    expect(page.$("#lifetime-champion")).toBeNull();
    page.close();
  });

  it("30. a finished pilot says Complete and names its champion; nothing else about it changes", async () => {
    const server = new PilotServer().withMatches();
    for (const role of ["SEMIFINAL_1", "SEMIFINAL_2", "FINAL"] as const) {
      const f = server.fx(FX_ID[role])!;
      if (role === "FINAL") { f.teamA = TEAM_IDS[0]; f.teamB = TEAM_IDS[3]; }
      f.state = "FINALIZED";
      server.results.set(f.id, { a: 1, b: 0, shootoutWinner: null });
      server.records.set(f.id, { playedLocal: "2026-12-07T18:00", timeZone: TIME_ZONE, venue: "Estadio Central" });
      server.winners.set(f.id, f.teamA!);
    }
    server.competitionState = "COMPLETE";
    const page = await memberPage(server);
    expect(said(page.$("#lifetime-champion"))).toBe("Champion: Los Halcones");
    expect(said(page.$("#content .status-pill"))).toBe("Complete");
    page.close();
  });

  it("31. hostile strings are text only", async () => {
    const server = new PilotServer();
    server.teamNames = [HOSTILE, "Los Pumas", "Los Toros", '"><script>window.__xss=1</script>'];
    server.withMatches();
    server.results.set(FX_ID.SEMIFINAL_1, { a: 1, b: 0, shootoutWinner: null });
    server.records.set(FX_ID.SEMIFINAL_1, { playedLocal: "2026-12-05T14:30", timeZone: TIME_ZONE, venue: HOSTILE });
    server.fx(FX_ID.SEMIFINAL_1)!.state = "EVIDENCE_SUBMITTED";
    const page = await memberPage(server);
    expect(said(page.$("#lifetime-matches-card"))).toContain(HOSTILE);
    assertNoLiveInjection(page.$("#lifetime-matches-card"));
    expect((page.win as unknown as Record<string, unknown>).__xss).toBeUndefined();
    page.close();
  });

  it("32. a scorekeeper of a pilot is offered the scorekeeping entry, and only when the server says they are appointed", async () => {
    const server = new PilotServer().withMatches();
    for (const [label, ids, offered] of [["appointed", [FX_ID.SEMIFINAL_1], true], ["not appointed", [], false], ["a malformed list", [7], false], ["not a list", "x", false], ["an empty id", [""], false]] as const) {
      const page = await memberPage(server, { myScorekeeperFixtureIds: ids });
      expect(!!page.$("#scorekeeper-card"), label).toBe(offered);
      page.close();
    }
  });

  it("33. a V1 competition (a scheduled fixture) is exactly as it was: no matches card, and no champion line", async () => {
    const server = new PilotServer().withMatches();
    const body = memberView(server);
    for (const entry of body.view.fixtures) entry.fixture.scheduledAt = "2026-12-20T20:30:00.000Z";
    const world = newWorld();
    world.registration = V1_STATE;
    world.base = memberBase({ view: body as never });
    const page = openMemberPage({ auth: signedIn(PAT, "Pat"), transport: transportOf(world), search: `?c=${CODE}` });
    await page.settle(() => !!page.$("#content .competition-title"), "the competition");
    await page.idle(80);
    expect(page.$("#lifetime-matches-card")).toBeNull();
    expect(page.$("#lifetime-champion")).toBeNull();
    page.close();
  });
});


it("the shipped organizer page opens a disputed captain report and submits an official score", async () => {
  const { world, server } = pilot({ matches: true });
  server.fx(FX_ID.SEMIFINAL_1)!.state = "ROSTER_DECLARED";
  const captainPath = `${API}/fixtures/${FX_ID.SEMIFINAL_1}/captain-result`;
  world.base = (request) => {
    if (request.url === captainPath && request.method === "GET") {
      return { status: 200, json: { status: "DISPUTED", matchDate: "2026-12-07", canResolve: true,
        scores: [{ a: 2, b: 1, shootout: null }, { a: 1, b: 2, shootout: null }] } };
    }
    if (request.url === captainPath && request.method === "POST") {
      return { status: 200, json: { status: "CLOSED" } };
    }
    return server.handle(request);
  };
  const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
  try {
    expect(new JSDOM(ADMIN_HTML).window.document.querySelector('script[src="/competitionCaptainResults.js"]')).not.toBeNull();
    page.run(readFileSync("public/competitionCaptainResults.js", "utf8"));
    await loadCompetition(page);
    await page.settle(() => page.$$("#matches-section button").some((button) => said(button) === "Match reports"), "captain controls");
    page.click(page.$$("#matches-section button").find((button) => said(button) === "Match reports"));
    await page.settle(() => page.$$("#matches-section form").length === 2, "official score form");
    const official = page.$$("#matches-section form")[1];
    expect(official.querySelector('input[type="date"], input[type="time"]')).toBeNull();
    expect(page.$("#matches-section .btn-load-detail")).toBeNull();
    const scores = official.querySelectorAll('input[type="number"]');
    page.setValue(scores[0], "4");
    page.setValue(scores[1], "0");
    page.setValue(official.querySelector('input[type="text"]'), "Verified the match sheet");
    page.click(official.querySelector("button"));
    await page.settle(() => page.requests.some((request) => request.url === captainPath && request.method === "POST"), "official score write");
    expect(page.requests.find((request) => request.url === captainPath && request.method === "POST")!.json()).toEqual({
      officialScore: { teamAScore: 4, teamBScore: 0, shootoutWinner: null }, reason: "Verified the match sheet",
    });
  } finally {
    page.close();
  }
});

it("the shipped member page reports with four checked players and no scheduling fields", async () => {
  const server = new PilotServer().withMatches();
  server.fx(FX_ID.SEMIFINAL_1)!.state = "ROSTER_DECLARED";
  const view = server.view();
  view.view.isOrganizer = false;
  const world = newWorld();
  world.registration = lifetimeState("FROZEN");
  const base = memberBase({ view: view as never });
  const path = `${API}/fixtures/${FX_ID.SEMIFINAL_1}/captain-result`;
  const roster = ROSTERS[0];
  world.base = (request) => {
    if (request.url === path && request.method === "GET") {
      return { status: 200, json: { status: "OPEN", matchDate: "2026-12-07", canReport: true, roster } };
    }
    if (request.url === path && request.method === "POST") {
      return { status: 200, json: { status: "WAITING" } };
    }
    return base(request);
  };
  const page = openMemberPage({ auth: signedIn(PAT, "Pat"), transport: transportOf(world), search: `?c=${CODE}` });
  try {
    page.run(readFileSync("public/competitionCaptainResults.js", "utf8"));
    await page.settle(() => !!page.$("#lifetime-matches-card .fixture-card button"), "captain controls");
    const match = page.$("#lifetime-matches-card .fixture-card");
    page.click(match.querySelector("button"));
    await page.settle(() => !!match.querySelector('input[type="checkbox"]'), "captain roster");
    const form = match.querySelector("form");
    expect(form.querySelector('input[type="date"], input[type="time"], input[type="text"]')).toBeNull();
    const submit = form.querySelector("button");
    const checks = [...form.querySelectorAll('input[type="checkbox"]')];
    checks.slice(0, 3).forEach((field) => page.click(field));
    expect(submit.disabled).toBe(true);
    page.click(checks[3]);
    expect(submit.disabled).toBe(false);
    const scores = form.querySelectorAll('input[type="number"]');
    page.setValue(scores[0], "2");
    page.setValue(scores[1], "1");
    page.click(submit);
    await page.settle(() => page.requests.some((request) => request.url === path && request.method === "POST"), "captain submission");
    expect(page.requests.find((request) => request.url === path && request.method === "POST")!.json()).toEqual({
      teamAScore: 2, teamBScore: 1, shootoutWinner: null, participantIds: roster.slice(0, 4).map((member) => member.id),
    });
  } finally {
    page.close();
  }
});

it("sends the selected no-show team with a reason and keeps the correction payload separate", async () => {
  const dom = new JSDOM("<main></main>", { runScripts: "outside-only" });
  try {
    dom.window.eval(readFileSync("public/competitionCaptainResults.js", "utf8"));
    const main = dom.window.document.querySelector("main")!;
    const writes: unknown[] = [];
    let closed = false;
    const request = async (_path: string, options: RequestInit) => {
      if (options.method === "POST") {
        writes.push(JSON.parse(String(options.body)));
        closed = true;
        return { status: 200, json: { status: "CLOSED" } };
      }
      return { status: 200, json: closed ? { status: "CLOSED", canCorrect: true } : { status: "WAITING", canRecover: true } };
    };
    dom.window.CompetitionCaptainResults.mount(main, "fixture", "Alfa", "Bravo", request, async () => {});
    const load = async () => {
      main.querySelector("button")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await load();
    const forfeit = [...main.querySelectorAll("form")].find((form) => form.textContent?.includes("Record a no-show"))!;
    forfeit.querySelector("select")!.value = "B";
    forfeit.querySelector<HTMLInputElement>('input[type="text"]')!.value = "Confirmed the no-show";
    forfeit.querySelector("button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toEqual([{ forfeitingSide: "B", reason: "Confirmed the no-show" }]);
    await load();
    const correction = main.querySelector("form")!;
    expect(correction.textContent).toContain("Correct the official score");
    const scores = correction.querySelectorAll<HTMLInputElement>('input[type="number"]');
    scores[0].value = "2";
    scores[1].value = "1";
    correction.querySelector<HTMLInputElement>('input[type="text"]')!.value = "Confirmed the correction";
    correction.querySelector("button")!.click();
    expect(writes[1]).toEqual({
      correctedScore: { teamAScore: 2, teamBScore: 1, shootoutWinner: null }, reason: "Confirmed the correction",
    });
  } finally {
    dom.window.close();
  }
});

describe("structured tournament organizer page", () => {
  async function structured(phase: "OPEN" | "FROZEN") {
    const { adminBase } = await import("./helpers/competitionEntriesPageHarness");
    const view = competitionView({organizer:true});
    Object.assign(view.view.competition,{structure:{kind:"LEAGUE",teamCount:5}});
    const base = adminBase({view});
    const world = newWorld();
    world.registration = lifetimeState(phase);
    let drawn = false;
    world.base = req => {
      if (!req.url.endsWith("/rounds")) return base(req);
      if (req.method === "POST") {
        drawn = req.json().draw === true;
        return {status:200,json:{status:"DRAWN"}};
      }
      return {status:200,json:drawn ? {
        complete:true,champion:"a",teams:[{id:"a",name:"Real Norte"},{id:"b",name:"Sur"}],
        table:[{id:"a",played:4,won:4,lost:0,drawn:0,gf:7,ga:1,gd:6,points:12}],
        matches:[{id:"m",round:1,A:"a",B:"b",result:{a:2,b:1},status:"CLOSED"}],
      } : {matches:[],canDraw:true}};
    };
    return openAsOrganizer(world);
  }
  it("gives the host the public registration link without exposing a competition id", async () => {
    const page = await structured("OPEN");
    await page.settle(() => !!page.$("#competition-share input"), "registration link");
    expect(new URL(page.$("#competition-share input").value).search).toBe("?c="+CODE);
    expect(page.$("#rounds-host").textContent).toBe("");
  });
  it("draws through the organizer page and reloads the league standings", async () => {
    const page = await structured("FROZEN");
    await page.settle(() => said(page.$("#rounds-host")).includes("Draw teams"),"draw");
    page.click(page.$$("#rounds-host button").find(btn => btn.textContent?.includes("Draw teams"))!);
    await page.settle(() => !!page.$("#rounds-host table"),"table after draw");
    expect(said(page.$("#rounds-host"))).toContain("Champion: Real Norte");
    expect(said(page.$("#rounds-host caption"))).toBe("Final standings");
    expect(said(page.$("#rounds-host tbody td:last-child"))).toBe("12");
  });
});
