import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { soccerAgenda } from "../lib/gaming/competitions/agenda";

const SCRIPT = readFileSync(path.join(__dirname, "..", "public", "competitionsAgenda.js"), "utf8");
const NASTY = '<img src=x onerror="window.pwned=1">';
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function open(fifa: unknown[] | null, soccer: unknown[] | null) {
  const dom = new JSDOM('<html lang="es"><body><div id="content"></div></body></html>', { url: "https://gaming.urbanohn.com/competitions.html", runScripts: "outside-only" });
  const w = dom.window as any;
  w.fetch = async (at: string) => {
    const items = at.includes("/fifa/") ? fifa : soccer;
    return { status: items ? 200 : 500, json: async () => ({ items }) };
  };
  w.eval('const UrbanoAuth = { getAccessToken: async () => "t" };\n' + SCRIPT);
  w.document.getElementById("content").innerHTML = "<section><div data-agenda></div></section>";
  await settle();
  return w.document.querySelector("[data-agenda]") as HTMLElement;
}

const fifa = { code: "ABC234", name: NASTY, drawn: true, round: 1, rounds: 2, opponent: "Ana", console: { platform: "PS5", gamertag: "AnaTag" }, dueOn: "2027-01-08" };
const soccer = { competitionId: "c1", code: "SOC123", name: "Liga", team: "Leones", opponent: "Tigres", scheduledAt: "2027-01-03T20:00:00Z" };

describe("the schedule in Competitions", () => {
  it("lists what is ahead, soonest first, with names as text", async () => {
    const box = await open([fifa, { code: "XYZ789", name: "Sin sorteo", drawn: false }], [soccer]);
    expect([...box.querySelectorAll(".competition-name")].map((n) => n.textContent)).toEqual(["Liga", NASTY, "Sin sorteo"]);
    expect(box.querySelector("img")).toBeNull();
    expect(box.textContent).toContain("PS5: AnaTag");
    expect(box.textContent).toContain("viernes, 8 de enero");
    expect([...box.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "/competitions.html?c=SOC123#equipo", "/fifa-torneo.html?codigo=ABC234", "/fifa-torneo.html?codigo=XYZ789",
    ]);
  });

  it("says there is nothing only when both lists arrived", async () => {
    expect((await open([], [])).textContent).toBe("You have no matches ahead.");
    expect((await open([], null)).textContent).toBe("Part of your schedule could not be loaded. Try again.");
  });
});

describe("soccerAgenda", () => {
  it("gives only the matches still to be played by the member's own team", async () => {
    const fixture = (id: string, state: string, a: string, b: string) => ({ competitionFixtureId: id, state, teamACompetitionTeamId: a, teamBCompetitionTeamId: b, scheduledAt: id });
    const repo = {
      listCompetitionIdsInvolvingMember: async () => ["mine", "organized-only", "cancelled"],
      getCompetitionById: async (id: string) => ({ publicCode: id, name: id, state: id === "cancelled" ? "CANCELLED_WITHOUT_CHAMPION" : "PUBLISHED" }),
      getMyTeamMembership: async (id: string) => (id === "organized-only" ? null : { competitionTeamId: "t1" }),
      getCompetitionTeams: async () => [{ competitionTeamId: "t1", name: "Leones" }, { competitionTeamId: "t2", name: "Tigres" }],
      getCompetitionFixtures: async () => [fixture("next", "SCHEDULED", "t2", "t1"), fixture("done", "FINALIZED", "t1", "t2"), fixture("others", "SCHEDULED", "t2", "t3")],
    };
    expect(await soccerAgenda(repo as any, "m1")).toEqual([
      { competitionId: "mine", code: "mine", name: "mine", team: "Leones", opponent: "Tigres", scheduledAt: "next" },
    ]);
  });
});
