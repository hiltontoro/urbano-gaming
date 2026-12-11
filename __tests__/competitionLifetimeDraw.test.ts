import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { SupabaseCompetitionsRepository, translateError } from "../lib/gaming/competitions/db/supabaseCompetitionsRepository";
import { CompetitionDrawError, drawErrorFromDatabase, drawFailure, parseDrawRequest } from "../lib/gaming/competitions/draw";
import type { CompetitionDrawCode } from "../lib/gaming/competitions/draw";
import type { CompetitionDrawRecord } from "../lib/gaming/competitions/types";
import {
  API, CID, ORG, V1_STATE, adminBase, competitionView, defer, lifetimeState, never, newWorld, openAdminPage, organizerEntry, signedIn, transportOf,
} from "./helpers/competitionEntriesPageHarness";
import type { EntriesPage, EntriesReply, EntriesRequest, EntriesTransport, RegistrationDouble, World } from "./helpers/competitionEntriesPageHarness";
import { drawWire, makeDrawRecord, refusalReply, seedFor } from "./helpers/competitionDrawOrganizerPageHarness";

/**
 * UG-CR-GATE-CFM-025 — the invite-only 5v5 pilot's one permanent draw from its frozen team entries: the application side and the SHIPPED organizer page.
 *
 * EVERYTHING THE PAGE TALKS TO HERE IS A DOUBLE (the server and authentication); the draw records are made and verified by the real server functions. That the database lets
 * only the competition's active organizer draw, only from exactly four entries of its lifetime freeze, and keeps the first draw under concurrent requests is proved against a
 * real database in competitionLifetimeDrawSupabase.contract.test.ts.
 */

const MIGRATION = "supabase/migrations/20261204120000_competition_lifetime_entry_freeze_draw.sql";
const DRAW = `${API}/${CID}/draw`;

const INTRO = "The draw is permanent. It needs exactly four frozen teams: when you make it, the server randomly assigns them to positions 1 to 4. You cannot choose, change, repeat or undo it.";
const FINAL = "The winners of the two semifinals play the Final. There is no third-place match.";
const RULES = ["Positions 1 and 2 play Semifinal 1.", "Positions 3 and 4 play Semifinal 2.", FINAL, "A position is a place in the bracket, not a ranking."];
const V1_INTRO = "The draw is permanent. When you make it, the server randomly assigns the four frozen teams to positions 1 to 4. You cannot choose, change, repeat or undo it.";
const TEAM_COUNT_PAGE = "The draw needs exactly four frozen teams, and this competition did not freeze exactly four. No draw was made.";
const WRONG_STATE_PAGE = "The draw can no longer be made for this competition. No draw was made.";
const UNAVAILABLE = "A draw is not available to you for this competition.";
const INTERRUPTED = "The draw request was interrupted before the server answered, so it is not known whether the draw was made.";
const CHECKING = " The server is being asked what it holds.";
const NONE_YET = " The server shows no draw yet. Making the draw again sends the same request, so a draw can never be made twice.";
const FOUND = "The server's answer did not arrive, but the draw was made. It is shown below.";

const TEAM_IDS = [1, 2, 3, 4].map((n) => `e0000000-0000-4000-8000-00000000000${n}`);
const NAMES = ["Los Halcones", "Los Pumas", "Los Toros", "Los Zorros"];
const FOUR = () => TEAM_IDS.map((competitionTeamId, i) => organizerEntry({
  competitionTeamId, publicCode: `ENTRYCODE_${"ABCD"[i]}_aaaaaaaaaaa`, name: NAMES[i], status: "ACCEPTED", acceptedPlayers: 5, proposedPlayers: 0,
}));
const FREEZE_DIGEST = createHash("sha256").update("pilot-lifetime-freeze").digest("hex");

/** The draw route's stand-in for a pilot competition: the real strict request parser, the real refusal mapper, and records the real verifier accepts. */
class PilotDrawServer {
  draw: CompetitionDrawRecord | null = null;
  intent: string | null = null;
  refuse: CompetitionDrawCode | "NOT_AVAILABLE" | null = null;
  /** Replaces the answer of the read, or of the write (null: the faithful answer). */
  read: (() => EntriesReply) | null = null;
  write: ((request: EntriesRequest) => EntriesReply | Promise<EntriesReply>) | null = null;

  get(): EntriesReply {
    return this.read ? this.read() : { status: 200, json: { draw: this.draw ? drawWire(this.draw) : null } };
  }

  post(request: EntriesRequest): EntriesReply | Promise<EntriesReply> {
    return this.write ? this.write(request) : this.accept(request);
  }

  accept(request: EntriesRequest): EntriesReply {
    const { intentId } = parseDrawRequest(request.json());
    if (this.draw) return this.intent === intentId.toLowerCase() ? { status: 200, json: { draw: drawWire(this.draw), alreadyDrawn: true } } : refusalReply("ALREADY_DRAWN");
    if (this.refuse) return refusalReply(this.refuse);
    this.draw = makeDrawRecord({ competitionId: CID, teamIds: TEAM_IDS, teamNames: NAMES, seed: seedFor(13), freezeDigest: FREEZE_DIGEST });
    this.intent = intentId.toLowerCase();
    return { status: 201, json: { draw: drawWire(this.draw), alreadyDrawn: false } };
  }
}

/** A pilot competition with four approved entries, as the organizer's page reads it. */
function pilot(options: { registration?: RegistrationDouble; state?: string; server?: PilotDrawServer } = {}) {
  const server = options.server ?? new PilotDrawServer();
  const world = newWorld();
  world.registration = options.registration ?? lifetimeState("FROZEN");
  world.organizerEntries = FOUR();
  world.base = withDraw(server, adminBase({ view: competitionView({ state: options.state ?? "TEAM_REGISTRATION_OPEN", organizer: true }) }));
  return { world, server };
}
const withDraw = (server: PilotDrawServer, rest: EntriesTransport): EntriesTransport => (r) => (r.url === DRAW ? (r.method === "GET" ? server.get() : server.post(r)) : rest(r));

async function openAsOrganizer(world: World): Promise<EntriesPage> {
  const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
  await loadCompetition(page);
  return page;
}
async function loadCompetition(page: EntriesPage): Promise<void> {
  await page.settle(() => page.$$("#comp-select option").length > 0, "the competition list");
  page.$("#comp-select").value = CID;
  page.click(page.$("#btn-load-competition"));
  await page.settle(() => page.visible(page.$("#competition-detail")), "the competition detail");
}

const section = (page: EntriesPage): HTMLElement | null => page.$("#draw-section") as HTMLElement | null;
const note = (page: EntriesPage) => page.$("#draw-read-note")?.textContent ?? "";
const status = (page: EntriesPage) => page.$("#draw-status")?.textContent ?? "";
const drawCalls = (page: EntriesPage, method?: "GET" | "POST") => page.requests.filter((r) => r.url === DRAW && (!method || r.method === method));
const shows = (page: EntriesPage, state: "absent" | "present") => page.settle(() => section(page)?.getAttribute("data-state") === state, `the ${state} draw section`);
const text = (page: EntriesPage, selector: string) => page.$(selector)?.textContent ?? "";
const follows = (earlier: Element, later: Element) => (earlier.compareDocumentPosition(later) & 4) !== 0;
const scheduleOrPlanRequests = (page: EntriesPage) => page.requests.filter((r) => /schedule|amendment|planning|publish/.test(r.url));

// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("the application side of the pilot draw", () => {
  it("1. the database's team-count refusal is its own typed refusal, answered 409 with the application's words", () => {
    const raw = "COMPETITION_DRAW_TEAM_COUNT: the draw needs a freeze of exactly four teams";
    for (const error of [drawErrorFromDatabase(raw), translateError({ code: "P0001", message: raw })]) {
      expect(error).toBeInstanceOf(CompetitionDrawError);
      expect((error as CompetitionDrawError).code).toBe("TEAM_COUNT");
      expect(drawFailure(error)).toEqual({ status: 409, body: { error: "The draw needs exactly four frozen teams, and this competition did not freeze exactly four.", code: "TEAM_COUNT" } });
    }
  });

  it("2. the repository raises it from the create operation", async () => {
    const repo = new SupabaseCompetitionsRepository("http://127.0.0.1:1", "not-a-key");
    (repo as unknown as { client: unknown }).client = { rpc: async () => ({ data: null, error: { code: "P0001", message: "COMPETITION_DRAW_TEAM_COUNT: the draw needs a freeze of exactly four teams" } }) };
    await expect(repo.createCompetitionDraw(CID, ORG, "99999999-9999-4999-8999-999999999999")).rejects.toMatchObject({ name: "CompetitionDrawError", code: "TEAM_COUNT" });
  });

  it("3. one append-only migration: one internal helper, the four draw functions re-created, and no new table, trigger, policy or browser grant", () => {
    const sql = readFileSync(path.join(path.resolve(__dirname, ".."), MIGRATION), "utf8").replace(/--.*$/gm, "");
    expect(Array.from(sql.matchAll(/create function\s+(\w+)\s*\(/gi), (m) => m[1])).toEqual(["competition_lifetime_freeze_digest"]);
    expect(Array.from(sql.matchAll(/create or replace function\s+(\w+)\s*\(/gi), (m) => m[1])).toEqual([
      "competition_draw_eligibility_problem", "competition_draw_evidence", "competition_draw_verify", "create_competition_draw_atomically",
    ]);
    expect(sql).not.toMatch(/\bcreate\s+(table|trigger|constraint\s+trigger|policy|view|index|type)\b|\bdrop\s+(table|function|trigger|constraint|column)\b|\bdelete\s+from\b|\btruncate\b|\bupdate\s+\w+\s+set\b/i);
    expect(Array.from(sql.matchAll(/alter table\s+(\w+)/gi), (m) => m[1])).toEqual(["competition_draws", "competition_draw_entries"]);
    expect(sql.match(/^grant .*$/gim)).toEqual(["grant execute on function create_competition_draw_atomically(uuid, uuid, uuid) to service_role;"]);
    for (const signature of ["competition_lifetime_freeze_digest(uuid)", "competition_draw_eligibility_problem(uuid)", "competition_draw_evidence(uuid)", "competition_draw_verify(uuid)"]) {
      expect(sql).toContain(`revoke all on function ${signature} from public, anon, authenticated;`);
      expect(sql).toContain(`revoke all on function ${signature} from service_role;`);
    }
    expect(sql).toContain("revoke all on function create_competition_draw_atomically(uuid, uuid, uuid) from public, anon, authenticated;");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("the organizer page of a frozen invite-only pilot", () => {
  it("4. offers the one draw, after the team entries, from one uncached read, with the Final named and nothing to choose", async () => {
    const { world } = pilot();
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    await page.settle(() => !!page.$("#entries-organizer"), "the team entries");
    const draw = section(page)!;
    expect(page.visible(draw)).toBe(true);
    expect(follows(page.$("#entries-host"), draw)).toBe(true);
    expect(follows(draw, page.$("#v1-teams"))).toBe(true);
    expect(page.visible(page.$("#v1-teams"))).toBe(false);
    expect(text(page, "#draw-heading")).toBe("Make the draw");
    expect(text(page, "#draw-intro")).toBe(INTRO);
    expect(page.$$("#draw-rules li").map((li: Element) => li.textContent)).toEqual(RULES);
    expect(Array.from(draw.querySelectorAll("button, input, select, textarea"), (el) => el.textContent)).toEqual(["Make Permanent Draw"]);
    expect(drawCalls(page)).toHaveLength(1);
    const read = drawCalls(page)[0];
    expect([read.method, read.cache, read.token(), read.body]).toEqual(["GET", "no-store", "token-1", undefined]);
    expect(scheduleOrPlanRequests(page)).toEqual([]);
    page.close();
  });

  it("5. sends only a request identifier, and shows the permanent result the server holds: four positions, two semifinals, the Final, and no control", async () => {
    const { world, server } = pilot();
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    page.click(page.$("#draw-make"));
    await shows(page, "present");
    const posts = drawCalls(page, "POST");
    expect(posts).toHaveLength(1);
    expect(Object.keys(posts[0].json())).toEqual(["intentId"]);
    expect(posts[0].json().intentId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(drawCalls(page, "GET")).toHaveLength(2); // the answer to the write is confirmed by reading again
    const order = server.draw!.order.map((t) => t.teamName);
    expect(page.$$("#draw-positions li").map((li: Element) => li.textContent)).toEqual(order.map((name, i) => `Position ${i + 1}: ${name}`));
    expect(page.$$("#draw-semifinals li").map((li: Element) => li.textContent)).toEqual([
      `Semifinal 1 (positions 1 and 2): ${order[0]} vs ${order[1]}`, `Semifinal 2 (positions 3 and 4): ${order[2]} vs ${order[3]}`,
    ]);
    expect(text(page, "#draw-final")).toBe(FINAL);
    expect(section(page)!.querySelectorAll("button, input, select, textarea, a[href]")).toHaveLength(0);
    expect(scheduleOrPlanRequests(page)).toEqual([]);
    expect(page.$("#schedule-section")).toBeNull();
    page.close();
  });

  it("6. a reload of the page, and loading the competition again, show the same pairings and send nothing but reads", async () => {
    const { world, server } = pilot();
    const first = await openAsOrganizer(world);
    await shows(first, "absent");
    first.click(first.$("#draw-make"));
    await shows(first, "present");
    const shown = [text(first, "#draw-positions"), text(first, "#draw-semifinals"), text(first, "#draw-evidence")];
    const kept = server.draw;
    first.close();

    const reloaded = await openAsOrganizer(world);
    await shows(reloaded, "present");
    expect([text(reloaded, "#draw-positions"), text(reloaded, "#draw-semifinals"), text(reloaded, "#draw-evidence")]).toEqual(shown);
    expect(reloaded.$("#draw-make")).toBeNull();
    reloaded.click(reloaded.$("#btn-load-competition"));
    await reloaded.settle(() => drawCalls(reloaded, "GET").length === 2, "the second read");
    await shows(reloaded, "present");
    expect([text(reloaded, "#draw-positions"), text(reloaded, "#draw-semifinals"), text(reloaded, "#draw-evidence")]).toEqual(shown);
    expect(drawCalls(reloaded, "POST")).toHaveLength(0);
    expect(server.draw).toBe(kept);
    reloaded.close();
  });

  it.each([["TEAM_COUNT", TEAM_COUNT_PAGE], ["WRONG_STATE", WRONG_STATE_PAGE]] as const)("7. a draw the server refuses with %s is said in the pilot's own words, and nothing is drawn", async (code, sentence) => {
    const { world, server } = pilot();
    server.refuse = code;
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    page.click(page.$("#draw-make"));
    await page.settle(() => status(page) === sentence, "the refusal");
    expect(section(page)!.getAttribute("data-state")).toBe("absent");
    expect((page.$("#draw-make") as HTMLButtonElement).disabled).toBe(false);
    expect(server.draw).toBeNull();
    expect(drawCalls(page, "GET")).toHaveLength(2);
    page.close();
  });

  it("8. a read the server refuses (someone other than the active organizer) leaves one sentence and no action", async () => {
    const { world, server } = pilot();
    server.read = () => refusalReply("NOT_AVAILABLE") as EntriesReply;
    const page = await openAsOrganizer(world);
    await page.settle(() => note(page) === UNAVAILABLE, "the note");
    expect(section(page)).toBeNull();
    expect(page.$("#draw-make")).toBeNull();
    expect(follows(page.$("#entries-host"), page.$("#draw-read-note"))).toBe(true);
    expect(page.visible(page.$("#draw-read-note"))).toBe(true);
    expect(drawCalls(page, "POST")).toHaveLength(0);
    page.close();
  });

  it("9. an organizer revoked between the read and the request is told nothing was drawn, and the action goes", async () => {
    const { world, server } = pilot();
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    server.refuse = "NOT_AVAILABLE";
    page.click(page.$("#draw-make"));
    await page.settle(() => note(page) === `${UNAVAILABLE} No draw was made.`, "the refusal");
    expect(section(page)).toBeNull();
    expect(page.$("#draw-make")).toBeNull();
    expect(server.draw).toBeNull();
    page.close();
  });

  it("10. once the server stops listing the competition for the caller, the section goes and no draw request is made for it", async () => {
    const { world } = pilot();
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    const base = world.base;
    world.base = (r) => (r.url === `${API}/administration` ? { status: 200, json: { competitions: [], operations: { createCompetition: false } } } : base(r));
    await page.switchSession(signedIn(ORG, "Olivia"), "token-2");
    await page.settle(() => page.visible(page.$("#admin-gate")), "the gate");
    await page.idle(60);
    expect(section(page)).toBeNull();
    expect(page.$("#draw-read-note")).toBeNull();
    expect(drawCalls(page).filter((r) => r.token() === "token-2")).toHaveLength(0);
    page.close();
  });

  it.each([
    ["entries not yet open", lifetimeState("NOT_OPEN"), "TEAM_REGISTRATION_OPEN"],
    ["entries open", lifetimeState("OPEN"), "TEAM_REGISTRATION_OPEN"],
    ["awaiting the freeze", lifetimeState("AWAITING_FREEZE"), "TEAM_REGISTRATION_OPEN"],
    ["closed without a freeze", lifetimeState("CLOSED"), "TEAM_REGISTRATION_OPEN"],
    ["frozen then cancelled", lifetimeState("FROZEN"), "CANCELLED_WITHOUT_CHAMPION"],
    ["a V1 competition still registering", V1_STATE, "TEAM_REGISTRATION_OPEN"],
    ["a registration state that cannot be read", null, "TEAM_REGISTRATION_OPEN"],
  ] as const)("11. %s: no draw is asked for and nothing about a draw is shown", async (_label, registration, state) => {
    const { world } = pilot({ registration: registration ?? lifetimeState("FROZEN"), state });
    if (registration === null) world.read.registration = { status: 500, json: { error: "unavailable" } };
    const page = await openAsOrganizer(world);
    await page.idle(80);
    expect(drawCalls(page)).toHaveLength(0);
    expect(section(page)).toBeNull();
    expect(page.$("#draw-read-note")).toBeNull();
    page.close();
  });

  it("12. freezing the entries on the page brings the draw section, from one read", async () => {
    const { world } = pilot({ registration: lifetimeState("AWAITING_FREEZE") });
    const page = await openAsOrganizer(world);
    await page.settle(() => !!page.$('#entries-organizer [data-action="freeze"]'), "the freeze control");
    expect(drawCalls(page)).toHaveLength(0);
    page.click(page.$('#entries-organizer [data-action="freeze"]'));
    page.click(page.$('#entries-organizer [data-action="confirm-freeze"]'));
    await shows(page, "absent");
    await page.idle(60);
    expect(drawCalls(page).map((r) => r.method)).toEqual(["GET"]);
    page.close();
  });

  it("13. the entries section's Refresh while a request is unanswered claims no outcome, asks the server, and repeats the same request", async () => {
    const { world, server } = pilot();
    server.write = () => never();
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    await page.settle(() => !!page.$("#entries-refresh"), "the entries section");
    page.click(page.$("#draw-make"));
    await page.settle(() => drawCalls(page, "POST").length === 1, "the request");
    server.write = null;
    page.click(page.$("#entries-refresh"));
    expect(section(page)).toBeNull();
    expect(note(page)).toBe(INTERRUPTED + CHECKING);
    expect(drawCalls(page, "POST")[0].aborted()).toBe(true);
    await shows(page, "absent");
    expect(status(page)).toBe(INTERRUPTED + NONE_YET);
    page.click(page.$("#draw-make"));
    await shows(page, "present");
    const posts = drawCalls(page, "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1].json()).toEqual(posts[0].json());
    page.close();
  });

  it("14. and when the unanswered request had made the draw, the draw is shown, and nothing else is sent", async () => {
    const { world, server } = pilot();
    server.write = (r) => { server.accept(r); return never(); };
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    await page.settle(() => !!page.$("#entries-refresh"), "the entries section");
    page.click(page.$("#draw-make"));
    await page.settle(() => drawCalls(page, "POST").length === 1, "the request");
    page.click(page.$("#entries-refresh"));
    await shows(page, "present");
    expect(status(page)).toBe(FOUND);
    expect(drawCalls(page, "POST")).toHaveLength(1);
    page.close();
  });

  it("15. a second click while the first request is unanswered sends nothing", async () => {
    const { world, server } = pilot();
    const answer = defer<EntriesReply>();
    let sent: EntriesRequest | null = null;
    server.write = (r) => { sent = r; return answer.promise; };
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    const make = page.$("#draw-make") as HTMLButtonElement;
    page.click(make);
    page.click(make);
    await page.settle(() => sent !== null, "the request");
    await page.idle(40);
    expect(drawCalls(page, "POST")).toHaveLength(1);
    server.write = null;
    answer.resolve(server.accept(sent!));
    await shows(page, "present");
    expect(drawCalls(page, "POST")).toHaveLength(1);
    page.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("the V1 draw is as it was", () => {
  it("16. a V1 competition ready to publish keeps its own words and place, and its result names no Final line", async () => {
    const server = new PilotDrawServer();
    const world = newWorld();
    world.registration = V1_STATE;
    world.base = withDraw(server, adminBase({ view: competitionView({ state: "READY_TO_PUBLISH", organizer: true, extra: { planAmendment: { organizer: true } } }) }));
    const page = await openAsOrganizer(world);
    await shows(page, "absent");
    expect(text(page, "#draw-intro")).toBe(V1_INTRO);
    expect(page.$$("#draw-rules li").map((li: Element) => li.textContent)).toEqual(RULES.filter((rule) => rule !== FINAL));
    expect(follows(section(page)!, page.$("#schedule-read-note"))).toBe(true);
    expect(follows(page.$("#v1-teams"), section(page)!)).toBe(true);
    page.click(page.$("#draw-make"));
    await shows(page, "present");
    expect(page.$("#draw-final")).toBeNull();
    expect(page.requests.some((r) => r.url.startsWith(`${API}/${CID}/schedule-proposal`))).toBe(true);
    page.close();
  });
});
