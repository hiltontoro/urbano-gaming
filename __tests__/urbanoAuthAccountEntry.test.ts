import { describe, expect, it } from "vitest";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * The shared authentication component (public/urbanoAuth.js) — account entry. The REAL file is evaluated in jsdom against a
 * controllable fake of the Supabase browser client and of this app's own /api/gaming/config and /api/gaming/member routes: no network,
 * no credentials. These tests prove the component's behavior (what it sends, what it refuses, what it shows). They do NOT prove that an
 * SMS provider delivers a text message: that needs a configured provider and a real handset.
 *
 * Log in is by EMAIL AND PASSWORD. A one-time code only VERIFIES an address: creating an account (which then also chooses its password)
 * and, on /password.html, recovering a password. The phone channel is unchanged (off by default) and still logs in with a code.
 *
 * The window has no chooser screen: it opens on the Log in form, and "Create account" is the link under it ([data-switch-mode]). Every
 * screen except Welcome back has a close control ([data-close]).
 *
 * Covers: explicit Log in / Create account; email and phone as alternatives with truthful availability; log in never creating an
 * account; registration verifying the code before any Gaming Member exists, and setting the password before the profile is saved; code,
 * resend, change-address, wrong/expired code and rate-limit states; duplicate submissions and stale replies; identity notifications (and
 * their absence for token refreshes); intent preservation; sign-out clearing; the centered window, its backdrop and its closing rules; the
 * quiet "Admin access" link; backward compatibility of the original email-only calls.
 */

const SOURCE = readFileSync(path.join(process.cwd(), "public/urbanoAuth.js"), "utf8");
const CODE = "123456";
const PASSWORD = "correct horse battery 1"; // 21 characters: well above the 12 the panel asks for
const ADMIN_PORTAL_HREF = "/admin.html";

type Method = { email?: boolean; phone?: boolean };

interface Options {
  authMethods?: Method | null;
  members?: Record<string, { gamingMemberId: string; displayName: string }>; // keyed by identifier
  existingUsers?: string[]; // identifiers that already have an Auth user
  passwords?: Record<string, string>; // identifier -> the password that account logs in with (it also has an Auth user)
  session?: { identifier: string } | null; // already signed in when the page loads
  startWithMemberFor?: string[];
  attach?: Record<string, unknown>; // options given to attachSignInButton (for example { accountEntry: "login-only" })
  url?: string; // the address of the page (default http://localhost/)
}

function createHarness(options: Options = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body><header id="hdr"><button id="btn-signin">Sign in with URBANO</button><span id="signin-status">Not signed in.</span></header></body></html>`,
    { url: options.url ?? "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true }
  );
  const win = dom.window as unknown as Window & Record<string, any>;

  const users = new Map<string, string>(); // identifier -> auth user id
  for (const id of [...(options.existingUsers ?? []), ...Object.keys(options.passwords ?? {})]) users.set(id, `uid-${id}`);
  const passwords = new Map<string, string>(Object.entries(options.passwords ?? {})); // identifier -> password
  const members = new Map<string, { gamingMemberId: string; displayName: string }>(Object.entries(options.members ?? {}));
  const state = {
    session: null as null | { access_token: string; user: { id: string; email?: string; phone?: string } },
    currentCode: new Map<string, string>(), // identifier -> the only valid code
    codesSent: [] as Array<{ identifier: string; code: string }>,
    otpCalls: [] as Array<Record<string, any>>,
    verifyCalls: [] as Array<Record<string, any>>,
    passwordCalls: [] as Array<Record<string, any>>, // signInWithPassword
    updateCalls: [] as Array<Record<string, any>>, // updateUser (the registration password step)
    order: [] as string[], // "password" / "profile", in the order the backend received them
    createdUsers: [] as string[],
    memberCreates: [] as string[],
    memberGets: 0,
    memberFailures: 0,
    memberStatus: 200,
    memberPosts: 0, // EVERY POST the member route received (save the name), whatever it answered
    memberWriteStatus: 200, // the status the member route answers a POST (save the name) with
    memberWriteLands: false, // with a failing memberWriteStatus: the member IS created, only the reply is lost
    memberWriteGate: null as Promise<void> | null, // holds the answer to a POST (the member route has already done its work)
    memberGate: null as Promise<void> | null, // holds the answer to a GET (the lookup of who the member is)
    rateLimit: null as null | { seconds: number },
    networkDown: false,
    gate: null as null | Promise<void>, // holds signInWithOtp
    verifyGate: null as null | Promise<void>, // holds verifyOtp
    passwordGate: null as null | Promise<void>, // holds signInWithPassword
    updateGate: null as null | Promise<void>, // holds the REPLY of updateUser (the server has already decided)
    updateError: null as null | Record<string, any>, // what updateUser answers with instead of success
    updateLands: false, // with updateError: the password IS changed, only the reply is lost
    updateReplyUserId: null as null | string, // the (wrong) user a success reply names
    events: [] as string[], // every Auth event the client announced, in order
    now: Date.now(),
  };
  const listeners: Array<(event: string, session: unknown) => void> = [];
  const emit = (event: string) => { state.events.push(event); listeners.slice().forEach((l) => l(event, state.session)); };
  // What the SDK does for an event raised inside one of its own calls: it awaits every subscriber before the call resolves.
  const notifyAll = async (event: string) => { state.events.push(event); await Promise.all(listeners.slice().map(async (l) => l(event, state.session))); };

  const sessionFor = (identifier: string) => ({
    access_token: `token-${identifier}`,
    user: { id: users.get(identifier)!, ...(identifier.startsWith("+") ? { phone: identifier } : { email: identifier }) },
  });
  if (options.session) {
    users.set(options.session.identifier, users.get(options.session.identifier) ?? `uid-${options.session.identifier}`);
    state.session = sessionFor(options.session.identifier);
  }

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
        state.otpCalls.push(JSON.parse(JSON.stringify(payload)));
        if (state.gate) await state.gate;
        if (state.networkDown) throw Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError" });
        if (state.rateLimit) {
          return { data: {}, error: { status: 429, code: "over_email_send_rate_limit", message: `For security purposes, you can only request this after ${state.rateLimit.seconds} seconds.` } };
        }
        const identifier = identifierOf(payload);
        if (!users.has(identifier)) {
          if (payload.options?.shouldCreateUser === false) {
            return { data: {}, error: { status: 422, code: "otp_disabled", message: "Signups not allowed for otp" } };
          }
          users.set(identifier, `uid-${identifier}`);
          state.createdUsers.push(identifier);
        }
        state.currentCode.set(identifier, CODE);
        state.codesSent.push({ identifier, code: CODE });
        return { data: {}, error: null };
      },
      async verifyOtp(payload: Record<string, any>) {
        state.verifyCalls.push(JSON.parse(JSON.stringify(payload)));
        if (state.verifyGate) await state.verifyGate;
        const identifier = identifierOf(payload);
        if (state.currentCode.get(identifier) !== payload.token) {
          return { data: { session: null, user: null }, error: { status: 403, code: "otp_expired", message: "Token has expired or is invalid" } };
        }
        state.currentCode.delete(identifier);
        state.session = sessionFor(identifier);
        emit("SIGNED_IN");
        return { data: { session: state.session, user: state.session.user }, error: null };
      },
      // Logs an EXISTING account in by its password. Never creates a user, never sends a code.
      async signInWithPassword(payload: Record<string, any>) {
        state.passwordCalls.push(JSON.parse(JSON.stringify(payload)));
        if (state.passwordGate) await state.passwordGate;
        if (state.networkDown) throw Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError" });
        if (state.rateLimit) return { data: { session: null, user: null }, error: { status: 429, code: "over_request_rate_limit", message: "Request rate limit reached" } };
        const identifier = identifierOf(payload);
        if (!users.has(identifier) || !passwords.has(identifier) || passwords.get(identifier) !== payload.password) {
          return { data: { session: null, user: null }, error: { status: 400, code: "invalid_credentials", message: "Invalid login credentials" } };
        }
        state.session = sessionFor(identifier);
        emit("SIGNED_IN");
        return { data: { session: state.session, user: state.session.user }, error: null };
      },
      // Sets the password of whoever the current session belongs to (the registration password step). It mirrors the pinned SDK
      // (@supabase/auth-js 2.110.7, GoTrueClient._updateUser): the server decides first (a password equal to the current one is
      // refused with 422 same_password, exactly as GoTrue does); on success the SDK saves the session with the new user, then
      // announces USER_UPDATED to every subscriber and WAITS for them, and only then resolves; a failure announces nothing.
      async updateUser(payload: Record<string, any>) {
        state.updateCalls.push(JSON.parse(JSON.stringify(payload)));
        state.order.push("password");
        const atCall = state.session;
        const account = atCall ? ((atCall.user.email ?? atCall.user.phone) as string) : "";
        // --- the server's side ---
        let failure: Record<string, any> | null = null;
        if (!atCall) failure = { status: 401, name: "AuthSessionMissingError", message: "Auth session missing!" };
        else if (state.updateError) {
          failure = state.updateError;
          if (state.updateLands) passwords.set(account, payload.password);
        } else if (passwords.get(account) === payload.password) {
          failure = { status: 422, code: "same_password", name: "AuthApiError", message: "New password should be different from the old password." };
        } else passwords.set(account, payload.password);
        if (state.updateGate) await state.updateGate; // the reply is on its way
        // --- the SDK's side ---
        if (failure) return { data: { user: null }, error: failure };
        if (state.updateReplyUserId) return { data: { user: { id: state.updateReplyUserId } }, error: null }; // a reply naming someone else (adversarial)
        // A reply that finds the session gone or replaced (another tab) is not saved again and announces nothing: this double does not
        // model a session coming back to life after a sign-out.
        if (!state.session || state.session.user.id !== atCall!.user.id) return { data: { user: atCall!.user }, error: null };
        state.session = { ...state.session, user: { ...state.session.user } }; // session.user = data.user
        await notifyAll("USER_UPDATED");
        return { data: { user: state.session!.user }, error: null };
      },
      async signOut() {
        state.session = null;
        emit("SIGNED_OUT");
        return { error: null };
      },
    },
  };

  const memberKey = (token: string | null) => (token ? token.replace(/^token-/, "") : null);
  win.supabase = { createClient: () => client };
  win.fetch = (async (url: string, init?: Record<string, any>) => {
    const target = String(url);
    if (target === "/api/gaming/config") {
      return { ok: true, status: 200, json: async () => ({ supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key" }) };
    }
    if (target === "/api/gaming/auth-methods") {
      if (options.authMethods === null) return { ok: false, status: 404, json: async () => ({}) }; // an older deployment without the route
      return { ok: true, status: 200, json: async () => options.authMethods ?? { email: true, phone: false } };
    }
    if (target === "/api/gaming/member") {
      const token = String(init?.headers?.Authorization ?? "").replace("Bearer ", "");
      const identifier = memberKey(token);
      if (init?.method === "POST") {
        state.memberPosts += 1;
        // the member route does its work first (unless it refuses), and only then does the answer travel back
        const refuses = state.memberWriteStatus !== 200 && !state.memberWriteLands;
        const name = JSON.parse(init.body).displayName as string;
        const existing = identifier ? members.get(identifier) : undefined;
        if (!refuses && !existing && identifier) {
          members.set(identifier, { gamingMemberId: `gm-${identifier}`, displayName: name });
          state.memberCreates.push(identifier);
          state.order.push("profile");
        }
        if (state.memberWriteGate) await state.memberWriteGate;
        if (state.memberWriteStatus !== 200) return { ok: false, status: state.memberWriteStatus, json: async () => ({ error: "private dependency detail" }) };
        return { ok: true, status: 200, json: async () => ({ gamingMember: members.get(identifier!) }) };
      }
      state.memberGets += 1;
      const gate = state.memberGate;
      if (gate) await gate;
      if (state.memberStatus !== 200) {
        state.memberFailures += 1;
        return { ok: false, status: state.memberStatus, json: async () => ({ error: "private dependency detail" }) };
      }
      return { ok: true, status: 200, json: async () => ({ gamingMember: identifier ? members.get(identifier) ?? null : null }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }) as unknown as typeof fetch;
  win.Date.now = () => state.now;
  win.eval(`${SOURCE}\nwindow.UrbanoAuth = UrbanoAuth;`);

  const doc = win.document;
  const auth = win.UrbanoAuth as Record<string, any>;
  const panel = () => doc.querySelector("[data-urbano-signin-panel]") as HTMLElement;
  const backdrop = () => doc.querySelector("[data-urbano-signin-backdrop]") as HTMLElement;
  const header = () => doc.getElementById("btn-signin") as HTMLButtonElement;
  const q = (selector: string) => panel().querySelector(selector) as HTMLElement | null;
  const text = () => panel().textContent ?? "";
  const flush = async (n = 12) => {
    for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
  };
  const click = async (selector: string) => {
    const element = q(selector);
    if (!element) throw new Error(`no ${selector} in the panel: ${text()}`);
    element.click();
    await flush();
  };
  const type = async (selector: string, value: string) => {
    const input = q(selector) as HTMLInputElement | null;
    if (!input) throw new Error(`no ${selector} in the panel: ${text()}`);
    input.value = value;
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  const press = async (key: string, init: Record<string, unknown> = {}) => {
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    await flush();
  };
  // Another tab (or a link opened elsewhere) signs this person in under the page: the session appears and Auth announces it.
  const signInElsewhere = async (identifier: string) => {
    state.session = sessionFor(identifier);
    emit("SIGNED_IN");
    await flush();
  };
  // ... or another tab signs the person out.
  const signOutElsewhere = async () => {
    state.session = null;
    emit("SIGNED_OUT");
    await flush();
  };
  // Everything typed into any field of the panel, shown or hidden: an input's value is a property, not markup, so innerHTML never shows it.
  const typedValues = () => Array.from(panel().querySelectorAll("input")).map((el) => (el as HTMLInputElement).value);

  auth.attachSignInButton(header(), doc.getElementById("signin-status"), options.attach);
  const identityEvents: Array<Record<string, any>> = [];
  const ready = (async () => {
    await flush();
    await auth.onIdentityChange((s: Record<string, any>) => identityEvents.push(s));
    await flush();
  })();

  return { win, doc, auth, state, users, members, passwords, panel, backdrop, header, q, text, click, type, press, signInElsewhere, signOutElsewhere, typedValues, flush, emit, identityEvents, ready, close: () => dom.window.close() };
}

type Harness = ReturnType<typeof createHarness>;

async function openJourney(h: Harness, mode: "login" | "register") {
  await h.ready;
  h.header().click();
  await h.flush();
  // the window opens on the Log in form; Create account is the link under it
  if (!h.q("[data-password-submit]")) throw new Error(`the window did not open on the log-in form: ${h.text()}`);
  if (mode === "register") await h.click("[data-switch-mode]");
}
// Log in opens on the PASSWORD screen; Create account opens on the email (and phone) screen that sends a verification code.
const openLogin = (h: Harness) => openJourney(h, "login");
const openRegister = (h: Harness) => openJourney(h, "register");

/** Create account, step "email": types the address and presses "Send verification code". */
async function sendEmail(h: Harness, address: string) {
  await h.type("[data-contact]", address);
  await h.click("[data-send]");
}

/** Log in, step "password": types the address and the password and presses Log in. */
async function logInWith(h: Harness, address: string, password: string) {
  await h.type("[data-contact]", address);
  await h.type("[data-password]", password);
  await h.click("[data-password-submit]");
}

/** Create account for a new address, up to the name step (address sent, code verified). */
async function registerToNameStep(h: Harness, address: string) {
  await openRegister(h);
  await sendEmail(h, address);
  await h.type("[data-code]", CODE);
  await h.click("[data-verify]");
}

/** The name step of a new person: the name and (for an email) the password twice, then Continue. */
async function finishName(h: Harness, name: string, password = PASSWORD, confirm = password) {
  await h.type("[data-display-name]", name);
  await h.type("[data-new-password]", password);
  await h.type("[data-new-password-confirm]", confirm);
  await h.click("[data-continue]");
}

/** Phone is only reachable from the Create account screen; its "I already have an account" switch is the phone log-in (a code). */
async function openPhoneLogin(h: Harness) {
  await openRegister(h);
  await h.flush();
  await h.click("[data-method-phone]");
  await h.click("[data-switch-mode]");
}

const messageLine = (h: Harness) => h.q("[data-msg]")!.textContent ?? "";
const PHONE = "+50499999999";
const PHONE_METHODS = { email: true, phone: true };

describe("The window opens on Log in, with Create account as the link under it", () => {
  it("the panel opens straight on the Log in form, with no choice to make first, and sends nothing", async () => {
    const h = createHarness();
    await h.ready;
    expect(h.header().textContent).toBe("Log in / Create account");
    h.header().click();
    await h.flush();
    expect(h.q("h2")!.textContent).toBe("Log in");
    expect(h.q("[data-password-submit]")!.textContent).toBe("Log in");
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("");
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("");
    expect(h.q("[data-switch-mode]")!.textContent).toBe("Create account");
    expect(h.text()).toContain("First time here?");
    expect(h.panel().querySelector("[data-choose-login], [data-choose-register], [data-back], [data-send], [data-code]")).toBeNull();
    expect(h.q("[data-close]")!.getAttribute("aria-label")).toBe("Close");
    expect(h.q("img")!.getAttribute("alt")).toBe("URBANO");
    expect(h.state.otpCalls).toHaveLength(0);
    expect(h.state.passwordCalls).toHaveLength(0);
    expect(h.state.updateCalls).toHaveLength(0);
    h.close();
  });

  it("pressing buttons inside the panel (which rebuilds it) never closes it; only a click elsewhere on the page does", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    expect(h.panel().style.display).toBe("block");
    await sendEmail(h, "ana@example.com");
    expect(h.q("[data-code]")).not.toBeNull();
    expect(h.panel().style.display).toBe("block");
    await h.click("[data-change]");
    expect(h.panel().style.display).toBe("block");
    await h.click("[data-switch-mode]"); // I already have an account
    expect(h.panel().style.display).toBe("block");
    // the log-in journey rebuilds the panel as well
    expect(h.q("[data-password]")).not.toBeNull();
    await h.click("[data-reveal]"); // showing the password is a press inside the window too
    expect((h.q("[data-password]") as HTMLInputElement).type).toBe("text");
    expect(h.panel().style.display).toBe("block");
    await h.click("[data-switch-mode]"); // Create account
    expect(h.q("[data-send]")).not.toBeNull();
    expect(h.panel().style.display).toBe("block");
    await h.click("[data-switch-mode]"); // I already have an account
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.panel().style.display).toBe("block");
    h.doc.body.click(); // somewhere else on the page
    await h.flush();
    expect(h.panel().style.display).toBe("none");
    h.close();
  });

  it("each journey has its own screen and a link to the other one: Log in asks for a password, Create account sends a verification code", async () => {
    const h = createHarness();
    await openLogin(h);
    expect(h.text()).toContain("Log in");
    expect(h.q("[data-password-submit]")!.textContent).toBe("Log in");
    expect((h.q("[data-password]") as HTMLInputElement).type).toBe("password");
    expect((h.q("[data-contact]") as HTMLInputElement).type).toBe("email");
    // there is no code to ask for on this screen
    expect(h.q("[data-send]")).toBeNull();
    expect(h.q("[data-code]")).toBeNull();
    expect(h.text()).not.toMatch(/send login code|use a code/i);
    await h.click("[data-switch-mode]");
    expect(h.q("h2")!.textContent).toBe("Create account");
    expect(h.q("[data-send]")!.textContent).toBe("Send verification code");
    expect(h.q("[data-password]")).toBeNull();
    await h.click("[data-switch-mode]"); // and back again
    expect(h.q("h2")!.textContent).toBe("Log in");
    expect(h.q("[data-password-submit]")).not.toBeNull();
    expect(h.q("[data-send]")).toBeNull();
    expect(h.state.otpCalls).toHaveLength(0);
    expect(h.state.passwordCalls).toHaveLength(0);
    h.close();
  });

  it("phone is labelled unavailable and cannot be used when the backend does not report it; nothing is sent or simulated", async () => {
    for (const authMethods of [undefined, { email: true, phone: false }, null] as const) {
      const h = createHarness({ authMethods });
      // the log-in journey is by email and password: it has no phone control at all
      await openLogin(h);
      await h.flush();
      expect(h.q("[data-method-phone]")).toBeNull();
      await h.click("[data-switch-mode]");
      await h.flush();
      const phone = h.q("[data-method-phone]")!;
      expect(phone.textContent).toBe("Phone — not available yet");
      expect(phone.getAttribute("aria-disabled")).toBe("true");
      await h.click("[data-method-phone]");
      expect(h.text()).toContain("Phone sign-in isn't available yet");
      expect((h.q("[data-contact]") as HTMLInputElement).type).toBe("email");
      expect(h.state.otpCalls).toHaveLength(0);
      // and even a direct call into the component refuses without touching the backend
      const refused = await h.auth.requestCode({ channel: "phone", identifier: "+50499999999", mode: "register" });
      expect(refused).toMatchObject({ status: "error", kind: "unavailable" });
      expect(h.state.otpCalls).toHaveLength(0);
      h.close();
    }
  });

  it("phone works as an alternative only when the backend reports it: E.164 normalization, sms verification, no email asked for, no password asked for", async () => {
    const h = createHarness({ authMethods: PHONE_METHODS });
    await openRegister(h);
    await h.flush();
    expect(h.q("[data-method-phone]")!.textContent).toBe("Phone");
    await h.click("[data-method-phone]");
    const input = h.q("[data-contact]") as HTMLInputElement;
    expect(input.type).toBe("tel");
    await h.type("[data-contact]", "+504 9999-9999");
    await h.click("[data-send]");
    expect(h.state.otpCalls).toEqual([{ phone: "+50499999999", options: { shouldCreateUser: true } }]);
    expect(h.text()).toContain("+50499999999");
    expect(h.text()).toContain("text message");
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.state.verifyCalls).toEqual([{ phone: "+50499999999", token: CODE, type: "sms" }]);
    // a phone journey never asks for an email address
    expect(h.state.otpCalls.some((c) => "email" in c)).toBe(false);
    expect(h.text()).toContain("Choose your display name");
    // a phone number has no password: the name step is the name alone, and no password is ever set
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-new-password-confirm]")).toBeNull();
    await h.type("[data-display-name]", "Persona");
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.memberCreates).toEqual([PHONE]);
    expect(h.header().textContent).toBe("Hi, Persona");
    h.close();
  });

  it("malformed phone numbers are refused before anything is sent, and the country code is never guessed", async () => {
    const h = createHarness({ authMethods: PHONE_METHODS });
    await openRegister(h);
    await h.flush();
    await h.click("[data-method-phone]");
    for (const bad of ["", "99999999", "504 9999 9999", "+0123456", "+50", "+1234567890123456", "abc", "+504 99x99999"]) {
      await h.type("[data-contact]", bad);
      await h.click("[data-send]");
      expect(h.state.otpCalls, `"${bad}"`).toHaveLength(0);
      expect(h.q("[data-msg]")!.textContent, `"${bad}"`).not.toBe("");
    }
    expect(h.auth.normalizePhone("00504 9999 9999")).toEqual({ ok: true, e164: "+50499999999" });
    expect(h.auth.normalizePhone("(+1) 555-010-0199")).toEqual({ ok: true, e164: "+15550100199" });
    h.close();
  });

  it("an email must look like one before anything is sent: creating an account sends no code, and logging in sends no password request", async () => {
    const h = createHarness();
    await openRegister(h);
    for (const bad of ["", "nobody", "a@b", "a b@c.co"]) {
      await h.type("[data-contact]", bad);
      await h.click("[data-send]");
      expect(h.state.otpCalls, `"${bad}"`).toHaveLength(0);
    }
    await h.click("[data-switch-mode]"); // I already have an account
    for (const bad of ["", "nobody", "a@b", "a b@c.co"]) {
      await h.type("[data-contact]", bad);
      await h.type("[data-password]", PASSWORD);
      await h.click("[data-password-submit]");
      expect(h.state.passwordCalls, `"${bad}"`).toHaveLength(0);
      expect(messageLine(h), `"${bad}"`).not.toBe("");
    }
    expect(h.state.otpCalls).toHaveLength(0);
    h.close();
  });
});

describe("Log in is by email and password, and never silently creates an account", () => {
  const known = { passwords: { "known@example.com": PASSWORD } };

  it("opening Log in shows the password screen straight away; nothing is sent and there is no way to ask for a login code", async () => {
    const h = createHarness(known);
    await openLogin(h);
    expect(h.q("[data-contact]")).not.toBeNull();
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    const recovery = h.panel().querySelector('a[href="/password.html"]') as HTMLAnchorElement;
    expect(recovery.textContent).toBe("Set or recover my password");
    expect((h.q("[data-close]") as HTMLButtonElement).hidden).toBe(false);
    expect(h.q("[data-switch-mode]")!.textContent).toBe("Create account");
    // no code anywhere in this journey
    expect(h.panel().querySelector("[data-send], [data-code], [data-verify], [data-resend], [data-create-instead], [data-method-email], [data-method-phone]")).toBeNull();
    expect(h.text()).not.toMatch(/login code|use a code|send .*code/i);
    expect(h.state.otpCalls).toHaveLength(0);
    expect(h.state.passwordCalls).toHaveLength(0);
    // the same screen opens when the page asks for the log-in journey directly
    h.close();
    const direct = createHarness(known);
    await direct.ready;
    expect(direct.auth.openSignIn({ mode: "login" })).toBe(true);
    await direct.flush();
    expect(direct.q("[data-password-submit]")).not.toBeNull();
    expect(direct.q("[data-send]")).toBeNull();
    expect(direct.state.otpCalls).toHaveLength(0);
    direct.close();
  });

  it("an unknown email creates nothing, never touches signInWithOtp or signUp, and fails like a wrong password; creating an account is a separate, explicit choice that keeps what was typed", async () => {
    const h = createHarness(known);
    await openLogin(h);
    await logInWith(h, "stranger@example.com", PASSWORD);
    expect(h.state.passwordCalls).toEqual([{ email: "stranger@example.com", password: PASSWORD }]);
    expect(h.state.otpCalls).toEqual([]); // a log-in never asks for a code, new or old
    expect(h.state.createdUsers).toEqual([]);
    expect(h.users.has("stranger@example.com")).toBe(false);
    expect(h.state.codesSent).toEqual([]);
    expect(h.state.session).toBeNull();
    // nothing on screen reveals that there is no account, or offers a code
    expect(messageLine(h)).toContain("Check your email and password");
    expect(messageLine(h)).toContain("Set or recover my password");
    expect(messageLine(h)).not.toMatch(/code/i);
    expect(h.text()).not.toMatch(/couldn't find|no account|not found|doesn't exist/i);
    expect(h.q("[data-password]")).not.toBeNull(); // still on the password screen
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe(""); // the password is not kept
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("stranger@example.com");
    expect(h.header().textContent).toBe("Log in / Create account");
    // creating one is a separate, explicit choice that keeps what was typed
    await h.click("[data-switch-mode]");
    expect(h.text()).toContain("Create account");
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("stranger@example.com");
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.createdUsers).toEqual([]);
    await h.click("[data-send]");
    expect(h.state.otpCalls).toEqual([{ email: "stranger@example.com", options: { shouldCreateUser: true } }]);
    expect(h.state.createdUsers).toEqual(["stranger@example.com"]);
    expect(h.text()).toContain("We sent a code to stranger@example.com");
    h.close();
  });

  it("a wrong password for a known address, an unknown address and an account that never set a password all answer identically, and none of them creates or sends anything", async () => {
    const view = async (email: string, password: string) => {
      const h = createHarness({ ...known, existingUsers: ["nopassword@example.com"] });
      await openLogin(h);
      await logInWith(h, email, password);
      const result = {
        message: messageLine(h),
        text: h.panel().textContent!,
        controls: Array.from(h.panel().querySelectorAll("button, input, a")).map((el) => el.tagName + ":" + (el.getAttribute("data-password-submit") ?? el.getAttribute("data-contact") ?? el.getAttribute("data-password") ?? el.getAttribute("data-close") ?? el.getAttribute("data-reveal") ?? el.getAttribute("data-switch-mode") ?? el.getAttribute("href") ?? "")),
        display: h.panel().style.display,
        header: h.header().textContent,
        session: h.state.session,
        otp: h.state.otpCalls.length,
        created: h.state.createdUsers.length,
        members: h.state.memberCreates.length,
        updates: h.state.updateCalls.length,
      };
      h.close();
      return result;
    };
    const wrong = await view("known@example.com", "not the password at all");
    const unknown = await view("stranger@example.com", PASSWORD);
    const noPassword = await view("nopassword@example.com", PASSWORD);
    expect(wrong.message).toContain("Check your email and password");
    expect(unknown).toEqual(wrong);
    expect(noPassword).toEqual(wrong);
    expect(wrong).toMatchObject({ display: "block", header: "Log in / Create account", session: null, otp: 0, created: 0, members: 0, updates: 0 });
  });

  it("a returning member logs in with a password: the panel closes by itself, the header names them, and no user, member, code or password change is created", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openLogin(h);
    await logInWith(h, "ana@example.com", PASSWORD);
    expect(h.state.passwordCalls).toEqual([{ email: "ana@example.com", password: PASSWORD }]);
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.header().textContent).toBe("Hi, Ana");
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.verifyCalls).toEqual([]);
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.createdUsers).toEqual([]);
    expect(h.state.memberCreates).toEqual([]);
    expect(h.identityEvents.map((e) => e.status)).toEqual(["authenticated"]);
    h.close();
  });

  it("a person who signed in but has no finished account is asked for a display name only, never a password, and is not silently given one", async () => {
    const h = createHarness({ passwords: { "half@example.com": PASSWORD } });
    await openLogin(h);
    await logInWith(h, "half@example.com", PASSWORD);
    expect(h.text()).toContain("Choose your display name");
    expect(h.text()).toContain("We found your sign-in but no finished account");
    // they just proved their password: the name step does not ask for one
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-new-password-confirm]")).toBeNull();
    expect(h.state.memberCreates).toEqual([]);
    await h.type("[data-display-name]", "Mitad");
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toEqual([]); // the password is neither asked for nor changed
    expect(h.state.memberCreates).toEqual(["half@example.com"]);
    expect(h.header().textContent).toBe("Hi, Mitad");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.createdUsers).toEqual([]);
    h.close();
  });

  it("nothing is sent until Log in is pressed, a missing password is refused locally, and Enter in the password field is one press", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openLogin(h);
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", PASSWORD);
    await h.flush();
    expect(h.state.passwordCalls).toHaveLength(0); // typing is not a request
    await h.type("[data-password]", "");
    await h.click("[data-password-submit]");
    expect(h.state.passwordCalls).toHaveLength(0);
    expect(messageLine(h)).not.toBe("");
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("ana@example.com");
    await h.type("[data-password]", PASSWORD);
    (h.q("[data-password]") as HTMLElement).dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await h.flush();
    expect(h.state.passwordCalls).toEqual([{ email: "ana@example.com", password: PASSWORD }]);
    expect(h.header().textContent).toBe("Hi, Ana");
    h.close();
  });

  it("a rate limit and a network failure are shown as such, the typed address is kept, the password is not, and nothing is half-done", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openLogin(h);
    h.state.rateLimit = { seconds: 42 };
    await logInWith(h, "ana@example.com", PASSWORD);
    expect(messageLine(h)).toContain("Too many attempts");
    expect(h.state.session).toBeNull();
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("ana@example.com");
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("");
    h.state.rateLimit = null;
    h.state.networkDown = true;
    await h.type("[data-password]", PASSWORD);
    await h.click("[data-password-submit]");
    expect(messageLine(h)).toContain("Couldn't reach the server");
    expect(h.state.session).toBeNull();
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("");
    h.state.networkDown = false;
    await h.type("[data-password]", PASSWORD);
    await h.click("[data-password-submit]"); // trying again works
    expect(h.header().textContent).toBe("Hi, Ana");
    expect(h.state.passwordCalls).toHaveLength(3);
    expect(h.state.otpCalls).toEqual([]);
    h.close();
  });

  it("registering a known and an unknown address shows the same code screen, and a resend after the cooldown answers the same too", async () => {
    const view = async (email: string) => {
      const h = createHarness({ existingUsers: ["known@example.com"] });
      await openRegister(h);
      await sendEmail(h, email);
      const afterSend = h.panel().textContent!.split(email).join("ADDRESS");
      const resend = h.q("[data-resend]") as HTMLButtonElement;
      const resendState = `${resend.disabled}|${resend.textContent}`;
      const codeStepControls = Array.from(h.panel().querySelectorAll("button, input")).map((el) => el.tagName + ":" + (el.getAttribute("data-code") ?? el.getAttribute("data-verify") ?? el.getAttribute("data-resend") ?? el.getAttribute("data-change") ?? el.getAttribute("data-create-instead") ?? ""));
      // after the cooldown, resend answers identically too
      h.state.now += 61_000;
      await new Promise((r) => setTimeout(r, 1100));
      (h.q("[data-resend]") as HTMLButtonElement).click();
      await h.flush();
      const afterResend = h.panel().textContent!.split(email).join("ADDRESS");
      h.close();
      return { afterSend, resendState, codeStepControls, afterResend };
    };
    const known = await view("known@example.com");
    const unknown = await view("stranger@example.com");
    expect(unknown).toEqual(known);
    expect(known.afterSend).toContain("We sent a code to ADDRESS");
    expect(known.afterResend).toContain("A new code is on its way");
  });
});

describe("Create account verifies control of the contact, and chooses a password, before the Gaming Member exists", () => {
  it("wrong code first, then the right one; the name-and-password step comes after verification; exactly one member is created, after the password is set", async () => {
    const h = createHarness();
    await openRegister(h);
    await sendEmail(h, "new@example.com");
    expect(h.state.memberCreates).toEqual([]);

    await h.type("[data-code]", "000000");
    await h.click("[data-verify]");
    expect(h.text()).toContain("That code isn't valid or has expired");
    expect(h.q("[data-code]")).not.toBeNull(); // still on the code step
    expect((h.q("[data-code]") as HTMLInputElement).value).toBe("");
    expect(h.state.memberCreates).toEqual([]);
    expect(h.state.updateCalls).toEqual([]);

    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.text()).toContain("Choose your display name");
    expect(h.state.memberCreates).toEqual([]); // verified, but no Gaming Member yet
    expect(h.state.updateCalls).toEqual([]); // and no password yet: nothing is sent until Continue

    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.state.order).toEqual(["password", "profile"]); // the password first, only then the profile
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.identityEvents.map((e) => e.status)).toEqual(["profile_incomplete", "authenticated"]);
    h.close();
  });

  it("the name step also asks for a password twice: fewer than 10 characters or two different ones are refused locally, before anything is sent", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    const first = h.q("[data-new-password]") as HTMLInputElement;
    const again = h.q("[data-new-password-confirm]") as HTMLInputElement;
    expect(first.type).toBe("password");
    expect(again.type).toBe("password");
    expect(first.getAttribute("autocomplete")).toBe("new-password");
    expect(h.q("[data-display-name]")).not.toBeNull();
    expect(h.q("[data-continue]")).not.toBeNull();

    await finishName(h, "Nueva", "elevenchars"); // 11 characters
    expect(messageLine(h)).toContain("Use at least 10 characters, with letters and numbers");
    await finishName(h, "Nueva", PASSWORD, "something else entirely");
    expect(messageLine(h)).toContain("Passwords do not match");
    await finishName(h, "Nueva", PASSWORD, "");
    expect(messageLine(h)).toContain("Passwords do not match");
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.memberCreates).toEqual([]);
    expect((h.q("[data-display-name]") as HTMLInputElement).value).toBe("Nueva"); // what was typed is kept

    await finishName(h, "Nueva", "ten-chars1"); // exactly 10 characters
    expect(h.state.updateCalls).toEqual([{ password: "ten-chars1" }]);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.header().textContent).toBe("Hi, Nueva");
    h.close();
  });

  it("the password chosen at registration is the one the account then logs in with; no second code is needed", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    await finishName(h, "Nueva Persona");
    expect(h.state.otpCalls).toHaveLength(1);
    (h.doc.querySelector("[data-urbano-signout]") as HTMLElement).click();
    await h.flush();
    expect(h.header().textContent).toBe("Log in / Create account");
    h.header().click();
    await h.flush();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    await logInWith(h, "new@example.com", PASSWORD);
    expect(h.state.passwordCalls).toEqual([{ email: "new@example.com", password: PASSWORD }]);
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    expect(h.state.otpCalls).toHaveLength(1); // still only the one that verified the address
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    h.close();
  });

  it("if the password cannot be set, nothing is saved: the panel stays on the name step with the message and what was typed, and a correction goes through", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    h.state.updateError = { status: 422, code: "weak_password", message: "Password is known to be weak" };
    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberCreates).toEqual([]); // the profile is never written after a failed password
    expect(messageLine(h)).toContain("Use at least 10 characters, with letters and numbers");
    expect(messageLine(h)).not.toContain("weak"); // never the provider's own words
    expect(h.q("[data-display-name]")).not.toBeNull();
    expect((h.q("[data-display-name]") as HTMLInputElement).value).toBe("Nueva Persona");
    expect(h.header().textContent).not.toMatch(/^Hi,/);
    expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(false);

    h.state.updateError = null;
    await finishName(h, "Nueva Persona", "another long password 2");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }, { password: "another long password 2" }]);
    expect(h.state.order).toEqual(["password", "password", "profile"]);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    h.close();
  });

  it("if the password change cannot be confirmed, nothing is saved and the panel only says to try again (it never claims success); pressing Continue again sends it again and goes through", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    h.state.updateError = { status: 500, message: "private provider detail" };
    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberPosts).toBe(0); // the profile is never written after an unconfirmed password
    expect(h.state.memberCreates).toEqual([]);
    expect(messageLine(h)).toBe("Something went wrong. Please try again.");
    expect(messageLine(h)).not.toContain("private provider detail");
    expect(messageLine(h)).not.toMatch(/do not send|don't submit|saved|success|updated/i); // neither "do not retry" nor a claim that it worked
    expect(h.header().textContent).not.toMatch(/^Hi,/);
    expect(h.panel().style.display).toBe("block");
    // the person is not locked out: the name and the passwords are still on the screen and Continue is on
    expect((h.q("[data-display-name]") as HTMLInputElement).value).toBe("Nueva Persona");
    expect(h.q("[data-new-password]")).not.toBeNull();
    expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(false);

    h.state.updateError = null;
    await finishName(h, "Nueva Persona"); // the passwords are typed again, as they would be after any refusal
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }, { password: PASSWORD }]);
    expect(h.state.memberPosts).toBe(1);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.state.order).toEqual(["password", "password", "profile"]);
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    expect(h.panel().style.display).toBe("none");
    h.close();
  });

  it.each([422, 400])("if the change landed but its reply was lost, pressing Continue again is answered \"same password\" (%s) and counts as done: the profile is saved once, the password is the chosen one", async (status) => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    h.state.updateError = { status: 504, message: "gateway timeout" };
    h.state.updateLands = true; // the account HAS this password now; only the answer never arrived
    await finishName(h, "Nueva Persona");
    expect(h.passwords.get("new@example.com")).toBe(PASSWORD);
    expect(messageLine(h)).toBe("Something went wrong. Please try again.");
    expect(h.state.memberPosts).toBe(0);
    expect(h.header().textContent).not.toMatch(/^Hi,/);

    // the server now answers honestly: this is not a new password. (GoTrue versions differ in the status of that refusal; the code
    // is what says it is the same password. With 422 the double answers on its own, as GoTrue does.)
    h.state.updateLands = false;
    h.state.updateError = status === 400 ? { status: 400, code: "same_password", message: "New password should be different from the old password." } : null;
    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }, { password: PASSWORD }]);
    expect(h.state.memberPosts).toBe(1);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.state.order).toEqual(["password", "password", "profile"]);
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    expect(h.panel().style.display).toBe("none");
    // and the account really logs in with it
    (h.doc.querySelector("[data-urbano-signout]") as HTMLElement).click();
    await h.flush();
    h.header().click();
    await h.flush();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    await logInWith(h, "new@example.com", PASSWORD);
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    h.close();
  });

  it("only a refusal that says it is the SAME password counts as done: a weak one, a session that ended and a reply for someone else are never taken as success", async () => {
    const attempt = async (error: Record<string, any> | null, replyUserId: string | null = null) => {
      const h = createHarness();
      await registerToNameStep(h, "new@example.com");
      h.state.updateError = error;
      h.state.updateReplyUserId = replyUserId;
      await finishName(h, "Nueva Persona");
      const seen = { message: messageLine(h), posts: h.state.memberPosts, header: h.header().textContent, open: h.panel().style.display };
      h.close();
      return seen;
    };
    const weak = await attempt({ status: 422, code: "weak_password", message: "Password is known to be weak" });
    expect(weak).toMatchObject({ posts: 0, open: "block" });
    expect(weak.message).toContain("Use at least 10 characters, with letters and numbers");
    const sameButOtherStatus = await attempt({ status: 429, code: "same_password", message: "x" }); // the code alone is not enough
    expect(sameButOtherStatus.posts).toBe(0);
    const ended = await attempt({ status: 401, name: "AuthSessionMissingError", message: "Auth session missing!" });
    expect(ended).toMatchObject({ posts: 0, open: "block" });
    expect(ended.message).toBe("Your verification ended. Go back and request a new code.");
    const someoneElse = await attempt(null, "uid-someone-else@example.com");
    expect(someoneElse).toMatchObject({ posts: 0, open: "block" });
    expect(someoneElse.message).toBe("Something went wrong. Please try again.");
    for (const seen of [weak, sameButOtherStatus, ended, someoneElse]) expect(seen.header).not.toMatch(/^Hi,/);
  });

  it("the password is only ever set for the person who verified: if somebody else is signed in by then, nothing is sent and nothing is saved", async () => {
    const h = createHarness({ existingUsers: ["otra@example.com"] });
    await registerToNameStep(h, "new@example.com");
    h.state.session = { access_token: "token-otra@example.com", user: { id: "uid-otra@example.com", email: "otra@example.com" } };
    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([]); // the identity check comes before the write
    expect(h.state.memberCreates).toEqual([]);
    expect(h.passwords.has("otra@example.com")).toBe(false);
    expect(h.panel().style.display).toBe("none");
    expect(h.header().textContent).not.toMatch(/^Hi,/);
    h.close();
  });

  it("if saving the name is refused after the password was set, the form is drawn again without the password fields, keeps the name, and correcting the name does NOT send the password again", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    h.state.memberWriteStatus = 422; // a definite rejection of the name
    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberPosts).toBe(1);
    expect(h.state.memberCreates).toEqual([]);
    expect(h.q("[data-display-name]")).not.toBeNull(); // still on the name step
    // the password is done with: its fields are gone, the name the person typed is still there, and the refusal is shown
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-new-password-confirm]")).toBeNull();
    expect((h.q("[data-display-name]") as HTMLInputElement).value).toBe("Nueva Persona");
    expect(messageLine(h)).toBe("Failed to complete profile.");
    expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(false);
    expect(h.header().textContent).not.toMatch(/^Hi,/); // nobody is named until the profile exists
    h.state.memberWriteStatus = 200;
    // the person only corrects the name and presses Continue: the password they already set is not asked for or sent again
    await h.type("[data-display-name]", "Nueva Persona 2");
    await h.click("[data-continue]");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberPosts).toBe(2); // the refused one and the corrected one
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.state.order).toEqual(["password", "profile"]);
    expect(h.header().textContent).toBe("Hi, Nueva Persona 2");
    expect(h.panel().style.display).toBe("none");
    h.close();
  });

  it("once the password is set the name form is redrawn without its fields but still busy: Continue is off, and neither it nor Enter in the name field sends a second request while the write is in flight", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    let release!: () => void;
    h.state.memberWriteGate = new Promise<void>((resolve) => { release = resolve; });
    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberPosts).toBe(1); // the write is on its way
    expect(h.q("[data-new-password]")).toBeNull();
    expect((h.q("[data-display-name]") as HTMLInputElement).value).toBe("Nueva Persona");
    expect((h.q("[data-continue]") as HTMLButtonElement).disabled).toBe(true); // the redrawn button is as busy as the one it replaced
    (h.q("[data-continue]") as HTMLElement).click();
    (h.q("[data-display-name]") as HTMLElement).dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await h.flush();
    expect(h.state.updateCalls).toHaveLength(1);
    expect(h.state.memberPosts).toBe(1);
    release();
    await h.flush();
    expect(h.state.memberPosts).toBe(1);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    expect(h.panel().style.display).toBe("none");
    h.close();
  });

  it("if the save of the name is left uncertain, the first action is a read-only check; when it finds nothing the form returns, and only Continue writes again, never the password", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    h.state.memberWriteStatus = 503;
    await finishName(h, "Nueva Persona");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberPosts).toBe(1);
    expect(h.q("[data-check-profile]")).not.toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.q("[data-display-name]")).toBeNull();
    expect(h.q("[data-continue]")).toBeNull();
    expect(messageLine(h)).toBe("We couldn't confirm the save. Check its status; don't submit it again.");
    const reads = h.state.memberGets;
    await h.click("[data-check-profile]");
    expect(h.state.memberGets).toBeGreaterThan(reads); // it looked
    expect(h.state.memberPosts).toBe(1); // and wrote nothing
    expect((h.q("[data-display-name]") as HTMLInputElement).value).toBe("Nueva Persona");
    expect(h.q("[data-check-profile]")).toBeNull();
    expect(h.state.memberCreates).toEqual([]);
    h.state.memberWriteStatus = 200;
    await h.click("[data-continue]");
    expect(h.state.memberPosts).toBe(2);
    expect(h.state.updateCalls).toHaveLength(1);
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    h.close();
  });

  it("if the save of the name reached the server but its answer was lost, checking finds the profile and finishes signing in, still with a single profile write", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    h.state.memberWriteStatus = 503;
    h.state.memberWriteLands = true; // the member exists now; only the answer was lost
    await finishName(h, "Nueva Persona");
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.q("[data-check-profile]")).not.toBeNull();
    expect(h.header().textContent).not.toMatch(/^Hi,/); // not claimed until it has been seen
    h.state.memberWriteStatus = 200; // the route is healthy again; it is the check that must not use it to write
    await h.click("[data-check-profile]");
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    expect(h.panel().style.display).toBe("none");
    expect(h.state.memberPosts).toBe(1);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    h.close();
  });

  it("registering with a contact that already has an account is a login and says so; no second member is created and no password is asked for or changed", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.text()).toContain("Welcome back");
    expect(h.text()).toContain("already has an account");
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.header().textContent).toBe("Hi, Ana");
    expect(h.state.memberCreates).toEqual([]);
    expect(h.state.createdUsers).toEqual([]);
    expect(h.state.updateCalls).toEqual([]);
    // this screen is left with its own button, and the panel stays until then
    expect(h.panel().style.display).toBe("block");
    await h.click("[data-welcome-continue]");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    h.close();
  });

  it("an empty display name is refused and creates nothing, even with a valid password", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    await finishName(h, "   ");
    expect(h.text()).toContain("Enter a display name");
    expect(h.state.memberCreates).toEqual([]);
    expect(h.state.updateCalls).toEqual([]); // not even the password is sent for a name that cannot be saved
    h.close();
  });
});

describe("Code delivery, resend, change address and failure states (creating an account)", () => {
  const ana = { existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } };

  it("resend is off during the cooldown, then sends a NEW code and the old one stops working", async () => {
    const h = createHarness(ana);
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    const resend = () => h.q("[data-resend]") as HTMLButtonElement;
    expect(resend().disabled).toBe(true);
    expect(resend().textContent).toMatch(/^Resend code in \d+s$/);
    resend().click();
    await h.flush();
    expect(h.state.otpCalls).toHaveLength(1); // a click during the cooldown sends nothing

    h.state.now += 61_000;
    await new Promise((r) => setTimeout(r, 1100)); // the countdown label refreshes on a real one-second timer
    expect(resend().disabled).toBe(false);
    expect(resend().textContent).toBe("Resend code");
    // the server issues a fresh code on every send; model it by changing the code
    const firstCode = h.state.currentCode.get("ana@example.com");
    resend().click();
    await h.flush();
    expect(h.state.otpCalls).toHaveLength(2);
    expect(h.state.otpCalls[1]).toEqual({ email: "ana@example.com", options: { shouldCreateUser: true } });
    expect(h.text()).toContain("A new code is on its way. Older codes no longer work.");
    h.state.currentCode.set("ana@example.com", "654321");
    await h.type("[data-code]", firstCode!);
    await h.click("[data-verify]");
    expect(h.text()).toContain("That code isn't valid or has expired"); // the old code no longer works
    await h.type("[data-code]", "654321");
    await h.click("[data-verify]");
    expect(h.header().textContent).toBe("Hi, Ana");
    h.close();
  });

  it("resend stays off for the server's whole 60 second per-user window, not a shorter one", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    h.state.now += 31_000;
    await new Promise((r) => setTimeout(r, 1100));
    const resend = h.q("[data-resend]") as HTMLButtonElement;
    expect(resend.disabled).toBe(true);
    expect(resend.textContent).toMatch(/^Resend code in \d+s$/);
    h.close();
  });

  it("accepts a code of any length the project issues (production issues 8 digits) and registration never promises a length", async () => {
    const h = createHarness();
    await openRegister(h);
    await sendEmail(h, "eight@example.com");
    expect(h.text()).toContain("We sent a code to eight@example.com");
    expect(h.text()).not.toMatch(/\d-digit/);
    h.state.currentCode.set("eight@example.com", "12345678");
    await h.type("[data-code]", "1234 5678"); // pasted with a space, as some mail clients show it
    await h.click("[data-verify]");
    expect(h.text()).toContain("Choose your display name");
    expect(h.state.verifyCalls.at(-1)).toMatchObject({ token: "12345678" });
    h.close();
  });

  it("a server rate limit shows the wait it asks for and keeps resend off for that long", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    h.state.rateLimit = { seconds: 42 };
    await sendEmail(h, "ana@example.com");
    expect(h.text()).toContain("Too many requests. Please wait 42 seconds");
    expect(h.q("[data-code]")).toBeNull(); // no code was sent, so no code screen
    h.close();

    const h2 = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h2);
    await sendEmail(h2, "ana@example.com");
    h2.state.now += 61_000;
    await new Promise((r) => setTimeout(r, 1100));
    h2.state.rateLimit = { seconds: 17 };
    (h2.q("[data-resend]") as HTMLButtonElement).click();
    await h2.flush();
    expect(h2.text()).toContain("Please wait 17 seconds");
    expect((h2.q("[data-resend]") as HTMLButtonElement).disabled).toBe(true);
    expect(h2.q("[data-resend]")!.textContent).toBe("Resend code in 17s");
    h2.close();
  });

  it("an unspecified resend limit does not start a fabricated sixty-second countdown", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    h.state.now += 61_000;
    await new Promise((r) => setTimeout(r, 1100));
    h.auth.requestCode = async () => ({ status: "error", kind: "rate_limited", messageKey: "auth.err.rateLimitedUnknown", message: "Try again later." });
    await h.click("[data-resend]");
    expect(h.text()).toContain("Try again later");
    expect(h.text()).not.toContain("Resend code in 60s");
    expect((h.q("[data-resend]") as HTMLButtonElement).disabled).toBe(false);
    h.close();
  });

  it("'Use a different email' returns to the address step with what was typed, and the new address is the one used", async () => {
    const h = createHarness({ existingUsers: ["a@example.com", "b@example.com"] });
    await openRegister(h);
    await sendEmail(h, "a@example.com");
    await h.click("[data-change]");
    expect(h.q("[data-code]")).toBeNull();
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("a@example.com");
    await sendEmail(h, "b@example.com");
    expect(h.state.otpCalls.map((c) => c.email)).toEqual(["a@example.com", "b@example.com"]);
    expect(h.text()).toContain("b@example.com");
    // the earlier address's code does not verify the new one
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.state.verifyCalls[0]).toMatchObject({ email: "b@example.com" });
    h.close();
  });

  it("a network failure is shown as such, with the typed address kept and nothing half-done", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    h.state.networkDown = true;
    await sendEmail(h, "ana@example.com");
    expect(h.text()).toContain("Couldn't reach the server");
    expect(h.q("[data-code]")).toBeNull();
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("ana@example.com");
    h.state.networkDown = false;
    await h.click("[data-send]"); // trying again works
    expect(h.q("[data-code]")).not.toBeNull();
    expect(h.auth.classifyAuthError({ status: 422, code: "otp_disabled" }, "request", "register", "email").kind).toBe("signup_closed");
    expect(h.auth.classifyAuthError({ status: 403, code: "otp_expired" }, "verify", "login", "phone").kind).toBe("code_invalid");
    expect(h.auth.classifyAuthError({ status: 500, message: "boom" }, "request", "login", "email").kind).toBe("unknown");
    h.close();
  });

  it("the address a person typed is shown as text: markup in it is never parsed", async () => {
    const h = createHarness();
    await openRegister(h);
    const hostile = `a"><b>x</b>@example.com`; // no whitespace, so it passes the shape check and reaches the code screen
    await sendEmail(h, hostile);
    expect(h.q("[data-code]")).not.toBeNull();
    expect(h.panel().querySelector("b, script")).toBeNull();
    // the window's only picture is its own URBANO logo
    expect(Array.from(h.panel().querySelectorAll("img"), (img) => [img.getAttribute("src"), img.getAttribute("alt")])).toEqual([["/assets/brand/urbano-horizontal.png", "URBANO"]]);
    expect(h.text()).toContain(hostile);
    h.close();
  });
});

describe("Phone log-in (unchanged, off by default): a code logs the person in, and it still never silently creates an account", () => {
  const phoneUser = { authMethods: PHONE_METHODS, existingUsers: [PHONE], members: { [PHONE]: { gamingMemberId: "gm-phone", displayName: "Telefono" } } };

  it("the phone log-in screen asks for a code with shouldCreateUser false; the code logs the member in, the panel closes by itself, and nothing is created", async () => {
    const h = createHarness(phoneUser);
    await openPhoneLogin(h);
    expect(h.q("[data-send]")!.textContent).toBe("Send login code");
    expect((h.q("[data-contact]") as HTMLInputElement).type).toBe("tel");
    expect(h.q("[data-password]")).toBeNull();
    await h.type("[data-contact]", "+504 9999-9999");
    await h.click("[data-send]");
    expect(h.state.otpCalls).toEqual([{ phone: PHONE, options: { shouldCreateUser: false } }]);
    expect(h.text()).toContain(`If ${PHONE} has an account, a text message with a code is on its way`);
    expect(h.text()).not.toContain("We sent");
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.state.verifyCalls).toEqual([{ phone: PHONE, token: CODE, type: "sms" }]);
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.header().textContent).toBe("Hi, Telefono");
    expect(h.state.createdUsers).toEqual([]);
    expect(h.state.memberCreates).toEqual([]);
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.passwordCalls).toEqual([]);
    h.close();
  });

  it("an unknown number creates nothing and gets the same neutral screen as a known one, resend included; creating an account is a separate, explicit choice that keeps the number", async () => {
    const view = async (phone: string) => {
      const h = createHarness(phoneUser);
      await openPhoneLogin(h);
      await h.type("[data-contact]", phone);
      await h.click("[data-send]");
      const afterSend = h.panel().textContent!.split(phone).join("NUMBER");
      expect(h.state.otpCalls).toEqual([{ phone, options: { shouldCreateUser: false } }]);
      h.state.now += 61_000;
      await new Promise((r) => setTimeout(r, 1100));
      (h.q("[data-resend]") as HTMLButtonElement).click();
      await h.flush();
      expect(h.state.otpCalls[1]).toEqual({ phone, options: { shouldCreateUser: false } });
      const afterResend = h.panel().textContent!.split(phone).join("NUMBER");
      return { h, afterSend, afterResend };
    };
    const known = await view(PHONE);
    known.h.close();
    const stranger = "+50488887777";
    const unknown = await view(stranger);
    expect(unknown.afterSend).toBe(known.afterSend);
    expect(unknown.afterResend).toBe(known.afterResend);
    expect(known.afterSend).toContain("If NUMBER has an account");
    expect(known.afterResend).toContain("If an account exists, a new code is on its way");
    const h = unknown.h;
    expect(h.state.createdUsers).toEqual([]);
    expect(h.users.has(stranger)).toBe(false);
    expect(h.state.codesSent).toEqual([]);
    // a code that cannot work fails exactly like a wrong code for a real account
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.text()).toContain("That code isn't valid or has expired");
    expect(h.state.createdUsers).toEqual([]);
    // creating one is a separate, explicit choice that keeps what was typed
    await h.click("[data-create-instead]");
    expect(h.text()).toContain("Create account");
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe(stranger);
    expect(h.state.createdUsers).toEqual([]);
    await h.click("[data-send]");
    expect(h.state.otpCalls.at(-1)).toEqual({ phone: stranger, options: { shouldCreateUser: true } });
    expect(h.state.createdUsers).toEqual([stranger]);
    expect(h.text()).toContain(`We sent a text message with a code to ${stranger}`);
    h.close();
  });

  it("a verified number with no finished account is asked for a display name only (a phone has no password), not silently given one", async () => {
    const h = createHarness({ authMethods: PHONE_METHODS, existingUsers: [PHONE] });
    await openPhoneLogin(h);
    await h.type("[data-contact]", PHONE);
    await h.click("[data-send]");
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.text()).toContain("Choose your display name");
    expect(h.text()).toContain("We found your sign-in but no finished account");
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.state.memberCreates).toEqual([]);
    expect(h.state.updateCalls).toEqual([]);
    h.close();
  });
});

describe("Duplicate submissions and stale answers", () => {
  it("double-clicking Send is one request", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    let release!: () => void;
    h.state.gate = new Promise<void>((resolve) => { release = resolve; });
    await h.type("[data-contact]", "ana@example.com");
    (h.q("[data-send]") as HTMLElement).click();
    (h.q("[data-send]") as HTMLElement).click();
    (h.q("[data-send]") as HTMLElement).click();
    await h.flush();
    expect(h.state.otpCalls).toHaveLength(1);
    expect((h.q("[data-send]") as HTMLButtonElement).disabled).toBe(true);
    release();
    await h.flush();
    expect(h.q("[data-code]")).not.toBeNull();
    h.close();
  });

  it("double-clicking Log in is one request, and pressing Enter while it is in flight does not add one", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openLogin(h);
    let release!: () => void;
    h.state.passwordGate = new Promise<void>((resolve) => { release = resolve; });
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", PASSWORD);
    (h.q("[data-password-submit]") as HTMLElement).click();
    (h.q("[data-password-submit]") as HTMLElement).click();
    (h.q("[data-password-submit]") as HTMLElement).click();
    (h.q("[data-password]") as HTMLElement).dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await h.flush();
    expect(h.state.passwordCalls).toHaveLength(1);
    expect((h.q("[data-password-submit]") as HTMLButtonElement).disabled).toBe(true);
    release();
    await h.flush();
    expect(h.state.passwordCalls).toHaveLength(1);
    expect(h.header().textContent).toBe("Hi, Ana");
    expect(h.panel().style.display).toBe("none");
    h.close();
  });

  it("double-clicking Verify is one verification", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    await h.type("[data-code]", CODE);
    (h.q("[data-verify]") as HTMLElement).click();
    (h.q("[data-verify]") as HTMLElement).click();
    await h.flush();
    expect(h.state.verifyCalls).toHaveLength(1);
    h.close();
  });

  it("double-clicking Continue on the name step is one password change and one member", async () => {
    const h = createHarness();
    await registerToNameStep(h, "new@example.com");
    await h.type("[data-display-name]", "Nueva");
    await h.type("[data-new-password]", PASSWORD);
    await h.type("[data-new-password-confirm]", PASSWORD);
    (h.q("[data-continue]") as HTMLElement).click();
    (h.q("[data-continue]") as HTMLElement).click();
    (h.q("[data-continue]") as HTMLElement).click();
    await h.flush();
    expect(h.state.updateCalls).toHaveLength(1);
    expect(h.state.memberCreates).toEqual(["new@example.com"]);
    h.close();
  });

  it("a slow reply that arrives after the person left the screen for Log in is ignored: no code screen appears", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    let release!: () => void;
    h.state.gate = new Promise<void>((resolve) => { release = resolve; });
    await h.type("[data-contact]", "ana@example.com");
    (h.q("[data-send]") as HTMLElement).click();
    await h.flush();
    await h.click("[data-switch-mode]"); // still usable while the request is in flight
    expect(h.q("[data-password-submit]")).not.toBeNull();
    release();
    await h.flush();
    expect(h.q("[data-code]")).toBeNull();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    expect((h.q("[data-password-submit]") as HTMLButtonElement).disabled).toBe(false);
    h.close();
  });

  it("a slow failed password reply that arrives after the person left the Log in screen shows no message on the screen they are on now", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD } });
    await openLogin(h);
    let release!: () => void;
    h.state.passwordGate = new Promise<void>((resolve) => { release = resolve; });
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", "not the password");
    (h.q("[data-password-submit]") as HTMLElement).click();
    await h.flush();
    await h.click("[data-switch-mode]"); // still usable while the request is in flight
    expect(h.q("[data-send]")).not.toBeNull();
    release();
    await h.flush();
    expect(h.q("[data-send]")).not.toBeNull();
    expect((h.q("[data-send]") as HTMLButtonElement).disabled).toBe(false);
    expect(h.q("[data-password]")).toBeNull();
    expect(h.text()).not.toMatch(/Couldn't sign in|Check your email and password/);
    expect(messageLine(h)).toBe("");
    expect(h.header().textContent).toBe("Log in / Create account");
    h.close();
  });

  it("a slow password reply that arrives after the person switched to Create account does not touch the new journey; the session it created is still reported truthfully", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openLogin(h);
    let release!: () => void;
    h.state.passwordGate = new Promise<void>((resolve) => { release = resolve; });
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", PASSWORD);
    (h.q("[data-password-submit]") as HTMLElement).click();
    await h.flush();
    await h.click("[data-switch-mode]"); // Create an account instead, while the log-in is in flight
    expect(h.q("[data-send]")).not.toBeNull();
    release();
    await h.flush();
    // the reply was for an abandoned journey: it did not write into this one (no message, no screen change from the reply itself) ...
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.createdUsers).toEqual([]);
    expect(h.state.memberCreates).toEqual([]);
    // ... and the real session that the sign-in did establish is not hidden: the header and the closed window agree with Auth
    expect(h.state.session?.user.id).toBe("uid-ana@example.com");
    expect(h.header().textContent).toBe("Hi, Ana");
    expect(h.panel().style.display).toBe("none");
    h.close();
  });
});

describe("Resolving the profile after Auth accepts a code", () => {
  async function verifiedWithProfileDown() {
    const h = createHarness({
      existingUsers: ["ana@example.com", "otra@example.com"],
      members: {
        "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" },
        "otra@example.com": { gamingMemberId: "gm-otra", displayName: "Other Person" },
      },
    });
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    h.state.memberStatus = 503;
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    return h;
  }

  it.each([0, 2])("recovers a verified session after %s additional profile failures, with no new code", async (repeatedFailures) => {
    const h = await verifiedWithProfileDown();
    try {
      expect(h.state.memberFailures).toBeGreaterThan(0);
      expect(h.text()).toContain("Your code was verified");
      expect(h.text()).not.toContain("private dependency detail");
      expect(h.q("[data-code]")).toBeNull();
      expect(h.q("[data-resend]")).toBeNull();
      expect(h.q("a[data-admin-access]")).toBeNull(); // a screen that is waiting on a retry offers nothing else
      expect(h.state.session?.user.id).toBe("uid-ana@example.com");

      for (let n = 0; n < repeatedFailures; n += 1) {
        const seen = h.state.memberFailures;
        await h.click("[data-retry-code-profile]");
        expect(h.state.memberFailures).toBeGreaterThan(seen);
        expect((h.q("[data-retry-code-profile]") as HTMLButtonElement).disabled).toBe(false);
      }
      h.state.memberStatus = 200;
      await h.click("[data-retry-code-profile]");
      expect(h.header().textContent).toContain("Ana");
      // an address that registers but already had an account ends on "Welcome back", left with its own button
      expect(h.text()).toContain("Welcome back");
      expect(h.panel().style.display).toBe("block");
      await h.click("[data-welcome-continue]");
      expect(h.panel().style.display).toBe("none");
      expect(h.state.verifyCalls).toHaveLength(1);
      expect(h.state.otpCalls).toHaveLength(1);
      expect(h.state.createdUsers).toEqual([]);
      expect(h.state.memberCreates).toEqual([]);
      expect(h.state.updateCalls).toEqual([]);
    } finally { h.close(); }
  });

  it("a NEW account whose profile could not be read goes on, after the retry, to the name and password step", async () => {
    const h = createHarness();
    try {
      await openRegister(h);
      await sendEmail(h, "new@example.com");
      h.state.memberStatus = 503;
      await h.type("[data-code]", CODE);
      await h.click("[data-verify]");
      expect(h.q("[data-retry-code-profile]")).not.toBeNull();
      h.state.memberStatus = 200;
      await h.click("[data-retry-code-profile]");
      expect(h.q("[data-display-name]")).not.toBeNull();
      expect(h.q("[data-new-password]")).not.toBeNull();
      expect(h.state.memberCreates).toEqual([]);
      await finishName(h, "Nueva Persona");
      expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
      expect(h.state.memberCreates).toEqual(["new@example.com"]);
      expect(h.state.verifyCalls).toHaveLength(1);
      expect(h.state.otpCalls).toHaveLength(1);
      expect(h.header().textContent).toBe("Hi, Nueva Persona");
    } finally { h.close(); }
  });

  it("rejects a retry when the identity changed without reading or displaying the other profile", async () => {
    const h = await verifiedWithProfileDown();
    try {
      const reads = h.state.memberGets;
      h.state.memberStatus = 200;
      h.state.session = { access_token: "token-otra@example.com", user: { id: "uid-otra@example.com", email: "otra@example.com" } };
      await h.click("[data-retry-code-profile]");
      expect(h.state.memberGets).toBe(reads);
      expect(h.text()).toContain("Your session changed");
      expect(h.header().textContent).not.toContain("Other Person");
      expect(h.q("[data-retry-code-profile]")).toBeNull();
      expect(h.state.verifyCalls).toHaveLength(1);
      expect(h.state.otpCalls).toHaveLength(1);
    } finally { h.close(); }
  });

  it("discards a late profile when the account changes during the recovery read", async () => {
    const h = await verifiedWithProfileDown();
    let release!: () => void;
    try {
      h.state.memberStatus = 200;
      h.state.memberGate = new Promise<void>((resolve) => { release = resolve; });
      const reads = h.state.memberGets;
      await h.click("[data-retry-code-profile]");
      expect(h.state.memberGets).toBeGreaterThan(reads);
      h.state.session = { access_token: "token-otra@example.com", user: { id: "uid-otra@example.com", email: "otra@example.com" } };
      h.emit("SIGNED_IN");
      release();
      await h.flush();
      expect(h.text()).toContain("Your session changed");
      expect(h.header().textContent).not.toMatch(/Ana|Other Person/);
      expect(h.q("[data-retry-code-profile]")).toBeNull();
      expect(h.state.verifyCalls).toHaveLength(1);
      expect(h.state.otpCalls).toHaveLength(1);
    } finally { release?.(); h.close(); }
  });

  it("discards a late profile after the person abandons the retry and restores controls", async () => {
    const h = await verifiedWithProfileDown();
    let release!: () => void;
    try {
      h.state.memberStatus = 200;
      h.state.memberGate = new Promise<void>((resolve) => { release = resolve; });
      await h.click("[data-retry-code-profile]");
      expect((h.q("[data-retry-code-profile]") as HTMLButtonElement).disabled).toBe(true);
      await h.click("[data-change]");
      expect((h.q("[data-send]") as HTMLButtonElement).disabled).toBe(false);
      release();
      await h.flush();
      expect(h.q("[data-send]")).not.toBeNull();
      expect(h.header().textContent).not.toContain("Ana");
      expect(h.state.verifyCalls).toHaveLength(1);
      expect(h.state.otpCalls).toHaveLength(1);
    } finally { release?.(); h.close(); }
  });
});

describe("Identity notifications, intended action and sign-out", () => {
  const ana = { existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } };
  const anaWithPassword = { ...ana, passwords: { "ana@example.com": PASSWORD } };

  it("onIdentityChange fires for a sign-in and a sign-out, and NOT for token refreshes or a repeated sign-in of the same person", async () => {
    const h = createHarness(anaWithPassword);
    await openLogin(h);
    await logInWith(h, "ana@example.com", PASSWORD);
    expect(h.identityEvents.map((e) => e.status)).toEqual(["authenticated"]);
    const before = h.identityEvents.length;
    h.emit("TOKEN_REFRESHED");
    h.emit("SIGNED_IN"); // a tab regaining focus re-announces the same person
    h.emit("INITIAL_SESSION");
    await h.flush();
    expect(h.identityEvents).toHaveLength(before);
    (h.doc.querySelector("[data-urbano-signout]") as HTMLElement).click();
    await h.flush();
    expect(h.identityEvents.map((e) => e.status)).toEqual(["authenticated", "unauthenticated"]);
    h.close();
  });

  it("the identity notification for a sign-in by code (creating an account for a returning address) is the same single announcement", async () => {
    const h = createHarness(ana);
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.identityEvents.map((e) => e.status)).toEqual(["authenticated"]);
    h.emit("TOKEN_REFRESHED");
    h.emit("SIGNED_IN");
    await h.flush();
    expect(h.identityEvents.map((e) => e.status)).toEqual(["authenticated"]);
    h.close();
  });

  it("marks on the header control what it is showing, for the stylesheet that draws it as an icon on a phone", async () => {
    const h = createHarness(anaWithPassword);
    await h.ready;
    expect(h.header().getAttribute("data-urbano-state")).toBe("unauthenticated");
    await openLogin(h);
    await logInWith(h, "ana@example.com", PASSWORD);
    expect(h.header().getAttribute("data-urbano-state")).toBe("authenticated");
    (h.doc.querySelector("[data-urbano-signout]") as HTMLElement).click();
    await h.flush();
    expect(h.header().getAttribute("data-urbano-state")).toBe("unauthenticated");
    h.close();
  });

  it("marks an account left without a name at the sign-in window's last step", async () => {
    const h = createHarness({ passwords: { "half@example.com": PASSWORD } });
    await openLogin(h);
    await logInWith(h, "half@example.com", PASSWORD);
    expect(h.header().getAttribute("data-urbano-state")).toBe("profile_incomplete");
    await h.type("[data-display-name]", "Mitad");
    await h.click("[data-continue]");
    expect(h.header().getAttribute("data-urbano-state")).toBe("authenticated");
    h.close();
  });

  it("marks a session that could not be verified, so the header keeps its worded buttons", async () => {
    const h = createHarness({ ...ana, session: { identifier: "ana@example.com" }, startWithMemberFor: ["ana@example.com"] });
    h.state.memberStatus = 500;
    await h.ready;
    expect(h.header().getAttribute("data-urbano-state")).toBe("unavailable");
    h.close();
  });

  it("the original onAuthStateChange keeps firing on every event, including token refreshes", async () => {
    const h = createHarness(ana);
    await h.ready;
    let calls = 0;
    await h.auth.onAuthStateChange(() => { calls += 1; });
    h.emit("TOKEN_REFRESHED");
    h.emit("TOKEN_REFRESHED");
    await h.flush();
    expect(calls).toBe(2);
    h.close();
  });

  it("an intended action is remembered through sign-in, consumed once, expires, and is cleared on sign-out", async () => {
    const h = createHarness(ana);
    await h.ready;
    expect(h.auth.openSignIn({ intent: { kind: "predict", matchId: "m1" } })).toBe(true);
    await h.flush();
    expect(h.panel().style.display).toBe("block"); // opened by the page, with a click that did not also dismiss it
    expect(h.auth.peekIntent()).toMatchObject({ kind: "predict", matchId: "m1" });
    expect(h.auth.consumeIntent()).toMatchObject({ kind: "predict", matchId: "m1" });
    expect(h.auth.consumeIntent()).toBeNull();

    h.auth.openSignIn({ intent: { kind: "predict", matchId: "m2" } });
    h.state.now += 31 * 60 * 1000;
    expect(h.auth.peekIntent()).toBeNull(); // stale after thirty minutes
    h.close();
  });

  it("an intended action survives a password log-in (it is the page that consumes it, once, after the panel has closed itself)", async () => {
    const h = createHarness(anaWithPassword);
    await h.ready;
    expect(h.auth.openSignIn({ mode: "login", intent: { kind: "predict", matchId: "m1" } })).toBe(true);
    await h.flush();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    await logInWith(h, "ana@example.com", PASSWORD);
    expect(h.panel().style.display).toBe("none");
    expect(h.auth.peekIntent()).toMatchObject({ kind: "predict", matchId: "m1" });
    expect(h.auth.consumeIntent()).toMatchObject({ kind: "predict", matchId: "m1" });
    expect(h.auth.consumeIntent()).toBeNull();
    h.close();
  });

  it("signing out clears the remembered intent and every half-finished journey; the next person starts clean", async () => {
    const h = createHarness({ ...ana, session: { identifier: "ana@example.com" }, startWithMemberFor: ["ana@example.com"] });
    await h.ready;
    expect(h.header().textContent).toBe("Hi, Ana");
    h.auth.openSignIn({ intent: { kind: "predict", matchId: "m1" } }); // signed in: nothing to open
    expect(h.panel().style.display).toBe("none");
    expect(h.auth.peekIntent()).toMatchObject({ matchId: "m1" });
    (h.doc.querySelector("[data-urbano-signout]") as HTMLElement).click();
    await h.flush();
    expect(h.auth.peekIntent()).toBeNull();
    expect(h.header().textContent).toBe("Log in / Create account");
    h.header().click();
    await h.flush();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    expect(h.q("[data-switch-mode]")).not.toBeNull();
    expect(h.typedValues()).toEqual(["", ""]);
    expect(h.text()).not.toContain("ana@example.com");
    h.close();
  });

  it("signing out leaves no typed address, password or code behind for the next person", async () => {
    const h = createHarness({ ...anaWithPassword, existingUsers: ["next@example.com"] });
    await openLogin(h);
    await logInWith(h, "ana@example.com", PASSWORD);
    expect(h.header().textContent).toBe("Hi, Ana");
    (h.doc.querySelector("[data-urbano-signout]") as HTMLElement).click();
    await h.flush();
    h.header().click();
    await h.flush();
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("");
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("");
    expect(h.panel().innerHTML).not.toContain(PASSWORD);
    expect(h.panel().innerHTML).not.toContain("ana@example.com");
    h.close();
  });

  it("clicking the signed-in name does not offer to log in again", async () => {
    const h = createHarness({ ...ana, session: { identifier: "ana@example.com" } });
    await h.ready;
    h.header().click();
    await h.flush();
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    h.close();
  });

  it("a session whose account was never finished resumes at the display name step, labelled as finishing", async () => {
    const h = createHarness({ existingUsers: ["half@example.com"], session: { identifier: "half@example.com" } });
    await h.ready;
    expect(h.header().textContent).toBe("Finish creating your account");
    h.header().click();
    await h.flush();
    expect(h.text()).toContain("Choose your display name");
    expect(h.text()).toContain("One last step");
    h.close();
  });

  it("an unrelated session event does not wipe a code the person is typing", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    await h.type("[data-code]", "12");
    h.emit("INITIAL_SESSION");
    h.emit("TOKEN_REFRESHED");
    await h.flush();
    expect(h.q("[data-code]")).not.toBeNull();
    expect((h.q("[data-code]") as HTMLInputElement).value).toBe("12");
    h.close();
  });

  it("an unrelated session event does not wipe the address and password the person is typing", async () => {
    const h = createHarness(anaWithPassword);
    await openLogin(h);
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", "half typed");
    h.emit("INITIAL_SESSION");
    h.emit("TOKEN_REFRESHED");
    await h.flush();
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("ana@example.com");
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("half typed");
    expect(h.state.passwordCalls).toEqual([]);
    h.close();
  });
});

describe("The sign-in window: centered, over a backdrop, closed by the person or by an approved sign-in", () => {
  it("is a fixed window in the middle of the screen with a backdrop right after it; both appear and disappear together", async () => {
    const h = createHarness();
    await h.ready;
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    // the panel is still the button's next sibling; the backdrop comes right after the panel
    expect(h.header().nextElementSibling).toBe(h.panel());
    expect(h.panel().nextElementSibling).toBe(h.backdrop());
    h.header().click();
    await h.flush();
    expect(h.panel().style.display).toBe("block");
    expect(h.backdrop().style.display).toBe("block");
    expect(h.panel().style.position).toBe("fixed");
    expect(h.panel().style.top).toBe("50%");
    expect(h.panel().style.left).toBe("50%");
    expect(h.panel().style.transform).toContain("translate(-50%, -50%)");
    expect(h.backdrop().style.position).toBe("fixed");
    expect(h.panel().getAttribute("role")).toBe("dialog");
    // closing hides both
    h.header().click(); // the header button toggles it
    await h.flush();
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    h.close();
  });

  it("a press on the backdrop is a press outside and closes it; a press inside the window does not", async () => {
    const h = createHarness();
    await openRegister(h);
    h.panel().click();
    (h.q("[data-contact]") as HTMLElement).click();
    await h.flush();
    expect(h.panel().style.display).toBe("block");
    h.backdrop().click();
    await h.flush();
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    // the backdrop closes it by itself too, without the press ever reaching the page (iOS Safari needs a listener of its own)
    h.header().click();
    await h.flush();
    expect(h.panel().style.display).toBe("block");
    h.backdrop().dispatchEvent(new h.win.MouseEvent("click", { bubbles: false }));
    await h.flush();
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    h.close();
  });

  it("the close control closes it, sends nothing, keeps no typed password and returns the keyboard to the header button", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD } });
    await openLogin(h);
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", "typed but never sent");
    await h.click("[data-close]");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.doc.activeElement).toBe(h.header());
    expect(h.typedValues()).not.toContain("typed but never sent");
    expect(h.state.passwordCalls).toEqual([]);
    expect(h.state.otpCalls).toEqual([]);
    h.header().click();
    await h.flush();
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("");
    h.close();
  });

  it("Escape closes it, and what was typed is not kept in the password fields", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD } });
    await openLogin(h);
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", "typed but never sent");
    await h.press("Escape");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.state.passwordCalls).toEqual([]);
    h.header().click();
    await h.flush();
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("");
    h.close();
  });

  it("Escape does not close the Welcome back screen, which is left with its own button", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    expect(h.q("[data-welcome-continue]")).not.toBeNull();
    expect((h.q("[data-close]") as HTMLButtonElement).hidden).toBe(true); // nor is there a close control to leave it by
    await h.press("Escape");
    expect(h.panel().style.display).toBe("block");
    expect(h.q("[data-welcome-continue]")).not.toBeNull();
    // Its one button is the whole round of the keyboard: the hidden close control must not let Shift+Tab leave the window.
    const only = h.q("[data-welcome-continue]") as HTMLButtonElement;
    only.focus();
    const back = new only.ownerDocument.defaultView!.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    only.dispatchEvent(back);
    expect(back.defaultPrevented).toBe(true);
    await h.click("[data-welcome-continue]");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    h.close();
  });

  it("Tab stays inside the window: past the last control it wraps to the first, and Shift+Tab from the first wraps to the last", async () => {
    const h = createHarness();
    await openLogin(h);
    const items = Array.from(h.panel().querySelectorAll("a[href], button:not([disabled]), input:not([disabled])")) as HTMLElement[];
    const first = items[0]!;
    const last = items[items.length - 1]!;
    expect(first).toBe(h.q("[data-close]")); // the close control is the first thing in the window
    expect(last).toBe(h.q("a[data-admin-access]")); // the quiet link is the last thing in the window
    last.focus();
    await h.press("Tab");
    expect(h.doc.activeElement).toBe(first);
    first.focus();
    await h.press("Tab", { shiftKey: true });
    expect(h.doc.activeElement).toBe(last);
    // focus that is somewhere behind the window is brought in
    (h.header() as HTMLElement).focus();
    await h.press("Tab");
    expect(h.panel().contains(h.doc.activeElement)).toBe(true);
    h.close();
  });

  it("closes itself the moment sign-in is approved: a password, a verified code, a saved name, or another tab signing in", async () => {
    // a password
    const byPassword = createHarness({ passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openLogin(byPassword);
    await logInWith(byPassword, "ana@example.com", PASSWORD);
    expect(byPassword.panel().style.display).toBe("none");
    expect(byPassword.backdrop().style.display).toBe("none");
    byPassword.close();

    // a verified code (the phone log-in)
    const byCode = createHarness({ authMethods: PHONE_METHODS, existingUsers: [PHONE], members: { [PHONE]: { gamingMemberId: "gm-phone", displayName: "Telefono" } } });
    await openPhoneLogin(byCode);
    await byCode.type("[data-contact]", PHONE);
    await byCode.click("[data-send]");
    expect(byCode.panel().style.display).toBe("block");
    await byCode.type("[data-code]", CODE);
    await byCode.click("[data-verify]");
    expect(byCode.panel().style.display).toBe("none");
    expect(byCode.backdrop().style.display).toBe("none");
    byCode.close();

    // a saved name
    const byName = createHarness();
    await registerToNameStep(byName, "new@example.com");
    expect(byName.panel().style.display).toBe("block");
    await finishName(byName, "Nueva Persona");
    expect(byName.panel().style.display).toBe("none");
    expect(byName.backdrop().style.display).toBe("none");
    byName.close();

    // another tab signing in
    const elsewhere = createHarness({ passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openLogin(elsewhere);
    await elsewhere.type("[data-contact]", "ana@example.com");
    expect(elsewhere.panel().style.display).toBe("block");
    await elsewhere.signInElsewhere("ana@example.com");
    expect(elsewhere.panel().style.display).toBe("none");
    expect(elsewhere.backdrop().style.display).toBe("none");
    expect(elsewhere.header().textContent).toBe("Hi, Ana");
    expect(elsewhere.state.passwordCalls).toEqual([]);
    elsewhere.close();
  });

  it("stays open (it is not an approval) after a refused password, a wrong code, and an empty field", async () => {
    const h = createHarness({ passwords: { "ana@example.com": PASSWORD }, existingUsers: ["ana@example.com"] });
    await openLogin(h);
    await logInWith(h, "ana@example.com", "wrong password here");
    expect(h.panel().style.display).toBe("block");
    expect(h.backdrop().style.display).toBe("block");
    await h.click("[data-switch-mode]");
    await sendEmail(h, "ana@example.com");
    await h.type("[data-code]", "000000");
    await h.click("[data-verify]");
    expect(h.panel().style.display).toBe("block");
    expect(h.backdrop().style.display).toBe("block");
    h.close();
  });
});

describe("The quiet \"Admin access\" link", () => {
  const link = (h: Harness) => h.q("a[data-admin-access]") as HTMLAnchorElement | null;

  it("sits at the very bottom of the log-in (password) screen the window opens on and of the create-account email screen, and leads to the admin portal", async () => {
    const h = createHarness();
    await h.ready;
    h.header().click();
    await h.flush();
    for (const screen of ["login", "register"]) {
      if (screen === "register") await h.click("[data-switch-mode]");
      const anchor = link(h);
      expect(anchor, screen).not.toBeNull();
      expect(anchor!.getAttribute("href"), screen).toBe(ADMIN_PORTAL_HREF);
      expect(anchor!.textContent, screen).toBe("Admin access");
      expect(h.panel().lastElementChild, screen).toBe(anchor); // the last thing in the window, nothing below it
      expect(h.panel().querySelectorAll("a[data-admin-access]"), screen).toHaveLength(1);
    }
    expect(h.q("[data-send]")).not.toBeNull(); // the register screen is where the loop ended
    // pressing it sends nothing and starts nothing
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.passwordCalls).toEqual([]);
    h.close();
  });

  it("is also on the phone screens of the public panel, and is not a button that can be mistaken for a step of the journey", async () => {
    const h = createHarness({ authMethods: PHONE_METHODS });
    await openPhoneLogin(h);
    expect(link(h)).not.toBeNull();
    expect(link(h)!.tagName).toBe("A");
    expect(link(h)!.getAttribute("href")).toBe(ADMIN_PORTAL_HREF);
    h.close();
  });

  it("is not on the code screen, the name step (new person, or a person who signed in without a finished account), the Welcome back screen or the retry screen", async () => {
    // code screen, then the name step of a new person
    const fresh = createHarness();
    await openRegister(fresh);
    await sendEmail(fresh, "new@example.com");
    expect(fresh.q("[data-code]")).not.toBeNull();
    expect(link(fresh)).toBeNull();
    await fresh.type("[data-code]", CODE);
    await fresh.click("[data-verify]");
    expect(fresh.q("[data-display-name]")).not.toBeNull();
    expect(link(fresh)).toBeNull();
    fresh.close();

    // the name step reached by a password log-in without a finished account
    const half = createHarness({ passwords: { "half@example.com": PASSWORD } });
    await openLogin(half);
    await logInWith(half, "half@example.com", PASSWORD);
    expect(half.q("[data-display-name]")).not.toBeNull();
    expect(link(half)).toBeNull();
    half.close();

    // Welcome back
    const returning = createHarness({ existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openRegister(returning);
    await sendEmail(returning, "ana@example.com");
    await returning.type("[data-code]", CODE);
    await returning.click("[data-verify]");
    expect(returning.q("[data-welcome-continue]")).not.toBeNull();
    expect(link(returning)).toBeNull();
    returning.close();

    // the retry screen
    const retry = createHarness({ existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await openRegister(retry);
    await sendEmail(retry, "ana@example.com");
    retry.state.memberStatus = 503;
    await retry.type("[data-code]", CODE);
    await retry.click("[data-verify]");
    expect(retry.q("[data-retry-code-profile]")).not.toBeNull();
    expect(link(retry)).toBeNull();
    retry.close();
  });

  it("is never in the administration portal's own log-in panel", async () => {
    const h = createHarness({ attach: { accountEntry: "login-only" } });
    await h.ready;
    h.header().click();
    await h.flush();
    expect(link(h)).toBeNull();
    expect(h.panel().querySelector('a[href="/admin.html"]')).toBeNull();
    expect(h.text()).not.toMatch(/admin access/i);
    h.close();
  });
});

describe("Opening one journey while the other is on screen", () => {
  const ana = { passwords: { "ana@example.com": PASSWORD }, members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } };

  it("abandons the old journey and starts the requested one at its first screen, keeping the typed address and nothing else", async () => {
    const h = createHarness(ana);
    await openLogin(h);
    await h.type("[data-contact]", "ana@example.com");
    await h.type("[data-password]", "typed but never sent");
    expect(h.auth.openSignIn({ mode: "register" })).toBe(true);
    await h.flush();
    expect(h.q("[data-send]")!.textContent).toBe("Send verification code");
    expect(h.q("[data-password]")).toBeNull();
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("ana@example.com");
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.passwordCalls).toEqual([]);
    // and the other way: from Create account to Log in, at the password screen, with the address kept and no password carried over
    expect(h.auth.openSignIn({ mode: "login" })).toBe(true);
    await h.flush();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    expect(h.q("[data-send]")).toBeNull();
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("ana@example.com");
    expect((h.q("[data-password]") as HTMLInputElement).value).toBe("");
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.passwordCalls).toEqual([]);
    h.close();
  });

  it("from a code screen, asking for Log in drops the pending registration: a late reply for it is ignored", async () => {
    const h = createHarness({ ...ana, existingUsers: ["new@example.com"] });
    await openRegister(h);
    let release!: () => void;
    h.state.gate = new Promise<void>((resolve) => { release = resolve; });
    await h.type("[data-contact]", "new@example.com");
    (h.q("[data-send]") as HTMLElement).click();
    await h.flush();
    expect(h.auth.openSignIn({ mode: "login" })).toBe(true);
    await h.flush();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    release();
    await h.flush();
    expect(h.q("[data-code]")).toBeNull(); // the registration's reply did not bring its screen back
    expect(h.q("[data-password-submit]")).not.toBeNull();
    expect(h.state.otpCalls).toHaveLength(1); // it was only ever sent once
    expect((h.q("[data-contact]") as HTMLInputElement).value).toBe("new@example.com");
    h.close();
  });

  it("asking for the journey that is already on screen leaves it as it is, and sends nothing", async () => {
    const h = createHarness({ ...ana, existingUsers: ["new@example.com"] });
    await openRegister(h);
    await sendEmail(h, "new@example.com");
    expect(h.q("[data-code]")).not.toBeNull();
    expect(h.auth.openSignIn({ mode: "register" })).toBe(true);
    await h.flush();
    expect(h.q("[data-code]")).not.toBeNull(); // still on the code screen of the same registration
    expect(h.text()).toContain("We sent a code to new@example.com");
    expect(h.state.otpCalls).toHaveLength(1);
    h.close();

    const login = createHarness(ana);
    await openLogin(login);
    await login.type("[data-contact]", "ana@example.com");
    expect(login.auth.openSignIn({ mode: "login" })).toBe(true);
    await login.flush();
    expect(login.q("[data-password-submit]")).not.toBeNull();
    expect((login.q("[data-contact]") as HTMLInputElement).value).toBe("ana@example.com");
    expect(login.state.passwordCalls).toEqual([]);
    expect(login.state.otpCalls).toEqual([]);
    login.close();
  });
});

describe("The original email-only calls keep their meaning for existing consumers", () => {
  it("verifyOtp says an accepted code with an unreadable profile apart from a refused code", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"] });
    await h.ready;
    await h.auth.requestOtp("ana@example.com");
    h.state.memberStatus = 503;
    expect(await h.auth.verifyOtp("ana@example.com", CODE)).toMatchObject({ status: "error", kind: "profile_unavailable" });
    h.close();
  });

  it("every page that carries its own Spanish fallback of the window's texts carries the CURRENT rate-limit sentence, never the renamed one", () => {
    const dictionary = readFileSync(path.join(process.cwd(), "public/urbanoI18n.js"), "utf8");
    const current = /"auth\.err\.rateLimitedUnknown": "([^"]+)"/.exec(dictionary)?.[1];
    expect(current, "the dictionary has the key").toBeTruthy();
    expect(dictionary).not.toMatch(/auth\.err\.rateLimitedFew/);
    expect(SOURCE).not.toMatch(/auth\.err\.rateLimitedFew/);
    const pages = readdirSync(path.join(process.cwd(), "public")).filter((f) => f.endsWith(".html"));
    const carriers = pages.filter((f) => /"auth\.err\.rateLimited"/.test(readFileSync(path.join(process.cwd(), "public", f), "utf8")));
    expect(carriers.length, "the scan is not vacuous").toBeGreaterThan(10);
    for (const f of carriers) {
      const html = readFileSync(path.join(process.cwd(), "public", f), "utf8");
      expect(html, f).not.toMatch(/auth\.err\.rateLimitedFew/);
      expect(html, f).toContain(`"auth.err.rateLimitedUnknown": "${current}"`);
    }
  });

  it("does not invent a 60-second recovery time for an unspecified rate limit", async () => {
    const h = createHarness();
    await h.ready;
    const failure = h.auth.classifyAuthError({ status: 429, code: "over_email_send_rate_limit", message: "Email rate limit exceeded" }, "request", "register", "email");
    expect(failure.kind).toBe("rate_limited");
    expect(failure.retryAfterSeconds).toBeUndefined();
    expect(failure.messageKey).toBe("auth.err.rateLimitedUnknown");
    expect(failure.message).not.toMatch(/60|invalid|few seconds/i);
    h.close();
  });

  it("an unknown provider 400 is not evidence that the person's email is invalid", async () => {
    const h = createHarness();
    await h.ready;
    expect(h.auth.classifyAuthError({ status: 400, message: "Unable to process request" }, "request", "register", "email").kind).toBe("unknown");
    expect(h.auth.classifyAuthError({ status: 400, code: "email_address_invalid" }, "request", "register", "email").kind).toBe("invalid_input");
    h.close();
  });

  it("the legacy OTP adapter preserves safe classifications but never forwards raw provider detail", async () => {
    const h = createHarness();
    await h.ready;
    h.auth.requestCode = async () => ({ status: "error", kind: "rate_limited", messageKey: "auth.err.rateLimitedUnknown", message: "Try again later.", detail: "private-provider-response" });
    expect(await h.auth.requestOtp("ana@example.com")).toMatchObject({ status: "error", kind: "rate_limited", messageKey: "auth.err.rateLimitedUnknown", message: "Try again later." });
    expect(JSON.stringify(await h.auth.requestOtp("ana@example.com"))).not.toContain("private-provider-response");
    h.close();
  });

  it("the verification adapter also preserves network errors instead of turning them into a wrong-code message", async () => {
    const h = createHarness();
    await h.ready;
    h.auth.verifyCode = async () => ({ status: "error", kind: "network", messageKey: "auth.err.network", message: "Check your connection.", detail: "private-provider-response" });
    expect(await h.auth.verifyOtp("ana@example.com", "12345678")).toMatchObject({ status: "error", kind: "network", messageKey: "auth.err.network", message: "Check your connection." });
    expect(JSON.stringify(await h.auth.verifyOtp("ana@example.com", "12345678"))).not.toContain("private-provider-response");
    h.close();
  });

  it("requestOtp creates-or-signs-in by email exactly as before; verifyOtp resolves the member; the old surface is intact", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await h.ready;
    for (const method of ["getState", "isAuthenticated", "requestOtp", "verifyOtp", "completeProfile", "signOut", "getAccessToken", "onAuthStateChange", "attachSignInButton", "requestCode", "verifyCode", "signInWithPassword", "setPassword"]) {
      expect(typeof h.auth[method], method).toBe("function");
    }
    expect(await h.auth.requestOtp("ana@example.com")).toEqual({ status: "sent" });
    expect(h.state.otpCalls[0]).toEqual({ email: "ana@example.com", options: { shouldCreateUser: true } });
    expect(await h.auth.verifyOtp("ana@example.com", "000000")).toMatchObject({ status: "error" });
    expect(await h.auth.verifyOtp("ana@example.com", CODE)).toMatchObject({ status: "authenticated", displayName: "Ana" });
    expect(h.state.verifyCalls.at(-1)).toEqual({ email: "ana@example.com", token: CODE, type: "email" });
    expect(await h.auth.getAccessToken()).toBe("token-ana@example.com");
    expect(await h.auth.getState()).toMatchObject({ status: "authenticated", email: "ana@example.com", gamingMemberId: "gm-ana", displayName: "Ana" });
    h.close();
  });

  it("requestCode({ mode: \"login\" }) and verifyCode still work for a caller that goes through the API; log in through them never creates an account", async () => {
    const h = createHarness({ existingUsers: ["ana@example.com"], members: { "ana@example.com": { gamingMemberId: "gm-ana", displayName: "Ana" } } });
    await h.ready;
    expect(await h.auth.requestCode({ channel: "email", identifier: "ana@example.com", mode: "login" })).toEqual({ status: "sent" });
    expect(h.state.otpCalls).toEqual([{ email: "ana@example.com", options: { shouldCreateUser: false } }]);
    // an unknown address answers exactly the same, and still creates nothing
    expect(await h.auth.requestCode({ channel: "email", identifier: "stranger@example.com", mode: "login" })).toEqual({ status: "sent" });
    expect(h.state.otpCalls[1]).toEqual({ email: "stranger@example.com", options: { shouldCreateUser: false } });
    expect(h.state.createdUsers).toEqual([]);
    expect(h.users.has("stranger@example.com")).toBe(false);
    expect(await h.auth.verifyCode({ channel: "email", identifier: "ana@example.com", code: CODE })).toMatchObject({ status: "authenticated", displayName: "Ana" });
    expect(h.state.memberCreates).toEqual([]);
    h.close();
  });

  it("getAuthMethods reports exactly what the backend says, and a deployment without the route means phone is unavailable", async () => {
    const withPhone = createHarness({ authMethods: { email: true, phone: true } });
    expect(await withPhone.auth.getAuthMethods()).toEqual({ email: true, phone: true });
    withPhone.close();
    const old = createHarness({ authMethods: null });
    expect(await old.auth.getAuthMethods()).toEqual({ email: true, phone: false });
    old.close();
  });
});


// ---------------------------------------------------------------------------------------------------------------------------------
// Login-only entry (attachSignInButton(..., { accountEntry: "login-only" })) — the Score administration portal.
// The panel can only LOG IN, by email and password: no account is created, no Gaming Member is created, no code is requested, no
// password is set, and no choice to create an account is offered. Every other page keeps the public panel.
// ---------------------------------------------------------------------------------------------------------------------------------

const LOGIN_ONLY = { accountEntry: "login-only" };

async function openLoginOnly(h: Harness) {
  await h.ready;
  h.header().click();
  await h.flush();
}

describe("login-only entry: no account and no member can be created from this panel", () => {
  const boss = { passwords: { "boss@example.com": PASSWORD }, members: { "boss@example.com": { gamingMemberId: "gm-boss", displayName: "Boss" } } };

  it("the header says Sign in, and the panel opens straight on the email and password screen with nothing to choose and no code to ask for", async () => {
    const h = createHarness({ attach: LOGIN_ONLY });
    await h.ready;
    expect(h.header().textContent).toBe("Sign in");
    h.header().click();
    await h.flush();
    expect(h.q("[data-choose-login]")).toBeNull();
    expect(h.q("[data-choose-register]")).toBeNull();
    expect(h.q("[data-contact]")).not.toBeNull();
    expect(h.q("[data-password]")).not.toBeNull();
    expect(h.q("[data-password-submit]")!.textContent).toBe("Sign in");
    expect(h.panel().querySelector("[data-send], [data-code], [data-verify], [data-resend], [data-create-instead], [data-switch-mode], [data-method-phone]")).toBeNull();
    expect(h.panel().querySelector('a[href="/password.html"]')!.textContent).toBe("Set or recover my password");
    expect(h.panel().getAttribute("aria-label")).toBe("Sign in");
    expect(h.state.otpCalls).toHaveLength(0);
    expect(h.state.passwordCalls).toHaveLength(0);
    h.close();
  });

  it("the words Create account appear nowhere: not in the header, the panel, or any screen of the journey", async () => {
    const h = createHarness({ attach: LOGIN_ONLY, ...boss });
    const seen: string[] = [];
    const record = () => seen.push(`${h.header().textContent} | ${h.panel().textContent}`);
    await openLoginOnly(h);
    record();
    await logInWith(h, "boss@example.com", "a wrong password");
    record();
    await logInWith(h, "stranger@example.com", PASSWORD);
    record();
    for (const screen of seen) expect(screen).not.toMatch(/create (an )?account|I already have an account|Enter URBANO|First time here|new password|display name/i);
    expect(h.q("[data-create-instead]")).toBeNull();
    expect(h.q("[data-switch-mode]")).toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.state.createdUsers).toEqual([]);
    h.close();
  });

  it("signing in by password never requests a code, never creates a user, never sets a password and never writes a member", async () => {
    const h = createHarness({ attach: LOGIN_ONLY, existingUsers: ["boss@example.com"], ...boss });
    await openLoginOnly(h);
    await logInWith(h, "boss@example.com", "wrong first");
    await logInWith(h, "boss@example.com", PASSWORD);
    expect(h.state.passwordCalls).toEqual([{ email: "boss@example.com", password: "wrong first" }, { email: "boss@example.com", password: PASSWORD }]);
    expect(h.state.otpCalls).toEqual([]);
    expect(h.state.verifyCalls).toEqual([]);
    expect(h.state.updateCalls).toEqual([]);
    expect(h.state.createdUsers).toEqual([]);
    expect(h.state.memberCreates).toEqual([]);
    h.close();
  });

  it("an address nobody has an account for gets the same screen as a known one with a wrong password, and no Auth user is created", async () => {
    const knownWrong = createHarness({ attach: LOGIN_ONLY, ...boss });
    await openLoginOnly(knownWrong);
    await logInWith(knownWrong, "boss@example.com", "not the password");
    const knownScreen = knownWrong.text();
    expect(knownWrong.q("[data-msg]")!.textContent).toContain("Check your email and password");
    knownWrong.close();

    const unknown = createHarness({ attach: LOGIN_ONLY, ...boss });
    await openLoginOnly(unknown);
    await logInWith(unknown, "stranger@example.com", PASSWORD);
    expect(unknown.q("[data-code]")).toBeNull();
    expect(unknown.text()).toBe(knownScreen);
    expect(unknown.state.createdUsers).toEqual([]);
    expect(unknown.users.has("stranger@example.com")).toBe(false);
    expect(unknown.state.codesSent).toEqual([]);
    expect(unknown.state.otpCalls).toEqual([]);
    unknown.close();
  });

  it("a signed-in identity that has NO Gaming Member is not offered a name or a password, and no member is created; the window closes and the page is left to say what is missing", async () => {
    const h = createHarness({ attach: LOGIN_ONLY, passwords: { "ghost@example.com": PASSWORD } });
    await openLoginOnly(h);
    const heard: string[] = [];
    await h.auth.onAuthStateChange(() => { heard.push("change"); });
    await logInWith(h, "ghost@example.com", PASSWORD);
    expect(h.panel().style.display).toBe("none"); // the password was approved
    expect(h.backdrop().style.display).toBe("none");
    expect(heard.length).toBeGreaterThan(0); // the page hears of it, and reads the state below
    expect(h.q("[data-display-name]")).toBeNull();
    expect(h.q("[data-continue]")).toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.typedValues()).not.toContain(PASSWORD); // no field of the closed window keeps it
    expect(h.state.memberPosts).toBe(0);
    expect(h.state.memberCreates).toEqual([]);
    expect(h.state.updateCalls).toEqual([]);
    expect(h.header().textContent).toBe("Sign in");
    expect(h.doc.querySelector("[data-urbano-signout]")).toBeNull(); // nobody is shown as signed in
    expect(await h.auth.getState()).toMatchObject({ status: "profile_incomplete" });
    // the portal's page is where the person is told
    const portal = readFileSync(path.join(process.cwd(), "public/predictions-admin.html"), "utf8");
    expect(portal).toMatch(/state\.status !== "authenticated" \|\| !state\.gamingMemberId[\s\S]{0,120}renderAccessState\("NO_ACCESS"\)/);
    // opening it again is still only the log-in form
    h.header().click();
    await h.flush();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    expect(h.q("[data-display-name]")).toBeNull();
    expect(h.state.memberPosts).toBe(0);
    h.close();
  });

  it("a page that loads with a session that has no Gaming Member does not say Finish creating your account", async () => {
    const h = createHarness({ attach: LOGIN_ONLY, existingUsers: ["ghost@example.com"], session: { identifier: "ghost@example.com" } });
    await h.ready;
    await h.flush();
    expect(h.header().textContent).toBe("Sign in");
    expect(h.header().textContent).not.toMatch(/finish creating/i);
    h.header().click();
    await h.flush();
    expect(h.q("[data-display-name]")).toBeNull();
    expect(h.q("[data-new-password]")).toBeNull();
    expect(h.state.memberCreates).toEqual([]);
    h.close();
  });

  it("an existing member signs in and gets a normal signed-in header; the panel closes by itself", async () => {
    const h = createHarness({ attach: LOGIN_ONLY, ...boss });
    await openLoginOnly(h);
    await logInWith(h, "boss@example.com", PASSWORD);
    expect(h.header().textContent).toBe("Hi, Boss");
    expect(h.doc.querySelector("[data-urbano-signout]")).not.toBeNull();
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.state.createdUsers).toEqual([]);
    expect(h.state.memberCreates).toEqual([]);
    expect(h.state.otpCalls).toEqual([]);
    h.close();
  });

  it("asking the page to open the panel in register mode still opens the log-in screen", async () => {
    const h = createHarness({ attach: LOGIN_ONLY });
    await h.ready;
    expect(h.auth.openSignIn({ mode: "register" })).toBe(true);
    await h.flush();
    expect(h.q("[data-password-submit]")!.textContent).toBe("Sign in");
    expect(h.q("[data-send]")).toBeNull();
    expect(h.q("[data-switch-mode]")).toBeNull();
    expect(h.state.otpCalls).toEqual([]);
    h.close();
  });

  it("the close control leaves the panel and sends nothing", async () => {
    const h = createHarness({ attach: LOGIN_ONLY });
    await openLoginOnly(h);
    expect(h.q("[data-close]")!.getAttribute("aria-label")).toBe("Close");
    expect((h.q("[data-close]") as HTMLButtonElement).hidden).toBe(false); // a way out that can be seen: jsdom would click a hidden one too
    expect(h.q("[data-back]")).toBeNull();
    await h.type("[data-contact]", "boss@example.com");
    await h.type("[data-password]", "typed but never sent");
    await h.click("[data-close]");
    expect(h.panel().style.display).toBe("none");
    expect(h.backdrop().style.display).toBe("none");
    expect(h.typedValues()).not.toContain("typed but never sent");
    expect(h.state.otpCalls).toHaveLength(0);
    expect(h.state.passwordCalls).toHaveLength(0);
    h.close();
  });

  it("signing out returns to Sign in, still without a way to create an account", async () => {
    const h = createHarness({ attach: LOGIN_ONLY, ...boss, session: { identifier: "boss@example.com" } });
    await h.ready;
    await h.flush();
    expect(h.header().textContent).toBe("Hi, Boss");
    (h.doc.querySelector("[data-urbano-signout]") as HTMLElement).click();
    await h.flush();
    expect(h.header().textContent).toBe("Sign in");
    h.header().click();
    await h.flush();
    expect(h.q("[data-switch-mode]")).toBeNull();
    expect(h.q("[data-password-submit]")).not.toBeNull();
    h.close();
  });
});

describe("login-only entry leaves every other page alone", () => {
  it("without the option, and with an option that is not login-only, the panel is the one it always was", async () => {
    for (const attach of [undefined, {}, { accountEntry: "something-else" }, { accountEntry: "LOGIN-ONLY" }]) {
      const h = createHarness({ attach });
      await h.ready;
      expect(h.header().textContent).toBe("Log in / Create account");
      h.header().click();
      await h.flush();
      expect(h.q("[data-password-submit]")!.textContent).toBe("Log in");
      expect(h.q("[data-switch-mode]")!.textContent).toBe("Create account"); // the public panel offers registration
      expect(h.q("a[data-admin-access]")).not.toBeNull(); // the public panel keeps its quiet link
      h.close();
    }
  });

  it("public registration still creates the identity and the member, after the code is verified and the password is set", async () => {
    const h = createHarness();
    await openRegister(h);
    await sendEmail(h, "newcomer@example.com");
    expect(h.state.otpCalls[0]!.options?.shouldCreateUser).toBe(true);
    expect(h.state.createdUsers).toEqual(["newcomer@example.com"]);
    await h.type("[data-code]", CODE);
    await h.click("[data-verify]");
    await finishName(h, "Newcomer");
    expect(h.state.updateCalls).toEqual([{ password: PASSWORD }]);
    expect(h.state.memberCreates).toEqual(["newcomer@example.com"]);
    expect(h.state.order).toEqual(["password", "profile"]);
    expect(h.header().textContent).toBe("Hi, Newcomer");
    h.close();
  });

  it("the original email-only calls keep their meaning (requestOtp registers), and the portal source never uses them", () => {
    const portal = readFileSync(path.join(process.cwd(), "public/predictions-admin.html"), "utf8");
    expect(portal).toContain('accountEntry: "login-only"');
    expect(portal).not.toMatch(/requestOtp|completeProfile|requestCode\(|mode:\s*"register"/);
  });
});


// ---------------------------------------------------------------------------------------------------------------------------------
// The fixed administrative return. The email link of a code requested with returnTo "score-admin" comes back to the portal; every other
// request names no destination at all. The address is a constant of the component, chosen by a KEY: it is never built from the address
// bar, from ?next=, or from a value a caller supplies.
//
// The portal's own panel no longer sends any email (it logs in by password), so this is covered where a code is still requested: the
// component's API (requestCode, which the portal's page could still call) and the panels that DO send a code (Create account, and the
// phone log-in), which pass the page's returnTo option through to it unchanged.
// ---------------------------------------------------------------------------------------------------------------------------------

const SCORE_ADMIN_RETURN = "https://gaming.urbanohn.com/predictions-admin.html";
const PORTAL_ENTRY = { accountEntry: "login-only", returnTo: "score-admin" };

describe("returnTo: \"score-admin\" gives the sign-in email a fixed administrative destination", () => {
  it("requestCode asks for exactly that address on a first request and on a repeat, and still never creates a user in log-in mode", async () => {
    const h = createHarness({ attach: PORTAL_ENTRY, existingUsers: ["boss@example.com"] });
    await h.ready;
    expect(await h.auth.requestCode({ channel: "email", identifier: "boss@example.com", mode: "login", returnTo: "score-admin" })).toEqual({ status: "sent" });
    expect(h.state.otpCalls).toEqual([{ email: "boss@example.com", options: { shouldCreateUser: false, emailRedirectTo: SCORE_ADMIN_RETURN } }]);
    h.state.now += 61_000;
    expect(await h.auth.requestCode({ channel: "email", identifier: "boss@example.com", mode: "login", returnTo: "score-admin" })).toEqual({ status: "sent" });
    expect(h.state.otpCalls).toHaveLength(2);
    expect(h.state.otpCalls[1]).toEqual({ email: "boss@example.com", options: { shouldCreateUser: false, emailRedirectTo: SCORE_ADMIN_RETURN } });
    // an address nobody has: the same answer, nothing created
    expect(await h.auth.requestCode({ channel: "email", identifier: "stranger@example.com", mode: "login", returnTo: "score-admin" })).toEqual({ status: "sent" });
    expect(h.state.createdUsers).toEqual([]);
    h.close();
  });

  it("the portal's own panel sends no email at all, with or without the key: it signs in by password", async () => {
    for (const attach of [LOGIN_ONLY, PORTAL_ENTRY]) {
      const h = createHarness({ attach, passwords: { "boss@example.com": PASSWORD }, members: { "boss@example.com": { gamingMemberId: "gm-boss", displayName: "Boss" } } });
      await openLoginOnly(h);
      await logInWith(h, "boss@example.com", PASSWORD);
      expect(h.state.otpCalls, JSON.stringify(attach)).toEqual([]);
      expect(h.state.passwordCalls, JSON.stringify(attach)).toEqual([{ email: "boss@example.com", password: PASSWORD }]);
      expect(h.header().textContent).toBe("Hi, Boss");
      h.close();
    }
  });

  it("the key reaches the panel's first send and its resend unchanged, and is independent of the entry mode: the public panel changes nothing else", async () => {
    const h = createHarness({ attach: { returnTo: "score-admin" }, existingUsers: ["ana@example.com"] });
    await h.ready;
    expect(h.header().textContent).toBe("Log in / Create account"); // the default, public panel
    await openRegister(h);
    await sendEmail(h, "ana@example.com");
    expect(h.state.otpCalls).toEqual([{ email: "ana@example.com", options: { shouldCreateUser: true, emailRedirectTo: SCORE_ADMIN_RETURN } }]);
    h.state.now += 61_000;
    await new Promise((r) => setTimeout(r, 1100));
    await h.click("[data-resend]");
    expect(h.state.otpCalls).toHaveLength(2);
    expect(h.state.otpCalls[1]).toEqual({ email: "ana@example.com", options: { shouldCreateUser: true, emailRedirectTo: SCORE_ADMIN_RETURN } });
    h.close();

    // the log-in journey of that same panel is by password: no email, so no destination to name
    const login = createHarness({ attach: { returnTo: "score-admin" }, passwords: { "ana@example.com": PASSWORD } });
    await openLogin(login);
    await logInWith(login, "ana@example.com", "not the password");
    expect(login.state.otpCalls).toEqual([]);
    expect(login.q("[data-password-submit]")).not.toBeNull();
    login.close();
  });

  it("public pages are untouched: no destination is named, whether they create an account or request a login code through the API", async () => {
    for (const attach of [undefined, {}, { accountEntry: "login-only" }, { accountLink: "/profile.html" }]) {
      const h = createHarness({ attach: attach as Record<string, unknown> | undefined, existingUsers: ["ana@example.com"] });
      await h.ready;
      h.header().click();
      await h.flush();
      const portalOnly = (attach as { accountEntry?: string } | undefined)?.accountEntry === "login-only";
      expect(!!h.q("[data-switch-mode]"), JSON.stringify(attach)).toBe(!portalOnly); // so that neither branch below is skipped by accident
      if (!portalOnly) {
        await h.click("[data-switch-mode]");
        await sendEmail(h, "ana@example.com");
        expect(h.state.otpCalls, JSON.stringify(attach)).toEqual([{ email: "ana@example.com", options: { shouldCreateUser: true } }]);
      } else {
        // the portal's panel has no registration and sends no email
        expect(h.state.otpCalls, JSON.stringify(attach)).toEqual([]);
      }
      expect(h.state.otpCalls.every((c) => !Object.keys(c.options).includes("emailRedirectTo")), JSON.stringify(attach)).toBe(true);
      await h.auth.requestCode({ channel: "email", identifier: "ana@example.com", mode: "login" });
      expect(h.state.otpCalls.at(-1), JSON.stringify(attach)).toEqual({ email: "ana@example.com", options: { shouldCreateUser: false } });
      h.close();
    }
    const registering = createHarness();
    await openRegister(registering);
    await sendEmail(registering, "newcomer@example.com");
    expect(registering.state.otpCalls).toEqual([{ email: "newcomer@example.com", options: { shouldCreateUser: true } }]);
    registering.close();
    const legacy = createHarness();
    await legacy.ready;
    await legacy.auth.requestOtp("ana@example.com");
    expect(legacy.state.otpCalls).toEqual([{ email: "ana@example.com", options: { shouldCreateUser: true } }]);
    legacy.close();
  });

  it("only the key table is honoured: other keys, addresses, paths and look-alikes change nothing, through the API and through the panel", async () => {
    const hostile: unknown[] = [
      "https://evil.example/steal", "//evil.example", "/predictions-admin.html", "https://gaming.urbanohn.com/predictions-admin.html",
      "SCORE-ADMIN", "score-admin ", " score-admin", "score_admin", "", "constructor", "__proto__", "toString", "hasOwnProperty", 42, true, {}, ["score-admin"], null,
    ];
    for (const returnTo of hostile) {
      // through the API
      const direct = createHarness({ existingUsers: ["boss@example.com"] });
      await direct.ready;
      await direct.auth.requestCode({ channel: "email", identifier: "boss@example.com", mode: "login", returnTo });
      expect(direct.state.otpCalls, JSON.stringify(returnTo)).toEqual([{ email: "boss@example.com", options: { shouldCreateUser: false } }]);
      direct.close();
      // through the panel that sends a code
      const h = createHarness({ attach: { returnTo } as Record<string, unknown>, existingUsers: ["boss@example.com"] });
      await openRegister(h);
      await sendEmail(h, "boss@example.com");
      expect(h.state.otpCalls, JSON.stringify(returnTo)).toEqual([{ email: "boss@example.com", options: { shouldCreateUser: true } }]);
      h.close();
    }
  });

  it("the address bar decides nothing: ?next=, ?redirect_to= and a fragment are ignored, with or without the key", async () => {
    const url = "http://localhost/predictions-admin.html?next=https://evil.example/x&redirect_to=https://evil.example/y&returnTo=https://evil.example/z#next=https://evil.example/w";
    const without = createHarness({ url, attach: { accountEntry: "login-only" }, passwords: { "boss@example.com": PASSWORD } });
    await openLoginOnly(without);
    await logInWith(without, "boss@example.com", "not the password");
    expect(without.state.otpCalls).toEqual([]);
    await without.auth.requestCode({ channel: "email", identifier: "boss@example.com", mode: "login" });
    expect(without.state.otpCalls).toEqual([{ email: "boss@example.com", options: { shouldCreateUser: false } }]);
    without.close();

    const withKey = createHarness({ url, attach: PORTAL_ENTRY, existingUsers: ["boss@example.com"] });
    await openLoginOnly(withKey);
    await withKey.auth.requestCode({ channel: "email", identifier: "boss@example.com", mode: "login", returnTo: "score-admin" });
    expect(withKey.state.otpCalls).toEqual([{ email: "boss@example.com", options: { shouldCreateUser: false, emailRedirectTo: SCORE_ADMIN_RETURN } }]);
    expect(JSON.stringify(withKey.state.otpCalls)).not.toContain("evil.example");
    withKey.close();

    // the panel that sends a code, on that same address, names only the key's destination (or none)
    const panelWithKey = createHarness({ url, attach: { returnTo: "score-admin" }, existingUsers: ["boss@example.com"] });
    await openRegister(panelWithKey);
    await sendEmail(panelWithKey, "boss@example.com");
    expect(panelWithKey.state.otpCalls).toEqual([{ email: "boss@example.com", options: { shouldCreateUser: true, emailRedirectTo: SCORE_ADMIN_RETURN } }]);
    expect(JSON.stringify(panelWithKey.state.otpCalls)).not.toContain("evil.example");
    panelWithKey.close();
    const panelWithoutKey = createHarness({ url, existingUsers: ["boss@example.com"] });
    await openRegister(panelWithoutKey);
    await sendEmail(panelWithoutKey, "boss@example.com");
    expect(panelWithoutKey.state.otpCalls).toEqual([{ email: "boss@example.com", options: { shouldCreateUser: true } }]);
    panelWithoutKey.close();
  });

  it("only an email link has a destination: a phone code never carries one, whether requested through the API or through the panel", async () => {
    const h = createHarness({ attach: PORTAL_ENTRY, authMethods: { email: true, phone: true } });
    await h.ready;
    await h.auth.requestCode({ channel: "phone", identifier: "+50499999999", mode: "login", returnTo: "score-admin" });
    expect(h.state.otpCalls).toEqual([{ phone: "+50499999999", options: { shouldCreateUser: false } }]);
    h.close();

    const panel = createHarness({ attach: { returnTo: "score-admin" }, authMethods: PHONE_METHODS });
    await openRegister(panel);
    await panel.flush();
    await panel.click("[data-method-phone]");
    await panel.type("[data-contact]", "+504 9999-9999");
    await panel.click("[data-send]");
    expect(panel.state.otpCalls).toEqual([{ phone: PHONE, options: { shouldCreateUser: true } }]);
    panel.close();
  });

  it("the component source never reads the address bar for a destination, and holds the one address as a constant", () => {
    const source = readFileSync(path.join(process.cwd(), "public/urbanoAuth.js"), "utf8");
    const returnPart = source.slice(source.indexOf("SIGN_IN_RETURN_TARGETS = "), source.indexOf("const UrbanoAuth = (() => {"));
    expect(returnPart).toContain(SCORE_ADMIN_RETURN);
    expect(source.match(/emailRedirectTo/g)).toHaveLength(1); // one assignment, in requestCode, from the key table
    expect(source).not.toMatch(/searchParams|URLSearchParams\([^)]*(next|redirect|return)/i);
    expect(source.match(/https:\/\/gaming\.urbanohn\.com/g)).toHaveLength(1);
    const portal = readFileSync(path.join(process.cwd(), "public/predictions-admin.html"), "utf8");
    expect(portal).toContain('{ accountEntry: "login-only", returnTo: "score-admin" }');
    expect(portal).not.toMatch(/gaming\.urbanohn\.com|emailRedirectTo|redirect_to/); // the portal names a key, never an address
    for (const page of ["index.html", "soccer-predictions.html", "profile.html", "competitions.html", "become-a-host.html", "leaderboards.html", "rewards.html", "competitions-admin.html", "host-applications-admin.html"]) {
      expect(readFileSync(path.join(process.cwd(), "public", page), "utf8"), page).not.toContain("returnTo");
    }
  });
});

describe('Own-profile editing session fence',()=>{
 const setup=()=>createHarness({existingUsers:['a@example.com','b@example.com'],members:{'a@example.com':{gamingMemberId:'member-a',displayName:'A'},'b@example.com':{gamingMemberId:'member-b',displayName:'B'}},session:{identifier:'a@example.com'}});
 it('declares the food ranking only when a save carries it, so an older cached editor keeps saving',async()=>{const h=setup();await h.ready;const original=h.win.fetch;const sent:string[]=[];h.win.fetch=async(url:any,init:any)=>{if(String(url)==='/api/gaming/member/profile'){sent.push(init.method+' '+init.headers['X-Profile-Schema']);return new Response(JSON.stringify({profile:{displayName:'A',revision:1}}),{status:200});}return original(url,init);};await h.auth.profilePreferences('GET',null,'member-a');await h.auth.profilePreferences('PATCH',{displayName:'A',favoriteFoods:[],revision:0},'member-a');await h.auth.profilePreferences('PATCH',{displayName:'A',favoriteFood:'Pizza',revision:0},'member-a');expect(sent).toEqual(['GET 3','PATCH 3','PATCH 2']);h.close();});
 it('refuses an old form before sending when a different member is current',async()=>{const h=setup();await h.ready;const original=h.win.fetch;const writes:unknown[]=[];h.win.fetch=async(url:any,init:any)=>{if(String(url).includes('/member/profile'))writes.push(init);return original(url,init);};expect(await h.auth.profilePreferences('PATCH',{displayName:'New'},'member-b')).toMatchObject({ok:false,status:401});expect(await h.auth.profilePhoto('PUT',{type:'image/jpeg'},'member-b')).toMatchObject({ok:false,status:401});expect(writes).toHaveLength(0);h.close();});
 it('binds the request to the captured account and drops a late reply after sign-out',async()=>{const h=setup();await h.ready;const original=h.win.fetch;let answer:any;let sent:any;h.win.fetch=async(url:any,init:any)=>{if(String(url)==='/api/gaming/member/profile'){sent=init;return new Promise(r=>answer=r);}return original(url,init);};const pending=h.auth.profilePreferences('PATCH',{displayName:'New',revision:0},'member-a');for(let i=0;i<5&&!sent;i++)await h.flush();expect(sent.headers.Authorization).toBe('Bearer token-a@example.com');h.state.session=null;answer({ok:true,status:200,json:async()=>({profile:{displayName:'New',revision:1}})});expect(await pending).toMatchObject({ok:false,status:401});h.close();});
});

describe("a profile completed by a page's own form", () => {
  it("the header follows it: it stops asking to finish the account and greets the person", async () => {
    const h = createHarness({ session: { identifier: "new@example.com" }, existingUsers: ["new@example.com"] });
    await h.ready;
    expect(h.header().getAttribute("data-urbano-state")).toBe("profile_incomplete");
    // what the operator's station does with its own "Guardar y continuar": the member record is written, no Auth event follows
    expect(await h.auth.completeProfile("Nueva Persona")).toMatchObject({ status: "authenticated" });
    await h.flush();
    expect(h.header().getAttribute("data-urbano-state")).toBe("authenticated");
    expect(h.header().textContent).toBe("Hi, Nueva Persona");
    h.close();
  });});
