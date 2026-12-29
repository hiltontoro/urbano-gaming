import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Creating an account in the shared sign-in window (public/urbanoAuth.js). The REAL module runs in jsdom against a double of the
 * Supabase browser client and of this app's own routes: no network, only synthetic values. It proves what the form asks and sends, what
 * it says when it is refused, and that the window stays to offer the e-mail code, which may be skipped. It does NOT prove that a real
 * account is created or that mail arrives.
 */

const SOURCE = readFileSync(path.join(process.cwd(), "public/urbanoAuth.js"), "utf8");
const EMAIL = "new@example.com";
const PASSWORD = "synthetic-pass-1";
const CODE = "12345678";

const open: Array<() => void> = [];
afterEach(() => { open.splice(0).forEach((close) => close()); });

interface Options {
  source?: string;
  register?: { status: number; body: unknown }; // what the registration route answers; status 0: no answer arrives
  nameSaved?: boolean; // false: the account exists but has no Gaming Member (its name was taken at the last moment)
  codeAccepted?: boolean;
  documents?: boolean;
}

function harness(options: Options = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><header><button id="btn-signin">Sign in</button><span id="status"></span></header><main></main></body></html>`,
    { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
  open.push(() => dom.window.close());
  const win = dom.window as unknown as Window & Record<string, any>;
  const state = {
    session: null as any,
    registrations: [] as any[],
    passwordSignIns: 0,
    otp: [] as any[],
    verified: [] as any[],
    quickAccount: false,
    register: options.register ?? { status: 201, body: { created: true, pending: [] } },
    registerGate: null as null | Promise<void>,
    signInFailures: 0, // how many password sign-ins fail before one works
    signInError: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 } as any, // what they fail with
    documentsGate: null as null | Promise<void>,
  };
  const listeners: Array<(event: string, session: unknown) => void> = [];
  const emit = (event: string) => listeners.slice().forEach((listener) => listener(event, state.session));
  const session = () => ({ access_token: "token-new", refresh_token: "refresh-new", user: { id: "uid-new", email: EMAIL, app_metadata: state.quickAccount ? { urbano_quick_entry: true } : {} } });
  const client = {
    auth: {
      onAuthStateChange(callback: (event: string, session: unknown) => void) { listeners.push(callback); return { data: { subscription: { unsubscribe() {} } } }; },
      async getSession() { return { data: { session: state.session } }; },
      async signInWithPassword() { state.passwordSignIns += 1; if (state.signInFailures > 0) { state.signInFailures -= 1; return { data: { session: null, user: null }, error: state.signInError }; } state.quickAccount = true; state.session = session(); emit("SIGNED_IN"); return { data: { session: state.session, user: state.session.user }, error: null }; },
      async signInWithOtp(payload: any) { state.otp.push(JSON.parse(JSON.stringify(payload))); return { data: {}, error: null }; },
      async setSession() { emit("SIGNED_IN"); return { data: { session: state.session }, error: null }; },
      async signOut() { state.session = null; emit("SIGNED_OUT"); return { error: null }; },
    },
  };
  const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  win.supabase = { createClient: () => client };
  win.fetch = (async (url: string, init?: any) => {
    if (url === "/api/gaming/config") return reply(200, { supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key", quickRegistration: true });
    if (url === "/api/gaming/auth-methods") return reply(200, { email: true, phone: false });
    if (url === "/api/gaming/legal/documents" && state.documentsGate) await state.documentsGate;
    if (url === "/api/gaming/legal/documents") return options.documents === false ? reply(500, {}) : reply(200, { published: true, documents: ["ACCOUNT_TERMS", "PRIVACY_NOTICE"].map((key) => ({ key, version: "v1", current: true, scope: { kind: "GLOBAL" }, sha256: `${key}-hash` })) });
    if (url === "/api/gaming/quick-registration") { state.registrations.push(JSON.parse(init.body)); if (state.registerGate) await state.registerGate; if (state.register.status === 0) throw new Error("no answer"); return reply(state.register.status, state.register.body); }
    if (url === "/api/gaming/member") return reply(200, { gamingMember: options.nameSaved === false ? null : { gamingMemberId: "gm-new", displayName: "Ana" } });
    if (url === "/api/gaming/email-ownership") { state.verified.push(JSON.parse(init.body)); return options.codeAccepted === false ? reply(400, { code: "INVALID_CODE" }) : reply(200, { session: { access_token: "token-new", refresh_token: "refresh-new" } }); }
    return reply(404, {});
  }) as unknown as typeof fetch;
  win.eval(`${options.source ?? SOURCE}\nwindow.UrbanoAuth = UrbanoAuth;`);
  const doc = win.document;
  const panel = () => doc.querySelector("[data-urbano-signin-panel]") as HTMLElement;
  const q = <T extends Element = HTMLElement>(selector: string) => panel().querySelector(selector) as T | null;
  const flush = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
  const click = async (selector: string) => { const element = q(selector) as HTMLElement | null; if (!element) throw new Error(`no ${selector}: ${panel().textContent}`); element.click(); await flush(); };
  const type = (selector: string, value: string) => { const input = q<HTMLInputElement>(selector)!; input.value = value; input.dispatchEvent(new win.Event("input", { bubbles: true })); };
  const shown = () => panel().style.display !== "none";
  const message = () => q("[data-msg]")?.textContent ?? "";
  const openForm = async () => {
    await flush();
    win.UrbanoAuth.attachSignInButton(doc.getElementById("btn-signin"), doc.getElementById("status"));
    await flush();
    (doc.getElementById("btn-signin") as HTMLButtonElement).click(); await flush();
    await click("[data-switch-mode]");
  };
  const fill = async (skip: string[] = []) => {
    if (!skip.includes("email")) type("[data-contact]", EMAIL);
    if (!skip.includes("password")) type("[data-password]", PASSWORD);
    if (!skip.includes("name")) type("[data-signup-name]", "  Ana  ");
    if (!skip.includes("sex")) await click('[data-signup-sex="female"]');
    if (!skip.includes("birthDate")) type("[data-signup-birthdate]", "1995-03-09");
    if (!skip.includes("accept")) { const box = q<HTMLInputElement>("[data-signup-accept]")!; box.checked = true; box.dispatchEvent(new win.Event("change", { bubbles: true })); }
  };
  const create = () => click("[data-register-password]");
  return { win, doc, state, panel, q, click, type, shown, message, flush, openForm, fill, create, emit };
}

describe("creating an account", () => {
  it("sends what was filled in, with the versions of the texts it linked, and offers the e-mail code", async () => {
    const h = harness(); await h.openForm();
    expect(Array.from(h.panel().querySelectorAll("[data-signup-doc]")).map((link) => link.getAttribute("href"))).toEqual(["/legal.html?doc=ACCOUNT_TERMS&version=v1", "/legal.html?doc=PRIVACY_NOTICE&version=v1"]);
    await h.fill(); await h.create();
    expect(h.state.registrations).toEqual([{ email: EMAIL, password: PASSWORD, displayName: "Ana", sex: "female", birthDate: "1995-03-09",
      acceptances: [{ documentKey: "ACCOUNT_TERMS", documentVersion: "v1", contentSha256: "ACCOUNT_TERMS-hash" }, { documentKey: "PRIVACY_NOTICE", documentVersion: "v1", contentSha256: "PRIVACY_NOTICE-hash" }] }]);
    expect(h.state.passwordSignIns).toBe(1);
    expect(h.shown()).toBe(true);
    expect(h.panel().textContent).toContain("Verify your email");
    expect(h.panel().textContent).toContain(EMAIL);
    expect(h.state.otp).toEqual([]); // nothing is mailed until the person asks
    expect((h.doc.getElementById("btn-signin") as HTMLElement).getAttribute("data-urbano-state")).toBe("authenticated");
  });

  it("keeps the password rule behind an «i»: a press or a mouse over it shows it, and otherwise it is not on the screen", async () => {
    const h = harness(); await h.openForm();
    const rule = h.q("[data-password-rule]")!;
    const info = h.q<HTMLButtonElement>("[data-password-info]")!;
    const onScreen = () => { const copy = h.panel().cloneNode(true) as HTMLElement; copy.querySelectorAll("[hidden]").forEach((node) => node.remove()); return copy.textContent ?? ""; };
    const pointer = (type: string, pointerType: string) => { const event = new h.win.Event(type); Object.defineProperty(event, "pointerType", { value: pointerType }); info.dispatchEvent(event); };
    expect(onScreen()).not.toContain("at least 10");
    expect([info.type, info.getAttribute("aria-label"), info.getAttribute("aria-expanded")]).toEqual(["button", "Password requirements", "false"]);
    expect(h.q("[data-password]")!.getAttribute("aria-describedby")).toBe(rule.id);
    info.click();
    expect(onScreen()).toContain("Use at least 10 characters, with letters and numbers.");
    expect(info.getAttribute("aria-expanded")).toBe("true");
    info.click();
    expect(rule.hidden).toBe(true);
    pointer("pointerenter", "mouse"); expect(rule.hidden).toBe(false);
    pointer("pointerleave", "mouse"); expect(rule.hidden).toBe(true);
    pointer("pointerenter", "touch"); expect(rule.hidden).toBe(true); // a finger has no hover: it presses
    info.click(); info.dispatchEvent(new h.win.Event("blur")); expect(rule.hidden).toBe(true);
    // a press elsewhere puts it away too: Safari gives a pressed button no focus, so no blur ever comes
    const press = (target: Element) => target.dispatchEvent(new h.win.Event("pointerdown", { bubbles: true }));
    info.click(); press(info); expect(rule.hidden).toBe(false);
    press(h.q("[data-password]")!); expect(rule.hidden).toBe(true);
    expect(h.state.registrations).toEqual([]);
    expect(h.shown()).toBe(true);
  });

  it("Escape puts the password rule away first, and closes the window only the next time", async () => {
    const h = harness(); await h.openForm();
    // the Home closes the window with its own Escape handler: it must not get the press that only puts the rule away
    let pageHandled = 0;
    h.doc.addEventListener("keydown", (event) => { if ((event as KeyboardEvent).key === "Escape") pageHandled += 1; });
    const info = h.q<HTMLButtonElement>("[data-password-info]")!;
    // the key press comes from the field, as in Safari, where pressing the «i» leaves the focus where it was
    const escape = () => h.q("[data-password]")!.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    info.click(); escape();
    expect(h.q("[data-password-rule]")!.hidden).toBe(true);
    expect(h.shown()).toBe(true);
    expect(pageHandled).toBe(0);
    escape();
    expect(h.shown()).toBe(false);
    expect(pageHandled).toBe(1);
  });

  it("the site's button sizes leave the «i» alone, as they do the eye", () => {
    const rule = readFileSync(path.join(process.cwd(), "public/siteShell.css"), "utf8").split("\n").find((line) => line.includes(":not(.us-eye)"))!;
    expect(rule).toContain(":where(.us-info,");
  });

  it.each([
    ["email", "Enter your email address."], ["password", "Use at least 10 characters"], ["name", "Choose a username."], ["sex", "Choose an option under Gender."],
    ["birthDate", "Enter your date of birth."], ["accept", "accept the Terms and the Privacy Notice"],
  ])("asks for the %s before sending anything", async (missing, words) => {
    const h = harness(); await h.openForm(); await h.fill([missing]); await h.create();
    expect(h.message()).toContain(words);
    expect(h.state.registrations).toEqual([]);
  });

  it("says a taken name is taken, and keeps everything typed so that only the name has to change", async () => {
    const h = harness({ register: { status: 409, body: { code: "DISPLAY_NAME_TAKEN" } } }); await h.openForm(); await h.fill(); await h.create();
    expect(h.message()).toBe("That username is already taken. Try another.");
    expect(h.state.passwordSignIns).toBe(0);
    expect(h.q<HTMLInputElement>("[data-password]")!.value).toBe(PASSWORD);
    expect(h.q<HTMLInputElement>("[data-signup-birthdate]")!.value).toBe("1995-03-09");
    expect(h.q('[data-signup-sex="female"]')!.getAttribute("aria-pressed")).toBe("true");
    h.state.register = { status: 201, body: { created: true, pending: [] } };
    h.type("[data-signup-name]", "Ana B"); await h.create();
    expect(h.state.registrations.map((sent) => sent.displayName)).toEqual(["Ana", "Ana B"]);
    expect(h.panel().textContent).toContain("Verify your email");
  });

  it("asks to accept again when the texts changed while the form was open", async () => {
    const h = harness({ register: { status: 409, body: { code: "LEGAL_DOCUMENT_STALE" } } }); await h.openForm(); await h.fill(); await h.create();
    expect(h.message()).toBe("The terms changed. Review them and accept again.");
    expect(h.q<HTMLInputElement>("[data-signup-accept]")!.checked).toBe(false);
  });

  it("creates nothing when the texts cannot be read", async () => {
    const h = harness({ documents: false }); await h.openForm(); await h.fill(); await h.create();
    expect(h.message()).toBe("We couldn't load the terms. Try again.");
    expect(h.state.registrations).toEqual([]);
  });

  it("asks only for the name again when the account was created without it", async () => {
    const h = harness({ nameSaved: false }); await h.openForm(); await h.fill(); await h.create();
    expect(h.shown()).toBe(true);
    expect(h.q("[data-display-name]")).not.toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.message()).toBe("We couldn't save your username. Choose it again.");
  });

  it("keeps the address and the name when the window is closed, but not the password, the answers about the person or the tick", async () => {
    const h = harness(); await h.openForm(); await h.fill(); await h.click("[data-close]");
    (h.doc.getElementById("btn-signin") as HTMLButtonElement).click(); await h.flush();
    expect(h.q<HTMLInputElement>("[data-contact]")!.value).toBe(EMAIL);
    expect(h.q<HTMLInputElement>("[data-signup-name]")!.value).toBe("  Ana  ");
    expect(h.q<HTMLInputElement>("[data-password]")!.value).toBe("");
    expect(h.q<HTMLInputElement>("[data-signup-birthdate]")!.value).toBe("");
    expect(h.q('[data-signup-sex="female"]')!.getAttribute("aria-pressed")).toBe("false");
    expect(h.q<HTMLInputElement>("[data-signup-accept]")!.checked).toBe(false);
  });

  it("after an answer that never arrived, trying again signs the person into the account it made", async () => {
    const h = harness({ register: { status: 0, body: null } }); await h.openForm(); await h.fill(); await h.create();
    expect(h.state.passwordSignIns).toBe(0);
    h.state.register = { status: 409, body: { code: "DISPLAY_NAME_TAKEN" } }; await h.create();
    expect(h.state.passwordSignIns).toBe(1);
    expect(h.panel().textContent).toContain("Verify your email");
  });

  it("when the retry cannot sign in either, says what failed instead of calling the person's own name taken", async () => {
    const h = harness(); await h.openForm(); await h.fill(); h.state.signInFailures = 2; await h.create();
    h.state.register = { status: 409, body: { code: "DISPLAY_NAME_TAKEN" } }; await h.create();
    expect(h.message()).not.toBe("");
    expect(h.message()).not.toContain("already taken");
    await h.create();
    expect(h.state.passwordSignIns).toBe(3);
    expect(h.panel().textContent).toContain("Verify your email");
  });

  it("after an unanswered try, a name that really is somebody else's still reads as taken", async () => {
    const h = harness({ register: { status: 0, body: null } }); await h.openForm(); await h.fill(); await h.create();
    h.state.signInFailures = 1; h.state.signInError = { name: "AuthApiError", message: "Invalid login credentials", status: 400, code: "invalid_credentials" };
    h.state.register = { status: 409, body: { code: "DISPLAY_NAME_TAKEN" } }; await h.create();
    expect(h.message()).toBe("That username is already taken. Try another.");
  });

  it("sends the password even when the window is closed while the texts are still loading", async () => {
    let release = () => {};
    const h = harness(); h.state.documentsGate = new Promise<void>((resolve) => { release = resolve; });
    await h.openForm(); await h.fill(); await h.create();
    await h.click("[data-close]"); release(); await h.flush();
    expect(h.state.registrations.map((sent) => [sent.password, sent.sex])).toEqual([[PASSWORD, "female"]]);
  });

  it.each([
    ["DISPLAY_NAME_FORMAT", "You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total. Spaces, accents, ñ and other symbols are not allowed. A dot may not go first, last or twice in a row."],
    ["NAME_NOT_ALLOWED", "That username isn't allowed. Try another."],
  ])("says what is wrong with a name the rules refuse (%s), and keeps everything typed", async (code, said) => {
    const h = harness({ register: { status: 400, body: { code } } }); await h.openForm(); await h.fill(); await h.create();
    expect(h.message()).toBe(said);
    expect(h.state.passwordSignIns).toBe(0);
    expect(h.doc.activeElement).toBe(h.q("[data-signup-name]"));
    expect(h.q<HTMLInputElement>("[data-password]")!.value).toBe(PASSWORD);
    expect(h.q<HTMLInputElement>("[data-signup-birthdate]")!.value).toBe("1995-03-09");
  });

  it("keeps the username rules behind an «i», and stops the name at 30 characters", async () => {
    const h = harness(); await h.openForm();
    const rule = h.q("[data-name-rule]")!;
    const info = h.q<HTMLButtonElement>("[data-name-info]")!;
    expect([rule.hidden, info.type, info.getAttribute("aria-label")]).toEqual([true, "button", "Username rules"]);
    info.click();
    expect(rule.hidden).toBe(false);
    expect(rule.textContent).toBe("You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total. Spaces, accents, ñ and other symbols are not allowed. A dot may not go first, last or twice in a row.");
    expect(h.q("[data-signup-name]")!.getAttribute("maxlength")).toBe("30");
    expect(h.q("[data-password-rule]")!.hidden).toBe(true); // one «i» does not open the other's
  });

  it("says it is the name when the server cannot use it, and does not send one nobody can see", async () => {
    const h = harness({ register: { status: 400, body: { code: "INVALID_NAME" } } }); await h.openForm(); await h.fill();
    h.type("[data-signup-name]", "\u3164\u200e "); await h.create();
    expect(h.message()).toBe("Choose a username.");
    expect(h.state.registrations).toHaveLength(0);
    h.type("[data-signup-name]", "Ana"); await h.create();
    expect(h.message()).toBe("That username can't be used. Try another.");
    expect(h.doc.activeElement).toBe(h.q("[data-signup-name]"));
  });

  it("tells the person when the account was made without their gender and date of birth", async () => {
    const saved = harness(); await saved.openForm(); await saved.fill(); await saved.create();
    expect(saved.panel().textContent).toContain("Verify your email");
    expect(saved.message()).toBe("");
    const h = harness({ register: { status: 201, body: { created: true, pending: ["profile"] } } }); await h.openForm(); await h.fill(); await h.create();
    expect(h.panel().textContent).toContain("Verify your email");
    expect(h.message()).toBe("We couldn't save your gender and date of birth. Add them in My profile.");
  });

  it("after the account was made but signing in failed, trying again signs in instead of calling the name taken", async () => {
    const h = harness(); await h.openForm(); await h.fill(); h.state.signInFailures = 1; await h.create();
    expect(h.panel().textContent).not.toContain("Verify your email");
    h.state.register = { status: 409, body: { code: "DISPLAY_NAME_TAKEN" } }; await h.create();
    expect(h.state.passwordSignIns).toBe(2);
    expect(h.panel().textContent).toContain("Verify your email");
  });
});

describe("verifying the address right after, or later", () => {
  const registered = async (options: Options = {}) => { const h = harness(options); await h.openForm(); await h.fill(); await h.create(); return h; };

  it("can be skipped: the window closes, the account stays signed in and no mail is asked for", async () => {
    const h = await registered(); await h.click("[data-signup-skip]");
    expect(h.shown()).toBe(false);
    expect(h.state.otp).toEqual([]);
    expect((h.doc.getElementById("btn-signin") as HTMLElement).getAttribute("data-urbano-state")).toBe("authenticated");
  });

  it("sends a code to the new address and records the proof on the server", async () => {
    const h = await registered(); await h.click("[data-signup-send]");
    expect(h.state.otp).toEqual([{ email: EMAIL, options: { shouldCreateUser: false } }]);
    h.type("[data-signup-code]", ` ${CODE.slice(0, 4)} ${CODE.slice(4)} `); await h.click("[data-signup-verify]");
    expect(h.state.verified).toEqual([{ email: EMAIL, code: CODE }]);
    expect(h.panel().textContent).toContain("Email verified!");
    await h.click("[data-signup-skip]");
    expect(h.shown()).toBe(false);
  });

  it("tells the page behind the window that the address is now verified", async () => {
    const h = await registered(); let told = 0; h.win.addEventListener("urbano:email-verified", () => { told += 1; });
    await h.click("[data-signup-send]"); expect(told).toBe(0);
    h.type("[data-signup-code]", CODE); await h.click("[data-signup-verify]");
    expect(told).toBe(1);
  });

  it("says a wrong code is wrong and lets the person try again or leave", async () => {
    const h = await registered({ codeAccepted: false }); await h.click("[data-signup-send]");
    h.type("[data-signup-code]", CODE); await h.click("[data-signup-verify]");
    expect(h.q("[data-signup-code]")).not.toBeNull();
    expect(h.message()).not.toBe("");
    expect(h.panel().textContent).not.toContain("Email verified!");
    await h.click("[data-signup-skip]");
    expect(h.shown()).toBe(false);
  });

  it("stays on screen when the same person's session is announced again", async () => {
    const h = await registered(); h.emit("TOKEN_REFRESHED"); h.emit("SIGNED_IN"); await h.flush();
    expect(h.shown()).toBe(true);
    expect(h.q("[data-signup-send]")).not.toBeNull();
  });

  it("is put away when the person signs out somewhere else", async () => {
    const h = await registered(); h.state.session = null; h.emit("SIGNED_OUT"); await h.flush();
    expect(h.shown()).toBe(false);
    expect(h.q("[data-signup-send]")).toBeNull();
  });

  // NEGATIVE CONTROL: without the exemption for the sign-in that is part of creating the account, the window would be put away
  // and nobody would be offered the code.
  it("negative control: signing in during registration must not count as somebody else arriving", async () => {
    const anchor = 'if (checkingCodeFlow === null && !(busy && (step === "password" || step === "registerPassword"))) {';
    expect(SOURCE.split(anchor)).toHaveLength(2);
    const h = harness({ source: SOURCE.replace(anchor, 'if (checkingCodeFlow === null && !(busy && step === "password")) {') });
    await h.openForm(); await h.fill(); await h.create();
    expect(h.shown()).toBe(false);
  });
});
