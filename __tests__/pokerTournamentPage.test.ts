import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(path.join(__dirname, "..", "public", name), "utf8");
const NASTY = '<img src=x onerror="window.pwned=1">';
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function open(url: string, answers: Record<string, unknown>, token: string | null = "t") {
  const dom = new JSDOM('<button id="btn-signin"></button><p id="signin-status"></p><a id="account-link"></a><p id="pt-status"></p><div id="pt-root"></div>', {
    url, runScripts: "outside-only",
  });
  const w = dom.window as any;
  const calls: string[] = [];
  w.UrbanoAuth = { getAccessToken: async () => token, attachSignInButton() {}, onIdentityChange() {}, onIdentityReset() {} };
  w.fetch = async (at: string, options: any) => {
    calls.push(`${options.method} ${at} ${options.headers.authorization}`);
    const json = answers[`${options.method} ${at}`];
    return { status: json ? 200 : 404, json: async () => json ?? {} };
  };
  w.confirm = () => true;
  w.eval(read("triviaScreenQr.js"));
  w.eval(read("roomShare.js"));
  w.eval(read("poker-torneo.js"));
  await settle();
  return { w, calls, text: () => w.document.getElementById("pt-root").textContent as string };
}

const AT = "https://gaming.urbanohn.com/poker-torneo.html?codigo=ABC234";
const VIEW = "GET /api/gaming/poker/tournaments/ABC234";
const base = {
  code: "ABC234", name: NASTY, status: "SEATED", playerLimit: 8, startingStack: 1000, roundMinutes: 10, finalLevelMinutes: 20,
  registeredCount: 8, registered: true, round: 1, winnerName: null, eliminatedRound: null, myTable: null, organizer: null,
};

describe("poker tournament page", () => {
  it("asks a signed-out visitor to sign in and calls nothing", async () => {
    const page = await open(AT, {}, null);
    expect(page.text()).toContain("Iniciá sesión");
    expect(page.calls).toEqual([]);
  });

  it("gives a player the link to their own table, with names as text", async () => {
    const page = await open(AT, { [VIEW]: { ...base, myTable: { tableNumber: 2, roomCode: "XYZ789", advanceCount: 2 } } });
    expect(page.text()).toContain("Ronda 1: tu mesa es la 2");
    expect(page.w.document.querySelector("a.pt-go").getAttribute("href")).toBe("https://gaming.urbanohn.com/participant.html?code=XYZ789");
    expect(page.text()).toContain(NASTY);
    expect(page.w.document.querySelector("#pt-root img")).toBeNull();
    page.w.close();
  });

  it("deals the organizer's table with that table's host key", async () => {
    const table = {
      tableNumber: 1, pokerTableId: "tid", roomCode: "XYZ789", hostToken: "host-key", advanceCount: 2,
      players: [NASTY, "Ana"], seated: 2, started: false, closed: false,
    };
    const page = await open(AT, {
      [VIEW]: { ...base, organizer: { players: [NASTY, "Ana"], plan: [{ round: 1, isFinal: true, tables: [2] }], tables: [table] } },
      "POST /api/gaming/poker/tables/tid/hand": {},
    });
    expect(page.w.document.querySelector("#pt-root img")).toBeNull();
    const deal = [...page.w.document.querySelectorAll("button")].find((b: any) => b.textContent === "Repartir en esta mesa") as any;
    deal.click();
    await settle();
    expect(page.calls).toContain("POST /api/gaming/poker/tables/tid/hand Bearer host-key");
    page.w.close();
  });
});
