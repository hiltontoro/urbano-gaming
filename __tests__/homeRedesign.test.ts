import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as jsdomModule from "./helpers/authBrowser";

const jsdom: typeof import("jsdom") = ((jsdomModule as any).default && (jsdomModule as any).default.JSDOM ? (jsdomModule as any).default : jsdomModule) as any;
const { JSDOM, VirtualConsole, requestInterceptor } = jsdom as any;

/**
 * The Home as redesigned on 2026-12-07 (Founder-approved mockup): a header with a menu and an account button on phones and a navigation,
 * language list and "Entrar" on computers; three featured experiences; the "how do you want to play" card with three tabs; URBANO Voting with
 * the past event inside it; and URBANO Competitions with its two ways in (the doors themselves: __tests__/homeCompetitionsEntries.test.ts).
 *
 * The page is run as a browser runs it, with its REAL scripts (/urbanoI18n.js, /urbanoClubCrests.js, /urbanoAuth.js and its own inline code);
 * only the network and the Supabase client are fakes. What jsdom cannot do (lay out, paint, honour "inert", visibility or media queries) is
 * measured separately in a real browser; the style rules those depend on are pinned here as text.
 *
 * The shared sign-in panel since 2026-12-09: 'Iniciar sesión' is by address and PASSWORD (a code is never asked for to log in); a code only
 * verifies an address, when an account is created ('Crear cuenta': address, code, then a name and a password chosen twice). So every journey
 * that has a code in flight (a request out, a code waiting to be typed, a code being checked) is the REGISTRATION one. The panel is a window
 * in the middle of the screen over a dimming layer, it puts itself away when the sign-in is approved, and it carries a quiet 'Acceso admin'
 * link on its first screens. What a press of the other journey's button does is written down in the tests below.
 *
 * The window as redesigned on 2026-12-11: there is no chooser and no 'Volver'. With nobody signed in the header's account button (and
 * 'Entrar') opens the window directly on 'Iniciar sesión'; 'Crear cuenta' is the link under that form (and a button of the menu). The
 * account window hanging from the header (#account-sheet) is for somebody signed in or with an account to finish.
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
  "/urbanoMenu.js": read("urbanoMenu.js"),
  "/siteShell.js": read("siteShell.js"),
};

// jsdom ignores @media rules and refuses focus inside a "display: none" box. A computer has the phone's header (Founder, 2026-12-14), so it
// is loaded as it is: "computer" only answers the width question. The old links row and header tools stay in the page, hidden.
const PHONE_ONLY_RULE = ".header-row > .primary-nav, .header-row > .header-tools { display: none; }";
const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

type Who = "nobody" | "member" | "unfinished";
/** The one account that has a password in these tests (synthetic values: nobody's real address or password). */
const ACCOUNT = { email: "persona@example.com", password: "clave-de-prueba-123" };
interface BootOptions {
  who?: Who;
  config?: "ok" | "down" | "pending";
  address?: string; // what follows "https://gaming.example/"
  computer?: boolean; // the computer layout: matchMedia("(min-width: 900px)") answers true
  signOutFailsOnce?: boolean; // the service refuses the first sign-out
  signOutThrowsOnce?: boolean; // the client blows up on the first sign-out
  offlineAtLoad?: boolean; // the connection is down while the page loads
  verifies?: "existing" | "new"; // a correct code opens the session of an address that already has an account (default) or of a new one with no name yet
  passwordAccount?: "member" | "unfinished"; // the account whose password is ACCOUNT's: a finished one (default) or one with no Gaming Member yet
}

async function boot(options: BootOptions = {}) {
  const who: Who = options.who ?? "nobody";
  const sessionFor = (id: string) => ({ access_token: `token-${id}`, user: { id, email: `${id}@example.com` } });
  const world = { session: who === "nobody" ? null : sessionFor("uid-1"), member: who === "member", offline: options.offlineAtLoad === true };
  const listeners: Array<(event: string, session: unknown) => void> = [];
  const tell = (event: string) => listeners.forEach((callback) => callback(event, world.session));
  // "order" is what reached the service, in sequence: a password is set before the name is saved, and never again for a retry of the name.
  const calls = {
    signOut: 0, otp: [] as Array<{ email: string; create: boolean }>, password: [] as Array<{ email: string; password: string }>,
    newPassword: [] as string[], signUp: 0, memberWrites: 0, order: [] as string[], verify: 0,
  };
  // "verifyServer" holds the service itself; "verify" holds only the answer, after the session already exists.
  const held: Record<"otp" | "member" | "verify" | "verifyServer" | "signOut" | "password" | "newPassword", Promise<void> | null> = { otp: null, member: null, verify: null, verifyServer: null, signOut: null, password: null, newPassword: null };
  let otpError: { message: string; status: number } | null = null;
  let newPasswordError: { message: string; status: number; code: string } | null = null;
  let memberWriteStatus = 200;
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
        calls.verify += 1;
        if (held.verifyServer) await held.verifyServer;
        if (options.verifies === "new") { world.session = sessionFor("uid-2"); world.member = false; }
        else { world.session = sessionFor("uid-1"); world.member = true; }
        tell("SIGNED_IN");
        if (held.verify) await held.verify;
        return { data: { session: world.session }, error: null };
      },
      // Log in by address and password: only ACCOUNT's pair is right, as the service answers (a wrong one is the same refusal for everyone).
      async signInWithPassword(payload: { email: string; password: string }) {
        calls.password.push({ email: payload.email, password: payload.password });
        if (held.password) await held.password;
        if (payload.email !== ACCOUNT.email || payload.password !== ACCOUNT.password) return { data: { session: null, user: null }, error: { name: "AuthApiError", status: 400, message: "Invalid login credentials" } };
        const unfinished = options.passwordAccount === "unfinished";
        world.session = sessionFor(unfinished ? "uid-2" : "uid-1"); world.member = !unfinished; tell("SIGNED_IN");
        return { data: { session: world.session, user: world.session.user }, error: null };
      },
      // Creating an account never goes through here: the sign-up is a code, then a name and a password on the session that code opened.
      async signUp() { calls.signUp += 1; return { data: null, error: { name: "AuthApiError", status: 500, message: "not used" } }; },
      async updateUser(payload: { password: string }) {
        calls.newPassword.push(payload.password); calls.order.push("password");
        if (held.newPassword) await held.newPassword;
        if (newPasswordError) return { data: { user: null }, error: newPasswordError };
        return { data: { user: { id: (world.session as { user: { id: string } } | null)?.user.id } }, error: null };
      },
    },
  };
  const media: Array<() => void> = [];
  const computer = { matches: options.computer === true };
  const dom = new JSDOM(HOME, {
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
          if (init?.method === "POST") {
            calls.memberWrites += 1; calls.order.push("name");
            if (memberWriteStatus !== 200) return reply(memberWriteStatus, { error: "refused" });
            world.member = true; // saving the display name creates the account
          }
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
  /**
   * Nobody signed in: the header's button opens the shared client's window itself, on 'Iniciar sesión' (a window that is up is put away by a
   * first press of that button). 'Crear cuenta' is then the link under the log-in form; a screen of a registration that is already on its
   * way has no log-in form, and is left as it is.
   */
  const openFromHeader = async (action: "login" | "register", opener = ".account-btn") => {
    const up = () => panelBox()?.style.display === "block";
    if (up()) { await click(opener); expect(up()).toBe(false); }
    await click(opener);
    expect(up()).toBe(true);
    expect($("#account-sheet").hidden).toBe(true); // nothing to choose first
    if (action === "register" && doc.querySelector("[data-urbano-signin-panel] [data-password-submit]")) await click("[data-urbano-signin-panel] [data-switch-mode]");
  };
  return {
    win, doc, errors, calls, $, $$, words, click, key, type, openFromHeader,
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
    /** From now on the service refuses to set a password (as it does for one that is too weak). */
    newPasswordFails() { newPasswordError = { message: "weak", status: 422, code: "weak_password" }; },
    /** From now on the service accepts the new password again. */
    newPasswordWorks() { newPasswordError = null; },
    /** From now on the member route refuses to save a name (a definite refusal: nothing was written). */
    nameRefused() { memberWriteStatus = 422; },
    nameAccepted() { memberWriteStatus = 200; },
    /** The way a person gets a code, which is only ever to verify an address: header button, 'Crear cuenta' in the window, an address, "send". */
    async asksForCode(opener = ".account-btn") {
      await openFromHeader("register", opener);
      type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
      await click("[data-urbano-signin-panel] [data-send]");
      await tick(30);
    },
    /** The way a person logs in: header button, an address, a password, the button. */
    async logsIn(opener = ".account-btn", password = ACCOUNT.password) {
      await openFromHeader("login", opener);
      type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
      type("[data-urbano-signin-panel] [data-password]", password);
      await click("[data-urbano-signin-panel] [data-password-submit]");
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
    /** What dims the page behind the window: it comes and goes with the panel. */
    backdrop: () => doc.querySelector("[data-urbano-signin-backdrop]") as HTMLElement | null,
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

/** The screens of the shared client's panel, by words that only that screen has (the Home is in Spanish). */
const REGISTER_FORM = "Te enviaremos un código para confirmar que sos vos."; // registration, first screen: an address and "send the code"
const REGISTER_CODE = "Enviamos un código a persona@example.com"; // registration, second screen: the code is on its way
const LOG_IN_FORM = "Establecer o recuperar mi contraseña"; // log in: an address and a password, never a code

/** Nothing on the page crashed while it ran (a failed image or stylesheet is not a script error). */
const expectNoScriptError = (home: Home) => expect(home.errors.filter((message) => !/Could not load (img|link)/i.test(message))).toEqual([]);

/** An account action pressed while a panel may be up: from the menu, or from the account button (which first puts the panel away). */
const press = async (home: Home, route: "menu" | "account", action: "login" | "register") => {
  if (route === "menu") {
    await home.click(".menu-btn");
    await home.click(`.menu-account [data-account-action="${action}"]`);
  } else {
    await home.openFromHeader(action);
  }
};
const createAccount = (home: Home, route: "menu" | "account") => press(home, route, "register");
const sendButton = (home: Home) => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-send]");
const address = (home: Home) => home.$<HTMLInputElement>("[data-urbano-signin-panel] [data-contact]").value;
const inPanel = (home: Home, selector: string) => home.panel()!.querySelector(selector);
/** The status line of the panel's screen, as words ("" when it says nothing). */
const panelMessage = (home: Home) => (inPanel(home, "[data-msg]")?.textContent ?? "").replace(/\s+/g, " ");
/** Every password a test types, whatever the reason: none of them may wait in the page once it has been used or put away. */
const TYPED_PASSWORDS = [ACCOUNT.password, "una-clave-que-no-se-envia", "otra-clave-que-no-es", "una-clave-a-medias", "clave-corta", "clave-de-prueba-124"];
/** The fields of the whole page (the hidden window included) that still hold a password somebody typed. */
const passwordsLeft = (home: Home) => home.$$("input").filter((field) => {
  const { type, value } = field as HTMLInputElement;
  return TYPED_PASSWORDS.includes(value) || (type === "password" && value !== "");
});
const LINK_ERROR = "#error=access_denied&error_code=otp_expired&error_description=expired";

describe("the account in the header, with the real shared client", () => {
  it("nobody signed in: both account buttons offer to enter; the sheet and the menu hold 'Iniciar sesión' and 'Crear cuenta'; no 'finish your account' line", async () => {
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
    const phone = await boot({ who: "member" });
    const computer = await boot({ who: "member", computer: true });
    for (const [home, opener, close] of [
      [phone, ".account-btn", () => phone.key(phone.doc, "Escape")],
      [computer, ".account-btn", () => computer.click("#sheet-scrim")],
      [phone, ".account-btn", () => phone.click("[data-account-close]")],
    ] as Array<[Home, string, () => unknown]>) {
      await home.click(opener);
      expect(home.$("#account-sheet").hidden, opener).toBe(false);
      expect(home.$("#sheet-scrim").hidden).toBe(false);
      expect(home.$(opener).getAttribute("aria-expanded")).toBe("true");
      expect(home.focused().getAttribute("href")).toBe("/profile.html");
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

  it("nobody signed in: each account button opens the sign-in window directly, on 'Iniciar sesión' with 'Crear cuenta' under it: no sheet, no chooser, no 'Volver'; Escape puts it away and gives the keyboard back to the button", async () => {
    for (const [options, opener] of [[{}, ".account-btn"], [{ computer: true }, ".account-btn"]] as const) {
      const home = await boot(options);
      await home.click(opener);
      expect(home.panelShown(), opener).toBe(true);
      expect(home.backdrop()!.style.display, opener).toBe("block");
      expect(home.$("#account-sheet").hidden, opener).toBe(true);
      expect(home.$("#sheet-scrim").hidden, opener).toBe(true);
      expect(home.$(opener).getAttribute("aria-expanded"), opener).toBe("false");
      expect(home.panelText(), opener).toContain(LOG_IN_FORM);
      expect(home.words(inPanel(home, "[data-switch-mode]")), opener).toBe("Crear cuenta");
      expect(home.panel()!.contains(home.focused()), opener).toBe(true); // the window takes the keyboard
      for (const gone of ["[data-choose-login]", "[data-choose-register]", "[data-back]"]) expect(inPanel(home, gone), `${opener} ${gone}`).toBeNull();
      expect(inPanel(home, "[data-close]"), opener).not.toBeNull();
      home.key(home.doc, "Escape");
      expect(home.panelShown(), opener).toBe(false);
      expect(home.focused(), opener).toBe(home.$(opener));
      expect(home.calls.password).toEqual([]);
      expect(home.calls.otp).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("nobody signed in: the window's close button and a press on the dimming layer put it away and give the keyboard back to the button that opened it", async () => {
    for (const [options, opener] of [[{}, ".account-btn"], [{ computer: true }, ".account-btn"]] as const) {
      for (const how of ["close button", "dimming layer"] as const) {
        const where = `${opener} ${how}`;
        const home = await boot(options);
        await home.click(opener);
        if (how === "close button") {
          home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-close]").focus();
          await home.click("[data-urbano-signin-panel] [data-close]");
        } else await home.click(home.backdrop()!);
        expect(home.panelShown(), where).toBe(false);
        expect(home.backdrop()!.style.display, where).toBe("none");
        expectNoScriptError(home);
        expect.soft(home.focused(), where).toBe(home.$(opener)); // not left on a control of a window that is gone (soft: every case reports)
      }
    }
  });

  it("on a computer the account window is brought into view as it opens (a key can press its button with the page scrolled down)", async () => {
    // jsdom lays nothing out and scrolls nothing: the effect of this call is measured in a real browser. It is the header (which does
    // not move) that is asked for, not the window hanging from it, which slides in and would be measured out of place.
    for (const [options, opener, expected] of [
      [{ computer: true, who: "member" }, ".account-btn", [{ behavior: "auto", block: "nearest" }]],
      [{ who: "member" }, ".account-btn", []], // a phone's window is fixed to the screen
      [{ computer: true }, ".account-btn", []], // nobody signed in: the sign-in window is fixed to the middle of the screen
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

  it("'Iniciar sesión' and 'Crear cuenta' (from the header's button, in the sheet and in the menu) close their layer and open the shared client's panel for that action: log in by address and password, registration by address and code", async () => {
    const home = await boot();
    // The sheet is on screen with nobody signed in only when the person signs out elsewhere while it is open: its two buttons still work.
    const routes = [
      ["header button", async (action: "login" | "register") => { await home.openFromHeader(action); }, "#account-sheet"],
      ["sheet", async (action: "login" | "register") => {
        await home.becomes("member");
        await home.click(".account-btn");
        await home.becomes("nobody");
        expect(home.$("#account-sheet").hidden).toBe(false);
        await home.click(`#account-sheet [data-account-action="${action}"]`);
      }, "#account-sheet"],
      ["menu", async (action: "login" | "register") => {
        await home.click(".menu-btn");
        await home.click(`#menu [data-account-action="${action}"]`);
      }, "#menu"],
    ] as const;
    for (const [route, open, layer] of routes) {
      for (const action of ["login", "register"] as const) {
        const where = `${route} ${action}`;
        await open(action);
        expect(home.$(layer).hidden, where).toBe(true);
        expect(home.panel()!.style.display, where).toBe("block");
        expect(home.backdrop()!.style.display, where).toBe("block");
        const inPanel = (selector: string) => home.panel()!.querySelector(selector);
        expect(inPanel("[data-back]"), where).toBeNull();
        expect(inPanel("[data-close]"), where).not.toBeNull();
        if (action === "login") {
          // straight to the password screen: an address, a password, and the way to set or recover one. No code is asked for, offered or sent.
          expect(home.panelText(), where).toContain("Establecer o recuperar mi contraseña");
          expect(home.panelText(), where).toContain("¿Primera vez?"); // creating an account is one explicit press away
          expect(home.words(inPanel("[data-switch-mode]")), where).toBe("Crear cuenta");
          for (const wanted of ["[data-contact]", "[data-password]", "[data-password-submit]", 'a[href="/password.html"]', "[data-switch-mode]"]) expect(inPanel(wanted), `${where} ${wanted}`).not.toBeNull();
          for (const absent of ["[data-send]", "[data-code]", "[data-method-email]"]) expect(inPanel(absent), `${where} ${absent}`).toBeNull();
        } else {
          expect(home.panelText(), where).toContain(REGISTER_FORM);
          expect(inPanel("[data-send]"), where).not.toBeNull();
          expect(inPanel("[data-password]"), where).toBeNull(); // the password is chosen later, once the address is verified
        }
        await home.click(home.doc.body); // outside: the panel closes, as on every page
        expect(home.panel()!.style.display, where).toBe("none");
        expect(home.backdrop()!.style.display, where).toBe("none");
      }
    }
    // looking at both journeys sent nothing and made nobody
    expect(home.calls.otp).toEqual([]);
    expect(home.calls.password).toEqual([]);
    expect(home.calls.signUp).toBe(0);
    expectNoScriptError(home);
  });

  it("signed in: the header shows the name, the sheet greets, offers the profile and signs out; the client's own 'sign out' link never shows", async () => {
    const home = await boot({ who: "member" });
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expect(home.words(home.$(".account-btn"))).toBe("Hola, Persona A");
    expect(home.words(home.$("#account-title"))).toBe("Hola, Persona A");
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("Ver mi perfil Cerrar sesión Acceso admin");
    expect(home.words(home.$(".menu-account"))).toBe("Hola, Persona A Ver mi perfil Cerrar sesión Acceso admin");
    expect(home.$(".finish-line").hidden).toBe(true);
    expect(home.$('#account-sheet a[href="/profile.html"]').hidden).toBe(false);
    // signed in, the menus keep a quiet way to the portal, whose server decides who gets in
    expect(home.$('#account-sheet a[data-admin-access][href="/admin.html"]').hidden).toBe(false);
    expect(home.$('.menu-account a[data-admin-access][href="/admin.html"]').hidden).toBe(false);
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
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("View my profile Sign out Admin access");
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
    expect(home.panelShown()).toBe(true);
    expect(home.$("#account-sheet").hidden).toBe(true);
    home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    home.type("[data-urbano-signin-panel] [data-password]", ACCOUNT.password);
    await home.click("[data-urbano-signin-panel] [data-password-submit]");
    await tick(30);
    expect(panelMessage(home)).not.toBe(""); // the panel says what failed
    expect(home.panelShown()).toBe(true);
    expect(home.account()).toBe("signed-out");
    expectNoScriptError(home);
  });

  it("while the page does not yet know who is here it shows no choice, no 'Entrar' and no account button", async () => {
    const home = await boot({ config: "pending" });
    expect(home.account()).toBe("pending");
    expect(STYLE).toMatch(/html\[data-account="pending"\] \.enter-btn, html\[data-account="pending"\] \.account-btn, html\[data-account="pending"\] \[data-account-block\] \{ visibility: hidden; \}/);
    await home.click(".account-btn"); // (jsdom presses what a person could not) the keyboard still goes to something visible
    expect(home.focused()).toBe(home.$("[data-account-close]"));
  });

  it("a sign-in link that did not work is explained under the header, with a button to log in", async () => {
    const home = await boot({ address: "#error=access_denied&error_code=otp_expired&error_description=expired" });
    const status = home.$("#signin-status");
    expect(status.style.display).toBe("block");
    expect(status.getAttribute("role")).toBe("alert");
    expect(status.textContent).toContain("Este enlace de acceso no es válido");
    expect(home.win.location.hash).toBe("");
    expect(status.textContent).toContain("Iniciá sesión con tu contraseña.");
    expect(home.words(home.$("[data-link-error-retry]"))).toBe("Iniciar sesión");
    await home.click("[data-link-error-retry]");
    expect(home.panel()!.style.display).toBe("block");
    expect(home.panelText()).toContain(LOG_IN_FORM); // the password, not a code
    expectNoScriptError(home);
  });
});

describe("signing in from the header: what was started is neither lost nor misread", () => {
  it("a verification code still being asked for stays a registration however often 'Iniciar sesión' or 'Crear cuenta' is pressed meanwhile, from the menu or from the account button", async () => {
    for (const route of ["menu", "account"] as const) {
      const home = await boot();
      const release = home.hold("otp");
      await home.asksForCode();
      for (const press_ of [1, 2, 3]) {
        for (const action of ["login", "register"] as const) {
          const where = `${route} ${action} ${press_}`;
          await press(home, route, action);
          expect(home.panelShown(), where).toBe(true);
          expect(home.panelText(), where).toContain(REGISTER_FORM);
          expect(home.panelText(), where).toContain("Enviando tu código de verificación");
          expect(inPanel(home, "[data-password]"), where).toBeNull(); // not turned into a log-in while its request is out
          expect(sendButton(home).disabled, where).toBe(true); // as the client had it: the request is still out
        }
      }
      await release();
      // the screen of a registration: the code is on its way, and it was asked for once, as a registration
      expect(home.panelText(), route).toContain(REGISTER_CODE);
      expect(home.panelText(), route).not.toContain(LOG_IN_FORM);
      expect(home.calls.otp, route).toEqual([{ email: "persona@example.com", create: true }]);
      expect(home.calls.password, route).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("if that request fails, the send button comes back, 'Crear cuenta' keeps the registration form and 'Iniciar sesión' then opens the log-in screen with the address kept and none of the registration's failure message", async () => {
    const home = await boot();
    const release = home.hold("otp");
    await home.asksForCode();
    await press(home, "account", "login"); // while the request is out: it is not given up
    expect(sendButton(home).disabled).toBe(true);
    expect(home.panelText()).toContain(REGISTER_FORM);
    home.otpFails();
    await release();
    expect(sendButton(home).disabled).toBe(false);
    expect(panelMessage(home)).toBe("Algo salió mal. Intentá de nuevo."); // the registration's own screen says what failed
    for (const route of ["menu", "account"] as const) {
      await createAccount(home, route);
      expect(home.panelText(), route).toContain(REGISTER_FORM);
      expect(sendButton(home).disabled, route).toBe(false);
      expect(address(home), route).toBe(ACCOUNT.email);
    }
    await press(home, "account", "login"); // nothing is on its way now: this is a way to the other journey
    expect(home.panelText()).toContain(LOG_IN_FORM);
    expect(address(home)).toBe(ACCOUNT.email);
    expect(panelMessage(home)).toBe(""); // the other journey's first screen does not inherit the failure of the one that was left
    expect(inPanel(home, "[data-send]")).toBeNull();
    expect(home.calls.otp).toEqual([{ email: "persona@example.com", create: true }]); // only the one that failed
    expect(home.calls.password).toEqual([]);
    expectNoScriptError(home);
  });

  it("'Iniciar sesión' of the line about a link that failed opens the log-in screen and sends nothing; 'Crear cuenta' under it leads to a registration, where one code is asked for once the person asks, and an address that already has an account is signed in", async () => {
    const home = await boot({ address: LINK_ERROR });
    expect(home.words(home.$("[data-link-error-retry]"))).toBe("Iniciar sesión");
    await home.click("[data-link-error-retry]");
    expect(home.panelShown()).toBe(true);
    expect(home.backdrop()!.style.display).toBe("block");
    expect(home.panelText()).toContain(LOG_IN_FORM);
    expect(inPanel(home, "[data-password-submit]")).not.toBeNull();
    expect(inPanel(home, "[data-send]")).toBeNull(); // no code is offered by the log-in screen
    expect(home.calls.otp).toEqual([]); // nothing is sent by that press
    expect(home.calls.password).toEqual([]);
    expect(home.calls.signUp).toBe(0);
    await home.click("[data-urbano-signin-panel] [data-switch-mode]"); // for a sign-up that never finished
    expect(home.panelText()).toContain(REGISTER_FORM);
    expect(home.words(inPanel(home, "[data-send]"))).toBe("Enviar código de verificación"); // the button that asks for the code
    expect(inPanel(home, "[data-password]")).toBeNull();
    expect(home.calls.otp).toEqual([]);
    home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    await home.click("[data-urbano-signin-panel] [data-send]");
    await tick(30);
    expect(home.calls.otp).toEqual([{ email: "persona@example.com", create: true }]); // asked once, now that the person asked
    expect(home.panelText()).toContain(REGISTER_CODE);
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(home.account()).toBe("signed-in"); // the address already had an account: it signs in
    expect(inPanel(home, "[data-welcome-continue]")).not.toBeNull();
    expectNoScriptError(home);
  });

  it("'Iniciar sesión' of that line pressed while a log-in request is out is the same journey asked for again: the request is kept, its button stays off, and its answer (a refusal, or an approval) is applied", async () => {
    for (const approved of [false, true]) {
      const home = await boot({ address: LINK_ERROR });
      await home.click("[data-link-error-retry]");
      const release = home.hold("password");
      const submit = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-password-submit]");
      home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
      home.type("[data-urbano-signin-panel] [data-password]", approved ? ACCOUNT.password : "otra-clave-que-no-es");
      await home.click("[data-urbano-signin-panel] [data-password-submit]");
      expect(submit().disabled, `${approved}`).toBe(true);
      await home.click("[data-link-error-retry]");
      expect(home.panelShown(), `${approved}`).toBe(true);
      expect(home.panelText(), `${approved}`).toContain(LOG_IN_FORM);
      expect(address(home), `${approved}`).toBe(ACCOUNT.email);
      expect(submit().disabled, `${approved}`).toBe(true); // the request is still on its way
      await release();
      await tick(40);
      if (approved) {
        expect(home.account()).toBe("signed-in");
        expect(home.panelShown()).toBe(false);
      } else {
        expect(home.account()).toBe("signed-out");
        expect(submit().disabled).toBe(false);
        expect(panelMessage(home)).toContain("No pudimos iniciar sesión");
      }
      expect(home.calls.password, `${approved}`).toHaveLength(1); // one request, whatever was pressed meanwhile
      expect(home.calls.otp, `${approved}`).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("'Iniciar sesión' of that line pressed while a registration request is out gives that request up: the log-in screen shows with the address and no message, and the late answer (a code sent, or a failure) changes nothing", async () => {
    for (const fails of [false, true]) {
      const home = await boot({ address: LINK_ERROR });
      const release = home.hold("otp");
      await home.asksForCode();
      expect(sendButton(home).disabled, `${fails}`).toBe(true);
      expect(panelMessage(home), `${fails}`).toContain("Enviando tu código de verificación");
      await home.click("[data-link-error-retry]");
      const submit = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-password-submit]");
      expect(home.panelShown(), `${fails}`).toBe(true);
      expect(home.panelText(), `${fails}`).toContain(LOG_IN_FORM);
      expect(address(home), `${fails}`).toBe(ACCOUNT.email);
      expect(inPanel(home, "[data-send]"), `${fails}`).toBeNull(); // nothing of the registration goes on
      expect(submit().disabled, `${fails}`).toBe(false);
      expect(panelMessage(home), `${fails}`).toBe("");
      if (fails) home.otpFails();
      await release();
      await tick(40);
      expect(home.panelText(), `${fails}`).toContain(LOG_IN_FORM); // not the code screen
      expect(inPanel(home, "[data-code]"), `${fails}`).toBeNull();
      expect(panelMessage(home), `${fails}`).toBe("");
      expect(submit().disabled, `${fails}`).toBe(false);
      expect(home.account(), `${fails}`).toBe("signed-out");
      expect(home.calls.otp, `${fails}`).toEqual([{ email: "persona@example.com", create: true }]);
      expect(home.calls.password, `${fails}`).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("'Iniciar sesión' of that line pressed while a name is being saved keeps 'Continuar' off until the answer, and does not hold it off after the answer", async () => {
    const next = (home: Home) => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-continue]");
    for (const refused of [false, true]) {
      const home = await boot({ who: "unfinished", address: LINK_ERROR });
      await home.click(".finish-line button");
      home.type("[data-urbano-signin-panel] [data-display-name]", "Nombre Escrito");
      home.type("[data-urbano-signin-panel] [data-new-password]", ACCOUNT.password);
      home.type("[data-urbano-signin-panel] [data-new-password-confirm]", ACCOUNT.password);
      if (refused) home.nameRefused();
      const release = home.hold("member");
      await home.click("[data-urbano-signin-panel] [data-continue]");
      expect(next(home).disabled, `${refused}`).toBe(true);
      await home.click("[data-link-error-retry]"); // the client draws the name step again: the page puts the button back off
      expect(home.panelShown(), `${refused}`).toBe(true);
      expect(next(home).disabled, `${refused}`).toBe(true);
      await release();
      await tick(60);
      if (refused) {
        expect(home.account(), `${refused}`).not.toBe("signed-in");
        expect(next(home).disabled, `${refused}`).toBe(false); // the answer is in: nothing is held off any more
        await home.click("[data-link-error-retry]");
        expect(next(home).disabled, `${refused}`).toBe(false);
      } else {
        expect(home.account()).toBe("signed-in");
        expect(home.panelShown()).toBe(false);
      }
      expect(home.calls.memberWrites, `${refused}`).toBe(1); // one name request, whatever was pressed meanwhile
      expectNoScriptError(home);
    }
  });

  it("the first screen of a journey opened over one that was left carries no message of it: a refused log-in, a registration request that was given up, and the late answer of that request changes nothing", async () => {
    // a refused log-in leaves its refusal on the screen; 'Crear cuenta' then opens a registration form that says nothing
    for (const route of ["menu", "account"] as const) {
      const refused = await boot();
      await refused.logsIn(".account-btn", "otra-clave-que-no-es");
      expect(panelMessage(refused), route).toContain("No pudimos iniciar sesión");
      await press(refused, route, "register");
      expect(refused.panelText(), route).toContain(REGISTER_FORM);
      expect(panelMessage(refused), route).toBe("");
      expect(address(refused), route).toBe(ACCOUNT.email);
      expectNoScriptError(refused);
    }

    // a registration request that is out when another caller of the shared client asks for the log-in journey ('Iniciar sesión' of this
    // page keeps such a request, so the client is asked directly): the log-in screen does not carry 'Enviando tu código...' for ever
    for (const fails of [false, true]) {
      const home = await boot();
      const release = home.hold("otp");
      await home.asksForCode();
      expect(panelMessage(home), `${fails}`).toBe("Enviando tu código de verificación...");
      home.win.eval('UrbanoAuth.openSignIn({ mode: "login" })');
      expect(home.panelText(), `${fails}`).toContain(LOG_IN_FORM);
      expect(panelMessage(home), `${fails}`).toBe("");
      if (fails) home.otpFails();
      await release();
      expect(home.panelText(), `${fails}`).toContain(LOG_IN_FORM); // the old request answered: not the code screen
      expect(inPanel(home, "[data-code]"), `${fails}`).toBeNull();
      expect(panelMessage(home), `${fails}`).toBe(""); // neither "Algo salió mal" nor anything else of that request
      expect(home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-password-submit]").disabled, `${fails}`).toBe(false);
      expect(home.calls.otp, `${fails}`).toEqual([{ email: "persona@example.com", create: true }]);
      expectNoScriptError(home);
    }
  });

  it("a verification code waiting to be typed: 'Crear cuenta' and 'Iniciar sesión' both reopen the panel on it, and a resend still asks to register", async () => {
    for (const [route, action] of [["menu", "register"], ["menu", "login"], ["account", "login"]] as const) {
      const home = await boot();
      await home.asksForCode();
      await home.click(home.doc.body);
      const later = home.win.Date.now() + 120_000; // past the wait before a code can be sent again
      home.win.Date.now = () => later;
      await press(home, route, action);
      expect(home.panelText(), `${route} ${action}`).toContain(REGISTER_CODE);
      expect(inPanel(home, "[data-password]"), action).toBeNull();
      await home.click("[data-urbano-signin-panel] [data-resend]");
      await tick(30);
      expect(home.calls.otp.map((call) => call.create), action).toEqual([true, true]);
      expect(home.calls.password, action).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("'Crear cuenta' pressed on the log-in screen opens the registration form with the address kept, and 'Iniciar sesión' pressed on the registration form (no code on its way) opens the log-in screen with it; neither sends anything", async () => {
    for (const route of ["menu", "account"] as const) {
      const home = await boot();
      await press(home, route, "login");
      expect(home.panelShown(), route).toBe(true);
      expect(home.panelText(), route).toContain(LOG_IN_FORM);
      home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
      home.type("[data-urbano-signin-panel] [data-password]", "una-clave-que-no-se-envia");

      await press(home, route, "register"); // the other journey: the old one is left, the address is not
      expect(home.panelShown(), route).toBe(true);
      expect(home.panelText(), route).toContain(REGISTER_FORM);
      expect(home.panelText(), route).not.toContain(LOG_IN_FORM);
      expect(address(home), route).toBe(ACCOUNT.email);
      expect(inPanel(home, "[data-password]"), route).toBeNull(); // what was typed as a password goes nowhere
      expect(inPanel(home, "[data-code]"), route).toBeNull();
      expect(sendButton(home).disabled, route).toBe(false);

      await press(home, route, "register"); // the same journey asked for again: it stays
      expect(home.panelText(), route).toContain(REGISTER_FORM);
      expect(address(home), route).toBe(ACCOUNT.email);

      await press(home, route, "login"); // no code is on its way: back to the log-in screen, again with the address
      expect(home.panelShown(), route).toBe(true);
      expect(home.panelText(), route).toContain(LOG_IN_FORM);
      expect(home.panelText(), route).not.toContain(REGISTER_FORM);
      expect(address(home), route).toBe(ACCOUNT.email);
      expect(home.$<HTMLInputElement>("[data-urbano-signin-panel] [data-password]").value, route).toBe(""); // a password is never carried across
      expect(inPanel(home, "[data-send]"), route).toBeNull();
      expect(inPanel(home, "[data-code]"), route).toBeNull();

      await press(home, route, "login"); // and again the same one
      expect(home.panelText(), route).toContain(LOG_IN_FORM);
      expect(address(home), route).toBe(ACCOUNT.email);

      // nothing was sent by any of those presses, and nobody was made
      expect(home.calls.otp, route).toEqual([]);
      expect(home.calls.password, route).toEqual([]);
      expect(home.calls.signUp, route).toBe(0);
      expectNoScriptError(home);
    }
  });

  it("once a journey is over (logged in or registered, then signed out) the next 'Iniciar sesión' or 'Crear cuenta' opens that journey's first screen, empty, not the old screens", async () => {
    const signOut = async (home: Home) => {
      await home.click(".account-btn");
      await home.click('#account-sheet [data-account-action="signout"]');
      await tick(80);
      expect(home.account()).toBe("signed-out");
    };
    // logged in with a password, then signed out
    const byPassword = await boot();
    await byPassword.logsIn();
    expect(byPassword.account()).toBe("signed-in");
    await signOut(byPassword);
    await byPassword.openFromHeader("login");
    expect(byPassword.panelShown()).toBe(true);
    expect(byPassword.panelText()).toContain(LOG_IN_FORM);
    expect(address(byPassword)).toBe(""); // not the previous person's address
    expect(byPassword.$<HTMLInputElement>("[data-urbano-signin-panel] [data-password]").value).toBe("");
    expectNoScriptError(byPassword);

    // registered (an address that already has an account: 'welcome back'), then signed out
    const byCode = await boot();
    await byCode.asksForCode();
    byCode.type("[data-urbano-signin-panel] [data-code]", "123456");
    await byCode.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(byCode.account()).toBe("signed-in");
    await byCode.click("[data-urbano-signin-panel] [data-welcome-continue]");
    expect(byCode.panelShown()).toBe(false);
    await signOut(byCode);
    await byCode.openFromHeader("register");
    expect(byCode.panelShown()).toBe(true);
    expect(byCode.panelText()).toContain(REGISTER_FORM);
    expect(inPanel(byCode, "[data-code]")).toBeNull();
    expect(inPanel(byCode, "[data-welcome-continue]")).toBeNull();
    expect(address(byCode)).toBe("");
    expectNoScriptError(byCode);
  });

  it("also when the sign-in came from somewhere else while the code screen (or the log-in screen) was up", async () => {
    const waiting = await boot();
    await waiting.asksForCode();
    await waiting.becomes("member"); // another tab, or the link in the email
    await waiting.becomes("nobody");
    await waiting.openFromHeader("register");
    expect(waiting.panelText()).toContain(REGISTER_FORM);
    expect(inPanel(waiting, "[data-code]")).toBeNull();
    expect(address(waiting)).toBe("");
    expectNoScriptError(waiting);

    const typing = await boot();
    await typing.openFromHeader("login");
    typing.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    typing.type("[data-urbano-signin-panel] [data-password]", "una-clave-que-no-se-envia");
    expect(passwordsLeft(typing)).toHaveLength(1); // (the page's fields do show the password that was typed)
    await typing.becomes("member");
    expect(passwordsLeft(typing)).toEqual([]); // right after the sign-in, before anything opens the panel again: no field of the page holds it
    await typing.becomes("nobody");
    await typing.openFromHeader("login");
    expect(typing.panelText()).toContain(LOG_IN_FORM);
    expect(address(typing)).toBe("");
    expect(typing.$<HTMLInputElement>("[data-urbano-signin-panel] [data-password]").value).toBe("");
    expect(typing.calls.password).toEqual([]);
    expectNoScriptError(typing);
  });

  it("signed in from somewhere else while the panel still asks (the e-mailed link, in another tab): the panel is put away, and nothing typed stays in it", async () => {
    const waiting = await boot(); // a registration whose code is on its way
    await waiting.asksForCode();
    const typing = await boot(); // the log-in screen, nothing sent yet
    await typing.openFromHeader("login");
    typing.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    typing.type("[data-urbano-signin-panel] [data-password]", "una-clave-que-no-se-envia");
    expect(passwordsLeft(typing)).toHaveLength(1); // (the page's fields do show the password that was typed)
    const starting = await boot(); // the registration form, nothing sent yet
    await starting.openFromHeader("register");
    for (const home of [waiting, typing, starting]) {
      expect(home.panelShown()).toBe(true);
      expect(home.backdrop()!.style.display).toBe("block");
      await home.becomes("member");
      expect(home.account()).toBe("signed-in");
      expect(home.panelShown()).toBe(false);
      expect(home.backdrop()!.style.display).toBe("none");
      // a password typed before the panel was put away does not wait inside it: right now, with nothing opened again, no field of the page
      // (the hidden window included) holds one
      expect(passwordsLeft(home)).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("the panel's own verification is not taken for somebody else's: 'welcome back' still shows", async () => {
    const home = await boot();
    await home.asksForCode(); // an address that already has an account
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

  it("on a computer, changing the language leaves the panel up with what was typed (a code, or an address and a password)", async () => {
    const home = await boot({ computer: true });
    await home.asksForCode();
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

    const logIn = await boot({ computer: true });
    await logIn.openFromHeader("login");
    logIn.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    logIn.type("[data-urbano-signin-panel] [data-password]", "una-clave-a-medias");
    await logIn.click(".lang-trigger");
    await logIn.click('#lang-pop [data-lang="en"]');
    expect(logIn.panelShown()).toBe(true);
    expect(logIn.panelText()).toContain("Set or recover my password");
    expect(address(logIn)).toBe(ACCOUNT.email);
    expect(logIn.$<HTMLInputElement>("[data-urbano-signin-panel] [data-password]").value).toBe("una-clave-a-medias");
    expect(logIn.calls.password).toEqual([]);
    expectNoScriptError(logIn);
  });

  it("on a phone the language is in the menu: opening and closing it leaves the panel and what was typed", async () => {
    const home = await boot();
    await home.asksForCode();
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

    const logIn = await boot();
    await logIn.openFromHeader("login");
    logIn.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    logIn.type("[data-urbano-signin-panel] [data-password]", "una-clave-a-medias");
    await logIn.click(".menu-btn");
    await logIn.click('.menu-lang [data-lang="en"]');
    await logIn.click("[data-menu-close]");
    expect(logIn.panelShown()).toBe(true);
    expect(logIn.panelText()).toContain("Set or recover my password");
    expect(address(logIn)).toBe(ACCOUNT.email);
    expect(logIn.$<HTMLInputElement>("[data-urbano-signin-panel] [data-password]").value).toBe("una-clave-a-medias");
    expect(logIn.calls.password).toEqual([]);
    expectNoScriptError(logIn);
  });

  it("the account button puts an open panel away, and the next press opens the sign-in window again", async () => {
    const home = await boot();
    await home.openFromHeader("login");
    expect(home.panelShown()).toBe(true);
    await home.click(".account-btn");
    expect(home.panelShown()).toBe(false);
    expect(home.backdrop()!.style.display).toBe("none");
    expect(home.$("#account-sheet").hidden).toBe(true);
    await home.click(".account-btn");
    expect(home.panelShown()).toBe(true);
    expect(home.panelText()).toContain(LOG_IN_FORM);
    expect(home.$("#account-sheet").hidden).toBe(true);
    expectNoScriptError(home);
  });

  it("Escape puts the panel away and returns the keyboard to the account button, on a computer too", async () => {
    const phone = await boot();
    await phone.openFromHeader("login");
    phone.key(phone.doc, "Escape");
    expect(phone.panelShown()).toBe(false);
    expect(phone.backdrop()!.style.display).toBe("none");
    expect(phone.focused()).toBe(phone.$(".account-btn"));

    const computer = await boot({ computer: true });
    await computer.openFromHeader("login");
    computer.key(computer.doc, "Escape");
    expect(computer.panelShown()).toBe(false);
    expect(computer.focused()).toBe(computer.$(".account-btn"));
    expectNoScriptError(phone);
    expectNoScriptError(computer);
  });

  it("Escape with the menu on top of the panel closes the menu and leaves the panel (the menu goes first)", async () => {
    const under = await boot();
    await under.openFromHeader("login");
    await under.click(".menu-btn");
    under.key(under.doc, "Escape"); // the menu is on top: it goes, the panel under it stays
    expect(under.$("#menu").hidden).toBe(true);
    expect(under.panelShown()).toBe(true);
    expect(under.focused()).toBe(under.$(".menu-btn"));
    expectNoScriptError(under);
  });

  it("Escape also puts away the client's 'welcome back' screen, which its own button does not toggle", async () => {
    const home = await boot();
    await home.asksForCode(); // an address that already has an account
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(home.panelShown()).toBe(true);
    expect(home.$("[data-urbano-signin-panel] [data-welcome-continue]")).not.toBeNull();
    expect(home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-close]").hidden).toBe(true); // that screen is left with its own button
    home.key(home.doc, "Escape");
    expect(home.panelShown()).toBe(false);
    expect(home.focused()).toBe(home.$(".account-btn"));
    expectNoScriptError(home);
  });

  it("a tap on a card closes the panel without following the card's link; otherwise links work as always", async () => {
    const home = await boot();
    const openPanel = async () => {
      await home.openFromHeader("login");
      expect(home.panelShown()).toBe(true);
    };
    await openPanel();
    expect(await home.pressLink(".xp-score .xp-cta")).toBe(false);
    expect(home.panelShown()).toBe(false);
    expect(await home.pressLink(".xp-score .xp-cta")).toBe(true); // nothing open: the link is followed
    for (const card of [".xp-poker .xp-cta", ".xp-trivia .xp-cta", ".xp-voting .voting-actions a", '.game a[href="/sala.html?juego=papelitos"]', '.game a[href="/towers.html"]']) {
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
      await home.openFromHeader("login");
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
    expect(home.words(home.$("#account-sheet .account-choices"))).toBe("Ver mi perfil Cerrar sesión Acceso admin");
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
    await home.openFromHeader("login");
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
    await computer.asksForCode();
    await computer.click(".lang-trigger");
    await computer.click("#lang-pop");
    expect(computer.panelShown()).toBe(true);
    expect(computer.$("#lang-pop").hidden).toBe(false);
    const phone = await boot();
    await phone.asksForCode();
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

  it("while a code is being checked or sent again, 'Iniciar sesión' and 'Crear cuenta' keep that screen, with 'Verificar' off until the answer; once it is answered the code still waiting is not thrown away either", async () => {
    for (const out of ["verifyServer", "otp"] as const) {
      const home = await boot();
      await home.asksForCode();
      home.type("[data-urbano-signin-panel] [data-code]", "123456");
      const later = home.win.Date.now() + 120_000; // past the wait before a code can be sent again
      home.win.Date.now = () => later;
      const release = home.hold(out);
      await home.click(`[data-urbano-signin-panel] [data-${out === "otp" ? "resend" : "verify"}]`);
      const verify = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-verify]");
      expect(verify().disabled, out).toBe(true);
      for (const action of ["login", "register"] as const) {
        if (action === "login") await home.openFromHeader("login"); // puts the panel away, then opens it
        else await createAccount(home, "menu");
        expect(home.panelShown(), `${out} ${action}`).toBe(true);
        expect(home.panelText(), `${out} ${action}`).toContain(REGISTER_CODE);
        expect(verify().disabled, `${out} ${action}`).toBe(true);
      }
      await createAccount(home, "menu");
      expect(home.panelShown(), out).toBe(true);
      expect(home.panelText(), out).toContain(REGISTER_CODE);
      await release();
      await tick(80);
      if (out === "verifyServer") expect(home.account()).toBe("signed-in");
      else {
        expect(verify().disabled).toBe(false); // the answer is in: nothing is held off any more
        for (const [route, action] of [["account", "login"], ["menu", "register"], ["menu", "login"]] as const) {
          await press(home, route, action);
          expect(home.panelText(), `${route} ${action}`).toContain(REGISTER_CODE); // the code is still on its way: the panel reopens on it
          expect(inPanel(home, "[data-password]"), action).toBeNull();
        }
        // the person leaves it with the panel's own button, and then the other journey is theirs to open
        await home.click("[data-urbano-signin-panel] [data-change]");
        expect(home.panelText()).toContain(REGISTER_FORM);
        expect(address(home)).toBe(ACCOUNT.email);
        await press(home, "account", "login");
        expect(home.panelText()).toContain(LOG_IN_FORM);
        expect(address(home)).toBe(ACCOUNT.email);
      }
      expect(home.calls.password, out).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("a name still being saved keeps 'Continuar' off when the panel is opened again, and the password asked for with it is sent once", async () => {
    const home = await boot({ who: "unfinished" });
    await home.click(".finish-line button");
    home.type("[data-urbano-signin-panel] [data-display-name]", "Nombre Escrito");
    home.type("[data-urbano-signin-panel] [data-new-password]", ACCOUNT.password);
    home.type("[data-urbano-signin-panel] [data-new-password-confirm]", ACCOUNT.password);
    const release = home.hold("member");
    await home.click("[data-urbano-signin-panel] [data-continue]");
    const next = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-continue]");
    expect(next().disabled).toBe(true);
    expect(home.calls.newPassword).toEqual([ACCOUNT.password]); // the password went first; the name is the request that is out
    await home.click(home.doc.body);
    expect(home.panelShown()).toBe(false);
    await home.click(".finish-line button");
    expect(home.panelShown()).toBe(true);
    expect(next().disabled).toBe(true);
    await release();
    await tick(80);
    expect(home.account()).toBe("signed-in");
    expect(home.panelShown()).toBe(false);
    expect(home.calls.newPassword).toEqual([ACCOUNT.password]);
    expect(home.calls.order).toEqual(["password", "name"]);
    expectNoScriptError(home);
  });

  it("after a read that failed (the connection was down as the page loaded), pressing Entrar reads again: the person who was signed in all along is shown, with no log-in form", async () => {
    const home = await boot({ who: "member", offlineAtLoad: true });
    expect(home.account()).toBe("signed-out");
    home.connection(true);
    await home.click(".account-btn");
    await tick(80);
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expect(home.panelShown()).toBe(false);
    expect(home.calls.password).toEqual([]);
    expect(home.calls.otp).toEqual([]);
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

describe("logging in with a password and creating an account, from the header, with the real shared client", () => {
  const field = (home: Home, selector: string) => home.$<HTMLInputElement>(`[data-urbano-signin-panel] ${selector}`);
  const A_NAME = "Nombre Escrito";
  /** From 'Crear cuenta' to the step that asks for the name (and, here, a password), for a person whose address is new. */
  const reachesNameStep = async (home: Home) => {
    await home.asksForCode();
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
  };
  const fillsNameStep = (home: Home, name: string, password: string, confirmation = password) => {
    home.type("[data-urbano-signin-panel] [data-display-name]", name);
    home.type("[data-urbano-signin-panel] [data-new-password]", password);
    home.type("[data-urbano-signin-panel] [data-new-password-confirm]", confirmation);
  };

  it("the right address and password sign in: the panel and the dimming behind it go away, the header names the person, and no code is asked for, no account made, no password set", async () => {
    const home = await boot();
    await home.logsIn();
    expect(home.calls.password).toEqual([{ email: ACCOUNT.email, password: ACCOUNT.password }]);
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expect(home.panelShown()).toBe(false);
    expect(home.backdrop()!.style.display).toBe("none");
    expect(home.calls.otp).toEqual([]);
    expect(home.calls.signUp).toBe(0);
    expect(home.calls.newPassword).toEqual([]);
    expect(home.calls.memberWrites).toBe(0);
    expect(passwordsLeft(home)).toEqual([]); // the password does not wait inside the page once it has been used
    expectNoScriptError(home);
  });

  it("a wrong password is refused where it was typed: one request, the address kept, the password field emptied, the same refusal that says where to set one; the right one then signs in", async () => {
    const home = await boot();
    await home.logsIn(".account-btn", "otra-clave-que-no-es");
    expect(home.calls.password).toEqual([{ email: ACCOUNT.email, password: "otra-clave-que-no-es" }]);
    expect(home.panelShown()).toBe(true);
    expect(home.account()).toBe("signed-out");
    expect(panelMessage(home)).toContain("Revisá el correo y la contraseña");
    expect(panelMessage(home)).toContain("Establecer o recuperar mi contraseña");
    expect(panelMessage(home)).not.toMatch(/código/i); // it no longer points to a code
    expect(address(home)).toBe(ACCOUNT.email);
    expect(field(home, "[data-password]").value).toBe("");
    expect(passwordsLeft(home)).toEqual([]);
    expect(home.calls.otp).toEqual([]);
    expect(home.calls.signUp).toBe(0);
    home.type("[data-urbano-signin-panel] [data-password]", ACCOUNT.password);
    await home.click("[data-urbano-signin-panel] [data-password-submit]");
    await tick(30);
    expect(home.calls.password.map((call) => call.password)).toEqual(["otra-clave-que-no-es", ACCOUNT.password]);
    expect(home.account()).toBe("signed-in");
    expect(home.panelShown()).toBe(false);
    expectNoScriptError(home);
  });

  it("nothing is sent without a press or without both fields, and a log-in pressed twice, or again from the header while it is out, is one request that still signs in", async () => {
    const home = await boot();
    await home.openFromHeader("login");
    await home.click("[data-urbano-signin-panel] [data-password-submit]"); // nothing typed
    home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    await home.click("[data-urbano-signin-panel] [data-password-submit]"); // no password
    expect(home.calls.password).toEqual([]);
    expect(home.panelShown()).toBe(true);
    const release = home.hold("password");
    home.type("[data-urbano-signin-panel] [data-password]", ACCOUNT.password);
    await home.click("[data-urbano-signin-panel] [data-password-submit]");
    await home.click("[data-urbano-signin-panel] [data-password-submit]");
    home.key(field(home, "[data-password]"), "Enter");
    await press(home, "menu", "login"); // 'Iniciar sesión' again, from the header, while the request is out
    home.type("[data-urbano-signin-panel] [data-password]", ACCOUNT.password);
    await home.click("[data-urbano-signin-panel] [data-password-submit]");
    home.key(field(home, "[data-password]"), "Enter");
    expect(home.calls.password).toHaveLength(1);
    await release();
    await tick(40);
    expect(home.calls.password).toHaveLength(1);
    expect(home.account()).toBe("signed-in");
    expect(home.panelShown()).toBe(false);
    expect(home.calls.otp).toEqual([]);
    expectNoScriptError(home);
  });

  it("Enter pressed again while a code is being asked for, a code is being checked, or a name and password are being saved is still one request each", async () => {
    const home = await boot({ verifies: "new" });
    // asking for the code
    await press(home, "account", "register");
    home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    const sent = home.hold("otp");
    const addressField = home.$("[data-urbano-signin-panel] [data-contact]");
    home.key(addressField, "Enter");
    home.key(addressField, "Enter");
    await tick(30);
    expect(home.calls.otp).toEqual([{ email: "persona@example.com", create: true }]);
    await sent();
    expect(home.panelText()).toContain(REGISTER_CODE);
    expect(home.calls.otp).toHaveLength(1);
    // checking it
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    const checked = home.hold("verifyServer");
    const codeField = home.$("[data-urbano-signin-panel] [data-code]");
    home.key(codeField, "Enter");
    home.key(codeField, "Enter");
    await tick(30);
    expect(home.calls.verify).toBe(1);
    await checked();
    await tick(80);
    expect(home.calls.verify).toBe(1);
    expect(home.panelText()).toContain("Elegí tu nombre para mostrar");
    // saving the name, with the password chosen for it
    fillsNameStep(home, A_NAME, ACCOUNT.password);
    const saved = home.hold("member");
    for (const selector of ["[data-display-name]", "[data-new-password]", "[data-new-password-confirm]", "[data-display-name]"]) home.key(home.$(`[data-urbano-signin-panel] ${selector}`), "Enter");
    await tick(30);
    expect(home.calls.newPassword).toEqual([ACCOUNT.password]);
    await saved();
    await tick(80);
    expect(home.calls.order).toEqual(["password", "name"]);
    expect(home.calls.memberWrites).toBe(1);
    expect(home.calls.newPassword).toEqual([ACCOUNT.password]);
    expect(home.account()).toBe("signed-in");
    expectNoScriptError(home);
  });

  it("a log-in pressed again from the header while it is out keeps its button off: the request is still on its way", async () => {
    const home = await boot();
    const release = home.hold("password");
    await home.logsIn();
    const submit = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-password-submit]");
    expect(submit().disabled).toBe(true);
    await press(home, "menu", "login"); // 'Iniciar sesión' again: the client draws its screen again
    expect(home.panelText()).toContain(LOG_IN_FORM);
    expect(submit().disabled).toBe(true); // as for a code being asked for, checked or a name being saved: nothing offers a press that would do nothing
    await press(home, "account", "login");
    expect(submit().disabled).toBe(true);
    expect(home.calls.password).toHaveLength(1);
    await release();
    await tick(40);
    expect(home.account()).toBe("signed-in");
    expect(home.calls.password).toHaveLength(1);
    expectNoScriptError(home);
  });

  it("'Crear cuenta' pressed from the header while a log-in request is out gives that request up: the registration form opens with the address and no message, and the late answer changes nothing", async () => {
    for (const approved of [false, true]) {
      const home = await boot();
      const release = home.hold("password");
      await home.logsIn(".account-btn", approved ? ACCOUNT.password : "otra-clave-que-no-es");
      expect(home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-password-submit]").disabled, `${approved}`).toBe(true);
      await press(home, "menu", "register");
      expect(home.panelText(), `${approved}`).toContain(REGISTER_FORM);
      expect(address(home), `${approved}`).toBe(ACCOUNT.email);
      expect(inPanel(home, "[data-password]"), `${approved}`).toBeNull();
      expect(sendButton(home).disabled, `${approved}`).toBe(false);
      expect(panelMessage(home), `${approved}`).toBe("");
      await release();
      await tick(40);
      if (approved) {
        expect(home.account()).toBe("signed-in"); // the service did sign them in; the answer is not drawn on the registration form
        expect(home.panelShown()).toBe(false);
      } else {
        expect(home.account()).toBe("signed-out");
        expect(home.panelText()).toContain(REGISTER_FORM);
        expect(panelMessage(home)).toBe("");
        expect(sendButton(home).disabled).toBe(false);
      }
      expect(home.calls.password, `${approved}`).toHaveLength(1);
      expect(home.calls.otp, `${approved}`).toEqual([]);
      expectNoScriptError(home);
    }
  });

  it("a late answer to a request that was given up does not switch the new journey's button back on, and says nothing on its screen: a registration request given up for a log-in that is out", async () => {
    for (const fails of [false, true]) {
      const home = await boot();
      const answerOld = home.hold("otp");
      await home.asksForCode(); // a registration request is out
      await home.click("[data-urbano-signin-panel] [data-switch-mode]"); // "Ya tengo una cuenta": that request is given up
      expect(home.panelText(), `${fails}`).toContain(LOG_IN_FORM);
      expect(panelMessage(home), `${fails}`).toBe("");
      home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
      home.type("[data-urbano-signin-panel] [data-password]", ACCOUNT.password);
      const answerNew = home.hold("password");
      const submit = () => home.$<HTMLButtonElement>("[data-urbano-signin-panel] [data-password-submit]");
      await home.click("[data-urbano-signin-panel] [data-password-submit]");
      expect(submit().disabled, `${fails}`).toBe(true);
      if (fails) home.otpFails();
      await answerOld(); // the old request answers late (a code sent, or a failure)
      expect(submit().disabled, `${fails}`).toBe(true); // it says nothing about this one
      expect(home.panelText(), `${fails}`).toContain(LOG_IN_FORM);
      expect(inPanel(home, "[data-code]"), `${fails}`).toBeNull();
      expect(panelMessage(home), `${fails}`).toBe(""); // not "Algo salió mal" (the failure of a request that is no longer this screen's)
      await home.click("[data-urbano-signin-panel] [data-password-submit]");
      home.key(field(home, "[data-password]"), "Enter");
      expect(home.calls.password, `${fails}`).toHaveLength(1);
      await answerNew();
      await tick(40);
      expect(home.calls.password, `${fails}`).toHaveLength(1);
      expect(home.calls.otp, `${fails}`).toEqual([{ email: "persona@example.com", create: true }]);
      expect(home.account(), `${fails}`).toBe("signed-in");
      expectNoScriptError(home);
    }
  });

  it("the other way round: a log-in request given up for a registration request that is out; the late answer of the log-in (refused) does not switch the send button back on and does not replace the message of the registration", async () => {
    const home = await boot();
    const answerOld = home.hold("password");
    await home.logsIn(".account-btn", "otra-clave-que-no-es"); // a log-in request is out
    await home.click("[data-urbano-signin-panel] [data-switch-mode]"); // "Crear una cuenta en su lugar": that request is given up
    expect(home.panelText()).toContain(REGISTER_FORM);
    expect(address(home)).toBe(ACCOUNT.email);
    const answerNew = home.hold("otp");
    await home.click("[data-urbano-signin-panel] [data-send]"); // a registration request is out now
    expect(sendButton(home).disabled).toBe(true);
    expect(panelMessage(home)).toBe("Enviando tu código de verificación...");
    await answerOld(); // the old log-in answers late: refused
    expect(sendButton(home).disabled).toBe(true); // it says nothing about this one
    expect(panelMessage(home)).toBe("Enviando tu código de verificación..."); // not "No pudimos iniciar sesión..."
    expect(home.panelText()).toContain(REGISTER_FORM);
    expect(home.account()).toBe("signed-out");
    home.key(home.$("[data-urbano-signin-panel] [data-contact]"), "Enter"); // another press of the same request is still one request
    await home.click("[data-urbano-signin-panel] [data-send]");
    expect(home.calls.otp).toEqual([{ email: "persona@example.com", create: true }]);
    await answerNew();
    expect(home.panelText()).toContain(REGISTER_CODE);
    expect(home.calls.otp).toEqual([{ email: "persona@example.com", create: true }]);
    expect(home.calls.password).toHaveLength(1);
    expectNoScriptError(home);
  });

  it("an account with no name yet that logs in with its password is asked for the name only (no password again, none set), and the panel goes away when it is saved", async () => {
    const home = await boot({ passwordAccount: "unfinished" });
    await home.logsIn();
    expect(home.panelShown()).toBe(true);
    expect(home.panelText()).toContain("Encontramos tu acceso pero no una cuenta terminada");
    expect(inPanel(home, "[data-display-name]")).not.toBeNull();
    expect(inPanel(home, "[data-new-password]")).toBeNull();
    expect(inPanel(home, "[data-new-password-confirm]")).toBeNull();
    home.type("[data-urbano-signin-panel] [data-display-name]", A_NAME);
    await home.click("[data-urbano-signin-panel] [data-continue]");
    await tick(60);
    expect(home.account()).toBe("signed-in");
    expect(home.panelShown()).toBe(false);
    expect(home.backdrop()!.style.display).toBe("none");
    expect(home.calls.newPassword).toEqual([]);
    expect(home.calls.order).toEqual(["name"]);
    expect(home.calls.otp).toEqual([]);
    expectNoScriptError(home);
  });

  it("the panel is a window in the middle of the screen over a dimming layer that follows it: a press on the layer closes it, Escape closes it, Tab stays inside it", async () => {
    const home = await boot();
    const open = async () => {
      await home.openFromHeader("login");
    };
    await open();
    const window_ = home.panel()!;
    const layer = home.backdrop()!;
    expect(window_.getAttribute("role")).toBe("dialog");
    expect(window_.style.position).toBe("fixed");
    expect([window_.style.top, window_.style.left, window_.style.transform]).toEqual(["50%", "50%", "translate(-50%, -50%)"]);
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(window_.nextElementSibling).toBe(layer); // right after the window, in the header's anchor box
    expect(window_.parentElement).toBe(home.$(".auth-anchor"));
    expect(window_.previousElementSibling).toBe(home.$("#btn-signin"));
    expect([window_.style.display, layer.style.display]).toEqual(["block", "block"]);
    // a press on the layer is a press outside
    await home.click(layer);
    expect([window_.style.display, layer.style.display]).toEqual(["none", "none"]);
    // Escape
    await open();
    expect([window_.style.display, layer.style.display]).toEqual(["block", "block"]);
    home.key(home.doc, "Escape");
    expect([window_.style.display, layer.style.display]).toEqual(["none", "none"]);
    // Tab goes round inside it
    await open();
    const items = Array.from(window_.querySelectorAll("a[href], button:not([disabled]), input:not([disabled])")) as HTMLElement[];
    expect(items.length).toBeGreaterThan(4);
    const [first, last] = [items[0], items[items.length - 1]];
    last.focus();
    expect(home.key(last, "Tab").defaultPrevented).toBe(true);
    expect(home.focused()).toBe(first);
    expect(home.key(first, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(home.focused()).toBe(last);
    // and what is inside it is never taken for a press outside
    await home.click(window_);
    expect(window_.style.display).toBe("block");
    expectNoScriptError(home);
  });

  it("a password typed and left, with the panel put away by a press outside, the dimming layer, the close button, Escape or the account button, is emptied at once: its field is still in the hidden window, empty, and nothing else in the page holds it", async () => {
    const closings: Array<[string, (home: Home) => unknown]> = [
      ["a press outside", (home) => home.click(home.doc.body)],
      ["the dimming layer", (home) => home.click(home.backdrop()!)],
      ["the window's close button", (home) => home.click("[data-urbano-signin-panel] [data-close]")],
      ["Escape", (home) => home.key(home.doc, "Escape")],
      ["the account button", (home) => home.click(".account-btn")],
    ];
    for (const [how, close] of closings) {
      const home = await boot();
      await home.openFromHeader("login");
      home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
      home.type("[data-urbano-signin-panel] [data-password]", "una-clave-que-no-se-envia");
      expect(field(home, "[data-password]").value, how).toBe("una-clave-que-no-se-envia");
      expect(passwordsLeft(home), how).toHaveLength(1); // (the scan does see it while it is typed)
      await close(home);
      expect(home.panelShown(), how).toBe(false);
      // right now, before anything opens the panel again: the window is hidden, not drawn anew, so it is its own fields that were emptied
      expect(inPanel(home, "[data-password]"), how).not.toBeNull();
      expect(field(home, "[data-password]").value, how).toBe("");
      expect(passwordsLeft(home), how).toEqual([]);
      expect(home.calls.password, how).toEqual([]); // nothing was sent by leaving
      expectNoScriptError(home);
    }
    // the password and its confirmation asked for with the name
    const fresh = await boot({ verifies: "new" });
    await reachesNameStep(fresh);
    fillsNameStep(fresh, A_NAME, ACCOUNT.password);
    expect(passwordsLeft(fresh)).toHaveLength(2);
    await fresh.click(fresh.doc.body);
    expect(fresh.panelShown()).toBe(false);
    expect(inPanel(fresh, "[data-new-password]")).not.toBeNull();
    expect(field(fresh, "[data-new-password]").value).toBe("");
    expect(field(fresh, "[data-new-password-confirm]").value).toBe("");
    expect(passwordsLeft(fresh)).toEqual([]);
    expect(fresh.calls.newPassword).toEqual([]);
    expectNoScriptError(fresh);
  });

  it("'Acceso admin' is a quiet link to /admin.html at the bottom of the log-in screen and of the first screen of 'Crear cuenta', and of no other screen; a press on it is not held back by the page", async () => {
    const home = await boot();
    const links = () => home.$$("[data-urbano-signin-panel] a[data-admin-access]");
    const only = () => {
      expect(links()).toHaveLength(1);
      expect(links()[0].getAttribute("href")).toBe("/admin.html");
      expect(home.words(links()[0])).toBe("Acceso admin");
      expect(home.panel()!.lastElementChild).toBe(links()[0]); // at the very bottom
    };
    await press(home, "account", "login");
    expect(home.panelText()).toContain(LOG_IN_FORM);
    only();
    expect(await home.pressLink("[data-urbano-signin-panel] [data-admin-access]")).toBe(true); // the link is followed, not swallowed by the Home
    await press(home, "account", "register");
    expect(home.panelText()).toContain(REGISTER_FORM);
    only();
    home.type("[data-urbano-signin-panel] [data-contact]", ACCOUNT.email);
    await home.click("[data-urbano-signin-panel] [data-send]");
    await tick(30);
    expect(home.panelText()).toContain(REGISTER_CODE);
    expect(links()).toHaveLength(0); // the code screen
    home.type("[data-urbano-signin-panel] [data-code]", "123456");
    await home.click("[data-urbano-signin-panel] [data-verify]");
    await tick(80);
    expect(inPanel(home, "[data-welcome-continue]")).not.toBeNull();
    expect(links()).toHaveLength(0); // 'welcome back'
    await home.click("[data-urbano-signin-panel] [data-welcome-continue]");
    expectNoScriptError(home);

    const fresh = await boot({ verifies: "new" });
    await reachesNameStep(fresh);
    expect(inPanel(fresh, "[data-display-name]")).not.toBeNull();
    expect(fresh.$$("[data-urbano-signin-panel] a[data-admin-access]")).toHaveLength(0); // the name step
    expectNoScriptError(fresh);

    const english = await boot();
    await press(english, "account", "login");
    await english.click(".menu-btn");
    await english.click('.menu-lang [data-lang="en"]');
    await english.click("[data-menu-close]");
    expect(english.words(english.$("[data-urbano-signin-panel] a[data-admin-access]"))).toBe("Admin access");
    expectNoScriptError(english);
  });

  it("creating an account for a new address: the code, then the name with a password chosen twice; the password is checked here before anything is sent, set first, and only then is the name saved", async () => {
    const home = await boot({ verifies: "new" });
    await reachesNameStep(home);
    expect(home.panelShown()).toBe(true);
    expect(home.panelText()).toContain("Elegí tu nombre para mostrar");
    for (const wanted of ["[data-display-name]", "[data-new-password]", "[data-new-password-confirm]", "[data-continue]"]) expect(inPanel(home, wanted), wanted).not.toBeNull();
    expect(home.calls.otp).toEqual([{ email: "persona@example.com", create: true }]);

    fillsNameStep(home, A_NAME, "clave-1ab"); // 9 characters
    await home.click("[data-urbano-signin-panel] [data-continue]");
    expect(panelMessage(home)).toContain("Usá al menos 10 caracteres, con letras y números");
    fillsNameStep(home, A_NAME, ACCOUNT.password, "clave-de-prueba-124");
    await home.click("[data-urbano-signin-panel] [data-continue]");
    expect(panelMessage(home)).toContain("Las contraseñas no coinciden");
    expect(home.calls.newPassword).toEqual([]); // both refused here, before anything was sent
    expect(home.calls.memberWrites).toBe(0);
    expect(home.account()).not.toBe("signed-in");

    // the service refuses the password: nothing is saved, the panel stays on the name step with its message and what was typed
    home.newPasswordFails();
    fillsNameStep(home, A_NAME, ACCOUNT.password);
    await home.click("[data-urbano-signin-panel] [data-continue]");
    await tick(40);
    expect(home.calls.newPassword).toEqual([ACCOUNT.password]);
    expect(home.calls.memberWrites).toBe(0);
    expect(home.panelShown()).toBe(true);
    expect(inPanel(home, "[data-display-name]")).not.toBeNull();
    expect(field(home, "[data-display-name]").value).toBe(A_NAME);
    expect(panelMessage(home)).toContain("Usá al menos 10 caracteres, con letras y números");
    expect(home.account()).not.toBe("signed-in");

    // accepted now: the password goes first and the name after it, and the panel goes away
    home.newPasswordWorks();
    await home.click("[data-urbano-signin-panel] [data-continue]");
    await tick(60);
    expect(home.calls.order).toEqual(["password", "password", "name"]);
    expect(home.calls.memberWrites).toBe(1);
    expect(home.account()).toBe("signed-in");
    expect(home.words(home.$(".enter-btn"))).toBe("Persona A");
    expect(home.panelShown()).toBe(false);
    expect(home.backdrop()!.style.display).toBe("none");
    expect(passwordsLeft(home)).toEqual([]);
    expect(home.calls.signUp).toBe(0);
    expectNoScriptError(home);
  });

  it("if the name is refused after the password was set, the retry saves the name without sending the password again", async () => {
    const home = await boot({ verifies: "new" });
    await reachesNameStep(home);
    home.nameRefused();
    fillsNameStep(home, A_NAME, ACCOUNT.password);
    await home.click("[data-urbano-signin-panel] [data-continue]");
    await tick(40);
    expect(home.calls.newPassword).toEqual([ACCOUNT.password]);
    expect(home.calls.memberWrites).toBe(1);
    expect(home.panelShown()).toBe(true);
    expect(home.account()).not.toBe("signed-in");
    home.nameAccepted();
    await home.click("[data-urbano-signin-panel] [data-continue]"); // the retry: nothing typed again
    await tick(60);
    expect(home.calls.newPassword).toEqual([ACCOUNT.password]); // not sent a second time
    expect(home.calls.order).toEqual(["password", "name", "name"]);
    expect(home.account()).toBe("signed-in");
    expect(home.panelShown()).toBe(false);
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
      const home = await boot(layer === "#account-sheet" ? { who: "member" } : {});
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
      ["Inicio", "/"], ["Experiencias", "/#experiences"], ["Premios", "/rewards.html"],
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
    const home = await boot({ who: "member" });
    await home.click(".account-btn");
    const items = home.$$("#account-sheet a[href], #account-sheet button").filter((e) => !e.closest("[hidden]"));
    expect(items.map((e) => home.words(e) || e.getAttribute("aria-label"))).toEqual(["Cerrar", "Ver mi perfil", "Cerrar sesión", "Acceso admin"]);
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

describe("how do you want to play", () => {
  const shownPanels = (home: Home) => home.$$('[role="tabpanel"]').filter((panel) => !panel.hidden).map((panel) => panel.id);
  const selected = (home: Home) => home.$$('[role="tab"]').map((tab) => [tab.id, tab.getAttribute("aria-selected"), tab.tabIndex]);

  it("starts on 'En grupo'; a press shows only that group's games", async () => {
    const home = await boot();
    expect(shownPanels(home)).toEqual(["panel-mini"]);
    expect(selected(home)).toEqual([["tab-mini", "true", 0], ["tab-duel", "false", -1], ["tab-solo", "false", -1]]);
    await home.click("#tab-solo");
    expect(shownPanels(home)).toEqual(["panel-solo"]);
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

  it("the group tab holds the six party games, each with its own line, in Spanish and in English", async () => {
    const home = await boot();
    const cards = () => home.$$("#panel-mini .game").map((game) => [
      home.words(game.querySelector(".game-name")), home.words(game.querySelector(".game-desc")), home.words(game.querySelector("a")), game.querySelector("a")?.getAttribute("href"),
    ]);
    expect(cards()).toEqual([
      ["URBANO Papelitos", "Equipos, papelitos secretos y tres rondas. El celular solo organiza.", "Jugar: URBANO Papelitos", "/sala.html?juego=papelitos"],
      ["URBANO Impostor", "Todos ven la misma palabra menos el impostor.", "Jugar: URBANO Impostor", "/sala.html?juego=impostor"],
      ["URBANO Pizarrazo", "Uno dibuja en su teléfono y su equipo adivina.", "Jugar: URBANO Pizarrazo", "/sala.html?juego=pizarrazo"],
      ["URBANO Confesiones", "Yo nunca he… Cada «sí» te da una letra de PECADO.", "Jugar: URBANO Confesiones", "/sala.html?juego=confesiones"],
      ["URBANO Pura Paja", "Dos verdades y una mentira: ¿cuál es la pura paja?", "Jugar: URBANO Pura Paja", "/sala.html?juego=pura-paja"],
      ["URBANO Sumazo", "Juntá números iguales y sumá más que los demás.", "Jugar: URBANO Sumazo", "/sala.html?juego=sumazo"],
    ]);
    await home.click('#lang-pop [data-lang="en"]');
    expect(cards().map(([, line, link]) => [line, link])).toEqual([
      ["Teams, secret slips and three rounds. The phone just keeps things organized.", "Play: URBANO Papelitos"],
      ["Everyone sees the same word except the impostor.", "Play: URBANO Impostor"],
      ["One person draws on their phone and their team guesses.", "Play: URBANO Pizarrazo"],
      ["Never have I ever… Every “yes” gives you a letter of PECADO.", "Play: URBANO Confesiones"],
      ["Two truths and a lie: which one is the tall tale?", "Play: URBANO Pura Paja"],
      ["Join equal numbers and add up more than anybody.", "Play: URBANO Sumazo"],
    ]);
  });

  it("offers only what can be played: the minigames open their room, Math a duel room, Towers says it is in English, and what is not ready has no link", async () => {
    const home = await boot();
    const games = home.$$(".game").map((game) => [
      home.words(game.querySelector(".game-name")), home.words(game.querySelector(".chip")), game.querySelector("a")?.getAttribute("href") ?? null, game.querySelectorAll("button").length,
    ]);
    expect(games).toEqual([
      ["URBANO Papelitos", "", "/sala.html?juego=papelitos", 0],
      ["URBANO Impostor", "", "/sala.html?juego=impostor", 0],
      ["URBANO Pizarrazo", "", "/sala.html?juego=pizarrazo", 0],
      ["URBANO Confesiones", "", "/sala.html?juego=confesiones", 0],
      ["URBANO Pura Paja", "", "/sala.html?juego=pura-paja", 0],
      ["URBANO Sumazo", "", "/sala.html?juego=sumazo", 0],
      ["Math", "", "/host.html?experience=duel", 0],
      ["Ajedrez", "", "/ajedrez.html", 0],
      ["Tic Tac Toe", "", "/linea.html?juego=tictactoe", 0],
      ["Quiz", "", "/duelo.html", 0],
      ["Radar", "", "/radar.html", 0],
      ["4 en línea", "", "/linea.html?juego=cuatro", 0],
      ["Cruza", "", "/cruza.html", 0],
      ["URBANO Palabra", "", "/palabra.html", 0],
      ["URBANO Rutas", "", "/rutas.html", 0],
      ["URBANO Towers", "", "/towers.html", 0],
    ]);
    expect(home.words(home.$('.game a[href="/sala.html?juego=papelitos"]'))).toBe("Jugar: URBANO Papelitos");
    expect(home.words(home.$('.game a[href="/sala.html?juego=confesiones"]'))).toBe("Jugar: URBANO Confesiones");
    expect(home.words(home.$('.game a[href="/sala.html?juego=pura-paja"]'))).toBe("Jugar: URBANO Pura Paja");
    expect(home.words(home.$('.game a[href="/sala.html?juego=sumazo"]'))).toBe("Jugar: URBANO Sumazo");
    expect(home.words(home.$('.game a[href="/host.html?experience=duel"]'))).toBe("Crear sala: Math");
    expect(home.doc.body.textContent).not.toMatch(/Con anfitrión|With a host/);
    expect(home.$("#tab-mini .chip")).toBeNull(); // the group can be played: its tab no longer says "Pronto"
    for (const page of ["sala.html", "host.html", "towers.html"]) expect(existsSync(path.join(PUBLIC, page)), page).toBe(true);
    const towers = home.$('.game a[href="/towers.html"]');
    expect(towers.getAttribute("aria-describedby")).toBeNull(); // the page speaks Spanish now: nothing to warn about
    expect(home.words(towers)).toBe("Jugar: URBANO Towers");
    // Competitions: two buttons, how it works and Organizer Access, whose answer is closed until it is pressed (homeCompetitionsEntries.test.ts)
    expect(home.words(home.$(".comp-actions"))).toBe("Descubrí más: URBANO Competitions Acceso de organizador");
    expect(home.$("#comp-denied").hidden).toBe(true);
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
    expect(doc.querySelectorAll(".primary-nav a")).toHaveLength(3);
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

  it("on a computer the header is the phone's: menu button, brand and account button; no links row, no language list, no 'Entrar'", () => {
    const computer = mediaBlock("(min-width: 900px)");
    for (const gone of [".header-row > .primary-nav", ".header-row > .header-tools", ".header-row > .menu-btn", ".header-row > .account-btn", ".menu { display: none; }"]) {
      expect(computer, gone).not.toContain(gone);
    }
    expect(STYLE).toContain(PHONE_ONLY_RULE); // the base rule that hides them now holds at every width
    expect(computer).toMatch(/\.menu-top \{ padding: 10px max\(/); // the menu's close button lands where the menu button was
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

  it("the cards under Minigames keep a space between them at every width, not only on a computer", () => {
    const base = rules(".lower").filter((body) => body.includes("display: grid"));
    expect(base).toHaveLength(1);
    expect(px(base[0], "gap")).toBeGreaterThanOrEqual(12);
    expect(px(base[0], "margin-top")).toBeGreaterThanOrEqual(12);
  });

  it("the game marks are drawn at the size approved (44 px), and the Competitions mark beside its name (36 px, as Voting's)", () => {
    expect(rules(".game-icon img")).toEqual([" width: 44px; height: 44px; "]);
    expect(rules(".comp .xp-logo")).toEqual([" flex: none; width: 36px; height: 36px; margin: 0; filter: none; "]);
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

  it("the shared client's panel is hosted in the header's anchor box, which is never hidden (the window itself is fixed and centered by the client, not placed by this box)", () => {
    // The panel and its dimming layer are written into this box by /urbanoAuth.js, right after the button. A box that is hidden, or that
    // fades, would take them with it. The box keeps its old rules: it holds no size, and the window no longer hangs from it.
    const anchor = rules(".auth-anchor")[0];
    expect(anchor).toMatch(/position: absolute; top: 100%; right: 10px; width: 0; height: 0; color-scheme: light;/);
    for (const body of rules(".auth-anchor")) expect(body).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden|opacity/);
    // nothing on the way up from the box makes a "fixed" window relative to itself instead of to the screen
    for (const selector of [".shell-header", ".auth-anchor", ".header-row"]) for (const body of rules(selector)) expect(body, selector).not.toMatch(/(?:^|[;\s])(?:transform|filter|perspective|backdrop-filter|contain|will-change)\s*:/);
    expect(HOME).toContain('<div class="auth-anchor"><button type="button" id="btn-signin" hidden>');
  });

  it("a featured card is pressable all over through its one link, and its picture sits behind it; Voting is not (its other buttons must stay pressable)", () => {
    expect(rules(".xp-feat .xp-cta::after").join("")).toMatch(/position: absolute; inset: 0;/);
    expect(STYLE).not.toMatch(/\.xp-voting[^{}]*::after\s*\{[^}]*inset:\s*0/);
    expect(rules(".xp-media").join("")).toMatch(/z-index: -1/);
    expect(new JSDOM(HOME).window.document.querySelector(".xp-voting")!.classList.contains("xp-feat")).toBe(true);
    expect(STYLE).toContain(".xp-voting .xp-cta::after { content: none; }");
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
