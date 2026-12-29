import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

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
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ name: "Copa", playerLimit: 8 });
    expect(document.getElementById("msg-competition")!.textContent).toContain("competition organizers");
  });

  it("lists the organizer's tournaments with names as text", async () => {
    const { document } = open(FORM);
    await settle();
    expect(document.getElementById("fifa-mine")!.textContent).toContain(NASTY);
    expect(document.querySelector("img")).toBeNull();
  });

  it("adds the open tournaments under the players' tournament list, once", async () => {
    const { document, calls } = open('<div id="content"></div>');
    document.getElementById("content")!.innerHTML = '<div><div id="como-funciona"></div></div>';
    await settle();
    const links = document.querySelectorAll("[data-fifa] a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/fifa-torneo.html?codigo=XYZ789");
    expect(calls).toHaveLength(1);
  });
});
