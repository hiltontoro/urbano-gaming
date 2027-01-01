import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { fakeUrbanoAuth } from "./helpers/players";
import { actInRoom, createRoom, joinRoom, readRoom } from "../lib/level33/rehearsal/room";
import type { RoomStore } from "../lib/level33/rehearsal/room";

/**
 * The shared header on Level 33 (founder, 2026-12-14): on the entry screens and
 * the waiting room, gone once the game starts.
 */

const html = readFileSync(join(__dirname, "..", "public", "level33.html"), "utf8");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
const menu = readFileSync(join(__dirname, "..", "public", "urbanoMenu.js"), "utf8");
const playGate = readFileSync(join(__dirname, "..", "public", "playGate.js"), "utf8");
const open: JSDOM[] = [];
afterEach(() => { open.splice(0).forEach((dom) => dom.window.close()); });
async function settle() { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); }

async function phone(store: RoomStore, seat: { code: string; token: string } | null) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ""), { url: "https://gaming.urbanohn.com/level33.html", runScripts: "outside-only" });
  open.push(dom);
  const window = dom.window as any;
  window.HTMLDialogElement.prototype.showModal = function (this: any) { this.setAttribute("open", ""); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  if (seat) window.localStorage.setItem("level33-sala", JSON.stringify(seat));
  window.requestAnimationFrame = () => 0;
  window.fetch = async () => ({ ok: true, status: 200, json: async () => readRoom(store, seat!.code, seat!.token, Date.now()) });
  window.eval(menu);
  fakeUrbanoAuth(window, "Hix"); // the account, for the sign-in block of the two forms
  window.eval(playGate);
  window.eval(script);
  await settle();
  const q = (selector: string) => window.document.querySelector(selector);
  const header = () => (q(".shell-header") as any).style.display !== "none";
  return { window, q, header };
}

function room() {
  const store: RoomStore = new Map();
  const made = createRoom(store, "Hix", Date.now());
  joinRoom(store, made.code, "Ana");
  return { store, seat: { code: made.code, token: made.token } };
}

describe("the header of Level 33", () => {
  it("is on the two doors, the create form and the code form, with the menu button and the account", async () => {
    const page = await phone(new Map(), null);
    expect(page.header()).toBe(true);
    expect(page.q(".shell-header .ug-burger")).toBeTruthy();
    expect(page.q(".shell-header #btn-signin")).toBeTruthy();
    for (const door of [0, 1]) {
      (page.window.document.querySelectorAll("button.door")[door] as any).click();
      await settle();
      expect(page.q("form .pg-box")).toBeTruthy(); // the account, where a name used to be asked
      expect(page.q("#f-name")).toBeNull();
      expect(page.header()).toBe(true);
      (Array.from(page.window.document.querySelectorAll("form button")).find((b: any) => b.textContent === "Volver") as any).click();
      await settle();
    }
  });

  it("stays in the waiting room", async () => {
    const { store, seat } = room();
    const page = await phone(store, seat);
    expect(page.q(".code")).toBeTruthy();
    expect(page.header()).toBe(true);
  });

  it("is gone once the game starts, and closes the menu it had open", async () => {
    const { store, seat } = room();
    const page = await phone(store, seat);
    (page.q(".ug-burger") as any).click();
    expect(page.q(".ug-drawer[open]")).toBeTruthy();
    actInRoom(store, seat.code, seat.token, { type: "start" }, Date.now());
    page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 1800));
    expect(page.header()).toBe(false);
    expect(page.q(".ug-drawer[open]")).toBeNull();
  });

  it("is under the game's own windows", () => {
    expect(html).toMatch(/\.overlay \{[^}]*z-index:40;/);
    expect(html).toMatch(/#closer \{[^}]*z-index:41;/);
  });
});
