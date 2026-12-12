import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as jsdomModule from "jsdom";

const jsdom: typeof import("jsdom") = ((jsdomModule as any).default && (jsdomModule as any).default.JSDOM ? (jsdomModule as any).default : jsdomModule) as any;
const { JSDOM, VirtualConsole, requestInterceptor } = jsdom as any;

/**
 * The Home as redesigned on 2026-12-07 (Founder-approved mockup): a header with a menu and an account button on phones and a navigation,
 * language list and "Entrar" on computers; three featured experiences; the "how do you want to play" card with three tabs; URBANO Voting with
 * the past event inside it; and URBANO Gaming Competitions with its three separate doors (the doors themselves: __tests__/homeCompetitionsEntries.test.ts).
 *
 * The page is run as a browser runs it, with its REAL scripts (/urbanoI18n.js, /urbanoClubCrests.js, /urbanoAuth.js and its own inline code);
 * only the network and the Supabase client are fakes. What jsdom cannot do (lay out, paint, honour "inert", visibility or media queries) is
 * measured separately in a real browser; the style rules those depend on are pinned here as text.
 */

const PUBLIC = path.join(process.cwd(), "public");
const read = (file: string) => readFileSync(path.join(PUBLIC, file), "utf8");
const HOME = read("index.html");
const STYLE = HOME.slice(HOME.indexOf("<style>") + "<style>".length, HOME.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "");
/** What is written inside every "@media <query> {" block of exactly that query. */
function mediaBlock(query: string) {
  const blocks: string[] = [];
  for (let start = STYLE.indexOf(`@media ${query} {`); start >= 0; start = STYLE.indexOf(`@media ${query} {`, start + 1)) {
    const open = STYLE.indexOf("{", start);
    let end = open;
    for (let depth = 0; end < STYLE.length; end++) {
      if (STYLE[end] === "{") depth += 1;
      else if (STYLE[end] === "}" && --depth === 0) break;
    }
    blocks.push(STYLE.slice(open + 1, end));
  }
  return blocks.join("\n");
}
const SERVED: Record<string, string> = {
  "/urbanoI18n.js": read("urbanoI18n.js"),
  "/urbanoClubCrests.js": read("urbanoClubCrests.js"),
  "/urbanoAuth.js": read("urbanoAuth.js"),
  "/hostAvailability.js": read("hostAvailability.js"),
  "/organizerAccess.js": read("organizerAccess.js"),
};

// jsdom ignores @media rules and refuses focus inside a "display: none" box. The computer layout shows the navigation, the language list and
// "Entrar", which the base (phone) rule hides: for a computer the page is loaded without that one rule.
const PHONE_ONLY_RULE = ".header-row > .primary-nav, .header-row > .header-tools { display: none; }";
const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

type Who = "nobody" | "member" | "unfinished";
interface BootOptions {
  who?: Who;
  config?: "ok" | "down" | "pending";
  address?: string; // what follows "https://gaming.example/"
  computer?: boolean; // the computer layout: matchMedia("(min-width: 900px)") answers true and the phone-only rule is not applied
  signOutFailsOnce?: boolean; // the service refuses the first sign-out
  signOutThrowsOnce?: boolean; // the client blows up on the first sign-out
  offlineAtLoad?: boolean; // the connection is down while the page loads
}

async function boot(options: BootOptions = {}) {
  const who: Who = options.who ?? "nobody";
  const sessionFor = (id: string) => ({ access_token: `token-${id}`, user: { id, email: `${id}@example.com` } });
  const world = { session: who === "nobody" ? null : sessionFor("uid-1"), member: who === "member", offline: options.offlineAtLoad === true };
  const listeners: Array<(event: string, session: unknown) => void> = [];
  const tell = (event: string) => listeners.forEach((callback) => callback(event, world.session));
  const calls = { signOut: 0, otp: [] as Array<{ email: string; create: boolean }> };
  // "verifyServer" holds the service itself; "verify" holds only the answer, after the session already exists.
  const held: Record<"otp" | "member" | "verify" | "verifyServer" | "signOut", Promise<void> | null> = { otp: null, member: null, verify: null, verifyServer: null, signOut: null };
  let otpError: { message: string; status: number } | null = null;
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => errors.push(String(error.message ?? error)));
  const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  // The real library holds a lock while it signs out: a read of the session asked for meanwhile is answered afterwards, possibly after
  // the caller of sign-out has already had its own answer.
  let signingOut: Promise<void> | null = null;
  const client = {
    auth: {
      onAuthStateChange(callback: (event: string, session: unknown) => void) { listeners.push(callback); return { data: { subscription: { unsubscribe() {} } } }; },
      async getSession() { if (signingOut) await signingOut; return { data: { session: world.session } }; },
      async signOut() {
        calls.signOut += 1;
        if (held.signOut) await held.signOut;
        if (options.signOutThrowsOnce && calls.signOut === 1) throw new Error("broken");
        // As the real library does when the service cannot be reached or refuses: it answers with the error, KEEPS the session and
        // announces nothing.
        if (world.offline || (options.signOutFailsOnce && calls.signOut === 1)) return { error: { name: "AuthRetryableFetchError", message: "Failed to fetch" } };
        let release = () => {};
        signingOut = new Promise<void>((resolve) => { release = resolve; });
        world.session = null; tell("SIGNED_OUT");
        setTimeout(() => { signingOut = null; release(); }, 5);
        return { error: null };
      },
      async signInWithOtp(payload: { email: string; options: { shouldCreateUser: boolean } }) {
        calls.otp.push({ email: payload.email, create: payload.options.shouldCreateUser });
        if (held.otp) await held.otp;
        return otpError ? { data: null, error: otpError } : { data: {}, error: null };
      },
      async verifyOtp() {
        if (held.verifyServer) await held.verifyServer;
        world.session = sessionFor("uid-1"); world.member = true; tell("SIGNED_IN");
        if (held.verify) await held.verify;
        return { data: { session: world.session }, error: null };
      },
    },
  };
  const media: Array<() => void> = [];
  const computer = { matches: options.computer === true };
  if (options.computer) expect(HOME).toContain(PHONE_ONLY_RULE);
  const dom = new JSDOM(options.computer ? HOME.replace(PHONE_ONLY_RULE, "") : HOME, {
    url: `https://gaming.example/${options.address ?? ""}`, runScripts: "dangerously", pretendToBeVisual: true, virtualConsole,
    resources: {
      interceptors: [requestInterceptor((request: Request) => {
        const url = new URL(request.url);
        if (url.hostname !== "gaming.example") return new Response("", { status: 200, headers: { "Content-Type": "text/css" } }); // fonts: never the network
        const body = SERVED[url.pathname];
        return body ? new Response(body, { status: 200, headers: { "Content-Type": "application/javascript" } }) : new Response("", { status: 404 });
      })],
    },
    beforeParse(window: any) {
      window.supabase = { createClient: () => client };
      window.matchMedia = (query: string) => ({
        get matches() { return query.includes("min-width: 900px") && computer.matches; },
        addEventListener: (_type: string, callback: () => void) => { if (query.includes("min-width: 900px")) media.push(callback); },
      });
      window.fetch = async (url: string, init?: { method?: string }) => {
        if (url === "/api/gaming/config") {
          if (options.config === "pending") return new Promise(() => {});
          return options.config === "down" ? reply(503, { error: "not configured" }) : reply(200, { supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key" });
        }
        if (url === "/api/gaming/auth-methods") return reply(200, { email: true, phone: false });
        if (url === "/api/gaming/member") {
          if (world.offline) throw new TypeError("Failed to fetch");
          if (held.member) await held.member;
          if (init?.method === "POST") world.member = true; // saving the display name creates the account
          return reply(200, { gamingMember: world.member ? { gamingMemberId: "gm-1", displayName: "Persona A" } : null });
        }
        return reply(404, {});
      };
    },
  });
  const win = dom.window as any;
  closers.push(() => win.close());
  const doc = win.document as Document;
  await new Promise<void>((resolve) => { if (doc.readyState === "complete") resolve(); else win.addEventListener("load", () => resolve()); });
  await tick();

  const $ = <T extends Element = HTMLElement>(selector: string) => doc.querySelector(selector) as unknown as T;
  const $$ = (selector: string) => Array.from(doc.querySelectorAll(selector)) as HTMLElement[];
  const words = (element: Element | null | undefined) => {
    if (!element) return "";
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll("[hidden]").forEach((hidden) => hidden.remove());
    return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  };
  const click = async (target: string | Element) => { (typeof target === "string" ? $(target) : (target as HTMLElement)).dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); await tick(20); };
  const key = (target: Element | Document, name: string, extra: Record<string, boolean> = {}) => {
    const event = new win.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra });
    target.dispatchEvent(event);
    return event as KeyboardEvent;
  };
  const panelBox = () => doc.querySelector("[data-urbano-signin-panel]") as HTMLElement | null;
  const type = (selector: string, value: string) => {
    const input = $<HTMLInputElement>(selector);
    input.value = value;
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  return {
    win, doc, errors, calls, $, $$, words, click, key, type,
    /** The signed-in person changes from somewhere else (another tab). */
    async becomes(next: Who) {
      world.session = next === "nobody" ? null : sessionFor(next === "member" ? "uid-1" : "uid-2");
      world.member = next === "member";
      tell(next === "nobody" ? "SIGNED_OUT" : "SIGNED_IN");
      await tick();
    },
    /** Somebody else signs in (another member), from somewhere else. */
    async signsInAs(id: string) {
      world.session = sessionFor(id);
      world.member = true;
      tell("SIGNED_IN");
      await tick(10);
    },
    /** The connection drops, or comes back. */
    connection(on: boolean) { world.offline = !on; },
    /** Answers of one kind wait from now on, until the returned function is called. */
    hold(which: keyof typeof held) {
      let release = () => {};
      held[which] = new Promise<void>((resolve) => { release = resolve; });
      return async () => { held[which] = null; release(); await tick(); };
    },
    /** From now on the service answers a request for a code with a failure. */
    otpFails() { otpError = { message: "boom", status: 500 }; },
    /** The way a person gets a code: header button, the sheet, an address, "send". */
    async asksForCode(action: "login" | "register" = "login", opener = ".account-btn") {
      await click(opener);
      await click(`#account-sheet [data-account-action="${action}"]`);
      type("[data-urbano-signin-panel] [data-contact]", "persona@example.com");
      await click("[data-urbano-signin-panel] [data-send]");
      await tick(30);
    },
    /** A press as a finger or a mouse makes it (it has a click count). Answers whether the page let the link be followed. */
    async pressLink(selector: string, extra: Record<string, unknown> = {}) {
      let followed: boolean | null = null;
      const watch = (event: Event) => { followed = !event.defaultPrevented; event.preventDefault(); }; // jsdom cannot navigate
      win.addEventListener("click", watch);
      $(selector).dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1, ...extra }));
      win.removeEventListener("click", watch);
      await tick(20);
      return followed as boolean | null;
    },
    /** The sign-in panel of the shared client: is it on screen, and what does it say. */
    panelShown: () => panelBox()?.style.display === "block",
    panelText: () => (panelBox()?.textContent ?? "").replace(/\s+/g, " "),
    /** The window crosses the 900 px breakpoint. */
    crossBreakpoint(toComputer: boolean) { computer.matches = toComputer; media.forEach((callback) => callback()); },
    focused: () => doc.activeElement as HTMLElement,
    account: () => doc.documentElement.getAttribute("data-account"),
    inert: () => [".header-row", ".auth-anchor", "#signin-status", ".finish-line", "main", ".site-footer"].map((selector) => ($(selector) as any).inert === true),
    panel: panelBox,
  };
}
type Home = Awaited<ReturnType<typeof boot>>;

/** Nothing on the page crashed while it ran (a failed image or stylesheet is not a script error). */
const expectNoScriptError = (home: Home) => expect(home.errors.filter((message) => !/Could not load (img|link)/i.test(message))).toEqual([]);

describe("the account in the header, with the real shared client", () => {
  it("nobody signed in: both account buttons offer to enter; the sheet has 'Iniciar sesión' and 'Crear cuenta'; no 'finish your account' line", async () => {
    const home = await boot();
    expect(home.account()).toBe("signed-out");
    expect(home.$(".account-btn").hidden).toBe(false);
    expect(home.words(home.$(".account-btn"))).toBe("Iniciar sesión o crear cuenta");
    expect(home.$(".enter-btn").hidden).toBe(false);
    expect(home.words(home.$(".enter-btn"))).toBe("Entrar");
    expect(home.$(".finish-line").hidden).toBe(true);
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("Iniciar sesión Crear cuenta");
    expect(home.words(home.$(".menu-account"))).toBe("Iniciar sesión Crear cuenta");
    // the shared client's own button is never shown: the header's controls are the way in
    expect(home.$("#btn-signin").hidden).toBe(true);
    expectNoScriptError(home);
  });

  it("the sheet opens over the page and takes the keyboard; Escape, the close button and a tap outside close it and give the focus back to the button that opened it", async () => {
    const phone = await boot();
    const computer = await boot({ computer: true });
    for (const [home, opener, close] of [
      [phone, ".account-btn", () => phone.key(phone.doc, "Escape")],
      [computer, ".enter-btn", () => computer.click("#sheet-scrim")],
      [phone, ".account-btn", () => phone.click("[data-account-close]")],
    ] as Array<[Home, string, () => unknown]>) {
      await home.click(opener);
      expect(home.$("#account-sheet").hidden, opener).toBe(false);
      expect(home.$("#sheet-scrim").hidden).toBe(false);
      expect(home.$(opener).getAttribute("aria-expanded")).toBe("true");
      expect(home.focused().getAttribute("data-account-action")).toBe("login");
      expect(home.inert()).toEqual([true, true, true, true, true, true]);
      expect(home.doc.documentElement.classList.contains("no-scroll")).toBe(true);
      await close();
      await tick(10);
      expect(home.$("#account-sheet").hidden, opener).toBe(true);
      expect(home.$("#sheet-scrim").hidden).toBe(true);
      expect(home.$(opener).getAttribute("aria-expanded")).toBe("false");
      expect(home.focused()).toBe(home.$(opener));
      expect(home.inert()).toEqual([false, false, false, false, false, false]);
      expect(home.doc.documentElement.classList.contains("no-scroll")).toBe(false);
    }
    expectNoScriptError(phone);
    expectNoScriptError(computer);
  });

  it("on a computer the account window is brought into view as it opens (a key can press its button with the page scrolled down)", async () => {
    // jsdom lays nothing out and scrolls nothing: the effect of this call is measured in a real browser. It is the header (which does
    // not move) that is asked for, not the window hanging from it, which slides in and would be measured out of place.
    for (const [options, opener, expected] of [
      [{ computer: true }, ".enter-btn", [{ behavior: "auto", block: "nearest" }]],
      [{}, ".account-btn", []], // a phone's window is fixed to the screen
    ] as const) {
      const home = await boot(options);
      const header = home.$("#account-sheet").parentElement!;
      expect(header.matches("header.shell-header")).toBe(true);
      const asked: unknown[] = [];
      header.scrollIntoView = (how?: unknown) => { asked.push(how); };
      await home.click(opener);
      expect(asked, opener).toEqual(expected);
      expectNoScriptError(home);
    }
  });

  it("'Iniciar sesión' and 'Crear cuenta' (in the sheet and in the menu) close their layer and open the shared client's panel for that action", async () => {
    const home = await boot();
    for (const [layer, opener] of [["#account-sheet", ".account-btn"], ["#menu", ".menu-btn"]] as const) {
      for (const [action, note] of [["login", "Elegí cómo recibir tu código."], ["register", "Te enviaremos un código para confirmar que sos vos."]]) {
        await home.click(opener);
        await home.click(`${layer} [data-account-action="${action}"]`);
        expect(home.$(layer).hidden, `${layer} ${action}`).toBe(true);
        expect(home.panel()!.style.display, `${layer} ${action}`).toBe("block");
        expect(home.panel()!.textContent, `${layer} ${action}`).toContain(note);
        await home.click(home.doc.body); // outside: the panel closes, as on every page
        expect(home.panel()!.style.display).toBe("none");
      }
    }
    expectNoScriptError(home);
  });

  it("signed in: the header shows the name, the sheet greets, offers the profile and signs out; the client's own 'sign out' link never shows", async () => {
    const home = await boot({ who: "member" });
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expect(home.words(home.$(".account-btn"))).toBe("Hola, Persona A");
    expect(home.words(home.$("#account-title"))).toBe("Hola, Persona A");
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("Ver mi perfil Cerrar sesión");
    expect(home.words(home.$(".menu-account"))).toBe("Hola, Persona A Ver mi perfil Cerrar sesión");
    expect(home.$(".finish-line").hidden).toBe(true);
    expect(home.$('#account-sheet a[href="/profile.html"]').hidden).toBe(false);
    // the client adds its own link beside its (hidden) button; the page keeps it out of sight, in the same anchor
    expect(home.$(".auth-anchor [data-urbano-signout]")).not.toBeNull();
    expect(STYLE).toMatch(/\.auth-anchor > \[data-urbano-signout\] \{ display: none !important; \}/);
    await home.click(".account-btn");
    expect(home.focused().getAttribute("href")).toBe("/profile.html");
    expectNoScriptError(home);
  });

  it("signing out from the page happens once even if it is pressed twice, closes the layer and returns the header to 'Entrar'", async () => {
    const home = await boot({ who: "member" });
    await home.click(".account-btn");
    const button = home.$('#account-sheet [data-account-action="signout"]');
    let complained = false; // a sign-out that works never shows the "could not sign you out" line, not even for a moment
    new home.win.MutationObserver(() => { if (!home.$("#signout-note").hidden) complained = true; })
      .observe(home.$("#signout-note"), { attributes: true, attributeFilter: ["hidden"] });
    button.dispatchEvent(new home.win.MouseEvent("click", { bubbles: true }));
    button.dispatchEvent(new home.win.MouseEvent("click", { bubbles: true }));
    await tick(120);
    expect(complained).toBe(false);
    expect(home.calls.signOut).toBe(1);
    expect(home.$("#account-sheet").hidden).toBe(true);
    expect(home.account()).toBe("signed-out");
    expect(home.words(home.$(".enter-btn"))).toBe("Entrar");
    expect(home.words(home.$(".account-btn"))).toBe("Iniciar sesión o crear cuenta");
    expectNoScriptError(home);
  });

  it("a change made elsewhere (another tab) reaches the header: signing out removes the name at once, and signing in again brings it back", async () => {
    const home = await boot({ who: "member" });
    await home.becomes("nobody");
    expect(home.account()).toBe("signed-out");
    expect(home.$$("[data-account-name]").map((e) => e.textContent)).toEqual([""]);
    expect(home.$$("[data-account-hello]").map((e) => e.textContent)).toEqual(["", "", ""]);
    await home.becomes("member");
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expectNoScriptError(home);
  });

  it("the greeting follows the language", async () => {
    const home = await boot({ who: "member" });
    await home.click('.menu-lang [data-lang="en"]');
    expect(home.words(home.$("#account-title"))).toBe("Hi, Persona A");
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("View my profile Sign out");
    expectNoScriptError(home);
  });

  it("an unfinished account: a line under the header and every account control ask to finish it, and doing so opens the display-name step", async () => {
    const home = await boot({ who: "unfinished" });
    expect(home.account()).toBe("incomplete");
    expect(home.$(".finish-line").hidden).toBe(false);
    expect(home.words(home.$(".finish-line"))).toBe("Terminá de crear tu cuenta");
    expect(home.words(home.$(".enter-btn"))).toBe("Completar"); // one short word: the longer one did not fit a narrow computer window
    expect(home.words(home.$(".account-btn"))).toBe("Terminar cuenta");
    expect(home.words(home.$("#account-title"))).toBe("Terminar cuenta");
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("Terminá de crear tu cuenta");
    await home.click(".finish-line button");
    expect(home.panel()!.style.display).toBe("block");
    expect(home.panel()!.querySelector("input")).not.toBeNull();
    expect(home.panel()!.textContent).toContain("Un último paso para terminar de crear tu cuenta.");
    expectNoScriptError(home);

    const english = await boot({ who: "unfinished", computer: true });
    await english.click(".lang-trigger");
    await english.click('#lang-pop [data-lang="en"]');
    expect(english.words(english.$(".enter-btn"))).toBe("Finish");
    expectNoScriptError(english);
  });

  it("when the server's configuration cannot be read the page still offers to enter (the panel then says what failed)", async () => {
    const home = await boot({ config: "down" });
    expect(home.account()).toBe("signed-out");
    expect(home.words(home.$(".enter-btn"))).toBe("Entrar");
    await home.click(".account-btn");
    expect(home.$("#account-sheet").hidden).toBe(false);
    expectNoScriptError(home);
  });

  it("while the page does not yet know who is here it shows no choice, no 'Entrar' and no account button", async () => {
    const home = await boot({ config: "pending" });
    expect(home.account()).toBe("pending");
    expect(STYLE).toMatch(/html\[data-account="pending"\] \.enter-btn, html\[data-account="pending"\] \.account-btn, html\[data-account="pending"\] \[data-account-block\] \{ visibility: hidden; \}/);
    await home.click(".account-btn"); // (jsdom presses what a person could not) the keyboard still goes to something visible
    expect(home.focused()).toBe(home.$("[data-account-close]"));
  });

  it("a sign-in link that did not work is explained under the header, with a button to ask for a new code", async () => {
    const home = await boot({ address: "#error=access_denied&error_code=otp_expired&error_description=expired" });
    const status = home.$("#signin-status");
    expect(status.style.display).toBe("block");
    expect(status.getAttribute("role")).toBe("alert");
    expect(status.textContent).toContain("Este enlace de acceso no es válido");
    expect(home.win.location.hash).toBe("");
    await home.click("[data-link-error-retry]");
    expect(home.panel()!.style.display).toBe("block");
    expectNoScriptError(home);
  });
});

describe("signing in from the header: what was started is neither lost nor misread", () => {
  const LOG_IN_CODE = "Si persona@example.com tiene una cuenta";
  const REGISTER_FORM = "Te enviaremos un código para confirmar que sos vos.";

  /** "Crear cuenta" pressed while a panel is up: from the menu, or from the account button (whose first press puts the panel away). */
  const createAccount = async (home: Home, route: "menu" | "account") => {
    if (route === "menu") {
      await home.click(".menu-btn");
      await home.click('.menu-account [data-account-action="register"]');
    } else {
      await home.click(".account-btn"); // puts the panel away
      await home.click(".account-btn");
      await home.click('#account-sheet [data-account-action="register"]');
    }
  };
  const sendButton = (home: Home) => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-send]");

  it("a log-in code still being asked for stays a log-in however often 'Crear cuenta' is pressed meanwhile, from the menu or from the account button", async () => {
    for (const route of ["menu", "account"] as const) {
      const home = await boot();
      const release = home.hold("otp");
      await home.asksForCode("login");
      for (const press of [1, 2, 3]) {
        await createAccount(home, route);
        expect(home.panelShown(), `${route} ${press}`).toBe(true);
        expect(home.panelText(), `${route} ${press}`).toContain("Elegí cómo recibir tu código.");
        expect(home.panelText(), `${route} ${press}`).toContain("Solicitando tu código de acceso");
        expect(sendButton(home).disabled, `${route} ${press}`).toBe(true); // as the client had it: the request is still out
      }
      await release();
      // the screen of a log-in: it does not claim a code was sent, and creating an account is one explicit press away
      expect(home.panelText(), route).toContain(LOG_IN_CODE);
      expect(home.panelText(), route).toContain("Crear una cuenta en su lugar");
      expect(home.calls.otp, route).toEqual([{ email: "persona@example.com", create: false }]);
      expectNoScriptError(home);
    }
  });

  it("if that request fails, the send button comes back and 'Crear cuenta' then opens the registration form", async () => {
    const home = await boot();
    const release = home.hold("otp");
    await home.asksForCode("login");
    await createAccount(home, "account");
    expect(sendButton(home).disabled).toBe(true);
    home.otpFails();
    await release();
    expect(sendButton(home).disabled).toBe(false);
    await createAccount(home, "account");
    expect(home.panelText()).toContain(REGISTER_FORM);
    expect(sendButton(home).disabled).toBe(false);
    expectNoScriptError(home);
  });

  it("'Pedir un código nuevo' (after a link that failed) pressed while that request is out leaves send off, so it stays a log-in", async () => {
    const link = "#error=access_denied&error_code=otp_expired&error_description=expired";
    const askAndPressAgain = async (home: Home) => {
      await home.click("[data-link-error-retry]");
      expect(sendButton(home).disabled).toBe(false); // nothing is out yet
      const release = home.hold("otp");
      home.type("[data-urbano-signin-panel] [data-contact]", "persona@example.com");
      await home.click("[data-urbano-signin-panel] [data-send]");
      for (const press of [1, 2]) {
        if (press === 2) {
          await home.click(home.doc.body); // on a phone the panel mostly covers the button, so it is put away first
          expect(home.panelShown()).toBe(false);
        }
        await home.click("[data-link-error-retry]");
        expect(home.panelShown(), `press ${press}`).toBe(true);
        expect(sendButton(home).disabled, `press ${press}`).toBe(true);
      }
      return release;
    };

    const answered = await boot({ address: link });
    const release = await askAndPressAgain(answered);
    await createAccount(answered, "menu");
    expect(answered.panelText()).toContain("Elegí cómo recibir tu código.");
    await release();
    expect(answered.panelText()).toContain(LOG_IN_CODE);
    expect(answered.calls.otp).toEqual([{ email: "persona@example.com", create: false }]);
    expectNoScriptError(answered);

    const failed = await boot({ address: link });
    const answer = await askAndPressAgain(failed);
    failed.otpFails();
    await answer();
    expect(sendButton(failed).disabled).toBe(false);
    await failed.click("[data-urbano-signin-panel] [data-contact]"); // a press elsewhere, to correct the address
    expect(sendButton(failed).disabled).toBe(false);
    await failed.click("[data-link-error-retry]");
    expect(sendButton(failed).disabled).toBe(false); // the answer is in: nothing is held off any more
    expectNoScriptError(failed);
  });

  it("a log-in code waiting to be typed: 'Iniciar sesión' reopens the panel on it and a resend still asks to log in", async () => {
    const home = await boot();
    await home.asksForCode("login");
    await home.click(home.doc.body);
    const later = home.win.Date.now() + 120_000; // past the wait before a code can be sent again
    home.win.Date.now = () => later;
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="login"]');
    expect(home.panelText()).toContain(LOG_IN_CODE);
    await home.click("[data-urbano-signin-panel] [data-resend]");
    await tick(30);
    expect(home.calls.otp.map((call) => call.create)).toEqual([false, false]);
    expectNoScriptError(home);
  });

  it("'Crear cuenta' while a log-in code waits opens the registration form with the address kept, and sends nothing by itself", async () => {
    for (const route of ["menu", "account"] as const) {
      const home = await boot();
      await home.asksForCode("login");
      await createAccount(home, route);
      expect(home.panelShown(), route).toBe(true);
      expect(home.panelText(), route).toContain(REGISTER_FORM);
      expect(home.$<HTMLInputElement>("[data-urbano-signin-panel] [data-contact]").value, route).toBe("persona@example.com");
      expect(home.$("[data-urbano-signin-panel] [data-code]"), route).toBeNull();
      expect(home.calls.otp, route).toEqual([{ email: "persona@example.com", create: false }]);
      expectNoScriptError(home);
    }
  });

  it("once that journey is over (logged in, then signed out) 'Crear cuenta' opens the registration form, not the old screens", async () => {
    const home = await boot();
    await home.asksForCode("login");
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(home.account()).toBe("signed-in");
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="signout"]');
    await tick(80);
    expect(home.account()).toBe("signed-out");
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="register"]');
    expect(home.panelShown()).toBe(true);
    expect(home.panelText()).toContain(REGISTER_FORM);
    expect(home.$("[data-urbano-signin-panel] [data-code]")).toBeNull();
    expectNoScriptError(home);
  });

  it("also when the sign-in came from somewhere else while the code screen was up", async () => {
    const home = await boot();
    await home.asksForCode("login");
    await home.becomes("member"); // another tab, or the link in the email
    await home.becomes("nobody");
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="register"]');
    expect(home.panelText()).toContain(REGISTER_FORM);
    expect(home.$("[data-urbano-signin-panel] [data-code]")).toBeNull();
    expectNoScriptError(home);
  });

  it("signed in from somewhere else while the panel still asks (the e-mailed link, in another tab): the panel is put away", async () => {
    const waiting = await boot();
    await waiting.asksForCode("login");
    const typing = await boot();
    await typing.click(".account-btn");
    await typing.click('#account-sheet [data-account-action="login"]'); // the address not even sent yet
    for (const home of [waiting, typing]) {
      expect(home.panelShown()).toBe(true);
      await home.becomes("member");
      expect(home.account()).toBe("signed-in");
      expect(home.panelShown()).toBe(false);
      expectNoScriptError(home);
    }
  });

  it("the panel's own verification is not taken for somebody else's: 'welcome back' still shows", async () => {
    const home = await boot();
    await home.asksForCode("register"); // an address that already has an account
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    const release = home.hold("verify"); // the header hears of the session before the panel has its own answer
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(home.account()).toBe("signed-in");
    expect(home.panelShown()).toBe(true);
    await release();
    expect(home.panelShown()).toBe(true);
    expect(home.$("[data-urbano-signin-panel] [data-welcome-continue]")).not.toBeNull();
    expectNoScriptError(home);
  });

  it("on a computer, changing the language leaves the panel up with what was typed", async () => {
    const home = await boot({ computer: true });
    await home.asksForCode("login", ".enter-btn");
    home.type("[data-urbano-signin-panel] [data-code]", "1234");
    await home.click(".lang-trigger");
    expect(home.panelShown()).toBe(true);
    expect(home.$("#lang-pop").hidden).toBe(false);
    await home.click('#lang-pop [data-lang="en"]');
    expect(home.panelShown()).toBe(true);
    expect(home.panelText()).toContain("Enter your code");
    expect(home.$<HTMLInputElement>("[data-urbano-signin-panel] [data-code]").value).toBe("1234");
    // above the panel on screen (jsdom paints nothing: the order is pinned as text)
    expect(STYLE).toMatch(/z-index: 1001; display: grid; gap: 2px; min-width: 168px;/);
    expectNoScriptError(home);
  });

  it("on a phone the language is in the menu: opening and closing it leaves the panel and what was typed", async () => {
    const home = await boot();
    await home.asksForCode("login");
    home.type("[data-urbano-signin-panel] [data-code]", "1234");
    await home.click(".menu-btn");
    expect(home.panelShown()).toBe(true);
    expect((home.$(".auth-anchor") as any).inert).toBe(true); // under the menu it takes no key and no focus
    await home.click('.menu-lang [data-lang="en"]');
    await home.click("[data-menu-close]");
    expect((home.$(".auth-anchor") as any).inert).toBe(false);
    expect(home.panelShown()).toBe(true);
    expect(home.panelText()).toContain("Enter your code");
    expect(home.$<HTMLInputElement>("[data-urbano-signin-panel] [data-code]").value).toBe("1234");
    expectNoScriptError(home);
  });

  it("the account button puts an open panel away, and the next press opens the account window again", async () => {
    const home = await boot();
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="login"]');
    expect(home.panelShown()).toBe(true);
    await home.click(".account-btn");
    expect(home.panelShown()).toBe(false);
    expect(home.$("#account-sheet").hidden).toBe(true);
    await home.click(".account-btn");
    expect(home.$("#account-sheet").hidden).toBe(false);
    expectNoScriptError(home);
  });

  it("Escape puts the panel away and returns the keyboard to the account button; the language list, when it is on top, goes first", async () => {
    const phone = await boot();
    await phone.click(".account-btn");
    await phone.click('#account-sheet [data-account-action="login"]');
    phone.key(phone.doc, "Escape");
    expect(phone.panelShown()).toBe(false);
    expect(phone.focused()).toBe(phone.$(".account-btn"));

    const computer = await boot({ computer: true });
    await computer.click(".enter-btn");
    await computer.click('#account-sheet [data-account-action="login"]');
    await computer.click(".lang-trigger");
    computer.key(computer.doc, "Escape");
    expect(computer.$("#lang-pop").hidden).toBe(true);
    expect(computer.panelShown()).toBe(true);
    computer.key(computer.doc, "Escape");
    expect(computer.panelShown()).toBe(false);
    expect(computer.focused()).toBe(computer.$(".enter-btn"));

    const under = await boot();
    await under.click(".account-btn");
    await under.click('#account-sheet [data-account-action="login"]');
    await under.click(".menu-btn");
    under.key(under.doc, "Escape"); // the menu is on top: it goes, the panel under it stays
    expect(under.$("#menu").hidden).toBe(true);
    expect(under.panelShown()).toBe(true);
    expect(under.focused()).toBe(under.$(".menu-btn"));
    expectNoScriptError(phone);
    expectNoScriptError(computer);
    expectNoScriptError(under);
  });

  it("Escape also puts away the client's 'welcome back' screen, which its own button does not toggle", async () => {
    const home = await boot();
    await home.asksForCode("register"); // an address that already has an account
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(home.panelShown()).toBe(true);
    expect(home.$("[data-urbano-signin-panel] [data-welcome-continue]")).not.toBeNull();
    home.key(home.doc, "Escape");
    expect(home.panelShown()).toBe(false);
    expect(home.focused()).toBe(home.$(".account-btn"));
    expectNoScriptError(home);
  });

  it("a tap on a card closes the panel without following the card's link; otherwise links work as always", async () => {
    const home = await boot();
    const openPanel = async () => {
      await home.click(".account-btn");
      await home.click('#account-sheet [data-account-action="login"]');
      expect(home.panelShown()).toBe(true);
    };
    await openPanel();
    expect(await home.pressLink(".xp-score .xp-cta")).toBe(false);
    expect(home.panelShown()).toBe(false);
    expect(await home.pressLink(".xp-score .xp-cta")).toBe(true); // nothing open: the link is followed
    for (const card of [".xp-poker .xp-cta", ".xp-trivia .xp-cta", ".xp-voting .voting-actions a", '.game a[href="/sala.html"]', '.game a[href="/towers.html"]']) {
      await openPanel();
      expect(await home.pressLink(card), card).toBe(false);
    }
    await openPanel();
    expect(await home.pressLink(".xp-score .xp-cta", { detail: 0 })).toBe(true); // a keyboard press means what it says
    for (const elsewhere of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) { // and so does "open it somewhere else"
      await openPanel();
      expect(await home.pressLink(".xp-score .xp-cta", { [elsewhere]: true }), elsewhere).toBe(true);
    }
    for (const outside of ['.primary-nav a[href="/rewards.html"]', ".site-footer a[href]"]) { // only the page's cards are held back
      await openPanel();
      expect(await home.pressLink(outside), outside).toBe(true);
    }
    expectNoScriptError(home);
  });

  it("a panel that has been scrolled up out of sight holds no press back", async () => {
    const home = await boot();
    // jsdom lays nothing out: say where a browser would have the panel and, on a zoomed-in phone, where what is on screen begins.
    // Answers whether a press on a card follows its link.
    const followed = async (bottom: number, screenFrom?: number) => {
      Object.defineProperty(home.win, "visualViewport", { configurable: true, value: screenFrom === undefined ? undefined : { offsetTop: screenFrom } });
      await home.click(".account-btn");
      await home.click('#account-sheet [data-account-action="login"]');
      expect(home.panelShown()).toBe(true);
      home.panel()!.getBoundingClientRect = () => ({ height: 276, bottom }) as DOMRect;
      return home.pressLink(".xp-score .xp-cta");
    };
    expect(await followed(340)).toBe(false);
    expect(await followed(1)).toBe(false); // a sliver is still in sight
    expect(await followed(0)).toBe(true);
    expect(await followed(-40)).toBe(true);
    // zoomed in and moved down, the screen starts below the top of the page's own window
    expect(await followed(351, 350)).toBe(false);
    expect(await followed(350, 350)).toBe(true);
    expect(await followed(276, 350)).toBe(true);
    expectNoScriptError(home);
  });

  it("a sign-out that fails says so and leaves the button working", async () => {
    for (const how of ["signOutFailsOnce", "signOutThrowsOnce"] as const) {
      const home = await boot({ who: "member", [how]: true });
      for (const press of [1, 2]) {
        await home.click(".account-btn");
        await home.click('#account-sheet [data-account-action="signout"]');
        await tick(80);
        expect(home.calls.signOut, `${how} ${press}`).toBe(press);
        expect(home.account(), `${how} ${press}`).toBe(press === 1 ? "signed-in" : "signed-out");
        expect(home.$("#signout-note").hidden, `${how} ${press}`).toBe(press !== 1);
      }
      expectNoScriptError(home);
    }
  });

  it("signing out with no connection keeps showing who is signed in, says so in either language, and works once back online", async () => {
    const home = await boot({ who: "member" });
    const note = home.$("#signout-note");
    expect(note.hidden).toBe(true);
    home.connection(false);
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="signout"]');
    await tick(80);
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expect(note.hidden).toBe(false);
    expect(note.getAttribute("role")).toBe("alert");
    expect(home.words(note)).toBe("No pudimos cerrar tu sesión. Revisá tu conexión e intentá de nuevo.");
    await home.click(".account-btn"); // the window still offers what a signed-in person has, not a way in
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("Ver mi perfil Cerrar sesión");
    await home.click("[data-account-close]");
    await home.click(".menu-btn");
    expect((note as any).inert).toBe(true);
    await home.click('.menu-lang [data-lang="en"]');
    await home.click("[data-menu-close]");
    expect(home.words(note)).toBe("We couldn't sign you out. Check your connection and try again.");
    home.connection(true);
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="signout"]');
    await tick(80);
    expect(home.account()).toBe("signed-out");
    expect(note.hidden).toBe(true);
    expectNoScriptError(home);
  });

  it("the 'could not sign you out' line leaves when the person does", async () => {
    const home = await boot({ who: "member", signOutFailsOnce: true });
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="signout"]');
    await tick(80);
    expect(home.$("#signout-note").hidden).toBe(false);
    await home.becomes("nobody"); // another tab
    expect(home.$("#signout-note").hidden).toBe(true);
    expectNoScriptError(home);
  });

  it("while the panel asks for the name, the 'finish' line steps aside and the menu's 'finish' keeps what was typed", async () => {
    const home = await boot({ who: "unfinished" });
    const covered = () => home.doc.documentElement.classList.contains("signin-open");
    const field = () => home.$<HTMLInputElement>("[data-urbano-signin-panel] [data-display-name]");
    // Made transparent, not removed: in a browser a second press of a double press still lands on the line, not "outside" the panel.
    expect(STYLE).toContain(".signin-open .finish-line:not(:focus-within) { opacity: 0; }");
    expect(STYLE).not.toMatch(/\.signin-open \.finish-line[^{]*\{[^}]*(display|visibility|pointer-events)\s*:/);
    expect(covered()).toBe(false);
    await home.click(".finish-line button");
    expect(home.panelShown()).toBe(true);
    expect(covered()).toBe(true);
    home.type("[data-urbano-signin-panel] [data-display-name]", "Nombre Escrito");
    await home.click(".finish-line button"); // that second press
    expect(home.panelShown()).toBe(true);
    expect(field().value).toBe("Nombre Escrito");
    await home.click(".menu-btn");
    await home.click('#menu [data-account-action="finish"]');
    expect(home.$("#menu").hidden).toBe(true);
    expect(home.panelShown()).toBe(true);
    expect(field().value).toBe("Nombre Escrito");
    expect(home.focused()).toBe(field());
    await home.click(home.doc.body); // put away: the line is the way back
    expect(home.panelShown()).toBe(false);
    expect(covered()).toBe(false);
    await home.click(".menu-btn");
    await home.click('#menu [data-account-action="finish"]'); // with the panel away it opens it, as before
    expect(home.panelShown()).toBe(true);
    expectNoScriptError(home);
  });

  it("Escape returns the keyboard to the header button without moving the page", async () => {
    const home = await boot();
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="login"]');
    const button = home.$(".account-btn") as any;
    const focus = button.focus.bind(button);
    const asked: unknown[] = [];
    button.focus = (how?: unknown) => { asked.push(how); focus(how); };
    home.key(home.doc, "Escape");
    expect(home.focused()).toBe(button);
    expect(asked).toEqual([{ preventScroll: true }]);
    expectNoScriptError(home);
  });

  it("a press on the rim of the language list, or on a part of the menu that does nothing, leaves the panel as it was", async () => {
    const computer = await boot({ computer: true });
    await computer.asksForCode("login", ".enter-btn");
    await computer.click(".lang-trigger");
    await computer.click("#lang-pop");
    expect(computer.panelShown()).toBe(true);
    expect(computer.$("#lang-pop").hidden).toBe(false);
    const phone = await boot();
    await phone.asksForCode("login");
    await phone.click(".menu-btn");
    for (const nothing of ["#menu", ".menu-lang-label", ".menu-top"]) {
      await phone.click(nothing);
      expect(phone.panelShown(), nothing).toBe(true);
    }
    await phone.click("[data-menu-close]");
    expect(phone.panelShown()).toBe(true);
    expectNoScriptError(computer);
    expectNoScriptError(phone);
  });

  it("while a code is being checked or sent again, 'Crear cuenta' (also after 'Iniciar sesión') keeps that screen, with 'Verificar' off until the answer", async () => {
    for (const out of ["verifyServer", "otp"] as const) {
      const home = await boot();
      await home.asksForCode("login");
      home.type("[data-urbano-signin-panel] [data-code]", "123456");
      const later = home.win.Date.now() + 120_000; // past the wait before a code can be sent again
      home.win.Date.now = () => later;
      const release = home.hold(out);
      await home.click(`[data-urbano-signin-panel] [data-${out === "otp" ? "resend" : "verify"}]`);
      const verify = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-verify]");
      expect(verify().disabled, out).toBe(true);
      for (const action of ["login", "register"] as const) {
        await home.click(".account-btn"); // puts the panel away
        await home.click(".account-btn");
        await home.click(`#account-sheet [data-account-action="${action}"]`);
        expect(home.panelShown(), `${out} ${action}`).toBe(true);
        expect(home.panelText(), `${out} ${action}`).toContain(LOG_IN_CODE);
        expect(verify().disabled, `${out} ${action}`).toBe(true);
      }
      await createAccount(home, "menu");
      expect(home.panelShown(), out).toBe(true);
      expect(home.panelText(), out).toContain(LOG_IN_CODE);
      await release();
      await tick(80);
      if (out === "verifyServer") expect(home.account()).toBe("signed-in");
      else {
        expect(verify().disabled).toBe(false); // the answer is in: nothing is held off any more
        await createAccount(home, "account");
        expect(home.panelText()).toContain(REGISTER_FORM);
      }
      expectNoScriptError(home);
    }
  });

  it("a name still being saved keeps 'Continuar' off when the panel is opened again", async () => {
    const home = await boot({ who: "unfinished" });
    await home.click(".finish-line button");
    home.type("[data-urbano-signin-panel] [data-display-name]", "Nombre Escrito");
    const release = home.hold("member");
    await home.click("[data-urbano-signin-panel] [data-continue]");
    const next = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-continue]");
    expect(next().disabled).toBe(true);
    await home.click(home.doc.body);
    expect(home.panelShown()).toBe(false);
    await home.click(".finish-line button");
    expect(home.panelShown()).toBe(true);
    expect(next().disabled).toBe(true);
    await release();
    await tick(80);
    expect(home.account()).toBe("signed-in");
    expectNoScriptError(home);
  });

  it("after a read that failed (the connection was down as the page loaded), logging in again reaches the header", async () => {
    const home = await boot({ who: "member", offlineAtLoad: true });
    expect(home.account()).toBe("signed-out");
    home.connection(true);
    await home.asksForCode("login");
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expectNoScriptError(home);
  });

  it("a sign-out whose answer comes late leaves what was opened meanwhile; a failed one closes it, so that its line is seen", async () => {
    for (const fails of [false, true]) {
      const home = await boot({ who: "member", signOutFailsOnce: fails });
      const release = home.hold("signOut");
      await home.click(".account-btn");
      await home.click('#account-sheet [data-account-action="signout"]');
      await home.click("[data-account-close]");
      await home.click(".menu-btn");
      await release();
      await tick(80);
      expect(home.account(), `${fails}`).toBe(fails ? "signed-in" : "signed-out");
      expect(home.$("#menu").hidden, `${fails}`).toBe(fails);
      expect(home.$("#signout-note").hidden, `${fails}`).toBe(!fails);
      expectNoScriptError(home);
    }
  });

  it("the second tap of a double tap on 'close', 'sign out' or the menu's 'Experiencias' does not follow the card behind", async () => {
    const home = await boot({ who: "member" });
    let at = 10_000;
    home.win.performance.now = () => at; // the page measures only the time since a window or menu closed
    const card = () => home.pressLink(".xp-score .xp-cta");
    expect(await card()).toBe(true); // nothing has closed yet
    for (const close of ["[data-account-close]", "#sheet-scrim"]) {
      await home.click(".account-btn");
      await home.click(close);
      at += 300;
      expect(await card(), close).toBe(false);
      at += 200;
      expect(await card(), close).toBe(true);
    }
    await home.click(".menu-btn");
    await home.click("[data-menu-close]");
    expect(await card()).toBe(false);
    expect(await home.pressLink(".xp-score .xp-cta", { detail: 0 })).toBe(true); // a keyboard press means what it says
    expect(await home.pressLink(".site-footer a[href]")).toBe(true); // only the page's cards are held back
    at += 500;
    await home.click(".menu-btn");
    await home.click('#menu a[href="/#experiences"]'); // the page jumps to the cards
    expect(await card()).toBe(false);
    at += 500;
    await home.click('.primary-nav a[href="/#experiences"]'); // the computer header's, with nothing open: no hold
    expect(await card()).toBe(true);
    await home.click(".account-btn");
    await home.click('#account-sheet [data-account-action="signout"]');
    await tick(80);
    expect(home.account()).toBe("signed-out");
    expect(await card()).toBe(false);
    at += 500;
    expect(await card()).toBe(true);
    expectNoScriptError(home);
  });

  it("when somebody else signs in, the previous name leaves the screen before the new one is known", async () => {
    const home = await boot({ who: "member" });
    const release = home.hold("member");
    await home.signsInAs("uid-3");
    expect(home.words(home.$(".enter-btn"))).toBe("…");
    expect(home.$$("[data-account-name]").map((e) => e.textContent)).toEqual(["…"]);
    expect(home.words(home.$("#account-title"))).toBe("Hola, …");
    await release();
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expectNoScriptError(home);
  });
});

describe("coming back with the browser's Back button", () => {
  /** The event a browser sends when it shows a page again, as it was left (jsdom keeps no such memory). */
  const shownAgain = (home: Home, persisted: boolean) => {
    const event = new home.win.Event("pageshow");
    Object.defineProperty(event, "persisted", { value: persisted });
    home.win.dispatchEvent(event);
  };

  it("no menu, account window or language list is still up", async () => {
    for (const [opener, layer] of [[".menu-btn", "#menu"], [".account-btn", "#account-sheet"]] as const) {
      const home = await boot();
      await home.click(opener);
      shownAgain(home, false); // a first showing closes nothing
      expect(home.$(layer).hidden, layer).toBe(false);
      shownAgain(home, true);
      expect(home.$(layer).hidden, layer).toBe(true);
      expect(home.inert(), layer).toEqual([false, false, false, false, false, false]);
      expect(home.doc.documentElement.classList.contains("no-scroll"), layer).toBe(false);
    }
    const computer = await boot({ computer: true });
    await computer.click(".lang-trigger");
    shownAgain(computer, true);
    expect(computer.$("#lang-pop").hidden).toBe(true);
  });
});

describe("the menu (phones and tablets)", () => {
  it("opens over the page with the keyboard on its close button, keeps Tab inside it, and Escape or the close button return to the menu button", async () => {
    const home = await boot();
    await home.click(".menu-btn");
    const menu = home.$("#menu");
    expect(menu.hidden).toBe(false);
    expect(home.$(".menu-btn").getAttribute("aria-expanded")).toBe("true");
    expect(home.focused()).toBe(home.$("[data-menu-close]"));
    expect(home.inert()).toEqual([true, true, true, true, true, true]);
    expect(home.doc.documentElement.classList.contains("no-scroll")).toBe(true);
    const items = home.$$("#menu a[href], #menu button").filter((e) => !e.closest("#menu [hidden]"));
    expect(items.length).toBeGreaterThan(6);
    const last = items[items.length - 1];
    last.focus();
    expect(home.key(last, "Tab").defaultPrevented).toBe(true);
    expect(home.focused()).toBe(items[0]);
    expect(home.key(items[0], "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(home.focused()).toBe(last);
    home.key(home.doc, "Escape");
    expect(menu.hidden).toBe(true);
    expect(home.focused()).toBe(home.$(".menu-btn"));
    expect(home.inert()).toEqual([false, false, false, false, false, false]);
    await home.click(".menu-btn");
    await home.click("[data-menu-close]");
    expect(menu.hidden).toBe(true);
    expect(home.focused()).toBe(home.$(".menu-btn"));
    expectNoScriptError(home);
  });

  it("lists the four places of the site with 'Inicio' as the current one, and 'Experiencias' closes the menu and puts the keyboard on the section's title", async () => {
    const home = await boot();
    expect(home.$$(".menu-nav a").map((a) => [home.words(a), a.getAttribute("href")])).toEqual([
      ["Inicio", "/"], ["Experiencias", "/#experiences"], ["Clasificaciones", "/leaderboards.html"], ["Premios", "/rewards.html"],
    ]);
    expect(home.$('.menu-nav a[aria-current="page"]').getAttribute("href")).toBe("/");
    await home.click(".menu-btn");
    home.$('.menu-nav a[href="/#experiences"]').dispatchEvent(new home.win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(home.$("#menu").hidden).toBe(true);
    // A real browser jumps to the section after this click and would take the focus away again (jsdom does not), so the page must wait for it.
    expect(home.focused()).not.toBe(home.$("#featured-title"));
    await Promise.resolve();
    await Promise.resolve(); // pending promises run before the browser's jump: waiting only for them would not be enough
    expect(home.focused()).not.toBe(home.$("#featured-title"));
    await new Promise<void>((resolve) => home.win.requestAnimationFrame(() => resolve()));
    expect(home.focused()).toBe(home.$("#featured-title"));
    expect(home.$("#experiences").contains(home.$("#featured-title"))).toBe(true);
    expectNoScriptError(home);
  });

  it("changes the language and stays open", async () => {
    const home = await boot();
    await home.click(".menu-btn");
    await home.click('.menu-lang [data-lang="en"]');
    expect(home.$("#menu").hidden).toBe(false);
    expect(home.words(home.$('.menu-nav a[href="/rewards.html"]'))).toBe("Rewards");
    expect(home.$$("[data-lang]").map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false", "true"]);
    expectNoScriptError(home);
  });

  it("the account window keeps Tab inside it too", async () => {
    const home = await boot();
    await home.click(".account-btn");
    const items = home.$$("#account-sheet a[href], #account-sheet button").filter((e) => !e.closest("[hidden]"));
    expect(items.map((e) => home.words(e) || e.getAttribute("aria-label"))).toEqual(["Cerrar", "Iniciar sesión", "Crear cuenta"]);
    const [first, last] = [items[0], items[items.length - 1]];
    last.focus();
    expect(home.key(last, "Tab").defaultPrevented).toBe(true);
    expect(home.focused()).toBe(first);
    expect(home.key(first, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(home.focused()).toBe(last);
    expectNoScriptError(home);
  });

  it("is closed when the window grows into the computer layout", async () => {
    const home = await boot();
    await home.click(".menu-btn");
    home.crossBreakpoint(true);
    expect(home.$("#menu").hidden).toBe(true);
    expect(home.inert()).toEqual([false, false, false, false, false, false]);
  });
});

describe("the language list of the computer header", () => {
  it("opens on the current language, changes it and closes; Escape or a press elsewhere close it without changing anything", async () => {
    const home = await boot({ computer: true });
    const trigger = home.$(".lang-trigger");
    const list = home.$("#lang-pop");
    expect(home.words(trigger)).toBe("Idioma: ES");
    await home.click(trigger);
    expect(list.hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(home.focused().getAttribute("data-lang")).toBe("es");
    await home.click('#lang-pop [data-lang="en"]');
    expect(list.hidden).toBe(true);
    expect(home.focused()).toBe(trigger);
    expect(home.words(trigger)).toBe("Language: EN");
    expect(home.doc.documentElement.lang).toBe("en");

    await home.click(trigger);
    home.key(home.doc, "Escape");
    expect(list.hidden).toBe(true);
    expect(home.focused()).toBe(trigger);

    await home.click(trigger);
    home.$("main").dispatchEvent(new home.win.Event("pointerdown", { bubbles: true }));
    expect(list.hidden).toBe(true);
    expect(home.doc.documentElement.lang).toBe("en");
    expectNoScriptError(home);
  });

  it("closes when its own button is pressed again, and when the keyboard moves on", async () => {
    const home = await boot({ computer: true });
    const list = home.$("#lang-pop");
    await home.click(".lang-trigger");
    await home.click(".lang-trigger");
    expect(list.hidden).toBe(true);
    expect(home.$(".lang-trigger").getAttribute("aria-expanded")).toBe("false");
    await home.click(".lang-trigger");
    home.$(".enter-btn").focus();
    expect(list.hidden).toBe(true);
    expectNoScriptError(home);
  });
});

describe("how do you want to play", () => {
  const shownPanels = (home: Home) => home.$$('[role="tabpanel"]').filter((panel) => !panel.hidden).map((panel) => panel.id);
  const selected = (home: Home) => home.$$('[role="tab"]').map((tab) => [tab.id, tab.getAttribute("aria-selected"), tab.tabIndex]);

  it("starts on 'Solo'; a press shows only that group's games", async () => {
    const home = await boot();
    expect(shownPanels(home)).toEqual(["panel-solo"]);
    expect(selected(home)).toEqual([["tab-mini", "false", -1], ["tab-duel", "false", -1], ["tab-solo", "true", 0]]);
    await home.click("#tab-mini");
    expect(shownPanels(home)).toEqual(["panel-mini"]);
    expect(selected(home)).toEqual([["tab-mini", "true", 0], ["tab-duel", "false", -1], ["tab-solo", "false", -1]]);
    await home.click("#tab-duel");
    expect(shownPanels(home)).toEqual(["panel-duel"]);
    expect(home.$(".play-card").hasAttribute("data-ready")).toBe(true);
    expectNoScriptError(home);
  });

  it("moves with Left, Right, Home and End, wrapping around, and leaves browser shortcuts alone", async () => {
    const home = await boot();
    const press = (name: string, extra: Record<string, boolean> = {}) => home.key(home.focused(), name, extra);
    home.$("#tab-solo").focus();
    for (const [name, expected] of [["ArrowRight", "tab-mini"], ["ArrowRight", "tab-duel"], ["ArrowLeft", "tab-mini"], ["ArrowLeft", "tab-solo"], ["Home", "tab-mini"], ["End", "tab-solo"]]) {
      expect(press(name).defaultPrevented, name).toBe(true);
      expect(home.focused().id, name).toBe(expected);
      expect(shownPanels(home), name).toEqual([expected.replace("tab-", "panel-")]);
    }
    expect(press("ArrowRight", { altKey: true }).defaultPrevented).toBe(false);
    expect(press("ArrowDown").defaultPrevented).toBe(false);
    expect(home.focused().id).toBe("tab-solo");
  });

  it("offers only what can be played: Papelitos opens its room, Towers says it is in English, Math Duel needs a host, and what is not ready has no link", async () => {
    const home = await boot();
    const games = home.$$(".game").map((game) => [
      home.words(game.querySelector(".game-name")), home.words(game.querySelector(".chip")), game.querySelector("a")?.getAttribute("href") ?? null, game.querySelectorAll("button").length,
    ]);
    expect(games).toEqual([
      ["URBANO Papelitos", "", "/sala.html", 0],
      ["Math Duel", "Con anfitrión", null, 0],
      ["URBANO Rutas", "Pronto", null, 0],
      ["URBANO Towers", "", "/towers.html", 0],
    ]);
    expect(home.words(home.$('.game a[href="/sala.html"]'))).toBe("Jugar: URBANO Papelitos");
    expect(home.$("#tab-mini .chip")).toBeNull(); // the group can be played: its tab no longer says "Pronto"
    for (const page of ["sala.html", "towers.html"]) expect(existsSync(path.join(PUBLIC, page)), page).toBe(true);
    const towers = home.$('.game a[href="/towers.html"]');
    expect(home.doc.getElementById(towers.getAttribute("aria-describedby")!)!.textContent).toBe("En inglés");
    expect(home.words(towers)).toBe("Jugar: URBANO Towers");
    // Competitions: no button, one link written (Explore), and the other two doors written shut: no address and, for Apply, the word "Pronto" (the doors: homeCompetitionsEntries.test.ts)
    expect(home.$(".comp").querySelector("button")).toBeNull();
    expect(home.$$(".comp a[href]").map((a) => a.getAttribute("href"))).toEqual(["/competitions.html"]);
    expect(home.words(home.$("#comp-apply .chip"))).toBe("Pronto");
  });
});

describe("the past event inside URBANO Voting", () => {
  it("is closed until asked: the button under 'Descubrí más' shows and hides it", async () => {
    const home = await boot();
    const toggle = home.$(".past-toggle");
    const list = home.$("#past-list");
    expect(toggle.hidden).toBe(false);
    expect(toggle.closest(".xp-voting")).not.toBeNull();
    expect(list.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await home.click(toggle);
    expect(list.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(home.words(home.$("#halloween-history"))).toContain("Halloween 2026");
    expect(home.$('#halloween-history a[href="/halloween-2026.html"]')).not.toBeNull();
    await home.click(toggle);
    expect(list.hidden).toBe(true);
    expectNoScriptError(home);
  });

  it("opens for whoever arrives at #history or #halloween-history (the Halloween page links back there), and also when the address changes later", async () => {
    for (const address of ["#history", "#halloween-history"]) {
      const home = await boot({ address });
      expect(home.$("#past-list").hidden, address).toBe(false);
      expectNoScriptError(home);
    }
    const home = await boot({ address: "#experiences" });
    expect(home.$("#past-list").hidden).toBe(true);
    home.win.location.hash = "#history";
    await tick();
    expect(home.$("#past-list").hidden).toBe(false);
  });

  it("on a computer holds the height of the Voting photograph while open, so the button stays under the pointer", async () => {
    const home = await boot({ computer: true });
    const head = home.$(".voting-head");
    Object.defineProperty(head, "offsetHeight", { configurable: true, get: () => 240 });
    await home.click(".past-toggle");
    expect(head.style.minHeight).toBe("240px");
    await home.click(".past-toggle");
    expect(head.style.minHeight).toBe("");
  });
});

describe("without scripts the page still says everything", () => {
  const doc = new JSDOM(HOME).window.document;

  it("every group of games, the past event and the navigation are written in the page and not hidden", () => {
    expect(Array.from(doc.querySelectorAll('[role="tabpanel"]')).filter((panel) => (panel as HTMLElement).hidden)).toEqual([]);
    expect((doc.querySelector("#past-list") as HTMLElement).hidden).toBe(false);
    expect(doc.querySelectorAll(".primary-nav a")).toHaveLength(4);
  });

  it("controls that need scripts are hidden and the navigation is shown", () => {
    const noscript = HOME.slice(HOME.indexOf("<noscript><style>"), HOME.indexOf("</style></noscript>"));
    expect(noscript).toMatch(/\.menu-btn, \.past-toggle, \.choices, \.lang-switch \{ display: none !important; \}/);
    expect(noscript).toMatch(/\.header-row > \.primary-nav \{ display: flex;/);
    // and the script-only controls are hidden by attribute until a script shows them
    for (const selector of [".past-toggle", ".account-btn", ".enter-btn", "[data-account-block]"]) expect((doc.querySelector(selector) as HTMLElement).hidden, selector).toBe(true);
  });

  it("before the script runs, a computer or phone that will run it does not show every list at once; one that will not, shows them all", () => {
    const scripting = mediaBlock("(scripting: enabled)");
    expect(scripting).toContain(".play-card:not([data-ready]) .panel:not(#panel-solo) { display: none; }");
    expect(scripting).toContain(".voting-history:not([data-ready]) > .past { display: none; }");
    // nowhere else: outside that block these rules would hide games and the past event from whoever has no scripts
    expect(STYLE.replace(scripting, "")).not.toContain(":not([data-ready])");
  });
});

describe("the style rules the layout and the keyboard depend on", () => {
  /** The declarations of every rule with exactly this selector, at any breakpoint. */
  const rules = (selector: string) => Array.from(STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/g)).filter(([, found]) => found.trim() === selector).map(([, , body]) => body);
  const px = (body: string, property: string) => Number(new RegExp(`(?:^|[;\\s])${property}:\\s*(\\d+)px`).exec(body)?.[1] ?? NaN);

  it("[hidden] always hides, and a keyboard focus is always visible", () => {
    expect(rules("[hidden]").join("")).toMatch(/display: none !important/);
    expect(rules(":focus-visible").join("")).toMatch(/outline: 2px solid/);
    // the one exception is a title that only takes focus from a script
    expect(Array.from(STYLE.matchAll(/([^{}]+)\{[^{}]*outline:\s*(?:0|none)\b[^{}]*\}/g)).map((m) => m[1].trim())).toEqual(['[tabindex="-1"]:focus:not(:focus-visible)']);
    // the Voting buttons are drawn above the card's photograph, which would otherwise cover the top of their ring
    expect(rules(".voting-actions").join(" ")).toMatch(/position: relative; z-index: 1;/);
  });

  it("on a computer the header has its navigation, language list and 'Entrar', and neither phone button", () => {
    const computer = mediaBlock("(min-width: 900px)");
    expect(computer).toMatch(/\.header-row > \.primary-nav \{[^}]*display: flex;/);
    expect(computer).toMatch(/\.header-row > \.primary-nav \{[^}]*flex-wrap: wrap;/); // links that do not fit take a second line, not the logo
    expect(computer).toMatch(/\.header-row > \.primary-nav \{[^}]*margin: 0 -10px;/); // ...but first use the space on each side (measured in Chrome)
    expect(computer).toMatch(/\.header-row > \.header-tools \{[^}]*display: flex;/);
    expect(computer).toMatch(/\.header-row > \.menu-btn, \.header-row > \.account-btn \{ display: none; \}/);
  });

  it("on a computer the three lists of games share one place and only the chosen one is seen", () => {
    expect(mediaBlock("(min-width: 900px)")).toMatch(/\.play-card\[data-ready\] \.panel\[hidden\] \{ display: block !important; visibility: hidden; \}/);
  });

  it("a featured card holds its own link and picture: nothing of one card can lie over the rest of the page, and the picture is not dimmed", () => {
    // without this the card's stretched link covers the whole page, and every press goes to the last card (Trivia)
    expect(rules(".xp").join(" ")).toMatch(/position: relative/);
    // without this the picture (which sits under the words) disappears behind the card
    expect(rules(".xp-feat").join(" ")).toMatch(/isolation: isolate/);
    expect(rules(".xp-scrim").join(" ")).toMatch(/linear-gradient\(/);
    const named = Array.from(STYLE.matchAll(/([^{}]+)\{([^{}]*)\}/g)).filter(([, selector]) => /\.xp-(art|scrim)\b/.test(selector));
    expect(named.length).toBeGreaterThan(4);
    for (const [, selector, body] of named) {
      expect(body, selector).not.toMatch(/display:\s*none|visibility:\s*hidden/);
      if (/\.xp-art\b/.test(selector)) expect(body, selector).not.toMatch(/filter|opacity/);
    }
  });

  it("nothing scrolls behind an open layer, on any screen, and the room for the scrollbar is kept so nothing jumps sideways", () => {
    expect(STYLE).toMatch(/html \{[^}]*scrollbar-gutter: stable;[^}]*\}/);
    expect(STYLE).toMatch(/html\.no-scroll \{ overflow: hidden; \}/);
    expect(STYLE.match(/html\.no-scroll/g)).toHaveLength(1); // no layout lets the page move under a layer
  });

  it("the game marks are drawn at the size approved (44 px), and the Competitions mark in the approved column", () => {
    expect(rules(".game-icon img")).toEqual([" width: 44px; height: 44px; "]);
    const head = rules(".comp-head");
    expect(head.length).toBeGreaterThan(0);
    for (const body of head.filter((rule) => rule.includes("grid-template-columns"))) expect(body).toMatch(/grid-template-columns: 40px minmax\(0, 1fr\)/);
    expect(rules(".comp-icon").join(" ")).toMatch(/width: 40px; height: 40px;/);
    expect(rules(".comp-icon img").join(" ")).toMatch(/width: 46px; height: 46px; max-width: none;/);
  });

  it("the menu and the account window are announced as dialogs, with a name", () => {
    const page = new JSDOM(HOME).window.document;
    for (const id of ["menu", "account-sheet"]) {
      const dialog = page.getElementById(id)!;
      expect(dialog.getAttribute("role"), id).toBe("dialog");
      expect(dialog.getAttribute("aria-modal"), id).toBe("true");
      const named = dialog.getAttribute("aria-label") || page.getElementById(dialog.getAttribute("aria-labelledby") ?? "")?.textContent?.trim();
      expect(named, id).toBeTruthy();
    }
  });

  it("every control a finger presses is at least 44 px", () => {
    for (const [selector, property] of [
      [".icon-btn", "height"], [".icon-btn", "width"], [".brand-link, .brand-badge", "min-height"], [".btn", "min-height"], [".xp-cta", "min-height"],
      [".game-foot .btn", "min-height"], [".past-row .past-link", "min-height"], [".footer-links a", "min-height"], [".menu-nav a", "min-height"], [".seg button", "min-height"],
      [".primary-nav a", "min-height"], [".lang-trigger", "min-height"], [".lang-pop button", "min-height"], [".enter-btn", "min-height"],
    ]) {
      const sizes = rules(selector).map((body) => px(body, property)).filter((size) => !Number.isNaN(size));
      expect(sizes.length, `${selector} ${property}`).toBeGreaterThan(0);
      for (const size of sizes) expect(size, `${selector} ${property}`).toBeGreaterThanOrEqual(44);
    }
  });

  it("the shared client's panel is anchored under the header, at the right, in a box that is never hidden", () => {
    const anchor = rules(".auth-anchor")[0];
    expect(anchor).toMatch(/position: absolute; top: 100%; right: 10px; width: 0; height: 0; color-scheme: light;/);
    for (const body of rules(".auth-anchor")) expect(body).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden|opacity/);
    expect(HOME).toContain('<div class="auth-anchor"><button type="button" id="btn-signin" hidden>');
  });

  it("a featured card is pressable all over through its one link, and its picture sits behind it; Voting is not (its other buttons must stay pressable)", () => {
    expect(rules(".xp-feat .xp-cta::after").join("")).toMatch(/position: absolute; inset: 0;/);
    expect(STYLE).not.toMatch(/\.xp-voting[^{}]*::after\s*\{[^}]*inset:\s*0/);
    expect(rules(".xp-media").join("")).toMatch(/z-index: -1/);
    expect(new JSDOM(HOME).window.document.querySelector(".xp-voting")!.classList.contains("xp-feat")).toBe(false);
  });

  it("on a computer the account window is not cut to the height of the header (its containing box there), and its close button never shrinks beside a long name", () => {
    // found in a real browser (2026-12-07): the phone rule's "max-height: 100%" left only the greeting showing, and no choice at all
    const computer = STYLE.slice(STYLE.indexOf("@media (min-width: 900px) {"));
    const block = computer.slice(computer.indexOf(".sheet {"));
    expect(block.slice(0, block.indexOf("}"))).toMatch(/position: absolute;[\s\S]*max-height: calc\(100vh - 80px\);/);
    expect(rules(".sheet-head .icon-btn").join("")).toMatch(/flex: none/);
  });

  it("respects a request for less motion, and no animation is named after the Pulse game", () => {
    expect(mediaBlock("(prefers-reduced-motion: reduce)")).toMatch(/animation: none !important; transition: none !important;/);
    // and nothing is animated for someone who did not ask for it to be possible
    const rest = [mediaBlock("(prefers-reduced-motion: no-preference)"), mediaBlock("(prefers-reduced-motion: no-preference) and (hover: hover)"), mediaBlock("(prefers-reduced-motion: reduce)")]
      .reduce((css, block) => block.split("\n").filter((line) => line.trim()).reduce((left, line) => left.replace(line, ""), css), STYLE);
    expect(rest).not.toMatch(/(?<![\w-])animation(?:-name)?:/);
    expect(STYLE).not.toMatch(/@keyframes\s+[\w-]*pulse/i);
  });
});
