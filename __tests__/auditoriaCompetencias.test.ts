import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  API, CID, CLAIM_2, CODE, ORG, OTHER_CID, PAT, SAM, SIGNED_OUT, ledEntry, memberBase, newWorld, openAdminPage, openMemberPage, ownClaim, signedIn, transportOf,
  type EntriesPage, type EntriesTransport,
} from "./helpers/competitionEntriesPageHarness";
import { SupabaseCompetitionsRepository } from "../lib/gaming/competitions/db/supabaseCompetitionsRepository";

/**
 * Screen audit of 2026-12-30, the Competitions part: H41 (soccer in «My competitions»), H42/H61 (the sign-in window in Spanish on the
 * tournament pages), H45/H62/H51 (a button where a page asks to sign in), H46 (a filter that leaves nothing says so), H48 (the portal
 * header reaches both edges) and H66 (back to Competencias). The shipped pages and scripts run in jsdom; the server and sign-in are doubles.
 */

const read = (name: string) => readFileSync(path.join(process.cwd(), "public", name), "utf8");
const FIFA_SOURCE = read("competitionsFifa.js");
const buttonSaying = (root: any, text: string): any => Array.from(root.querySelectorAll("button") as any[]).find((b) => b.textContent === text) ?? null;

describe("the tournament pages", () => {
  it.each(["fifa-torneo.html", "poker-torneo.html"])("%s loads the language module before the sign-in one and links back to its list", (name) => {
    const html = read(name);
    const language = html.search(/<script src="\/urbanoI18n\.js(?:\?v=[A-Za-z0-9-]+)?"><\/script>/);
    expect(language).toBeGreaterThan(-1);
    expect(language).toBeLessThan(html.indexOf('<script src="/urbanoAuth.js"></script>'));
    // Poker tournaments are not listed in Competencias: that page goes back to Póker.
    const [back, words] = name === "poker-torneo.html" ? ["/poker.html", "← Póker"] : ["/competitions.html", "← Competencias"];
    expect(Array.from(new JSDOM(html).window.document.querySelectorAll("main a"), (a) => [a.getAttribute("href"), a.textContent])).toContainEqual([back, words]);
  });

  it.each(["fifa-torneo.js", "poker-torneo.js"])("%s: signed out, the button under the message opens the sign-in window and the server is asked nothing", async (script) => {
    const dom = new JSDOM('<button id="btn-signin"></button><p id="signin-status"></p><a id="account-link"></a><p id="pt-status"></p><div id="pt-root"></div>', {
      url: "https://gaming.urbanohn.com/torneo.html?codigo=ABC234", runScripts: "outside-only",
    });
    const w = dom.window as any;
    let opened = 0;
    let calls = 0;
    w.UrbanoAuth = { getAccessToken: async () => null, attachSignInButton() {}, onIdentityChange() {}, onIdentityReset() {}, openSignIn() { opened += 1; return true; } };
    w.fetch = async () => { calls += 1; return { status: 404, json: async () => ({}) }; };
    w.eval(read("triviaScreenQr.js"));
    w.eval(read("roomShare.js"));
    w.eval(read(script));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const button = buttonSaying(w.document.getElementById("pt-root"), "Iniciar sesión / Crear cuenta");
    expect(button).not.toBeNull();
    button.click();
    expect(opened).toBe(1);
    expect(calls).toBe(0);
    w.close();
  });
});

describe("a page that asks to sign in has the button right there", () => {
  it.each([
    ["the list", "", "Sign in with URBANO to view and join Competitions."],
    ["a competition's link", `?c=${CODE}`, "Sign in with URBANO to continue to this competition."],
    ["an invitation", `?c=${CODE}&t=${CODE}`, "Sign in with URBANO to continue."],
  ])("Competitions, %s", async (_label, search, message) => {
    const page = openMemberPage({ auth: SIGNED_OUT, transport: memberBase(), search });
    await page.settle(() => !!buttonSaying(page.$("#content"), "Sign in / Create account"), "the button");
    const button = buttonSaying(page.$("#content"), "Sign in / Create account");
    expect(button.parentElement.textContent).toContain(message);
    let opened = 0;
    page.win.UrbanoAuth.openSignIn = () => { opened += 1; return true; };
    page.click(button);
    expect(opened).toBe(1);
    page.close();
  });

  it("Competitions admin: under «Not signed in.», and gone once signed in", async () => {
    const page = openAdminPage({ auth: SIGNED_OUT, transport: () => ({ status: 500, json: {} }) });
    await page.settle(() => page.visible(page.$("#btn-signin-gate")), "the button");
    expect(page.$("#auth-status").textContent).toBe("Not signed in.");
    let opened = 0;
    page.win.UrbanoAuth.openSignIn = () => { opened += 1; return true; };
    page.click(page.$("#btn-signin-gate"));
    expect(opened).toBe(1);
    expect(page.requests).toEqual([]);
    await page.switchSession(signedIn(ORG, "Olivia"));
    expect(page.$("#btn-signin-gate").hidden).toBe(true);
    page.close();
  });
});

describe("«My competitions», soccer", () => {
  const list = [
    { competitionId: CID, publicCode: CODE, name: "Liga Propia", state: "TEAM_REGISTRATION_OPEN", organizerGamingMemberId: PAT },
    { competitionId: OTHER_CID, publicCode: "OtherCodeAaaaaaaaaaaaa", name: "Copa Ajena", state: "PUBLISHED", organizerGamingMemberId: ORG },
  ];

  it("lists what the member organizes, one tap to open, and says where the ones they play in are", async () => {
    const page = openMemberPage({ auth: signedIn(PAT), transport: memberBase({ list }), search: "", script: false });
    await page.settle(() => page.$$('section[data-view="torneos"] .tournament-card').length === 2, "the list");
    const mine = page.$('section[data-view="mis"]');
    expect(Array.from(mine.querySelectorAll(".competition-name") as any[]).map((n) => n.textContent)).toEqual(["Liga Propia"]);
    expect(mine.textContent).toContain("You organize it");
    expect(mine.textContent).toContain("If a soccer tournament you play in is not here, find it in Available tournaments.");
    page.click(buttonSaying(mine, "Available tournaments"));
    expect(page.$('section[data-view="torneos"]').hidden).toBe(false);
    page.click(mine.querySelector("button.tournament-card"));
    await page.settle(() => page.requests.some((r) => r.url.startsWith(`${API}/${CID}`)), "that competition asked for");
    expect(page.win.location.search).toBe(`?c=${CODE}`);
    page.close();
  });

  it("also lists the one where they hold a roster place, not the one they were only proposed for", async () => {
    const world = newWorld(memberBase({ list }));
    world.claims = [ownClaim({ competitionId: OTHER_CID, status: "ACCEPTED" }), ownClaim({ claimId: CLAIM_2 })];
    // Sam organizes neither, so only the place held puts a tournament here.
    const page = openMemberPage({ auth: signedIn(SAM, "Sam"), transport: transportOf(world), search: "" });
    const names = () => (page.$$('section[data-view="mis"] .competition-name') as any[]).map((n) => n.textContent);
    await page.settle(() => names().length > 0, "the place held");
    expect(names()).toEqual(["Copa Ajena"]);
    expect(page.$('section[data-view="mis"]').textContent).toContain("You have a roster place");
    expect(page.requests.filter((r) => r.url.endsWith("/lifetime-roster-claims"))).toHaveLength(1); // no read of its own
    page.close();
  });

  it("also lists the one a team they lead has entered", async () => {
    const world = newWorld(memberBase({ list }));
    world.ledEntries = [ledEntry()]; // entered in the first one
    const page = openMemberPage({ auth: signedIn(SAM, "Sam"), transport: transportOf(world), search: "" });
    const mine = () => page.$('section[data-view="mis"] [data-soccer-mine]');
    await page.settle(() => !!mine()?.querySelector(".competition-name"), "the entry");
    expect(mine().textContent).toContain("Liga Propia");
    expect(mine().textContent).toContain("Your team entered it");
    expect(mine().textContent).not.toContain("Copa Ajena");
    page.close();
  });

  it("also lists the one where they were accepted into a team inside the tournament, and no other", async () => {
    const joined = [list[0], { ...list[1], myTeamPlace: true }];
    const page = openMemberPage({ auth: signedIn(SAM, "Sam"), transport: memberBase({ list: joined }), search: "", script: false });
    await page.settle(() => page.$$('section[data-view="torneos"] .tournament-card').length === 2, "the list");
    const mine = page.$('section[data-view="mis"]');
    expect(Array.from(mine.querySelectorAll(".competition-name") as any[]).map((n) => n.textContent)).toEqual(["Copa Ajena"]);
    expect(mine.textContent).toContain("You are on a team");
    expect(read("competitionsI18n.es.js")).toContain('"You are on a team": "Estás en un equipo"');
    page.close();
  });

  it("that flag comes from team places, written only on acceptance: the requests, waiting or turned down, are not read", async () => {
    const asked: unknown[] = [];
    const repository = new SupabaseCompetitionsRepository("http://127.0.0.1:1", "synthetic");
    (repository as any).client = {
      from: (table: string) => ({ select: (columns: string) => ({ eq: async (column: string, value: string) => {
        asked.push([table, columns, column, value]);
        return { data: [{ competition_id: CID }], error: null };
      } }) }),
    };
    expect(await repository.listCompetitionIdsWithTeamMembership(SAM)).toEqual([CID]);
    expect(asked).toEqual([["competition_team_memberships", "competition_id", "gaming_member_id", SAM]]);
  });

  it("names the competition a roster proposal is for, and opens it", async () => {
    const world = newWorld(memberBase());
    world.claims = [ownClaim()];
    const page = openMemberPage({ auth: signedIn(PAT), transport: transportOf(world), search: "" });
    await page.settle(() => !!page.$('button[data-action="open-competition"]'), "the proposal");
    const open = page.$('button[data-action="open-competition"]');
    expect(open.textContent).toBe("Open Pilot Cup");
    page.click(open);
    await page.settle(() => !!page.$("#my-roster-proposals"), "that competition's own surface");
    page.close();
  });
});

describe("a filter that leaves no tournament says so", () => {
  const soccer = { competitionId: CID, publicCode: CODE, name: "Liga", state: "PUBLISHED" };
  const fifa = { code: "XYZ789", name: "Copa FIFA", playerLimit: 8, registeredCount: 1, organizerName: "Olivia" };

  async function openList(list: unknown[], fifaOpen: unknown[]): Promise<EntriesPage> {
    const base = memberBase({ list });
    const transport: EntriesTransport = (r) => (r.url === "/api/gaming/fifa/tournaments"
      ? { status: 200, json: { organized: [], joined: [], requested: [], open: fifaOpen } }
      : base(r));
    const page = openMemberPage({ auth: signedIn(PAT), transport, search: "", script: false });
    await page.settle(() => !!page.$("[data-fifa-open]"), "the list");
    return page;
  }
  /** The FIFA script runs after the page's content exists, as its tag does on the real page. */
  async function readFifa(page: EntriesPage) {
    page.win.eval(FIFA_SOURCE);
    await page.settle(() => !!page.$("[data-fifa-open][data-read]"), "the FIFA cards");
  }
  const choose = (page: EntriesPage, filter: string) => page.click(page.$(`[data-filter="${filter}"]`));
  const shown = (page: EntriesPage) => page.$$("[data-none-of]").filter((n) => !n.hidden).map((n) => n.textContent);

  it("says there is no FIFA one once FIFA has been read, also when the filter was chosen before", async () => {
    const page = await openList([soccer], []);
    choose(page, "FIFA");
    expect(shown(page)).toEqual([]); // not known yet
    await readFifa(page);
    expect(shown(page)).toEqual(["There are no FIFA tournaments for now."]);
    choose(page, "SOCCER");
    expect(shown(page)).toEqual([]);
    choose(page, "ALL");
    expect(shown(page)).toEqual([]);
    page.close();
  });

  it("says there is no soccer one when there are only FIFA ones", async () => {
    const page = await openList([], [fifa]);
    await readFifa(page);
    choose(page, "SOCCER");
    expect(shown(page)).toEqual(["There are no soccer tournaments for now."]);
    choose(page, "FIFA");
    expect(shown(page)).toEqual([]);
    page.close();
  });

  it("adds nothing when there is no tournament at all: that already has its message", async () => {
    const page = await openList([], []);
    await readFifa(page);
    for (const filter of ["SOCCER", "FIFA", "ALL"]) {
      choose(page, filter);
      expect(shown(page)).toEqual([]);
    }
    expect(page.text()).toContain("There are no tournaments available yet.");
    page.close();
  });
});

describe("the portal header", () => {
  it("paints to both edges on a wide screen, over siteShell.css's one-column rule", () => {
    expect(read("competitions-portal.css")).toMatch(/body\.ug-site > \.shell-header\.ug-site-header \{ max-width: none; padding-inline: max\(/);
    // and the administrator's mark moves in with the account icon
    expect(read("competitions-portal.css")).toMatch(/body\.ug-site > \.ug-site-header > \.ug-admin-indicator \{ right: calc\(max\(/);
  });
});

describe("the way back from the tournament and organizer pages", () => {
  it.each(["competitions", "competitions-admin", "competitions-override", "become-a-host", "host-applications-admin"])("%s.html goes to the home page and says «Volver al inicio»", (name) => {
    const dom = new JSDOM(read(`${name}.html`), { url: `https://gaming.urbanohn.com/${name}.html`, runScripts: "outside-only" });
    const w = dom.window as any;
    const link = w.document.querySelector("a.back-link");
    expect(link.getAttribute("href")).toBe("/");
    expect(link.textContent).toBe("← Back to home");
    w.UrbanoI18n = { getLang: () => "es", onChange() {} };
    w.eval(read("competitionsI18n.es.js"));
    w.eval(read("competitionsI18n.js"));
    expect(link.textContent).toBe("← Volver al inicio");
    w.close();
  });
});
