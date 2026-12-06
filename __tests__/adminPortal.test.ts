import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

import { GET as portalGET, POST as portalPOST } from "../app/api/gaming/admin-portal/[...resource]/route";
import { GET as accessRoute } from "../app/api/gaming/predictions/admin/access/route";
import { GET as teamsRoute, POST as createTeamRoute } from "../app/api/gaming/predictions/admin/teams/route";
import { GET as playersRoute, POST as createPlayerRoute } from "../app/api/gaming/predictions/admin/teams/[teamId]/players/route";
import { GET as memberRoute } from "../app/api/gaming/member/route";
import { EFFECTIVE_FIXTURE_EXCLUSION } from "../lib/gaming/predictions/fixtureExclusionManifest";

/**
 * UG-ADMIN-001 — public/admin.html + public/adminPortal.js, run whole in jsdom with the REAL shared sign-in module
 * (public/urbanoAuth.js). No network, database or credentials.
 *
 * Two kinds of evidence, kept apart by name:
 *   - "real routes": the portal calls the real access, teams, players and member route handlers with the real server authority chain.
 *     Only the four classes that talk to Supabase are replaced by in-memory equivalents (the same cut as
 *     predictionsAdminAuthorityMatrix.test.ts). The predictions stand-in refuses what the tables refuse (a blank name, a player of a
 *     team that does not exist), and a handler that throws is answered as Next answers it: 500 with no body.
 *   - "doubles": an answer is scripted, for malformed, late, failed, lost and timed-out cases.
 * The Supabase Auth browser client is always a double; nothing here is evidence about the hosted Auth service.
 */

const world = vi.hoisted(() => ({
  tokens: new Map<string, string>(), // access token -> auth user id
  members: new Map<string, { gamingMemberId: string; displayName: string; authUserId: string }>(),
  grants: new Map<string, Set<string>>(), // gaming member id -> active classes
  teams: [] as Array<{ teamId: string; name: string; createdAt: string }>,
  players: [] as Array<{ playerId: string; teamId: string; name: string; active: boolean; createdAt: string }>,
  nextId: 0,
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
    async createTeam({ name }: { name: string }) {
      if (!name.trim()) throw new Error("teams_name_not_empty");
      const created = { teamId: `t-new-${++world.nextId}`, name, createdAt: "2026-12-01T00:00:00.000Z" };
      world.teams.push(created);
      return { ...created };
    }
    async listPlayersForTeam(teamId: string) {
      return world.players.filter((player) => player.teamId === teamId).map((player) => ({ ...player }));
    }
    async createPlayer({ teamId, name }: { teamId: string; name: string }) {
      if (!name.trim()) throw new Error("players_name_not_empty");
      if (!world.teams.some((team) => team.teamId === teamId)) throw new Error("players_team_id_fkey");
      const created = { playerId: `p-new-${++world.nextId}`, teamId, name, active: true, createdAt: "2026-12-01T00:00:00.000Z" };
      world.players.push(created);
      return { ...created };
    }
  },
}));

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE_HTML = read("public/admin.html");
const AUTH_SOURCE = read("public/urbanoAuth.js");
const PORTAL_SOURCE = read("public/adminPortal.js");

const ACCESS = "/api/gaming/admin-portal/access";
const TEAMS = "/api/gaming/admin-portal/score/teams";
const PLAYERS = (teamId: string) => `${TEAMS}/${teamId}/players`;
const PLAYERS_PATH = /^\/api\/gaming\/admin-portal\/score\/teams\/([^/]+)\/players$/;
const CLASSES = ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER", "PRODUCT_GOVERNANCE"];
const HOSTILE = '<img src=x onerror="window.__xss=(window.__xss||0)+1"><script>window.__xss=99</script>';

type Session = { access_token: string; user: { id: string; email: string } };
type Reply = { status: number; body?: unknown; text?: string } | "reject" | "hang";
type Responder = (token: string) => Reply | Promise<Reply>;
interface Call {
  url: string;
  method: string;
  cache: string | undefined;
  authorization: string | undefined;
  contentType: string | undefined;
  body: string | undefined;
  signal: AbortSignal | undefined;
}
// A scripted answer for one route. `real()` runs the real handler, so that a script can lose or delay what it did.
type Script = (token: string, real: () => Promise<Response>, url: string) => Reply | Response | Promise<Reply | Response>;

function person(name: string, options: { member?: boolean; classes?: string[]; authUserId?: string } = {}): Session {
  const authUserId = options.authUserId ?? `auth-${name}`;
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
  useOwnerBoundary?: boolean;
  access?: Responder;
  teams?: Responder;
  createTeam?: Script;
  players?: Script;
  createPlayer?: Script;
  rotateTokens?: boolean; // every read of the session returns a freshly issued token, as a refresh between two reads would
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
  const scripts: { createTeam?: Script; players?: Script; createPlayer?: Script } = {
    createTeam: options.createTeam,
    players: options.players,
    createPlayer: options.createPlayer,
  };
  let rotating = false;
  let rotations = 0;
  let heldSession: Promise<void> | null = null; // the next read of the session waits for it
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
        getSession: async () => {
          if (heldSession) {
            const gate = heldSession;
            heldSession = null;
            await gate;
          }
          if (unreadable) return { data: { session: null }, error: { name: "AuthRetryableFetchError" } };
          if (rotating && session) {
            const next = `${session.access_token}~${++rotations}`;
            world.tokens.set(next, session.user.id);
            return { data: { session: { ...session, access_token: next } }, error: null };
          }
          return { data: { session }, error: null };
        },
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
        const call: Call = {
          url: String(url),
          method: (init.method || "GET").toUpperCase(),
          cache: init.cache,
          authorization: headers.Authorization,
          contentType: headers["Content-Type"],
          body: init.body,
          signal: init.signal,
        };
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
          const request = () => new Request("http://localhost" + call.url, { method: call.method, headers, body: call.body });
          // Next answers a handler that throws with an empty 500.
          const handled = async (run: () => Promise<Response>) => run().catch(() => new Response(null, { status: 500 }));
          const scripted = async (script: Script | undefined, run: () => Promise<Response>) => {
            if (!script) return handled(run);
            const reply = await script(token, () => handled(run), call.url);
            return reply instanceof Response ? reply : respond(reply);
          };
          if (call.url === "/api/gaming/member") return memberDown ? respond("reject") : memberRoute(request());
          if (options.useOwnerBoundary && call.url.startsWith("/api/gaming/admin-portal/")) {
            const resource = call.url.split("/").slice(4).map(decodeURIComponent);
            const handler = call.method === "POST" ? portalPOST : portalGET;
            return handled(() => handler(request(), { params: { resource } }));
          }
          if (call.url === ACCESS) return access ? respond(await access(token)) : accessRoute(request());
          if (call.url === TEAMS && call.method === "POST") return scripted(scripts.createTeam, () => createTeamRoute(request()));
          if (call.url === TEAMS) return teams ? respond(await teams(token)) : teamsRoute(request());
          const roster = PLAYERS_PATH.exec(call.url);
          if (roster) {
            const context = { params: { teamId: decodeURIComponent(roster[1]) } };
            return call.method === "POST"
              ? scripted(scripts.createPlayer, () => createPlayerRoute(request(), context))
              : scripted(scripts.players, () => playersRoute(request(), context));
          }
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
  const of = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);
  const text = (selector: string) => doc.querySelector(selector)?.textContent ?? "";
  const field = (id: string) => doc.getElementById(id) as HTMLInputElement;
  const control = (id: string) => doc.getElementById(id) as HTMLButtonElement;
  const blocked = (id: string) => control(id).getAttribute("aria-disabled") === "true";
  const type = (id: string, value: string) => {
    field(id).value = value;
    field(id).dispatchEvent(new (dom.window as any).Event("input", { bubbles: true }));
  };
  const addTeam = (name: string) => { type("team-name", name); control("btn-team-create").click(); };
  const addPlayer = (name: string) => { type("player-name", name); control("btn-player-add").click(); };
  const teamButton = (name: string) =>
    Array.from(doc.querySelectorAll<HTMLButtonElement>("#teams-list button")).find((button) => button.textContent === name)!;
  const rosterNames = () => Array.from(doc.querySelectorAll("#roster-list li")).map((item) => item.textContent ?? "");
  const forms = () => doc.querySelectorAll("#portal form, #portal input").length;
  const said = (prefix: "teams" | "roster") => text(`#${prefix}-write-status`);

  return {
    win, doc, calls, otp, storageWrites, consoleErrors, until, gate, section, names, status, portalText, screenText, count, click, emit,
    of, text, field, control, blocked, type, addTeam, addPlayer, teamButton, rosterNames, forms, said,
    setScript: (name: keyof typeof scripts, next: Script | undefined) => { scripts[name] = next; },
    setRotating: (next: boolean) => { rotating = next; },
    holdNextSession: () => {
      let release!: () => void;
      heldSession = new Promise<void>((resolve) => { release = resolve; });
      return release;
    },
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
  world.players = [];
  world.nextId = 0;
});
afterEach(() => {
  while (openPages.length) openPages.pop()!.window.close();
  vi.unstubAllEnvs();
});

describe("single-account Admin Portal boundary", () => {
  const ownerAuthId = "9ccb6e86-af8f-49e4-a089-277036101683";
  const otherAuthId = "76430950-dac4-473a-a6ab-de5d1a5425f0";

  function callPortal(method: "GET" | "POST", url: string, session?: Session) {
    const request = new Request("http://localhost" + url, {
      method,
      headers: session ? { Authorization: "Bearer " + session.access_token } : {},
      body: method === "POST" ? JSON.stringify({ name: "New entry" }) : undefined,
    });
    const handler = method === "GET" ? portalGET : portalPOST;
    return handler(request, { params: { resource: url.split("/").slice(4) } });
  }

  it("admits only the configured verified account even when a different member has all existing Score roles", async () => {
    vi.stubEnv("GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID", ownerAuthId);
    const owner = person("owner", { authUserId: ownerAuthId, classes: ["OPERATIONAL"] });
    const other = person("other", { authUserId: otherAuthId, classes: CLASSES });

    const otherPage = openPortal({ session: other, useOwnerBoundary: true });
    await gateIs(otherPage, /no tiene acceso administrativo/);
    expect(otherPage.section()).toBeNull();
    expect(otherPage.count(TEAMS)).toBe(0);

    const ownerPage = openPortal({ session: owner, useOwnerBoundary: true });
    await ownerPage.until(() => ownerPage.doc.querySelector("#teams-list button") !== null, "the owner's teams");
    expect(ownerPage.section()).not.toBeNull();
    expect(ownerPage.doc.getElementById("btn-team-create")).not.toBeNull();
  });

  it("checks the owner on every operation and keeps native Score permissions intact", async () => {
    vi.stubEnv("GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID", ownerAuthId);
    const owner = person("owner", { authUserId: ownerAuthId, classes: ["OPERATIONAL"] });
    const other = person("other", { authUserId: otherAuthId, classes: ["OPERATIONAL"] });
    const operations: Array<["GET" | "POST", string]> = [
      ["GET", ACCESS],
      ["GET", TEAMS],
      ["POST", TEAMS],
      ["GET", PLAYERS("t-1")],
      ["POST", PLAYERS("t-1")],
    ];

    for (const [method, url] of operations) {
      const guest = await callPortal(method, url);
      const denied = await callPortal(method, url, other);
      expect(guest.status).toBe(401);
      expect(denied.status).toBe(403);
      expect(denied.headers.get("cache-control")).toBe("no-store");
    }
    expect(world.teams).toHaveLength(2);
    expect(world.players).toHaveLength(0);

    for (const [method, url] of operations) {
      const allowed = await callPortal(method, url, owner);
      expect(allowed.status).toBe(method === "POST" ? 201 : 200);
      expect(allowed.headers.get("cache-control")).toBe("no-store");
    }
    expect(world.teams).toHaveLength(3);
    expect(world.players).toHaveLength(1);

    const native = await teamsRoute(new Request("http://localhost/api/gaming/predictions/admin/teams", {
      headers: { Authorization: "Bearer " + other.access_token },
    }));
    expect(native.status).toBe(200);

    world.grants.set("member-owner", new Set(["PRODUCT_GOVERNANCE"]));
    expect((await callPortal("GET", TEAMS, owner)).status).toBe(200);
    expect((await callPortal("POST", TEAMS, owner)).status).toBe(403);
    expect((await callPortal("POST", PLAYERS("t-1"), owner)).status).toBe(403);
    expect(world.teams).toHaveLength(3);
    expect(world.players).toHaveLength(1);
  });

  it.each([undefined, "unknown-account"])("keeps the portal closed with invalid owner configuration %s", async (value) => {
    const setting = "GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID";
    vi.stubEnv(setting, value ?? "");
    if (value === undefined) delete process.env[setting];
    const owner = person("owner", { authUserId: ownerAuthId, classes: ["OPERATIONAL"] });
    const denied = await callPortal("GET", ACCESS, owner);
    expect(denied.status).toBe(503);
    expect(denied.headers.get("cache-control")).toBe("no-store");
  });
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
    ["a numeric name", { status: 200, body: { teams: [{ teamId: "x", name: 7 }] } }],
    ["a blank name", { status: 200, body: { teams: [{ teamId: "x", name: "  " }] } }],
    ["one good and one broken entry", { status: 200, body: { teams: [{ teamId: "x", name: "Good" }, null] } }],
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

// ---- writes ----------------------------------------------------------------------------------------------------------------------

const player = (playerId: string, teamId: string, name: string, active = true) => ({ playerId, teamId, name, active, createdAt: "2026-11-01T00:00:00.000Z" });
const operator = () => person("op", { classes: ["OPERATIONAL"] });
const LOST_AFTER_SAVING: Script = async (_token, real): Promise<Reply> => { await real(); return "reject"; };
const FAILED_BEFORE_SAVING: Script = () => ({ status: 500, text: "" });
const named = (list: Array<{ name: string }>, name: string) => list.filter((entry) => entry.name === name).length;
const methods = (page: Portal, url: string) => page.calls.filter((c) => c.url === url).map((c) => c.method);
// The server answers 500 now and saves later, when the test says so (through the real handler): "saved after the consultation".
function savedLater() {
  let commit: () => Promise<Response> = async () => { throw new Error("nothing was sent"); };
  const script: Script = (_token, real) => { commit = real; return { status: 500, text: "" }; };
  return { script, commit: () => commit() };
}
// What the portal says when it read the listing and the record is not there: when, how many, what that does not prove, what to do.
const NOT_FOUND = (name: string, count: string, refresh = "equipos") =>
  new RegExp(
    `^«${name}» sigue sin confirmar\\. A las \\d\\d:\\d\\d:\\d\\d se leyó el listado \\(${count}\\) y no aparece como nuevo\\. ` +
      `Eso no prueba que no se guardó: puede terminar de guardarse después\\. ` +
      `No se puede repetir desde esta vista; usa «Actualizar ${refresh}» para volver a comprobar\\. ` +
      `Recargar la página olvida este envío y este bloqueo\\.$`
  );
// What the portal says when a later reading shows a name that was in doubt.
const SETTLED = (name: string) =>
  new RegExp(`^A las \\d\\d:\\d\\d:\\d\\d el listado ya muestra «${name}» \\(no figuraba antes\\): no hace falta repetirlo\\.$`);
const clockNow = () => {
  const now = new Date();
  return [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
};
const submitAgain = (page: Portal, button = "btn-team-create", form = "#teams-box form") => {
  page.control(button).click();
  (page.doc.querySelector(form) as HTMLFormElement).requestSubmit();
};

const teamsReady = (page: Portal) => page.until(() => !!page.section() && !/Cargando/.test(page.status()) && !page.blocked("btn-teams-refresh"), "the teams");
const rosterReady = (page: Portal) =>
  page.until(() => !!page.doc.getElementById("roster-status")?.textContent && !/Cargando/.test(page.text("#roster-status")) && !page.blocked("btn-roster-refresh"), "the roster");
const saying = (page: Portal, prefix: "teams" | "roster", message: RegExp) => page.until(() => message.test(page.said(prefix)), `${prefix} saying ${message}`);
const idle = (page: Portal) => page.until(() => !page.field("team-name").readOnly && !page.blocked("btn-teams-refresh"), "no write in progress");

async function openedBy(session: Session, options: Options = {}) {
  const page = openPortal({ session, ...options });
  await teamsReady(page);
  await pause(20); // the client's initial event has been delivered
  return page;
}
async function openRoster(page: Portal, name = "Alpha FC") {
  page.teamButton(name).click();
  await rosterReady(page);
}

describe("URBANO Score writes — real routes, in-memory repositories", () => {
  it("an OPERATIONAL member creates a team: one POST with the trimmed name, then the listing shows it", async () => {
    const page = await openedBy(operator());
    expect(page.text("#score-mode")).toBe("Puedes consultar, crear equipos y agregar jugadores.");
    page.addTeam("  Gamma United  ");
    await saying(page, "teams", /creado/);
    await idle(page);
    expect(page.said("teams")).toBe("Equipo «Gamma United» creado.");
    expect(page.names()).toEqual(["Alpha FC", "Beta FC", "Gamma United"]);
    expect(named(world.teams, "Gamma United")).toBe(1);
    expect(methods(page, TEAMS)).toEqual(["GET", "POST", "GET"]);
    expect(page.of("POST", TEAMS)[0]).toMatchObject({
      authorization: "Bearer token-op",
      cache: "no-store",
      contentType: "application/json",
      body: JSON.stringify({ name: "Gamma United" }),
    });
    expect(page.field("team-name").value).toBe("");
  });

  it("selecting a team shows its roster, and adding a player sends it to that team", async () => {
    world.players = [player("p-1", "t-1", "Ana Pérez"), player("p-2", "t-1", "Retirado", false), player("p-3", "t-2", "De Beta")];
    const page = await openedBy(operator());
    await openRoster(page);
    expect(page.text("#roster-title")).toBe("Plantilla de Alpha FC");
    expect(page.teamButton("Alpha FC").getAttribute("aria-current")).toBe("true");
    expect(page.teamButton("Beta FC").getAttribute("aria-current")).toBeNull();
    expect(page.doc.activeElement?.id).toBe("roster-title"); // the roster sits below the whole team list on a phone
    expect(page.rosterNames()).toEqual(["Ana Pérez", "Retirado (inactivo)"]);
    page.addPlayer("Luis Gómez");
    await saying(page, "roster", /agregado/);
    await idle(page);
    expect(page.rosterNames()).toEqual(["Ana Pérez", "Retirado (inactivo)", "Luis Gómez"]);
    expect(page.of("POST", PLAYERS("t-1")).map((c) => c.body)).toEqual([JSON.stringify({ name: "Luis Gómez" })]);
    expect(world.players.filter((p) => p.name === "Luis Gómez").map((p) => p.teamId)).toEqual(["t-1"]);
  });

  it("the forms submit with Enter as with the button", async () => {
    const page = await openedBy(operator());
    page.type("team-name", "Con Enter");
    (page.doc.querySelector("#teams-box form") as HTMLFormElement).requestSubmit();
    await saying(page, "teams", /creado/);
    expect(named(world.teams, "Con Enter")).toBe(1);
    expect(page.consoleErrors.join(" ")).not.toMatch(/navigation|submit/i);
  });

  it.each(["CONSEQUENTIAL_FINALIZER", "PRODUCT_GOVERNANCE"])(
    "a member holding only %s reads teams and rosters, has no write control, and the server refuses a forced write",
    async (authorityClass) => {
      world.players = [player("p-1", "t-1", "Ana Pérez")];
      const page = await openedBy(person("lector", { classes: [authorityClass] }));
      await openRoster(page);
      expect(page.text("#score-mode")).toBe("Consulta de solo lectura.");
      expect(page.rosterNames()).toEqual(["Ana Pérez"]);
      expect(page.forms()).toBe(0);
      const forced = (url: string) =>
        new Request("http://localhost" + url, { method: "POST", headers: { Authorization: "Bearer token-lector" }, body: JSON.stringify({ name: "Forzado" }) });
      expect((await createTeamRoute(forced(TEAMS))).status).toBe(403);
      expect((await createPlayerRoute(forced(PLAYERS("t-1")), { params: { teamId: "t-1" } })).status).toBe(403);
      expect(named(world.teams, "Forzado") + named(world.players, "Forzado")).toBe(0);
      expect(page.calls.filter((c) => c.method !== "GET")).toEqual([]);
    }
  );

  it("a blank name is refused here: nothing is sent, the field is marked, and typing clears the mark", async () => {
    const page = await openedBy(operator());
    page.addTeam("   ");
    expect(page.said("teams")).toBe("Escribe un nombre.");
    expect(page.field("team-name").getAttribute("aria-invalid")).toBe("true");
    expect(page.doc.activeElement?.id).toBe("team-name");
    await pause(20);
    expect(page.of("POST", TEAMS)).toEqual([]);
    page.type("team-name", "D");
    expect(page.field("team-name").getAttribute("aria-invalid")).toBeNull();
    expect(page.said("teams")).toBe("");
  });

  it("a failed teams read keeps the form from writing and says what unlocks it", async () => {
    const page = openPortal({ session: operator(), teams: () => ({ status: 503, body: {} }) });
    await page.until(() => /No se pudieron/.test(page.status()), "the failed read");
    page.addTeam("Gamma");
    expect(page.blocked("btn-team-create")).toBe(true);
    expect(page.said("teams")).toBe("Primero hay que cargar el listado: usa «Actualizar equipos».");
    await pause(20);
    expect(page.of("POST", TEAMS)).toEqual([]);
  });

  it("a team that is no longer listed loses its roster", async () => {
    const page = await openedBy(operator());
    await openRoster(page);
    world.teams = [team("t-2", "Beta FC")];
    page.click("#btn-teams-refresh");
    await page.until(() => (page.doc.getElementById("roster-box") as HTMLElement).hidden, "the roster to close");
    expect(page.names()).toEqual(["Beta FC"]);
  });
});

describe("a withdrawn permission or a rejected session closes the actions — real routes", () => {
  const both = () => person("op", { classes: ["OPERATIONAL", "PRODUCT_GOVERNANCE"] });
  const downgrade = () => world.grants.set("member-op", new Set(["PRODUCT_GOVERNANCE"]));

  it("OPERATIONAL withdrawn: the next create is refused, the forms go, the reason stays, reading stays and nothing is retried", async () => {
    const page = await openedBy(both());
    await openRoster(page);
    downgrade();
    page.addTeam("Delta");
    await page.until(() => page.count(ACCESS) === 2 && page.forms() === 0, "the forms to go");
    await pause(30);
    expect(page.section()).not.toBeNull();
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
    expect(page.text("#score-mode")).toBe("Consulta de solo lectura.");
    expect(page.text("#score-notice")).toMatch(/rechazó la escritura/);
    expect(page.said("teams")).toBe("«Delta» no se guardó.");
    expect(page.doc.activeElement?.id).toBe("score-notice");
    expect(named(world.teams, "Delta")).toBe(0);
    expect(page.of("POST", TEAMS).length).toBe(1);
    expect(page.screenText()).not.toMatch(/OPERATIONAL|PRODUCT_GOVERNANCE/);
  });

  it("the same for a player", async () => {
    const page = await openedBy(both());
    await openRoster(page);
    downgrade();
    page.addPlayer("Nadie");
    await page.until(() => page.count(ACCESS) === 2 && page.forms() === 0, "the forms to go");
    expect(page.said("roster")).toBe("«Nadie» no se guardó.");
    expect(world.players).toEqual([]);
  });

  it("every class withdrawn: the refused write is followed by a refused access check, and the section goes", async () => {
    const page = await openedBy(operator());
    world.grants.set("member-op", new Set());
    page.addTeam("Delta");
    await gateIs(page, /ya no está disponible/);
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
    expect(named(world.teams, "Delta")).toBe(0);
  });

  it("a session the server no longer accepts: the write closes the portal and says so, with nothing saved", async () => {
    const page = await openedBy(operator());
    world.tokens.delete("token-op");
    page.addTeam("Delta");
    await gateIs(page, /no aceptó tu sesión/);
    expect(page.text("#gate-detail")).toBe("«Delta» no se guardó. Cierra sesión y vuelve a entrar.");
    expect(page.portalText()).toBe("");
    expect(page.doc.activeElement?.id).toBe("gate-title");
    expect(named(world.teams, "Delta")).toBe(0);
    await pause(30);
    expect(page.of("POST", TEAMS).length).toBe(1);
  });

  it("«Actualizar» also asks what is still allowed: the forms go without any write, and a new grant brings them back", async () => {
    const page = await openedBy(both());
    await openRoster(page);
    downgrade();
    page.click("#btn-teams-refresh");
    await page.until(() => page.forms() === 0, "the forms to go");
    expect(page.text("#score-notice")).toBe("Tu cuenta ya no puede crear equipos ni agregar jugadores.");
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
    world.grants.set("member-op", new Set(["OPERATIONAL"]));
    page.click("#btn-roster-refresh");
    await page.until(() => page.forms() === 4, "the two forms back");
    expect(page.text("#score-notice")).toBe("");
    expect(page.of("POST", TEAMS)).toEqual([]);
  });

  it("a permission that cannot be read again closes the writes, not the reading", async () => {
    const page = await openedBy(operator());
    page.setAccess(() => ({ status: 500, body: {} }));
    page.click("#btn-teams-refresh");
    await page.until(() => page.forms() === 0, "the forms to go");
    expect(page.text("#score-notice")).toMatch(/No se pudo comprobar el permiso de escritura/);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
  });

  it.each([401, 403])("a roster read refused with %s closes the section", async (status) => {
    const page = await openedBy(operator(), { players: () => ({ status, body: {} }) });
    page.teamButton("Alpha FC").click();
    await gateIs(page, /ya no está disponible/);
    expect(page.portalText()).toBe("");
  });
});

describe("double submit: one write, whatever is pressed", () => {
  it("while a create is out, more clicks and Enter send nothing and nothing else can start", async () => {
    const held = deferred<void>();
    const page = await openedBy(operator(), { createTeam: async (_t, real) => { await held.promise; return real(); } });
    page.addTeam("Delta");
    page.control("btn-team-create").click();
    (page.doc.querySelector("#teams-box form") as HTMLFormElement).requestSubmit();
    await page.until(() => page.of("POST", TEAMS).length === 1, "the POST");
    page.control("btn-team-create").click();
    page.click("#btn-teams-refresh");
    page.teamButton("Alpha FC").click();
    await pause(20);
    expect(page.of("POST", TEAMS).length).toBe(1);
    expect(page.of("GET", TEAMS).length).toBe(1);
    expect(page.of("GET", PLAYERS("t-1"))).toEqual([]);
    expect(page.blocked("btn-team-create")).toBe(true);
    expect(page.blocked("btn-teams-refresh")).toBe(true);
    expect(page.teamButton("Alpha FC").getAttribute("aria-disabled")).toBe("true");
    expect(page.field("team-name").readOnly).toBe(true);
    expect(page.said("teams")).toBe("Enviando «Delta»…");
    held.resolve();
    await saying(page, "teams", /creado/);
    await idle(page);
    page.control("btn-team-create").click(); // the field is empty now
    await pause(20);
    expect(page.of("POST", TEAMS).length).toBe(1);
    expect(named(world.teams, "Delta")).toBe(1);
  });

  it("a player write blocks the team form too", async () => {
    const held = deferred<void>();
    const page = await openedBy(operator(), { createPlayer: async (_t, real) => { await held.promise; return real(); } });
    await openRoster(page);
    page.addPlayer("Luis");
    page.control("btn-player-add").click();
    page.addTeam("Delta");
    await page.until(() => page.of("POST", PLAYERS("t-1")).length === 1, "the POST");
    await pause(20);
    expect(page.of("POST", TEAMS)).toEqual([]);
    expect(page.of("POST", PLAYERS("t-1")).length).toBe(1);
    held.resolve();
    await saying(page, "roster", /agregado/);
    expect(named(world.players, "Luis")).toBe(1);
  });
});

describe("an answer that does not say whether it was saved: it stays unconfirmed in that view and is only looked for", () => {
  it("saved but the answer was lost: the listing shows it and nothing is left unconfirmed", async () => {
    const page = await openedBy(operator(), { createTeam: LOST_AFTER_SAVING });
    page.addTeam("Delta");
    await saying(page, "teams", /ya muestra/);
    await idle(page);
    expect(page.said("teams")).toMatch(SETTLED("Delta"));
    expect(methods(page, TEAMS)).toEqual(["GET", "POST", "GET"]);
    expect(page.blocked("btn-team-create")).toBe(false);
    expect(page.field("team-name").value).toBe("");
    expect(named(world.teams, "Delta")).toBe(1);
  });

  it("not found yet: it says what was verified and what was not, stays unconfirmed, and the same operation cannot be sent again from here", async () => {
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING });
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    expect(page.said("teams")).toMatch(NOT_FOUND("Delta", "2 equipos"));
    expect(page.field("team-name").value).toBe("Delta");
    expect(page.blocked("btn-team-create")).toBe(true);
    expect(page.control("btn-team-create").textContent).toBe("Crear equipo");
    expect(page.doc.body.textContent).not.toMatch(/Repetir envío/);
    expect(page.control("btn-team-create").getAttribute("aria-describedby")).toBe("teams-write-status"); // the reason is read with the button
    submitAgain(page);
    await pause(30);
    expect(page.of("POST", TEAMS).length).toBe(1);
    expect(methods(page, TEAMS)).toEqual(["GET", "POST", "GET"]); // not even another read: it only says so
    expect(page.said("teams")).toMatch(/^No se envió «Delta»\. «Delta» sigue sin confirmar/);
    expect(named(world.teams, "Delta")).toBe(0);
  });

  it("saved only after the consultation: still blocked until the listing is read again, then settled, with a single POST", async () => {
    const later = savedLater();
    const page = await openedBy(operator(), { createTeam: later.script });
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    expect(page.said("teams")).toMatch(NOT_FOUND("Delta", "2 equipos"));
    expect(named(world.teams, "Delta")).toBe(0);
    await later.commit(); // the first send is saved now, after the listing was read
    expect(named(world.teams, "Delta")).toBe(1);
    submitAgain(page); // the portal has not looked again, so it still does not know: nothing leaves
    await pause(30);
    expect(page.of("POST", TEAMS).length).toBe(1);
    expect(page.names()).toEqual(["Alpha FC", "Beta FC"]);
    page.click("#btn-teams-refresh");
    await saying(page, "teams", /el listado ya muestra «Delta»/);
    await idle(page);
    expect(page.said("teams")).toMatch(SETTLED("Delta"));
    expect(page.names()).toEqual(["Alpha FC", "Beta FC", "Delta"]);
    expect(page.field("team-name").value).toBe("");
    expect(page.of("POST", TEAMS).length).toBe(1);
    expect(named(world.teams, "Delta")).toBe(1);
  });

  it("the listing cannot be consulted either: nothing is verified, and the same name stays blocked even after it is read", async () => {
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING });
    page.setTeams(() => ({ status: 503, body: {} }));
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar y no se pudo consultar el listado, así que no hay nada verificado\. No se puede repetir desde esta vista; usa «Actualizar equipos» para volver a comprobar\./);
    await idle(page);
    expect(page.blocked("btn-team-create")).toBe(true);
    submitAgain(page);
    await pause(20);
    expect(page.of("POST", TEAMS).length).toBe(1);
    page.setTeams(undefined);
    page.click("#btn-teams-refresh");
    await saying(page, "teams", NOT_FOUND("Delta", "2 equipos"));
    expect(page.blocked("btn-team-create")).toBe(true); // it is the same operation that is still typed
    submitAgain(page);
    await pause(20);
    expect(page.of("POST", TEAMS).length).toBe(1);
  });

  it("the time it reports is the time of the reading", async () => {
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING });
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    await pause(1100); // the first reading is now clearly in the past
    const before = clockNow();
    page.click("#btn-teams-refresh");
    await saying(page, "teams", NOT_FOUND("Delta", "2 equipos"));
    await idle(page);
    const shown = /A las (\d\d:\d\d:\d\d)/.exec(page.said("teams"))![1];
    const after = clockNow();
    expect(before <= shown && shown <= after).toBe(true);
  });

  it("while the listing is being read again it says so, and does not claim that nothing could be read", async () => {
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING });
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    const read = deferred<Reply>();
    page.setTeams(() => read.promise);
    page.click("#btn-teams-refresh");
    await saying(page, "teams", /^«Delta» sigue sin confirmar\. Consultando el listado…$/);
    read.resolve({ status: 200, body: { teams: world.teams } });
    await saying(page, "teams", NOT_FOUND("Delta", "2 equipos"));
  });

  const unknown: Array<[string, Reply]> = [
    ["a network failure", "reject"],
    ["no answer in time", "hang"],
    ["a 500", { status: 500, body: { error: "boom" } }],
    ["a gateway page", { status: 502, text: "<html>" }],
    ["a 200", { status: 200, body: { team: { teamId: "x", name: "Delta" } } }],
    ["a 201 without the record", { status: 201, body: {} }],
    ["a 201 with a broken record", { status: 201, body: { team: { name: "Delta" } } }],
    ["a 201 that is not JSON", { status: 201, text: "ok" }],
    ["a 404", { status: 404, body: {} }],
    ["a 409", { status: 409, body: {} }],
  ];
  it.each(unknown)("%s counts as unknown: unconfirmed and blocked", async (_label, reply) => {
    const page = await openedBy(operator(), { createTeam: () => reply, holdTimers: reply === "hang" });
    page.addTeam("Delta");
    if (reply === "hang") {
      await page.until(() => page.of("POST", TEAMS).length === 1, "the POST");
      await pause(5);
      page.fireHeldTimers();
    }
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    expect(methods(page, TEAMS)).toEqual(["GET", "POST", "GET"]);
    expect(page.blocked("btn-team-create")).toBe(true);
    submitAgain(page);
    expect(page.said("teams")).toMatch(/^No se envió «Delta»\. «Delta» sigue sin confirmar/); // refused on the spot, not merely late
    expect(page.field("team-name").readOnly).toBe(false);
    await pause(20);
    expect(page.of("POST", TEAMS).length).toBe(1);
  });

  it("an entry that already had that name does not count as the one just sent", async () => {
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING });
    page.addTeam("Alpha FC");
    await saying(page, "teams", /sigue sin confirmar/);
    expect(page.said("teams")).toMatch(/Ya había otro «Alpha FC» antes del envío y no cuenta\./);
    expect(page.blocked("btn-team-create")).toBe(true);
  });

  it("another name is another operation: it can be sent while one is unconfirmed, and the unconfirmed one stays blocked", async () => {
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING });
    page.addTeam("Delta");
    await saying(page, "teams", /«Delta» sigue sin confirmar/);
    await idle(page);
    page.setScript("createTeam", undefined);
    page.type("team-name", "Epsilon");
    expect(page.blocked("btn-team-create")).toBe(false);
    page.click("#btn-team-create");
    await saying(page, "teams", /^Equipo «Epsilon» creado\./);
    await idle(page);
    expect(page.said("teams")).toMatch(/^Equipo «Epsilon» creado\. «Delta» sigue sin confirmar\./);
    expect(page.of("POST", TEAMS).length).toBe(2);
    expect(named(world.teams, "Epsilon")).toBe(1);
    page.type("team-name", "Delta");
    expect(page.blocked("btn-team-create")).toBe(true);
  });

  it("a player saved but unanswered is found in the roster", async () => {
    const page = await openedBy(operator(), { createPlayer: LOST_AFTER_SAVING });
    await openRoster(page);
    page.addPlayer("Luis");
    await saying(page, "roster", /ya muestra «Luis»/);
    expect(page.rosterNames()).toEqual(["Luis"]);
    expect(methods(page, PLAYERS("t-1"))).toEqual(["GET", "POST", "GET"]);
  });

  it("a player saved only after the consultation is blocked until the roster is read again, with a single POST", async () => {
    const later = savedLater();
    const page = await openedBy(operator(), { createPlayer: later.script });
    await openRoster(page);
    page.addPlayer("Luis");
    await saying(page, "roster", /sigue sin confirmar/);
    await idle(page);
    expect(page.said("roster")).toMatch(NOT_FOUND("Luis", "0 jugadores", "plantilla"));
    await later.commit();
    submitAgain(page, "btn-player-add", "#roster-box form");
    await pause(30);
    expect(page.of("POST", PLAYERS("t-1")).length).toBe(1);
    page.click("#btn-roster-refresh");
    await saying(page, "roster", /el listado ya muestra «Luis»/);
    expect(page.rosterNames()).toEqual(["Luis"]);
    expect(page.of("POST", PLAYERS("t-1")).length).toBe(1);
  });

  it("an unconfirmed player stays with its team: another roster is unaffected, and the block is still there on return", async () => {
    const page = await openedBy(operator(), { createPlayer: FAILED_BEFORE_SAVING });
    await openRoster(page);
    page.setScript("players", () => "reject");
    page.addPlayer("Luis");
    await saying(page, "roster", /«Luis» sigue sin confirmar y no se pudo consultar el listado, así que no hay nada verificado\. No se puede repetir desde esta vista; usa «Actualizar plantilla»/);
    await idle(page);
    page.setScript("players", undefined);
    await openRoster(page, "Beta FC");
    expect(page.said("roster")).toBe("");
    expect(page.field("player-name").value).toBe("");
    expect(page.blocked("btn-player-add")).toBe(false);
    await openRoster(page, "Alpha FC");
    expect(page.said("roster")).toMatch(NOT_FOUND("Luis", "0 jugadores", "plantilla"));
    page.type("player-name", "Luis");
    expect(page.blocked("btn-player-add")).toBe(true);
    submitAgain(page, "btn-player-add", "#roster-box form");
    expect(page.said("roster")).toMatch(/^No se envió «Luis»\. «Luis» sigue sin confirmar/);
    await pause(20);
    expect(page.of("POST", PLAYERS("t-1")).length).toBe(1);
  });

  it("a 400 says it was not saved, without consulting and without echoing the server", async () => {
    const page = await openedBy(operator(), { createTeam: () => ({ status: 400, body: { error: "Invalid team payload." } }) });
    page.addTeam("Delta");
    await saying(page, "teams", /rechazó el envío/);
    await idle(page);
    expect(page.said("teams")).toBe("El servidor rechazó el envío: «Delta» no se guardó.");
    expect(page.screenText()).not.toMatch(/Invalid team payload/);
    expect(methods(page, TEAMS)).toEqual(["GET", "POST"]);
    expect(page.field("team-name").value).toBe("Delta");
    expect(page.blocked("btn-team-create")).toBe(false); // refused for certain: nothing is unconfirmed
  });

  it("a token that changes between the two reads: nothing is sent, and it says so", async () => {
    const page = await openedBy(operator());
    page.setRotating(true);
    page.addTeam("Delta");
    await saying(page, "teams", /No se envió/);
    expect(page.of("POST", TEAMS)).toEqual([]);
    page.setRotating(false);
    await idle(page);
    page.click("#btn-team-create");
    await saying(page, "teams", /creado/);
    expect(named(world.teams, "Delta")).toBe(1);
  });
});

describe("account changes and late answers around rosters and writes (Auth client is a double)", () => {
  const dos = () => person("dos", { classes: [] });

  it("a late roster of a previously selected team is never drawn", async () => {
    world.players = [player("p-2", "t-2", "De Beta")];
    const late = deferred<Reply>();
    const page = await openedBy(operator(), { players: (_t, real, url) => (url === PLAYERS("t-1") ? late.promise : real()) });
    page.teamButton("Alpha FC").click();
    await page.until(() => page.of("GET", PLAYERS("t-1")).length === 1, "Alpha's roster request");
    await openRoster(page, "Beta FC");
    late.resolve({ status: 200, body: { players: [player("p-9", "t-1", "Tardío de Alpha")] } });
    await pause(30);
    expect(page.rosterNames()).toEqual(["De Beta"]);
    expect(page.text("#roster-title")).toBe("Plantilla de Beta FC");
    expect(page.screenText()).not.toMatch(/Tardío de Alpha/);
  });

  it("changing account while a create is out: everything goes at once and the late answer draws nothing", async () => {
    const held = deferred<void>();
    const page = await openedBy(operator(), { createTeam: async (_t, real) => { await held.promise; return real(); } });
    page.addTeam("Secreto de op");
    await page.until(() => page.of("POST", TEAMS).length === 1, "the POST");
    page.emit(dos());
    expect(page.portalText()).toBe("");
    expect(page.of("POST", TEAMS)[0].signal!.aborted).toBe(true);
    held.resolve();
    await gateIs(page, /no tiene acceso administrativo/);
    await pause(30);
    expect(page.screenText()).not.toMatch(/Secreto de op/);
    expect(page.of("GET", TEAMS).length).toBe(1);
  });

  it("an account change made elsewhere and not yet announced: nothing is sent as the other person", async () => {
    const page = await openedBy(operator());
    page.setSilently(person("otra", { classes: ["OPERATIONAL"] }));
    page.addTeam("Delta");
    await page.until(() => page.calls.some((c) => c.authorization === "Bearer token-otra" && c.url === ACCESS), "the other account's own check");
    await pause(30);
    expect(page.of("POST", TEAMS)).toEqual([]);
    expect(named(world.teams, "Delta")).toBe(0);
  });

  it("an account change made elsewhere while the create is out: its answer is not drawn", async () => {
    const other = dos();
    let page!: Portal;
    page = await openedBy(operator(), { createTeam: async (_t, real) => { const answer = await real(); page.setSilently(other); return answer; } });
    page.addTeam("Secreto de op");
    await gateIs(page, /no tiene acceso administrativo/);
    await pause(30);
    expect(page.screenText()).not.toMatch(/Secreto de op/);
  });

  it("signing out while a create is out aborts it and draws nothing", async () => {
    const held = deferred<void>();
    const page = await openedBy(operator(), { createTeam: async (_t, real) => { await held.promise; return real(); } });
    page.addTeam("Delta");
    await page.until(() => page.of("POST", TEAMS).length === 1, "the POST");
    pressSignOut(page);
    expect(page.of("POST", TEAMS)[0].signal!.aborted).toBe(true);
    await gateIs(page, /Inicia sesión/);
    held.resolve();
    await pause(30);
    expect(page.portalText()).toBe("");
  });
});

describe("roster data is checked and drawn as text", () => {
  it("a hostile player name is rendered literally", async () => {
    world.players = [player("p-x", "t-1", HOSTILE)];
    const page = await openedBy(operator());
    await openRoster(page);
    await pause(20);
    expect(page.rosterNames()).toEqual([HOSTILE]);
    expect(page.doc.querySelectorAll("#portal img, #portal script").length).toBe(0);
    expect(page.win.__xss).toBeUndefined();
  });

  const badPlayers: Array<[string, Reply]> = [
    ["{}", { status: 200, body: {} }],
    ["players an object", { status: 200, body: { players: {} } }],
    ["no id", { status: 200, body: { players: [{ teamId: "t-1", name: "A", active: true }] } }],
    ["another team's player", { status: 200, body: { players: [player("p", "t-2", "A")] } }],
    ["no active flag", { status: 200, body: { players: [{ playerId: "p", teamId: "t-1", name: "A" }] } }],
    ["a blank name", { status: 200, body: { players: [player("p", "t-1", " ")] } }],
    ["one good and one broken entry", { status: 200, body: { players: [player("p", "t-1", "Buena"), null] } }],
    ["500", { status: 500, body: {} }],
    ["not JSON", { status: 200, text: "oops" }],
  ];
  it.each(badPlayers)("roster answer %s shows a safe error and cannot be written to", async (_label, reply) => {
    const page = await openedBy(operator(), { players: () => reply });
    await openRoster(page);
    expect(page.text("#roster-status")).toBe("No se pudo cargar la plantilla.");
    expect(page.rosterNames()).toEqual([]);
    expect(page.blocked("btn-player-add")).toBe(true);
    page.addPlayer("Luis");
    await pause(20);
    expect(page.of("POST", PLAYERS("t-1"))).toEqual([]);
  });

  it.each(["../players", "a/b", "..", "", "x?y"])("a team id that could change the path (%j) rejects the listing", async (teamId) => {
    const page = openPortal({ session: operator(), teams: () => ({ status: 200, body: { teams: [team(teamId, "Raro")] } }) });
    await page.until(() => page.status() === "No se pudieron cargar los equipos.", "the rejection");
    expect(page.names()).toEqual([]);
  });
});

describe("what review found: late checks, closed writes, forgotten doubt and honest messages", () => {
  const both = () => person("op", { classes: ["OPERATIONAL", "PRODUCT_GOVERNANCE"] });
  const downgrade = () => world.grants.set("member-op", new Set(["PRODUCT_GOVERNANCE"]));
  const READ_ONLY: Reply = { status: 200, body: { access: true, classes: ["PRODUCT_GOVERNANCE"] } };
  const listOfWorld = (): Reply => ({ status: 200, body: { teams: world.teams } });

  /** A create whose outcome is unknown and that the listing does not show: it stays unconfirmed. */
  async function inDoubt(session: Session = operator()) {
    const page = await openedBy(session, { createTeam: FAILED_BEFORE_SAVING });
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    return page;
  }
  const refreshWithAccessPending = async (page: Portal) => {
    const before = page.count(ACCESS);
    page.click("#btn-teams-refresh");
    await page.until(() => page.count(ACCESS) === before + 1 && !page.blocked("btn-teams-refresh"), "the permission re-check to be out");
  };

  it.each([
    ["cannot be completed", { status: 500, body: {} } as Reply],
    ["answers read-only", READ_ONLY],
  ])("a send does not leave if, while the identity was being read, the permission check %s", async (_label, check) => {
    const page = await openedBy(operator());
    const access = deferred<Reply>();
    page.setAccess(() => access.promise);
    await refreshWithAccessPending(page);
    page.type("team-name", "Delta");
    const release = page.holdNextSession();
    page.control("btn-team-create").click(); // the send waits for the identity read
    await pause(5);
    access.resolve(check);
    await page.until(() => page.forms() === 0, "the forms to go");
    release();
    await saying(page, "teams", /No se envió «Delta»\./);
    await pause(30);
    expect(page.of("POST", TEAMS)).toEqual([]);
    expect(page.said("teams")).not.toMatch(/Vuelve a intentarlo/);
    expect(named(world.teams, "Delta")).toBe(0);
  });

  it("an older permission answer never reopens writes that a newer one closed", async () => {
    const page = await openedBy(both());
    const older = deferred<Reply>();
    let asked = 0;
    page.setAccess(() => (++asked === 1 ? older.promise : READ_ONLY));
    await refreshWithAccessPending(page);
    downgrade();
    page.addTeam("Delta");
    await page.until(() => asked === 2 && page.forms() === 0, "the refused write and its own check");
    older.resolve({ status: 200, body: { access: true, classes: ["OPERATIONAL", "PRODUCT_GOVERNANCE"] } });
    await pause(30);
    expect(page.forms()).toBe(0);
    expect(page.text("#score-notice")).toMatch(/rechazó la escritura/);
  });

  it("an older roster answer of the same team never replaces a newer one", async () => {
    const older = deferred<Reply>();
    let asked = 0;
    const page = await openedBy(operator(), { players: (_t, real, url) => (url === PLAYERS("t-1") && ++asked === 1 ? older.promise : real()) });
    page.teamButton("Alpha FC").click();
    await page.until(() => asked === 1, "the first read");
    await openRoster(page, "Beta FC");
    world.players = [player("p-new", "t-1", "Nueva")];
    await openRoster(page, "Alpha FC");
    older.resolve({ status: 200, body: { players: [player("p-old", "t-1", "Vieja")] } });
    await pause(30);
    expect(page.rosterNames()).toEqual(["Nueva"]);
  });

  it("a 401 from the permission re-check closes the portal", async () => {
    const page = await openedBy(operator());
    page.setAccess(() => ({ status: 401, body: {} }));
    page.click("#btn-teams-refresh");
    await gateIs(page, /no aceptó tu sesión/);
    expect(page.portalText()).toBe("");
  });

  it("a check that could not be completed is replaced by the answer of the next one", async () => {
    const page = await openedBy(operator());
    page.setAccess(() => ({ status: 500, body: {} }));
    page.click("#btn-teams-refresh");
    await page.until(() => /No se pudo comprobar el permiso/.test(page.text("#score-notice")), "the failed check");
    page.setAccess(() => READ_ONLY);
    await page.until(() => !page.blocked("btn-teams-refresh"), "the button");
    page.click("#btn-teams-refresh");
    await page.until(() => page.text("#score-notice") === "Tu cuenta ya no puede crear equipos ni agregar jugadores.", "the confirmed answer");
    expect(page.forms()).toBe(0);
  });

  it("closing the section after a lost create says that the name is still unconfirmed", async () => {
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING });
    page.setTeams(() => ({ status: 401, body: {} }));
    page.addTeam("Delta");
    await gateIs(page, /ya no está disponible/);
    expect(page.text("#gate-detail")).toBe(
      "El servidor rechazó una consulta de URBANO Score. No se pudo confirmar si «Delta» se guardó: compruébalo en el listado antes de repetirlo."
    );
    expect(page.portalText()).toBe("");
  });

  it("closing the section while a create is out says the same", async () => {
    const roster = deferred<Reply>();
    const held = deferred<void>();
    const page = await openedBy(operator(), {
      players: () => roster.promise,
      createTeam: async (_t, real) => { await held.promise; return real(); },
    });
    page.teamButton("Alpha FC").click();
    page.addTeam("Delta");
    await page.until(() => page.of("POST", TEAMS).length === 1, "the POST");
    roster.resolve({ status: 401, body: {} });
    await gateIs(page, /ya no está disponible/);
    expect(page.text("#gate-detail")).toMatch(/No se pudo confirmar si «Delta» se guardó/);
    expect(page.of("POST", TEAMS)[0].signal!.aborted).toBe(true);
    held.resolve();
  });

  it("a confirmed create keeps its confirmation when an older name in doubt shows up late", async () => {
    const page = await inDoubt();
    world.teams.push(team("t-late", "Delta"));
    page.setScript("createTeam", undefined);
    page.addTeam("Epsilon");
    await saying(page, "teams", /ya muestra/);
    await idle(page);
    expect(page.said("teams")).toMatch(new RegExp("^Equipo «Epsilon» creado\\. " + SETTLED("Delta").source.slice(1)));
  });

  it("a confirmed create whose follow-up read fails leaves only the confirmation", async () => {
    const page = await openedBy(operator());
    page.setTeams(() => (page.of("POST", TEAMS).length >= 1 ? { status: 503, body: {} } : listOfWorld()));
    page.addTeam("Delta");
    await page.until(() => /No se pudieron/.test(page.status()), "the failed follow-up read");
    await idle(page);
    expect(page.said("teams")).toBe("Equipo «Delta» creado.");
    expect(page.blocked("btn-team-create")).toBe(true);
  });

  it("typing clears the message of an earlier attempt even while a name is in doubt, and keeps the doubt", async () => {
    const page = await inDoubt();
    page.type("team-name", "");
    page.click("#btn-team-create");
    expect(page.said("teams")).toMatch(/^Escribe un nombre\./);
    page.type("team-name", "Epsilon");
    expect(page.said("teams")).toMatch(/^«Delta» sigue sin confirmar/);
  });

  it("while the permission is being asked again after a refused write, reading stays available", async () => {
    const page = await openedBy(both());
    const check = deferred<Reply>();
    downgrade();
    page.setAccess(() => check.promise);
    page.addTeam("Delta");
    await page.until(() => page.forms() === 0, "the forms to go");
    await page.until(() => !page.blocked("btn-teams-refresh"), "reading to be free");
    await openRoster(page);
    expect(page.text("#roster-status")).toBe("Este equipo todavía no tiene jugadores.");
    check.resolve(READ_ONLY);
  });

  it("tapping the team already shown goes back to its roster without reading it again or dropping the draft", async () => {
    const page = await openedBy(operator());
    await openRoster(page);
    page.type("player-name", "Borrador");
    page.teamButton("Alpha FC").focus();
    page.teamButton("Alpha FC").click();
    expect(page.doc.activeElement?.id).toBe("roster-title");
    expect(page.field("player-name").value).toBe("Borrador");
    await pause(20);
    expect(page.of("GET", PLAYERS("t-1")).length).toBe(1);
  });

  it("closing the section names the roster an unconfirmed player belongs to", async () => {
    const page = await openedBy(operator(), { createPlayer: FAILED_BEFORE_SAVING });
    await openRoster(page);
    page.addPlayer("Luis");
    await saying(page, "roster", /«Luis» sigue sin confirmar/);
    await idle(page);
    page.setTeams(() => ({ status: 403, body: {} }));
    page.click("#btn-teams-refresh");
    await gateIs(page, /ya no está disponible/);
    expect(page.text("#gate-detail")).toBe(
      "El servidor rechazó una consulta de URBANO Score. No se pudo confirmar si «Luis» (plantilla de Alpha FC) se guardó: compruébalo en el listado antes de repetirlo."
    );
  });
});

describe("access to the tools of other experiences", () => {
  const links = (page: Portal) => Array.from(page.doc.querySelectorAll("#experiences a")).map((a) => [a.textContent, a.getAttribute("href")]);
  const EXPECTED = [["Poker: herramienta de anfitrión", "/host.html?experience=poker"]];

  it("offers only Poker's host tool, which exists, identified as such, and asks it for nothing", async () => {
    const page = await openedBy(person("lector", { classes: ["PRODUCT_GOVERNANCE"] }));
    expect(links(page)).toEqual(EXPECTED);
    expect(page.text("#experiences li p")).toBe(
      "Pantalla de anfitrión para crear y conducir una mesa, con sus reglas actuales: no pide ingreso. El control queda en la pestaña donde se crea; si la pestaña ya tiene una sala abierta, se muestra esa primero; desde aquí no se listan mesas abiertas."
    );
    for (const [, href] of EXPECTED) expect(() => read("public" + href.split("?")[0])).not.toThrow();
    expect(page.calls.filter((c) => /competitions|community-voting|poker|sessions/.test(c.url))).toEqual([]);
    expect(Array.from(page.doc.querySelectorAll("#portal nav a")).map((a) => a.getAttribute("href"))).toEqual(["#score", "#experiences"]);
  });

  it("points to Score's own panel for what this section does not cover, and asks it for nothing", async () => {
    const page = await openedBy(person("lector", { classes: ["PRODUCT_GOVERNANCE"] }));
    const link = page.doc.querySelector("#score #score-panel a")!;
    expect([link.textContent, link.getAttribute("href")]).toEqual(["Panel completo de URBANO Score", "/predictions-admin.html"]);
    expect(page.text("#score-panel")).toBe("Panel completo de URBANO Score Partidos, resultados y premios se administran allí, con sus propios permisos.");
    // the destination exists; its own access checks are pinned by predictionsAdminPage.test.ts, not repeated here
    expect(() => read("public/predictions-admin.html")).not.toThrow();
    // a plain, visible, reachable link: nothing hides it, disables it or takes the click over
    expect(link.getAttributeNames()).toEqual(["href"]);
    expect(link.closest("[hidden], [aria-hidden]")).toBeNull();
    const style = page.win.getComputedStyle(link);
    expect([style.display === "none", style.pointerEvents === "none", style.minHeight]).toEqual([false, false, "44px"]);
    expect(page.win.getComputedStyle(page.doc.querySelector("#score-panel")!).display).not.toBe("none");
    const before = page.calls.length;
    const click = new page.win.MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    await pause(20);
    expect(click.defaultPrevented).toBe(false); // the browser follows it by itself
    expect(page.calls.slice(before)).toEqual([]); // pressing it asks for nothing and hands nothing over
    expect(link.getAttribute("href")).toBe("/predictions-admin.html");
    expect(page.calls.filter((c) => !/^\/api\/gaming\/(config|auth-methods|member|admin-portal\/)/.test(c.url))).toEqual([]);
  });

  it("no longer links to the Halloween 2026 station or to the Competitions panel, and does not name them", async () => {
    const page = await openedBy(operator());
    const hrefs = Array.from(page.doc.querySelectorAll("#portal a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["#score", "#experiences", "/predictions-admin.html", "/host.html?experience=poker"]); // every active access of the portal
    expect(page.screenText()).not.toMatch(/Halloween|Competitions|Community Voting|concurso/i);
    expect(PORTAL_SOURCE + PAGE_HTML).not.toMatch(/competitions|community-voting|round-operator|halloween|canje|concurso/i);
  });

  it("what the Poker copy says is still true of the pages it describes", () => {
    const host = read("public/host.html");
    const route = read("app/api/gaming/poker/tables/route.ts");
    expect(host).not.toMatch(/UrbanoAuth|urbanoAuth\.js/); // «no pide ingreso»: the host screen has no sign-in
    expect(route).toMatch(/no auth required/i);
    expect(route).not.toMatch(/authorization|requirePlatformAuthority|getGamingAuth/i);
    expect(host).toMatch(/const POKER_HOST_STORAGE_KEY = /); // «el control queda en la pestaña donde se crea»
    expect(host).toMatch(/sessionStorage\.setItem\(POKER_HOST_STORAGE_KEY/);
    expect(host).toMatch(/activeHostRuntimeType/); // «si la pestaña ya tiene una sala abierta, se muestra esa primero»
  });

  it("the Poker link's parameter is honoured by the host page: it opens on Poker's own setup", () => {
    const dom = new JSDOM(read("public/host.html"), {
      url: "http://localhost/host.html?experience=poker",
      runScripts: "dangerously",
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        const w = window as unknown as Record<string, any>;
        w.fetch = () => new Promise(() => {});
        w.eval(read("public/sessionSync.js"));
      },
    });
    openPages.push(dom);
    expect(dom.window.document.getElementById("preCreateTitle")!.textContent).toBe("Host Poker");
  });

  it("no link without confirmed access, and none survives a change of account", async () => {
    const scoreLinks = (page: Portal) => page.doc.querySelectorAll('a[href*="predictions-admin"]').length; // outside #experiences: `links` cannot see it
    const out = openPortal({ session: null });
    await gateIs(out, /Inicia sesión/);
    expect(scoreLinks(out)).toBe(0);
    const none = openPortal({ session: person("nadie", { classes: [] }) });
    await gateIs(none, /no tiene acceso administrativo/);
    expect(links(none)).toEqual([]);
    expect(scoreLinks(none)).toBe(0);
    const page = await openedBy(operator());
    expect(scoreLinks(page)).toBe(1);
    page.emit(null);
    expect(links(page)).toEqual([]);
    expect(scoreLinks(page)).toBe(0);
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
    const source = mutated(
      'const pick = node("button", entry.name, { type: "button", class: "team-pick" });',
      'const pick = node("button", null, { type: "button", class: "team-pick" }); pick.innerHTML = entry.name;'
    );
    world.teams = [team("t-x", HOSTILE)];
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), portalSource: source });
    await loaded(page);
    expect(page.doc.querySelectorAll("#portal img").length).toBe(1);
  });

  it("without the 401/403 withdrawal, a refused read leaves the section up", async () => {
    const source = mutated('withdraw();\n        return "gone";', 'return "gone";');
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), portalSource: source });
    await loaded(page);
    world.grants.set("member-uno", new Set());
    page.click("#btn-teams-refresh");
    await page.until(() => page.count(TEAMS) === 2, "the refused read");
    await pause(20);
    expect(page.section()).not.toBeNull();
  });

  it("without the one-write lock, two clicks send two POSTs", async () => {
    const source = mutated("if (writing || !canWrite || !target || !view.form || mine !== epoch) return;", "if (!canWrite || !target || !view.form || mine !== epoch) return;");
    const page = await openedBy(operator(), { portalSource: source });
    page.addTeam("Delta");
    page.control("btn-team-create").click();
    await page.until(() => page.of("POST", TEAMS).length === 2, "the second POST");
  });

  it("without reading after an unknown answer, the portal claims to have read a listing that nobody read", async () => {
    const source = mutated(
      'progress(target, "No se pudo confirmar si «" + name + "» se guardó. Consultando el listado…");\n      await load(target);',
      "target.fresh = true;"
    );
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING, portalSource: source });
    page.addTeam("Delta");
    await saying(page, "teams", /se leyó el listado/);
    expect(page.of("GET", TEAMS).length).toBe(1);
  });

  it("without the block, the same operation is sent again", async () => {
    const source = mutated(
      'if (target.uncertain.has(name)) {\n        target.message = "No se envió «" + name + "».";',
      'if (false) {\n        target.message = "No se envió «" + name + "».";'
    );
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING, portalSource: source });
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    page.control("btn-team-create").click();
    await page.until(() => page.of("POST", TEAMS).length === 2, "the second POST");
  });

  it("without disabling the button for the unconfirmed name, it looks available", async () => {
    const source = mutated("writing || !target.fresh || target.uncertain.has(typed)", "writing || !target.fresh");
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING, portalSource: source });
    page.addTeam("Delta");
    await saying(page, "teams", /sigue sin confirmar/);
    await idle(page);
    expect(page.blocked("btn-team-create")).toBe(false);
  });

  it("without the earlier ids, an older entry passes for the one just sent", async () => {
    const source = mutated(" && !before.has(entry.id)", "");
    const page = await openedBy(operator(), { createTeam: FAILED_BEFORE_SAVING, portalSource: source });
    page.addTeam("Alpha FC");
    await saying(page, "teams", /ya muestra/);
  });

  it("without asking for the writing class, a read-only member gets the forms", async () => {
    const source = mutated("showScore(userId, mine, answer.body.classes.includes(WRITE_CLASS));", "showScore(userId, mine, true);");
    const page = await openedBy(person("lector", { classes: ["PRODUCT_GOVERNANCE"] }), { portalSource: source });
    expect(page.forms()).toBe(4); // both add forms and their fields
  });

  it("without closing on a refused write, the forms stay", async () => {
    const source = mutated("if (answer.status === 403) return permissionRefused(target, name);", "");
    const page = await openedBy(person("op", { classes: ["OPERATIONAL", "PRODUCT_GOVERNANCE"] }), { portalSource: source });
    world.grants.set("member-op", new Set(["PRODUCT_GOVERNANCE"]));
    page.addTeam("Delta");
    await saying(page, "teams", /no aparece como nuevo/);
    expect(page.forms()).toBe(4);
  });

  it("without asking again right before sending, a write leaves after the writes were closed", async () => {
    const source = mutated("!token || current !== token || !mayLeave()", "!token || current !== token || (mayLeave(), false)");
    const page = await openedBy(operator(), { portalSource: source });
    const access = deferred<Reply>();
    page.setAccess(() => access.promise);
    page.click("#btn-teams-refresh");
    await page.until(() => page.count(ACCESS) === 2 && !page.blocked("btn-teams-refresh"), "the permission re-check to be out");
    page.type("team-name", "Delta");
    const release = page.holdNextSession();
    page.control("btn-team-create").click();
    await pause(5);
    access.resolve({ status: 500, body: {} });
    await page.until(() => page.forms() === 0, "the forms to go");
    release();
    await page.until(() => page.of("POST", TEAMS).length === 1, "the write that should not leave");
  });

  it("without the same-person check before sending, the other account's token carries the write", async () => {
    const source = mutated(
      "if (!samePerson(state, userId)) {\n        serve(state);\n        return STALE;\n      }\n      const current",
      "const current"
    );
    const page = await openedBy(operator(), { portalSource: source });
    page.setSilently(person("otra", { classes: ["OPERATIONAL"] }));
    page.addTeam("Delta");
    await page.until(() => page.of("POST", TEAMS).length === 1, "the leaked write");
    expect(page.of("POST", TEAMS)[0].authorization).toBe("Bearer token-otra");
  });

  it("with innerHTML in the roster, a hostile player name is parsed into elements", async () => {
    const source = mutated('const item = node("li", entry.name);', 'const item = node("li"); item.innerHTML = entry.name;');
    world.players = [player("p-x", "t-1", HOSTILE)];
    const page = await openedBy(operator(), { portalSource: source });
    await openRoster(page);
    expect(page.doc.querySelectorAll("#portal img").length).toBe(1);
  });
});
