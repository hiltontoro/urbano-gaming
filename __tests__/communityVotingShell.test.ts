import { afterEach, describe, expect, it } from "vitest";
import * as jsdomModule from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { CONTEST, contestBody } from "./helpers/contestPageHarness";

/**
 * The voting pages wear the same clothes as the rest of URBANO Gaming: the shared header and menu, the shared sign-in window in Spanish, the purple glow and
 * gold only for a winner. These tests boot the voter page and the operator's station with the REAL /urbanoAuth.js and /urbanoMenu.js (a stubbed Supabase
 * client, no network) and pin the generated Spanish words the window needs, because these pages do not load /urbanoI18n.js.
 */

const jsdom: typeof import("jsdom") = ((jsdomModule as any).default && (jsdomModule as any).default.JSDOM ? (jsdomModule as any).default : jsdomModule) as any;
const { JSDOM, requestInterceptor } = jsdom as any;

const read = (f: string) => readFileSync(path.join(process.cwd(), "public", f), "utf8");
const PAGES = {
  voter: read("community-voting-round.html"),
  operator: read("community-voting-round-operator.html"),
  display: read("community-voting-round-display.html"),
} as const;

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

/** The page as a browser runs it: its own <script> tags are fetched (from disk, through jsdom's loader) and executed in order. */
async function boot(html: string, query: string) {
  const dom = new JSDOM(html, {
    url: `https://gaming.example/page.html${query}`, runScripts: "dangerously", pretendToBeVisual: true,
    resources: {
      interceptors: [requestInterceptor((request: Request) => {
        const url = new URL(request.url);
        if (url.hostname !== "gaming.example") return new Response("", { status: 200, headers: { "Content-Type": "text/css" } }); // fonts: never the network
        if (url.pathname.endsWith(".css")) return new Response(read(url.pathname.slice(1)), { status: 200, headers: { "Content-Type": "text/css" } });
        if (url.pathname.endsWith(".js")) return new Response(read(url.pathname.slice(1)), { status: 200, headers: { "Content-Type": "application/javascript" } });
        return new Response("", { status: 404 });
      })],
    },
    beforeParse(window: any) {
      window.supabase = { createClient: () => ({ auth: { onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }, async getSession() { return { data: { session: null } }; }, async signOut() { return { error: null }; } } }) };
      window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
      window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
      window.scrollTo = () => {};
      window.fetch = async (url: string) => {
        const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
        if (url === "/api/gaming/config") return answer(200, { supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key" });
        if (url === "/api/gaming/auth-methods") return answer(200, { email: true, phone: false });
        if (url === `/api/gaming/community-voting/contests/${CONTEST}`) return answer(200, contestBody({ registration: "OPEN" }));
        return answer(404, {});
      };
    },
  });
  const w = dom.window as any;
  closers.push(() => w.close());
  await new Promise<void>((resolve) => { if (w.document.readyState === "complete") resolve(); else w.addEventListener("load", () => resolve()); });
  await new Promise((r) => setTimeout(r, 150));
  return w;
}

const panelText = (doc: Document) => (doc.querySelector("[data-urbano-signin-panel]")?.textContent ?? "").replace(/\s+/g, " ");

describe("the voting pages with the real shared sign-in window and menu", () => {
  it("the voter page: the shared menu, the account button, and «Iniciar sesión» opens the window in Spanish", async () => {
    const w = await boot(PAGES.voter, `?c=${CONTEST}&participar=1`);
    const doc = w.document as Document;
    expect(doc.querySelector("header.shell-header .ug-burger")).not.toBeNull();
    const button = doc.getElementById("btn-signin") as HTMLElement;
    expect(button.style.visibility).not.toBe("hidden");
    expect(button.textContent).toBe("Iniciar sesión / Crear cuenta");
    (doc.getElementById("openSignIn") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 60));
    expect((doc.querySelector("[data-urbano-signin-panel]") as HTMLElement).style.display).toBe("block");
    expect(panelText(doc)).toContain("Entrá con tu correo y tu contraseña.");
    expect(panelText(doc)).not.toMatch(/\bLog in\b|Create account|Forgot/);
  });

  it("the station: the shared menu and account button, the way back to the portal, and the window in Spanish", async () => {
    const w = await boot(PAGES.operator, "");
    const doc = w.document as Document;
    expect(doc.querySelector("header.shell-header .ug-burger")).not.toBeNull();
    expect(doc.querySelector('#backToAdmin')!.getAttribute("href")).toBe("/admin.html");
    (doc.getElementById("btn-signin") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 60));
    expect(panelText(doc)).toContain("Entrá con tu correo y tu contraseña.");
  });
});

describe("the voting pages' generated Spanish words never drift from the module's dictionary", () => {
  const source = read("urbanoI18n.js");
  const moduleApi = (() => {
    const sandbox: any = { document: undefined };
    sandbox.window = sandbox;
    vm.runInNewContext(source, sandbox);
    return sandbox.UrbanoI18n;
  })();
  const spanish = (moduleApi.dictionary() as { es: Record<string, string> }).es;
  const PREFIXES = ["shell.", "auth.", "home.menu."]; // the window, the header's menu and account choices
  for (const [name, html] of [["voter", PAGES.voter], ["station", PAGES.operator]] as const) {
    it(`${name}: the block comes before the window and holds exactly those keys, with the module's words`, () => {
      const block = html.match(/<script id="i18n-fallback">([\s\S]*?)<\/script>/);
      expect(block).not.toBeNull();
      expect(html.indexOf('<script id="i18n-fallback">')).toBeLessThan(html.indexOf('<script src="/urbanoAuth.js"></script>'));
      expect(html).not.toContain("/urbanoI18n.js\"></script>");
      const sandbox: any = { document: { querySelectorAll: () => [] } };
      sandbox.window = sandbox;
      vm.runInNewContext(block![1], sandbox);
      const expected = Object.fromEntries(Object.entries(spanish).filter(([key]) => PREFIXES.some((p) => key.startsWith(p))));
      expect(sandbox.UrbanoI18n.dictionary().es).toEqual(expected);
      expect(sandbox.UrbanoI18n.getLang()).toBe("es");
    });
  }
});

describe("URBANO Gaming colours on every voting screen", () => {
  const files = ["community-voting-round.html", "community-voting-round-operator.html", "community-voting-round-display.html", "community-voting-shell.css"];
  it("no Halloween orange is left, and every screen reads the shared glow", () => {
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/#ff7a1a|rgba\(255,\s*122,\s*26/i);
      if (file.endsWith(".html")) expect(text, file).toContain('<link rel="stylesheet" href="/glow.css">');
    }
  });
  it("no style rule paints gold except the winner rules and the keyboard focus ring", () => {
    let seen = 0;
    for (const file of files) {
      const css = file.endsWith(".css") ? read(file) : Array.from(read(file).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join("\n");
      for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^{}]*\}/g) ?? []) {
        const at = rule.indexOf("{");
        if (!/var\(--gold\)|var\(--ug-win|#d4af37/i.test(rule.slice(at))) continue;
        seen += 1;
        expect(rule.slice(0, at).trim(), file).toMatch(/\.ug-win|\.winner|:focus-visible|:root/);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(5); // the scan read the rules it is about
  });

  const cssOf = (file: string) => (file.endsWith(".css") ? read(file) : Array.from(read(file).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join("\n")).replace(/\/\*[\s\S]*?\*\//g, "");
  const ruleFor = (file: string, selector: string) => {
    const rule = (cssOf(file).match(/[^{}]+\{[^{}]*\}/g) ?? []).find((r) => r.slice(0, r.indexOf("{")).trim() === selector);
    if (!rule) throw new Error(`${file}: no rule for ${selector}`);
    return rule.slice(rule.indexOf("{"));
  };
  const GLOW = ["--ug-win-bg", "--ug-win-border", "--ug-win-shadow"];

  it("every card of the voter page and of the station wears the same purple glow (the Founder's rule of 2026-12-13), and the test can tell when one is missing", () => {
    const TOKENS = ["var(--ug-glow-bg)", "var(--ug-glow-border)", "var(--ug-glow-shadow)"];
    const wearsGlow = (rule: string) => TOKENS.every((t) => rule.includes(t));
    for (const file of ["community-voting-round.html", "community-voting-round-operator.html"]) {
      const rule = ruleFor(file, ".card");
      expect(wearsGlow(rule), `${file} .card`).toBe(true);
      // negative control: take any one token away and the same check says the card is flat
      for (const token of TOKENS) expect(wearsGlow(rule.replace(token, "none")), `${file} .card without ${token}`).toBe(false);
    }
    // the card that announces a winner still wins over the glow (gold, and only there)
    const win = ruleFor("community-voting-round.html", ".card.ug-win");
    expect(win).toContain("var(--ug-win-bg)");
    expect(win).toContain("var(--ug-win-shadow)");
    expect(win).not.toContain("--ug-glow");
  });

  it("the winner rules do paint gold: the shared winner glow, and the gold text of the winner's title", () => {
    for (const token of GLOW) expect(read("glow.css"), token).toContain(`${token}:`);
    const wears = (file: string, selector: string, ...tokens: string[]) => { const rule = ruleFor(file, selector); for (const t of tokens) expect(rule, `${file} ${selector}`).toContain(`var(${t})`); };
    wears("community-voting-round.html", ".card.ug-win", ...GLOW);
    wears("community-voting-round.html", ".card.ug-win h2", "--gold");
    wears("community-voting-round-operator.html", ".list-row.winner", ...GLOW);
    wears("community-voting-round-operator.html", ".list-row.winner .grow span", "--gold");
    wears("community-voting-round-display.html", "#photo.ug-win", "--ug-win-shadow", "--ug-win-border");
    wears("community-voting-round-display.html", "#category.ug-win", ...GLOW, "--gold");
  });

  it("a dialog's backdrop sits above the shared header, which sticks to the top of the screen", () => {
    const header = Number(/\.shell-header\{[^}]*z-index:(\d+)/.exec(read("urbanoMenu.js"))?.[1]);
    expect(header).toBeGreaterThan(0);
    for (const file of ["community-voting-round.html", "community-voting-round-operator.html"]) {
      expect(Number(/z-index:\s*(\d+)/.exec(ruleFor(file, ".modal-back"))?.[1]), file).toBeGreaterThan(header);
    }
  });

  it("the station's date-time pickers are drawn dark on its dark form — the date and time fields of the historical schedule form too", () => {
    const selector = 'input[type="datetime-local"], input[type="date"], input[type="time"]';
    expect(ruleFor("community-voting-round-operator.html", selector)).toMatch(/color-scheme:\s*dark/);
    // negative control: the rule is looked up by its exact selector, so a station that kept only the date-time one would not be found
    expect(() => ruleFor("community-voting-round-operator.html", 'input[type="datetime-local"]')).toThrow(/no rule for/);
  });
});
