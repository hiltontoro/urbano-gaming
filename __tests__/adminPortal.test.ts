import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

import { GET as accessRoute } from "../app/api/gaming/predictions/admin/access/route";
import { GET as teamsRoute } from "../app/api/gaming/predictions/admin/teams/route";
import { GET as memberRoute } from "../app/api/gaming/member/route";
import { EFFECTIVE_FIXTURE_EXCLUSION } from "../lib/gaming/predictions/fixtureExclusionManifest";

/**
 * UG-ADMIN-001 — public/admin.html + public/adminPortal.js, run whole in jsdom with the REAL shared sign-in module
 * (public/urbanoAuth.js). No network, database or credentials.
 *
 * Two kinds of evidence, kept apart by name:
 *   - "real routes": the portal calls the real GET access, teams and member route handlers with the real server authority chain.
 *     Only the four classes that talk to Supabase are replaced by in-memory equivalents (the same cut as
 *     predictionsAdminAuthorityMatrix.test.ts).
 *   - "doubles": the access or teams answer is scripted, for malformed, late, failed and timed-out cases.
 * The Supabase Auth browser client is always a double; nothing here is evidence about the hosted Auth service.
 */

const world = vi.hoisted(() => ({
  tokens: new Map<string, string>(), // access token -> auth user id
  members: new Map<string, { gamingMemberId: string; displayName: string; authUserId: string }>(),
  grants: new Map<string, Set<string>>(), // gaming member id -> active classes
  teams: [] as Array<{ teamId: string; name: string; createdAt: string }>,
}));

vi.mock("@/lib/gaming/db/supabaseGamingRepository", () => ({
  SupabaseGamingRepository: class {
    async resolveGamingMemberByAuthUserId(authUserId: string) {
      return world.members.get(authUserId) ?? null;
    }
  },
}));
vi.mock("@/lib/gaming/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gaming/auth")>();
  return {
    ...actual,
    SupabaseAuthUserVerifier: class {
      async verifyAccessToken(token: string) {
        const authUserId = world.tokens.get(token);
        return authUserId ? { authUserId } : null;
      }
    },
  };
});
vi.mock("@/lib/gaming/authority/db/supabaseAuthorityRepository", () => ({
  SupabaseAuthorityRepository: class {
    async hasActiveAuthority(memberId: string, authorityClass: string) {
      return world.grants.get(memberId)?.has(authorityClass) ?? false;
    }
    async listActiveAuthorityClasses(memberId: string) {
      return [...(world.grants.get(memberId) ?? [])];
    }
  },
}));
vi.mock("@/lib/gaming/predictions/db/supabasePredictionsRepository", () => ({
  SupabasePredictionsRepository: class {
    async listTeams() {
      return world.teams.map((team) => ({ ...team }));
    }
  },
}));

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE_HTML = read("public/admin.html");
const AUTH_SOURCE = read("public/urbanoAuth.js");
const PORTAL_SOURCE = read("public/adminPortal.js");

const ACCESS = "/api/gaming/predictions/admin/access";
const TEAMS = "/api/gaming/predictions/admin/teams";
const CLASSES = ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER", "PRODUCT_GOVERNANCE"];
const HOSTILE = '<img src=x onerror="window.__xss=(window.__xss||0)+1"><script>window.__xss=99</script>';

type Session = { access_token: string; user: { id: string; email: string } };
type Reply = { status: number; body?: unknown; text?: string } | "reject" | "hang";
type Responder = (token: string) => Reply | Promise<Reply>;
interface Call { url: string; method: string; cache: string | undefined; authorization: string | undefined; signal: AbortSignal | undefined }

function person(name: string, options: { member?: boolean; classes?: string[] } = {}): Session {
  const authUserId = `auth-${name}`;
  const token = `token-${name}`;
  world.tokens.set(token, authUserId);
  if (options.member !== false) {
    world.members.set(authUserId, { gamingMemberId: `member-${name}`, displayName: `Persona ${name}`, authUserId });
    world.grants.set(`member-${name}`, new Set(options.classes ?? []));
  }
  return { access_token: token, user: { id: authUserId, email: `${name}@example.test` } };
}

const team = (teamId: string, name: string) => ({ teamId, name, createdAt: "2026-11-01T00:00:00.000Z" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const pause = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const openPages: JSDOM[] = [];

interface Options {
  session?: Session | null;
  access?: Responder;
  teams?: Responder;
  config?: Promise<Reply>;
  portalSource?: string;
  pageHtml?: string;
  holdTimers?: boolean;
  signOut?: () => Promise<{ error: unknown }>; // replaces the Auth client's sign-out; the default succeeds and announces it
}

function openPortal(options: Options = {}) {
  let session: Session | null = options.session ?? null;
  const listeners: Array<(event: string, next: Session | null) => void> = [];
  const otp: Array<Record<string, any>> = [];
  let otpSession: Session | null = null;
  const calls: Call[] = [];
  const storageWrites: Array<[string, string]> = [];
  const consoleErrors: string[] = [];
  const held = new Map<number, () => void>();
  let access: Responder | undefined = options.access;
  let teams: Responder | undefined = options.teams;
  let signOutDouble = options.signOut;
  let signOutCalls = 0;
  let unreadable = false; // the library's "the stored session could not be refreshed": it reads as none, and stays stored
  let memberDown = false;

  const emit = (next: Session | null, event?: string) => {
    session = next;
    for (const listener of listeners) listener(event ?? (next ? "SIGNED_IN" : "SIGNED_OUT"), next);
  };

  const supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => (unreadable ? { data: { session: null }, error: { name: "AuthRetryableFetchError" } } : { data: { session }, error: null }),
        onAuthStateChange: (listener: (event: string, next: Session | null) => void) => {
          listeners.push(listener);
          setTimeout(() => listener("INITIAL_SESSION", session), 0);
          return { data: { subscription: { unsubscribe() {} } } };
        },
        signOut: async () => {
          signOutCalls += 1;
          if (signOutDouble) return signOutDouble();
          emit(null);
          return { error: null };
        },
        signInWithOtp: async (payload: Record<string, any>) => { otp.push(payload); return { data: {}, error: null }; },
        verifyOtp: async () => {
          emit(otpSession);
          return { data: { session: otpSession }, error: otpSession ? null : { code: "otp_expired", message: "expired" } };
        },
      },
    }),
  };

  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => consoleErrors.push(error.message));

  const dom = new JSDOM(options.pageHtml ?? PAGE_HTML, {
    url: "http://localhost/admin.html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const w = window as unknown as Record<string, any>;
      w.supabase = supabase;
      const setItem = w.Storage.prototype.setItem;
      w.Storage.prototype.setItem = function (key: string, value: string) {
        storageWrites.push([key, value]);
        return setItem.call(this, key, value);
      };
      if (options.holdTimers) {
        const realSet = w.setTimeout.bind(w);
        const realClear = w.clearTimeout.bind(w);
        let nextId = 1_000_000;
        w.setTimeout = (fn: () => void, ms?: number) => {
          if (typeof ms === "number" && ms >= 5000) {
            const id = nextId++;
            held.set(id, fn);
            return id;
          }
          return realSet(fn, ms);
        };
        w.clearTimeout = (id: number) => { if (!held.delete(id)) realClear(id); };
      }
      w.fetch = (url: string, init: Record<string, any> = {}) => {
        const headers: Record<string, string> = init.headers || {};
        const call: Call = { url: String(url), method: (init.method || "GET").toUpperCase(), cache: init.cache, authorization: headers.Authorization, signal: init.signal };
        calls.push(call);
        const token = (call.authorization || "").replace(/^Bearer /, "");
        const answer = (async () => {
          const respond = async (reply: Reply) => {
            if (reply === "reject") throw new TypeError("network failure");
            if (reply === "hang") return new Promise<never>(() => {});
            return {
              status: reply.status,
              ok: reply.status >= 200 && reply.status < 300,
              json: async () => {
                if (reply.text !== undefined) return JSON.parse(reply.text);
                return JSON.parse(JSON.stringify(reply.body ?? null));
              },
            };
          };
          if (call.url === "/api/gaming/config") return respond(options.config ? await options.config : { status: 200, body: { supabaseUrl: "http://supabase.invalid", supabaseAnonKey: "anon-double" } });
          if (call.url === "/api/gaming/auth-methods") return respond({ status: 200, body: { email: true, phone: false } });
          const request = () => new Request("http://localhost" + call.url, { method: call.method, headers });
          if (call.url === "/api/gaming/member") return memberDown ? respond("reject") : memberRoute(request());
          if (call.url === ACCESS) return access ? respond(await access(token)) : accessRoute(request());
          if (call.url === TEAMS) return teams ? respond(await teams(token)) : teamsRoute(request());
          return respond({ status: 404, body: { error: "unexpected " + call.url } });
        })();
        const signal = init.signal as AbortSignal | undefined;
        if (!signal) return answer;
        return new Promise((resolve, reject) => {
          const abort = () => reject(new w.DOMException("The operation was aborted.", "AbortError"));
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
          answer.then(resolve, reject);
        });
      };
    },
  });
  openPages.push(dom);

  const win = dom.window as unknown as Window & Record<string, any>;
  const doc = win.document;
  for (const source of [AUTH_SOURCE, options.portalSource ?? PORTAL_SOURCE]) {
    const script = doc.createElement("script");
    script.textContent = source;
    doc.body.appendChild(script);
  }

  const until = async (predicate: () => boolean, label = "condition") => {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("timed out waiting for " + label + " — screen: " + doc.querySelector("main")?.textContent?.replace(/\s+/g, " "));
      await pause(1);
    }
  };
  const gate = () => {
    const box = doc.getElementById("gate") as HTMLElement;
    return box.hidden ? null : (doc.getElementById("gate-title")!.textContent ?? "");
  };
  const section = () => doc.querySelector("#portal #score");
  const names = () => Array.from(doc.querySelectorAll("#teams-list li")).map((item) => item.textContent ?? "");
  const status = () => doc.getElementById("teams-status")?.textContent ?? "";
  const portalText = () => doc.getElementById("portal")!.textContent ?? "";
  const screenText = () => {
    const copy = doc.body.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("script, style").forEach((el) => el.remove());
    return copy.textContent ?? "";
  };
  const count = (url: string) => calls.filter((c) => c.url === url).length;
  const click = (selector: string) => (doc.querySelector(selector) as HTMLElement).click();

  return {
    win, doc, calls, otp, storageWrites, consoleErrors, until, gate, section, names, status, portalText, screenText, count, click, emit,
    setSilently: (next: Session | null) => { session = next; },
    setOtpSession: (next: Session | null) => { otpSession = next; },
    setAccess: (next: Responder | undefined) => { access = next; },
    setTeams: (next: Responder | undefined) => { teams = next; },
    fireHeldTimers: () => { const due = [...held.values()]; held.clear(); for (const run of due) run(); },
    heldTimers: () => held.size,
    setSignOut: (next: Options["signOut"]) => { signOutDouble = next; },
    signOutCalls: () => signOutCalls,
    setUnreadable: (next: boolean) => { unreadable = next; },
    setMemberDown: (next: boolean) => { memberDown = next; },
    signOutButton: () => doc.getElementById("btn-signout") as HTMLButtonElement,
    token: () => win.eval("UrbanoAuth.getAccessToken()") as Promise<string | null>,
  };
}
type Portal = ReturnType<typeof openPortal>;

const loaded = (page: Portal) => page.until(() => !!page.section() && !/Cargando/.test(page.status()), "the teams section");
const gateIs = (page: Portal, title: RegExp) => page.until(() => title.test(page.gate() ?? ""), "the gate " + title);

const OK_ACCESS: Reply = { status: 200, body: { access: true, classes: ["OPERATIONAL"] } };
const OK_TEAMS = (...names: string[]): Reply => ({ status: 200, body: { teams: names.map((name, i) => team(`t${i}`, name)) } });
// The Auth client answers with an error, keeps the session and announces nothing.
const FAILED_SIGN_OUT = async () => ({ error: { name: "AuthRetryableFetchError", message: "double: sign-out failed" } });

// As a person would: the control has focus when it is activated.
function pressSignOut(page: Portal) {
  const button = page.signOutButton();
  expect(button.hidden).toBe(false);
  button.focus();
  button.click();
}
const unconfirmed = (page: Portal) => gateIs(page, /No se pudo confirmar el cierre de sesión/);
const adminRequests = (page: Portal) => [page.count(ACCESS), page.count(TEAMS)];

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://supabase.invalid");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-double");
  world.tokens.clear();
  world.members.clear();
  world.grants.clear();
  world.teams = [team("t-1", "Alpha FC"), team("t-2", "Beta FC")];
});
afterEach(() => {
  while (openPages.length) openPages.pop()!.window.close();
  vi.unstubAllEnvs();
});

describe("first render and every state without confirmed access: no section, no teams request", () => {
  it("the static page names no section and holds no data", () => {
    const dom = new JSDOM(PAGE_HTML);
    dom.window.document.querySelectorAll("style, script").forEach((el) => el.remove());
    const text = dom.window.document.body.textContent ?? "";
    expect(text).not.toMatch(/URBANO Score|Equipos/);
    expect(dom.window.document.getElementById("portal")!.children.length).toBe(0);
    expect((dom.window.document.getElementById("btn-signout") as HTMLElement).hidden).toBe(true);
  });

  it("while the session is unresolved the screen only says it is checking, and a sign-in library that never answers ends closed", async () => {
    const page = openPortal({ config: new Promise<Reply>(() => {}), holdTimers: true, session: person("op", { classes: ["OPERATIONAL"] }) });
    await pause(20);
    expect(page.gate()).toBe("Comprobando acceso…");
    expect(page.section()).toBeNull();
    expect(page.count(ACCESS) + page.count(TEAMS)).toBe(0);
    page.fireHeldTimers();
    await gateIs(page, /No se pudo comprobar/);
    expect(page.section()).toBeNull();
  });

  it("signed out: a sign-in prompt and no administrative request", async () => {
    const page = openPortal({ session: null });
    await gateIs(page, /Inicia sesión/);
    await pause(20);
    expect(page.count(ACCESS) + page.count(TEAMS)).toBe(0);
    expect(page.section()).toBeNull();
    expect(page.signOutButton().hidden).toBe(true);
  });

  it("a verified identity without a Gaming Member: no administrative request, and sign out is offered", async () => {
    const page = openPortal({ session: person("sin-perfil", { member: false }) });
    await gateIs(page, /no tiene un perfil/);
    await pause(20);
    expect(page.count(ACCESS) + page.count(TEAMS)).toBe(0);
    expect(page.section()).toBeNull();
    expect(page.signOutButton().hidden).toBe(false);
  });
});

describe("sign-in through the shared component, login only (Auth client is a double)", () => {
  it("offers no account creation, asks for no return destination, and opens the section once the code is verified", async () => {
    const staff = person("staff", { classes: ["OPERATIONAL"] });
    const page = openPortal({ session: null });
    await gateIs(page, /Inicia sesión/);
    await page.until(() => (page.doc.getElementById("btn-signin") as HTMLElement).style.visibility === "", "the sign-in button");
    page.click("#btn-signin");
    const panel = page.doc.querySelector("[data-urbano-signin-panel]") as HTMLElement;
    expect(panel.textContent).not.toMatch(/Create account/i);
    (panel.querySelector("[data-contact]") as HTMLInputElement).value = "staff@example.test";
    page.click("[data-urbano-signin-panel] [data-send]");
    await page.until(() => !!panel.querySelector("[data-code]"), "the code step");
    expect(page.otp).toEqual([{ email: "staff@example.test", options: { shouldCreateUser: false } }]);
    page.setOtpSession(staff);
    (panel.querySelector("[data-code]") as HTMLInputElement).value = "12345678";
    page.click("[data-urbano-signin-panel] [data-verify]");
    await loaded(page);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
  });
});

describe("access by authority class — real routes, in-memory repositories", () => {
  it.each(CLASSES)("a member holding only %s sees URBANO Score and reads the teams", async (authorityClass) => {
    const page = openPortal({ session: person("uno", { classes: [authorityClass] }) });
    await loaded(page);
    expect(page.doc.querySelector("#portal nav a")!.textContent).toBe("URBANO Score");
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
    expect(page.status()).toBe("2 equipos.");
    const teamsCall = page.calls.find((c) => c.url === TEAMS)!;
    expect(teamsCall).toMatchObject({ method: "GET", cache: "no-store", authorization: "Bearer token-uno" });
    expect(page.calls.find((c) => c.url === ACCESS)).toMatchObject({ cache: "no-store", authorization: "Bearer token-uno" });
    // the default view: no query string is ever added
    expect(page.calls.filter((c) => c.url.startsWith(TEAMS)).every((c) => c.url === TEAMS)).toBe(true);
    // the classes are a navigation signal only: never on screen, never stored
    expect(page.doc.documentElement.outerHTML).not.toMatch(/data-[a-z-]*=("|')(OPERATIONAL|CONSEQUENTIAL_FINALIZER|PRODUCT_GOVERNANCE)/);
    expect(page.screenText()).not.toMatch(/OPERATIONAL|CONSEQUENTIAL_FINALIZER|PRODUCT_GOVERNANCE/);
    expect(page.storageWrites.filter(([k, v]) => /OPERATIONAL|FINALIZER|GOVERNANCE|Alpha|Beta/.test(k + v))).toEqual([]);
  });

  it("a member without any class gets no section and no teams request", async () => {
    const page = openPortal({ session: person("nadie", { classes: [] }) });
    await gateIs(page, /no tiene acceso administrativo/);
    await pause(20);
    expect(page.count(TEAMS)).toBe(0);
    expect(page.section()).toBeNull();
  });

  it("the hint never replaces the teams check: a stale hint is refused by the teams route and the section goes", async () => {
    const page = openPortal({ session: person("nadie", { classes: [] }), access: () => OK_ACCESS });
    await gateIs(page, /ya no está disponible/);
    expect(page.count(TEAMS)).toBe(1);
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
  });

  it("keeps the route's default filtering: an excluded fixture id is not listed", async () => {
    const excluded = EFFECTIVE_FIXTURE_EXCLUSION.teams[0];
    expect(excluded).toBeTruthy();
    world.teams.push(team(excluded, "Equipo de fixture excluido"));
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }) });
    await loaded(page);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
  });
});

describe("revocation shows on the next response — real routes", () => {
  async function loadedStaff() {
    const page = openPortal({ session: person("uno", { classes: ["CONSEQUENTIAL_FINALIZER"] }) });
    await loaded(page);
    await pause(20); // the client's initial event has been delivered: what follows is only what the person does next
    return page;
  }

  it("removing the grant: the next read is refused, the section and its data go, focus moves to the notice and nothing is retried", async () => {
    const page = await loadedStaff();
    world.grants.set("member-uno", new Set());
    page.click("#btn-teams-refresh");
    await gateIs(page, /ya no está disponible/);
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
    expect(page.doc.activeElement?.id).toBe("gate-title");
    await pause(30);
    expect(page.count(TEAMS)).toBe(2);
    expect(page.count(ACCESS)).toBe(1);
  });

  it("a token the server no longer accepts (401) closes the section the same way", async () => {
    const page = await loadedStaff();
    world.tokens.delete("token-uno");
    page.click("#btn-teams-refresh");
    await gateIs(page, /ya no está disponible/);
    expect(page.portalText()).toBe("");
  });

  it("checking again after revocation answers no access", async () => {
    const page = await loadedStaff();
    world.grants.set("member-uno", new Set());
    page.click("#btn-teams-refresh");
    await gateIs(page, /ya no está disponible/);
    page.click("#btn-gate-retry");
    await gateIs(page, /no tiene acceso administrativo/);
    expect(page.section()).toBeNull();
  });
});

describe("malformed, failed and timed-out answers (doubles)", () => {
  const badAccess: Array<[string, Reply]> = [
    ["200 {}", { status: 200, body: {} }],
    ["access as a string", { status: 200, body: { access: "true", classes: ["OPERATIONAL"] } }],
    ["no classes", { status: 200, body: { access: true, classes: [] } }],
    ["an unknown class", { status: 200, body: { access: true, classes: ["ADMIN"] } }],
    ["a known and an unknown class", { status: 200, body: { access: true, classes: ["OPERATIONAL", "ADMIN"] } }],
    ["a repeated class", { status: 200, body: { access: true, classes: ["OPERATIONAL", "OPERATIONAL"] } }],
    ["classes not a list", { status: 200, body: { access: true, classes: "OPERATIONAL" } }],
    ["an extra key", { status: 200, body: { access: true, classes: ["OPERATIONAL"], extra: 1 } }],
    ["an array body", { status: 200, body: [] }],
    ["not JSON", { status: 200, text: "<html>" }],
    ["201 with a valid body", { status: 201, body: { access: true, classes: ["OPERATIONAL"] } }],
    ["500", { status: 500, body: { error: "boom" } }],
    ["a network failure", "reject"],
  ];
  it.each(badAccess)("access answer %s leaves the portal closed", async (_label, reply) => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), access: () => reply });
    await gateIs(page, /No se pudo comprobar el acceso/);
    await pause(20);
    expect(page.section()).toBeNull();
    expect(page.count(TEAMS)).toBe(0);
  });

  it("a 401 from the access route is reported as a session the server did not accept", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), access: () => ({ status: 401, body: {} }) });
    await gateIs(page, /no aceptó tu sesión/);
    expect(page.count(TEAMS)).toBe(0);
  });

  it("an access request that never answers times out closed", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), access: () => "hang", holdTimers: true });
    await page.until(() => page.count(ACCESS) === 1, "the access request");
    await pause(5);
    page.fireHeldTimers();
    await gateIs(page, /No se pudo comprobar/);
    expect(page.count(TEAMS)).toBe(0);
  });

  it("loading, then empty", async () => {
    const answer = deferred<Reply>();
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), teams: () => answer.promise });
    await page.until(() => page.count(TEAMS) === 1, "the teams request");
    expect(page.status()).toBe("Cargando equipos…");
    expect(page.names()).toEqual([]);
    answer.resolve({ status: 200, body: { teams: [] } });
    await page.until(() => page.status() === "No hay equipos para mostrar.", "the empty state");
  });

  const badTeams: Array<[string, Reply]> = [
    ["{}", { status: 200, body: {} }],
    ["teams null", { status: 200, body: { teams: null } }],
    ["teams an object", { status: 200, body: { teams: {} } }],
    ["an entry without name", { status: 200, body: { teams: [{ teamId: "x" }] } }],
    ["a numeric name", { status: 200, body: { teams: [{ name: 7 }] } }],
    ["a blank name", { status: 200, body: { teams: [{ name: "  " }] } }],
    ["one good and one broken entry", { status: 200, body: { teams: [{ name: "Good" }, null] } }],
    ["not JSON", { status: 200, text: "oops" }],
    ["500", { status: 500, body: { error: "boom" } }],
    ["a network failure", "reject"],
  ];
  it.each(badTeams)("teams answer %s shows a safe error with no data", async (_label, reply) => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), teams: () => reply });
    await page.until(() => page.status() === "No se pudieron cargar los equipos.", "the error state");
    expect(page.names()).toEqual([]);
    expect(page.section()).not.toBeNull();
    expect(page.doc.querySelector("#btn-teams-refresh")!.getAttribute("aria-disabled")).toBeNull();
  });

  it("a later failure removes the names shown before, and the next success brings them back", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), teams: () => OK_TEAMS("Alpha FC") });
    await loaded(page);
    page.setTeams(() => ({ status: 503, body: {} }));
    page.click("#btn-teams-refresh");
    await page.until(() => /No se pudieron/.test(page.status()), "the error");
    expect(page.names()).toEqual([]);
    page.setTeams(() => OK_TEAMS("Gamma"));
    page.click("#btn-teams-refresh");
    await page.until(() => page.names().length === 1, "the names");
    expect(page.names()).toEqual(["Gamma"]);
  });

  it("a teams request that never answers times out with no data, and the button works again", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), teams: () => "hang", holdTimers: true });
    await page.until(() => page.count(TEAMS) === 1, "the teams request");
    await pause(5);
    page.fireHeldTimers();
    await page.until(() => /No se pudieron/.test(page.status()), "the timeout state");
    expect(page.names()).toEqual([]);
    page.setTeams(() => OK_TEAMS("Alpha FC"));
    page.click("#btn-teams-refresh");
    await page.until(() => page.names().length === 1, "the retry");
  });
});

describe("team names are text, never markup", () => {
  it("renders a hostile name literally: nothing is parsed and nothing runs", async () => {
    world.teams = [team("t-x", HOSTILE)];
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }) });
    await loaded(page);
    await pause(20);
    expect(page.names()).toEqual([HOSTILE]);
    expect(page.doc.querySelectorAll("#portal img, #portal script").length).toBe(0);
    expect(page.win.__xss).toBeUndefined();
  });

  it("the portal script uses no HTML-parsing sink and no browser storage", () => {
    expect(PORTAL_SOURCE).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|document\.cookie/);
  });
});

describe("sign-out and account change (Auth client is a double)", () => {
  it("signing out removes the section and data synchronously, before anything is looked up", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }) });
    await loaded(page);
    page.emit(null);
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
    await gateIs(page, /Inicia sesión/);
  });

  it("checking again on an account without a profile reloads the page, because the shared module keeps that lookup", async () => {
    const page = openPortal({ session: person("sin-perfil", { member: false }) });
    await gateIs(page, /no tiene un perfil/);
    expect(page.consoleErrors.join(" ")).not.toMatch(/navigation/i);
    page.click("#btn-gate-retry");
    // jsdom does not navigate; it reports that a navigation was requested
    expect(page.consoleErrors.join(" ")).toMatch(/Not implemented: navigation/i);
  });

  it("switching to a member without access clears at once and never shows the previous names again", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const dos = person("dos", { classes: [] });
    const page = openPortal({ session: uno });
    await loaded(page);
    page.emit(dos);
    expect(page.portalText()).toBe("");
    await gateIs(page, /no tiene acceso administrativo/);
    await pause(30);
    expect(page.portalText()).toBe("");
    expect(page.count(TEAMS)).toBe(1);
  });

  it("switching to another member with access reads again with that member's token", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const dos = person("dos", { classes: ["PRODUCT_GOVERNANCE"] });
    const page = openPortal({ session: uno });
    await loaded(page);
    page.emit(dos);
    expect(page.portalText()).toBe("");
    await loaded(page);
    await pause(30);
    expect(page.calls.filter((c) => c.url === ACCESS).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-dos"]);
    expect(page.calls.filter((c) => c.url === TEAMS).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-dos"]);
  });

  it("a late teams answer for the previous account is discarded", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const dos = person("dos", { classes: [] });
    const late = deferred<Reply>();
    const page = openPortal({ session: uno, teams: () => late.promise });
    await page.until(() => page.count(TEAMS) === 1, "uno's teams request");
    page.setTeams(undefined);
    page.emit(dos);
    late.resolve(OK_TEAMS("Secreto de uno"));
    await gateIs(page, /no tiene acceso administrativo/);
    await pause(30);
    expect(page.screenText()).not.toMatch(/Secreto de uno/);
  });

  it("a late access answer after signing out draws nothing", async () => {
    const late = deferred<Reply>();
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), access: () => late.promise });
    await page.until(() => page.count(ACCESS) === 1, "the access request");
    page.emit(null);
    late.resolve(OK_ACCESS);
    await gateIs(page, /Inicia sesión/);
    await pause(30);
    expect(page.section()).toBeNull();
    expect(page.count(TEAMS)).toBe(0);
  });

  it("a change made elsewhere and not yet announced still discards the answer", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const dos = person("dos", { classes: [] });
    const late = deferred<Reply>();
    const page = openPortal({ session: uno, teams: () => late.promise });
    await page.until(() => page.count(TEAMS) === 1, "uno's teams request");
    await pause(20); // the client's initial event has been delivered: the next change is not announced to anyone
    page.setSilently(dos); // the stored session changed, no event yet
    late.resolve(OK_TEAMS("Secreto de uno"));
    await gateIs(page, /no tiene acceso administrativo/);
    expect(page.screenText()).not.toMatch(/Secreto de uno/);
    expect(page.calls.filter((c) => c.url === ACCESS).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-dos"]);
  });

  it("a token refresh for the same person changes nothing", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const page = openPortal({ session: uno });
    await loaded(page);
    page.emit({ ...uno }, "TOKEN_REFRESHED");
    await pause(30);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
    expect(page.count(ACCESS)).toBe(1);
    expect(page.count(TEAMS)).toBe(1);
  });

  it("leaving the page clears it, and a page restored from the back/forward cache checks again", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }) });
    await loaded(page);
    page.win.dispatchEvent(new page.win.PageTransitionEvent("pagehide", { persisted: true }));
    expect(page.portalText()).toBe("");
    page.win.dispatchEvent(new page.win.PageTransitionEvent("pageshow", { persisted: true }));
    await loaded(page);
    expect(page.count(ACCESS)).toBe(2);
  });
});

describe("sign-out: one control, closed until the exit is confirmed (Auth client is a double)", () => {
  const staff = () => person("uno", { classes: ["OPERATIONAL"] });
  async function signedIn(options: Options = {}) {
    const page = openPortal({ session: staff(), ...options });
    await loaded(page);
    await pause(20); // the client's initial event has been delivered
    return page;
  }

  it("offers one control: the shared component's own Sign out link is not displayed", async () => {
    const page = await signedIn();
    await page.until(() => !!page.doc.querySelector("[data-urbano-signout]"), "the shared link in the DOM");
    expect(page.win.getComputedStyle(page.doc.querySelector("[data-urbano-signout]")!).display).toBe("none");
    const offered = Array.from(page.doc.querySelectorAll("a, button")).filter(
      (el) => /sign out|cerrar sesi/i.test(el.textContent ?? "") && !el.closest("[hidden]") && page.win.getComputedStyle(el).display !== "none"
    );
    expect(offered.map((el) => el.id)).toEqual(["btn-signout"]);
    const button = page.signOutButton();
    expect([button.tagName, button.type, button.disabled, button.getAttribute("tabindex")]).toEqual(["BUTTON", "button", false, null]);
  });

  it.each([
    ["no profile", { session: () => person("sin-perfil", { member: false }) }, /no tiene un perfil/],
    ["no access (403)", { session: () => person("nadie", { classes: [] }) }, /no tiene acceso administrativo/],
    ["session not accepted (401)", { access: { status: 401, body: {} } as Reply }, /no aceptó tu sesión/],
    ["access could not be checked", { access: { status: 500, body: {} } as Reply }, /No se pudo comprobar el acceso/],
    ["teams refused", { teams: { status: 403, body: {} } as Reply }, /ya no está disponible/],
  ] as Array<[string, { session?: () => Session; access?: Reply; teams?: Reply }, RegExp]>)(
    "is there on the %s notice and signs out from it",
    async (_label, scenario, notice) => {
      const page = openPortal({
        session: (scenario.session ?? staff)(),
        access: scenario.access ? () => scenario.access! : undefined,
        teams: scenario.teams ? () => scenario.teams! : undefined,
      });
      await gateIs(page, notice);
      await pause(20);
      pressSignOut(page);
      await gateIs(page, /Inicia sesión/);
      expect(page.signOutButton().hidden).toBe(true);
      expect(await page.token()).toBeNull();
    }
  );

  it("success: section and data go at the click, the exit is confirmed, the control leaves and focus lands on Sign in", async () => {
    const page = await signedIn();
    pressSignOut(page);
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
    await gateIs(page, /Inicia sesión/);
    expect(page.signOutButton().hidden).toBe(true);
    expect(page.doc.activeElement?.id).toBe("btn-signin");
    expect(await page.token()).toBeNull();
    await pause(30);
    expect(page.section()).toBeNull();
    expect(adminRequests(page)).toEqual([1, 1]);
  });

  it("after a confirmed exit, signing in again works, for the same account and for another one", async () => {
    const uno = staff();
    const dos = person("dos", { classes: ["PRODUCT_GOVERNANCE"] });
    const page = openPortal({ session: uno });
    await loaded(page);
    await pause(20);
    pressSignOut(page);
    await gateIs(page, /Inicia sesión/);
    page.emit(uno);
    await loaded(page);
    expect(page.signOutButton().textContent).toBe("Cerrar sesión");
    pressSignOut(page);
    await gateIs(page, /Inicia sesión/);
    page.emit(dos);
    await loaded(page);
    expect(page.calls.filter((c) => c.url === TEAMS).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-uno", "Bearer token-dos"]);
  });

  it("an error that keeps the session and announces nothing: closed at once, reported, retryable, focus kept", async () => {
    const page = await signedIn({ signOut: FAILED_SIGN_OUT });
    pressSignOut(page);
    // before Auth has answered anything
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
    expect(page.gate()).toBe("Cerrando sesión…");
    await unconfirmed(page);
    const button = page.signOutButton();
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("Reintentar cierre de sesión");
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(page.doc.activeElement).toBe(button);
    expect((page.doc.getElementById("btn-gate-retry")!.closest("[hidden]"))).not.toBeNull(); // no way back in is offered
    expect(await page.token()).toBe("token-uno");
    await pause(30);
    expect(page.section()).toBeNull();
    expect(page.signOutCalls()).toBe(1);
    expect(adminRequests(page)).toEqual([1, 1]);
  });

  it("no later notice about the same account reopens it, nor does coming back to the page", async () => {
    const uno = staff();
    const page = openPortal({ session: uno, signOut: FAILED_SIGN_OUT });
    await loaded(page);
    await pause(20);
    let notices = 0;
    page.win.__count = () => { notices += 1; };
    await page.win.eval("UrbanoAuth.onIdentityChange(() => window.__count())");
    pressSignOut(page);
    await unconfirmed(page);
    page.emit({ ...uno }, "TOKEN_REFRESHED");
    page.emit({ ...uno }, "SIGNED_IN");
    // a notice that really reaches the portal: the same account reported without, and then with, its profile
    const profile = world.members.get("auth-uno")!;
    world.members.delete("auth-uno");
    page.emit({ ...uno }, "SIGNED_IN");
    await page.until(() => notices === 1, "the first change notice");
    world.members.set("auth-uno", profile);
    page.emit({ ...uno }, "SIGNED_IN");
    await page.until(() => notices === 2, "the second change notice");
    page.win.dispatchEvent(new page.win.PageTransitionEvent("pagehide", { persisted: true }));
    page.win.dispatchEvent(new page.win.PageTransitionEvent("pageshow", { persisted: true }));
    await pause(40);
    expect(page.gate()).toBe("No se pudo confirmar el cierre de sesión");
    expect(page.section()).toBeNull();
    expect(page.signOutButton().textContent).toBe("Reintentar cierre de sesión");
    expect(adminRequests(page)).toEqual([1, 1]);
  });

  it("retrying after a failure signs out", async () => {
    const page = await signedIn({ signOut: FAILED_SIGN_OUT });
    pressSignOut(page);
    await unconfirmed(page);
    page.setSignOut(undefined);
    pressSignOut(page);
    expect(page.gate()).toBe("Cerrando sesión…");
    await gateIs(page, /Inicia sesión/);
    expect(page.signOutButton().hidden).toBe(true);
    expect(page.doc.activeElement?.id).toBe("btn-signin");
    expect(page.signOutCalls()).toBe(2);
    expect(await page.token()).toBeNull();
  });

  it("waiting: closed meanwhile, one attempt at a time, then reported; a late success is still recognised", async () => {
    const answer = deferred<{ error: unknown }>();
    const page = openPortal({ session: staff(), signOut: () => answer.promise, holdTimers: true });
    await loaded(page);
    await pause(20);
    pressSignOut(page);
    const button = page.signOutButton();
    await pause(20);
    expect(page.gate()).toBe("Cerrando sesión…");
    expect(page.section()).toBeNull();
    expect(button.textContent).toBe("Cerrando sesión…");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(page.doc.activeElement).toBe(button);
    button.click();
    await pause(5);
    expect(page.signOutCalls()).toBe(1);
    page.fireHeldTimers();
    await unconfirmed(page);
    expect(page.section()).toBeNull();
    expect(button.getAttribute("aria-disabled")).toBeNull();
    // Auth finally ends the session: it announces it, then answers
    page.emit(null);
    answer.resolve({ error: null });
    await gateIs(page, /Inicia sesión/);
    expect(button.hidden).toBe(true);
    expect(adminRequests(page)).toEqual([1, 1]);
  });

  it("a sign-out call that rejects is reported the same way", async () => {
    const page = await signedIn({ signOut: async () => { throw new TypeError("offline"); } });
    pressSignOut(page);
    await unconfirmed(page);
    expect(page.section()).toBeNull();
  });

  it("a session that only READS as gone, with nothing announced, is not reported as signed out", async () => {
    const uno = staff();
    const page = openPortal({ session: uno });
    await loaded(page);
    await pause(20);
    page.setSignOut(async () => { page.setUnreadable(true); return FAILED_SIGN_OUT(); });
    pressSignOut(page);
    await unconfirmed(page);
    await pause(30);
    expect(page.gate()).toBe("No se pudo confirmar el cierre de sesión");
    expect(page.signOutButton().hidden).toBe(false);
    page.setUnreadable(false); // the connection returns and the stored session is usable again
    page.emit({ ...uno }, "TOKEN_REFRESHED");
    await pause(30);
    expect(page.section()).toBeNull();
    expect(page.gate()).toBe("No se pudo confirmar el cierre de sesión");
    expect(adminRequests(page)).toEqual([1, 1]);
  });

  it("an identity read that fails after the attempt is reported as not confirmed", async () => {
    const page = await signedIn({ signOut: FAILED_SIGN_OUT });
    page.setMemberDown(true);
    pressSignOut(page);
    await unconfirmed(page);
    expect(page.section()).toBeNull();
    // coming back to the page while the identity still cannot be read keeps this notice, with no other way in
    page.win.dispatchEvent(new page.win.PageTransitionEvent("pagehide", { persisted: true }));
    page.win.dispatchEvent(new page.win.PageTransitionEvent("pageshow", { persisted: true }));
    await pause(40);
    expect(page.gate()).toBe("No se pudo confirmar el cierre de sesión");
    expect(page.doc.getElementById("btn-gate-retry")!.closest("[hidden]")).not.toBeNull();
  });

  it.each([["succeeds", undefined], ["fails", FAILED_SIGN_OUT]] as Array<[string, Options["signOut"]]>)(
    "a teams answer that arrives after the click is cancelled and never drawn (sign-out %s)",
    async (outcome, signOut) => {
      const late = deferred<Reply>();
      const page = openPortal({ session: staff(), teams: () => late.promise, signOut });
      await page.until(() => page.count(TEAMS) === 1, "the teams request");
      await pause(20);
      const request = page.calls.find((c) => c.url === TEAMS)!;
      expect(request.signal!.aborted).toBe(false);
      pressSignOut(page);
      expect(request.signal!.aborted).toBe(true);
      late.resolve(OK_TEAMS("Secreto de uno"));
      await (outcome === "succeeds" ? gateIs(page, /Inicia sesión/) : unconfirmed(page));
      await pause(30);
      expect(page.screenText()).not.toMatch(/Secreto de uno/);
      expect(page.section()).toBeNull();
    }
  );

  it("an access answer that arrives after the click opens nothing", async () => {
    const late = deferred<Reply>();
    const page = openPortal({ session: staff(), access: () => late.promise, signOut: FAILED_SIGN_OUT });
    await page.until(() => page.count(ACCESS) === 1, "the access request");
    await pause(20);
    pressSignOut(page);
    expect(page.calls.find((c) => c.url === ACCESS)!.signal!.aborted).toBe(true);
    late.resolve(OK_ACCESS);
    await unconfirmed(page);
    await pause(30);
    expect(page.section()).toBeNull();
    expect(page.count(TEAMS)).toBe(0);
  });

  it("while unconfirmed, another account signing in is served as itself", async () => {
    const dos = person("dos", { classes: [] });
    const page = await signedIn({ signOut: FAILED_SIGN_OUT });
    pressSignOut(page);
    await unconfirmed(page);
    page.emit(dos);
    await gateIs(page, /no tiene acceso administrativo/);
    expect(page.portalText()).toBe("");
    expect(page.signOutButton().textContent).toBe("Cerrar sesión");
    expect(page.calls.filter((c) => c.url === ACCESS).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-dos"]);
  });

  it("while unconfirmed, the session ending elsewhere is recognised", async () => {
    const page = await signedIn({ signOut: FAILED_SIGN_OUT });
    pressSignOut(page);
    await unconfirmed(page);
    page.emit(null);
    await gateIs(page, /Inicia sesión/);
    expect(page.signOutButton().hidden).toBe(true);
  });

  it("a real exit followed by a new sign-in of the same account, while the first call is still out, is a new session", async () => {
    const uno = staff();
    const answer = deferred<{ error: unknown }>();
    const page = openPortal({ session: uno, signOut: () => answer.promise });
    await loaded(page);
    await pause(20);
    pressSignOut(page);
    page.emit(null);
    page.emit(uno);
    await loaded(page);
    answer.resolve({ error: null });
    await pause(30);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
    expect(page.signOutButton().textContent).toBe("Cerrar sesión");
  });
});

describe("negative controls: removing a protection from a COPY of the portal makes its scenario fail", () => {
  function mutated(from: string, to: string): string {
    expect(PORTAL_SOURCE.split(from).length - 1, `anchor must exist exactly once: ${from.slice(0, 60)}`).toBe(1);
    return PORTAL_SOURCE.replace(from, to);
  }

  it("without the same-person check, an unannounced account change shows the previous names", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const dos = person("dos", { classes: [] });
    const late = deferred<Reply>();
    const source = mutated('if (state.status !== "authenticated" || state.authUserId !== userId) {', "if (false) {");
    const page = openPortal({ session: uno, teams: () => late.promise, portalSource: source });
    await page.until(() => page.count(TEAMS) === 1, "uno's teams request");
    await pause(20);
    page.setSilently(dos);
    late.resolve(OK_TEAMS("Secreto de uno"));
    await page.until(() => page.names().length === 1, "the leaked names");
    expect(page.names()).toEqual(["Secreto de uno"]);
  });

  it("without the synchronous clear, the previous names are still on screen right after the change", async () => {
    const source = mutated("close();\n    if (!leaving) {\n      account = userId;", "if (!leaving) {\n      account = userId;");
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), portalSource: source });
    await loaded(page);
    page.emit(null);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
  });

  it("without the closed-until-confirmed rule, a failed sign-out brings the section back", async () => {
    const source = mutated("if (!isGone(state)) return;", "");
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), signOut: FAILED_SIGN_OUT, portalSource: source });
    await loaded(page);
    await pause(20);
    pressSignOut(page);
    await loaded(page);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
  });

  it("without requiring the announcement, a session that only reads as gone is reported as signed out", async () => {
    const source = mutated('if (state.status === "unauthenticated") return leaving.announced;', 'if (state.status === "unauthenticated") return true;');
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), portalSource: source });
    await loaded(page);
    await pause(20);
    page.setSignOut(async () => { page.setUnreadable(true); return FAILED_SIGN_OUT(); });
    pressSignOut(page);
    await gateIs(page, /Inicia sesión/);
  });

  it("without the close at the click, the data is still on screen while Auth is asked", async () => {
    const source = mutated("close(); // the section, its data and its requests go before Auth is asked anything", "");
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), signOut: FAILED_SIGN_OUT, portalSource: source });
    await loaded(page);
    await pause(20);
    pressSignOut(page);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
  });

  it("without the style rule, the shared Sign out link is offered next to the portal's control", async () => {
    const rule = ".account [data-urbano-signout] { display: none !important; }";
    expect(PAGE_HTML.split(rule).length - 1).toBe(1);
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), pageHtml: PAGE_HTML.replace(rule, "") });
    await loaded(page);
    await page.until(() => !!page.doc.querySelector("[data-urbano-signout]"), "the shared link");
    expect(page.win.getComputedStyle(page.doc.querySelector("[data-urbano-signout]")!).display).not.toBe("none");
  });

  it("with a loose access reader, an empty class list opens the section", async () => {
    const source = mutated(" || classes.length === 0) return false;", ") return false;");
    const page = openPortal({ session: person("uno"), access: () => ({ status: 200, body: { access: true, classes: [] } }), teams: () => OK_TEAMS("X"), portalSource: source });
    await loaded(page);
    expect(page.section()).not.toBeNull();
  });

  it("with innerHTML, a hostile name is parsed into elements", async () => {
    const source = mutated('list.appendChild(node("li", name))', '{ const li = node("li"); li.innerHTML = name; list.appendChild(li); }');
    world.teams = [team("t-x", HOSTILE)];
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), portalSource: source });
    await loaded(page);
    expect(page.doc.querySelectorAll("#portal img").length).toBe(1);
  });

  it("without the 401/403 withdrawal, a refused read leaves the section up", async () => {
    const source = mutated("withdraw();\n        return;", "return;");
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), portalSource: source });
    await loaded(page);
    world.grants.set("member-uno", new Set());
    page.click("#btn-teams-refresh");
    await page.until(() => page.count(TEAMS) === 2, "the refused read");
    await pause(20);
    expect(page.section()).not.toBeNull();
  });
});
