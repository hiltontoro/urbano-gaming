import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

import { GET as portalGET, POST as portalPOST } from "../app/api/gaming/admin-portal/[...resource]/route";
import { GET as memberRoute } from "../app/api/gaming/member/route";
import { GET as scoreQualificationsRoute } from "../app/api/gaming/predictions/admin/qualifications/route";
import { GET as hostReviewGET } from "../app/api/gaming/host/review/route";
import { POST as hostDecidePOST } from "../app/api/gaming/host/review/[applicationCode]/decide/route";
import { POST as hostRevokePOST } from "../app/api/gaming/host/review/[applicationCode]/revoke/route";
import {
  AccessRequestError,
  InMemoryAccessRequestRepository,
  decideAccessRequest,
  parseReviewView,
  statusForAccessRequestError,
  submitAccessRequest,
  withdrawAccessRequest,
} from "../lib/gaming/adminAccess/adminAccess";
import { InMemoryHostRepository } from "../lib/gaming/host/db/inMemoryHostRepository";
import { InMemoryPredictionsRepository } from "../lib/gaming/predictions/db/inMemoryPredictionsRepository";
import {
  createMatch,
  createPlayer,
  createPrizeTier,
  createTeam,
  createVenue,
  createVenueActivation,
  setMatchActivityClassification,
} from "../lib/gaming/predictions/adminCatalog";
import { submitPrediction } from "../lib/gaming/predictions/submitPrediction";
import { EFFECTIVE_FIXTURE_EXCLUSION } from "../lib/gaming/predictions/fixtureExclusionManifest";

/**
 * UG-ADMIN-001 — public/admin.html + public/adminPortal.js, run whole in jsdom with the REAL shared sign-in module
 * (public/urbanoAuth.js). No network, database or credentials.
 *
 * Every portal request goes through the real portal route and the real Score routes behind it, with the real server authority
 * chain. What talks to Supabase is replaced: the repository by the in-memory one (so saving, finalizing, scoring predictions and
 * handing prizes over run the real domain logic), and the winners' email lookup by a table. Scripted answers are used only for
 * malformed, late, failed, lost and timed-out cases. The Supabase Auth browser client is always a double. Unless a test is about
 * the owner boundary, the configured owner is whoever is asking, so that the authority classes can be tested one by one.
 */

const world = vi.hoisted(() => ({
  tokens: new Map<string, string>(), // access token -> auth user id
  members: new Map<string, { gamingMemberId: string; displayName: string; authUserId: string }>(),
  grants: new Map<string, Set<string>>(), // gaming member id -> active classes
  repo: null as any,
  hostRepo: null as any,
  emails: new Map<string, string>(), // gaming member id -> sign-in email
  emailsDown: false,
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
    constructor() {
      return world.repo;
    }
  },
}));
vi.mock("@/lib/gaming/host/db/supabaseHostRepository", () => ({
  SupabaseHostRepository: class {
    constructor() {
      return world.hostRepo;
    }
  },
}));
vi.mock("@/lib/gaming/predictions/winnerContacts", () => ({
  readMemberEmails: async (_credentials: unknown, ids: string[]) => {
    if (world.emailsDown) throw new Error("auth unavailable");
    return new Map(ids.filter((id) => world.emails.has(id)).map((id) => [id, world.emails.get(id)!]));
  },
}));

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const PAGE_HTML = read("public/admin.html");
const AUTH_SOURCE = read("public/urbanoAuth.js");
const PORTAL_SOURCE = read("public/adminPortal.js");

const BASE = "/api/gaming/admin-portal";
const ACCESS = BASE + "/access";
const MATCHES = BASE + "/score/matches";
const RESULT = (matchId: string) => `${MATCHES}/${matchId}/result`;
const FINALIZE = (matchId: string) => `${RESULT(matchId)}/finalize`;
const WINNERS = BASE + "/score/qualifications";
const REDEEM = (id: string) => `${WINNERS}/${id}/redeem`;
const HOSTS = "/api/gaming/host/review";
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
type Scripts = Partial<Record<"save" | "finalize" | "redeem" | "result" | "winners" | "decide", Script>>;
// A scripted answer for one route. `real()` runs the real handler, so that a script can lose or delay what it did.
type Script = (token: string, real: () => Promise<Response>, url: string) => Reply | Response | Promise<Reply | Response>;

const uid = (name: string) =>
  `00000000-0000-4000-8000-${Array.from(name).map((c) => c.charCodeAt(0).toString(16)).join("").padEnd(12, "0").slice(0, 12)}`;

function person(name: string, options: { member?: boolean; classes?: string[]; authUserId?: string } = {}): Session {
  const authUserId = options.authUserId ?? uid(name);
  const token = `token-${name}`;
  world.tokens.set(token, authUserId);
  if (options.member !== false) {
    world.members.set(authUserId, { gamingMemberId: `member-${name}`, displayName: `Persona ${name}`, authUserId });
    world.grants.set(`member-${name}`, new Set(options.classes ?? []));
  }
  return { access_token: token, user: { id: authUserId, email: `${name}@example.test` } };
}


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
  matches?: Responder;
  scripts?: Scripts;
  rotateTokens?: boolean; // every read of the session returns a freshly issued token, as a refresh between two reads would
  rooms?: (call: Call) => Reply;
  requests?: (call: Call) => Reply | Promise<Reply>; // requests for access to the portal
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
  const passwordLogins: Array<Record<string, any>> = [];
  let passwordSession: Session | null = null;
  const calls: Call[] = [];
  const storageWrites: Array<[string, string]> = [];
  const consoleErrors: string[] = [];
  const held = new Map<number, () => void>();
  let access: Responder | undefined = options.access;
  let matches: Responder | undefined = options.matches;
  const scripts: Scripts = { ...options.scripts };
  let rotating = false;
  let rotations = 0;
  let heldSession: Promise<void> | null = null; // the next read of the session waits for it
  let signOutDouble = options.signOut;
  let signOutCalls = 0;
  let refusedSessionReads = 0;
  let emptySessionReads = 0;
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
          if (unreadable) {
            refusedSessionReads += 1;
            return { data: { session: null }, error: { name: "AuthRetryableFetchError" } };
          }
          if (!session) emptySessionReads += 1;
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
        // The portal signs in by email and password: the session that this answer carries is the one the test sets.
        signInWithPassword: async (payload: Record<string, any>) => {
          passwordLogins.push(payload);
          if (!passwordSession) return { data: { session: null, user: null }, error: { status: 400, message: "Invalid login credentials" } };
          emit(passwordSession);
          return { data: { session: passwordSession, user: passwordSession.user }, error: null };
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
      // The shared module signs out inside a browser lock and refuses to sign out where there is none (jsdom has no navigator.locks).
      // This double grants it at once: these tests are about the portal, the locking itself is covered by the module's own tests.
      Object.defineProperty(window.navigator, "locks", { configurable: true, value: { request: async (_name: string, _options: unknown, action: (lock: unknown) => unknown) => action({}) } });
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
          if (call.url.startsWith("/api/gaming/admin-access")) return respond(await (options.requests ?? (() => ({ status: 200, body: { request: null } })))(call));
          if (call.url.startsWith("/api/gaming/my-rooms")) return respond((options.rooms ?? (() => ({ status: 200, body: { available: true, rooms: [] } })))(call));
          if (call.url === "/api/gaming/member") return memberDown ? respond("reject") : memberRoute(request());
          if (call.url.startsWith(HOSTS)) {
            const [, , , , , code, operation] = call.url.split("?")[0].split("/");
            if (!code) return handled(() => hostReviewGET(request()));
            const route = operation === "revoke" ? hostRevokePOST : hostDecidePOST;
            return scripted(scripts.decide, () => handled(() => route(request(), { params: { applicationCode: code } })));
          }
          if (call.url.startsWith(BASE + "/")) {
            const [pathname] = call.url.split("?");
            const resource = pathname.split("/").slice(4).map(decodeURIComponent);
            const handler = call.method === "POST" ? portalPOST : portalGET;
            const run = () => {
              if (!options.useOwnerBoundary && world.tokens.has(token)) process.env.GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID = world.tokens.get(token)!;
              return handled(() => handler(request(), { params: { resource } }));
            };
            if (call.url === ACCESS && access) return respond(await access(token));
            if (call.url === MATCHES && matches) return respond(await matches(token));
            const script =
              call.method === "POST"
                ? pathname.endsWith("/finalize") ? scripts.finalize : pathname.endsWith("/redeem") ? scripts.redeem : scripts.save
                : pathname.endsWith("/result") ? scripts.result : pathname.endsWith("/qualifications") ? scripts.winners : undefined;
            return scripted(script, run);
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
  // The matches offered, without their date and state.
  const names = () =>
    Array.from(doc.querySelectorAll("#match-select option")).slice(1).map((item) => (item.textContent ?? "").split(" · ")[0]);
  const status = () => doc.getElementById("matches-status")?.textContent ?? "";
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
  const choose = (matchId: string) => {
    field("match-select").value = matchId;
    field("match-select").dispatchEvent(new (dom.window as any).Event("change", { bubbles: true }));
  };
  const confirms: string[] = [];
  let confirmAnswer = true;
  win.confirm = (question?: string) => { confirms.push(String(question)); return confirmAnswer; };
  const copied: string[] = [];
  Object.defineProperty(win.navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copied.push(value); } } });
  const rows = () => Array.from(doc.querySelectorAll<HTMLElement>("#winners-list li"));
  const shown = (id: string) => !(doc.getElementById(id)!.closest("[hidden]"));

  return {
    win, doc, calls, otp, passwordLogins, storageWrites, consoleErrors, until, gate, section, names, status, portalText, screenText, count, click, emit,
    of, text, field, control, blocked, type, choose, confirms, copied, rows, shown,
    setConfirm: (next: boolean) => { confirmAnswer = next; },
    setScript: (name: keyof Scripts, next: Script | undefined) => { scripts[name] = next; },
    setRotating: (next: boolean) => { rotating = next; },
    holdNextSession: () => {
      let release!: () => void;
      heldSession = new Promise<void>((resolve) => { release = resolve; });
      return release;
    },
    setSilently: (next: Session | null) => { session = next; },
    setOtpSession: (next: Session | null) => { otpSession = next; },
    setPasswordSession: (next: Session | null) => { passwordSession = next; },
    setAccess: (next: Responder | undefined) => { access = next; },
    setMatches: (next: Responder | undefined) => { matches = next; },
    fireHeldTimers: () => { const due = [...held.values()]; held.clear(); for (const run of due) run(); },
    heldTimers: () => held.size,
    setSignOut: (next: Options["signOut"]) => { signOutDouble = next; },
    signOutCalls: () => signOutCalls,
    setUnreadable: (next: boolean) => { unreadable = next; },
    refusedSessionReads: () => refusedSessionReads,
    emptySessionReads: () => emptySessionReads,
    setMemberDown: (next: boolean) => { memberDown = next; },
    signOutButton: () => doc.getElementById("btn-signout") as HTMLButtonElement,
    token: () => win.eval("UrbanoAuth.getAccessToken()") as Promise<string | null>,
  };
}
type Portal = ReturnType<typeof openPortal>;

// Waits for Score, then goes to its tab: the portal opens on the host applications.
const loaded = async (page: Portal) => {
  await page.until(() => !!page.section() && /partido/.test(page.status()), "the matches");
  page.click("#tab-score");
};
const gateIs = (page: Portal, title: RegExp) => page.until(() => title.test(page.gate() ?? ""), "the gate " + title);

const OK_ACCESS: Reply = { status: 200, body: { access: true, classes: ["OPERATIONAL"] } };
const OK_MATCHES = (home: string): Reply => ({
  status: 200,
  body: {
    teams: [{ teamId: "h", name: home }, { teamId: "a", name: "Visitante" }],
    matches: [{ matchId: "m-x", homeTeamId: "h", awayTeamId: "a", competition: "Liga", kickoffAt: "2026-11-01T00:00:00.000Z", cancelledAt: null }],
  },
});
const LISTED = ["Alpha FC vs Beta FC"];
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
const adminRequests = (page: Portal) => [page.count(ACCESS), page.count(MATCHES)];

const fixture = {} as {
  match: string;
  activation: string;
  scorer: string;
  other: string;
};
const soon = () => new Date(Date.now() + 3600_000).toISOString();

async function seed(homeName = "Alpha FC") {
  const repo = new InMemoryPredictionsRepository();
  world.repo = repo;
  world.hostRepo = new InMemoryHostRepository();
  // The repository re-checks the finalizer class itself, as the database does: it reads the same grants as the routes.
  repo.authorityRepository.hasActiveAuthority = async (memberId: string, authorityClass: string) =>
    memberId === "gm-seed" || (world.grants.get(memberId)?.has(authorityClass) ?? false);
  const home = await createTeam(repo, { name: homeName });
  const away = await createTeam(repo, { name: "Beta FC" });
  const scorer = await createPlayer(repo, { teamId: home.teamId, name: "Vinicius" });
  const other = await createPlayer(repo, { teamId: away.teamId, name: "Pedri" });
  const match = await createMatch(repo, { homeTeamId: home.teamId, awayTeamId: away.teamId, competition: "Liga", kickoffAt: soon() });
  await setMatchActivityClassification(repo, match.matchId, "RANKED", "gm-seed");
  await repo.metagameRepository.createCategoryParticipationPolicy({ categoryKey: "SOCCER_PREDICTIONS", dailyParticipationAllowance: 1000 });
  await repo.metagameRepository.createGamingXpRule({ categoryKey: "SOCCER_PREDICTIONS", consequenceClass: "PARTICIPATION", performanceBandKey: null, points: 1 });
  const venue = await createVenue(repo, { name: "The Pub", latitude: 10, longitude: 10, radiusMeters: 100 });
  const activation = await createVenueActivation(repo, { matchId: match.matchId, venueId: venue.venueId });
  for (const correctDimensionCount of [1, 2, 3, 4]) {
    await createPrizeTier(repo, { venueActivationId: activation.venueActivationId, correctDimensionCount, prizeLabel: "Premio " + correctDimensionCount });
  }
  Object.assign(fixture, { match: match.matchId, activation: activation.venueActivationId, scorer: scorer.playerId, other: other.playerId });
}

// A member who predicts exactly 1-0, scored by the home scorer at minute 23.
async function predictor(id: string, name: string, email: string | null) {
  world.repo.setMemberDisplayName(id, name);
  if (email) world.emails.set(id, email);
  await submitPrediction(world.repo, {
    matchId: fixture.match, gamingMemberId: id, venueActivationId: fixture.activation,
    predictedHomeScore: 1, predictedAwayScore: 0,
    predictedGoalscorerPlayerId: fixture.scorer, predictedGoalMinuteRegulation: 23, predictedGoalMinuteStoppage: null, predictedFirstTeamToScore: "HOME",
    geo: { latitude: 10.0001, longitude: 10.0001, accuracyMeters: 5 },
  });
}

beforeEach(async () => {
  vi.stubEnv("SUPABASE_URL", "http://supabase.invalid");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-double");
  vi.stubEnv("GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID", "");
  vi.stubEnv("BECOME_A_HOST_SCHEMA_READY", "true");
  world.tokens.clear();
  world.members.clear();
  world.grants.clear();
  world.emails.clear();
  world.emailsDown = false;
  await seed();
});
afterEach(() => {
  while (openPages.length) openPages.pop()!.window.close();
  vi.unstubAllEnvs();
});

describe("single-account Admin Portal boundary", () => {
  const ownerAuthId = "aaaaaaaa-0000-4000-8000-000000000001";
  const otherAuthId = "bbbbbbbb-0000-4000-8000-000000000002";

  function callPortal(method: "GET" | "POST", url: string, session?: Session) {
    const request = new Request("http://localhost" + url, {
      method,
      headers: session ? { Authorization: "Bearer " + session.access_token } : {},
      body: method === "POST" ? "{}" : undefined,
    });
    const handler = method === "GET" ? portalGET : portalPOST;
    return handler(request, { params: { resource: url.split("?")[0].split("/").slice(4) } });
  }
  const operations = (): Array<["GET" | "POST", string]> => [
    ["GET", ACCESS],
    ["GET", MATCHES],
    ["GET", BASE + "/score/teams/t-1/players"],
    ["GET", BASE + "/score/activations"],
    ["GET", RESULT(fixture.match)],
    ["POST", RESULT(fixture.match)],
    ["POST", FINALIZE(fixture.match)],
    ["GET", WINNERS + "?venueActivationId=" + fixture.activation],
    ["POST", REDEEM("q-1")],
  ];

  it("admits only the configured verified account even when a different member has all existing Score roles", async () => {
    vi.stubEnv("GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID", ownerAuthId);
    const owner = person("owner", { authUserId: ownerAuthId, classes: ["OPERATIONAL"] });
    const other = person("other", { authUserId: otherAuthId, classes: CLASSES });

    const otherPage = openPortal({ session: other, useOwnerBoundary: true });
    await gateIs(otherPage, /No autorizado/);
    expect(otherPage.section()).toBeNull();
    expect(otherPage.count(MATCHES)).toBe(0);

    const ownerPage = openPortal({ session: owner, useOwnerBoundary: true });
    await loaded(ownerPage);
    expect(ownerPage.names()).toEqual(LISTED);
  });

  it("checks the owner on every operation", async () => {
    vi.stubEnv("GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID", ownerAuthId);
    const owner = person("owner", { authUserId: ownerAuthId, classes: ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER"] });
    const other = person("other", { authUserId: otherAuthId, classes: CLASSES });
    for (const [method, url] of operations()) {
      const guest = await callPortal(method, url);
      const denied = await callPortal(method, url, other);
      expect([url, guest.status, denied.status]).toEqual([url, 401, 403]);
      expect(denied.headers.get("cache-control")).toBe("no-store");
      const allowed = await callPortal(method, url, owner);
      expect([url, [401, 403, 404].includes(allowed.status) && method === "GET"]).toEqual([url, false]);
      expect(allowed.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("keeps Score's own permissions: saving needs OPERATIONAL, finalizing and handing over need the finalizer class", async () => {
    vi.stubEnv("GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID", ownerAuthId);
    const owner = person("owner", { authUserId: ownerAuthId, classes: ["OPERATIONAL"] });
    expect((await callPortal("POST", FINALIZE(fixture.match), owner)).status).toBe(403);
    expect((await callPortal("POST", REDEEM("q-1"), owner)).status).toBe(403);
    world.grants.set("member-owner", new Set(["PRODUCT_GOVERNANCE"]));
    expect((await callPortal("GET", MATCHES, owner)).status).toBe(200);
    expect((await callPortal("POST", RESULT(fixture.match), owner)).status).toBe(403);
  });

  it("offers no operation that creates or edits a team, a player, a match, a venue or a prize", async () => {
    vi.stubEnv("GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID", ownerAuthId);
    const owner = person("owner", { authUserId: ownerAuthId, classes: CLASSES });
    const teams = await world.repo.listTeams();
    for (const resource of ["score/teams", `score/teams/${teams[0].teamId}/players`, "score/matches", "score/venues", "score/activations"]) {
      expect([resource, (await callPortal("POST", `${BASE}/${resource}`, owner)).status]).toEqual([resource, 404]);
    }
    expect(await world.repo.listTeams()).toHaveLength(2);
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

describe("first render and every state without confirmed access: no section, no matches request", () => {
  it("the static page names no section and holds no data", () => {
    const dom = new JSDOM(PAGE_HTML);
    dom.window.document.querySelectorAll("style, script").forEach((el) => el.remove());
    const text = dom.window.document.body.textContent ?? "";
    expect(text).not.toMatch(/URBANO Score|Partido/);
    expect(dom.window.document.getElementById("portal")!.children.length).toBe(0);
    expect((dom.window.document.getElementById("btn-signout") as HTMLElement).hidden).toBe(true);
  });

  it("while the session is unresolved the screen only says it is checking, and a sign-in library that never answers ends closed", async () => {
    const page = openPortal({ config: new Promise<Reply>(() => {}), holdTimers: true, session: person("op", { classes: ["OPERATIONAL"] }) });
    await pause(20);
    expect(page.gate()).toBe("Comprobando acceso…");
    expect(page.section()).toBeNull();
    expect(page.count(ACCESS) + page.count(MATCHES)).toBe(0);
    page.fireHeldTimers();
    await gateIs(page, /No se pudo comprobar/);
    expect(page.section()).toBeNull();
  });

  it("signed out: a sign-in prompt and no administrative request", async () => {
    const page = openPortal({ session: null });
    await gateIs(page, /Inicia sesión/);
    await pause(20);
    expect(page.count(ACCESS) + page.count(MATCHES)).toBe(0);
    expect(page.section()).toBeNull();
    expect(page.signOutButton().hidden).toBe(true);
  });

  it("a verified identity without a Gaming Member: no administrative request, and sign out is offered", async () => {
    const page = openPortal({ session: person("sin-perfil", { member: false }) });
    await gateIs(page, /no tiene un perfil/);
    await pause(20);
    expect(page.count(ACCESS) + page.count(MATCHES)).toBe(0);
    expect(page.section()).toBeNull();
    expect(page.signOutButton().hidden).toBe(false);
  });
});

describe("sign-in through the shared component, login only (Auth client is a double)", () => {
  it("offers no account creation, asks for no return destination, requests no code, and opens the section once the password sign-in is accepted", async () => {
    const staff = person("staff", { classes: ["OPERATIONAL"] });
    const page = openPortal({ session: null });
    await gateIs(page, /Inicia sesión/);
    await page.until(() => (page.doc.getElementById("btn-signin") as HTMLElement).style.visibility === "", "the sign-in button");
    page.click("#btn-signin");
    const panel = page.doc.querySelector("[data-urbano-signin-panel]") as HTMLElement;
    expect(panel.textContent).not.toMatch(/Create account/i);
    // The portal panel opens on email and password: no account creation, no code to ask for, no link to the administration portal itself.
    expect(panel.querySelector("[data-password]")).not.toBeNull();
    for (const gone of ["[data-send]", "[data-code]", "[data-switch-mode]", "[data-admin-access]"]) expect(panel.querySelector(gone), gone).toBeNull();
    (panel.querySelector("[data-contact]") as HTMLInputElement).value = "staff@example.test";
    (panel.querySelector("[data-password]") as HTMLInputElement).value = "synthetic-portal-password";
    // A refused password signs nobody in and opens nothing.
    page.click("[data-urbano-signin-panel] [data-password-submit]");
    await page.until(() => page.passwordLogins.length === 1, "the first password attempt");
    await pause(20);
    expect(page.section()).toBeNull();
    expect(page.count(ACCESS) + page.count(MATCHES)).toBe(0);
    // The accepted one opens the section.
    (panel.querySelector("[data-password]") as HTMLInputElement).value = "synthetic-portal-password";
    page.setPasswordSession(staff);
    page.click("[data-urbano-signin-panel] [data-password-submit]");
    await loaded(page);
    expect(page.passwordLogins).toEqual([
      { email: "staff@example.test", password: "synthetic-portal-password" },
      { email: "staff@example.test", password: "synthetic-portal-password" },
    ]);
    expect(page.otp).toEqual([]); // no code was ever requested, so there was no return destination to ask for either
    expect(panel.style.display).toBe("none"); // the window closes itself once the sign-in is accepted
    expect((page.doc.querySelector("[data-urbano-signin-backdrop]") as HTMLElement).style.display).toBe("none");
    expect(page.names()).toEqual(LISTED);
  });
});

describe("finished matches are not offered", () => {
  const row = (matchId: string, extra: Record<string, unknown>) => ({
    matchId, homeTeamId: "h", awayTeamId: "a", competition: "Liga", kickoffAt: "2026-11-01T00:00:00.000Z", cancelledAt: null, ...extra,
  });
  const listing: Reply = {
    status: 200,
    body: {
      teams: [{ teamId: "h", name: "Local" }, { teamId: "a", name: "Visitante" }],
      matches: [row("waiting", {}), row("done", { finalized: true }), row("off", { cancelledAt: "2026-10-01T00:00:00.000Z" })],
    },
  };
  const labels = (page: Portal) => Array.from(page.doc.querySelectorAll("#match-select option")).slice(1).map((o) => o.textContent ?? "");

  it("offers a played match without a result, and the finished ones only when asked", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), matches: () => listing });
    await loaded(page);
    expect(labels(page)).toHaveLength(1);
    expect(labels(page)[0]).toContain("falta el resultado");
    expect(page.status()).toBe("1 partido pendiente. Terminados sin mostrar: 2.");

    page.click("#show-done");
    expect(labels(page)).toHaveLength(3);
    expect(labels(page).join("|")).toContain("terminado");
    expect(labels(page).join("|")).toContain("cancelado");
    expect(page.status()).toBe("1 partido pendiente.");

    page.click("#show-done");
    expect(labels(page)).toHaveLength(1);
  });
});

describe("access by authority class — real routes, in-memory repositories", () => {
  it.each(CLASSES)("a member holding only %s sees URBANO Score and reads the matches", async (authorityClass) => {
    const page = openPortal({ session: person("uno", { classes: [authorityClass] }) });
    await loaded(page);
    expect(page.doc.querySelector("#tab-score")!.textContent).toBe("Score");
    expect(page.names()).toEqual(LISTED);
    expect(page.status()).toBe("1 partido pendiente.");
    const matchesCall = page.calls.find((c) => c.url === MATCHES)!;
    expect(matchesCall).toMatchObject({ method: "GET", cache: "no-store", authorization: "Bearer token-uno" });
    expect(page.calls.find((c) => c.url === ACCESS)).toMatchObject({ cache: "no-store", authorization: "Bearer token-uno" });
    // the default view: no query string is ever added
    expect(page.calls.filter((c) => c.url.startsWith(MATCHES)).every((c) => c.url === MATCHES)).toBe(true);
    // the classes are a navigation signal only: never on screen, never stored
    expect(page.doc.documentElement.outerHTML).not.toMatch(/data-[a-z-]*=("|')(OPERATIONAL|CONSEQUENTIAL_FINALIZER|PRODUCT_GOVERNANCE)/);
    expect(page.screenText()).not.toMatch(/OPERATIONAL|CONSEQUENTIAL_FINALIZER|PRODUCT_GOVERNANCE/);
    expect(page.storageWrites.filter(([k, v]) => /OPERATIONAL|FINALIZER|GOVERNANCE|Alpha|Beta/.test(k + v))).toEqual([]);
  });

  it("a member without any class gets no section and no matches request", async () => {
    const page = openPortal({ session: person("nadie", { classes: [] }) });
    await gateIs(page, /No autorizado/);
    await pause(20);
    expect(page.count(MATCHES)).toBe(0);
    expect(page.section()).toBeNull();
  });

  it("the hint never replaces the matches check: a stale hint is refused by the matches route and the section goes", async () => {
    const page = openPortal({ session: person("nadie", { classes: [] }), access: () => OK_ACCESS });
    await gateIs(page, /ya no está disponible/);
    expect(page.count(MATCHES)).toBe(1);
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
  });

  it("keeps the route's default filtering: an excluded fixture match is not listed", async () => {
    const excluded = EFFECTIVE_FIXTURE_EXCLUSION.matches[0];
    expect(excluded).toBeTruthy();
    const list = world.repo.listMatches.bind(world.repo);
    world.repo.listMatches = async () => [...(await list()), { ...(await list())[0], matchId: excluded }];
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }) });
    await loaded(page);
    expect(page.names()).toEqual(LISTED);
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
    page.click("#btn-matches-refresh");
    await gateIs(page, /ya no está disponible/);
    expect(page.section()).toBeNull();
    expect(page.portalText()).toBe("");
    expect(page.doc.activeElement?.id).toBe("gate-title");
    await pause(30);
    expect(page.count(MATCHES)).toBe(2);
    expect(page.count(ACCESS)).toBe(1);
  });

  it("a token the server no longer accepts (401) closes the section the same way", async () => {
    const page = await loadedStaff();
    world.tokens.delete("token-uno");
    page.click("#btn-matches-refresh");
    await gateIs(page, /ya no está disponible/);
    expect(page.portalText()).toBe("");
  });

  it("checking again after revocation answers no access", async () => {
    const page = await loadedStaff();
    world.grants.set("member-uno", new Set());
    page.click("#btn-matches-refresh");
    await gateIs(page, /ya no está disponible/);
    page.click("#btn-gate-retry");
    await gateIs(page, /No autorizado/);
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
    expect(page.count(MATCHES)).toBe(0);
  });

  it("a 401 from the access route is reported as a session the server did not accept", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), access: () => ({ status: 401, body: {} }) });
    await gateIs(page, /no aceptó tu sesión/);
    expect(page.count(MATCHES)).toBe(0);
  });

  it("an access request that never answers times out closed", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), access: () => "hang", holdTimers: true });
    await page.until(() => page.count(ACCESS) === 1, "the access request");
    await pause(5);
    page.fireHeldTimers();
    await gateIs(page, /No se pudo comprobar/);
    expect(page.count(MATCHES)).toBe(0);
  });

  it("loading, then empty", async () => {
    const answer = deferred<Reply>();
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), matches: () => answer.promise });
    await page.until(() => page.count(MATCHES) === 1, "the matches request");
    expect(page.status()).toBe("Cargando partidos…");
    expect(page.names()).toEqual([]);
    answer.resolve({ status: 200, body: { teams: [], matches: [] } });
    await page.until(() => page.status() === "No hay partidos cargados.", "the empty state");
  });

  const match = { matchId: "m", homeTeamId: "h", awayTeamId: "a", competition: "Liga", kickoffAt: "2026-11-01T00:00:00.000Z" };
  const badMatches: Array<[string, Reply]> = [
    ["{}", { status: 200, body: {} }],
    ["matches null", { status: 200, body: { teams: [], matches: null } }],
    ["no teams", { status: 200, body: { matches: [] } }],
    ["an entry without teams", { status: 200, body: { teams: [], matches: [{ matchId: "m" }] } }],
    ["an unreadable date", { status: 200, body: { teams: [], matches: [{ ...match, kickoffAt: "mañana" }] } }],
    ["a blank team name", { status: 200, body: { teams: [{ teamId: "h", name: " " }], matches: [] } }],
    ["one good and one broken entry", { status: 200, body: { teams: [], matches: [match, null] } }],
    ["not JSON", { status: 200, text: "oops" }],
    ["500", { status: 500, body: { error: "boom" } }],
    ["a network failure", "reject"],
  ];
  it.each(badMatches)("matches answer %s shows a safe error with no data", async (_label, reply) => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), matches: () => reply });
    await page.until(() => /No se pudieron cargar los partidos/.test(page.status()), "the error state");
    expect(page.names()).toEqual([]);
    expect(page.section()).not.toBeNull();
    expect(page.doc.querySelector("#btn-matches-refresh")!.getAttribute("aria-disabled")).toBeNull();
  });

  it("a matches request that never answers times out with no data, and the button works again", async () => {
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), matches: () => "hang", holdTimers: true });
    await page.until(() => page.count(MATCHES) === 1, "the matches request");
    await pause(5);
    page.fireHeldTimers();
    await page.until(() => /No se pudieron/.test(page.status()), "the timeout state");
    expect(page.names()).toEqual([]);
    page.setMatches(() => OK_MATCHES("Alpha FC"));
    page.click("#btn-matches-refresh");
    await page.until(() => page.names().length === 1, "the retry");
  });
});

describe("names are text, never markup", () => {
  it("renders a hostile team name literally: nothing is parsed and nothing runs", async () => {
    await seed(HOSTILE);
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }) });
    await loaded(page);
    await pause(20);
    expect(page.names()).toEqual([HOSTILE + " vs Beta FC"]);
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
    await gateIs(page, /No autorizado/);
    await pause(30);
    expect(page.doc.querySelector("#portal > :not(#access-request)")).toBeNull(); // only the request card, nothing of the portal
    expect(page.count(MATCHES)).toBe(1);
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
    expect(page.calls.filter((c) => c.url === MATCHES).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-dos"]);
  });

  it("a late teams answer for the previous account is discarded", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const dos = person("dos", { classes: [] });
    const late = deferred<Reply>();
    const page = openPortal({ session: uno, matches: () => late.promise });
    await page.until(() => page.count(MATCHES) === 1, "uno's matches request");
    page.setMatches(undefined);
    page.emit(dos);
    late.resolve(OK_MATCHES("Secreto de uno"));
    await gateIs(page, /No autorizado/);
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
    expect(page.count(MATCHES)).toBe(0);
  });

  it("a change made elsewhere and not yet announced still discards the answer", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const dos = person("dos", { classes: [] });
    const late = deferred<Reply>();
    const page = openPortal({ session: uno, matches: () => late.promise });
    await page.until(() => page.count(MATCHES) === 1, "uno's matches request");
    await pause(20); // the client's initial event has been delivered: the next change is not announced to anyone
    page.setSilently(dos); // the stored session changed, no event yet
    late.resolve(OK_MATCHES("Secreto de uno"));
    await gateIs(page, /No autorizado/);
    expect(page.screenText()).not.toMatch(/Secreto de uno/);
    expect(page.calls.filter((c) => c.url === ACCESS).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-dos"]);
  });

  it("a token refresh for the same person changes nothing", async () => {
    const uno = person("uno", { classes: ["OPERATIONAL"] });
    const page = openPortal({ session: uno });
    await loaded(page);
    page.emit({ ...uno }, "TOKEN_REFRESHED");
    await pause(30);
    expect(page.names()).toEqual(LISTED);
    expect(page.count(ACCESS)).toBe(1);
    expect(page.count(MATCHES)).toBe(1);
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
    ["no access (403)", { session: () => person("nadie", { classes: [] }) }, /No autorizado/],
    ["session not accepted (401)", { access: { status: 401, body: {} } as Reply }, /no aceptó tu sesión/],
    ["access could not be checked", { access: { status: 500, body: {} } as Reply }, /No se pudo comprobar el acceso/],
    ["matches refused", { matches: { status: 403, body: {} } as Reply }, /ya no está disponible/],
  ] as Array<[string, { session?: () => Session; access?: Reply; matches?: Reply }, RegExp]>)(
    "is there on the %s notice and signs out from it",
    async (_label, scenario, notice) => {
      const page = openPortal({
        session: (scenario.session ?? staff)(),
        access: scenario.access ? () => scenario.access! : undefined,
        matches: scenario.matches ? () => scenario.matches! : undefined,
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
    expect(page.calls.filter((c) => c.url === MATCHES).map((c) => c.authorization)).toEqual(["Bearer token-uno", "Bearer token-uno", "Bearer token-dos"]);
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
    const profile = world.members.get(uid("uno"))!;
    world.members.delete(uid("uno"));
    page.emit({ ...uno }, "SIGNED_IN");
    await page.until(() => notices === 1, "the first change notice");
    world.members.set(uid("uno"), profile);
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

  it("does not confirm sign-out after a successful empty session read without SIGNED_OUT", async () => {
    const page = await signedIn();
    const before = page.emptySessionReads();
    page.setSignOut(async () => { page.setSilently(null); return FAILED_SIGN_OUT(); });

    pressSignOut(page);
    await unconfirmed(page);
    expect(page.emptySessionReads()).toBeGreaterThan(before);
    expect(page.refusedSessionReads()).toBe(0);
    expect(page.section()).toBeNull();
    expect(page.signOutButton().textContent).toBe("Reintentar cierre de sesión");
  });

  it("keeps the portal closed and retryable when the post-sign-out session read fails", async () => {
    const page = await signedIn();
    const before = page.refusedSessionReads();
    page.setSignOut(async () => { page.setUnreadable(true); return FAILED_SIGN_OUT(); });

    pressSignOut(page);
    await unconfirmed(page);
    expect(page.refusedSessionReads()).toBeGreaterThan(before);
    expect(page.emptySessionReads()).toBe(0);
    expect(page.section()).toBeNull();
    expect(page.signOutButton().textContent).toBe("Reintentar cierre de sesión");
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
    "a matches answer that arrives after the click is cancelled and never drawn (sign-out %s)",
    async (outcome, signOut) => {
      const late = deferred<Reply>();
      const page = openPortal({ session: staff(), matches: () => late.promise, signOut });
      await page.until(() => page.count(MATCHES) === 1, "the matches request");
      await pause(20);
      const request = page.calls.find((c) => c.url === MATCHES)!;
      expect(request.signal!.aborted).toBe(false);
      pressSignOut(page);
      expect(request.signal!.aborted).toBe(true);
      late.resolve(OK_MATCHES("Secreto de uno"));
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
    expect(page.count(MATCHES)).toBe(0);
  });

  it("while unconfirmed, another account signing in is served as itself", async () => {
    const dos = person("dos", { classes: [] });
    const page = await signedIn({ signOut: FAILED_SIGN_OUT });
    pressSignOut(page);
    await unconfirmed(page);
    page.emit(dos);
    await gateIs(page, /No autorizado/);
    expect(page.doc.querySelector("#portal > :not(#access-request)")).toBeNull(); // only the request card, nothing of the portal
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
    expect(page.names()).toEqual(LISTED);
    expect(page.signOutButton().textContent).toBe("Cerrar sesión");
  });
});

// ---- match day: result, winners, handover ----------------------------------------------------------------------------------------

const both = () => person("jefa", { classes: ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER"] });
const isTrue = (page: Portal, predicate: () => boolean, label: string) => page.until(predicate, label);
const saying = (page: Portal, id: string, pattern: RegExp) => page.until(() => pattern.test(page.text("#" + id)), id + " saying " + pattern);
const ready = (page: Portal) => page.until(() => page.shown("btn-save"), "the result form");

async function openedMatch(session: Session = both(), options: Options = {}) {
  const page = openPortal({ session, ...options });
  await loaded(page);
  page.choose(fixture.match);
  await ready(page);
  return page;
}

// 1-0, scored by the home scorer at minute 23.
function typeResult(page: Portal, home = "1", away = "0") {
  page.type("r-home", home);
  page.type("r-away", away);
  if (!page.doc.querySelector(".goal")) page.control("btn-goal-add").click();
  const goal = page.doc.querySelector(".goal")!;
  (goal.querySelector(".goal-player") as HTMLSelectElement).value = fixture.scorer;
  (goal.querySelector(".goal-minute") as HTMLInputElement).value = "23";
}

function addGoal(page: Portal, minute: string) {
  page.control("btn-goal-add").click();
  const goal = Array.from(page.doc.querySelectorAll(".goal")).at(-1)!;
  (goal.querySelector(".goal-player") as HTMLSelectElement).value = fixture.scorer;
  (goal.querySelector(".goal-minute") as HTMLInputElement).value = minute;
}

async function finalized(page: Portal) {
  typeResult(page);
  page.control("btn-finalize").click();
  await saying(page, "result-message", /^Finalizado/);
}

const finalizedResult = () => world.repo.getCurrentFinalizedMatchResult(fixture.match);
const prizes = () => world.repo.listQualificationDetailsForActivation(fixture.activation);
const redeemButton = (page: Portal) => page.doc.querySelector<HTMLButtonElement>("[data-redeem]")!;
const LOST_AFTER_SAVING: Script = async (_token, real): Promise<Reply> => { await real(); return "reject"; };
const FAILED_BEFORE_SAVING: Script = () => ({ status: 500, text: "" });

describe("URBANO Score: entering and finalizing a result", () => {
  it("lists the two teams' players for each goal and creates no team or player", async () => {
    const page = await openedMatch();
    page.control("btn-goal-add").click();
    const options = () => Array.from(page.doc.querySelectorAll(".goal-player option")).map((o) => o.textContent);
    expect(options()).toEqual(["Goleador…", "Vinicius"]);
    const side = page.doc.querySelector<HTMLSelectElement>(".goal-team")!;
    side.value = side.options[1].value;
    side.dispatchEvent(new page.win.Event("change"));
    expect(options()).toEqual(["Goleador…", "Pedri"]);
    expect(page.doc.querySelector("#team-name, #player-name")).toBeNull();
    expect(page.calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("saves a draft without finalizing it", async () => {
    const page = await openedMatch();
    typeResult(page);
    page.control("btn-save").click();
    await saying(page, "result-message", /Borrador guardado/);
    expect(await world.repo.getDraftMatchResult(fixture.match)).toMatchObject({ homeScore: 1, awayScore: 0 });
    expect(await finalizedResult()).toBeNull();
    expect(page.confirms).toEqual([]);
  });

  it("finalizing saves what is typed, asks with that content, and shows who won with their email", async () => {
    await predictor("gm-maria", "María", "maria@example.test");
    const page = await openedMatch();
    await finalized(page);
    expect(page.confirms).toHaveLength(1);
    expect(page.confirms[0]).toContain("Alpha FC 1 – 0 Beta FC");
    expect(page.confirms[0]).toContain("23' Vinicius");
    expect(await finalizedResult()).toMatchObject({ homeScore: 1, awayScore: 0 });
    await isTrue(page, () => page.rows().length === 1, "the winner");
    expect(page.rows()[0].textContent).toContain("María");
    expect(page.rows()[0].textContent).toContain("maria@example.test");
    expect(page.text("#winners-status")).toBe("1 ganador · 1 por entregar");
    expect(page.rows()[0].querySelector("a.write-mail")!.getAttribute("href")).toBe("mailto:maria@example.test");
    page.control("btn-copy-all").click();
    await isTrue(page, () => page.copied.length === 1, "the copy");
    expect(page.copied).toEqual(["maria@example.test"]);
  });

  it("answering no to the question finalizes nothing and keeps the draft", async () => {
    const page = await openedMatch();
    page.setConfirm(false);
    typeResult(page);
    page.control("btn-finalize").click();
    await saying(page, "result-message", /No se finalizó nada/);
    expect(await finalizedResult()).toBeNull();
    expect(page.count(FINALIZE(fixture.match))).toBe(0);
  });

  it("sends nothing when the form is incomplete", async () => {
    const page = await openedMatch();
    page.control("btn-finalize").click();
    await saying(page, "result-message", /marcador/);
    typeResult(page);
    (page.doc.querySelector(".goal-minute") as HTMLInputElement).value = "";
    page.control("btn-save").click();
    await saying(page, "result-message", /minuto/);
    expect(page.calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("a correction needs a reason", async () => {
    const page = await openedMatch();
    await finalized(page);
    await isTrue(page, () => page.control("btn-finalize").textContent === "Finalizar corrección", "the correction button");
    expect(page.blocked("btn-finalize")).toBe(true); // nothing changed yet
    page.type("r-home", "2");
    page.control("btn-finalize").click();
    await saying(page, "result-message", /suman 1 – 0 y el marcador dice 2 – 0/);
    addGoal(page, "54");
    page.control("btn-finalize").click();
    await saying(page, "result-message", /necesita un motivo/);
    expect(page.count(FINALIZE(fixture.match))).toBe(1);
    page.type("r-reason", "Gol mal anotado");
    page.control("btn-finalize").click();
    await saying(page, "result-message", /Corrección finalizada/);
    expect(await finalizedResult()).toMatchObject({ homeScore: 2 });
  });

  it("does not save over a result that changed meanwhile, and keeps what was typed", async () => {
    const page = await openedMatch();
    const elsewhere = await openedMatch(person("otra", { classes: ["OPERATIONAL"] }));
    elsewhere.type("r-home", "0");
    elsewhere.type("r-away", "0");
    elsewhere.control("btn-save").click();
    await saying(elsewhere, "result-message", /Borrador guardado/);
    typeResult(page);
    page.control("btn-save").click();
    await saying(page, "result-message", /cambió mientras/);
    expect(page.field("r-home").value).toBe("1");
    expect(page.shown("btn-save")).toBe(false);
    expect(page.shown("btn-result-reload")).toBe(true);
    expect(await world.repo.getDraftMatchResult(fixture.match)).toMatchObject({ homeScore: 0 });
  });

  it.each([
    ["was recorded", LOST_AFTER_SAVING, /sí quedó finalizado/, true],
    ["was not recorded", FAILED_BEFORE_SAVING, /todavía no lo muestra/, false],
  ] as Array<[string, Script, RegExp, boolean]>)(
    "a finalize whose answer is lost is never resent by itself: checking says it %s",
    async (_label, script, outcome, recorded) => {
      const page = await openedMatch(both(), { scripts: { finalize: script } });
      typeResult(page);
      page.control("btn-finalize").click();
      await saying(page, "result-message", /No se sabe si quedó finalizado/);
      await pause(30);
      expect(page.count(FINALIZE(fixture.match))).toBe(1);
      expect(page.shown("btn-finalize")).toBe(false);
      expect(page.shown("btn-save")).toBe(false);
      page.control("btn-result-check").click();
      await saying(page, "result-message", outcome);
      expect((await finalizedResult()) !== null).toBe(recorded);
      expect(page.count(FINALIZE(fixture.match))).toBe(1);
    }
  );

  it("without the finalizer class there is no finalize and no handover", async () => {
    const page = await openedMatch(person("op", { classes: ["OPERATIONAL"] }));
    expect(page.shown("btn-save")).toBe(true);
    expect(page.shown("btn-finalize")).toBe(false);
  });

  it("a member who may only read sees no way to write", async () => {
    const page = openPortal({ session: person("lector", { classes: ["PRODUCT_GOVERNANCE"] }) });
    await loaded(page);
    page.choose(fixture.match);
    await saying(page, "result-state", /no hay resultado/);
    for (const id of ["btn-save", "btn-finalize", "btn-goal-add"]) expect(page.shown(id), id).toBe(false);
    expect(page.field("r-home").disabled).toBe(true);
  });

  it("a withdrawn permission takes the actions away at the refused write", async () => {
    const page = await openedMatch(person("op", { classes: ["OPERATIONAL", "PRODUCT_GOVERNANCE"] }));
    world.grants.set("member-op", new Set(["PRODUCT_GOVERNANCE"]));
    typeResult(page);
    page.control("btn-save").click();
    await saying(page, "result-message", /rechazó el guardado/);
    await isTrue(page, () => !page.shown("btn-save"), "the save button to go");
    expect(await world.repo.getDraftMatchResult(fixture.match)).toBeNull();
  });

  it("two presses send one save", async () => {
    const page = await openedMatch();
    typeResult(page);
    page.control("btn-save").click();
    page.control("btn-save").click();
    await saying(page, "result-message", /Borrador guardado/);
    expect(page.of("POST", RESULT(fixture.match))).toHaveLength(1);
  });

  it("another account's token never carries a write typed under the previous one", async () => {
    const page = await openedMatch();
    typeResult(page);
    page.setSilently(person("otra", { classes: CLASSES }));
    page.control("btn-save").click();
    await pause(40);
    expect(page.calls.filter((c) => c.method === "POST")).toEqual([]);
  });
});

describe("URBANO Score: winners and handover", () => {
  async function withWinner(options: Options = {}) {
    await predictor("gm-maria", "María", "maria@example.test");
    const page = await openedMatch(both(), options);
    await finalized(page);
    await isTrue(page, () => page.rows().length === 1, "the winner");
    return page;
  }

  it("asks before recording a handover and records it once", async () => {
    const page = await withWinner();
    page.setConfirm(false);
    redeemButton(page).click();
    await pause(20);
    expect((await prizes())[0].redeemedAt).toBeNull();
    page.setConfirm(true);
    redeemButton(page).click();
    await saying(page, "winners-message", /Entrega registrada/);
    expect((await prizes())[0].redeemedAt).not.toBeNull();
    expect(page.rows()[0].textContent).toContain("Entregado");
    expect(page.doc.querySelector("[data-redeem]")).toBeNull();
  });

  it.each([
    ["recorded", LOST_AFTER_SAVING, /Figura como entregado/],
    ["not recorded", FAILED_BEFORE_SAVING, /no figura como entregado/],
  ] as Array<[string, Script, RegExp]>)(
    "a handover whose answer is lost says not to deliver until checked (%s)",
    async (_label, script, outcome) => {
      const page = await withWinner({ scripts: { redeem: script } });
      redeemButton(page).click();
      await saying(page, "winners-message", /No lo entregues/);
      // unless the server's list already shows it, the row offers only the check
      expect(page.doc.querySelector("[data-redeem]")).toBeNull();
      (page.doc.querySelector('[data-write="check"]') as HTMLButtonElement).click();
      await saying(page, "winners-message", outcome);
    }
  );

  it("shows the winners even when the emails cannot be read, and says so", async () => {
    world.emailsDown = true;
    await predictor("gm-maria", "María", "maria@example.test");
    const page = await openedMatch();
    await finalized(page);
    await isTrue(page, () => page.rows().length === 1, "the winner");
    expect(page.rows()[0].textContent).toContain("Sin correo disponible");
    expect(page.text("#winners-status")).toContain("No se pudieron leer los correos");
    expect(page.blocked("btn-copy-all")).toBe(true);
  });

  it("Score's own route never carries an email: only the owner's portal does", async () => {
    await predictor("gm-maria", "María", "maria@example.test");
    const page = await openedMatch();
    await finalized(page);
    const staff = person("staff", { classes: CLASSES });
    const response = await scoreQualificationsRoute(
      new Request("http://localhost/api/gaming/predictions/admin/qualifications?venueActivationId=" + fixture.activation, {
        headers: { Authorization: "Bearer " + staff.access_token },
      })
    );
    expect(response.status).toBe(200);
    expect(await response.text()).not.toMatch(/maria@example|memberEmail/);
  });

  it("a hostile member name is shown as text", async () => {
    await predictor("gm-x", HOSTILE, "x@example.test");
    const page = await openedMatch();
    await finalized(page);
    await isTrue(page, () => page.rows().length === 1, "the winner");
    expect(page.doc.querySelectorAll("#portal img, #portal script")).toHaveLength(0);
    expect(page.win.__xss).toBeUndefined();
  });
});

describe("one tab per experience", () => {
  const TOOLS = [
    ["poker", "/host.html?experience=poker&from=admin"],
    ["trivia", "/host.html?experience=trivia&from=admin"],
    ["quiz", "/host.html?experience=quiz&from=admin"],
    ["duel", "/host.html?experience=duel&from=admin"],
    ["minigames", "/sala.html"],
    ["voting", "/community-voting-round-operator.html"],
    ["competitions", "/competitions-admin.html"],
  ];
  const visible = (page: Portal) => Array.from(page.doc.querySelectorAll<HTMLElement>("#portal > :not(nav)")).filter((p) => !p.hidden).map((p) => p.id);

  it("shows one experience at a time, opening on the host applications", async () => {
    const page = openPortal({ session: both() });
    await page.until(() => !!page.section() && /partido/.test(page.status()), "the matches");
    expect(visible(page)).toEqual(["hosts"]);
    expect(Array.from(page.doc.querySelectorAll("#portal nav button")).map((b) => b.id)).toEqual(
      ["hosts", "score", ...TOOLS.map(([id]) => id), "rooms"].map((id) => "tab-" + id)
    );
    expect(page.doc.querySelector("#tab-canje, a[href*='canje']")).toBeNull();
    for (const [id] of [["score"], ...TOOLS]) {
      page.click("#tab-" + id);
      expect(visible(page)).toEqual([id]);
      expect(page.doc.querySelector("#tab-" + id)!.getAttribute("aria-current")).toBe("page");
    }
  });

  it("each tab links only to its own tool, which exists, and asks it for nothing", async () => {
    const page = openPortal({ session: both() });
    await loaded(page);
    for (const [id, href] of TOOLS) {
      expect(Array.from(page.doc.querySelectorAll(`#${id} a`)).map((a) => a.getAttribute("href"))).toEqual([href]);
      expect(() => read("public" + href.split("?")[0])).not.toThrow();
    }
    expect(page.doc.querySelector("#score-panel a")!.getAttribute("href")).toBe("/predictions-admin.html");
    // above the three cards, where it is seen without scrolling past them
    expect(page.doc.querySelector("#score-panel")!.compareDocumentPosition(page.doc.querySelector("#match-select")!) & 4).toBe(4);
    expect(page.calls.filter((c) => !/^\/api\/gaming\/(config|auth-methods|member|admin-portal\/|host\/review)/.test(c.url))).toEqual([]);
  });

  it("no tab and no link without confirmed access", async () => {
    const page = openPortal({ session: person("nadie", { classes: [] }) });
    await gateIs(page, /No autorizado/);
    expect(page.doc.querySelector("#portal > :not(#access-request)")).toBeNull(); // only the request card
    expect(page.doc.querySelector("#portal nav, #portal a")).toBeNull();
  });

  it("the host page honours the portal's links", () => {
    for (const [experience, title] of [["trivia", "Host Trivia"], ["poker", "Host Poker"], ["quiz", "Host Quiz"], ["duel", "Host Duel"]]) {
      const dom = new JSDOM(read("public/host.html"), {
        url: "http://localhost/host.html?experience=" + experience,
        runScripts: "dangerously",
        virtualConsole: new VirtualConsole(),
        beforeParse(window) {
          const w = window as unknown as Record<string, any>;
          w.fetch = () => new Promise(() => {});
          w.eval(read("public/sessionSync.js"));
        },
      });
      openPages.push(dom);
      expect(dom.window.document.getElementById("preCreateTitle")!.textContent).toBe(title);
    }
  });
});

describe("host applications", () => {
  const reviewer = () => person("dueña", { classes: CLASSES });
  const cards = (page: Portal) => Array.from(page.doc.querySelectorAll<HTMLElement>("#hosts-list li"));
  const press = (page: Portal, label: string) => {
    const found = Array.from(page.doc.querySelectorAll<HTMLButtonElement>("#hosts button")).find((b) => b.textContent === label);
    if (!found) throw new Error("no button " + label + " — " + page.text("#hosts"));
    found.click();
  };
  const writeReason = (page: Portal, value: string) => {
    (page.doc.querySelector("#hosts-list input") as HTMLInputElement).value = value;
  };
  const posts = (page: Portal) => page.calls.filter((c) => c.method === "POST" && c.url.startsWith(HOSTS));

  async function apply(memberId: string, name: string, venueName = "Canchas La 10") {
    world.hostRepo.seedMember(memberId, name);
    return world.hostRepo.submitApplication(memberId, {
      venueName, cityArea: "Tegucigalpa", playingFields: 3, venueDescription: "Tres canchas sintéticas y dos torneos previos.",
      expectedWindow: "Enero 2027", expectedTeamCount: 8,
      contactName: "Persona de contacto", contactPhone: "+504 9999 9999", contactEmail: "contacto@example.com", venueAddress: "Colonia Palmira, Tegucigalpa",
      confirmAllAdults: true, confirmIndependentScorekeepers: true, confirmPilotExclusions: true,
    });
  }
  async function openedHosts(options: Options = {}) {
    const session = reviewer();
    world.hostRepo.seedGovernance("member-dueña");
    const page = openPortal({ session, ...options });
    await page.until(() => /solicitud/.test(page.text("#hosts-status")), "the applications");
    return page;
  }

  it("lists what is waiting, with its count on the tab, and approves it after asking", async () => {
    await apply("gm-luis", "Luis Pineda");
    const page = await openedHosts();
    expect(page.text("#tab-hosts")).toBe("Anfitriones (1)");
    expect(cards(page)[0].textContent).toMatch(/Luis Pineda.*Canchas La 10 · Tegucigalpa.*Enero 2027/s);
    expect(cards(page)[0].textContent).toMatch(/\+504 9999 9999.*contacto@example\.com.*Colonia Palmira/s); // URBANO can reach the applicant before deciding

    page.setConfirm(false);
    press(page, "Aprobar");
    expect(posts(page)).toHaveLength(0);

    page.setConfirm(true);
    press(page, "Aprobar");
    await page.until(() => /Solicitud aprobada: Luis Pineda/.test(page.text("#hosts-message")), "the approval");
    expect(world.hostRepo.capabilityStateFor("gm-luis")).toBe("AVAILABLE");
    expect(cards(page)).toHaveLength(0);
    expect(page.text("#tab-hosts")).toBe("Anfitriones");
  });

  it("rejecting needs a reason, and revoking an active host does too", async () => {
    await apply("gm-luis", "Luis Pineda");
    const page = await openedHosts();
    press(page, "Rechazar");
    press(page, "Confirmar rechazo");
    expect(posts(page)).toHaveLength(0);
    expect(page.text("#hosts-message")).toMatch(/Escribe el motivo/);
    press(page, "Cancelar");
    expect(page.doc.querySelector("#hosts-list input")).toBeNull();

    press(page, "Aprobar");
    await page.until(() => /aprobada/.test(page.text("#hosts-message")), "the approval");
    press(page, "Anfitriones activos");
    await page.until(() => cards(page).length === 1, "the active host");
    press(page, "Quitar acceso");
    writeReason(page, "Canceló el torneo");
    press(page, "Confirmar: quitar acceso");
    await page.until(() => /Acceso quitado/.test(page.text("#hosts-message")), "the revocation");
    expect(world.hostRepo.capabilityStateFor("gm-luis")).toBe("REVOKED");
    press(page, "Historial");
    await page.until(() => /Canceló el torneo/.test(page.text("#hosts-list")), "the history");
  });

  it("a member without the product permission is told so, and Score still works", async () => {
    await apply("gm-luis", "Luis Pineda");
    const page = openPortal({ session: both() });
    await page.until(() => /no tiene el permiso/.test(page.text("#hosts-status")), "the refusal");
    expect(cards(page)).toHaveLength(0);
    await loaded(page);
    expect(page.names()).toEqual(LISTED);
  });

  it("says so where the host programme is switched off", async () => {
    vi.stubEnv("BECOME_A_HOST_SCHEMA_READY", "");
    const page = openPortal({ session: reviewer() });
    await page.until(() => /todavía no está abierta/.test(page.text("#hosts-status")), "the closed notice");
  });

  it("an application already decided elsewhere is not decided again, and the screen catches up", async () => {
    const { publicCode } = await apply("gm-luis", "Luis Pineda");
    const page = await openedHosts();
    await world.hostRepo.decideApplication("member-dueña", publicCode, "REJECT", "Otro lo revisó");
    press(page, "Aprobar");
    await page.until(() => /la solicitud había cambiado/.test(page.text("#hosts-message")), "the conflict");
    expect(world.hostRepo.capabilityStateFor("gm-luis")).toBeNull();
    expect(cards(page)).toHaveLength(0);
  });

  it("a lost answer is not sent again by itself and is reported as unconfirmed", async () => {
    await apply("gm-luis", "Luis Pineda");
    const page = await openedHosts({ scripts: { decide: async (_token, real): Promise<Reply> => { await real(); return "reject"; } } });
    press(page, "Aprobar");
    await page.until(() => /No se pudo confirmar la aprobación de Luis Pineda/.test(page.text("#hosts-message")), "the doubt");
    expect(posts(page)).toHaveLength(1);
    expect(cards(page)).toHaveLength(0);
  });

  it("applicant text is shown as text", async () => {
    await apply("gm-x", HOSTILE);
    const page = await openedHosts();
    expect(cards(page)).toHaveLength(1);
    expect(page.doc.querySelectorAll("#portal img, #portal script")).toHaveLength(0);
    expect(page.win.__xss).toBeUndefined();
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
    const page = openPortal({ session: uno, matches: () => late.promise, portalSource: source });
    await page.until(() => page.count(MATCHES) === 1, "uno's matches request");
    await pause(20);
    page.setSilently(dos);
    late.resolve(OK_MATCHES("Secreto de uno"));
    await page.until(() => page.names().length === 1, "the leaked names");
    expect(page.screenText()).toMatch(/Secreto de uno/);
  });

  it("without the synchronous clear, the previous names are still on screen right after the change", async () => {
    const source = mutated("close();\n    if (!leaving) {\n      account = userId;", "if (!leaving) {\n      account = userId;");
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), portalSource: source });
    await loaded(page);
    page.emit(null);
    expect(page.names()).toEqual(LISTED);
  });

  it("without the closed-until-confirmed rule, a failed sign-out brings the section back", async () => {
    const source = mutated("if (!isGone(state)) return;", "");
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), signOut: FAILED_SIGN_OUT, portalSource: source });
    await loaded(page);
    await pause(20);
    pressSignOut(page);
    await loaded(page);
    expect(page.names()).toEqual(LISTED);
  });

  it("without the close at the click, the data is still on screen while Auth is asked", async () => {
    const source = mutated("close(); // the section, its data and its requests go before Auth is asked anything", "");
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), signOut: FAILED_SIGN_OUT, portalSource: source });
    await loaded(page);
    await pause(20);
    pressSignOut(page);
    expect(page.names()).toEqual(LISTED);
  });

  it("without the style rule, the shared Sign out link is offered next to the portal's control", async () => {
    const rule = ".account [data-urbano-signout] { display: none !important; }";
    expect(PAGE_HTML.split(rule).length - 1).toBe(1);
    const page = openPortal({ session: person("uno", { classes: ["OPERATIONAL"] }), pageHtml: PAGE_HTML.replace(rule, "") });
    await loaded(page);
    await page.until(() => !!page.doc.querySelector("[data-urbano-signout]"), "the shared link");
    expect(page.win.getComputedStyle(page.doc.querySelector("[data-urbano-signout]")!).display).not.toBe("none");
  });

  it("without the one-write lock, two presses send two saves", async () => {
    const source = mutated("if (writing || mine !== epoch) return;\n      writing = true;", "if (mine !== epoch) return;\n      writing = true;")
      .replace('if (blockedNow(saveButton) || !result || !canWrite) return;', "if (!result || !canWrite) return;");
    const page = await openedMatch(both(), { portalSource: source });
    typeResult(page);
    page.control("btn-save").click();
    page.control("btn-save").click();
    await page.until(() => page.of("POST", RESULT(fixture.match)).length === 2, "the second save");
  });

  it("without holding a lost finalize, it could be sent again before checking", async () => {
    const source = mutated("unsettled.set(current.id, { resultId: draft.id, label });", "");
    const page = await openedMatch(both(), { portalSource: source, scripts: { finalize: FAILED_BEFORE_SAVING } });
    typeResult(page);
    page.control("btn-finalize").click();
    await saying(page, "result-message", /No se sabe/);
    await isTrue(page, () => page.shown("btn-finalize"), "finalize offered again");
  });

  it("without holding a doubtful handover, it could be marked again before checking", async () => {
    await predictor("gm-maria", "María", "maria@example.test");
    const source = mutated("doubtfulPrizes.set(id, { label });", "");
    const page = await openedMatch(both(), { portalSource: source, scripts: { redeem: FAILED_BEFORE_SAVING } });
    await finalized(page);
    await isTrue(page, () => page.rows().length === 1, "the winner");
    redeemButton(page).click();
    await saying(page, "winners-message", /No lo entregues/);
    expect(redeemButton(page)).not.toBeNull();
  });
});

describe("my open rooms", () => {
  const room = { kind: "SESSION", id: "0b0e2a4c-1111-2222-3333-444455556666", roomCode: "AB12CD", experience: "TRIVIA", createdAt: "2026-12-14T18:00:00Z" };
  const rooms = (page: Portal) => Array.from(page.doc.querySelectorAll("#rooms-list li"));

  it("lists what the account opened, closes it after asking and reads the list again", async () => {
    let open = [room];
    const page = openPortal({
      session: both(),
      rooms: (call) => {
        if (call.method !== "POST") return { status: 200, body: { available: true, rooms: open } };
        open = [];
        return { status: 200, body: { closed: true } };
      },
    });
    await loaded(page);
    expect(page.calls.filter((c) => c.url.startsWith("/api/gaming/my-rooms"))).toHaveLength(0);
    page.click("#tab-rooms");
    await page.until(() => rooms(page).length === 1, "the room");
    expect(rooms(page)[0].textContent).toContain("Trivia · AB12CD");

    page.setConfirm(false);
    (rooms(page)[0].querySelector("button") as HTMLButtonElement).click();
    expect(page.calls.filter((c) => c.method === "POST" && c.url.startsWith("/api/gaming/my-rooms"))).toHaveLength(0);

    page.setConfirm(true);
    (rooms(page)[0].querySelector("button") as HTMLButtonElement).click();
    await page.until(() => /cerrada\. No tienes salas abiertas/.test(page.text("#rooms-status")), "the closing");
    const sent = page.calls.find((c) => c.method === "POST" && c.url === "/api/gaming/my-rooms/close")!;
    expect(JSON.parse(sent.body as string)).toEqual({ kind: "SESSION", id: room.id });
  });

  it("says so when the server does not keep the record yet", async () => {
    const page = openPortal({ session: both(), rooms: () => ({ status: 200, body: { available: false, rooms: [] } }) });
    await loaded(page);
    page.click("#tab-rooms");
    await page.until(() => /todavía no guarda/.test(page.text("#rooms-status")), "the notice");
    expect(rooms(page)).toHaveLength(0);
  });
});


describe("requests for access", () => {
  const repoWith = () => {
    const repo = new InMemoryAccessRequestRepository();
    repo.authority.set("member-dueña", new Set(["PRODUCT_GOVERNANCE"]));
    repo.names.set("ana", "Ana");
    return repo;
  };
  // The routes' own behaviour is tested in adminAccessRequests.test.ts; here they are answered from the same service so that the page is
  // driven through whole flows. The caller is whoever holds the token.
  const server = (repo: InMemoryAccessRequestRepository) => async (call: Call): Promise<Reply> => {
    const me = (call.authorization ?? "").replace(/^Bearer token-/, "");
    const [pathname, query] = call.url.split("?");
    const rest = pathname.split("/").slice(4);
    const reply = (body: unknown, status = 200): Reply => ({ status, body });
    try {
      if (rest.length === 0) {
        if (call.method === "GET") return reply({ request: await repo.latestFor(me) });
        return reply({ request: await submitAccessRequest(repo, me, JSON.parse(String(call.body))) }, 201);
      }
      if (rest[1] === "withdraw") return await withdrawAccessRequest(repo, me, rest[0]).then(() => reply({ ok: true }));
      if (rest[0] === "review" && rest.length === 1) {
        return repo.authority.get("member-" + me)?.has("PRODUCT_GOVERNANCE") ? reply({ requests: await repo.list(parseReviewView(new URLSearchParams(query).get("view"))) }) : reply({}, 403);
      }
      if (rest[0] === "review" && rest[2] === "decide") {
        const sent = JSON.parse(String(call.body));
        return reply({ request: await decideAccessRequest(repo, "member-" + me, rest[1], sent.decision, sent.reason) });
      }
    } catch (error) {
      const status = statusForAccessRequestError(error);
      if (status && error instanceof AccessRequestError) return reply({ error: error.message, code: error.code }, status);
      throw error;
    }
    return reply({}, 404);
  };
  // The page's member id is "member-<name>" in the double above, and the repository keys people by the same id.
  const asMember = (repo: InMemoryAccessRequestRepository) => (call: Call) => server(repo)(call);

  const field = (page: Portal, id: string, value: string) => {
    const element = page.doc.getElementById(id) as HTMLInputElement | HTMLTextAreaElement;
    element.value = value;
  };
  const submitForm = (page: Portal) => {
    const view = page.doc.defaultView as unknown as { Event: typeof Event };
    page.doc.getElementById("access-form")!.dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
  };
  const sent = (page: Portal) => page.calls.filter((c) => c.method === "POST" && c.url.startsWith("/api/gaming/admin-access"));

  it("an account without access sees «No autorizado» and the form, and nothing of the portal", async () => {
    const page = openPortal({ session: person("ana", { classes: [] }), requests: asMember(repoWith()) });
    await gateIs(page, /No autorizado/);
    await page.until(() => !!page.doc.getElementById("access-form"), "the form");
    expect(page.text("#gate-detail")).toMatch(/no tiene acceso administrativo/);
    expect(page.doc.querySelector("#portal nav")).toBeNull();
    expect(page.doc.querySelector("#tab-access")).toBeNull();
    expect(page.doc.getElementById("btn-gate-retry")).not.toBeNull(); // «Volver a comprobar», for after an approval
  });

  it("sends what was written, trimmed, and shows the request as waiting — then it can be taken back", async () => {
    const repo = repoWith();
    const page = openPortal({ session: person("ana", { classes: [] }), requests: asMember(repo) });
    await page.until(() => !!page.doc.getElementById("access-form"), "the form");

    field(page, "access-purpose", "corto");
    submitForm(page);
    expect(sent(page)).toHaveLength(0);
    expect(page.text("#access-request-status")).toMatch(/mínimo de caracteres/);

    field(page, "access-contact", "  ana@example.com  ");
    field(page, "access-purpose", "Registrar los resultados de los partidos del fin de semana.");
    field(page, "access-duration", "Este mes");
    submitForm(page);
    await page.until(() => !!page.doc.getElementById("btn-access-withdraw"), "the waiting state");
    expect(JSON.parse(String(sent(page)[0].body))).toEqual({
      contact: "ana@example.com",
      purpose: "Registrar los resultados de los partidos del fin de semana.",
      duration: "Este mes",
    });
    expect(page.text("#access-request")).toMatch(/en revisión/);
    expect(page.doc.getElementById("access-form")).toBeNull();

    page.click("#btn-access-withdraw");
    await page.until(() => !!page.doc.getElementById("access-form"), "the form again");
    expect(repo.rows[0].state).toBe("WITHDRAWN");
  });

  it("says why an earlier request was not approved, and offers a new one", async () => {
    const repo = repoWith();
    const { requestId } = await submitAccessRequest(repo, "ana", { contact: "ana@example.com", purpose: "Registrar los resultados de los partidos.", duration: "Un mes" });
    await decideAccessRequest(repo, "member-dueña", requestId, "REJECT", "Falta confirmar con el local.");
    const page = openPortal({ session: person("ana", { classes: [] }), requests: asMember(repo) });
    await page.until(() => !!page.doc.getElementById("access-form"), "the form");
    expect(page.text("#access-request")).toMatch(/no fue aprobada: Falta confirmar con el local\./);
  });

  it("an approved account is told to check again, and may ask again if the access was removed since", async () => {
    const repo = repoWith();
    const { requestId } = await submitAccessRequest(repo, "ana", { contact: "ana@example.com", purpose: "Registrar los resultados de los partidos.", duration: "Un mes" });
    await decideAccessRequest(repo, "member-dueña", requestId, "APPROVE", null);
    const page = openPortal({ session: person("ana", { classes: [] }), requests: asMember(repo) });
    await page.until(() => /fue aprobada/.test(page.text("#access-request")), "the approval notice");
    expect(page.doc.getElementById("access-form")).not.toBeNull(); // access since removed: asking again is allowed
  });

  it("a request that cannot be read leaves no form to send blind", async () => {
    const page = openPortal({ session: person("ana", { classes: [] }), requests: () => ({ status: 500, body: null }) });
    await gateIs(page, /No autorizado/);
    await page.until(() => /No se pudo comprobar tu solicitud/.test(page.text("#access-request-status")), "the notice");
    expect(page.doc.getElementById("access-form")).toBeNull();
  });

  it("only someone who governs the product has the tab; an operator does not", async () => {
    const operator = openPortal({ session: person("op", { classes: ["OPERATIONAL"] }), requests: asMember(repoWith()) });
    await operator.until(() => !!operator.doc.querySelector("#tab-hosts"), "the portal");
    expect(operator.doc.querySelector("#tab-access")).toBeNull();
    expect(operator.calls.some((c) => c.url.startsWith("/api/gaming/admin-access"))).toBe(false);
  });

  it("approves after asking, and rejecting needs a reason", async () => {
    const repo = repoWith();
    await submitAccessRequest(repo, "ana", { contact: "ana@example.com", purpose: "Registrar los resultados de los partidos.", duration: "Un mes" });
    const page = openPortal({ session: person("dueña", { classes: ["PRODUCT_GOVERNANCE"] }), requests: asMember(repo) });
    await page.until(() => page.text("#tab-access") === "Solicitudes de acceso (1)", "the count on the tab");
    page.click("#tab-access");
    await page.until(() => page.doc.querySelectorAll("#access-list li").length === 1, "the request");
    expect(page.text("#access-list")).toMatch(/Ana.*ana@example\.com.*Registrar los resultados.*Un mes/s);
    const press = (label: string) => (Array.from(page.doc.querySelectorAll<HTMLButtonElement>("#access button")).find((b) => b.textContent === label) as HTMLButtonElement).click();

    press("Rechazar");
    press("Confirmar rechazo");
    expect(page.text("#access-message")).toMatch(/motivo del rechazo/);
    expect(sent(page)).toHaveLength(0);

    page.setConfirm(false);
    press("Aprobar");
    expect(sent(page)).toHaveLength(0);

    page.setConfirm(true);
    press("Aprobar");
    await page.until(() => /Solicitud aprobada: Ana\./.test(page.text("#access-message")), "the approval");
    expect([...repo.authority.get("ana")!]).toEqual(["OPERATIONAL"]);
    expect(JSON.parse(String(sent(page)[0].body))).toEqual({ decision: "APPROVE" });
    expect(page.doc.querySelectorAll("#access-list li")).toHaveLength(0);
    expect(page.text("#tab-access")).toBe("Solicitudes de acceso");
  });
});

describe("URBANO Score: an NBA result in the portal", () => {
  async function nbaMatch() {
    const home = await createTeam(world.repo, { name: "Lakers", sport: "BASKETBALL" });
    const away = await createTeam(world.repo, { name: "Celtics", sport: "BASKETBALL" });
    const match = await createMatch(world.repo, {
      homeTeamId: home.teamId, awayTeamId: away.teamId, competition: "NBA", kickoffAt: soon(),
      predictionContract: "SCORE_NBA_WINNER_MARGIN_TOTAL_V1",
    });
    await setMatchActivityClassification(world.repo, match.matchId, "TRAINING", "gm-seed");
    return match.matchId;
  }

  it("takes only the final points, refuses a tie, and leaves a closed result as it is", async () => {
    const matchId = await nbaMatch();
    const page = openPortal({ session: both() });
    await loaded(page);
    page.choose(matchId);
    await ready(page);
    expect(page.shown("btn-goal-add")).toBe(false);
    expect(page.text("#result-note")).toBe("Puntos finales, contando la prórroga.");

    page.type("r-home", "100");
    page.type("r-away", "100");
    page.control("btn-finalize").click();
    await saying(page, "result-message", /no termina empatado/);

    page.type("r-home", "112");
    page.control("btn-finalize").click();
    await saying(page, "result-message", /^Finalizado/);
    expect(page.confirms[0]).toContain("Lakers 112 – 100 Celtics");
    expect(page.confirms[0]).not.toContain("Sin goles");
    expect(await world.repo.getCurrentFinalizedMatchResult(matchId)).toMatchObject({ homeScore: 112, awayScore: 100 });
    expect(page.shown("btn-save")).toBe(false);
    expect(page.shown("btn-finalize")).toBe(false);
    expect(page.text("#result-state")).toContain("no se puede corregir");
  });
});
