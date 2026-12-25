import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The shared sign-in panel (public/urbanoAuth.js, createSignInPanel) after the password-first change. The REAL module is evaluated in
 * jsdom against a controllable double of the Supabase browser client and of this app's own /api/gaming/config, /auth-methods and
 * /member routes: no network, no credentials, only synthetic values. These tests prove what the panel shows, sends and refuses. They do
 * NOT prove that Supabase accepts a password or that mail/SMS is delivered, and they say nothing about a real browser's layout (jsdom
 * has none): the "window in the middle of the screen" is checked as the style the panel is given, not as pixels.
 *
 * What is pinned here (the new behaviour, nothing of the old dropdown):
 *   1. Log in is by email + password: the password screen is the first screen, there is no code button and no code screen.
 *   2. Create account = email -> code -> name AND a password (>= 10 with a letter and a number, confirmed, checked locally); the password is sent first
 *      (updateUser on the verified session), the Gaming Member is written only after it, and once Auth has the password the name form is
 *      drawn again WITHOUT the password fields (the typed name kept), so a correction of the name is one press away and the password is
 *      never sent twice. An answer of Auth that confirms nothing is safe to repeat: "same password" counts as done, every other
 *      unconfirmed outcome is a plain "try again".
 *   3. The panel is a fixed window centred on a backdrop; it closes itself when sign-in is approved.
 *   4. A quiet "Admin access" link on the first screens of the public panel only.
 *   8. The window opens on Log in (no chooser, no Back): Create account is a link under it, every screen has a close button (not
 *      Welcome back), a password field can be shown and hidden, a press on the dimmed area closes, the login-only window closes after an
 *      approved password even without a Gaming profile, and a new account gets to the name step after "Retry sign-in check".
 *   5. Opening the other journey abandons the one on screen (keeping the typed email, dropping the typed password and the old status
 *      line); asking for the same one leaves it as it is. An answer that arrives for a journey that was given up changes nothing:
 *      it paints nothing and does not switch the new journey's buttons back on.
 *   6. The wrong-credentials wording, in English and in the Spanish fallback of a page that does not load the language module.
 *   7. The identity the panel opened a form for is the identity every write is made for; when it changed, nothing is written.
 *
 * The NEGATIVE CONTROLS at the end prove the critical assertions can fail: each re-runs a scenario against a mutated COPY of the
 * module text (kept in memory, never written) and checks that the same assertion then throws, in the way the mutation predicts. Every
 * anchor must occur exactly once in the module, so a refactor that moves one fails loudly instead of leaving a control that no longer
 * mutates anything.
 */

const SOURCE = readFileSync(path.join(process.cwd(), "public/urbanoAuth.js"), "utf8");
const I18N_SOURCE = readFileSync(path.join(process.cwd(), "public/urbanoI18n.js"), "utf8");

const CODE = "123456";
const ANA = "ana@example.com";
const NEWCOMER = "new@example.com";
const PASSWORD = "correct horse battery 1"; // synthetic
const CHOSEN = "ten-chars1"; // synthetic, exactly 10 characters with a number (the boundary)
const NINE = "nine-char"; // synthetic, 9 characters
const NO_NUMBER = "only-letters-here"; // synthetic, long but without a number
const NO_LETTER = "1234567890"; // synthetic, long but without a letter
const NINE_WITH_NUMBER = "nine-chr1"; // synthetic, 9 characters with a number

const WRONG_CREDENTIALS = "Couldn't sign in. Check your email and password. If you haven't set a password yet, use “Set or recover my password”.";
const POLICY = "Use at least 10 characters, with letters and numbers. Your password must also meet the account's security requirements.";
const MISMATCH = "Passwords do not match.";
const SAVE_UNCONFIRMED = "We couldn't confirm the save. Check its status; don't submit it again.";
const PROFILE_FAILED = "Failed to complete profile.";
const RETRY = "Something went wrong. Please try again.";
const VERIFICATION_ENDED = "Your verification ended. Go back and request a new code.";
const NETWORK = "Couldn't reach the server. Check your connection and try again.";
const RATE = "Too many attempts. Wait a moment and try again.";
const VERIFY_SESSION = "We couldn't verify your session. Check your access before continuing.";
const ERROR_COLOR = "rgb(255, 157, 148)"; // the window's error colour (#ff9d94) on its dark ground

type Account = { password?: string; displayName?: string };
interface Options {
  source?: string; // the module text to evaluate (default: the file on disk). Only the negative controls pass a mutated copy.
  i18n?: boolean; // load public/urbanoI18n.js first (Spanish is its default language)
  htmlLang?: string; // the lang attribute of <html> (the portal's pages are lang="es" and do not load urbanoI18n.js)
  attach?: Record<string, unknown>; // options given to attachSignInButton (for example { accountEntry: "login-only" })
  accounts?: Record<string, Account>; // people who already have an Auth user: optionally a password and/or a Gaming Member
  authMethods?: { email?: boolean; phone?: boolean };
}

const open: Array<() => void> = [];
afterEach(() => {
  open.splice(0).forEach((close) => close());
});

function createHarness(options: Options = {}) {
  const dom = new JSDOM(
    `<!doctype html><html${options.htmlLang ? ` lang="${options.htmlLang}"` : ""}><body><header id="hdr"><button id="btn-signin">Sign in with URBANO</button><span id="signin-status">Not signed in.</span></header><main><p id="elsewhere">The rest of the page</p></main></body></html>`,
    { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true }
  );
  open.push(() => dom.window.close());
  const win = dom.window as unknown as Window & Record<string, any>;

  const users = new Map<string, string>(); // identifier -> Auth user id
  const passwords = new Map<string, string>(); // identifier -> password (a double of Auth's own store)
  const members = new Map<string, { gamingMemberId: string; displayName: string }>();
  for (const [identifier, account] of Object.entries(options.accounts ?? {})) {
    users.set(identifier, `uid-${identifier}`);
    if (account.password) passwords.set(identifier, account.password);
    if (account.displayName) members.set(identifier, { gamingMemberId: `gm-${identifier}`, displayName: account.displayName });
  }

  const state = {
    session: null as null | { access_token: string; user: { id: string; email?: string; phone?: string } },
    currentCode: new Map<string, string>(),
    log: [] as string[], // every Auth / member WRITE the page made, in order: otp, verify, signInPassword, updateUser, signUp, memberPost
    otpCalls: [] as Array<Record<string, any>>,
    verifyCalls: [] as Array<Record<string, any>>,
    passwordCalls: [] as Array<{ email: string; password: string }>,
    updateCalls: [] as Array<{ password: string; userId: string | null }>,
    signUpCalls: 0,
    memberPosts: [] as Array<{ identifier: string; displayName: string; raw: string }>,
    memberStatus: 200, // status of GET /api/gaming/member
    memberPostStatus: 200, // status of POST /api/gaming/member
    updateError: null as null | Record<string, any>, // what updateUser answers instead of success
    updateOverride: null as null | Record<string, any>, // an answer updateUser returns as it is (the password is then NOT stored)
    updateThrows: null as unknown, // what updateUser throws instead of answering (a lost connection)
    afterUpdate: null as null | (() => void), // runs once the password is stored, before the answer is returned
    now: Date.now(), // what Date.now() says inside the page (the resend cooldown is measured against it)
    otpGate: null as null | Promise<void>,
    passwordGate: null as null | Promise<void>,
    updateGate: null as null | Promise<void>, // holds the answer of updateUser (the call itself is already logged)
    memberPostGate: null as null | Promise<void>, // holds the answer of POST /api/gaming/member (the call itself is already logged)
  };
  const listeners: Array<(event: string, session: unknown) => void> = [];
  const emit = (event: string) => listeners.slice().forEach((l) => l(event, state.session));
  const sessionFor = (identifier: string) => ({
    access_token: `token-${identifier}`,
    user: { id: users.get(identifier)!, ...(identifier.startsWith("+") ? { phone: identifier } : { email: identifier }) },
  });
  const identifierOf = (payload: Record<string, any>) => (payload.email ?? payload.phone) as string;

  const client = {
    auth: {
      onAuthStateChange(callback: (event: string, session: unknown) => void) {
        listeners.push(callback);
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async getSession() {
        return { data: { session: state.session } };
      },
      async signInWithOtp(payload: Record<string, any>) {
        state.log.push("otp");
        state.otpCalls.push(JSON.parse(JSON.stringify(payload)));
        if (state.otpGate) await state.otpGate;
        const identifier = identifierOf(payload);
        if (!users.has(identifier)) {
          if (payload.options?.shouldCreateUser === false) return { data: {}, error: { status: 422, code: "otp_disabled", message: "Signups not allowed for otp" } };
          users.set(identifier, `uid-${identifier}`);
        }
        state.currentCode.set(identifier, CODE);
        return { data: {}, error: null };
      },
      async verifyOtp(payload: Record<string, any>) {
        state.log.push("verify");
        state.verifyCalls.push(JSON.parse(JSON.stringify(payload)));
        const identifier = identifierOf(payload);
        if (state.currentCode.get(identifier) !== payload.token) {
          return { data: { session: null, user: null }, error: { status: 403, code: "otp_expired", message: "Token has expired or is invalid" } };
        }
        state.currentCode.delete(identifier);
        state.session = sessionFor(identifier);
        emit("SIGNED_IN");
        return { data: { session: state.session, user: state.session.user }, error: null };
      },
      async signInWithPassword(payload: { email: string; password: string }) {
        state.log.push("signInPassword");
        state.passwordCalls.push({ email: payload.email, password: payload.password });
        if (state.passwordGate) await state.passwordGate;
        if (!users.has(payload.email) || passwords.get(payload.email) !== payload.password) {
          return { data: { user: null, session: null }, error: { status: 400, code: "invalid_credentials", message: "Invalid login credentials" } };
        }
        state.session = sessionFor(payload.email);
        emit("SIGNED_IN");
        return { data: { session: state.session, user: state.session.user }, error: null };
      },
      async updateUser(payload: { password: string }) {
        state.log.push("updateUser");
        const session = state.session; // the session this call was made with, whatever happens to the page's session while it is held
        state.updateCalls.push({ password: payload.password, userId: session?.user.id ?? null });
        if (state.updateGate) await state.updateGate;
        if (state.updateThrows) throw state.updateThrows;
        if (!session) return { data: { user: null }, error: { status: 401, name: "AuthSessionMissingError", message: "Auth session missing!" } };
        if (state.updateOverride) return state.updateOverride;
        if (state.updateError) return { data: { user: null }, error: state.updateError };
        passwords.set((session.user.email ?? session.user.phone)!, payload.password);
        if (state.session === session) emit("USER_UPDATED"); // the real client announces the change before it answers
        state.afterUpdate?.();
        return { data: { user: session.user }, error: null };
      },
      // Creating an account goes through signInWithOtp(shouldCreateUser) only. Any use of signUp is a defect and is counted.
      async signUp() {
        state.log.push("signUp");
        state.signUpCalls += 1;
        return { data: { user: null, session: null }, error: { status: 422, message: "signUp is not part of this journey" } };
      },
      async signOut() {
        state.session = null;
        emit("SIGNED_OUT");
        return { error: null };
      },
    },
  };

  win.supabase = { createClient: () => client };
  win.fetch = (async (url: string, init?: Record<string, any>) => {
    const target = String(url);
    if (target === "/api/gaming/config") return { ok: true, status: 200, json: async () => ({ supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key" }) };
    if (target === "/api/gaming/auth-methods") return { ok: true, status: 200, json: async () => options.authMethods ?? { email: true, phone: false } };
    if (target === "/api/gaming/member") {
      const identifier = String(init?.headers?.Authorization ?? "").replace("Bearer token-", "");
      if (init?.method === "POST") {
        state.log.push("memberPost");
        const displayName = JSON.parse(init.body).displayName as string;
        state.memberPosts.push({ identifier, displayName, raw: String(init.body) });
        if (state.memberPostGate) await state.memberPostGate;
        if (state.memberPostStatus !== 200) return { ok: false, status: state.memberPostStatus, json: async () => ({ error: "private dependency detail" }) };
        if (!members.has(identifier)) members.set(identifier, { gamingMemberId: `gm-${identifier}`, displayName });
        return { ok: true, status: 200, json: async () => ({ gamingMember: members.get(identifier) }) };
      }
      if (state.memberStatus !== 200) return { ok: false, status: state.memberStatus, json: async () => ({ error: "private dependency detail" }) };
      return { ok: true, status: 200, json: async () => ({ gamingMember: members.get(identifier) ?? null }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }) as unknown as typeof fetch;
  win.Date.now = () => state.now;

  if (options.i18n) win.eval(I18N_SOURCE);
  win.eval(`${options.source ?? SOURCE}\nwindow.UrbanoAuth = UrbanoAuth;`);

  const doc = win.document;
  const auth = win.UrbanoAuth as Record<string, any>;
  const panel = () => doc.querySelector("[data-urbano-signin-panel]") as HTMLElement;
  const backdrop = () => doc.querySelector("[data-urbano-signin-backdrop]") as HTMLElement;
  const header = () => doc.getElementById("btn-signin") as HTMLButtonElement;
  const q = (selector: string) => panel().querySelector(selector) as HTMLElement | null;
  const text = () => panel().textContent ?? "";
  const field = (selector: string) => {
    const element = q(selector) as HTMLInputElement | null;
    if (!element) throw new Error(`no ${selector} in the panel: ${text()}`);
    return element;
  };
  const flush = async (n = 14) => {
    for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
  };
  const click = async (selector: string) => {
    const element = q(selector);
    if (!element) throw new Error(`no ${selector} in the panel: ${text()}`);
    element.click();
    await flush();
  };
  const type = async (selector: string, value: string) => {
    const input = field(selector);
    input.value = value;
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  const key = async (name: string, target: EventTarget = doc, init: Record<string, unknown> = {}) => {
    const event = new win.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    await flush();
    return event as KeyboardEvent;
  };
  const adopt = (identifier: string) => {
    if (!users.has(identifier)) users.set(identifier, `uid-${identifier}`);
  };
  const signInElsewhere = (identifier: string) => {
    adopt(identifier);
    state.session = sessionFor(identifier);
    emit("SIGNED_IN");
  };
  const signOutElsewhere = () => {
    state.session = null;
    emit("SIGNED_OUT");
  };
  /** The stored session becomes somebody else's with no event yet (another tab got there first and this one has not heard). */
  const swapSessionQuietly = (identifier: string) => {
    adopt(identifier);
    state.session = sessionFor(identifier);
  };
  const advance = (milliseconds: number) => {
    state.now += milliseconds;
  };

  auth.attachSignInButton(header(), doc.getElementById("signin-status"), options.attach);
  const ready = flush();

  return {
    win, doc, auth, state, members, users, passwords, panel, backdrop, header, q, text, field, click, type, key, flush, ready,
    signInElsewhere, signOutElsewhere, swapSessionQuietly, advance, signal: emit,
  };
}
type Harness = ReturnType<typeof createHarness>;

/** A reply that is held until the test lets it go. */
function hold() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

// ---- journeys -----------------------------------------------------------------------------------------------------------------

async function openLogIn(h: Harness) {
  await h.ready;
  h.auth.openSignIn({ mode: "login" });
  await h.flush();
}

async function openRegister(h: Harness) {
  await h.ready;
  h.auth.openSignIn({ mode: "register" });
  await h.flush();
}

async function logIn(h: Harness, email: string, password: string) {
  await h.type("[data-contact]", email);
  await h.type("[data-password]", password);
  await h.click("[data-password-submit]");
}

async function toCodeScreen(h: Harness, email: string) {
  await openRegister(h);
  await h.type("[data-contact]", email);
  await h.click("[data-send]");
}

async function toNameStep(h: Harness, email = NEWCOMER) {
  await toCodeScreen(h, email);
  await h.type("[data-code]", CODE);
  await h.click("[data-verify]");
}

async function fillNameStep(h: Harness, name: string, password: string, confirm = password) {
  await h.type("[data-display-name]", name);
  await h.type("[data-new-password]", password);
  await h.type("[data-new-password-confirm]", confirm);
}

const isOpen = (h: Harness) => h.panel().style.display === "block";
const message = (h: Harness) => h.q("[data-msg]")?.textContent ?? "";
/** The text of the <label> that names a field. */
const labelOf = (h: Harness, selector: string) => h.panel().querySelector(`label[for="${h.field(selector).id}"]`)?.textContent ?? null;
/** The show/hide control that sits with this password field. */
const revealOf = (h: Harness, selector: string) => h.field(selector).parentElement!.querySelector("[data-reveal]") as HTMLButtonElement;
const adminLinks = (h: Harness) => Array.from(h.panel().querySelectorAll("a[data-admin-access]")) as HTMLAnchorElement[];

// ---- assertions shared by the real tests and the negative controls ------------------------------------------------------------------

/** Log in never asks Auth for a code, never verifies one, never signs anybody up, and never shows a code control. */
function expectNoCodeWasRequested(h: Harness) {
  expect(h.state.otpCalls).toEqual([]);
  expect(h.state.verifyCalls).toEqual([]);
  expect(h.state.signUpCalls).toBe(0);
  expect(h.q("[data-send]")).toBeNull();
  expect(h.q("[data-code]")).toBeNull();
}

/** The password is sent to Auth before the Gaming Member is written, and exactly once. */
function expectPasswordThenMemberWrite(h: Harness) {
  expect(h.state.log.filter((event) => event === "updateUser" || event === "memberPost")).toEqual(["updateUser", "memberPost"]);
}

/** A password Auth refused leaves no Gaming Member behind. */
function expectNoMemberWritten(h: Harness) {
  expect(h.state.memberPosts).toEqual([]);
  expect(h.state.log).not.toContain("memberPost");
}

/** A sign-in the panel itself refused (not an address, no password): the wrong-credentials wording, and Auth was never asked. */
function expectRefusedWithoutAsking(h: Harness) {
  expect(message(h)).toBe(WRONG_CREDENTIALS);
  expect(h.state.log).toEqual([]);
  expect(isOpen(h)).toBe(true);
}

/** One sign-in request, however many presses and Enter keys arrived while it was in flight. */
function expectOneSignInRequest(h: Harness) {
  expect(h.state.passwordCalls).toHaveLength(1);
}

/** The password is asked for once per person: nothing was sent a second time. */
function expectPasswordSentOnce(h: Harness) {
  expect(h.state.updateCalls).toHaveLength(1);
}

/**
 * Once Auth has the password the two inputs the person typed into are gone from the panel (the name form is drawn again without them),
 * and nothing left in the panel, hidden or not, holds what was typed.
 */
function expectPasswordNoLongerInPanel(h: Harness, typed: HTMLInputElement[]) {
  expect(typed.map((input) => h.panel().contains(input))).toEqual(typed.map(() => false));
  expect(h.q("[data-new-password]")).toBeNull();
  expect(h.q("[data-new-password-confirm]")).toBeNull();
  const held = Array.from(h.panel().querySelectorAll("input")).map((input) => (input as HTMLInputElement).value);
  expect(held).not.toContain(CHOSEN);
}

/** Nothing was written for anybody: no password change, no Gaming Member, and only the sign-up's own two requests happened. */
function expectNothingWrittenForAnyone(h: Harness) {
  expect(h.state.updateCalls).toEqual([]);
  expect(h.state.memberPosts).toEqual([]);
  expect(h.state.log).toEqual(["otp", "verify"]);
}

/** The name step while the member write is in flight: the typed name is still there (nobody rebuilt the form) and Continue is off. */
function expectNameStepIntactWhileSaving(h: Harness) {
  expect(h.field("[data-display-name]").value).toBe("Nuevo");
  expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(true);
  expect(h.q("[data-new-password]")).toBeNull();
}

/** What a hidden panel must not keep: typed passwords. */
function expectNoPasswordTextKept(h: Harness) {
  for (const selector of ["[data-password]", "[data-new-password]", "[data-new-password-confirm]"]) {
    const input = h.q(selector) as HTMLInputElement | null;
    if (input) expect(input.value, selector).toBe("");
  }
}

// =================================================================================================================================
// 1. Log in is by email and password
// =================================================================================================================================

describe("Log in is by email + password: the password screen comes first and no code is offered", () => {
  it.each([
    ["the header button", async (h: Harness) => { await h.ready; h.header().click(); await h.flush(); }],
    ["openSignIn({ mode: 'login' })", openLogIn],
  ] as Array<[string, (h: Harness) => Promise<void>]>)("opens on the password screen (%s): email, password, a way to recover it, no code control", async (_name, open) => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await open(h);
    expect(isOpen(h)).toBe(true);
    const email = h.field("[data-contact]");
    expect(email.type).toBe("email");
    const password = h.field("[data-password]");
    expect(password.type).toBe("password");
    expect(password.autocomplete).toBe("current-password");
    expect(h.q("[data-password-submit]")!.textContent).toBe("Log in");
    expect((h.q('a[href="/password.html"]') as HTMLAnchorElement).textContent).toBe("Set or recover my password");
    expect(h.q("[data-close]")!.getAttribute("aria-label")).toBe("Close");
    expect(h.q("[data-back]")).toBeNull(); // nothing to go back to
    expect(h.q("[data-switch-mode]")!.textContent).toBe("Create account");
    expect(h.text()).toContain("First time here?");
    // no code button, no code screen, and none of the old detours between the two ways in
    expectNoCodeWasRequested(h);
    expect(h.q("[data-choose-password]")).toBeNull();
    expect(h.q("[data-password-back]")).toBeNull();
    expect(h.text()).not.toMatch(/send login code|use email and password|use a code instead|login code/i);
    // opening the panel sent nothing
    expect(h.state.log).toEqual([]);
  });

  it("the second click of a double press on the dimmed area leaves the window open; a single press closes it", async () => {
    const h = createHarness();
    await openLogIn(h);
    h.backdrop().dispatchEvent(new (h.win as any).MouseEvent("click", { bubbles: true, detail: 2 }));
    expect(h.backdrop().style.display).toBe("block");
    h.backdrop().dispatchEvent(new (h.win as any).MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(h.backdrop().style.display).toBe("none");
  });

  it("a correct password signs in: the panel and its backdrop close, the header names the person, and nothing but the password was sent", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    expect(h.backdrop().style.display).toBe("block");
    await logIn(h, ANA, PASSWORD);
    expect(h.state.passwordCalls).toEqual([{ email: ANA, password: PASSWORD }]);
    expect(h.state.log).toEqual(["signInPassword"]);
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.header().textContent).toBe("Hi, Ana");
    expect(h.doc.querySelector("[data-urbano-signout]")).not.toBeNull();
    expectNoPasswordTextKept(h); // the typed password is gone from the field as soon as it was sent
    expect(h.state.memberPosts).toEqual([]);
  });

  it.each([
    ["a wrong password", { [ANA]: { password: PASSWORD, displayName: "Ana" } }, ANA, "wrong password value"],
    ["an address nobody has an account for", { [ANA]: { password: PASSWORD, displayName: "Ana" } }, "stranger@example.com", PASSWORD],
    ["an account that has no password yet", { [ANA]: { displayName: "Ana" } }, ANA, PASSWORD],
  ] as Array<[string, Record<string, Account>, string, string]>)(
    "a refused sign-in (%s) shows the new wording, keeps the panel open on the password screen, requests no code and creates nothing",
    async (_name, accounts, email, password) => {
      const h = createHarness({ accounts });
      const usersBefore = [...h.users.keys()];
      await openLogIn(h);
      await logIn(h, email, password);
      expect(h.state.passwordCalls).toEqual([{ email, password }]);
      expect(message(h)).toBe(WRONG_CREDENTIALS);
      expect(message(h)).not.toMatch(/code/i); // it no longer tells the person to "use a code"
      expect(message(h)).toContain("Set or recover my password");
      expect(h.q("[data-msg]")!.style.color).toBe(ERROR_COLOR); // shown as an error
      expect(isOpen(h)).toBe(true);
      expect(h.backdrop().style.display).toBe("block");
      expect(h.q("[data-password-submit]")).not.toBeNull();
      expect((h.q("[data-password-submit]") as HTMLButtonElement).disabled).toBe(false); // the person can try again
      expect((h.field("[data-contact]")).value).toBe(email); // typed email kept
      expect(h.field("[data-password]").value).toBe(""); // typed password not kept
      // a refusal is the same for all three cases, creates no account, requests no code, signs nobody up, writes no member
      expectNoCodeWasRequested(h);
      expect([...h.users.keys()]).toEqual(usersBefore);
      expect(h.state.memberPosts).toEqual([]);
      expect(h.state.updateCalls).toEqual([]);
      expect(h.header().textContent).not.toMatch(/^Hi,/);
    }
  );

  it("an email that does not look like one is refused with the wrong-credentials wording, without asking Auth", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    expect(message(h)).toBe(""); // nothing on screen yet that could pass for the answer
    await logIn(h, "nobody", PASSWORD);
    expectRefusedWithoutAsking(h);
  });

  it("an empty password is refused with the same wording, without asking Auth", async () => {
    // A fresh panel: after any earlier refusal the same text would already be on screen and a silent no-op could not be told apart.
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    expect(message(h)).toBe("");
    await h.type("[data-contact]", ANA);
    await h.click("[data-password-submit]");
    expectRefusedWithoutAsking(h);
    expect(h.field("[data-contact]").value).toBe(ANA);
  });

  it("the address is trimmed before it is sent, and what is not an address, or has no password, never reaches Auth (the API the panel uses)", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await h.ready;
    for (const [email, password] of [["nobody", PASSWORD], ["  nobody  ", PASSWORD], ["", PASSWORD], [ANA, ""], [`  ${ANA}  `, ""]] as Array<[string, string]>) {
      expect(await h.auth.signInWithPassword(email, password), JSON.stringify([email, password])).toMatchObject({ status: "error", kind: "credentials" });
    }
    expect(h.state.log).toEqual([]);
    const signedIn = await h.auth.signInWithPassword(`  ${ANA}  `, PASSWORD);
    expect(signedIn).toMatchObject({ status: "authenticated", displayName: "Ana" });
    expect(h.state.passwordCalls).toEqual([{ email: ANA, password: PASSWORD }]); // no blanks around the address
  });

  it("the cursor lands where the person types next: in the email field of an empty log-in screen, in the password field once an address is there", async () => {
    const h = createHarness();
    await openLogIn(h);
    expect(h.doc.activeElement).toBe(h.field("[data-contact]"));
    await h.type("[data-contact]", "typed@example.com");
    h.auth.openSignIn({ mode: "register" });
    await h.flush();
    expect(h.doc.activeElement).toBe(h.field("[data-contact]")); // the create-account email screen
    h.auth.openSignIn({ mode: "login" });
    await h.flush();
    expect(h.field("[data-contact]").value).toBe("typed@example.com");
    expect(h.doc.activeElement).toBe(h.field("[data-password]"));
  });

  it("Log in never requests a code, however it is opened and whatever is pressed: no account is created, nothing is verified", async () => {
    for (const route of ["header button", "api"] as const) {
      const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
      await pressPrimaryOnLogIn(h, ANA, route);
      expect(h.state.passwordCalls).toHaveLength(1);
      expectNoCodeWasRequested(h);
    }
  });

  it("a double press (two clicks, then Enter twice) is ONE sign-in request, and the person ends up signed in once", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    const release = await doublePressLogIn(h, ANA);
    expect(h.q("[data-password-submit]")).not.toBeNull();
    release();
    await h.flush(30);
    expectOneSignInRequest(h);
    expect(h.state.passwordCalls).toEqual([{ email: ANA, password: PASSWORD }]);
    expect(h.panel().style.display).toBe("none");
    expect(h.header().textContent).toBe("Hi, Ana");
  });

  it("while a sign-in is in flight the action button is off, the person can still leave with Create account, and the late refusal is not shown on the screen they moved to", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await leaveWhileWrongPasswordIsInFlight(h);
    expectLateRefusalIgnored(h);
  });

  it("phone log-in is unchanged: when the backend offers it, it is a text-message code to the number and never creates an account", async () => {
    const phone = "+50499999999";
    const h = createHarness({ authMethods: { email: true, phone: true }, accounts: { [phone]: { displayName: "Phone Pal" } } });
    await openRegister(h);
    await h.click("[data-method-phone]");
    await h.click("[data-switch-mode]"); // "I already have an account", on the phone journey
    expect(h.q("[data-send]")!.textContent).toBe("Send login code");
    expect(h.q("[data-password]")).toBeNull();
    await h.type("[data-contact]", "+504 9999-9999");
    await h.click("[data-send]");
    expect(h.state.otpCalls).toEqual([{ phone, options: { shouldCreateUser: false } }]);
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.state.verifyCalls).toEqual([{ phone, token: CODE, type: "sms" }]);
    expect(h.header().textContent).toBe("Hi, Phone Pal");
    expect(isOpen(h)).toBe(false);
    expect(h.state.signUpCalls).toBe(0);
    expect(h.state.passwordCalls).toEqual([]);
  });
});

/** Opens Log in (by the header button or by the API) and presses whatever the primary button of that screen is. */
async function pressPrimaryOnLogIn(h: Harness, email: string, route: "header button" | "api") {
  await h.ready;
  if (route === "api") {
    h.auth.openSignIn({ mode: "login" });
  } else {
    h.header().click();
  }
  await h.flush();
  await h.type("[data-contact]", email);
  if (h.q("[data-password]")) await h.type("[data-password]", "not the password");
  await h.click(h.q("[data-send]") ? "[data-send]" : "[data-password-submit]");
}

/** First press, a second click on the disabled button, then Enter twice in the password field. Returns what releases the held reply. */
async function doublePressLogIn(h: Harness, email: string) {
  await openLogIn(h);
  let release!: () => void;
  h.state.passwordGate = new Promise<void>((resolve) => { release = resolve; });
  await h.type("[data-contact]", email);
  await h.type("[data-password]", PASSWORD);
  h.q("[data-password-submit]")!.click();
  h.q("[data-password-submit]")!.click();
  const password = h.field("[data-password]");
  password.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  password.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await h.flush();
  return release;
}

/** A wrong password is on its way; the person presses Create account (still usable while busy) and the refusal arrives afterwards. */
async function leaveWhileWrongPasswordIsInFlight(h: Harness) {
  await openLogIn(h);
  let release!: () => void;
  h.state.passwordGate = new Promise<void>((resolve) => { release = resolve; });
  await h.type("[data-contact]", ANA);
  await h.type("[data-password]", "wrong password value");
  await h.click("[data-password-submit]");
  expect((h.q("[data-password-submit]") as HTMLButtonElement).disabled).toBe(true); // the action button is off while it is in flight
  expect((h.q("[data-switch-mode]") as HTMLButtonElement).disabled).toBe(false); // the way to another journey is not
  expect((h.q("[data-close]") as HTMLButtonElement).disabled).toBe(false); // nor is the way out
  await h.click("[data-switch-mode]"); // abandons the journey
  expect(h.q("[data-send]")).not.toBeNull();
  release();
  await h.flush(30);
}

/** The refusal belonged to the abandoned journey: it is not painted over the create-account screen, and nothing else happens. */
function expectLateRefusalIgnored(h: Harness) {
  expect(h.q("[data-send]")).not.toBeNull();
  expect(message(h)).toBe("");
  expect(h.text()).not.toContain("Couldn't sign in");
  expect(h.q("[data-password]")).toBeNull();
  expect(h.state.passwordCalls).toHaveLength(1);
  expect(h.state.log).toEqual(["signInPassword"]);
}

/** Create account is in flight (the code request is held); the person asks for Log in; the code request is then answered. */
async function abandonRegisterWhileCodeIsInFlight(h: Harness) {
  await openRegister(h);
  let release!: () => void;
  h.state.otpGate = new Promise<void>((resolve) => { release = resolve; });
  await h.type("[data-contact]", NEWCOMER);
  await h.click("[data-send]"); // in flight
  expect(h.state.otpCalls).toHaveLength(1);
  h.auth.openSignIn({ mode: "login" });
  await h.flush();
  expect(h.q("[data-password]")).not.toBeNull();
  release();
  await h.flush(30);
}

/** The reply belonged to the abandoned journey: the code screen never appears over the log-in screen. */
function expectNoCodeScreenOverLogIn(h: Harness) {
  expect(h.q("[data-code]")).toBeNull();
  expect(h.q("[data-password]")).not.toBeNull();
  expect(h.field("[data-contact]").value).toBe(NEWCOMER);
  expect(h.state.otpCalls).toHaveLength(1); // and nothing was sent a second time
  expect(h.state.verifyCalls).toEqual([]);
}

/** Create account is on its code screen and Create account is asked for again (and once with no journey named). */
async function askForTheSameJourneyOnTheCodeScreen(h: Harness) {
  await toCodeScreen(h, NEWCOMER);
  expect(h.q("[data-code]")).not.toBeNull();
  h.auth.openSignIn({ mode: "register" });
  await h.flush();
  h.auth.openSignIn({});
  await h.flush();
}

/** Asking for the journey already on screen leaves it as it is: the code screen stays and nothing is sent again. */
function expectCodeScreenKept(h: Harness) {
  expect(h.q("[data-code]")).not.toBeNull();
  expect(h.q("[data-send]")).toBeNull();
  expect(h.text()).toContain(NEWCOMER);
  expect(h.state.otpCalls).toHaveLength(1);
}

// =================================================================================================================================
// 2. Create account: email -> code -> name AND a password
// =================================================================================================================================

describe("Create account: the code only verifies the address; the name step also chooses a password", () => {
  it("email -> verification code -> the name step shows the name AND the two password fields; nothing was written yet", async () => {
    const h = createHarness();
    await openRegister(h);
    expect(h.q("[data-send]")!.textContent).toBe("Send verification code");
    expect(h.q("[data-password]")).toBeNull();
    await h.type("[data-contact]", NEWCOMER);
    await h.click("[data-send]");
    expect(h.state.otpCalls).toEqual([{ email: NEWCOMER, options: { shouldCreateUser: true } }]);
    expect(h.q("[data-code]")).not.toBeNull();
    expect(h.q("[data-password]")).toBeNull(); // no password before the address is verified
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.state.verifyCalls).toEqual([{ email: NEWCOMER, token: CODE, type: "email" }]);
    expect(h.text()).toContain("Choose your display name");
    expect(h.field("[data-display-name]").type).toBe("text");
    const first = h.field("[data-new-password]");
    const again = h.field("[data-new-password-confirm]");
    expect(first.type).toBe("password");
    expect(first.autocomplete).toBe("new-password");
    expect(first.placeholder).toBe(""); // the rule is not on the screen: it waits behind the «i»
    const rule = h.q("[data-password-rule]") as HTMLElement;
    expect([rule.hidden, first.getAttribute("aria-describedby")]).toEqual([true, rule.id]);
    (h.q("[data-password-info]") as HTMLButtonElement).click();
    expect(rule.hidden).toBe(false);
    expect(first.getAttribute("aria-label")).toBe("New password (at least 10, with letters and numbers)");
    expect(labelOf(h, "[data-new-password]")).toBe("Password");
    expect(again.type).toBe("password");
    expect(again.autocomplete).toBe("new-password");
    expect(again.placeholder).toBe("Once more");
    expect(again.getAttribute("aria-label")).toBe("Confirm password");
    expect(labelOf(h, "[data-new-password-confirm]")).toBe("Confirm password");
    expect(h.text()).toContain("Choose a password to log in with next time.");
    expect(h.q("[data-continue]")!.textContent).toBe("Save and enter");
    expect(h.q("[data-password]")).toBeNull(); // not the log-in field
    expect(h.state.log).toEqual(["otp", "verify"]); // no password sent and no member written before Continue
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.memberPosts).toEqual([]);
  });

  it.each([
    ["a password of 9 characters", "Nuevo", NINE_WITH_NUMBER, NINE_WITH_NUMBER, POLICY],
    ["a password without a number", "Nuevo", NO_NUMBER, NO_NUMBER, POLICY],
    ["a password without a letter", "Nuevo", NO_LETTER, NO_LETTER, POLICY],
    ["an empty password", "Nuevo", "", "", POLICY],
    ["two passwords that differ", "Nuevo", CHOSEN, `${CHOSEN}!`, MISMATCH],
    ["a confirmation left empty", "Nuevo", CHOSEN, "", MISMATCH],
    ["a name left empty (even with a good password)", "   ", CHOSEN, CHOSEN, "Enter a display name."],
  ] as Array<[string, string, string, string, string]>)(
    "is refused locally, before anything is sent: %s",
    async (_name, name, password, confirm, expected) => {
      const h = createHarness();
      await toNameStep(h);
      const logBefore = [...h.state.log];
      await fillNameStep(h, name, password, confirm);
      await h.click("[data-continue]");
      expect(message(h)).toBe(expected);
      expect(h.state.updateCalls).toEqual([]);
      expect(h.state.memberPosts).toEqual([]);
      expect(h.state.log).toEqual(logBefore);
      // still on the name step, nothing lost
      expect(isOpen(h)).toBe(true);
      expect(h.q("[data-new-password]")).not.toBeNull();
      expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(false);
    }
  );

  it("a good name and a password of exactly 10 characters: the password is sent FIRST (updateUser on the verified session), then the member is written, and the person ends up signed in with the panel closed", async () => {
    const h = createHarness();
    await toNameStep(h);
    await fillNameStep(h, "Nuevo", CHOSEN);
    const typed = [h.field("[data-new-password]"), h.field("[data-new-password-confirm]")];
    expect(typed.map((input) => input.value)).toEqual([CHOSEN, CHOSEN]);
    await h.click("[data-continue]");
    await h.flush(30); // the page's own look-up after Auth announced the change (USER_UPDATED) has time to land too
    expect(h.state.updateCalls).toEqual([{ password: CHOSEN, userId: `uid-${NEWCOMER}` }]);
    expect(h.state.memberPosts).toHaveLength(1);
    expect(h.state.memberPosts[0]).toMatchObject({ identifier: NEWCOMER, displayName: "Nuevo" });
    expect(h.state.memberPosts[0]!.raw).not.toContain(CHOSEN); // the password never travels to the member route
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]);
    expectPasswordThenMemberWrite(h);
    expect(h.state.signUpCalls).toBe(0);
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expectPasswordNoLongerInPanel(h, typed); // the two fields were taken out of the panel once Auth had the password
    // and the password that was set is what this address logs in with next time
    expect(h.passwords.get(NEWCOMER)).toBe(CHOSEN);
  });

  it("Enter in a password field submits the name step like Continue: the password first, then the member", async () => {
    const h = createHarness();
    await toNameStep(h);
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.key("Enter", h.field("[data-new-password-confirm]"));
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]);
    expect(h.header().textContent).toBe("Hi, Nuevo");
  });

  it("a password Auth refuses (weak_password) keeps the name step with the policy message and writes no member; a better one then finishes the sign-up", async () => {
    const h = createHarness();
    await toNameStep(h);
    h.state.updateError = { status: 422, code: "weak_password", message: "Password is known to be weak" };
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toHaveLength(1); // it was sent, and refused
    expect(message(h)).toBe(POLICY);
    expect(h.q("[data-msg]")!.style.color).toBe(ERROR_COLOR);
    expectNoMemberWritten(h);
    expect(isOpen(h)).toBe(true);
    expect(h.field("[data-display-name]").value).toBe("Nuevo"); // the typed name is kept
    expect(h.q("[data-new-password]")).not.toBeNull();
    expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(false);
    expect(h.header().textContent).not.toMatch(/^Hi,/);
    // a definite refusal may be corrected: another password, then the member
    h.state.updateError = null;
    await h.type("[data-new-password]", "another-twelve-3");
    await h.type("[data-new-password-confirm]", "another-twelve-3");
    await h.click("[data-continue]");
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "updateUser", "memberPost"]);
    expect(h.state.updateCalls.map((call) => call.password)).toEqual([CHOSEN, "another-twelve-3"]);
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expect(isOpen(h)).toBe(false);
  });

  it("the member write is never tried when Auth did not confirm the password: a session that ended says so, an unconfirmed write says 'try again', and neither shows the provider's text", async () => {
    for (const [updateError, expected] of [
      [{ status: 401, code: "session_expired", message: "private" }, VERIFICATION_ENDED],
      [{ status: 500, message: "private" }, RETRY],
      [{ status: 422, code: "weak_password", message: "private" }, "Use at least 10 characters, with letters and numbers. Your password must also meet the account's security requirements."],
    ] as const) {
      const h = createHarness();
      await toNameStep(h);
      h.state.updateError = updateError;
      await fillNameStep(h, "Nuevo", CHOSEN);
      await h.click("[data-continue]");
      expect(h.state.updateCalls, JSON.stringify(updateError)).toHaveLength(1);
      expectNoMemberWritten(h);
      expect(isOpen(h)).toBe(true);
      expect(message(h), JSON.stringify(updateError)).toBe(expected); // exactly the wording, never the provider's own text
      expect(h.q("[data-msg]")!.style.color).toBe(ERROR_COLOR);
      expect(h.field("[data-display-name]").value).toBe("Nuevo"); // what was typed is kept
      expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it("an unconfirmed password write is simply tried again: the retry sends it once more and, once Auth has it, the name is saved", async () => {
    const h = createHarness();
    await toNameStep(h);
    h.state.updateError = { status: 500, message: "private" };
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    expect(message(h)).toBe(RETRY);
    expectNoMemberWritten(h);
    h.state.updateError = null;
    await h.click("[data-continue]"); // the fields still hold what was typed
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "updateUser", "memberPost"]);
    expect(h.state.updateCalls.map((call) => call.password)).toEqual([CHOSEN, CHOSEN]);
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expect(isOpen(h)).toBe(false);
  });

  it("'the same password as now' means Auth already has it: that is a success (so any retry is safe) and the member is written once", async () => {
    const h = createHarness();
    await toNameStep(h);
    h.state.updateError = { status: 422, code: "same_password", message: "private" };
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    expectPasswordThenMemberWrite(h);
    expect(h.state.updateCalls).toHaveLength(1);
    expect(h.state.memberPosts).toHaveLength(1);
    expect(h.doc.body.textContent).not.toContain("private");
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expect(isOpen(h)).toBe(false);
  });

  it("if the profile save is not confirmed afterwards, the retry only CHECKS the save: the password and the name are not sent again", async () => {
    const h = createHarness();
    await toNameStep(h);
    h.state.memberPostStatus = 503; // the response says nothing about whether the member was written
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    expectPasswordThenMemberWrite(h);
    expect(h.state.updateCalls).toHaveLength(1);
    expect(message(h)).toBe(SAVE_UNCONFIRMED);
    // the screen offers a check, not another Continue: no name field, no password fields to send again
    expect(h.q("[data-check-profile]")).not.toBeNull();
    expect(h.q("[data-display-name]")).toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-new-password-confirm]")).toBeNull();
    expect(h.q("[data-continue]")).toBeNull();
    // the write had in fact landed: the check finds it and the person is signed in, without any second send
    h.members.set(NEWCOMER, { gamingMemberId: `gm-${NEWCOMER}`, displayName: "Nuevo" });
    await h.click("[data-check-profile]");
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expect(isOpen(h)).toBe(false);
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]);
  });

  it("if a check finds that nothing was saved, the name form comes back with the typed name; only the person's own Continue sends it again, and the password is never sent twice", async () => {
    const h = createHarness();
    await toNameStep(h);
    h.state.memberPostStatus = 503;
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    await h.click("[data-check-profile]");
    expect(h.q("[data-check-profile]")).toBeNull();
    expect(h.field("[data-display-name]").value).toBe("Nuevo");
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.state.memberPosts).toHaveLength(1);
    h.state.memberPostStatus = 200;
    await h.click("[data-continue]");
    expect(h.state.memberPosts).toHaveLength(2);
    expect(h.state.updateCalls).toHaveLength(1);
    expect(h.header().textContent).toBe("Hi, Nuevo");
  });

  it("if the profile save is REFUSED afterwards, the password fields are gone, the typed name stays, and correcting the name in place saves it without sending the password again", async () => {
    const h = createHarness();
    await toNameStep(h);
    h.state.memberPostStatus = 422;
    await fillNameStep(h, "Nuevo", CHOSEN);
    const typed = [h.field("[data-new-password]"), h.field("[data-new-password-confirm]")];
    await h.click("[data-continue]");
    expectPasswordSentOnce(h);
    expect(message(h)).toBe(PROFILE_FAILED);
    expectPasswordNoLongerInPanel(h, typed); // taken out once Auth had the password, even though the save failed
    expect(typed.map((input) => input.value)).toEqual(["", ""]); // and what was typed in them was cleared
    expect(h.field("[data-display-name]").value).toBe("Nuevo");
    expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(false);
    expect(h.header().textContent).not.toMatch(/^Hi,/);
    // correcting the name is all that is left: no password is asked for, none is sent
    h.state.memberPostStatus = 200;
    await h.type("[data-display-name]", "Nuevo S");
    await h.click("[data-continue]");
    expect(h.doc.body.textContent).not.toContain("at least 10 characters");
    expect(h.state.memberPosts.map((post) => post.displayName)).toEqual(["Nuevo", "Nuevo S"]);
    expectPasswordSentOnce(h);
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost", "memberPost"]);
    expect(h.header().textContent).toBe("Hi, Nuevo S");
    expect(isOpen(h)).toBe(false);
  });

  it("the same holds when the person leaves and comes back after a refused save: the name step no longer asks for a password they have already set", async () => {
    const h = createHarness();
    await toNameStep(h);
    h.state.memberPostStatus = 422;
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    expectPasswordSentOnce(h);
    expect(message(h)).toBe(PROFILE_FAILED);
    await h.key("Escape");
    expect(isOpen(h)).toBe(false);
    h.header().click();
    await h.flush();
    expect(isOpen(h)).toBe(true);
    expect(h.field("[data-display-name]")).not.toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-new-password-confirm]")).toBeNull();
    h.state.memberPostStatus = 200;
    await h.type("[data-display-name]", "Nuevo");
    await h.click("[data-continue]");
    expect(h.state.memberPosts).toHaveLength(2);
    expectPasswordSentOnce(h);
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost", "memberPost"]);
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expect(isOpen(h)).toBe(false);
  });

  it("while the name is being saved a second Enter sends nothing, and opening the panel again from the header keeps Continue off", async () => {
    const h = createHarness();
    await toNameStep(h);
    let release!: () => void;
    h.state.memberPostGate = new Promise<void>((resolve) => { release = resolve; });
    await fillNameStep(h, "Nuevo", CHOSEN);
    const enter = () => h.field("[data-display-name]").dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    enter();
    await h.flush();
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]); // the password is set and the name is on its way
    expectNameStepIntactWhileSaving(h);
    enter();
    await h.flush();
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]); // the second Enter reached the busy guard: nothing was sent
    h.header().click(); // closes the panel...
    await h.flush();
    h.header().click(); // ...and opens it again while the request is still out: the screen is drawn again, with its button still off
    await h.flush();
    expect(isOpen(h)).toBe(true);
    expect(h.field("[data-display-name]")).not.toBeNull();
    expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(true);
    release();
    await h.flush(30);
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]);
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expect(isOpen(h)).toBe(false);
  });

  it("setPassword acts only for the person it was asked for, only for a long enough password, and only with a session", async () => {
    const h = createHarness();
    await toNameStep(h);
    const owner = `uid-${NEWCOMER}`;
    // too short: refused before Auth is asked
    expect(await h.auth.setPassword(NINE, owner)).toMatchObject({ status: "error", kind: "policy" });
    expect(h.state.updateCalls).toEqual([]);
    // a different person than the one who verified the address: refused before Auth is asked
    expect(await h.auth.setPassword(CHOSEN, "uid-somebody-else")).toMatchObject({ status: "error", kind: "identity_changed" });
    expect(h.state.updateCalls).toEqual([]);
    // the right person: sent as { password } on the verified session
    expect(await h.auth.setPassword(CHOSEN, owner)).toEqual({ status: "updated" });
    expect(h.state.updateCalls).toEqual([{ password: CHOSEN, userId: owner }]);
    // nobody signed in: nothing to change
    h.state.session = null;
    expect(await h.auth.setPassword(CHOSEN, owner)).toMatchObject({ status: "error", kind: "identity_changed" });
    expect(h.state.updateCalls).toHaveLength(1);
  });

  it("a phone number has no password: the name step asks for the name only and no password is ever sent", async () => {
    const phone = "+50499999999";
    const h = createHarness({ authMethods: { email: true, phone: true } });
    await openRegister(h);
    await h.click("[data-method-phone]");
    await h.type("[data-contact]", "+504 9999-9999");
    await h.click("[data-send]");
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.text()).toContain("Choose your display name");
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-new-password-confirm]")).toBeNull();
    await h.type("[data-display-name]", "Phone Pal");
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.log).toEqual(["otp", "verify", "memberPost"]);
    expect(h.state.memberPosts[0]).toMatchObject({ identifier: phone, displayName: "Phone Pal" });
    expect(h.header().textContent).toBe("Hi, Phone Pal");
  });

  it("registering an address that already has an account ends on Welcome back: signed in as that person, no password asked or sent, nothing written", async () => {
    const h = createHarness({ accounts: { [ANA]: { displayName: "Ana" } } });
    await toCodeScreen(h, ANA);
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.text()).toContain("Welcome back");
    expect(h.text()).toContain("This email already has an account, so we signed you in as Ana.");
    expect(h.q("[data-welcome-continue]")).not.toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-display-name]")).toBeNull();
    expect(h.state.log).toEqual(["otp", "verify"]);
    expect(h.header().textContent).toBe("Hi, Ana");
    await h.click("[data-welcome-continue]");
    expect(isOpen(h)).toBe(false);
    expect(h.backdrop().style.display).toBe("none");
  });
});

// =================================================================================================================================
// 3. A person who signed in with a password but has no Gaming Member
// =================================================================================================================================

describe("a person who signed in with a password and has no Gaming Member gets a name-only step", () => {
  it("password log-in -> the name step without any password field -> the member is written and the person is signed in; no password is sent", async () => {
    const h = createHarness({ accounts: { "pat@example.com": { password: PASSWORD } } });
    await openLogIn(h);
    await logIn(h, "pat@example.com", PASSWORD);
    expect(h.state.log).toEqual(["signInPassword"]);
    expect(isOpen(h)).toBe(true);
    expect(h.text()).toContain("Choose your display name");
    expect(message(h)).toBe("We found your sign-in but no finished account. Choose a display name to finish.");
    expect(h.field("[data-display-name]")).not.toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-new-password-confirm]")).toBeNull();
    expect(h.q("[data-password]")).toBeNull();
    expect(h.q("[data-continue]")).not.toBeNull();
    // an empty name is refused; a name finishes it
    await h.click("[data-continue]");
    expect(message(h)).toBe("Enter a display name.");
    expect(h.state.memberPosts).toEqual([]);
    await h.type("[data-display-name]", "Pat");
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.log).toEqual(["signInPassword", "memberPost"]);
    expect(h.state.memberPosts[0]).toMatchObject({ identifier: "pat@example.com", displayName: "Pat" });
    expect(h.header().textContent).toBe("Hi, Pat");
    expect(isOpen(h)).toBe(false);
    expect(h.state.signUpCalls).toBe(0);
    expect(h.state.otpCalls).toEqual([]);
  });

  it("the name-only step stays name-only if the panel is closed and opened again (the person already proved a password)", async () => {
    const h = createHarness({ accounts: { "pat@example.com": { password: PASSWORD } } });
    await openLogIn(h);
    await logIn(h, "pat@example.com", PASSWORD);
    await h.key("Escape");
    expect(isOpen(h)).toBe(false);
    h.header().click();
    await h.flush();
    expect(h.field("[data-display-name]")).not.toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
  });
});

// =================================================================================================================================
// 4. The portal's log-in-only panel
// =================================================================================================================================

describe("the portal's login-only panel: password screen, no admin link, nothing to create", () => {
  const PORTAL = { accountEntry: "login-only", returnTo: "score-admin" };

  it("opens on the password screen with no create-account wording, no admin link and no code control", async () => {
    const h = createHarness({ attach: PORTAL, accounts: { "boss@example.com": { password: PASSWORD, displayName: "Boss" } } });
    await h.ready;
    expect(h.header().textContent).toBe("Sign in");
    h.header().click();
    await h.flush();
    expect(isOpen(h)).toBe(true);
    expect(h.field("[data-contact]").type).toBe("email");
    expect(h.field("[data-password]").type).toBe("password");
    expect(h.q("[data-password-submit]")!.textContent).toBe("Sign in");
    expect(h.q('a[href="/password.html"]')).not.toBeNull();
    expect(h.q("[data-close]")!.getAttribute("aria-label")).toBe("Close");
    expect((h.q("[data-close]") as HTMLButtonElement).hidden).toBe(false);
    expect(h.q("[data-back]")).toBeNull();
    expect(adminLinks(h)).toEqual([]);
    expect(h.text()).not.toMatch(/admin access/i);
    expect(h.q("[data-switch-mode]")).toBeNull();
    expect(h.q("[data-choose-login]")).toBeNull();
    expect(h.q("[data-choose-register]")).toBeNull();
    expect(h.text()).not.toMatch(/create (an )?account|I already have an account|Enter URBANO/i);
    expect(h.header().textContent).not.toMatch(/create/i);
    expectNoCodeWasRequested(h);
    expect(h.panel().getAttribute("aria-label")).toBe("Sign in");
  });

  it("asking for the other journey changes nothing: the portal can only log in", async () => {
    const h = createHarness({ attach: PORTAL, accounts: { "boss@example.com": { password: PASSWORD, displayName: "Boss" } } });
    await h.ready;
    h.auth.openSignIn({ mode: "register" });
    await h.flush();
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.q("[data-send]")).toBeNull();
    expect(h.text()).not.toMatch(/create (an )?account/i);
    expect(h.state.otpCalls).toEqual([]);
  });

  it("a correct password signs in and closes the window and its backdrop; a wrong one shows the new wording and requests no code", async () => {
    const h = createHarness({ attach: PORTAL, accounts: { "boss@example.com": { password: PASSWORD, displayName: "Boss" } } });
    await h.ready;
    h.header().click();
    await h.flush();
    await logIn(h, "boss@example.com", "wrong password value");
    expect(message(h)).toBe(WRONG_CREDENTIALS);
    expect(isOpen(h)).toBe(true);
    expectNoCodeWasRequested(h);
    await logIn(h, "boss@example.com", PASSWORD);
    expect(h.state.log).toEqual(["signInPassword", "signInPassword"]);
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.header().textContent).toBe("Hi, Boss");
  });

  it("an identity with no finished profile: the approved password closes the window and nothing else happens: no name step, no password fields, no member, nothing changed", async () => {
    const h = createHarness({ attach: PORTAL, accounts: { "pat@example.com": { password: PASSWORD } } });
    await h.ready;
    h.header().click();
    await h.flush();
    await logIn(h, "pat@example.com", PASSWORD);
    await h.flush(30);
    expectPortalClosedWithoutProfile(h);
    // opening it again is still only a log-in: the portal never turns into a name step
    h.header().click();
    await h.flush();
    expect(isOpen(h)).toBe(true);
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.field("[data-password]").value).toBe("");
    expect(h.q("[data-display-name]")).toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-switch-mode]")).toBeNull();
    expect(h.state.log).toEqual(["signInPassword"]);
  });

  it("Close leaves the window and the backdrop together", async () => {
    const h = createHarness({ attach: PORTAL });
    await h.ready;
    h.header().click();
    await h.flush();
    expect(h.backdrop().style.display).toBe("block");
    await h.click("[data-close]");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
  });
});

/** The portal after an approved password on an account with no Gaming profile: window gone, nobody created, nobody named. */
function expectPortalClosedWithoutProfile(h: Harness) {
  expect(h.panel().style.display).toBe("none");
  expect(h.backdrop().style.display).toBe("none");
  expect(h.q("[data-display-name]")).toBeNull();
  expect(h.q("[data-new-password]")).toBeNull();
  expect(h.q("[data-continue]")).toBeNull();
  expectNoPasswordTextKept(h);
  expect(h.header().textContent).toBe("Sign in"); // not "Hi, …" and never "Finish creating your account"
  expect(h.state.memberPosts).toEqual([]);
  expect(h.state.updateCalls).toEqual([]);
  expect(h.state.log).toEqual(["signInPassword"]);
}

// =================================================================================================================================
// 5. Presentation: a window in the middle of the screen
// =================================================================================================================================

describe("presentation: a fixed window centred on a backdrop, closed by the backdrop, Escape and approval", () => {
  it("the panel is position:fixed at 50% / 50% with a centring translate; the backdrop is its next sibling, a full-screen layer below it", async () => {
    const h = createHarness();
    await h.ready;
    const style = h.panel().style;
    expect(style.position).toBe("fixed");
    expect(style.top).toBe("50%");
    expect(style.left).toBe("50%");
    expect(style.transform).toBe("translate(-50%, -50%)");
    expect(h.panel().getAttribute("role")).toBe("dialog");
    // the panel is still the header button's next sibling, and the backdrop comes right after the panel
    expect(h.header().nextElementSibling).toBe(h.panel());
    expect(h.panel().nextElementSibling).toBe(h.backdrop());
    expect(h.backdrop()).toBe(h.doc.querySelector("[data-urbano-signin-backdrop]"));
    const layer = h.backdrop().style;
    expect(layer.position).toBe("fixed");
    for (const side of ["top", "right", "bottom", "left"] as const) expect(layer[side], side).toBe("0px");
    expect(Number(layer.zIndex)).toBeLessThan(Number(style.zIndex));
    expect(h.backdrop().getAttribute("aria-hidden")).toBe("true");
  });

  it("the backdrop's display follows the panel's: both hidden at first, both shown while open, both hidden when closed (button, approval)", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await h.ready;
    expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["none", "none"]);
    h.header().click();
    await h.flush();
    expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["block", "block"]);
    h.header().click(); // the button toggles
    await h.flush();
    expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["none", "none"]);
    await openLogIn(h);
    expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["block", "block"]);
    await logIn(h, ANA, PASSWORD);
    expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["none", "none"]);
    // the backdrop is still right after the panel once the sign-out link has been added to the header
    expect(h.panel().nextElementSibling).toBe(h.backdrop());
  });

  it("a press on the backdrop closes the panel; a press inside it, or on its own buttons, does not", async () => {
    const h = createHarness();
    await openLogIn(h);
    h.field("[data-password]").click();
    await h.flush();
    expect(isOpen(h)).toBe(true);
    await h.click("[data-switch-mode]"); // rebuilds the panel
    expect(isOpen(h)).toBe(true);
    expect(h.backdrop().style.display).toBe("block");
    h.backdrop().click();
    await h.flush();
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    // a press on the page behind (which is the same as the backdrop being gone) closes it too
    await openLogIn(h);
    h.doc.getElementById("elsewhere")!.click();
    await h.flush();
    expect(isOpen(h)).toBe(false);
  });

  it("Escape closes the panel and its backdrop, and focus returns to the header button", async () => {
    const h = createHarness();
    await openLogIn(h);
    const event = await h.key("Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.doc.activeElement).toBe(h.header());
    // Escape with nothing open does nothing
    const idle = await h.key("Escape");
    expect(idle.defaultPrevented).toBe(false);
  });

  it("Escape does nothing on the Welcome-back screen: it is left with its own button", async () => {
    const h = createHarness({ accounts: { [ANA]: { displayName: "Ana" } } });
    await toCodeScreen(h, ANA);
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.q("[data-welcome-continue]")).not.toBeNull();
    const event = await h.key("Escape");
    expect(event.defaultPrevented).toBe(false);
    expect(isOpen(h)).toBe(true);
    expect(h.backdrop().style.display).toBe("block");
    expect(h.q("[data-welcome-continue]")).not.toBeNull();
    await h.click("[data-welcome-continue]");
    expect(isOpen(h)).toBe(false);
  });

  it("closing the panel clears every typed password (log-in and name step) but keeps the typed email; reopening shows empty password fields", async () => {
    const h = createHarness();
    await openLogIn(h);
    await h.type("[data-contact]", ANA);
    await h.type("[data-password]", PASSWORD);
    const typedPassword = h.field("[data-password]");
    expect(typedPassword.value).toBe(PASSWORD);
    await h.key("Escape");
    expect(typedPassword.value).toBe(""); // cleared in place, not merely hidden
    h.header().click();
    await h.flush();
    expect(h.field("[data-contact]").value).toBe(ANA);
    expect(h.field("[data-password]").value).toBe("");
    // the same for the two fields of the name step
    const g = createHarness();
    await toNameStep(g);
    await fillNameStep(g, "Nuevo", CHOSEN);
    const first = g.field("[data-new-password]");
    const again = g.field("[data-new-password-confirm]");
    expect([first.value, again.value]).toEqual([CHOSEN, CHOSEN]);
    await g.key("Escape");
    expect([first.value, again.value]).toEqual(["", ""]);
    g.backdrop().click(); // (already closed) must stay closed and harmless
    await g.flush();
    expect(g.state.updateCalls).toEqual([]);
    expect(g.state.memberPosts).toEqual([]);
  });

  it("the panel closes by itself when sign-in is approved somewhere else (another tab)", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    await h.type("[data-password]", PASSWORD);
    expect(isOpen(h)).toBe(true);
    h.signInElsewhere(ANA);
    await h.flush(30);
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.header().textContent).toBe("Hi, Ana");
    expectNoPasswordTextKept(h);
  });

  it("Tab stays inside the panel: Tab on the last control goes to the first, Shift+Tab on the first goes to the last", async () => {
    const h = createHarness();
    await openLogIn(h);
    const items = () => Array.from(h.panel().querySelectorAll("a[href], button:not([disabled]), input:not([disabled])")) as HTMLElement[];
    const first = items()[0]!;
    const last = items()[items().length - 1]!;
    expect(first).toBe(h.q("[data-close]")); // the close button is the first thing in the window
    expect(items()[1]).toBe(h.field("[data-contact]"));
    expect(last).toBe(adminLinks(h)[0]); // the quiet link is the last thing in the window
    last.focus();
    const forward = await h.key("Tab", last);
    expect(forward.defaultPrevented).toBe(true);
    expect(h.doc.activeElement).toBe(first);
    const backward = await h.key("Tab", first, { shiftKey: true });
    expect(backward.defaultPrevented).toBe(true);
    expect(h.doc.activeElement).toBe(last);
    // from outside the panel Tab comes in at the first control
    h.header().focus();
    await h.key("Tab", h.header());
    expect(h.doc.activeElement).toBe(first);
  });

  it("on Welcome back, Tab reaches its Continue button: the close button that is hidden there does not hold up the keyboard", async () => {
    const h = createHarness({ accounts: { [ANA]: { displayName: "Ana" } } });
    await toNameStep(h, ANA);
    expect(h.q("[data-welcome-continue]")).not.toBeNull();
    expect((h.q("[data-close]") as HTMLButtonElement).hidden).toBe(true);
    await h.key("Tab", h.doc.body);
    expect(h.doc.activeElement).toBe(h.q("[data-welcome-continue]"));
  });
});

// =================================================================================================================================
// 6. The quiet "Admin access" link
// =================================================================================================================================

describe("Admin access: a quiet link to /admin.html on the first screens of the public panel only", () => {
  const expectAdminLink = (h: Harness) => {
    const links = adminLinks(h);
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href")).toBe("/admin.html");
    expect(links[0]!.textContent).toBe("Admin access");
    expect(links[0]!.tagName).toBe("A"); // a link, not a button that does something in the page
    expect(h.panel().lastElementChild).toBe(links[0]); // at the very bottom of the window
    expect(h.panel().style.fontSize).toBe("14px"); // the window's body text
    expect(h.win.getComputedStyle(links[0]!).fontSize).toBe("12px"); // quiet: smaller than that
  };

  it("is on the log-in (password) screen the window opens on and on the create-account email screen", async () => {
    const h = createHarness();
    await h.ready;
    h.header().click();
    await h.flush();
    expect(h.q("[data-password]")).not.toBeNull(); // the log-in screen
    expectAdminLink(h);
    await h.click("[data-switch-mode]"); // "Create account"
    expect(h.q("[data-send]")!.textContent).toBe("Send verification code"); // the create-account email screen
    expectAdminLink(h);
    await h.click("[data-switch-mode]"); // and back on the log-in screen through "I already have an account"
    expect(h.q("[data-password]")).not.toBeNull();
    expectAdminLink(h);
  });

  it("is NOT on the code screen, the name step, the Welcome-back screen or the 'retry sign-in check' screen", async () => {
    // code + name step (a new person)
    const fresh = createHarness();
    await toCodeScreen(fresh, NEWCOMER);
    expect(fresh.q("[data-code]")).not.toBeNull();
    expect(adminLinks(fresh)).toEqual([]);
    expect(fresh.text()).not.toMatch(/admin/i);
    await fresh.type("[data-code]", CODE);
    await fresh.click("[data-verify]");
    expect(fresh.q("[data-new-password]")).not.toBeNull();
    expect(adminLinks(fresh)).toEqual([]);
    expect(fresh.text()).not.toMatch(/admin/i);
    // name-only step (password sign-in, no member)
    const pat = createHarness({ accounts: { "pat@example.com": { password: PASSWORD } } });
    await openLogIn(pat);
    await logIn(pat, "pat@example.com", PASSWORD);
    expect(pat.q("[data-display-name]")).not.toBeNull();
    expect(adminLinks(pat)).toEqual([]);
    // Welcome back
    const back = createHarness({ accounts: { [ANA]: { displayName: "Ana" } } });
    await toCodeScreen(back, ANA);
    await back.type("[data-code]", CODE);
    await back.click("[data-verify]");
    expect(back.q("[data-welcome-continue]")).not.toBeNull();
    expect(adminLinks(back)).toEqual([]);
    // retry screen: the code was verified but the profile could not be read
    const retry = createHarness({ accounts: { [ANA]: { displayName: "Ana" } } });
    retry.state.memberStatus = 503;
    await toCodeScreen(retry, ANA);
    await retry.type("[data-code]", CODE);
    await retry.click("[data-verify]");
    expect(retry.q("[data-retry-code-profile]")).not.toBeNull();
    expect(adminLinks(retry)).toEqual([]);
    expect(retry.text()).not.toMatch(/admin/i);
  });

  it("is not in the portal's login-only panel", async () => {
    const h = createHarness({ attach: { accountEntry: "login-only" } });
    await h.ready;
    h.header().click();
    await h.flush();
    expect(h.q("[data-password]")).not.toBeNull();
    expect(adminLinks(h)).toEqual([]);
    expect(h.doc.querySelector("a[data-admin-access]")).toBeNull();
  });

  it("is only a link: showing it sends nothing and changes nothing", async () => {
    const h = createHarness();
    await openLogIn(h);
    expect(adminLinks(h)).toHaveLength(1);
    expect(h.state.log).toEqual([]);
    expect(isOpen(h)).toBe(true);
  });
});

// =================================================================================================================================
// 7. Opening the other journey
// =================================================================================================================================

describe("opening the other journey abandons the one on screen and keeps the typed email; asking for the same one leaves it as it is", () => {
  it("Log in -> Create account: the create-account email screen, the typed email kept, the typed password dropped, nothing sent", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    await h.type("[data-contact]", "typed@example.com");
    await h.type("[data-password]", PASSWORD);
    h.auth.openSignIn({ mode: "register" });
    await h.flush();
    expect(h.q("[data-send]")!.textContent).toBe("Send verification code");
    expect(h.field("[data-contact]").value).toBe("typed@example.com");
    expect(h.q("[data-password]")).toBeNull();
    expect(h.q("[data-switch-mode]")!.textContent).toBe("I already have an account");
    expect(h.state.log).toEqual([]);
  });

  it("Create account -> Log in: the password screen (never the code screen), the typed email kept", async () => {
    const h = createHarness();
    await openRegister(h);
    await h.type("[data-contact]", "typed@example.com");
    h.auth.openSignIn({ mode: "login" });
    await h.flush();
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    expect(h.field("[data-contact]").value).toBe("typed@example.com");
    expect(h.field("[data-password]").value).toBe("");
    expectNoCodeWasRequested(h);
    expect(h.state.log).toEqual([]);
  });

  it("from the code screen of Create account, asking for Log in abandons it: the password screen with the address, and the code is never used", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await toCodeScreen(h, ANA);
    expect(h.q("[data-code]")).not.toBeNull();
    h.auth.openSignIn({ mode: "login" });
    await h.flush();
    expect(h.q("[data-code]")).toBeNull();
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.field("[data-contact]").value).toBe(ANA);
    expect(h.state.verifyCalls).toEqual([]);
  });

  it("a reply that arrives for the abandoned journey is ignored: the code screen never appears over the log-in screen", async () => {
    const h = createHarness();
    await abandonRegisterWhileCodeIsInFlight(h);
    expectNoCodeScreenOverLogIn(h);
  });

  it("asking for the journey already on screen leaves it as it is: the code screen stays, nothing is sent again, and the code still works", async () => {
    const h = createHarness();
    await askForTheSameJourneyOnTheCodeScreen(h);
    expectCodeScreenKept(h);
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.q("[data-new-password]")).not.toBeNull();
  });

  it("asking for Log in while the log-in screen is on screen keeps what is typed and does not abandon a sign-in already in flight", async () => {
    const h = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    let release!: () => void;
    h.state.passwordGate = new Promise<void>((resolve) => { release = resolve; });
    await h.type("[data-contact]", ANA);
    await h.type("[data-password]", PASSWORD);
    await h.click("[data-password-submit]"); // in flight
    h.auth.openSignIn({ mode: "login" });
    await h.flush();
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.field("[data-contact]").value).toBe(ANA);
    release();
    await h.flush(30);
    expect(h.state.passwordCalls).toHaveLength(1);
    expect(h.panel().style.display).toBe("none"); // the sign-in that was in flight finished and closed the panel
    expect(h.header().textContent).toBe("Hi, Ana");
  });

  it("the panel's own switch buttons do the same: 'I already have an account' -> the password screen, 'Create an account instead' -> the email screen; the email is kept and no code is requested by either", async () => {
    const h = createHarness();
    await openRegister(h);
    await h.type("[data-contact]", "typed@example.com");
    await h.click("[data-switch-mode]");
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.field("[data-contact]").value).toBe("typed@example.com");
    await h.type("[data-contact]", "other@example.com");
    await h.click("[data-switch-mode]");
    expect(h.q("[data-send]")!.textContent).toBe("Send verification code");
    expect(h.field("[data-contact]").value).toBe("other@example.com");
    expect(h.state.log).toEqual([]);
  });
});

// =================================================================================================================================
// 8. Language
// =================================================================================================================================

describe("language: the new texts follow the page's language", () => {
  it("in Spanish (the default) the admin link, the password placeholders and the messages are Spanish", async () => {
    const h = createHarness({ i18n: true, accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await h.ready;
    h.header().click();
    await h.flush();
    expect(adminLinks(h)[0]!.textContent).toBe("Acceso admin"); // log-in screen
    expect(adminLinks(h)[0]!.getAttribute("href")).toBe("/admin.html");
    expect(h.field("[data-password]").getAttribute("aria-label")).toBe("Contraseña");
    expect(labelOf(h, "[data-password]")).toBe("Contraseña");
    expect(h.q("[data-close]")!.getAttribute("aria-label")).toBe("Cerrar");
    expect(h.q("[data-reveal]")!.getAttribute("aria-label")).toBe("Mostrar contraseña");
    await h.click("[data-reveal]");
    expect(h.q("[data-reveal]")!.getAttribute("aria-label")).toBe("Ocultar contraseña");
    expect(h.text()).toContain("Entrá con tu correo y tu contraseña.");
    expect(h.text()).toContain("¿Primera vez?");
    await logIn(h, ANA, "otra contraseña cualquiera");
    expect(message(h)).toContain("Establecer o recuperar mi contraseña");
    expect(message(h)).not.toMatch(/código|codigo|code/i);
    expect(message(h)).not.toBe(WRONG_CREDENTIALS);
    expectNoCodeWasRequested(h);
    await h.click("[data-switch-mode]");
    expect(h.q("[data-send]")).not.toBeNull();
    expect(adminLinks(h)[0]!.textContent).toBe("Acceso admin"); // create-account email screen
  });

  it("in Spanish the name step's password fields, note and refusals are Spanish", async () => {
    const h = createHarness({ i18n: true });
    await toNameStep(h);
    expect((h.q("[data-password-rule]") as HTMLElement).textContent).toContain("Usá al menos 10 caracteres, con letras y números.");
    expect((h.q("[data-password-info]") as HTMLElement).getAttribute("aria-label")).toBe("Requisitos de la contraseña");
    expect(h.field("[data-new-password]").getAttribute("aria-label")).toBe("Nueva contraseña (mínimo 10, con letras y números)");
    expect(labelOf(h, "[data-new-password]")).toBe("Contraseña");
    expect(h.field("[data-new-password-confirm]").placeholder).toBe("Otra vez");
    expect(h.field("[data-new-password-confirm]").getAttribute("aria-label")).toBe("Confirmar contraseña");
    expect(labelOf(h, "[data-new-password-confirm]")).toBe("Confirmar contraseña");
    expect(h.q("[data-continue]")!.textContent).toBe("Guardar y entrar");
    expect(h.text()).toContain("Elegí una contraseña para ingresar la próxima vez.");
    expect(adminLinks(h)).toEqual([]);
    await fillNameStep(h, "Nuevo", NINE);
    await h.click("[data-continue]");
    expect(message(h)).toBe("Usá al menos 10 caracteres, con letras y números. La contraseña también debe cumplir los requisitos de seguridad de la cuenta.");
    await fillNameStep(h, "Nuevo", CHOSEN, `${CHOSEN}x`);
    await h.click("[data-continue]");
    expect(message(h)).toBe("Las contraseñas no coinciden.");
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.memberPosts).toEqual([]);
  });

  it("changing the language redraws the screen in the new one and keeps what was typed (email, password; name and both new passwords)", async () => {
    const h = createHarness({ i18n: true, accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    await h.type("[data-contact]", ANA);
    await h.type("[data-password]", PASSWORD);
    expect(adminLinks(h)[0]!.textContent).toBe("Acceso admin");
    h.win.UrbanoI18n.setLang("en");
    await h.flush();
    expect(isOpen(h)).toBe(true);
    expect(adminLinks(h)[0]!.textContent).toBe("Admin access");
    expect(h.field("[data-contact]").value).toBe(ANA);
    expect(h.field("[data-password]").value).toBe(PASSWORD);
    expect(h.state.log).toEqual([]);
    // the name step, in English and back in Spanish
    const g = createHarness({ i18n: true });
    await toNameStep(g);
    await fillNameStep(g, "Nuevo", CHOSEN);
    g.win.UrbanoI18n.setLang("en");
    await g.flush();
    expect((g.q("[data-password-rule]") as HTMLElement).textContent).toContain("Use at least 10 characters, with letters and numbers.");
    expect(g.field("[data-new-password]").getAttribute("aria-label")).toBe("New password (at least 10, with letters and numbers)");
    expect(g.field("[data-display-name]").value).toBe("Nuevo");
    expect(g.field("[data-new-password]").value).toBe(CHOSEN);
    expect(g.field("[data-new-password-confirm]").value).toBe(CHOSEN);
    expect(g.state.updateCalls).toEqual([]);
    await g.click("[data-continue]");
    expect(g.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]);
    expect(g.header().textContent).toBe("Hi, Nuevo");
  });
});

// =================================================================================================================================
// The redesigned window: opens on Log in, show/hide password, close button, backdrop, retry after a failed profile read
// =================================================================================================================================

/** The window's first screen is Log in itself: nothing to choose first and nothing to go back to. */
function expectOpensOnLogIn(h: Harness) {
  expect(isOpen(h)).toBe(true);
  expect(h.q("[data-password]")).not.toBeNull();
  expect(h.q("[data-password-submit]")).not.toBeNull();
  expect(h.q("[data-switch-mode]")!.textContent).toBe("Create account");
  for (const gone of ["[data-choose-login]", "[data-choose-register]", "[data-back]", "[data-send]"]) expect(h.q(gone), gone).toBeNull();
}

/** A password field that is hiding what was typed, with its control saying so. */
function expectHidden(h: Harness, selector: string) {
  expect(h.field(selector).type).toBe("password");
  expect(revealOf(h, selector).getAttribute("aria-pressed")).toBe("false");
  expect(revealOf(h, selector).getAttribute("aria-label")).toBe("Show password");
}

function expectShown(h: Harness, selector: string) {
  expect(h.field(selector).type).toBe("text");
  expect(revealOf(h, selector).getAttribute("aria-pressed")).toBe("true");
  expect(revealOf(h, selector).getAttribute("aria-label")).toBe("Hide password");
}

/** A login-only sign-in is in flight; the person presses the close button, the refusal arrives, and the window is opened again. */
async function closePortalWhileSigningIn(h: Harness) {
  await h.ready;
  h.header().click();
  await h.flush();
  const gate = hold();
  h.state.passwordGate = gate.promise;
  await logIn(h, "boss@example.com", "wrong password value");
  await h.click("[data-close]");
  expect(isOpen(h)).toBe(false);
  gate.release();
  await h.flush(30);
  h.header().click();
  await h.flush();
}

function expectAttemptGivenUp(h: Harness) {
  expect(isOpen(h)).toBe(true);
  expect(message(h)).toBe(""); // the refusal of the given-up attempt is not waiting in the reopened window
  expect((h.q("[data-password-submit]") as HTMLButtonElement).disabled).toBe(false);
  expect(h.state.passwordCalls).toHaveLength(1);
}

/** A click on the dimmed area that goes no further than <body>: only the backdrop's own listener can act on it. */
async function pressBackdropOnly(h: Harness) {
  await openLogIn(h);
  h.doc.body.addEventListener("click", (event) => event.stopPropagation());
  h.backdrop().click();
  await h.flush();
}

/** A new person verifies the code, the profile read fails, and "Retry sign-in check" then succeeds. */
async function retrySignInCheckAsNewcomer(h: Harness) {
  h.state.memberStatus = 503;
  await toNameStep(h);
  expect(h.q("[data-retry-code-profile]")).not.toBeNull();
  expect(h.q("[data-display-name]")).toBeNull();
  h.state.memberStatus = 200;
  await h.click("[data-retry-code-profile]");
}

describe("the window opens on Log in: there is no chooser", () => {
  it.each([
    ["the header button", async (h: Harness) => { h.header().click(); }],
    ["openSignIn()", async (h: Harness) => { h.auth.openSignIn(); }],
    ["openSignIn({})", async (h: Harness) => { h.auth.openSignIn({}); }],
  ] as Array<[string, (h: Harness) => Promise<void>]>)("opened with %s: the Log in form at once, Create account as a link under it, the URBANO logo, nothing sent", async (_name, openIt) => {
    const h = createHarness();
    await h.ready;
    await openIt(h);
    await h.flush();
    expectOpensOnLogIn(h);
    expect(h.q("img")!.getAttribute("alt")).toBe("URBANO");
    expect(h.state.log).toEqual([]);
    await h.click("[data-switch-mode]");
    expect(h.q("[data-send]")!.textContent).toBe("Send verification code");
    expect(h.state.log).toEqual([]);
  });
});

describe("show and hide the password", () => {
  it("the control shows what was typed and hides it again, keeps the text, sends nothing and leaves the window open", async () => {
    const h = createHarness();
    await openLogIn(h);
    await h.type("[data-password]", PASSWORD);
    expectHidden(h, "[data-password]");
    await h.click("[data-reveal]");
    expectShown(h, "[data-password]");
    expect(h.field("[data-password]").value).toBe(PASSWORD);
    await h.click("[data-reveal]");
    expectHidden(h, "[data-password]");
    expect(h.field("[data-password]").value).toBe(PASSWORD);
    expect(isOpen(h)).toBe(true);
    expect(h.state.log).toEqual([]);
  });

  it("a redraw hides it again: after closing and reopening, after going to Create account and back, and after a language change", async () => {
    const h = createHarness({ i18n: true });
    h.win.UrbanoI18n.setLang("en");
    await openLogIn(h);
    await h.click("[data-reveal]");
    expectShown(h, "[data-password]");
    await h.click("[data-close]");
    h.header().click();
    await h.flush();
    expectHidden(h, "[data-password]");

    await h.click("[data-reveal]");
    await h.click("[data-switch-mode]");
    await h.click("[data-switch-mode]");
    expectHidden(h, "[data-password]");

    await h.type("[data-password]", PASSWORD);
    await h.click("[data-reveal]");
    h.win.UrbanoI18n.setLang("es");
    await h.flush();
    expect(h.field("[data-password]").type).toBe("password");
    expect(revealOf(h, "[data-password]").getAttribute("aria-pressed")).toBe("false");
    expect(h.field("[data-password]").value).toBe(PASSWORD);
  });

  it("each of the two new-password fields has its own control", async () => {
    const h = createHarness();
    await toNameStep(h);
    await fillNameStep(h, "Nuevo", CHOSEN);
    revealOf(h, "[data-new-password]").click();
    await h.flush();
    expectShown(h, "[data-new-password]");
    expectHidden(h, "[data-new-password-confirm]");
    revealOf(h, "[data-new-password-confirm]").click();
    await h.flush();
    expectShown(h, "[data-new-password-confirm]");
    await h.click("[data-continue]"); // a shown password is sent like a hidden one
    expect(h.state.updateCalls.map((call) => call.password)).toEqual([CHOSEN]);
    expect(h.header().textContent).toBe("Hi, Nuevo");
  });
});

describe("the close button", () => {
  it("closes the window and its backdrop, clears the typed password, returns focus to the header button and sends nothing", async () => {
    const h = createHarness();
    await openLogIn(h);
    await h.type("[data-password]", PASSWORD);
    const typed = h.field("[data-password]");
    await h.click("[data-close]");
    expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["none", "none"]);
    expect(typed.value).toBe("");
    expect(h.doc.activeElement).toBe(h.header());
    expect(h.state.log).toEqual([]);
  });

  it("is on every screen of a journey (email, code, name step, retry check) and hidden on Welcome back only", async () => {
    const shown = (h: Harness) => !(h.q("[data-close]") as HTMLButtonElement).hidden;
    const h = createHarness();
    await openRegister(h);
    expect(shown(h)).toBe(true);
    await h.type("[data-contact]", NEWCOMER);
    await h.click("[data-send]");
    expect(shown(h)).toBe(true);
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(shown(h)).toBe(true);

    const retry = createHarness();
    retry.state.memberStatus = 503;
    await toNameStep(retry);
    expect(retry.q("[data-retry-code-profile]")).not.toBeNull();
    expect(shown(retry)).toBe(true);

    const back = createHarness({ accounts: { [ANA]: { displayName: "Ana" } } });
    await toNameStep(back, ANA);
    expect(back.q("[data-welcome-continue]")).not.toBeNull();
    expect(shown(back)).toBe(false);
  });

  it("in the login-only window it also gives the attempt up: the late refusal is not there when it is opened again", async () => {
    const h = createHarness({ attach: { accountEntry: "login-only" }, accounts: { "boss@example.com": { password: PASSWORD, displayName: "Boss" } } });
    await closePortalWhileSigningIn(h);
    expectAttemptGivenUp(h);
  });
});

describe("a press on the dimmed area closes the window", () => {
  it("by the backdrop's own listener (a phone browser may send no click without one), and clears the typed password", async () => {
    const h = createHarness();
    await pressBackdropOnly(h);
    expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["none", "none"]);
    expect(h.backdrop().style.cursor).toBe("pointer");
    expect(h.state.log).toEqual([]);
  });
});

describe("Retry sign-in check for a new account", () => {
  it("goes on to the name step, where the name and password are saved and the person is signed in", async () => {
    const h = createHarness();
    await retrySignInCheckAsNewcomer(h);
    expect(h.q("[data-display-name]")).not.toBeNull();
    expect(h.q("[data-new-password]")).not.toBeNull();
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    await h.flush(30);
    expect(h.state.log).toEqual(["otp", "verify", "updateUser", "memberPost"]);
    expect(h.state.memberPosts[0]).toMatchObject({ identifier: NEWCOMER, displayName: "Nuevo" });
    expect(h.header().textContent).toBe("Hi, Nuevo");
    expect(isOpen(h)).toBe(false);
  });
});

// =================================================================================================================================
// 9. Negative controls
// =================================================================================================================================

/** Replaces each `from` (which must occur EXACTLY once in the module text, or the control throws) in an in-memory copy. Nothing is written. */
function mutate(source: string, edits: Array<[string, string]>) {
  let out = source;
  for (const [from, to] of edits) {
    const parts = out.split(from);
    if (parts.length !== 2) throw new Error(`mutation anchor must occur exactly once (found ${parts.length - 1}): ${from}`);
    out = parts.join(to);
  }
  expect(out).not.toBe(source);
  return out;
}

describe("negative controls: the critical assertions fail against a mutated copy of the module (the file on disk is never touched)", () => {
  it("Log in never requests a code: with BOTH guards that send log-in to the password screen removed, the same assertion fails and a code IS requested", async () => {
    const mutated = mutate(SOURCE, [
      ['return journey === "login" ? "password" : "method";', 'return "method";'],
      ['if (step === "method" && mode === "login" && channel === "email") step = "password";', ""],
    ]);
    const h = createHarness({ source: mutated, accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await pressPrimaryOnLogIn(h, ANA, "api");
    expect(h.state.otpCalls).toEqual([{ email: ANA, options: { shouldCreateUser: false } }]); // the mutation took effect
    expect(h.state.passwordCalls).toEqual([]);
    expect(() => expectNoCodeWasRequested(h)).toThrow();
    // and the same scenario on the real module passes the same assertion
    const real = createHarness({ accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await pressPrimaryOnLogIn(real, ANA, "api");
    expect(() => expectNoCodeWasRequested(real)).not.toThrow();
  });

  it("password BEFORE the member write: with the password moved after the write, the order assertion fails", async () => {
    const mutated = mutate(SOURCE, [
      ["const set = await auth.setPassword(password, owner);", 'const set = { status: "updated" };'],
      [
        "result = profileWriteUncertain ? await auth.recheckProfileWrite(owner) : await auth.completeProfile(name, owner);",
        "result = profileWriteUncertain ? await auth.recheckProfileWrite(owner) : await auth.completeProfile(name, owner);\n      if (password !== null) await auth.setPassword(password, owner);",
      ],
    ]);
    const h = createHarness({ source: mutated });
    await toNameStep(h);
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    expect(h.state.log.filter((event) => event === "updateUser" || event === "memberPost")).toEqual(["memberPost", "updateUser"]); // the mutation took effect
    expect(() => expectPasswordThenMemberWrite(h)).toThrow();
  });

  it("a refused password writes no member: with the password step no longer deciding, a member IS written after a weak_password and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [
      ["const set = await auth.setPassword(password, owner);", 'const set = { status: "updated" };'],
      [
        "result = profileWriteUncertain ? await auth.recheckProfileWrite(owner) : await auth.completeProfile(name, owner);",
        "result = profileWriteUncertain ? await auth.recheckProfileWrite(owner) : await auth.completeProfile(name, owner);\n      if (password !== null) await auth.setPassword(password, owner);",
      ],
    ]);
    const h = createHarness({ source: mutated });
    await toNameStep(h);
    h.state.updateError = { status: 422, code: "weak_password", message: "Password is known to be weak" };
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    expect(h.state.memberPosts).toHaveLength(1); // the mutation took effect
    expect(() => expectNoMemberWritten(h)).toThrow();
  });

  it("no second password send on retry: without the 'this person already set one' memory, the reopened name step asks again and a second updateUser is sent", async () => {
    const mutated = mutate(SOURCE, [["passwordKnownFor = owner;", ""]]);
    const h = createHarness({ source: mutated });
    await toNameStep(h);
    h.state.memberPostStatus = 422;
    await fillNameStep(h, "Nuevo", CHOSEN);
    await h.click("[data-continue]");
    await h.key("Escape");
    h.header().click();
    await h.flush();
    expect(h.q("[data-new-password]")).not.toBeNull(); // the mutation took effect: it asks for a password again
    await h.type("[data-display-name]", "Nuevo");
    await h.type("[data-new-password]", "another-twelve-3");
    await h.type("[data-new-password-confirm]", "another-twelve-3");
    h.state.memberPostStatus = 200;
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toHaveLength(2);
    expect(() => expectPasswordSentOnce(h)).toThrow();
    // the real module, same steps: the name step has no password fields, so there is nothing to fill and nothing is sent again
    const real = createHarness();
    await toNameStep(real);
    real.state.memberPostStatus = 422;
    await fillNameStep(real, "Nuevo", CHOSEN);
    await real.click("[data-continue]");
    await real.key("Escape");
    real.header().click();
    await real.flush();
    expect(real.q("[data-new-password]")).toBeNull();
    real.state.memberPostStatus = 200;
    await real.type("[data-display-name]", "Nuevo");
    await real.click("[data-continue]");
    expect(() => expectPasswordSentOnce(real)).not.toThrow();
  });

  it("one request per sign-in: without the busy guard on the password submit, Enter pressed twice sends three requests and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [[
      "const submit = async () => {\n      if (busy) return;\n      const myFlow = flowId;",
      "const submit = async () => {\n      const myFlow = flowId;",
    ]]);
    const h = createHarness({ source: mutated, accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    const release = await doublePressLogIn(h, ANA);
    release();
    await h.flush(40);
    expect(h.state.passwordCalls.length).toBeGreaterThan(1); // the mutation took effect
    expect(() => expectOneSignInRequest(h)).toThrow();
  });

  it("closing clears the typed passwords: without the clearing line the password stays in the hidden field and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [[
      'panel.querySelectorAll("[data-password], [data-new-password], [data-new-password-confirm]").forEach((field) => { field.value = ""; });',
      "",
    ]]);
    const h = createHarness({ source: mutated });
    await openLogIn(h);
    await h.type("[data-password]", PASSWORD);
    await h.key("Escape");
    expect(h.panel().style.display).toBe("none");
    expect(h.field("[data-password]").value).toBe(PASSWORD); // the mutation took effect
    expect(() => expectNoPasswordTextKept(h)).toThrow();
  });

  it("the backdrop follows the panel: without the backdrop line the window opens over an undimmed page and the pair assertion fails", async () => {
    const mutated = mutate(SOURCE, [['backdrop.style.display = visible ? "block" : "none";', ""]]);
    const h = createHarness({ source: mutated });
    await openLogIn(h);
    expect(h.panel().style.display).toBe("block");
    expect(h.backdrop().style.display).toBe("none"); // the mutation took effect
    expect(() => expect([h.panel().style.display, h.backdrop().style.display]).toEqual(["block", "block"])).toThrow();
  });

  it("Escape is ignored on Welcome back: without that guard Escape closes the screen and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [['if (step === "welcomeBack") return;', ""]]);
    const h = createHarness({ source: mutated, accounts: { [ANA]: { displayName: "Ana" } } });
    await toCodeScreen(h, ANA);
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.q("[data-welcome-continue]")).not.toBeNull();
    await h.key("Escape");
    expect(h.panel().style.display).toBe("none"); // the mutation took effect
    expect(() => expect(isOpen(h)).toBe(true)).toThrow();
  });

  it("the admin link is absent from the portal panel: without the portal exception the portal shows it and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [["if (loginOnly) return document.createDocumentFragment();", ""]]);
    const h = createHarness({ source: mutated, attach: { accountEntry: "login-only" } });
    await h.ready;
    h.header().click();
    await h.flush();
    expect(adminLinks(h)).toHaveLength(1); // the mutation took effect
    expect(() => expect(adminLinks(h)).toEqual([])).toThrow();
  });

  it("stale answers are ignored: without the flow check on the password submit, a refusal that arrives after the journey was left is painted over the create-account screen", async () => {
    const mutated = mutate(SOURCE, [[
      'setBusy(false); } }\n      if (myFlow !== flowId) return;',
      'setBusy(false); } }',
    ]]);
    const h = createHarness({ source: mutated, accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await leaveWhileWrongPasswordIsInFlight(h);
    expect(message(h)).toBe(WRONG_CREDENTIALS); // the mutation took effect
    expect(() => expectLateRefusalIgnored(h)).toThrow();
  });

  it("a code reply for an abandoned Create account is ignored: without the flow check on sending, the code screen replaces the log-in screen", async () => {
    const mutated = mutate(SOURCE, [[
      "if (myFlow !== flowId) return; // a given-up request's late answer must not switch the buttons of the journey that replaced it\n    setBusy(false);",
      "setBusy(false);",
    ]]);
    const h = createHarness({ source: mutated });
    await abandonRegisterWhileCodeIsInFlight(h);
    expect(h.q("[data-code]")).not.toBeNull(); // the mutation took effect
    expect(() => expectNoCodeScreenOverLogIn(h)).toThrow();
  });

  it("asking for the same journey leaves it as it is: without the 'other journey only' condition it restarts at the first screen and the code screen is lost", async () => {
    const mutated = mutate(SOURCE, [[
      'if (mode !== null && mode !== next) { abandonFlow(); step = "entry"; lastMessage',
      'if (mode !== null) { abandonFlow(); step = "entry"; lastMessage',
    ]]);
    const h = createHarness({ source: mutated });
    await askForTheSameJourneyOnTheCodeScreen(h);
    expect(h.q("[data-code]")).toBeNull(); // the mutation took effect: back at the email screen
    expect(() => expectCodeScreenKept(h)).toThrow();
  });

  it("the password fields leave the panel once Auth has the password: without the redraw of the name form they stay on screen after a refused save and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [["if (panelOpen && input) {", "if (false && panelOpen && input) {"]]);
    const h = createHarness({ source: mutated });
    await toNameStep(h);
    h.state.memberPostStatus = 422;
    await fillNameStep(h, "Nuevo", CHOSEN);
    const typed = [h.field("[data-new-password]"), h.field("[data-new-password-confirm]")];
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toHaveLength(1);
    expect(h.panel().contains(typed[0]!)).toBe(true); // the mutation took effect: the two fields are still there
    expect(() => expectPasswordNoLongerInPanel(h, typed)).toThrow();
  });

  it("what was typed is cleared once sent: without the clearing after the password was set, the detached fields still hold it and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [[
      'panel.querySelectorAll("[data-new-password], [data-new-password-confirm]").forEach((field) => { field.value = ""; });\n        if (panelOpen && input) {',
      "if (panelOpen && input) {",
    ]]);
    const h = createHarness({ source: mutated });
    await toNameStep(h);
    h.state.memberPostStatus = 422;
    await fillNameStep(h, "Nuevo", CHOSEN);
    const typed = [h.field("[data-new-password]"), h.field("[data-new-password-confirm]")];
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toHaveLength(1);
    expect(typed.map((input) => input.value)).toEqual([CHOSEN, CHOSEN]); // the mutation took effect
    expect(() => expect(typed.map((input) => input.value)).toEqual(["", ""])).toThrow();
  });

  it("the panel closes when sign-in is approved elsewhere: without BOTH closes (the identity reset and the state change) it stays open over the signed-in page", async () => {
    // Two independent paths close the panel (the page is told the person changed, and the new state is applied): both must go.
    const mutated = mutate(SOURCE, [
      ['if (panelOpen && step !== "welcomeBack") closePanel();', ""],
      ["panel.replaceChildren();\n          closePanel();", "panel.replaceChildren();"],
    ]);
    const h = createHarness({ source: mutated, accounts: { [ANA]: { password: PASSWORD, displayName: "Ana" } } });
    await openLogIn(h);
    h.signInElsewhere(ANA);
    await h.flush(30);
    expect(h.header().textContent).toBe("Hi, Ana");
    expect(isOpen(h)).toBe(true); // the mutation took effect
    expect(() => expect(h.panel().style.display).toBe("none")).toThrow();
  });

  it("opens on Log in: without the line that turns the first step into a journey's screen the window opens empty and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [['if (step === "entry") { mode = mode || "login"; step = firstStepFor(mode); }', ""]]);
    const h = createHarness({ source: mutated });
    await h.ready;
    h.header().click();
    await h.flush();
    expect(h.q("[data-password]")).toBeNull(); // the mutation took effect
    expect(() => expectOpensOnLogIn(h)).toThrow();
  });

  it("show password: without the line that changes the field's type the text stays hidden and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [['input.type = show ? "text" : "password";', ""]]);
    const h = createHarness({ source: mutated });
    await openLogIn(h);
    await h.click("[data-reveal]");
    expect(h.field("[data-password]").type).toBe("password"); // the mutation took effect
    expect(() => expectShown(h, "[data-password]")).toThrow();
  });

  it("a redrawn screen hides the password: a log-in field drawn visible fails the same assertion", async () => {
    const mutated = mutate(SOURCE, [['attrs: { type: "password", "data-password": ""', 'attrs: { type: "text", "data-password": ""']]);
    const h = createHarness({ source: mutated });
    await openLogIn(h);
    await h.click("[data-switch-mode]");
    await h.click("[data-switch-mode]");
    expect(h.field("[data-password]").type).toBe("text"); // the mutation took effect
    expect(() => expectHidden(h, "[data-password]")).toThrow();
  });

  it("the close button: without its listener the window stays open", async () => {
    const mutated = mutate(SOURCE, [['closeControl.addEventListener("click", dismissPanel);', ""]]);
    const h = createHarness({ source: mutated });
    await openLogIn(h);
    await h.click("[data-close]");
    expect(isOpen(h)).toBe(true); // the mutation took effect
    expect(() => expect(h.panel().style.display).toBe("none")).toThrow();
  });

  it("close gives up a login-only attempt: without that line the late refusal is waiting in the reopened window", async () => {
    const mutated = mutate(SOURCE, [["if (loginOnly) abandonFlow();\n    closePanel();", "closePanel();"]]);
    const h = createHarness({ source: mutated, attach: { accountEntry: "login-only" }, accounts: { "boss@example.com": { password: PASSWORD, displayName: "Boss" } } });
    await closePortalWhileSigningIn(h);
    expect(message(h)).toBe(WRONG_CREDENTIALS); // the mutation took effect
    expect(() => expectAttemptGivenUp(h)).toThrow();
  });

  it("the backdrop's own listener: without it a click that reaches only the backdrop closes nothing", async () => {
    const mutated = mutate(SOURCE, [['    if (panelOpen) closePanel();\n  });', "  });"]]);
    const h = createHarness({ source: mutated });
    await pressBackdropOnly(h);
    expect(isOpen(h)).toBe(true); // the mutation took effect
    expect(() => expect(h.panel().style.display).toBe("none")).toThrow();
  });

  it("the portal closes after an approved password with no profile: with the old message in its place the window stays and the assertion fails", async () => {
    const mutated = mutate(SOURCE, [[
      'else if (result.status === "profile_incomplete") { closePanel(); renderSignedOut(true); }',
      'else if (result.status === "profile_incomplete") { setPanelMessage("not ready", true); }',
    ]]);
    const h = createHarness({ source: mutated, attach: { accountEntry: "login-only" }, accounts: { "pat@example.com": { password: PASSWORD } } });
    await h.ready;
    h.header().click();
    await h.flush();
    await logIn(h, "pat@example.com", PASSWORD);
    await h.flush(30);
    expect(message(h)).toBe("not ready"); // the mutation took effect
    expect(() => expectPortalClosedWithoutProfile(h)).toThrow();
  });

  it("Retry sign-in check: with the retried answer treated like the portal's (no name step), a new account cannot save its name", async () => {
    const mutated = mutate(SOURCE, [[
      'if (result.status === "profile_incomplete" && loginOnly) {',
      'if (result.status === "profile_incomplete" && (loginOnly || code === null)) {',
    ]]);
    const h = createHarness({ source: mutated });
    await retrySignInCheckAsNewcomer(h);
    expect(isOpen(h)).toBe(false); // the mutation took effect
    expect(() => expect(h.q("[data-display-name]")).not.toBeNull()).toThrow();
  });
});
