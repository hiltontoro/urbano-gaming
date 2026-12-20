import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { roundView, type RoundContext } from "../lib/gaming/competitions/tournamentRounds";

/** The URBANO look of the tournament (Founder approved 2026-12-12): the reader's own match comes first, and it says whose turn it is. */
const team = (id: string, leader = false) => ({ id, name: `Team ${id}`, roster: [{ id: `${id}-player`, name: id }], leader, related: false });
const match = (id: string, round: number, number: number, A?: string, B?: string) => ({ id, round, number, A, B, date: "2026-12-01", reports: {}, goals: [] });
const context = (leaderOf?: string): RoundContext => ({
  kind: "KNOCKOUT", teamCount: 4, host: false, admin: false, today: "2026-12-02", venue: "Pitch", revision: 1, token: "t", state: "TEAM_REGISTRATION_OPEN",
  minimumParticipants: 1, correctionOpen: false, teams: ["a", "b", "c", "d"].map((id) => team(id, id === leaderOf)),
  season: { order: ["a", "b", "c", "d"], lots: ["a", "b", "c", "d"], matches: [match("m1", 1, 1, "a", "b"), match("m2", 1, 2, "c", "d"), match("m3", 2, 1)] },
} as RoundContext);

describe("what the rounds view says about the reader", () => {
  const flags = (ctx: RoundContext, actor: string) => (roundView(ctx, actor) as any).matches.map((m: any) => [m.mine, m.yourTurn]);

  it("marks a captain's match as theirs and owing a report", () => {
    expect(flags(context("a"), "a-player")).toEqual([[true, true], [false, false], [false, false]]);
  });
  it("marks a player's match as theirs, but the report is the captain's to send", () => {
    expect(flags(context(), "c-player")).toEqual([[false, false], [true, false], [false, false]]);
  });
  it("marks nothing for someone on no team", () => {
    expect(flags(context(), "nobody")).toEqual([[false, false], [false, false], [false, false]]);
  });
});

describe("the tournament on screen", () => {
  async function shown(readOnly = false) {
    const dom = new JSDOM("<!doctype html><body><div id=box></div></body>", { runScripts: "outside-only" });
    dom.window.eval(readFileSync("public/competitionCaptainResults.js", "utf8"));
    const box = dom.window.document.getElementById("box")!;
    const data = roundView(context("c"), "c-player");
    await (dom.window as any).CompetitionCaptainResults.rounds(box, { competitionId: "x", structure: { kind: "KNOCKOUT" } },
      async () => ({ status: 200, json: data }), () => {}, { readOnly });
    return { dom, box };
  }

  it("puts the reader's match first, apart, and shows one round at a time", async () => {
    const { box } = await shown();
    const cards = Array.from(box.querySelectorAll("article.match"));
    expect(cards[0].classList.contains("yours")).toBe(true);
    expect(cards[0].textContent).toContain("Your turn to report");
    expect(cards[0].querySelector("button")!.textContent).toBe("Report result →");
    expect(box.querySelectorAll("article.match")).toHaveLength(3);
    const rounds = () => Array.from(box.querySelectorAll(".round")).map((section) => (section as HTMLElement).hidden);
    expect(rounds()).toEqual([false, true]);
    (box.querySelectorAll("button.chip")[1] as HTMLButtonElement).click();
    expect(rounds()).toEqual([true, false]);
  });

  it("offers a finished-tournament reader no tabs, no highlighted match and every round at once", async () => {
    const { box } = await shown(true);
    expect(box.querySelectorAll("button.chip, article.yours")).toHaveLength(0);
    expect(Array.from(box.querySelectorAll(".round")).map((section) => (section as HTMLElement).hidden)).toEqual([false, false]);
  });

  it("asks who won on penalties only when the two scores are level", async () => {
    const dom = new JSDOM("<!doctype html><body><div id=box></div></body>", { runScripts: "outside-only" });
    dom.window.eval(readFileSync("public/competitionCaptainResults.js", "utf8"));
    const box = dom.window.document.getElementById("box")!;
    const view = { status: "OPEN", matchDate: "2026-12-01", canReport: true, minimumParticipants: 4, roster: [] };
    (dom.window as any).CompetitionCaptainResults.mount(box, "f", "Alfa", "Bravo", async () => ({ status: 200, json: view }), async () => {}, "/rounds?match=f");
    box.querySelector("button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const more = Array.from(box.querySelectorAll<HTMLInputElement>('input[value="+"]'));
    const penalties = box.querySelector("select")!.closest("label") as HTMLElement;
    expect(penalties.hidden).toBe(true);
    more[0].click(); more[1].click();
    expect(penalties.hidden).toBe(false);
    more[0].click();
    expect(penalties.hidden).toBe(true);
    expect(Array.from(box.querySelectorAll<HTMLInputElement>('input[type="number"]')).map((field) => field.value)).toEqual(["2", "1"]);
  });
});
