import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/** public/urbanoMenu.js: the shared header pieces. The server, not this file, decides who may use the portal; here only what is drawn. */
const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const SOURCE = read("urbanoMenu.js");
const tick = () => new Promise((r) => setTimeout(r, 20));

async function load(opts: { pathname?: string; token?: string | null; status?: number; ownMenu?: boolean }) {
  const dom = new JSDOM(
    `<!doctype html><header class="shell-header">${opts.ownMenu ? '<button class="menu-btn"></button>' : ""}<div class="header-tools"></div></header>`,
    { url: "https://gaming.example" + (opts.pathname ?? "/poker.html"), runScripts: "outside-only" },
  );
  const window = dom.window as any;
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  const calls: string[] = [];
  let reset = () => {};
  window.fetch = async (url: string) => { calls.push(url); return { status: opts.status ?? 200 }; };
  window.__auth = {
    getAccessToken: async () => opts.token ?? null,
    onIdentityReset: (cb: () => void) => { reset = cb; return Promise.resolve(); },
    onAuthStateChange: () => Promise.resolve(),
  };
  window.eval("const UrbanoAuth = window.__auth;\n" + SOURCE);
  await tick();
  const q = (selector: string) => window.document.querySelector(selector);
  return { window, q, calls, reset: () => reset() };
}

describe("shared menu", () => {
  it("adds a menu only where the page has none", async () => {
    expect((await load({})).q(".ug-burger")).not.toBeNull();
    expect((await load({ ownMenu: true })).q(".ug-burger")).toBeNull();
  });

  it("shows Admin only when the server answers 200, and drops it when the person changes", async () => {
    const owner = await load({ token: "t" });
    expect(owner.calls).toEqual(["/api/gaming/admin-portal/access"]);
    expect(owner.q(".ug-admin-pill").hidden).toBe(false);
    owner.reset();
    expect(owner.q(".ug-admin-pill").hidden).toBe(true);

    for (const status of [401, 403, 503]) {
      expect((await load({ token: "t", status })).q(".ug-admin-pill").hidden).toBe(true);
    }
    const guest = await load({ token: null });
    expect(guest.calls).toEqual([]);
    expect(guest.q(".ug-admin-pill").hidden).toBe(true);
  });

  it("is loaded by every page with the shared header, except the frozen Halloween one", () => {
    for (const page of ["index", "leaderboards", "legal", "poker", "profile", "rewards", "sala", "score", "soccer-predictions", "trivia", "voting", "admin"]) {
      expect(read(page + ".html")).toContain('<script src="/urbanoMenu.js"></script>');
    }
  });
});
