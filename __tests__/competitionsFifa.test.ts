import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { CID, CODE, PAT, memberBase, openMemberPage, signedIn, type EntriesTransport } from "./helpers/competitionEntriesPageHarness";

const SCRIPT = readFileSync(path.join(__dirname, "..", "public", "competitionsFifa.js"), "utf8");
const NASTY = '<img src=x onerror="window.pwned=1">';
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function open(html: string) {
  const dom = new JSDOM(html, { url: "https://gaming.urbanohn.com/competitions.html", runScripts: "outside-only" });
  const w = dom.window as any;
  const calls: Array<{ method: string; body?: string }> = [];
  // Declared as the real page declares it: a const is not a property of window.
  w.fetch = async (_at: string, options: any) => {
    calls.push({ method: options.method, body: options.body });
    const json = options.method === "GET"
      ? { organized: [{ code: "ABC234", name: NASTY }], joined: [], open: [{ code: "XYZ789", name: "Copa" }] }
      : {};
    return { status: options.method === "GET" ? 200 : 403, json: async () => json };
  };
  w.CompetitionsI18n = { t: (text: string) => (text === "FIFA (1 v 1)" ? "FIFA (1 contra 1)" : text) };
  // Together, so the const is visible to the script without being a property of window.
  w.eval('const UrbanoAuth = { getAccessToken: async () => "t" };\n' + SCRIPT);
  return { w, document: w.document as Document, calls };
}

const FORM =
  '<div id="create-section"><div class="row"><div class="field"><select id="c-type"><option value="SOCCER">Soccer</option></select></div>' +
  '<div class="field"><input id="c-name"></div><div class="field"><select id="c-activity"></select></div>' +
  '<div class="field"><select id="c-kind"></select></div><div class="field"><select id="c-count"></select></div>' +
  '<button id="btn-create-competition">Create</button></div><p id="c-preview"></p><p id="msg-competition"></p></div>';

describe("FIFA inside Competitions", () => {
  it("is a competition type that hides the soccer fields and creates a FIFA tournament, not a soccer one", async () => {
    const { w, document, calls } = open(FORM);
    expect(document.querySelector('option[value="FIFA"]')!.textContent).toBe("FIFA (1 contra 1)");
    let soccer = 0;
    const button = document.getElementById("btn-create-competition")!;
    button.addEventListener("click", () => soccer++);
    const type = document.getElementById("c-type") as HTMLSelectElement;
    const format = document.getElementById("c-activity")!.closest(".field") as HTMLElement;

    button.click();
    expect(soccer).toBe(1);

    type.value = "FIFA";
    type.dispatchEvent(new w.Event("change"));
    expect(format.hidden).toBe(true);
    (document.getElementById("c-name") as HTMLInputElement).value = "Copa";
    button.click();
    await settle();
    expect(soccer).toBe(1);
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ name: "Copa", playerLimit: 8, entryMode: "APPROVAL" });
    expect(document.getElementById("msg-competition")!.textContent).toContain("virtual organizers");
  });

  it("lists the organizer's tournaments with names as text", async () => {
    const { document } = open(FORM);
    await settle();
    expect(document.getElementById("fifa-mine")!.textContent).toContain(NASTY);
    expect(document.querySelector("img")).toBeNull();
  });

  it("adds the open tournaments under the players' tournament list, once", async () => {
    const { document, calls } = open('<div id="content"></div>');
    document.getElementById("content")!.innerHTML = '<div><section data-view="mis"><div data-fifa-mine></div></section><section data-view="torneos"><div data-fifa-open></div></section></div>';
    await settle();
    const links = document.querySelectorAll("[data-fifa-open] a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/fifa-torneo.html?codigo=XYZ789");
    expect(calls).toHaveLength(1);
  });

  it("lets a signed-up player leave from My competitions, only before the draw", async () => {
    const source = SCRIPT;
    for (const [drawn, buttons] of [[false, 1], [true, 0]] as const) {
      const w = new JSDOM('<div id="content"></div>', { url: "https://gaming.urbanohn.com/competitions.html", runScripts: "outside-only" }).window as any;
      const calls: string[] = [];
      w.fetch = async (url: string, options: { method: string }) => {
        calls.push(options.method + " " + url);
        return { status: 200, json: async () => ({ organized: [], open: [], joined: [{ code: "ABC234", name: "Copa", playerLimit: 4, registeredCount: 1, organizerName: "Hilton", drawn }] }) };
      };
      w.confirm = () => true;
      w.CompetitionsI18n = { t: (text: string) => text };
      w.eval('const UrbanoAuth = { getAccessToken: async () => "t" };\n' + source);
      w.document.getElementById("content").innerHTML = '<section><div data-fifa-mine></div></section><section><div data-fifa-open></div></section>';
      await new Promise((resolve) => setTimeout(resolve, 20));
      const leave = w.document.querySelectorAll(".tournament-leave");
      expect(leave.length).toBe(buttons);
      if (!drawn) {
        leave[0].click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(calls).toContain("DELETE /api/gaming/fifa/tournaments/ABC234/register");
      }
    }
  });
});

describe("FIFA requests in My competitions", () => {
  it("shows a waiting request with a way to cancel it, and a refused one without", async () => {
    const asked = (code: string, requestStatus: string) => ({ code, name: "Copa " + code, playerLimit: 4, registeredCount: 0, drawn: false, requestStatus });
    const w = new JSDOM('<div id="content"></div>', { url: "https://gaming.urbanohn.com/competitions.html", runScripts: "outside-only" }).window as any;
    w.fetch = async () => ({ status: 200, json: async () => ({ organized: [], joined: [], open: [], requested: [asked("ABC234", "PENDING"), asked("XYZ789", "REJECTED")] }) });
    w.eval('const UrbanoAuth = { getAccessToken: async () => "t" };\n' + SCRIPT);
    w.document.getElementById("content").innerHTML = '<section><div data-fifa-mine></div></section><section><div data-fifa-open></div></section>';
    await settle();
    const cards = [...w.document.querySelectorAll("[data-fifa-mine] .tournament-card")] as Element[];
    expect(cards.map((c) => c.querySelector(".tournament-leave")?.textContent ?? null)).toEqual(["Cancel request", null]);
  });
});

describe("a FIFA read that fails", () => {
  const FAILED = "FIFA tournaments could not be loaded.";

  it("says so in both places, asks again only when told to, and then shows what it read", async () => {
    const w = new JSDOM('<div id="content"></div>', { url: "https://gaming.urbanohn.com/competitions.html", runScripts: "outside-only" }).window as any;
    const answers = [{ status: 500, json: null }, { status: 200, json: { organized: [], joined: [], requested: [], open: [] } }];
    let reads = 0;
    w.fetch = async () => { const answer = answers[reads++]; return { status: answer.status, json: async () => answer.json }; };
    w.eval('const UrbanoAuth = { getAccessToken: async () => "t" };\n' + SCRIPT);
    const document = w.document as Document;
    document.getElementById("content")!.innerHTML =
      '<section data-view="mis"><div data-fifa-mine></div></section><section data-view="torneos"><div data-none>There are no tournaments available yet.</div><div data-fifa-open></div></section>';
    await settle();
    for (const box of ["[data-fifa-open]", "[data-fifa-mine]"]) expect(document.querySelector(box)!.textContent).toContain(FAILED);
    expect(document.querySelector("[data-none]")).toBeNull(); // it would speak for FIFA's too, which were not read
    expect(reads).toBe(1);

    (document.querySelector("[data-fifa-open] button") as HTMLButtonElement).click();
    await settle();
    expect(reads).toBe(2);
    expect(document.body.textContent).not.toContain(FAILED);
    expect(document.querySelector("[data-fifa-mine]")!.textContent).toBe("You have no FIFA tournaments yet.");
    expect(document.querySelector("[data-none]")).not.toBeNull(); // both kinds are read now, and there are none
  });

  it("answers the FIFA filter of the real list, and stays out of the soccer one", async () => {
    const base = memberBase({ list: [{ competitionId: CID, publicCode: CODE, name: "Liga", state: "PUBLISHED" }] });
    const transport: EntriesTransport = (r) => (r.url === "/api/gaming/fifa/tournaments" ? { status: 503, json: null } : base(r));
    const page = openMemberPage({ auth: signedIn(PAT), transport, search: "", script: false });
    await page.settle(() => !!page.$("[data-fifa-open]"), "the list");
    page.win.eval(SCRIPT);
    await page.settle(() => !!page.$("[data-fifa-open] [role=status]"), "the failure");
    const failure = () => page.$("[data-fifa-open] [role=status]");
    const saidNone = () => page.$$("[data-none-of]").filter((n) => !n.hidden);
    page.click(page.$('[data-filter="FIFA"]'));
    expect(failure().hidden).toBe(false);
    expect(failure().textContent).toContain(FAILED);
    expect(saidNone()).toHaveLength(0); // never «there are none» for what was not read
    page.click(page.$('[data-filter="SOCCER"]'));
    expect(failure().hidden).toBe(true);
    page.close();
  });
});
