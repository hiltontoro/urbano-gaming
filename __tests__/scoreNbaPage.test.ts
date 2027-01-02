// The NBA screen of URBANO Score (public/soccer-predictions.html), run whole in jsdom as shipped, with a stubbed fetch and account.
import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { describe, expect, it } from "vitest";
import { NBA_MARGIN_BANDS, NBA_PREDICTION_CONTRACT, NBA_TOTAL_BANDS } from "@/lib/gaming/predictions/nbaLadder";

const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const HTML = read("soccer-predictions.html");
const SCRIPTS = ["urbanoI18n.js", "scoreReglas.js"];

const soon = new Date(Date.now() + 86400_000).toISOString();
const venue = { venueId: "v", name: "The Pub", latitude: 10, longitude: 10, radiusMeters: 100, active: true };
const match = (id: string, contract: string, home: string, away: string) => ({
  matchId: id, competition: "Liga", kickoffAt: soon, cancelledAt: null, predictionContract: contract, finalized: false, finalResult: null,
  participationOpensAt: null, homeTeam: { teamId: "h" + id, name: home, players: [] }, awayTeam: { teamId: "a" + id, name: away, players: [] },
  venueActivations: [{ venueActivationId: "act-" + id, enabled: true, venue, prizeTiers: [], offer: { available: true, maxLevel: 3, digest: "d", levels: [1, 2, 3].map((level) => ({ level, label: "Premio " + level })) } }],
});
const soccer = match("s", "PROGRESSIVE_LADDER_V1", "Olimpia", "Motagua");
const nba = match("n", NBA_PREDICTION_CONTRACT, "Lakers", "Celtics");

async function open(matches: unknown[], mine: unknown = { prediction: null, evaluation: null, qualification: null }, extra: string[] = [], mineFailsAfterFirst = false) {
  const posts: any[] = [];
  let mineAsked = 0;
  const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
  const scripts = SCRIPTS.map((file) => "<script>" + read(file) + "</script>");
  let html = HTML.replace(/<script src="\/urbanoI18n\.js[^"]*"><\/script>/, () => scripts[0]).replace('<script src="/scoreReglas.js"></script>', () => scripts[1]);
  for (const file of extra) html = html.replace(`<script src="/${file}"></script>`, () => "<script>" + read(file) + "</script>");
  html = html.replace(/<script src="[^"]*"><\/script>/g, "");
  const dom = new JSDOM(html, {
    url: "http://localhost/soccer-predictions.html",
    runScripts: "dangerously",
    virtualConsole: new VirtualConsole().on("jsdomError", (error: any) => console.log("PAGE", String(error.detail ?? error).slice(0, 300))).on("error", (...args: any[]) => console.log("PAGE", args.map(String).join(" ").slice(0, 300))),
    beforeParse(win: any) {
      // The announced games are dated: the count below is what the list holds before the first of them, whatever day the test runs.
      win.Date.now = () => Date.parse("2026-12-30T12:00:00Z");
      win.matchMedia = () => ({ matches: false, addEventListener: () => {}, addListener: () => {} });
      win.UrbanoAuth = {
        getState: async () => ({ status: "authenticated", gamingMemberId: "gm" }),
        getAccessToken: async () => "t",
        attachSignInButton: () => {},
      };
      win.navigator.geolocation = { getCurrentPosition: (ok: any) => ok({ coords: { latitude: 10, longitude: 10, accuracy: 5 } }) };
      win.fetch = async (url: string, init: any = {}) => {
        if (url.endsWith("/predictions/matches")) return reply(200, { matches });
        if (url.endsWith("/mine")) {
          if (++mineAsked > 1 && mineFailsAfterFirst) throw new TypeError("network failure");
          return reply(200, mine);
        }
        if (url.includes("/legal/acceptances")) return reply(200, { published: true, documents: [] });
        if (url.endsWith("/predict")) {
          posts.push(JSON.parse(init.body));
          return reply(201, { prediction: {} });
        }
        return reply(404, {});
      };
    },
  });
  const doc = dom.window.document;
  const until = async (ready: () => unknown) => {
    for (let i = 0; i < 300; i++) {
      if (ready()) return;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error("never ready: " + doc.getElementById("content")!.textContent);
  };
  await until(() => doc.getElementById("cartelera"));
  const card = (id: string) => doc.querySelector<HTMLElement>(`[data-match-id="${id}"]`)!;
  const tile = (sport: string) => doc.querySelector<HTMLButtonElement>(`.sport-tile[data-sport="${sport}"]`)!;
  return { dom, doc, posts, until, card, tile };
}

describe("URBANO Score: the NBA screen", () => {
  it("keeps Básquetbol as coming soon while no NBA match is listed", async () => {
    const page = await open([soccer]);
    expect(page.tile("basketball").disabled).toBe(true);
    expect(page.tile("basketball").querySelector<HTMLElement>(".sport-soon")!.hidden).toBe(false);
  });

  it("opens Básquetbol for the announced January games, listed apart from football's and never as open", async () => {
    const page = await open([soccer], undefined, ["nbaUpcomingData.js", "urbanoClubCrests.js", "homeUpcoming.js"]);
    await page.until(() => page.doc.querySelectorAll("#score-upcoming-nba li.upcoming-item").length > 0);
    expect(page.tile("basketball").disabled).toBe(false);
    const rows = page.doc.querySelectorAll("#score-upcoming-nba li.upcoming-item");
    expect(rows).toHaveLength(236);
    expect(page.doc.querySelectorAll("#score-upcoming li.upcoming-item")).toHaveLength(0);
    expect(page.doc.querySelectorAll("#score-upcoming-nba img.club-crest")).toHaveLength(472); // every team has its logo
    page.tile("basketball").click();
    expect(page.doc.getElementById("content")!.getAttribute("data-sport")).toBe("basketball");
    expect(page.doc.getElementById("lineup-upcoming-nba")!.hidden).toBe(false);
  });

  it("opens Básquetbol when there is an NBA match, and shows each sport's matches and rules apart", async () => {
    const page = await open([soccer, nba]);
    expect(page.tile("basketball").disabled).toBe(false);
    expect([page.card("s").hidden, page.card("n").hidden]).toEqual([false, true]);
    page.tile("basketball").click();
    expect([page.card("s").hidden, page.card("n").hidden]).toEqual([true, false]);
    page.doc.getElementById("btn-score-rules")!.click();
    expect(page.doc.getElementById("reglas-body")!.textContent).toContain("con la prórroga");
    expect(page.doc.getElementById("reglas-body")!.textContent).not.toContain("penales");
    page.doc.getElementById("reglas-ok")!.click();
    page.tile("soccer").click();
    page.doc.getElementById("btn-score-rules")!.click();
    expect(page.doc.getElementById("reglas-body")!.textContent).toContain("penales");
  });

  it("offers exactly the ranges the server accepts and sends only the levels attempted", async () => {
    const page = await open([nba]);
    page.tile("basketball").click();
    const form = page.card("n").querySelector<HTMLFormElement>("[data-nba-form]")!;
    const field = (name: string) => form.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
    const keys = (name: string) => Array.from(field(name).options).map((o) => o.value).filter(Boolean);
    expect(keys("marginBand")).toEqual(NBA_MARGIN_BANDS.map((b) => b.key));
    expect(keys("totalBand")).toEqual(NBA_TOTAL_BANDS.map((b) => b.key));
    field("attemptedLevel").value = "2";
    field("attemptedLevel").dispatchEvent(new page.dom.window.Event("change"));
    expect(field("totalBand").disabled).toBe(true);
    field("winner").value = "AWAY";
    field("marginBand").value = "M4_6";
    await page.until(() => !form.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled);
    form.dispatchEvent(new page.dom.window.Event("submit", { cancelable: true }));
    await page.until(() => page.posts.length === 1);
    expect(page.posts[0]).toEqual({ attemptedLevel: 2, winner: "AWAY", marginBand: "M4_6", venueActivationId: "act-n", offerDigest: "d", latitude: 10, longitude: 10, accuracyMeters: 5 });
  });

  it("says so, with the way to try again, when the page cannot be drawn again after a send", async () => {
    const page = await open([nba], undefined, [], true);
    page.tile("basketball").click();
    const form = page.card("n").querySelector<HTMLFormElement>("[data-nba-form]")!;
    const field = (name: string) => form.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
    field("attemptedLevel").value = "1";
    field("attemptedLevel").dispatchEvent(new page.dom.window.Event("change"));
    field("winner").value = "HOME";
    await page.until(() => !form.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled);
    form.dispatchEvent(new page.dom.window.Event("submit", { cancelable: true }));
    await page.until(() => page.doc.querySelector("#content .load-error"));
    expect(page.posts).toHaveLength(1);
    expect(page.doc.querySelector("#cartelera .load-error .msg")!.textContent).toBe("No pudimos actualizar los partidos. Intentá de nuevo.");
    expect(page.doc.querySelector("#content .load-error [data-retry]")).not.toBeNull();
  });

  it("shows which levels were right once the result is final", async () => {
    const done = { ...nba, finalized: true, finalResult: { homeScore: 112, awayScore: 100 } };
    const page = await open([done], {
      prediction: { predictionContract: NBA_PREDICTION_CONTRACT, attemptedLevel: 2, winner: "HOME", marginBand: "M4_6", venueActivationId: "act-n" },
      evaluation: { ladderLevel: 1, nbaWinnerCorrect: true, nbaMarginCorrect: false, nbaTotalCorrect: null },
      qualification: null,
    });
    const summary = page.card("n").querySelector("[data-nba-summary]")!.textContent!;
    expect(summary).toContain("✓ Ganador: Lakers");
    expect(summary).toContain("✗ Margen: 4–6 puntos");
    expect(summary).toContain("Ganaste el nivel 1 de 2.");
  });
});
