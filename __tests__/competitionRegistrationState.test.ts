import { describe, expect, it } from "vitest";
import {
  ADMIN_HTML, API, CID, CLAIM_1, CLAIM_2, CODE, ENTRY_A, ENTRY_B, FROZEN_AT, LEE, MEMBER_HTML, ORG, OTHER_CID, PAT, REGISTRATION_OPEN, SAM, SIGNED_OUT, V1_STATE,
  adminBase, competitionView, defer, ledClaim, ledEntry, lifetimeState, memberBase, never, newWorld, openAdminPage, openMemberPage, organizerEntry, ownClaim, signedIn, team, transportOf,
  type EntriesPage, type EntriesTransport, type World,
} from "./helpers/competitionEntriesPageHarness";
import { openScheduleAdmin, scheduleTransport, type ScheduleReply } from "./helpers/competitionScheduleOrganizerPageHarness";
import { ADMIN_SOURCE, SIGNED_IN, openAmendAdminPage, planningBody, statusBody } from "./helpers/competitionPlanAmendmentPageHarness";

/**
 * UG-CR-GATE-CFM-017 — the member and organizer pages follow the server's registration state of the addressed competition: V1, or lifetime before opening, open, past the
 * deadline awaiting the freeze, frozen or closed. A pending, failed or malformed read grants neither flow's controls.
 *
 * EVIDENCE CLASS. The SHIPPED pages and script run in jsdom against an AUTHENTICATION DOUBLE and a SERVER DOUBLE. It proves what the browser code builds, sends, hides and
 * forgets for the answers it is given. The real state read is exercised against a loopback database in lifetimeEntryHttpSupabase.contract.test.ts and in a real browser.
 */

const STATE_READ = (cid: string) => `${API}/${cid}/lifetime-entry-flow`;
/** The lifecycle states past registration. */
const PAST = ["READY_TO_PUBLISH", "PUBLISHED", "COMPLETE"] as const;
const HALCONES_PUBLIC_CODE = "ENTRYCODE_A_aaaaaaaaaaa";

/** A view that, like the real one, lists lifetime entries among the competition's teams and proposals: an accepted one and a rejected one of the same captain. */
const lifetimeView = (options: { state?: string; registered?: boolean; organizer?: boolean; registration?: unknown } = {}) => competitionView({
  state: options.state, registered: options.registered, organizer: options.organizer,
  extra: {
    teams: [{ competitionTeamId: ENTRY_A, name: "Los Halcones", captainDisplayName: "Pat", publicCode: HALCONES_PUBLIC_CODE, captainGamingMemberId: PAT }],
    pendingTeamProposals: options.organizer ? [{ competitionTeamId: ENTRY_B, name: "Los Pumas", captainDisplayName: "Sam", publicCode: "ENTRYCODE_B_bbbbbbbbbbbb", captainGamingMemberId: SAM }] : [],
    myTeamProposals: [{ competitionTeamId: ENTRY_B, name: "Old Halcones", status: "REJECTED", rejectionReason: "ENTRY_REJECTED_BY_ORGANIZER", captainGamingMemberId: PAT }],
    ...(options.registration === undefined ? {} : { registration: options.registration }),
  },
});

/** Every control of either flow that this gate separates, by where it lives. */
const V1_MEMBER = ["#btn-create-team", "#new-team-name", "#teams-list button", "#invite-link", "[id^=pending-list-]"];
const LIFETIME_MEMBER = ['[data-action="enter"]', '[data-action="choose-players"]', '[data-action="withdraw-entry"]', '[data-action="release-claim"]', '[data-action="accept-claim"]', '[data-action="decline-claim"]', '[data-action="withdraw-claim"]'];
const V1_ADMIN = ["#btn-close-registration", "#freeze-card", "#table-teams", "#table-pending-teams", "#table-rejected-teams", "#lifecycle-rail"];
const ENTRY_ADMIN = ['#entries-organizer [data-action="approve"]', '#entries-organizer [data-action="open-reject"]', '#entries-organizer [data-action="freeze"]', '#entries-organizer [data-action="enable"]', '#entries-organizer [data-action="disable"]'];

const present = (page: EntriesPage, selectors: string[]) => selectors.filter((s) => page.$$(s).some((el: Element) => page.visible(el)));
/** What a person could use now: on screen and not disabled. */
const usable = (page: EntriesPage, selectors: string[]) => selectors.filter((s) => page.$$(s).some((el: Element) => page.visible(el) && !el.matches(":disabled")));
const content = (page: EntriesPage) => (page.$("#content")?.textContent ?? "").replace(/\s+/g, " ");
const pill = (page: EntriesPage) => page.$("#content .card.accent .status-pill")?.textContent ?? "";
const line = (page: EntriesPage) => page.$("#registration-status .registration-line")?.textContent ?? "";
const region = (page: EntriesPage) => page.$("#team-entries") as HTMLElement | null;
const stateReads = (page: EntriesPage, cid = CID) => page.requests.filter((r) => r.url === STATE_READ(cid)).length;

/** A captain whose team holds an entry with one open proposal and one accepted place, plus the captain's own open proposal. */
function captain(world: World, options: { entry?: "PENDING_ORGANIZER_APPROVAL" | "ACCEPTED" | null } = {}) {
  world.teams = [team()];
  const status = options.entry === undefined ? "ACCEPTED" : options.entry;
  world.ledEntries = status === null ? [] : [ledEntry({ status, claims: [ledClaim(), ledClaim({ claimId: CLAIM_2, gamingMemberId: SAM, displayName: "Sam", status: "ACCEPTED" })] })];
  world.claims = [ownClaim({ claimId: CLAIM_1 })];
  return world;
}

async function memberPage(world: World, options: { view?: ReturnType<typeof competitionView>; auth?: unknown; ready?: (page: EntriesPage) => boolean } = {}) {
  const view = options.view ?? lifetimeView();
  world.base = memberBase({ view });
  const page = openMemberPage({ auth: options.auth ?? signedIn(PAT), transport: transportOf(world), search: `?c=${CODE}` });
  await page.settle(() => !!page.$("#content .competition-title"), "the competition");
  if (options.ready) await page.settle(() => options.ready!(page), "the expected surface");
  await page.idle(60);
  return page;
}

async function adminPage(world: World, options: { view?: ReturnType<typeof competitionView>; auth?: unknown; section?: boolean } = {}) {
  const view = options.view ?? lifetimeView({ organizer: true });
  world.base = adminBase({ view });
  const page = openAdminPage({ auth: options.auth ?? signedIn(ORG, "Olivia"), transport: transportOf(world) });
  await page.settle(() => page.$$("#comp-select option").length > 0, "the competition list");
  page.$("#comp-select").value = CID;
  page.click(page.$("#btn-load-competition"));
  await page.settle(() => page.visible(page.$("#competition-detail")), "the detail");
  if (options.section !== false) await page.settle(() => !!page.$("#entries-organizer"), "the entries section");
  await page.idle(60);
  return page;
}
const adminSaid = (page: EntriesPage) => (page.$("#entries-organizer")?.textContent ?? "").replace(/\s+/g, " ");
async function press(page: EntriesPage, el: Element | null) {
  expect(el, "the control exists").not.toBeNull();
  page.click(el);
  await page.idle(30);
  await page.settle(() => !page.$("[aria-busy]"), "idle");
  await page.idle(30);
}

// =============================================================================================================================================
describe("the state read", () => {
  const shared = (html: string) => html.slice(html.indexOf("let REGISTRATION_READ_TIMEOUT_MS"), html.indexOf("\n}\n", html.indexOf("function readRegistrationState(")) + 3);

  it("both pages carry the same reader, byte for byte", () => {
    expect(shared(MEMBER_HTML).length).toBeGreaterThan(800);
    expect(shared(ADMIN_HTML)).toBe(shared(MEMBER_HTML));
  });

  it("accepts only the exact contract for the addressed competition", async () => {
    const world = newWorld();
    const page = await memberPage(world);
    const parse = (res: unknown) => JSON.parse(page.run(`JSON.stringify(parseRegistrationState(${JSON.stringify(res)}, "${CID}"))`) as string);
    const ok = (over: Record<string, unknown>) => ({ status: 200, json: { registrationState: { competitionId: CID, flow: "LIFETIME", phase: "OPEN", frozenAt: null, ...over } } });
    expect(parse(ok({}))).toEqual({ flow: "LIFETIME", phase: "OPEN", frozenAt: null });
    expect(parse(ok({ competitionId: CID.toUpperCase() }))).not.toBeNull();
    expect(parse(ok({ flow: "V1", phase: null }))).toEqual({ flow: "V1", phase: null, frozenAt: null });
    expect(parse(ok({ phase: "FROZEN", frozenAt: FROZEN_AT }))).toEqual({ flow: "LIFETIME", phase: "FROZEN", frozenAt: FROZEN_AT });
    for (const [label, res] of [
      ["not 200", { status: 404, json: ok({}).json }], ["no body", { status: 200, json: null }], ["no record", { status: 200, json: {} }], ["another competition", ok({ competitionId: OTHER_CID })],
      ["no competition", ok({ competitionId: undefined })], ["an unknown flow", ok({ flow: "BOTH" })], ["an unknown stage", ok({ phase: "PAUSED" })], ["no stage", ok({ phase: null })],
      ["a V1 stage", ok({ flow: "V1", phase: "OPEN" })], ["a V1 freeze", ok({ flow: "V1", phase: null, frozenAt: FROZEN_AT })], ["frozen without a time", ok({ phase: "FROZEN" })],
      ["frozen with a bad time", ok({ phase: "FROZEN", frozenAt: "soon" })], ["an open stage that is dated", ok({ frozenAt: FROZEN_AT })],
    ] as const) expect(parse(res), label).toBeNull();
    page.close();
  });

  it("is made for every addressed competition: a competition past registration is asked too, and its lifecycle state selects nothing", async () => {
    for (const state of PAST) {
      const member = await memberPage(Object.assign(newWorld(), { registration: V1_STATE }), { view: competitionView({ state }) });
      expect(stateReads(member), state).toBe(1);
      expect(region(member), state).toBeNull();
      member.close();
      const admin = await adminPage(Object.assign(newWorld(), { registration: V1_STATE }), { view: competitionView({ state, organizer: true }), section: false });
      expect(stateReads(admin), state).toBe(1);
      expect(admin.visible(admin.$("#table-teams")), state).toBe(true);
      admin.close();
    }
    expect(MEMBER_HTML + ADMIN_HTML).not.toMatch(/readRegistrationState\([^)]*\.state/);
  });
});

// =============================================================================================================================================
describe("the member page", () => {
  it("V1: the existing journey, and no lifetime surface", async () => {
    const world = captain(newWorld());
    world.registration = V1_STATE;
    const page = await memberPage(world, { view: competitionView({ v1Teams: true }) });
    expect(present(page, ["#btn-create-team", "#teams-list button"])).toEqual(["#btn-create-team", "#teams-list button"]);
    expect(region(page)).toBeNull();
    expect(page.requests.filter((r) => /\/lifetime-(offers|teams|entries|roster-claims)/.test(r.url))).toEqual([]);
    expect(pill(page)).toBe("Open for team registration");
    expect(line(page)).toBe("Registration is open until 2026-12-04 18:00 (America/Costa_Rica).");
    page.close();
  });

  it("lifetime, open: the lifetime section with its controls, no V1 control, and no lifetime entry shown as a V1 team or proposal", async () => {
    const page = await memberPage(captain(newWorld()), { ready: (p) => !!region(p) });
    expect(present(page, V1_MEMBER)).toEqual([]);
    expect(content(page)).not.toMatch(/Create Your Team|Join a Team|Your Team Proposal|ENTRY_REJECTED|Old Halcones/);
    expect(present(page, LIFETIME_MEMBER)).toEqual(['[data-action="choose-players"]', '[data-action="withdraw-entry"]', '[data-action="release-claim"]', '[data-action="accept-claim"]', '[data-action="decline-claim"]']);
    expect(pill(page)).toBe("Open for team entries");
    expect(line(page)).toBe("Registration is open until 2026-12-04 18:00 (America/Costa_Rica).");
    expect(region(page)!.querySelector(".ce-stage")).toBeNull();
    page.close();
  });

  it("lifetime, open, not yet registered: person registration stays available and the leader may still enter", async () => {
    const page = await memberPage(captain(newWorld(), { entry: null }), { view: lifetimeView({ registered: false }), ready: (p) => !!region(p) });
    expect(page.$("#btn-register")).not.toBeNull();
    expect(present(page, ['[data-action="enter"]'])).toEqual(['[data-action="enter"]']);
    expect(present(page, V1_MEMBER)).toEqual([]);
    page.close();
  });

  it("lifetime, before opening: no entry or roster control and no registration yet", async () => {
    const world = captain(newWorld(), { entry: null });
    world.claims = [];
    world.registration = lifetimeState("NOT_OPEN");
    const page = await memberPage(world, { view: lifetimeView({ state: "DRAFT", registered: false, registration: null }), ready: (p) => !!region(p) });
    expect(present(page, [...LIFETIME_MEMBER, ...V1_MEMBER, "#btn-register"])).toEqual([]);
    expect(content(page)).toContain("Registration opens once the organizer opens team registration for this tournament.");
    expect(content(page)).toContain("Los Halcones can enter once the organizer opens registration.");
    expect(region(page)!.querySelector(".ce-stage")!.textContent).toBe("Registration is not open yet. Team entries open when the organizer opens it.");
    expect(pill(page)).toBe("Not yet open");
    page.close();
  });

  it("lifetime, past the deadline: nothing new can be entered, proposed or accepted; releasing and withdrawing remain until the freeze", async () => {
    const world = captain(newWorld(), { entry: "PENDING_ORGANIZER_APPROVAL" });
    world.registration = lifetimeState("AWAITING_FREEZE");
    const closed = { deadlineUtc: "2026-11-01T00:00:00.000Z", timeZone: "America/Costa_Rica", deadlineLocal: "2026-10-31T18:00", deadlinePassed: true, acceptingNewWrites: false, frozen: false };
    const page = await memberPage(world, { view: lifetimeView({ registered: false, registration: closed }), ready: (p) => !!region(p) });
    expect(present(page, LIFETIME_MEMBER)).toEqual(['[data-action="withdraw-entry"]', '[data-action="release-claim"]', '[data-action="decline-claim"]']);
    expect(present(page, [...V1_MEMBER, "#btn-register"])).toEqual([]);
    expect(content(page)).toContain("Approval closed at the deadline: the organizer can now only reject this entry.");
    expect([...region(page)!.querySelectorAll(".ce-pill-player")].map((p) => p.textContent)).toEqual(["Lapsed", "Accepted by the player", "Lapsed"]);
    expect(content(page)).not.toMatch(/Open until|Waiting for your answer|Register for this competition first/);
    expect(line(page)).toBe("Registration closed on 2026-10-31 18:00 (America/Costa_Rica). The entries are not frozen yet.");
    expect(pill(page)).toBe("Registration closed");
    page.close();
  });

  for (const [phase, sentence, label] of [
    ["FROZEN", "The entries are frozen and can no longer change.", "Entries frozen"],
    ["CLOSED", "This competition takes no changes to team entries.", "Registration closed"],
  ] as const) {
    it(`lifetime, ${phase.toLowerCase()}: a read-only summary — the entry and its places, and no entry or roster control`, async () => {
      const world = captain(newWorld());
      world.registration = lifetimeState(phase);
      world.ledEntries = [ledEntry({ status: "ACCEPTED", claims: [ledClaim({ claimId: CLAIM_2, gamingMemberId: SAM, displayName: "Sam", status: "ACCEPTED" })] })];
      world.claims = [ownClaim({ status: "ACCEPTED" })];
      const page = await memberPage(world, { ready: (p) => !!region(p) });
      expect(present(page, [...LIFETIME_MEMBER, ...V1_MEMBER])).toEqual([]);
      expect(region(page)!.querySelector(".ce-stage")!.textContent).toBe(sentence);
      expect(region(page)!.querySelector(".ce-person")!.textContent).toBe("Sam");
      expect(content(page)).toContain("You accepted this place");
      expect(pill(page)).toBe(label);
      if (phase === "FROZEN") expect(line(page)).toBe("Registration is closed and the entries are frozen.");
      page.close();
    });
  }

  it("a cancelled lifetime competition keeps its cancelled label and offers nothing", async () => {
    const world = captain(newWorld());
    world.registration = lifetimeState("CLOSED");
    const page = await memberPage(world, { view: lifetimeView({ state: "CANCELLED_WITHOUT_CHAMPION", registration: null }), ready: (p) => !!region(p) });
    expect(pill(page)).toBe("Cancelled");
    expect(present(page, [...LIFETIME_MEMBER, ...V1_MEMBER])).toEqual([]);
    page.close();
  });

  it("a failed or malformed state read grants neither flow's controls, says so, and Try again asks again", async () => {
    const replies: Array<[string, () => any]> = [
      ["a 500", () => ({ status: 500, json: { error: "boom" } })], ["a 404", () => ({ status: 404, json: { error: "That competition could not be found." } })],
      ["a 503", () => ({ status: 503, json: { error: "unavailable" } })], ["a malformed record", () => ({ status: 200, json: { registrationState: { competitionId: CID, flow: "V1", phase: "OPEN", frozenAt: null } } })],
      ["another competition's record", () => ({ status: 200, json: { registrationState: { competitionId: OTHER_CID, flow: "V1", phase: null, frozenAt: null } } })],
      ["no body", () => ({ status: 200 })], ["a dropped request", () => Promise.reject(new Error("offline"))],
    ];
    for (const [label, reply] of replies) {
      const world = captain(newWorld());
      world.read.registration = reply;
      const page = await memberPage(world, { view: competitionView({ v1Teams: true }), ready: (p) => !!p.$("#team-options-unavailable") });
      expect(present(page, [...V1_MEMBER, ...LIFETIME_MEMBER]), label).toEqual([]);
      expect(region(page), label).toBeNull();
      expect(content(page), label).toContain("Teams and fixtures for this competition could not be loaded, so none are shown.");
      delete world.read.registration;
      world.registration = V1_STATE;
      page.click(page.$("#btn-retry-state"));
      await page.settle(() => !!page.$("#btn-create-team"), `${label}: after Try again`);
      page.close();
    }
  });

  it("a pending state read offers nothing of either flow, and one that never answers is given up on", async () => {
    const held = defer<any>();
    const world = captain(newWorld());
    world.read.registration = () => held.promise;
    world.base = memberBase({ view: competitionView({ v1Teams: true }) });
    const page = openMemberPage({ auth: signedIn(PAT), transport: transportOf(world), search: `?c=${CODE}` });
    await page.settle(() => stateReads(page) === 1, "the state read");
    await page.idle(80);
    expect(present(page, [...V1_MEMBER, ...LIFETIME_MEMBER, "#btn-register"])).toEqual([]);
    expect(region(page)).toBeNull();
    held.resolve({ status: 200, json: { registrationState: { competitionId: CID, flow: "V1", phase: null, frozenAt: null } } });
    await page.settle(() => !!page.$("#btn-create-team"), "V1 once confirmed");
    page.close();

    const silent = captain(newWorld());
    silent.read.registration = () => never();
    silent.base = memberBase({ view: competitionView({ v1Teams: true }) });
    const slow = openMemberPage({ auth: signedIn(PAT), transport: transportOf(silent), search: `?c=${CODE}` });
    slow.run("REGISTRATION_READ_TIMEOUT_MS = 40");
    await slow.settle(() => !!slow.$("#team-options-unavailable"), "the limit");
    expect(present(slow, [...V1_MEMBER, ...LIFETIME_MEMBER])).toEqual([]);
    slow.close();
  });

  it("the state changing between rendering and submission: the server refuses, and what is offered and labelled follows the new state", async () => {
    const world = captain(newWorld(), { entry: null });
    const page = await memberPage(world, { ready: (p) => !!region(p) });
    world.write.enter = () => ({ status: 409, json: { error: "Team registration is not open for this competition." } });
    world.registration = lifetimeState("AWAITING_FREEZE");
    await press(page, page.$('[data-action="enter"]'));
    expect(region(page)!.querySelector(".ce-status")!.textContent).toBe("Team registration is not open for this competition.");
    expect(present(page, LIFETIME_MEMBER)).toEqual(['[data-action="decline-claim"]']);
    expect(pill(page)).toBe("Registration closed");
    expect(line(page)).toContain("The entries are not frozen yet.");
    page.close();
  });

  it("a stage already past the deadline offers no registration, even when the view was read just before it", async () => {
    const world = captain(newWorld(), { entry: null });
    world.registration = lifetimeState("AWAITING_FREEZE");
    const page = await memberPage(world, { view: lifetimeView({ registered: false }), ready: (p) => !!region(p) }); // the view still says registration is accepting
    expect(page.$("#btn-register")).toBeNull();
    page.close();
  });

  it("a stage found closed on refresh takes the registration button away with the entry controls", async () => {
    const world = captain(newWorld(), { entry: null });
    const page = await memberPage(world, { view: lifetimeView({ registered: false }), ready: (p) => !!region(p) });
    expect(page.$("#btn-register")).not.toBeNull();
    world.registration = lifetimeState("AWAITING_FREEZE");
    await press(page, page.$("#team-entries-refresh"));
    expect(page.$("#btn-register")).toBeNull();
    expect(present(page, ['[data-action="enter"]'])).toEqual([]);
    expect(pill(page)).toBe("Registration closed");
    page.close();
  });

  it("a later state read that fails hides every entry and roster control; a flow switched off renders the V1 journey again", async () => {
    const world = captain(newWorld());
    const page = await memberPage(world, { view: competitionView(), ready: (p) => !!region(p) });
    world.read.registration = { status: 500, json: { error: "boom" } };
    await press(page, page.$("#team-entries-refresh"));
    expect(present(page, LIFETIME_MEMBER)).toEqual([]);
    expect(region(page)!.querySelector(".ce-stage")!.textContent).toBe("The registration state could not be read, so entry and roster controls are hidden. Use Refresh.");
    delete world.read.registration;
    world.registration = V1_STATE;
    await press(page, page.$("#team-entries-refresh"));
    await page.settle(() => !!page.$("#btn-create-team"), "the V1 page");
    expect(region(page)).toBeNull();
    page.close();
  });

  it("a session change removes the previous member's content in the very turn the next is read, and discards the previous session's late answers", async () => {
    const held = defer<any>();
    const world = captain(newWorld(), { entry: "ACCEPTED" });
    world.base = memberBase({ view: lifetimeView() });
    const page = openMemberPage({ auth: signedIn(PAT), transport: transportOf(world), search: `?c=${CODE}` });
    await page.settle(() => !!region(page) && region(page)!.textContent!.includes("Lee"), "the captain's entry");
    world.read.registration = () => held.promise;
    const changing = page.startSessionChange(signedIn(LEE, "Lee"), "token-2");
    // while the next member's reads are outstanding, nothing of the previous member's is on screen
    await page.settle(() => stateReads(page) === 2, "the next member's state read");
    expect(page.text()).not.toMatch(/Los Halcones|Sam|Your team/);
    expect(present(page, [...LIFETIME_MEMBER, ...V1_MEMBER])).toEqual([]);
    held.resolve({ status: 200, json: { registrationState: { competitionId: CID, flow: "LIFETIME", phase: "OPEN", frozenAt: null } } });
    await changing;
    await page.settle(() => !!region(page), "the next member's own surface");
    await page.switchSession(SIGNED_OUT);
    await page.idle(60);
    expect(region(page)).toBeNull();
    expect(page.text()).not.toMatch(/Los Halcones|Sam|Lee/);
    page.close();
  });

  it("a session change also removes what the page itself showed — a V1 team and its members' names — before the next member's reads answer", async () => {
    const world = newWorld();
    world.registration = V1_STATE;
    const view = competitionView({
      v1Teams: true,
      extra: { myTeamMembership: { competitionTeamId: "t1" }, myTeamMemberships: [{ gamingMemberId: SAM, gamingMemberDisplayName: "Private Teammate" }] },
    });
    const page = await memberPage(world, { view });
    expect(content(page)).toContain("Private Teammate");
    const held = defer<any>();
    world.read.registration = () => held.promise;
    const changing = page.startSessionChange(signedIn(LEE, "Lee"), "token-2");
    await page.settle(() => stateReads(page) === 2, "the next member's state read");
    expect(content(page)).not.toMatch(/Private Teammate|Legacy FC|Your Team/);
    held.resolve({ status: 200, json: { registrationState: { competitionId: CID, flow: "V1", phase: null, frozenAt: null } } });
    await changing;
    page.close();
  });

  it("a late answer for a competition left behind changes nothing: not the page, not the address", async () => {
    const held = defer<any>();
    const world = captain(newWorld());
    world.read.registration = () => held.promise;
    world.base = memberBase({ view: lifetimeView(), list: [{ competitionId: CID, publicCode: CODE, name: "Pilot Cup", state: "TEAM_REGISTRATION_OPEN" }] });
    const page = openMemberPage({ auth: signedIn(PAT), transport: transportOf(world), search: `?c=${CODE}` });
    await page.settle(() => stateReads(page) === 1, "the state read");
    // the person goes back to the list while it is outstanding
    page.run("currentCompetitionId = null; currentCompetitionCode = null; clearIntentFromUrl(); renderApp();");
    await page.settle(() => content(page).includes("Competitions"), "the list");
    held.resolve({ status: 200, json: { registrationState: { competitionId: CID, flow: "LIFETIME", phase: "OPEN", frozenAt: null } } });
    await page.idle(80);
    expect(page.$("#content .competition-title")).toBeNull();
    expect(page.win.location.search).toBe("");
    page.close();
  });

  it("an unauthorized viewer is given nothing: signed out nothing is read, and a member who leads no team gets no entry or roster control", async () => {
    const world = newWorld();
    world.base = memberBase({ view: lifetimeView() });
    const out = openMemberPage({ auth: SIGNED_OUT, transport: transportOf(world), search: `?c=${CODE}` });
    await out.idle(80);
    expect(out.requests.filter((r) => r.url.includes("lifetime-"))).toEqual([]);
    out.close();
    const outsider = newWorld();
    outsider.teams = [team({ role: "MEMBER" })];
    const page = await memberPage(outsider, { auth: signedIn(LEE, "Lee"), ready: (p) => !!region(p) });
    expect(present(page, [...LIFETIME_MEMBER, ...V1_MEMBER])).toEqual([]);
    expect(content(page)).toContain("Your captain or sub-captain enters the team in a competition.");
    page.close();
  });
});

// =============================================================================================================================================
describe("the organizer page", () => {
  const TWO = () => [
    organizerEntry({ competitionTeamId: ENTRY_A, name: "Los Halcones", status: "ACCEPTED", acceptedPlayers: 5 }),
    organizerEntry({ competitionTeamId: ENTRY_B, publicCode: "ENTRYCODE_B_bbbbbbbbbbbb", name: "Los Pumas", status: "PENDING_ORGANIZER_APPROVAL", acceptedPlayers: 2, proposedPlayers: 1 }),
  ];

  it("V1: the lifecycle, the V1 freeze and the team tables as before; the section offers only switching team entries on", async () => {
    const world = newWorld();
    world.registration = V1_STATE;
    const page = await adminPage(world, { view: competitionView({ organizer: true }) });
    expect(present(page, V1_ADMIN)).toEqual(V1_ADMIN);
    expect(present(page, ENTRY_ADMIN)).toEqual(['#entries-organizer [data-action="enable"]']);
    expect(page.$("#entries-organizer #entries-list")).toBeNull();
    expect(page.$("#comp-state-pill")!.textContent).toBe("Open for team registration");
    expect(page.$("#flow-note")!.hidden).toBe(true);
    page.close();
  });

  it("lifetime, open: no V1 block, no lifetime entry in a V1 table, and every entry decision in the section", async () => {
    const world = newWorld();
    world.organizerEntries = TWO();
    const page = await adminPage(world);
    expect(present(page, V1_ADMIN)).toEqual([]);
    expect(page.$$("#table-teams tbody tr, #table-pending-teams tbody tr, #table-rejected-teams tbody tr")).toHaveLength(0);
    // with live entries the database would refuse to switch team entries off, so that is not offered
    expect(present(page, ENTRY_ADMIN)).toEqual(['#entries-organizer [data-action="approve"]', '#entries-organizer [data-action="open-reject"]']);
    expect(page.$("#comp-state-pill")!.textContent).toBe("Open for team entries");
    expect(page.visible(page.$("#capacity-badge"))).toBe(false);
    expect(page.visible(page.$("#btn-open-registration"))).toBe(false);
    expect(adminSaid(page)).toContain("Registration deadline: 2026-12-04 18:00 (America/Costa_Rica).");
    page.close();
  });

  it("lifetime, before opening: opening registration stays; the section offers only switching off", async () => {
    const world = newWorld();
    world.registration = lifetimeState("NOT_OPEN");
    const page = await adminPage(world, { view: lifetimeView({ state: "DRAFT", organizer: true, registration: null }) });
    expect(page.visible(page.$("#btn-open-registration"))).toBe(true);
    expect(present(page, V1_ADMIN)).toEqual([]);
    expect(present(page, ENTRY_ADMIN)).toEqual(['#entries-organizer [data-action="disable"]']);
    page.close();
  });

  it("past the deadline: pending entries are shown as blocking, only rejection remains; the server refuses the freeze, the entry is rejected, and the freeze leaves a read-only summary", async () => {
    const world = newWorld();
    world.organizerEntries = TWO();
    world.registration = lifetimeState("AWAITING_FREEZE");
    const page = await adminPage(world);
    expect(page.$("#comp-state-pill")!.textContent).toBe("Registration closed");
    expect(page.$("#entries-organizer .ce-blockers")!.textContent).toBe("1 entry has no decision yet and blocks the freeze: Los Pumas.");
    expect(present(page, ENTRY_ADMIN)).toEqual(['#entries-organizer [data-action="open-reject"]', '#entries-organizer [data-action="freeze"]']);
    expect(page.$$('#entries-organizer [data-action="open-reject"]')).toHaveLength(1);
    expect([...page.$$("#entries-organizer .ce-counts")].map((c: Element) => c.textContent)).toEqual([
      "Players who accepted their place: 5 · Unanswered roster proposals, now lapsed: 0", "Players who accepted their place: 2 · Unanswered roster proposals, now lapsed: 1",
    ]);

    world.write.freeze = () => ({ status: 409, json: { error: "Decide every pending entry before freezing the entries." } });
    page.click(page.$('#entries-organizer [data-action="freeze"]'));
    await press(page, page.$('#entries-organizer [data-action="confirm-freeze"]'));
    expect(page.$("#entries-organizer .ce-status")!.textContent).toBe("Decide every pending entry before freezing the entries.");
    expect(page.$("#entries-organizer .ce-frozen")).toBeNull();

    world.after["decide-entry"] = () => { world.organizerEntries = [TWO()[0]]; };
    page.click(page.$('#entries-organizer [data-action="open-reject"]'));
    page.setValue(page.$("#reason-ENTRYCODE_B_bbbbbbbbbbbb"), "INCOMPLETE_ENTRY");
    await press(page, page.$('#entries-organizer [data-action="confirm-decision"]'));
    expect(page.$("#entries-organizer .ce-blockers")).toBeNull();

    delete world.write.freeze;
    page.click(page.$('#entries-organizer [data-action="freeze"]'));
    await press(page, page.$('#entries-organizer [data-action="confirm-freeze"]'));
    expect(present(page, [...ENTRY_ADMIN, ...V1_ADMIN])).toEqual([]);
    expect(page.$("#entries-organizer .ce-frozen")!.textContent).toBe("Registration is frozen (2026-12-05 00:01 UTC). Recorded: 2 entries and 10 accepted players.");
    expect(page.$("#comp-state-pill")!.textContent).toBe("Entries frozen");
    page.close();
  });

  it("a closed or frozen competition with no entry listed offers no switch either", async () => {
    for (const phase of ["CLOSED", "FROZEN"]) {
      const world = newWorld();
      world.registration = lifetimeState(phase);
      const page = await adminPage(world);
      expect(present(page, ENTRY_ADMIN), phase).toEqual([]);
      page.close();
    }
  });

  it("past the deadline with no entry at all, switching team entries off is still offered", async () => {
    const world = newWorld();
    world.registration = lifetimeState("AWAITING_FREEZE");
    const page = await adminPage(world);
    expect(present(page, ENTRY_ADMIN)).toEqual(['#entries-organizer [data-action="freeze"]', '#entries-organizer [data-action="disable"]']);
    page.close();
  });

  it("frozen on load: the summary from what the server holds, and no decision, switch or freeze control", async () => {
    const world = newWorld();
    world.organizerEntries = [TWO()[0], organizerEntry({ competitionTeamId: ENTRY_B, publicCode: "ENTRYCODE_B_bbbbbbbbbbbb", name: "Los Pumas", status: "ACCEPTED", acceptedPlayers: 6 })];
    world.registration = lifetimeState("FROZEN");
    const page = await adminPage(world);
    expect(present(page, [...ENTRY_ADMIN, ...V1_ADMIN, "#entries-organizer select", "#entries-organizer textarea"])).toEqual([]);
    expect(page.$("#entries-organizer .ce-frozen")!.textContent).toBe("Registration is frozen (2026-12-05 00:01 UTC). Recorded: 2 entries and 11 accepted players.");
    expect(page.$$("#entries-organizer .ce-organizer-entry")).toHaveLength(2);
    expect(page.visible(page.$('#entries-organizer [data-action="refresh"]'))).toBe(true);
    page.close();
  });

  it("closed (cancelled): the entries are listed with no control", async () => {
    const world = newWorld();
    world.organizerEntries = TWO();
    world.registration = lifetimeState("CLOSED");
    const page = await adminPage(world, { view: lifetimeView({ state: "CANCELLED_WITHOUT_CHAMPION", organizer: true, registration: null }) });
    expect(present(page, [...ENTRY_ADMIN, ...V1_ADMIN])).toEqual([]);
    expect(page.$("#comp-state-pill")!.textContent).toBe("Cancelled");
    expect(adminSaid(page)).toContain("This competition takes no changes to its entries.");
    page.close();
  });

  it("the deadline passing while the page is open: the server refuses the approval, and approval is withdrawn from the screen", async () => {
    const world = newWorld();
    world.organizerEntries = TWO();
    const page = await adminPage(world);
    world.write["decide-entry"] = () => ({ status: 409, json: { error: "Team registration is not open for this competition." } });
    world.registration = lifetimeState("AWAITING_FREEZE");
    await press(page, page.$('#entries-organizer [data-action="approve"]'));
    expect(page.$("#entries-organizer .ce-status")!.textContent).toBe("Team registration is not open for this competition.");
    expect(page.$('#entries-organizer [data-action="approve"]')).toBeNull();
    expect(page.$("#comp-state-pill")!.textContent).toBe("Registration closed");
    page.close();
  });

  it("a failed or malformed state read: no V1 block, no section, and a plain note; a later failure hides both flows' controls", async () => {
    for (const [label, reply] of [
      ["a 500", { status: 500, json: { error: "boom" } }], ["a malformed record", { status: 200, json: { registrationState: { competitionId: CID, flow: "LIFETIME", phase: "SOON", frozenAt: null } } }],
    ] as const) {
      const world = newWorld();
      world.organizerEntries = TWO();
      world.read.registration = reply;
      const page = await adminPage(world, { section: false });
      expect(present(page, [...V1_ADMIN, ...ENTRY_ADMIN]), label).toEqual([]);
      expect(page.$("#entries-organizer"), label).toBeNull();
      expect(page.$("#flow-note")!.textContent, label).toContain("could not be read");
      expect(page.visible(page.$("#flow-note")), label).toBe(true);
      page.close();
    }
    const world = newWorld();
    world.organizerEntries = TWO();
    const page = await adminPage(world);
    world.read.registration = { status: 503, json: { error: "unavailable" } };
    await press(page, page.$("#entries-refresh"));
    expect(present(page, [...V1_ADMIN, ...ENTRY_ADMIN])).toEqual([]);
    expect(page.visible(page.$("#flow-note"))).toBe(true);
    page.close();
  });

  it("a refresh in which every read fails leaves the records but no control of either flow — on both pages", async () => {
    const down = { status: 503, json: { error: "unavailable" } };
    const organizer = newWorld();
    organizer.organizerEntries = TWO();
    const admin = await adminPage(organizer);
    organizer.read.organizerEntries = down;
    organizer.read.registration = down;
    await press(admin, admin.$("#entries-refresh"));
    expect(admin.$("#entries-organizer .ce-status")!.textContent).toBe("Could not refresh. What is shown may be out of date.");
    expect(adminSaid(admin)).toContain("Los Pumas");
    expect(present(admin, [...ENTRY_ADMIN, ...V1_ADMIN])).toEqual([]);
    expect(admin.visible(admin.$("#flow-note"))).toBe(true);
    admin.close();

    const world = captain(newWorld());
    const page = await memberPage(world, { view: competitionView(), ready: (p) => !!region(p) });
    expect(present(page, LIFETIME_MEMBER).length).toBeGreaterThan(0);
    for (const name of ["offers", "teams", "ledEntries", "claims", "registration"]) world.read[name] = down;
    await press(page, page.$("#team-entries-refresh"));
    expect(region(page)!.querySelector(".ce-status")!.textContent).toBe("Could not refresh. What is shown may be out of date.");
    expect(present(page, [...LIFETIME_MEMBER, ...V1_MEMBER])).toEqual([]);
    page.close();
  });

  /** Two competitions run by the same organizer, each with its own held state answer. */
  function twoCompetitions(answers: Record<string, () => unknown>): EntriesTransport {
    const entries = [CID, OTHER_CID].map((id, i) => ({ competitionId: id, name: i === 0 ? "Pilot Cup" : "Second Cup", state: "TEAM_REGISTRATION_OPEN", access: "ORGANIZER" }));
    const view = (id: string, name: string) => {
      const v = lifetimeView({ organizer: true });
      v.view.competition.competitionId = id;
      v.view.competition.name = name;
      return v;
    };
    return (r) => {
      if (r.url === `${API}/administration`) return { status: 200, json: { competitions: entries, operations: {} } };
      for (const e of entries) {
        if (r.url === `${API}/${e.competitionId}`) return { status: 200, json: view(e.competitionId, e.name) };
        if (r.url === STATE_READ(e.competitionId)) return answers[e.competitionId]() as never;
        if (r.url === `${API}/${e.competitionId}/lifetime-entries`) return { status: 200, json: { entries: [] } };
      }
      return { status: 404, json: { error: "unexpected request" } };
    };
  }

  it("a late answer for a competition left behind is discarded", async () => {
    const held = defer<any>();
    const stateOf = (id: string, flow: string) => ({ status: 200, json: { registrationState: { competitionId: id, flow, phase: flow === "V1" ? null : "OPEN", frozenAt: null } } });
    const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: twoCompetitions({ [CID]: () => held.promise, [OTHER_CID]: () => stateOf(OTHER_CID, "V1") }) });
    await page.settle(() => page.$$("#comp-select option").length === 2, "the list");
    page.$("#comp-select").value = CID;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => stateReads(page) === 1, "the first state read");
    page.$("#comp-select").value = OTHER_CID;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => page.$("#comp-title")!.textContent === "Second Cup" && page.visible(page.$("#competition-detail")), "the second competition");
    held.resolve(stateOf(CID, "LIFETIME"));
    await page.idle(100);
    expect(page.$("#comp-title")!.textContent).toBe("Second Cup");
    expect(present(page, ["#table-teams"])).toEqual(["#table-teams"]); // the second competition's V1 page, untouched
    page.close();
  });

  it("another member signing in never sees the previous organizer's loaded competition, and a late answer for it is discarded", async () => {
    const held = defer<any>();
    const world = newWorld();
    world.organizerEntries = TWO();
    world.registration = V1_STATE;
    const view = competitionView({ v1Teams: true, organizer: true });
    const base = adminBase({ view });
    world.base = (r) => (r.url === `${API}/administration` && r.token() === "token-2"
      ? { status: 200, json: { competitions: [{ competitionId: OTHER_CID, name: "Other Cup", state: "TEAM_REGISTRATION_OPEN", access: "ORGANIZER" }], operations: {} } }
      : base(r));
    const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
    await page.settle(() => page.$$("#comp-select option").length > 0, "the list");
    page.$("#comp-select").value = CID;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => page.text().includes("Legacy FC"), "the V1 teams");
    world.read.registration = () => held.promise;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => stateReads(page) === 2, "a reload under way");
    await page.switchSession(signedIn(PAT, "Pat"), "token-2");
    await page.settle(() => page.$("#comp-select option")?.textContent?.startsWith("Other Cup") === true, "the next member's list");
    held.resolve({ status: 200, json: { registrationState: { competitionId: CID, flow: "V1", phase: null, frozenAt: null } } });
    await page.idle(100);
    expect(page.visible(page.$("#competition-detail"))).toBe(false);
    expect(page.doc.body.textContent).not.toMatch(/Legacy FC|Pilot Cup/);
    page.close();
  });

  it("a token refresh for the same organizer brings the entries section back, from fresh answers", async () => {
    const world = newWorld();
    world.organizerEntries = TWO();
    const page = await adminPage(world);
    const reads = stateReads(page);
    world.registration = lifetimeState("AWAITING_FREEZE");
    await page.switchSession(signedIn(ORG, "Olivia"), "token-refreshed");
    await page.settle(() => !!page.$('#entries-organizer [data-action="freeze"]'), "the section again, at the new stage");
    expect(stateReads(page)).toBeGreaterThan(reads);
    expect(page.$("#comp-state-pill")!.textContent).toBe("Registration closed");
    expect(page.$('#entries-organizer [data-action="approve"]')).toBeNull();
    expect(page.visible(page.$("#competition-detail"))).toBe(true);
    page.close();
  });

  it("a token refresh asks nothing more about a detail that is not on screen, and past registration it asks again and keeps the V1 view", async () => {
    const world = Object.assign(newWorld(), { registration: V1_STATE });
    const past = await adminPage(world, { view: competitionView({ state: "PUBLISHED", organizer: true }), section: false });
    await past.idle(80);
    const reads = stateReads(past);
    await past.switchSession(signedIn(ORG, "Olivia"), "token-refreshed");
    await past.settle(() => stateReads(past) > reads, "the state read again");
    await past.idle(80);
    expect(past.visible(past.$("#table-teams"))).toBe(true);
    expect(past.$("#entries-organizer")).toBeNull();
    past.close();

    const other = newWorld();
    other.organizerEntries = TWO();
    const hidden = await adminPage(other);
    hidden.run("document.getElementById('competition-detail').style.display = 'none';");
    const count = () => hidden.requests.filter((r) => /\/lifetime-(entries|entry-flow)$/.test(r.url)).length;
    const was = count();
    await hidden.switchSession(signedIn(ORG, "Olivia"), "token-refreshed");
    await hidden.idle(120);
    expect(count()).toBe(was);
    expect(hidden.$("#entries-organizer")).toBeNull();
    hidden.close();
  });

  it("an answer to the page's own action that arrives after another member signed in, or another competition was loaded, is discarded", async () => {
    for (const [action, press1, status, state] of [
      ["open registration", async (page: EntriesPage) => { page.click(page.$("#btn-open-registration")); }, "#msg-registration", "DRAFT"],
      ["cancel", async (page: EntriesPage) => { page.click(page.$("#btn-open-cancel")); page.setValue(page.$("#cancel-reason"), "Rain"); page.click(page.$("#btn-cancel-confirm")); }, "#cancel-status", "DRAFT"],
      ["freeze", async (page: EntriesPage) => { page.click(page.$("#btn-close-registration")); page.click(page.$("#btn-freeze-confirm")); }, "#freeze-status", "TEAM_REGISTRATION_OPEN"],
    ] as const) {
      for (const reply of [{ status: 200, json: {} }, { status: 409, json: { error: "Refused for the previous member.", code: "PENDING_PROPOSALS" } }]) {
        const held = defer<any>();
        const world = newWorld();
        world.registration = V1_STATE;
        const base = adminBase({ view: competitionView({ state, organizer: true }) });
        world.base = (r) => (r.method === "POST" && /\/(open-team-registration|cancel|close-team-registration)$/.test(r.url) ? held.promise
          : r.url === `${API}/administration` && r.token() === "token-2" ? { status: 200, json: { competitions: [{ competitionId: OTHER_CID, name: "Other Cup", state: "DRAFT", access: "ORGANIZER" }], operations: {} } }
          : base(r));
        const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
        await page.settle(() => page.$$("#comp-select option").length > 0, "the list");
        page.$("#comp-select").value = CID;
        page.click(page.$("#btn-load-competition"));
        await page.settle(() => page.visible(page.$("#competition-detail")), "the detail");
        await press1(page);
        await page.settle(() => page.requests.some((r) => r.method === "POST"), `${action}: the request`);
        await page.switchSession(signedIn(PAT, "Pat"), "token-2");
        await page.settle(() => page.$("#comp-select option")?.textContent?.startsWith("Other Cup") === true, "the next member's list");
        const reads = page.requests.length;
        held.resolve(reply);
        await page.idle(80);
        expect(page.$(status)!.textContent, `${action} ${reply.status}`).toBe("");
        expect(page.requests.length, `${action} ${reply.status}: nothing read for it`).toBe(reads);
        page.close();
      }
    }
  });

  it("a creation answered after another member signed in says nothing to them", async () => {
    const held = defer<any>();
    const world = newWorld();
    const listed = (r: { token: () => string | null }) => ({ status: 200, json: { competitions: [], operations: { createCompetition: r.token() !== "token-2" } } });
    world.base = (r) => (r.url === `${API}/administration` ? listed(r) : r.url === API && r.method === "POST" ? held.promise : { status: 404, json: { error: "unexpected request" } });
    const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
    await page.settle(() => page.visible(page.$("#create-section")), "the creation form");
    page.setValue(page.$("#c-name"), "Rain Cup");
    page.click(page.$("#btn-create-competition"));
    await page.settle(() => page.requests.some((r) => r.method === "POST"), "the request");
    await page.switchSession(signedIn(PAT, "Pat"), "token-2");
    held.resolve({ status: 201, json: {} });
    await page.idle(80);
    expect(page.$("#msg-competition")!.textContent).toBe("");
    page.close();
  });

  it("an authorization event still waiting when the organizer signs out cannot use up what signing back in restores", async () => {
    const held = defer<any>();
    let hold = false;
    const world = newWorld();
    world.registration = V1_STATE;
    const base = adminBase({ view: competitionView({ v1Teams: true, organizer: true }) });
    world.base = (r) => (hold && r.url === `${API}/administration` ? (hold = false, held.promise.then(() => base(r))) : base(r));
    const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
    await page.settle(() => page.$$("#comp-select option").length > 0, "the list");
    page.$("#comp-select").value = CID;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => page.text().includes("Legacy FC"), "the detail");
    hold = true;
    const refreshing = page.startSessionChange(signedIn(ORG, "Olivia"), "token-1"); // its list read is held
    await page.settle(() => !hold, "the held list read");
    await page.startSessionChange(SIGNED_OUT);
    held.resolve(null);
    await refreshing;
    await page.switchSession(signedIn(ORG, "Olivia"));
    await page.settle(() => page.visible(page.$("#competition-detail")) && page.text().includes("Legacy FC"), "the competition again");
    page.close();
  });

  it("signing out empties the loaded competition; the same organizer signing back in is shown it again, read afresh", async () => {
    const world = newWorld();
    world.registration = V1_STATE;
    const page = await adminPage(world, { view: competitionView({ v1Teams: true, organizer: true }), section: false });
    await page.switchSession(SIGNED_OUT);
    await page.idle(60);
    expect(page.doc.body.textContent).not.toMatch(/Legacy FC/);
    const reads = stateReads(page);
    await page.switchSession(signedIn(ORG, "Olivia"));
    await page.settle(() => page.visible(page.$("#competition-detail")) && page.text().includes("Legacy FC"), "the competition again");
    expect(stateReads(page)).toBeGreaterThan(reads);
    expect(page.$("#comp-select").value).toBe(CID);
    page.close();
  });

  it("a caller the server does not recognise as the organizer gets no section and no entry, whatever the state says", async () => {
    const world = newWorld();
    world.organizerEntries = TWO();
    world.read.organizerEntries = { status: 404, json: { error: "That competition could not be found." } };
    const page = await adminPage(world, { section: false });
    await page.idle(80);
    expect(page.$("#entries-organizer")).toBeNull();
    expect(page.doc.body.textContent).not.toMatch(/Los Pumas/);
    page.close();
  });
});

// =============================================================================================================================================
// Past registration (the CFM-017 correction): a competition's lifecycle state selects no flow. Only the server's answer for the addressed competition does.
// =============================================================================================================================================

const PAST_TEAMS = [
  { competitionTeamId: "t1", name: "Legacy FC", captainDisplayName: "Pat", publicCode: "t1-code-aaaaaaaaaaaaaa", captainGamingMemberId: PAT },
  { competitionTeamId: "t2", name: "Other FC", captainDisplayName: "Sam", publicCode: "t2-code-bbbbbbbbbbbbbb", captainGamingMemberId: SAM },
];
const pastFixture = (competitionFixtureId: string, state: string) =>
  ({ competitionFixtureId, fixtureRole: "SEMIFINAL_1", state, scheduledAt: "2026-12-10T18:00:00Z", teamACompetitionTeamId: "t1", teamBCompetitionTeamId: "t2" });
const PAST_REGISTRATION = { ...REGISTRATION_OPEN, deadlinePassed: true, acceptingNewWrites: false, frozen: true };

/** A captain's view of a competition past registration, with everything the V1 journey can put on a member's page. */
const pastMemberView = (state: string) => competitionView({ state, extra: {
  teams: PAST_TEAMS, myTeamMembership: { competitionTeamId: "t1" }, myTeamMemberships: [{ gamingMemberId: PAT, gamingMemberDisplayName: "Pat" }],
  fixtures: [
    { fixture: pastFixture("fx-1", "SCHEDULED"), score: null, finalization: null, myRoster: null, myDisputableFacts: null },
    { fixture: pastFixture("fx-2", "CHECKIN_OPEN"), score: { teamAScore: 1, teamBScore: 0, competitionFixtureEvidenceId: "ev-1" }, finalization: null, myRoster: [PAT], myDisputableFacts: null },
  ],
  myPersistentRecords: [{ competitionFixtureId: "fx-1", appeared: true, goals: 1, assists: 0 }],
  myScorekeeperFixtureIds: ["fx-2"], planAmendment: { organizer: false, captain: true }, registration: PAST_REGISTRATION,
} });
/** The organizer's view of the same: V1 teams, a fixture, and the signal under which the plan change and the draw are asked for. */
const pastAdminView = (state: string) => competitionView({ state, organizer: true, extra: {
  teams: PAST_TEAMS, fixtures: [{ fixture: pastFixture("fx-1", "SCHEDULED"), score: null, finalization: null }], planAmendment: { organizer: true, captain: false }, registration: PAST_REGISTRATION,
} });

const V1_PAST_MEMBER = ["#scorekeeper-card", "#plan-change-card", ".my-team-name", "#invite-link", "[id^=pending-list-]", ".fixture-card", ".roster-submit", "#records-list", ...V1_MEMBER];
const V1_PAST_ADMIN = [...V1_ADMIN, "#v1-fixtures", ".fixture-block", ".btn-load-detail", "#capacity-badge", "#plan-change-section", "#draw-section", "#schedule-section"];
/** The reads only a V1 surface makes. */
const V1_READS = /\/(plan-amendment|draw|schedule-proposal|join-requests)(\?|$)/;
const v1Reads = (requests: Array<{ url: string }>) => requests.filter((r) => V1_READS.test(r.url)).map((r) => r.url);

const V1_ANSWER = { status: 200, json: { registrationState: { competitionId: CID, flow: "V1", phase: null, frozenAt: null } } };
const NO_ANSWER: Array<[string, () => any]> = [
  ["a 500", () => ({ status: 500, json: { error: "boom" } })], ["a 503", () => ({ status: 503, json: { error: "unavailable" } })],
  ["a 404", () => ({ status: 404, json: { error: "That competition could not be found." } })],
  ["a malformed record", () => ({ status: 200, json: { registrationState: { competitionId: CID, flow: "V1", phase: "OPEN", frozenAt: null } } })],
  ["another competition's record", () => ({ status: 200, json: { registrationState: { competitionId: OTHER_CID, flow: "V1", phase: null, frozenAt: null } } })],
  ["a dropped request", () => Promise.reject(new Error("offline"))], ["no answer in time", () => never()],
];

/**
 * Whatever of `selectors` is EVER on screen from now on, however briefly: every change to the document is looked at, so "never appeared" is a statement about the whole run
 * and not only about where it ended.
 */
function watch(page: EntriesPage, selectors: string[]) {
  const seen = new Set<string>();
  const look = () => { for (const s of present(page, selectors)) seen.add(s); };
  const observer = new (page.win as any).MutationObserver(look);
  observer.observe(page.doc.documentElement, { subtree: true, childList: true, attributes: true });
  look();
  return () => { look(); return [...seen].sort(); };
}

function openPastMember(world: World, state: string) {
  const base = memberBase({ view: pastMemberView(state) });
  world.base = (r) => (/\/teams\/t1\/join-requests$/.test(r.url) ? { status: 200, json: { joinRequests: [] } } : base(r));
  return openMemberPage({ auth: signedIn(PAT), transport: transportOf(world), search: `?c=${CODE}` });
}
/** The organizer page with the competition chosen and not yet loaded, so a test can watch from before anything of it is drawn. */
async function openPastAdmin(world: World, state: string) {
  world.base = adminBase({ view: pastAdminView(state) });
  const page = openAdminPage({ auth: signedIn(ORG, "Olivia"), transport: transportOf(world) });
  await page.settle(() => page.$$("#comp-select option").length > 0, "the competition list");
  page.$("#comp-select").value = CID;
  return page;
}
const adminPill = (page: EntriesPage) => page.$("#comp-state-pill")?.textContent ?? "";
/** Not only unseen: nothing of V1 is written into the blocks the page keeps hidden. */
const v1Filled = (page: EntriesPage) => page.$$("#fixtures-list > *, #table-teams tbody tr, #table-pending-teams tbody tr, #table-rejected-teams tbody tr").length;
const note = (page: EntriesPage) => (page.visible(page.$("#flow-note")) ? page.$("#flow-note").textContent : "");

describe("past registration, the member page", () => {
  const V1_JOURNEY = ["#scorekeeper-card", ".my-team-name", "#invite-link", "[id^=pending-list-]", ".fixture-card", ".roster-submit", "#records-list"];

  it("a delayed read: nothing of V1 is shown or asked for while it is out; an explicit V1 answer then renders the existing journey", async () => {
    for (const state of PAST) {
      const held = defer<any>();
      const world = newWorld();
      world.read.registration = () => held.promise;
      const page = openPastMember(world, state);
      const shown = watch(page, V1_PAST_MEMBER);
      await page.settle(() => stateReads(page) === 1, `${state}: the state read`);
      await page.idle(80);
      expect(shown(), state).toEqual([]);
      expect(v1Reads(page.requests), state).toEqual([]);
      held.resolve(V1_ANSWER);
      await page.settle(() => !!page.$("#records-list"), `${state}: V1`);
      await page.idle(60);
      expect(present(page, V1_JOURNEY), state).toEqual(V1_JOURNEY);
      expect(page.$$(".fixture-card button").map((b) => b.textContent), state).toContain("Check In");
      expect(line(page), state).toBe("Registration is closed and the teams are locked.");
      expect(page.requests.some((r) => r.url === `${API}/${CID}/plan-amendment`), `${state}: the plan change is asked for`).toBe(true);
      expect(region(page), state).toBeNull();
      page.close();
    }
  }, 30000);

  it("a failed read: a plain note with Try again, and nothing of V1 — no plan change, team, fixture or record — while the scorekeeping action stays", async () => {
    for (const state of PAST) {
      for (const [label, reply] of NO_ANSWER) {
        const world = captain(newWorld());
        world.read.registration = reply;
        const page = openPastMember(world, state);
        page.run("REGISTRATION_READ_TIMEOUT_MS = 40");
        const shown = watch(page, [...V1_PAST_MEMBER.filter((s) => s !== "#scorekeeper-card"), ...LIFETIME_MEMBER]);
        await page.settle(() => !!page.$("#team-options-unavailable"), `${state}, ${label}`);
        await page.idle(60);
        expect(shown(), `${state}, ${label}`).toEqual([]);
        expect(region(page), `${state}, ${label}`).toBeNull();
        expect(v1Reads(page.requests), `${state}, ${label}`).toEqual([]);
        expect(content(page), label).toContain("Teams and fixtures for this competition could not be loaded, so none are shown.");
        expect(line(page), `${state}, ${label}: no V1 wording`).toBe("Registration closed on 2026-12-04 18:00 (America/Costa_Rica).");
        expect(usable(page, ["#scorekeeper-action"]), `${state}, ${label}`).toEqual(["#scorekeeper-action"]);
        expect(page.$("#scorekeeper-action")!.getAttribute("href"), label).toBe(`/competitions-admin.html?c=${CODE}`);
        page.close();
      }
    }
    const world = newWorld();
    world.read.registration = NO_ANSWER[0][1];
    const page = openPastMember(world, "PUBLISHED");
    await page.settle(() => !!page.$("#btn-retry-state"), "the note");
    delete world.read.registration;
    world.registration = V1_STATE;
    page.click(page.$("#btn-retry-state"));
    await page.settle(() => !!page.$(".fixture-card"), "the V1 journey after Try again");
    page.close();
  }, 60000);

  it("the server says lifetime and frozen: the read-only lifetime summary, and nothing of V1 at any moment", async () => {
    for (const state of PAST) {
      const world = captain(newWorld());
      world.registration = lifetimeState("FROZEN");
      const page = openPastMember(world, state);
      // UG-CR-GATE-CFM-027: the scorekeeping entry is the appointment's own contract, not V1's: an invite-only pilot holds fixtures once its organizer opens its matches, so a member the
      // server says is appointed is offered it under a lifetime answer too (and nothing else of the V1 journey).
      const shown = watch(page, [...V1_PAST_MEMBER.filter((s) => s !== "#scorekeeper-card"), ...LIFETIME_MEMBER, "#btn-register"]);
      await page.settle(() => (region(page)?.textContent ?? "").includes("The entries are frozen and can no longer change."), `${state}: the frozen surface`);
      await page.idle(60);
      expect(shown(), state).toEqual([]);
      expect(usable(page, ["#scorekeeper-action"]), state).toEqual(["#scorekeeper-action"]);
      expect(region(page)!.textContent, state).toContain("Los Halcones");
      // A pilot whose final has been played says so; its stage label ends with it.
      expect(pill(page), state).toBe(state === "COMPLETE" ? "Complete" : "Entries frozen");
      expect(line(page), state).toBe("Registration is closed and the entries are frozen.");
      expect(v1Reads(page.requests), state).toEqual([]);
      page.close();
    }
  }, 30000);
});

describe("past registration, the organizer page", () => {
  it("a delayed read: nothing of V1 is shown or asked for while it is out; an explicit V1 answer then renders the existing organizer view", async () => {
    for (const state of PAST) {
      const held = defer<any>();
      const world = newWorld();
      world.read.registration = () => held.promise;
      const page = await openPastAdmin(world, state);
      const shown = watch(page, V1_PAST_ADMIN);
      page.click(page.$("#btn-load-competition"));
      await page.settle(() => stateReads(page) === 1, `${state}: the state read`);
      await page.idle(80);
      expect(shown(), state).toEqual([]);
      expect(v1Reads(page.requests), state).toEqual([]);
      held.resolve(V1_ANSWER);
      await page.settle(() => !!page.$(".fixture-block"), `${state}: V1`);
      await page.idle(60);
      expect(present(page, ["#table-teams", "#v1-fixtures", ".btn-load-detail", "#lifecycle-rail"]), state).toEqual(["#table-teams", "#v1-fixtures", ".btn-load-detail", "#lifecycle-rail"]);
      expect(page.$$("#table-teams tbody tr").length, state).toBe(2);
      // The plan change and the draw are asked for under the same terms as before: a ready-to-publish competition only.
      expect(page.requests.some((r) => r.url === `${API}/${CID}/draw`), state).toBe(state === "READY_TO_PUBLISH");
      expect(page.requests.some((r) => r.url === `${API}/${CID}/plan-amendment`), state).toBe(state === "READY_TO_PUBLISH");
      page.close();
    }
  }, 30000);

  it("a failed read: the note, no section, and nothing of V1 — no table, fixture, plan change or draw", async () => {
    for (const state of PAST) {
      for (const [label, reply] of NO_ANSWER) {
        const world = newWorld();
        world.read.registration = reply;
        const page = await openPastAdmin(world, state);
        page.run("REGISTRATION_READ_TIMEOUT_MS = 40");
        const shown = watch(page, [...V1_PAST_ADMIN, ...ENTRY_ADMIN]);
        page.click(page.$("#btn-load-competition"));
        await page.settle(() => note(page) !== "", `${state}, ${label}`);
        await page.idle(60);
        expect(shown(), `${state}, ${label}`).toEqual([]);
        expect(note(page), label).toBe("The registration state of this competition could not be read, so no team, entry or fixture controls are offered. Load it again.");
        expect(page.$("#entries-organizer"), `${state}, ${label}`).toBeNull();
        expect(v1Filled(page), `${state}, ${label}`).toBe(0);
        expect(v1Reads(page.requests), `${state}, ${label}`).toEqual([]);
        page.close();
      }
    }
  }, 60000);

  it("the server says lifetime and frozen: the read-only summary in the entries section, and nothing of V1 at any moment", async () => {
    for (const state of PAST) {
      const world = newWorld();
      world.registration = lifetimeState("FROZEN");
      world.organizerEntries = [organizerEntry({ status: "ACCEPTED", acceptedPlayers: 5 })];
      const page = await openPastAdmin(world, state);
      const shown = watch(page, [...V1_PAST_ADMIN, ...ENTRY_ADMIN]);
      page.click(page.$("#btn-load-competition"));
      await page.settle(() => !!page.$("#entries-organizer .ce-frozen"), `${state}: the summary`);
      await page.idle(60);
      expect(shown(), state).toEqual([]);
      expect(page.$("#entries-organizer .ce-frozen").textContent, state).toContain("Recorded: 1 entry and 5 accepted players.");
      // A pilot whose final has been played says so; its stage label ends with it.
      expect(adminPill(page), state).toBe(state === "COMPLETE" ? "Complete" : "Entries frozen");
      expect(v1Filled(page), state).toBe(0);
      expect(v1Reads(page.requests), state).toEqual([]);
      // A token refresh rebuilds the same read-only summary: the state is read again whatever the competition's lifecycle says.
      const reads = stateReads(page);
      await page.switchSession(signedIn(ORG, "Olivia"), "token-refreshed");
      await page.settle(() => stateReads(page) > reads && !!page.$("#entries-organizer .ce-frozen"), `${state}: rebuilt`);
      await page.idle(60);
      expect(shown(), `${state}, after the refresh`).toEqual([]);
      page.close();
    }
  }, 30000);

  it("a token refresh asks again past registration: a failing read takes the V1 view away, and a good one brings it back", async () => {
    for (const state of PAST) {
      const world = newWorld();
      world.registration = V1_STATE;
      const page = await openPastAdmin(world, state);
      page.click(page.$("#btn-load-competition"));
      await page.settle(() => !!page.$(".fixture-block"), `${state}: V1`);
      await page.idle(60);
      world.read.registration = NO_ANSWER[0][1];
      await page.switchSession(signedIn(ORG, "Olivia"), "token-2");
      await page.settle(() => note(page) !== "", `${state}: the note`);
      await page.idle(60);
      expect(present(page, V1_PAST_ADMIN), state).toEqual([]);
      expect(v1Filled(page), state).toBe(0);
      delete world.read.registration;
      await page.switchSession(signedIn(ORG, "Olivia"), "token-3");
      await page.settle(() => !!page.$(".fixture-block"), `${state}: back`);
      expect(present(page, ["#table-teams", "#v1-fixtures"]), state).toEqual(["#table-teams", "#v1-fixtures"]);
      page.close();
    }
  }, 30000);

  it("a later explicit V1 answer — here from Refresh in the frozen section — opens the V1 view, the plan change and the draw with it", async () => {
    const world = newWorld();
    world.registration = lifetimeState("FROZEN");
    const page = await openPastAdmin(world, "READY_TO_PUBLISH");
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => !!page.$("#entries-organizer .ce-frozen"), "the summary");
    await page.idle(60);
    expect(v1Reads(page.requests)).toEqual([]);
    world.registration = V1_STATE;
    page.click(page.$("#entries-refresh"));
    await page.settle(() => !!page.$(".fixture-block"), "the V1 view");
    await page.idle(80);
    expect(present(page, ["#table-teams", "#v1-fixtures", ".fixture-block"])).toEqual(["#table-teams", "#v1-fixtures", ".fixture-block"]);
    expect(page.requests.some((r) => r.url === `${API}/${CID}/plan-amendment`)).toBe(true);
    expect(page.requests.some((r) => r.url === `${API}/${CID}/draw`)).toBe(true);
    page.close();
  });

  it("a draw and a schedule the server holds are neither asked for nor built without an explicit V1 answer, and go when a later read fails", async () => {
    const held = defer<ScheduleReply>();
    let answer: () => ScheduleReply | Promise<ScheduleReply> = () => held.promise;
    const page = await openScheduleAdmin({ registration: () => answer() });
    page.$("#comp-select").value = CID;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => page.requests.some((r) => r.url.endsWith("/lifetime-entry-flow")), "the state read");
    await page.idle(80);
    expect(page.$("#draw-section")).toBeNull();
    expect(page.$("#schedule-section")).toBeNull();
    expect(v1Reads(page.requests)).toEqual([]);
    held.resolve(V1_ANSWER);
    await page.settle(() => !!page.$("#draw-section") && !!page.$("#schedule-section"), "the draw and the schedule");
    answer = NO_ANSWER[0][1];
    await page.fireAuthChange();
    await page.settle(() => page.visible(page.$("#flow-note")), "the note");
    await page.idle(120);
    expect(page.$("#draw-section")).toBeNull();
    expect(page.$("#schedule-section")).toBeNull();
    answer = () => V1_ANSWER;
    await page.fireAuthChange();
    await page.settle(() => !!page.$("#draw-section") && !!page.$("#schedule-section"), "the draw and the schedule again");
    page.close();

    const frozen = await openScheduleAdmin({ registration: () => ({ status: 200, json: { registrationState: { competitionId: CID, flow: "LIFETIME", phase: "FROZEN", frozenAt: FROZEN_AT } } }) });
    frozen.$("#comp-select").value = CID;
    frozen.click(frozen.$("#btn-load-competition"));
    await frozen.settle(() => frozen.visible(frozen.$("#competition-detail")), "the detail");
    await frozen.idle(120);
    expect(frozen.$("#draw-section")).toBeNull();
    expect(frozen.$("#schedule-section")).toBeNull();
    expect(v1Reads(frozen.requests)).toEqual([]);
    frozen.close();
  }, 30000);
});

// =============================================================================================================================================
// The scorekeeper view (CFM-017A) answers to its own contract: the appointment the server confirms for this session and this competition. The registration state neither
// opens nor closes it. A lifetime competition can hold no fixture to appoint anyone to: the database refuses one.
// =============================================================================================================================================

describe("the scorekeeper view of the organizer page", () => {
  const SCORER = `${API}/${CID}/scorekeeper-administration`;
  const EVIDENCE = `${API}/fixtures/fx-1/evidence`;
  const NOT_APPOINTED = "You are not currently appointed to score any fixture in this competition.";
  const appointed = { competition: { competitionId: CID, name: "Pilot Cup", state: "PUBLISHED" }, teams: PAST_TEAMS, fixtures: [pastFixture("fx-1", "CHECKIN_OPEN")] };
  const detail = { fixture: {}, teamARoster: null, teamBRoster: null, checkIns: [], evidence: null, shootout: null, disputes: [], eligibleMembers: [], displayNames: {} };
  const base = (evidence: () => any = () => ({ status: 201, json: {} })) => (r: { url: string; method: string }) => (r.url.startsWith(`${API}/resolve`) ? { status: 200, json: { competitionId: CID } }
    : r.url === SCORER ? { status: 200, json: appointed } : r.url === `${API}/fixtures/fx-1/admin-detail` ? { status: 200, json: detail }
      : r.url === EVIDENCE && r.method === "POST" ? evidence() : { status: 404, json: { error: NOT_APPOINTED } });
  const openScorer = (world: World, who = SAM) => openAdminPage({ auth: signedIn(who, "Sam"), transport: transportOf(world), search: `?c=${CODE}` });
  const gate = (page: EntriesPage) => (page.visible(page.$("#admin-gate")) ? page.$("#admin-gate").textContent : "");
  const SCORING = [".btn-load-detail", "#scorekeeper-note", "#v1-fixtures"];

  /** Opens the assigned fixture and submits a score; answers with what the page then says. */
  async function submitScore(page: EntriesPage) {
    page.click(page.$(".btn-load-detail"));
    await page.settle(() => !!page.$(".btn-submit-evidence"), "the fixture detail");
    page.setValue(page.$(".ev-score-a"), "2");
    page.setValue(page.$(".ev-score-b"), "1");
    page.click(page.$(".btn-submit-evidence"));
    await page.settle(() => page.$(".ev-msg")!.textContent !== "", "the answer");
    return page.$(".ev-msg")!.textContent;
  }

  it("an assigned scorekeeper with a registration-state read that fails or never answers still has the fixture and can submit its score", async () => {
    for (const [label, reply] of NO_ANSWER) {
      const world = newWorld();
      world.read.registration = reply;
      world.base = base();
      const page = openScorer(world);
      page.run("REGISTRATION_READ_TIMEOUT_MS = 40");
      await page.settle(() => !!page.$(".fixture-block"), `${label}: the fixture`);
      await page.idle(80);
      expect(usable(page, SCORING), label).toEqual(SCORING);
      expect(gate(page), label).toBe("");
      expect(page.visible(page.$("#organizer-only")), label).toBe(false);
      expect(await submitScore(page), label).toBe("Evidence submitted.");
      const sent = page.requests.filter((r) => r.method === "POST");
      expect(sent.map((r) => [r.url, r.token()]), label).toEqual([[EVIDENCE, "token-1"]]);
      expect(sent[0].json(), label).toMatchObject({ teamAScore: 2, teamBScore: 1 });
      // The view does not wait for a read it does not depend on: it never asks.
      expect(stateReads(page), label).toBe(0);
      page.close();
    }
  }, 60000);

  it("the server stays the judge: a refused submission is shown as refused, and a member it has not appointed is given nothing", async () => {
    const world = newWorld();
    world.read.registration = NO_ANSWER[0][1];
    world.base = base(() => ({ status: 403, json: { error: "Only the appointed scorekeeper may submit evidence." } }));
    const page = openScorer(world);
    await page.settle(() => !!page.$(".fixture-block"), "the fixture");
    expect(await submitScore(page)).toBe("Only the appointed scorekeeper may submit evidence.");
    page.close();

    const other = newWorld();
    other.base = (r) => (r.url === SCORER ? { status: 404, json: { error: NOT_APPOINTED } } : base()(r));
    const refused = openScorer(other, LEE);
    await refused.settle(() => gate(refused) !== "", "the refusal");
    await refused.idle(60);
    expect(gate(refused)).toBe(NOT_APPOINTED);
    expect(refused.$(".fixture-block")).toBeNull();
    expect(refused.visible(refused.$("#competition-detail"))).toBe(false);
    refused.close();
  });

  it("two sign-in events close together: whatever the older load is waiting for, its late answer neither closes nor replaces the newer one", async () => {
    const stale = { status: 200, json: { ...appointed, competition: { ...appointed.competition, name: "Stale Cup" } } };
    const cases: Array<[string, "resolve" | "appointment", () => any]> = [
      ["a late failed resolve", "resolve", () => ({ status: 500, json: { error: "x" } })], ["a late dropped resolve", "resolve", () => Promise.reject(new Error("offline"))],
      ["a late refusal", "appointment", () => ({ status: 500, json: { error: "x" } })], ["a late dropped read", "appointment", () => Promise.reject(new Error("offline"))],
      ["a late older answer", "appointment", () => stale],
    ];
    for (const [label, step, late] of cases) {
      const first = defer<any>();
      let reads = 0;
      const world = newWorld();
      world.base = (r) => (((step === "resolve" && r.url.startsWith(`${API}/resolve`)) || (step === "appointment" && r.url === SCORER)) && ++reads === 1 ? first.promise : base()(r));
      const page = openScorer(world);
      await page.settle(() => reads === 1, `${label}: the first load is out`);
      await page.switchSession(signedIn(SAM, "Sam"), "token-refreshed");
      await page.settle(() => !!page.$(".fixture-block"), `${label}: the newer load is drawn`);
      first.resolve(late());
      await page.idle(80);
      expect(page.visible(page.$("#competition-detail")), label).toBe(true);
      expect(page.$("#comp-title")!.textContent, label).toBe("Pilot Cup");
      expect(page.$$(".fixture-block").length, label).toBe(1);
      expect(gate(page), label).toBe("");
      page.close();
    }
  }, 30000);

  it("an appointment answer that arrives after another member signed in is discarded", async () => {
    const held = defer<any>();
    const world = newWorld();
    world.base = (r) => (r.url === SCORER ? held.promise : base()(r));
    const page = openScorer(world);
    await page.settle(() => page.requests.some((r) => r.url === SCORER), "the appointment read");
    const shown = watch(page, [".fixture-block"]);
    world.base = (r) => (r.url.startsWith(`${API}/resolve`) ? { status: 200, json: { competitionId: CID } } : { status: 404, json: { error: "x" } });
    await page.switchSession(signedIn(LEE, "Lee"), "token-lee");
    await page.settle(() => gate(page) !== "", "the second member is not appointed");
    held.resolve({ status: 200, json: appointed });
    await page.idle(100);
    expect(shown()).toEqual([]);
    expect(gate(page)).toBe(NOT_APPOINTED);
    page.close();
  });
});

// =============================================================================================================================================
// Asking again about the competition on screen (CFM-017A): in the same turn nothing the previous answer offered can be used, only the new answer brings anything back, a
// failure brings back nothing, and an older answer counts for nothing.
// =============================================================================================================================================

const answer = (flow: "V1" | "LIFETIME", phase: string | null = null) => ({ status: 200, json: { registrationState: { competitionId: CID, flow, phase, frozenAt: phase === "FROZEN" ? FROZEN_AT : null } } });
const UNREADABLE = { status: 500, json: { error: "boom" } };
/** Holds every state read from now on until the answer is given. */
function holdState(world: World) {
  const held = defer<any>();
  world.read.registration = () => held.promise;
  return held;
}
async function askedAgain(page: EntriesPage, before: number) {
  await page.settle(() => stateReads(page) > before, "asked again");
  await page.idle(40);
}
async function idleAgain(page: EntriesPage) {
  await page.idle(40);
  await page.settle(() => !page.$("[aria-busy]"), "idle");
  await page.idle(60);
}

describe("asking again about the same competition, the member page", () => {
  const V1_OPEN = ["#btn-create-team", "#new-team-name", "#teams-list button"];
  const CAPTAIN_ACTIONS = [".roster-submit", ".fixture-card button", "[id^=pending-list-] button", "#btn-copy-invite"];
  const checking = (page: EntriesPage) => (page.visible(page.$("#flow-checking")) ? page.$("#flow-checking")!.textContent : "");

  it("V1: nothing of V1 can be used while the answer is pending; V1 brings it back, a failure or lifetime does not", async () => {
    for (const [label, reply, restored] of [["V1", answer("V1"), V1_OPEN], ["a failure", UNREADABLE, []], ["lifetime, frozen", answer("LIFETIME", "FROZEN"), []]] as const) {
      const world = newWorld();
      world.registration = V1_STATE;
      const page = await memberPage(world, { view: competitionView({ v1Teams: true }) });
      expect(usable(page, V1_OPEN), label).toEqual(V1_OPEN);
      const held = holdState(world);
      const before = stateReads(page);
      const changing = page.startSessionChange(signedIn(PAT), "token-2");
      expect(usable(page, V1_OPEN), `${label}: in the same turn as the event`).toEqual([]);
      await askedAgain(page, before);
      expect(usable(page, V1_OPEN), `${label}: while pending`).toEqual([]);
      expect(checking(page), label).toBe("Updating this page…");
      held.resolve(reply);
      await changing;
      await idleAgain(page);
      expect(usable(page, V1_OPEN), label).toEqual(restored);
      expect(checking(page), label).toBe("");
      page.close();
    }
  }, 30000);

  it("V1: the member's own action asks again too, and the previous controls wait for that answer", async () => {
    const world = newWorld();
    world.registration = V1_STATE;
    const view = competitionView({ v1Teams: true });
    const page = await memberPage(world, { view });
    const base = memberBase({ view });
    world.base = (r) => (r.method === "POST" && r.url === `${API}/${CID}/join-requests` ? { status: 201, json: {} } : base(r));
    const held = holdState(world);
    const before = stateReads(page);
    page.click(page.$("#teams-list button"));
    await askedAgain(page, before);
    expect(usable(page, V1_OPEN)).toEqual([]);
    held.resolve(answer("V1"));
    await page.settle(() => usable(page, V1_OPEN).length === V1_OPEN.length, "V1 again");
    page.close();
  });

  it("a captain past registration: roster, check-in, dispute, invitation and join decisions wait as well — the scorekeeping action does not", async () => {
    const world = newWorld();
    world.registration = V1_STATE;
    const base = memberBase({ view: pastMemberView("PUBLISHED") });
    world.base = (r) => (/\/teams\/t1\/join-requests$/.test(r.url) ? { status: 200, json: { joinRequests: [{ competitionJoinRequestId: "jr-1", requestingGamingMemberDisplayName: "Newcomer" }] } } : base(r));
    const page = openMemberPage({ auth: signedIn(PAT), transport: transportOf(world), search: `?c=${CODE}` });
    await page.settle(() => !!page.$("[id^=pending-list-] button"), "the captain's journey");
    await page.idle(60);
    expect(usable(page, CAPTAIN_ACTIONS)).toEqual(CAPTAIN_ACTIONS);
    const held = holdState(world);
    const before = stateReads(page);
    const changing = page.startSessionChange(signedIn(PAT), "token-2");
    await askedAgain(page, before);
    expect(usable(page, CAPTAIN_ACTIONS)).toEqual([]);
    expect(usable(page, ["#scorekeeper-action"])).toEqual(["#scorekeeper-action"]);
    held.resolve(answer("V1"));
    await changing;
    await page.settle(() => usable(page, CAPTAIN_ACTIONS).length === CAPTAIN_ACTIONS.length, "the journey again");
    page.close();
  });

  const OPEN_ACTIONS = ["#btn-register", '[data-action="enter"]', '[data-action="accept-claim"]', '[data-action="decline-claim"]'];

  it("lifetime, open to frozen: nothing, the registration card included, can be used while pending, and then only the frozen summary", async () => {
    for (const kind of ["a token refresh", "the section's Refresh"]) {
      const world = captain(newWorld(), { entry: null });
      const page = await memberPage(world, { view: lifetimeView({ registered: false }), ready: (p) => !!region(p) });
      expect(usable(page, OPEN_ACTIONS), kind).toEqual(OPEN_ACTIONS);
      const held = holdState(world);
      const before = stateReads(page);
      let changing: Promise<void> | null = null;
      if (kind === "a token refresh") changing = page.startSessionChange(signedIn(PAT), "token-2");
      else page.click(page.$("#team-entries-refresh"));
      await askedAgain(page, before);
      expect(usable(page, ["#btn-register", ...LIFETIME_MEMBER]), `${kind}: while pending`).toEqual([]);
      held.resolve(answer("LIFETIME", "FROZEN"));
      if (changing) await changing;
      await page.settle(() => (region(page)?.textContent ?? "").includes("The entries are frozen and can no longer change."), `${kind}: frozen`);
      await idleAgain(page);
      expect(usable(page, ["#btn-register", ...LIFETIME_MEMBER, ...V1_MEMBER]), kind).toEqual([]);
      expect(pill(page), kind).toBe("Entries frozen");
      page.close();
    }
  }, 30000);

  it("lifetime: a failed re-read keeps the registration card unavailable, and a later answer that permits it brings it back with what was ticked", async () => {
    const world = captain(newWorld(), { entry: null });
    const page = await memberPage(world, { view: lifetimeView({ registered: false }), ready: (p) => !!region(p) });
    (page.$("#reg-adult") as HTMLInputElement).checked = true;
    world.read.registration = UNREADABLE;
    await press(page, page.$("#team-entries-refresh"));
    expect(usable(page, ["#btn-register", ...LIFETIME_MEMBER])).toEqual([]);
    delete world.read.registration;
    await press(page, page.$("#team-entries-refresh"));
    expect(usable(page, ["#btn-register"])).toEqual(["#btn-register"]);
    expect((page.$("#reg-adult") as HTMLInputElement).checked).toBe(true);
    page.close();
  });
});

describe("asking again about the same competition, the organizer page", () => {
  /** A V1 competition with open registration: accepted teams, one pending proposal to decide and the V1 freeze. */
  const v1View = () => competitionView({ organizer: true, extra: {
    teams: PAST_TEAMS, pendingTeamProposals: [{ competitionTeamId: "p1", name: "Los Pumas", captainDisplayName: "Sam", publicCode: "p1-code-aaaaaaaaaaaaaa", captainGamingMemberId: SAM }],
  } });
  const V1_ACTIONS = ["#btn-close-registration", "#table-teams button", "#table-pending-teams button", "#capacity-badge"];
  const FAILURE = "The registration state of this competition could not be read, so no team, entry or fixture controls are offered. Load it again.";
  const CHECKING = "Checking this competition's registration state…";
  const entries = () => [
    organizerEntry({ competitionTeamId: ENTRY_A, name: "Los Halcones", status: "ACCEPTED", acceptedPlayers: 5 }),
    organizerEntry({ competitionTeamId: ENTRY_B, publicCode: "ENTRYCODE_B_bbbbbbbbbbbb", name: "Los Pumas", status: "PENDING_ORGANIZER_APPROVAL", acceptedPlayers: 2, proposedPlayers: 1 }),
  ];
  async function v1Page() {
    const world = newWorld();
    world.registration = V1_STATE;
    const page = await adminPage(world, { view: v1View(), section: false });
    const base = world.base;
    world.base = (r) => (r.method === "POST" && r.url === `${API}/teams/p1/decide` ? { status: 200, json: {} } : base(r));
    expect(usable(page, V1_ACTIONS)).toEqual(V1_ACTIONS);
    return { world, page };
  }

  it("V1, a token refresh: nothing can be used and the page says it is checking; V1 brings it back as it was, the typed reason included", async () => {
    const { world, page } = await v1Page();
    page.click(page.$(".reject-open-btn"));
    page.setValue(page.$(".reject-reason-input"), "Late entry");
    const held = holdState(world);
    const before = stateReads(page);
    const changing = page.startSessionChange(signedIn(ORG, "Olivia"), "token-2");
    await askedAgain(page, before);
    expect(usable(page, [...V1_ACTIONS, ".reject-confirm-btn"])).toEqual([]);
    expect(note(page)).toBe(CHECKING);
    held.resolve(answer("V1"));
    await changing;
    await idleAgain(page);
    expect(usable(page, ["#btn-close-registration", ".reject-confirm-btn", "#capacity-badge"])).toEqual(["#btn-close-registration", ".reject-confirm-btn", "#capacity-badge"]);
    expect((page.$(".reject-reason-input") as HTMLTextAreaElement).value).toBe("Late entry");
    expect(note(page)).toBe("");
    page.close();
  });

  it("V1: the controls go in the same turn as the sign-in event, before anything is read again", async () => {
    const { world, page } = await v1Page();
    const base = world.base;
    const list = defer<null>();
    world.base = (r) => (r.url === `${API}/administration` ? list.promise.then(() => base(r)) : base(r));
    const before = stateReads(page);
    const changing = page.startSessionChange(signedIn(ORG, "Olivia"), "token-2");
    expect(usable(page, V1_ACTIONS)).toEqual([]);
    expect(note(page)).toBe(CHECKING);
    await page.idle(60);
    expect(stateReads(page), "the list is still being read").toBe(before);
    expect(usable(page, V1_ACTIONS)).toEqual([]);
    list.resolve(null);
    await changing;
    await page.settle(() => usable(page, V1_ACTIONS).length === V1_ACTIONS.length, "V1 again");
    page.close();
  });

  const PATHS: Array<[string, (page: EntriesPage) => void]> = [
    ["a token refresh", (page) => { void page.startSessionChange(signedIn(ORG, "Olivia"), "token-2"); }],
    ["loading it again", (page) => { page.click(page.$("#btn-load-competition")); }],
    ["the reload after the organizer's own decision", (page) => { page.click(page.$("#table-pending-teams button")); }],
  ];
  it("V1: however it is asked again, nothing is usable while pending; V1 restores it and a failure restores nothing", async () => {
    for (const [path, ask] of PATHS) {
      for (const [outcome, reply, restored] of [["V1", answer("V1"), V1_ACTIONS], ["a failure", UNREADABLE, []]] as const) {
        const { world, page } = await v1Page();
        const held = holdState(world);
        const before = stateReads(page);
        ask(page);
        await askedAgain(page, before);
        expect(usable(page, V1_ACTIONS), `${path}, ${outcome}: while pending`).toEqual([]);
        held.resolve(reply);
        await page.settle(() => note(page) !== CHECKING, `${path}, ${outcome}: answered`);
        await idleAgain(page);
        expect(usable(page, V1_ACTIONS), `${path}, ${outcome}`).toEqual(restored);
        expect(note(page), `${path}, ${outcome}`).toBe(outcome === "V1" ? "" : FAILURE);
        page.close();
      }
    }
  }, 60000);

  it("V1: the Team entries section's own Refresh takes the V1 controls off while it asks, and brings them back", async () => {
    const world = newWorld();
    world.registration = V1_STATE;
    const page = await adminPage(world, { view: competitionView({ organizer: true }) });
    const BOTH = ["#btn-close-registration", '#entries-organizer [data-action="enable"]'];
    expect(usable(page, BOTH)).toEqual(BOTH);
    const held = holdState(world);
    const before = stateReads(page);
    page.click(page.$("#entries-refresh"));
    await askedAgain(page, before);
    expect(usable(page, BOTH)).toEqual([]);
    held.resolve(answer("V1"));
    await idleAgain(page);
    expect(usable(page, BOTH)).toEqual(BOTH);
    page.close();
  });

  it("lifetime, open to frozen: no decision, switch or freeze while pending, then only the read-only summary", async () => {
    for (const kind of ["a token refresh", "the section's Refresh"]) {
      const world = newWorld();
      world.organizerEntries = entries();
      const page = await adminPage(world);
      expect(usable(page, ENTRY_ADMIN).length, kind).toBeGreaterThan(0);
      const held = holdState(world);
      const before = stateReads(page);
      let changing: Promise<void> | null = null;
      if (kind === "a token refresh") changing = page.startSessionChange(signedIn(ORG, "Olivia"), "token-2");
      else page.click(page.$("#entries-refresh"));
      await askedAgain(page, before);
      expect(usable(page, [...ENTRY_ADMIN, ...V1_ACTIONS]), `${kind}: while pending`).toEqual([]);
      held.resolve(answer("LIFETIME", "FROZEN"));
      if (changing) await changing;
      await page.settle(() => !!page.$("#entries-organizer .ce-frozen"), `${kind}: frozen`);
      await idleAgain(page);
      expect(usable(page, [...ENTRY_ADMIN, ...V1_ACTIONS]), kind).toEqual([]);
      expect(adminPill(page), kind).toBe("Entries frozen");
      page.close();
    }
  }, 30000);

  it("an older answer that arrives after a newer one changes nothing", async () => {
    const { world, page } = await v1Page();
    const older = defer<any>();
    let reads = 0;
    world.read.registration = () => (++reads === 1 ? older.promise : answer("LIFETIME", "FROZEN"));
    const first = page.startSessionChange(signedIn(ORG, "Olivia"), "token-2");
    await page.settle(() => reads === 1, "the first question");
    await page.switchSession(signedIn(ORG, "Olivia"), "token-3");
    await page.settle(() => !!page.$("#entries-organizer .ce-frozen"), "the newer answer");
    older.resolve(answer("V1"));
    await first;
    await idleAgain(page);
    expect(usable(page, V1_ACTIONS)).toEqual([]);
    expect(adminPill(page)).toBe("Entries frozen");
    expect(page.$("#entries-organizer .ce-frozen")).not.toBeNull();
    page.close();
  });

  it("a reload whose competition cannot be read keeps the controls off, and loading it again brings them back", async () => {
    const { world, page } = await v1Page();
    const base = world.base;
    world.base = (r) => (r.url === `${API}/${CID}` ? UNREADABLE : base(r));
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => page.$("#msg-load")!.textContent === "boom", "the failed reload");
    await idleAgain(page);
    expect(usable(page, V1_ACTIONS)).toEqual([]);
    expect(note(page)).toBe(FAILURE);
    world.base = base;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => usable(page, V1_ACTIONS).length === V1_ACTIONS.length, "V1 again");
    expect(note(page)).toBe("");
    page.close();
  });

  it("a token refresh that finds the competition no longer organized leaves nothing usable", async () => {
    const { world, page } = await v1Page();
    const base = world.base;
    world.base = (r) => (r.url === `${API}/administration`
      ? { status: 200, json: { competitions: [{ competitionId: OTHER_CID, name: "Other Cup", state: "DRAFT", access: "ORGANIZER" }], operations: {} } } : base(r));
    await page.switchSession(signedIn(ORG, "Olivia"), "token-2");
    await idleAgain(page);
    expect(usable(page, V1_ACTIONS)).toEqual([]);
    expect(note(page)).not.toBe(CHECKING);
    page.close();
  });

  it("an older sign-in event that finishes late asks again over what a newer one built: the plan change, draw and schedule go until its answer, and typed edits return", async () => {
    const heldList = defer<null>();
    const heldState = defer<ScheduleReply>();
    let holdList = false;
    let reply: () => ScheduleReply | Promise<ScheduleReply> = () => answer("V1");
    const server = scheduleTransport({ registration: () => reply(), planning: () => ({ status: 200, json: planningBody() }), amendment: () => ({ status: 200, json: statusBody({ amendment: null }) }) });
    const page = openAmendAdminPage({ auth: SIGNED_IN, transport: (r) => (holdList && r.url === ADMIN_SOURCE ? ((holdList = false), heldList.promise.then(() => server(r))) : server(r)) });
    await page.settle(() => page.$$("#comp-select option").length > 0, "the list");
    page.$("#comp-select").value = CID;
    page.click(page.$("#btn-load-competition"));
    const built = () => ["#plan-change-section", "#draw-section", "#schedule-section"].map((s) => !!page.$(s));
    await page.settle(() => built().every(Boolean) && !!page.$("#plan-change-venue-name"), "all three");
    page.setValue(page.$("#plan-change-venue-name"), "Typed but unsent");
    holdList = true;
    const older = page.fireAuthChange();
    await page.settle(() => !holdList, "the older event's list read is held");
    await page.fireAuthChange();
    await page.settle(() => built().every(Boolean), "the newer event rebuilt them");
    await page.idle(60);
    reply = () => heldState.promise;
    heldList.resolve(null);
    await page.idle(120);
    expect(built()).toEqual([false, false, false]);
    heldState.resolve(answer("V1"));
    await older;
    await page.settle(() => built().every(Boolean) && page.$("#plan-change-venue-name")?.value === "Typed but unsent", "all back, with the typed edit");
    page.close();
  });

  it("the plan change, the draw and the schedule are not rebuilt from the previous answer while the next one is pending", async () => {
    const held = defer<ScheduleReply>();
    let reply: () => ScheduleReply | Promise<ScheduleReply> = () => answer("V1");
    const page = await openScheduleAdmin({ registration: () => reply() });
    page.$("#comp-select").value = CID;
    page.click(page.$("#btn-load-competition"));
    await page.settle(() => !!page.$("#draw-section") && !!page.$("#schedule-section"), "the draw and the schedule");
    await page.idle(60);
    const asked = () => page.requests.filter((r) => /\/(draw|plan-amendment|schedule-proposal)$/.test(r.url)).length;
    const before = asked();
    reply = () => held.promise;
    void page.fireAuthChange();
    await page.idle(120);
    expect(page.$("#draw-section")).toBeNull();
    expect(page.$("#schedule-section")).toBeNull();
    expect(asked()).toBe(before);
    held.resolve(answer("V1"));
    await page.settle(() => !!page.$("#draw-section") && !!page.$("#schedule-section"), "both again");
    expect(asked()).toBeGreaterThan(before);
    page.close();
  });
});

// =============================================================================================================================================
// The section's own Refresh (CFM-017C follow-up): in the turn it is pressed every registration write is hidden and the stage reads as being checked, on the section and
// on the page around it. Only a Refresh whose every read behind those writes succeeded brings any of them back. The records, and actions that do not depend on the
// registration, stay.
// =============================================================================================================================================

describe("the team entries section's own Refresh", () => {
  const PENDING_PILL = "Checking registration…";
  const PENDING = "Checking the registration state…";
  const UNKNOWN_PILL = "Registration not refreshed";
  const UNKNOWN_LINE = "The registration could not be re-read. Use Refresh.";
  const NOT_REFRESHED = "Could not refresh. What is shown may be out of date.";
  const STALE_NOTE = "Registration controls stay hidden until a Refresh succeeds.";
  const FLOW_PENDING = "Checking this competition's registration state…";
  const FLOW_FAILED = "The registration state of this competition could not be read, so no team, entry or fixture controls are offered. Load it again.";
  const DOWN = { status: 503, json: { error: "unavailable" } };
  const MEMBER_READS = ["offers", "teams", "ledEntries", "claims", "registration"];
  const ORGANIZER_READS = ["organizerEntries", "registration"];
  /** What a captain's surface still offers while the registration is withheld: nothing of it depends on the registration. */
  const INDEPENDENT = ["refresh", "toggle", "open-team", "create-team-name", "create-team"];

  /** Every form control of one surface that is on screen, by its action (or its id). */
  const onScreen = (page: EntriesPage, section: string) => page.$$(`${section} button, ${section} input, ${section} select, ${section} textarea`)
    .filter((el: Element) => page.visible(el)).map((el: Element) => el.getAttribute("data-action") ?? el.id);
  /** The words a person can read there: only what is not hidden. */
  const words = (page: EntriesPage, selector: string) => {
    const walk = (node: any): string => (node.nodeType === 3 ? node.textContent : node.nodeType === 1 && page.visible(node) ? Array.from(node.childNodes).map(walk).join(" ") : "");
    return walk(page.$(selector)).replace(/\s+/g, " ");
  };
  const stageNote = (page: EntriesPage, section: string) => page.$(`${section} .ce-stage`)?.textContent ?? null;
  const status = (page: EntriesPage, section: string) => page.$(`${section} .ce-status`)?.textContent ?? null;
  const flowNote = (page: EntriesPage) => (page.visible(page.$("#flow-note")) ? page.$("#flow-note").textContent : "");

  /** Holds the reads a Refresh makes until `give` answers them: each from the world as it then is, unless a reply is given for it. */
  function holdRefresh(world: World, names: string[]) {
    const gate = defer<Record<string, unknown>>();
    for (const name of names) world.read[name] = () => gate.promise.then((replies) => replies[name] as any);
    return {
      give(replies: Record<string, unknown>) {
        for (const name of names) delete world.read[name];
        gate.resolve({
          offers: { status: 200, json: { offers: world.offers } }, teams: { status: 200, json: { teams: world.teams } }, ledEntries: { status: 200, json: { entries: world.ledEntries } },
          claims: { status: 200, json: { claims: world.claims } }, organizerEntries: { status: 200, json: { entries: world.organizerEntries } }, ...replies,
        });
      },
    };
  }

  it("member, held then frozen: every registration write goes in the same turn, open panels included; the records stay; FROZEN shows the read-only summary", async () => {
    const world = captain(newWorld());
    world.candidates = [{ gamingMemberId: LEE, displayName: "Lee" }];
    const page = await memberPage(world, { view: competitionView(), ready: (p) => !!region(p) });
    page.click(page.$('[data-action="choose-players"]'));
    await page.settle(() => !!page.$('#team-entries input[type="checkbox"]'), "the picker");
    await idleAgain(page);
    page.click(page.$('[data-action="withdraw-entry"]'));
    expect(onScreen(page, "#team-entries")).toEqual(expect.arrayContaining(["release-claim", "propose-players", "cancel-picker", "ce-choice-0", "confirm-withdraw-entry", "keep-entry", "accept-claim", "decline-claim"]));
    expect(words(page, "#content")).toContain("Open until");
    expect(pill(page)).toBe("Open for team entries");

    const held = holdRefresh(world, MEMBER_READS);
    const before = stateReads(page);
    page.click(page.$("#team-entries-refresh"));
    const shownNow = () => [onScreen(page, "#team-entries"), pill(page), line(page), stageNote(page, "#team-entries")];
    expect(shownNow(), "in the same turn").toEqual([INDEPENDENT, PENDING_PILL, PENDING, PENDING]);
    await askedAgain(page, before);
    expect(shownNow(), "while pending").toEqual([INDEPENDENT, PENDING_PILL, PENDING, PENDING]);
    const read = words(page, "#content");
    for (const open of ["Open for team entries", "Open for team registration", "Registration is open", "Open until"]) expect(read).not.toContain(open);
    for (const record of ["Los Halcones", "The organizer's decision on the team", "Approved by the organizer", "Accepted by the player", "proposed you for this competition's roster"]) expect(read).toContain(record);

    held.give({ registration: answer("LIFETIME", "FROZEN") });
    await idleAgain(page);
    expect(shownNow()).toEqual([INDEPENDENT, "Entries frozen", "Registration is closed and the entries are frozen.", "The entries are frozen and can no longer change."]);
    expect(words(page, "#team-entries")).toContain("Accepted by the player");
    page.close();
  });

  it("member without an entry: entering and registering go in the same turn; a failed state read keeps them hidden, and a later answer brings them back", async () => {
    const world = captain(newWorld(), { entry: null });
    const page = await memberPage(world, { view: lifetimeView({ registered: false }), ready: (p) => !!region(p) });
    const WRITES = ["#btn-register", '[data-action="enter"]', '[data-action="accept-claim"]', '[data-action="decline-claim"]'];
    expect(usable(page, WRITES)).toEqual(WRITES);
    const openLine = line(page);

    const held = holdRefresh(world, MEMBER_READS);
    const before = stateReads(page);
    page.click(page.$("#team-entries-refresh"));
    expect(present(page, WRITES), "in the same turn").toEqual([]);
    expect(words(page, "#content")).not.toContain("Register for this competition first");
    await askedAgain(page, before);
    expect(present(page, WRITES), "while pending").toEqual([]);

    held.give({ registration: UNREADABLE });
    await idleAgain(page);
    expect(present(page, WRITES), "after the failure").toEqual([]);
    expect(onScreen(page, "#team-entries")).toEqual(INDEPENDENT);
    expect([pill(page), line(page), status(page, "#team-entries")]).toEqual([UNKNOWN_PILL, UNKNOWN_LINE, NOT_REFRESHED]);
    expect(stageNote(page, "#team-entries")).toBe("The registration state could not be read, so entry and roster controls are hidden. Use Refresh.");

    await press(page, page.$("#team-entries-refresh"));
    expect(usable(page, WRITES)).toEqual(WRITES);
    expect([pill(page), line(page), stageNote(page, "#team-entries")]).toEqual(["Open for team entries", openLine, null]);
    page.close();
  });

  it("member: records that could not be re-read keep every registration write hidden, even though the state answered OPEN", async () => {
    for (const failing of [["offers", "teams", "ledEntries", "claims"], ["ledEntries"], ["claims"], ["teams"]]) {
      const label = failing.join("+");
      const world = captain(newWorld());
      const page = await memberPage(world, { view: lifetimeView({ registered: false }), ready: (p) => !!region(p) });
      const WRITES = ["#btn-register", ...LIFETIME_MEMBER];
      expect(present(page, WRITES), label).toEqual(expect.arrayContaining(["#btn-register", '[data-action="withdraw-entry"]', '[data-action="accept-claim"]']));
      const held = holdRefresh(world, MEMBER_READS);
      page.click(page.$("#team-entries-refresh"));
      await page.idle(40);
      held.give({ registration: answer("LIFETIME", "OPEN"), ...Object.fromEntries(failing.map((name) => [name, DOWN])) });
      await idleAgain(page);
      expect(present(page, WRITES), label).toEqual([]);
      expect([pill(page), line(page), status(page, "#team-entries"), stageNote(page, "#team-entries")], label).toEqual([UNKNOWN_PILL, UNKNOWN_LINE, NOT_REFRESHED, STALE_NOTE]);
      // What does not depend on the registration stays usable (the form to create a team needs the team list, as it always has).
      expect(usable(page, ["#team-entries-refresh"]), label).toEqual(["#team-entries-refresh"]);
      if (failing.length > 1 || failing[0] !== "teams") expect(usable(page, ["#create-team-submit"]), label).toEqual(["#create-team-submit"]);
      await press(page, page.$("#team-entries-refresh"));
      expect(present(page, WRITES), `${label}: read again`).toEqual(expect.arrayContaining(["#btn-register", '[data-action="withdraw-entry"]', '[data-action="accept-claim"]']));
      expect(pill(page), label).toBe("Open for team entries");
      page.close();
    }
  }, 30000);

  it("member: an unchanged OPEN answer restores the labels and the controls, and a cancelled competition keeps its own label throughout", async () => {
    for (const [state, openPill] of [["TEAM_REGISTRATION_OPEN", "Open for team entries"], ["CANCELLED_WITHOUT_CHAMPION", "Cancelled"]] as const) {
      const world = captain(newWorld());
      if (state === "CANCELLED_WITHOUT_CHAMPION") world.registration = lifetimeState("CLOSED");
      const page = await memberPage(world, { view: lifetimeView({ state }), ready: (p) => !!region(p) });
      expect(pill(page)).toBe(openPill);
      const shownBefore = onScreen(page, "#team-entries");
      const held = holdRefresh(world, MEMBER_READS);
      page.click(page.$("#team-entries-refresh"));
      expect(pill(page), state).toBe(state === "CANCELLED_WITHOUT_CHAMPION" ? "Cancelled" : PENDING_PILL);
      held.give({ registration: state === "CANCELLED_WITHOUT_CHAMPION" ? answer("LIFETIME", "CLOSED") : answer("LIFETIME", "OPEN") });
      await idleAgain(page);
      expect(pill(page), state).toBe(openPill);
      expect(onScreen(page, "#team-entries"), state).toEqual(shownBefore);
      page.close();
    }
  }, 30000);

  it("member list: with no competition addressed, Refresh says nothing about registration and offers what it always did", async () => {
    const world = captain(newWorld(memberBase()));
    const page = openMemberPage({ auth: signedIn(PAT), transport: transportOf(world) });
    await page.settle(() => !!region(page), "the surface");
    await idleAgain(page);
    const shownBefore = onScreen(page, "#team-entries");
    const held = holdRefresh(world, ["offers", "teams", "ledEntries", "claims"]);
    page.click(page.$("#team-entries-refresh"));
    expect([stageNote(page, "#team-entries"), onScreen(page, "#team-entries")]).toEqual([null, shownBefore]);
    held.give({});
    await idleAgain(page);
    expect([stageNote(page, "#team-entries"), onScreen(page, "#team-entries"), status(page, "#team-entries")]).toEqual([null, shownBefore, "Up to date as the server holds it."]);
    page.close();
  });

  const TWO_ENTRIES = () => [
    organizerEntry({ competitionTeamId: ENTRY_A, name: "Los Halcones", status: "ACCEPTED", acceptedPlayers: 5 }),
    organizerEntry({ competitionTeamId: ENTRY_B, publicCode: "ENTRYCODE_B_bbbbbbbbbbbb", name: "Los Pumas", status: "PENDING_ORGANIZER_APPROVAL", acceptedPlayers: 2, proposedPlayers: 1 }),
  ];

  it("organizer, held then frozen: decisions, an open panel, the freeze and the switch go in the same turn; the entries and Cancel stay; FROZEN shows the read-only summary", async () => {
    const cases = [
      { label: "open, a reason panel open", phase: "OPEN", entries: TWO_ENTRIES(), open: '#entries-organizer [data-action="open-reject"]', before: ["confirm-decision", "keep-deciding", "open-reject"] },
      { label: "awaiting the freeze, the confirmation open", phase: "AWAITING_FREEZE", entries: TWO_ENTRIES(), open: '#entries-organizer [data-action="freeze"]', before: ["confirm-freeze", "keep-open", "open-reject"] },
      { label: "open with no entries, the switch", phase: "OPEN", entries: [], open: null, before: ["disable"] },
      { label: "awaiting the freeze, the button on screen", phase: "AWAITING_FREEZE", entries: TWO_ENTRIES(), open: null, before: ["freeze", "open-reject"] },
    ] as const;
    for (const c of cases) {
      const world = newWorld();
      world.registration = lifetimeState(c.phase);
      world.organizerEntries = [...c.entries];
      const page = await adminPage(world);
      if (c.open) page.click(page.$(c.open));
      expect(onScreen(page, "#entries-organizer"), c.label).toEqual(expect.arrayContaining(["refresh", ...c.before]));
      const held = holdRefresh(world, ORGANIZER_READS);
      const before = stateReads(page);
      page.click(page.$("#entries-refresh"));
      const shownNow = () => [onScreen(page, "#entries-organizer"), adminPill(page), flowNote(page), stageNote(page, "#entries-organizer")];
      expect(shownNow(), `${c.label}: in the same turn`).toEqual([["refresh"], PENDING_PILL, FLOW_PENDING, PENDING]);
      await askedAgain(page, before);
      expect(shownNow(), `${c.label}: while pending`).toEqual([["refresh"], PENDING_PILL, FLOW_PENDING, PENDING]);
      const read = words(page, "#competition-detail");
      for (const open of ["Open for team entries", "Registration is open", "Open for team registration"]) expect(read, c.label).not.toContain(open);
      for (const entry of c.entries) expect(read, c.label).toContain(entry.name as string);
      expect(usable(page, ["#btn-open-cancel"]), c.label).toEqual(["#btn-open-cancel"]);

      held.give({ registration: answer("LIFETIME", "FROZEN") });
      await idleAgain(page);
      expect(shownNow(), c.label).toEqual([["refresh"], "Entries frozen", "", "The entries are frozen. Nothing can change."]);
      expect(page.$("#entries-organizer .ce-frozen")!.textContent, c.label).toContain("Registration is frozen");
      page.close();
    }
  }, 30000);

  it("organizer: a Refresh that could not be completed keeps the controls hidden and says so; a later successful one brings them back", async () => {
    const cases = [
      { label: "lifetime, the state read fails", flow: "LIFETIME", replies: { registration: UNREADABLE }, note: null },
      { label: "lifetime, the entries fail", flow: "LIFETIME", replies: { organizerEntries: DOWN }, note: STALE_NOTE },
      { label: "V1, the entries fail", flow: "V1", replies: { organizerEntries: DOWN }, note: STALE_NOTE },
    ] as const;
    for (const c of cases) {
      const v1 = c.flow === "V1";
      const world = newWorld();
      if (v1) world.registration = V1_STATE; else world.organizerEntries = TWO_ENTRIES();
      const page = await adminPage(world, { view: v1 ? competitionView({ organizer: true }) : lifetimeView({ organizer: true }) });
      const writes = v1 ? ["#btn-close-registration", '#entries-organizer [data-action="enable"]'] : ['#entries-organizer [data-action="approve"]', '#entries-organizer [data-action="open-reject"]'];
      const openPill = v1 ? "Open for team registration" : "Open for team entries";
      expect([usable(page, writes), adminPill(page)], c.label).toEqual([writes, openPill]);
      const held = holdRefresh(world, ORGANIZER_READS);
      page.click(page.$("#entries-refresh"));
      expect([present(page, [...writes, ...ENTRY_ADMIN, "#btn-close-registration"]), adminPill(page)], c.label).toEqual([[], PENDING_PILL]);
      await page.idle(40);
      held.give({ registration: v1 ? answer("V1") : answer("LIFETIME", "OPEN"), ...c.replies });
      await idleAgain(page);
      expect(present(page, [...writes, ...ENTRY_ADMIN, "#btn-close-registration"]), `${c.label}: after`).toEqual([]);
      expect([adminPill(page), flowNote(page), status(page, "#entries-organizer"), stageNote(page, "#entries-organizer")], c.label).toEqual([UNKNOWN_PILL, FLOW_FAILED, NOT_REFRESHED, c.note]);
      expect(onScreen(page, "#entries-organizer"), c.label).toEqual(["refresh"]);
      expect(usable(page, ["#btn-open-cancel"]), c.label).toEqual(["#btn-open-cancel"]);

      await press(page, page.$("#entries-refresh"));
      expect([usable(page, writes), adminPill(page), flowNote(page)], `${c.label}: read again`).toEqual([writes, openPill, ""]);
      page.close();
    }
  }, 30000);

  it("organizer: an unchanged answer restores the pill and the controls as they were, and a cancelled competition keeps its own label throughout", async () => {
    for (const kind of ["lifetime", "V1", "cancelled"] as const) {
      const world = newWorld();
      if (kind === "V1") world.registration = V1_STATE; else world.organizerEntries = TWO_ENTRIES();
      if (kind === "cancelled") world.registration = lifetimeState("CLOSED");
      const view = kind === "V1" ? competitionView({ organizer: true }) : lifetimeView({ organizer: true, state: kind === "cancelled" ? "CANCELLED_WITHOUT_CHAMPION" : undefined });
      const page = await adminPage(world, { view });
      const openPill = kind === "V1" ? "Open for team registration" : kind === "cancelled" ? "Cancelled" : "Open for team entries";
      expect(adminPill(page), kind).toBe(openPill);
      const shownBefore = onScreen(page, "#entries-organizer");
      const held = holdRefresh(world, ORGANIZER_READS);
      page.click(page.$("#entries-refresh"));
      expect(adminPill(page), kind).toBe(kind === "cancelled" ? "Cancelled" : PENDING_PILL);
      held.give({ registration: kind === "V1" ? answer("V1") : answer("LIFETIME", kind === "cancelled" ? "CLOSED" : "OPEN") });
      await idleAgain(page);
      expect([adminPill(page), flowNote(page), onScreen(page, "#entries-organizer")], kind).toEqual([openPill, "", shownBefore]);
      page.close();
    }
  }, 30000);
});
