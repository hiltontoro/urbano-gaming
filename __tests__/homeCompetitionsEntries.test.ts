import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import * as jsdomModule from "jsdom";

const jsdom: typeof import("jsdom") = ((jsdomModule as any).default && (jsdomModule as any).default.JSDOM ? (jsdomModule as any).default : jsdomModule) as any;
const { JSDOM, VirtualConsole, requestInterceptor } = jsdom as any;

/**
 * The three Competitions doors of the Home (UG-CR-RPT-099B §4–§6, UG-CR-GATE-100 "HOME INTEGRATION CONTRACT"):
 *
 *   Explore Competitions  → /competitions.html          for everybody; the page it opens handles signing in and says plainly what it cannot show.
 *   Apply to Host Competitions → /become-a-host.html    written SHUT (no link, "Pronto"); opened only when the server's own answer is exactly { "available": true }.
 *   Organizer Access      → /competitions-admin.html    written HIDDEN, without an address; shown only to a signed-in person for whom the server's answer
 *                                                       is exactly { "organizerAccess": true }, and put away the moment that person changes.
 *
 * Proves, on the files as shipped:
 *   - the reader of the second answer (public/organizerAccess.js): the request it makes, that it believes only the exact documented answer, that it never
 *     throws, never asks without a token, and gives up after four seconds or when the caller does;
 *   - the Home run whole in jsdom with its REAL scripts (language module, shared sign-in client, both readers) and only the network and the Supabase client
 *     faked: what a visitor, a member who is not an organizer and an organizer see, in both languages; that every answer other than the documented "yes" leaves the
 *     doors as written; that the three doors do not depend on one another; that nothing is asked of the server for a visitor except whether applications are open;
 *     that the answer of one person is never shown to another (sign-out, a different person, a late answer, a token refresh, coming back from the cache);
 *   - privacy: the Home asks for no list of competitions of any kind, so a private (invitation-only) tournament has nothing on this page to be found through.
 *
 * Limits, stated plainly: jsdom does not lay a page out; the look of the block (and its 320 px width) is measured in a real browser, and its CSS is pinned here as text.
 * The route that answers "organizerAccess" (who is an organizer) is tested where it lives (__tests__/competitionsOrganizerAccess*.test.ts and its contract suite).
 */

const PUBLIC = path.join(process.cwd(), "public");
const read = (file: string) => readFileSync(path.join(PUBLIC, file), "utf8");
const HOME = read("index.html");
const READER_SOURCE = read("organizerAccess.js");
const ACCESS_URL = "/api/gaming/competitions/organizer-access";
const AVAILABILITY_URL = "/api/gaming/host/availability";
const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------------------------------------------
// The reader: public/organizerAccess.js
// ---------------------------------------------------------------------------------------------------------------------------------

interface Sent { url: string; init: any }
const json = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

function loadReader(respond: (sent: Sent) => unknown) {
  const sent: Sent[] = [];
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const sandbox: any = {
    AbortController,
    fetch: (url: string, init: any) => { const one = { url, init }; sent.push(one); return Promise.resolve().then(() => respond(one)); },
    setTimeout: (fn: () => void, ms: number) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimeout: (timer: any) => { if (timer) timer.cleared = true; },
  };
  sandbox.window = sandbox;
  const before = new Set(Object.keys(sandbox));
  vm.runInNewContext(READER_SOURCE, sandbox);
  const added = Object.keys(sandbox).filter((key) => !before.has(key));
  return { reader: sandbox.OrganizerAccess as { resolve(token?: unknown, signal?: AbortSignal): Promise<boolean> }, sent, timers, sandbox, added };
}
/** A request that never answers by itself: it ends only when its signal is aborted (also if that already happened by the time it is looked at). */
const abortable = ({ init }: Sent) => new Promise((_, reject) => {
  if (init.signal.aborted) reject(new Error("aborted"));
  else init.signal.addEventListener("abort", () => reject(new Error("aborted")));
});

describe("the Organizer Access reader (public/organizerAccess.js) believes only the exact documented answer", () => {
  it("resolves true only for HTTP 200 with exactly { organizerAccess: true }, and asks the way the contract says: GET, bearer token, no cookies, no cache", async () => {
    const { reader, sent, timers } = loadReader(() => json(200, { organizerAccess: true }));
    expect(await reader.resolve("token-abc")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(ACCESS_URL);
    expect(sent[0].init.method).toBe("GET");
    expect(sent[0].init.cache).toBe("no-store");
    expect(sent[0].init.credentials).toBe("omit");
    expect(sent[0].init.headers).toEqual({ Accept: "application/json", Authorization: "Bearer token-abc" });
    expect(sent[0].init.body).toBeUndefined();
    expect(timers.map((timer) => [timer.ms, timer.cleared])).toEqual([[4000, true]]); // a four-second limit, put away once answered
  });

  const WRONG: Array<[string, unknown]> = [
    ["false", json(200, { organizerAccess: false })],
    ["the string 'true'", json(200, { organizerAccess: "true" })],
    ["the number 1", json(200, { organizerAccess: 1 })],
    ["null", json(200, { organizerAccess: null })],
    ["an extra key beside the true one", json(200, { organizerAccess: true, extra: 1 })],
    ["another key", json(200, { access: true })],
    ["an empty object", json(200, {})],
    ["an array", json(200, [{ organizerAccess: true }])],
    ["a null body", json(200, null)],
    ["a string body", json(200, "true")],
    ["a number body", json(200, 1)],
    ["a body that is not JSON", { status: 200, ok: true, json: async () => { throw new SyntaxError("not json"); } }],
    ...[201, 204, 301, 400, 401, 403, 404, 429, 500, 502, 503].map((status): [string, unknown] => [`status ${status} (even with the right body)`, json(status, { organizerAccess: true })]),
    ["no response at all", undefined],
  ];
  for (const [name, answer] of WRONG) {
    it(`resolves false, never throws: ${name}`, async () => {
      const { reader } = loadReader(() => answer);
      await expect(reader.resolve("token-abc")).resolves.toBe(false);
    });
  }

  it("resolves false when the network fails", async () => {
    const { reader } = loadReader(() => { throw new TypeError("Failed to fetch"); });
    await expect(reader.resolve("token-abc")).resolves.toBe(false);
  });

  it("makes no request at all without a token: nobody signed in, or who is signed in is not known yet", async () => {
    for (const token of [undefined, null, "", 0, 123, {}, [], true]) {
      const { reader, sent } = loadReader(() => json(200, { organizerAccess: true }));
      expect(await reader.resolve(token as any), String(token)).toBe(false);
      expect(sent, String(token)).toHaveLength(0);
    }
  });

  it("gives up when the caller does: before the request (none is made) and while it is on its way (it is aborted, the answer is no)", async () => {
    const gone = new AbortController();
    gone.abort();
    const first = loadReader(() => json(200, { organizerAccess: true }));
    expect(await first.reader.resolve("token-abc", gone.signal)).toBe(false);
    expect(first.sent).toHaveLength(0);

    const { reader, sent, timers } = loadReader(abortable);
    const caller = new AbortController();
    const pending = reader.resolve("token-abc", caller.signal);
    caller.abort();
    expect(await pending).toBe(false);
    expect(sent[0].init.signal.aborted).toBe(true);
    expect(timers.every((timer) => timer.cleared)).toBe(true);
  });

  it("gives up after four seconds: the request is aborted and the answer is no, even if the server would have said yes later", async () => {
    const { reader, sent, timers } = loadReader(abortable);
    const pending = reader.resolve("token-abc");
    expect(timers.map((timer) => timer.ms)).toEqual([4000]);
    timers[0].fn(); // the four seconds pass
    expect(await pending).toBe(false);
    expect(sent[0].init.signal.aborted).toBe(true);
  });

  it("exposes one frozen function, adds nothing else to the page, keeps nothing, and names no other address", () => {
    const { sandbox, added } = loadReader(() => json(200, { organizerAccess: true }));
    expect(added).toEqual(["OrganizerAccess"]);
    expect(Object.isFrozen(sandbox.OrganizerAccess)).toBe(true);
    expect(Object.keys(sandbox.OrganizerAccess)).toEqual(["resolve"]);
    expect(Array.from(new Set(READER_SOURCE.match(/\/api\/[a-z0-9/_-]+/gi) ?? []))).toEqual([ACCESS_URL]);
    expect(READER_SOURCE).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB|XMLHttpRequest|sendBeacon|postMessage/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The Home, run whole
// ---------------------------------------------------------------------------------------------------------------------------------

const SERVED: Record<string, string> = {
  "/urbanoI18n.js": read("urbanoI18n.js"),
  "/urbanoClubCrests.js": read("urbanoClubCrests.js"),
  "/urbanoAuth.js": read("urbanoAuth.js"),
  "/urbanoMenu.js": read("urbanoMenu.js"),
  "/hostAvailability.js": read("hostAvailability.js"),
  "/organizerAccess.js": read("organizerAccess.js"),
};

type Answer = { status: number; body?: unknown; jsonThrows?: true } | "network" | "hang";
type Maybe<T> = T | Promise<T>;
interface BootOptions {
  /** Who is signed in when the page opens: nobody, a member (the account is complete) or somebody whose account is not finished. */
  who?: "nobody" | "member" | "unfinished";
  userId?: string;
  /** What GET /api/gaming/host/availability answers (default: not open). */
  hostAvailability?: Answer | (() => Maybe<Answer>);
  /** What GET /api/gaming/competitions/organizer-access answers for a given bearer token (default: this person is not an organizer). */
  organizer?: (token: string) => Maybe<Answer>;
  /** The two readers are not delivered (a blocked or failed script). */
  withoutReaders?: boolean;
  /** How long each successive read of the stored session takes, in ms (the order in which the page and the shared client learn who is signed in at start-up). */
  sessionReadDelays?: number[];
}
interface Seen { path: string; query: string; method: string; authorization: string | null; credentials: string | null; cache: string | null; signal: AbortSignal | undefined }

const OPEN: Answer = { status: 200, body: { available: true } };
const SHUT: Answer = { status: 503, body: { error: "not available" } };
const YES: Answer = { status: 200, body: { organizerAccess: true } };
const NO: Answer = { status: 200, body: { organizerAccess: false } };

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function bootHome(options: BootOptions = {}) {
  const who = options.who ?? "nobody";
  const userId = options.userId ?? "uid-1";
  const sessionFor = (id: string) => ({ access_token: `token-${id}`, user: { id, email: `${id}@example.com` } });
  const world = { session: who === "nobody" ? null : sessionFor(userId), members: new Set<string>(who === "member" ? [userId] : []) };
  const listeners: Array<(event: string, session: unknown) => void> = [];
  const tell = (event: string) => listeners.forEach((callback) => callback(event, world.session));
  const seen: Seen[] = [];
  const memberHolds = new Map<string, Promise<void>>(); // lookups of "who is this person" that are made to wait
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => errors.push(String(error.message ?? error)));
  // As supabase-js does: the client reads its stored session once when it is created, every read of the session waits for that, and every new subscriber is
  // told the session the page opened with ("INITIAL_SESSION") as soon as it is done. The shared client publishes the identity on every such event, while the
  // page's own first read is still on its way: so the page hears about the same person twice at start-up, the announcement first.
  let initialized: Promise<unknown> = Promise.resolve();
  let sessionReads = 0;
  const client = {
    auth: {
      onAuthStateChange(callback: (event: string, session: unknown) => void) {
        listeners.push(callback);
        void initialized.then(() => callback("INITIAL_SESSION", world.session));
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async getSession() {
        const delay = options.sessionReadDelays?.[sessionReads++] ?? 0;
        await initialized;
        if (delay) await tick(delay);
        return { data: { session: world.session } };
      },
      async signOut() { world.session = null; tell("SIGNED_OUT"); return { error: null }; },
      async signInWithOtp() { return { data: {}, error: null }; },
      async verifyOtp() { return { data: { session: world.session }, error: null }; },
    },
  };
  const served = options.withoutReaders ? Object.fromEntries(Object.entries(SERVED).filter(([name]) => !/hostAvailability|organizerAccess/.test(name))) : SERVED;
  const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const deliver = async (answer: Answer, signal: AbortSignal | undefined) => {
    if (answer === "network") throw new TypeError("Failed to fetch");
    if (answer === "hang") return new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => { if (answer.jsonThrows) throw new SyntaxError("not json"); return answer.body; } };
  };
  const dom = new JSDOM(HOME, {
    url: "https://gaming.example/", runScripts: "dangerously", pretendToBeVisual: true, virtualConsole,
    resources: {
      interceptors: [requestInterceptor((request: Request) => {
        const url = new URL(request.url);
        if (url.hostname !== "gaming.example") return new Response("", { status: 200, headers: { "Content-Type": "text/css" } }); // fonts: never the network
        const body = served[url.pathname];
        return body ? new Response(body, { status: 200, headers: { "Content-Type": "application/javascript" } }) : new Response("", { status: 404 });
      })],
    },
    beforeParse(window: any) {
      window.supabase = { createClient: () => { initialized = tick(15); return client; } };
      window.matchMedia = () => ({ matches: false, addEventListener() {} });
      window.fetch = async (input: string, init: any = {}) => {
        const url = new URL(String(input), "https://gaming.example/");
        const headers = init.headers ?? {};
        const authorization = headers.Authorization ?? headers.authorization ?? null;
        seen.push({ path: url.pathname, query: url.search, method: init.method ?? "GET", authorization, credentials: init.credentials ?? null, cache: init.cache ?? null, signal: init.signal });
        if (url.pathname === "/api/gaming/config") return reply(200, { supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key" });
        if (url.pathname === "/api/gaming/auth-methods") return reply(200, { email: true, phone: false });
        if (url.pathname === "/api/gaming/member") {
          const id = typeof authorization === "string" ? authorization.replace(/^Bearer token-/, "").replace(/-refreshed$/, "") : "";
          if (memberHolds.has(id)) await memberHolds.get(id);
          return reply(200, { gamingMember: world.members.has(id) ? { gamingMemberId: `gm-${id}`, displayName: `Persona ${id}` } : null });
        }
        if (url.pathname === AVAILABILITY_URL) {
          const answer = typeof options.hostAvailability === "function" ? await options.hostAvailability() : options.hostAvailability ?? SHUT;
          return deliver(answer, init.signal);
        }
        if (url.pathname === ACCESS_URL) {
          const token = typeof authorization === "string" ? authorization.replace(/^Bearer /, "") : "";
          return deliver(await (options.organizer ? options.organizer(token) : NO), init.signal);
        }
        return reply(404, {});
      };
    },
  });
  const win = dom.window as any;
  closers.push(() => win.close());
  const doc = win.document as Document;
  await new Promise<void>((resolve) => { if (doc.readyState === "complete") resolve(); else win.addEventListener("load", () => resolve()); });
  await tick(80);

  const $ = <T extends Element = HTMLElement>(selector: string) => doc.querySelector(selector) as unknown as T;
  const words = (element: Element | null | undefined) => {
    if (!element) return "";
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll("[hidden]").forEach((hidden) => hidden.remove());
    return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  };
  return {
    win, doc, seen, errors, $, words,
    /** Somebody signs in (or a different person does) from somewhere else; null: the person signs out. */
    async becomes(next: { id: string; member?: boolean } | null) {
      world.session = next ? sessionFor(next.id) : null;
      if (next && next.member !== false) world.members.add(next.id);
      tell(next ? "SIGNED_IN" : "SIGNED_OUT");
      await tick(80);
    },
    /** The lookup of who this person is (the member route) waits until the returned function is called. */
    holdMember(id: string) {
      const gate = deferred();
      memberHolds.set(id, gate.promise);
      return () => { memberHolds.delete(id); gate.resolve(); };
    },
    /** The session is replaced but no event has reached the page yet (another tab, a slow storage event). */
    switchesSilently(next: { id: string }) {
      world.session = sessionFor(next.id);
      world.members.add(next.id);
    },
    /** The same person's token is renewed. */
    async refreshesToken() {
      world.session = { ...world.session!, access_token: `${world.session!.access_token}-refreshed` };
      tell("TOKEN_REFRESHED");
      await tick(80);
    },
    /** The page comes back from the browser's back/forward cache. */
    async comesBackFromCache() {
      const event = new win.Event("pageshow");
      Object.defineProperty(event, "persisted", { value: true });
      win.dispatchEvent(event);
      await tick(80);
    },
    async english() { ($('[data-lang="en"]') as HTMLElement).click(); await tick(30); },
    requestsTo: (pathname: string) => seen.filter((one) => one.path === pathname),
  };
}
type Home = Awaited<ReturnType<typeof bootHome>>;

/** What the three doors look like right now. */
function doors(home: Home) {
  const name = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();
  const explore = home.$("#comp-explore a");
  const applyItem = home.$("#comp-apply");
  const applyLink = home.$("#comp-apply a[data-href]");
  const organizerItem = home.$("#comp-organizer");
  const organizerLink = home.$("#comp-organizer a[data-href]");
  const shownParagraph = Array.from(applyItem.querySelectorAll("p")).find((paragraph) => !paragraph.hidden);
  const chip = applyItem.querySelector(".chip") as HTMLElement;
  return {
    explore: { href: explore.getAttribute("href"), name: name(explore) },
    apply: {
      state: applyItem.getAttribute("data-apply"), href: applyLink.getAttribute("href"), linkShown: !applyLink.hidden, linkName: name(applyLink),
      chipShown: !chip.hidden, chip: chip.hidden ? "" : name(chip), text: shownParagraph ? name(shownParagraph) : "",
    },
    organizer: { shown: !organizerItem.hidden, href: organizerLink.getAttribute("href"), linkName: name(organizerLink) },
  };
}
/** Every state in which Apply is exactly as written: shut, with no address and nothing to press. */
function expectApplyShut(home: Home, label = "", language: "es" | "en" = "es") {
  const apply = doors(home).apply;
  expect(apply.state, label).toBe("closed");
  expect(apply.href, label).toBeNull();
  expect(apply.linkShown, label).toBe(false);
  expect(apply.chip, label).toBe(language === "es" ? "Pronto" : "Coming soon"); // the Home's existing chip (home.chip.soon)
  expect(apply.text, label).toBe(language === "es" ? "Las postulaciones para organizar competencias todavía no están abiertas." : "Applications to host competitions are not open yet.");
  expect(home.$("#comp-apply").querySelectorAll("a[href], button, [tabindex]"), label).toHaveLength(0);
}
/** Every state in which Organizer Access is exactly as written: put away, with no address and nothing to press. */
function expectOrganizerAway(home: Home, label = "") {
  const organizer = doors(home).organizer;
  expect(organizer.shown, label).toBe(false);
  expect(organizer.href, label).toBeNull();
  expect(home.$("#comp-organizer").querySelectorAll("a[href], button, [tabindex]"), label).toHaveLength(0);
}
const scriptErrors = (home: Home) => home.errors.filter((message) => !/Could not load (img|link)/i.test(message));

const SPANISH = {
  explore: { href: "/competitions.html", name: "Explorar competencias" },
  applyLink: "Postularme para organizar competencias",
  applyOpenText: "Postulate para organizar un torneo privado, solo por invitación, en tu local, para adultos que conocés.",
  organizerLink: "Abrir acceso de organizador",
};

// The answers that are NOT the documented one, for each of the two questions (the matrix every door must survive).
const NOT_AVAILABLE: Array<[string, Answer]> = [
  ["available: false", { status: 200, body: { available: false } }],
  ["available: the string 'true'", { status: 200, body: { available: "true" } }],
  ["available: 1", { status: 200, body: { available: 1 } }],
  ["an extra key", { status: 200, body: { available: true, note: "x" } }],
  ["an empty object", { status: 200, body: {} }],
  ["an array", { status: 200, body: [{ available: true }] }],
  ["a null body", { status: 200, body: null }],
  ["a body that is not JSON", { status: 200, jsonThrows: true }],
  ...[204, 301, 401, 403, 404, 500, 503].map((status): [string, Answer] => [`status ${status}`, { status, body: { available: true } }]),
  ["a network error", "network"],
  ["no answer yet", "hang"],
];
const NOT_ORGANIZER: Array<[string, Answer]> = [
  ["organizerAccess: false", { status: 200, body: { organizerAccess: false } }],
  ["organizerAccess: the string 'true'", { status: 200, body: { organizerAccess: "true" } }],
  ["organizerAccess: 1", { status: 200, body: { organizerAccess: 1 } }],
  ["an extra key", { status: 200, body: { organizerAccess: true, role: "owner" } }],
  ["an empty object", { status: 200, body: {} }],
  ["an array", { status: 200, body: [{ organizerAccess: true }] }],
  ["a null body", { status: 200, body: null }],
  ["a body that is not JSON", { status: 200, jsonThrows: true }],
  ...[204, 301, 401, 403, 404, 429, 500, 503].map((status): [string, Answer] => [`status ${status}`, { status, body: { organizerAccess: true } }]),
  ["a network error", "network"],
  ["no answer yet", "hang"],
];

describe("as written (no script has run): Explore is the only door with an address", () => {
  const page: Document = new JSDOM(HOME).window.document;
  it("Explore is a link to the Competitions page; Apply is shut with the word 'Pronto' and no address; Organizer Access is hidden and has no address", () => {
    const explore = page.querySelector("#comp-explore a")!;
    expect(explore.getAttribute("href")).toBe("/competitions.html");
    const apply = page.querySelector("#comp-apply")!;
    expect(apply.getAttribute("data-apply")).toBe("closed");
    expect(apply.querySelectorAll("a[href], button")).toHaveLength(0);
    const link = apply.querySelector("a[data-href]") as HTMLElement;
    expect(link.hidden).toBe(true);
    expect(link.getAttribute("data-href")).toBe("/become-a-host.html");
    expect(Array.from(apply.querySelectorAll("[data-apply-when]")).map((element) => [element.getAttribute("data-apply-when"), (element as HTMLElement).hidden])).toEqual([
      ["closed", false], ["open", true], ["closed", false], ["open", true],
    ]);
    const organizer = page.querySelector("#comp-organizer") as HTMLElement;
    expect(organizer.hidden).toBe(true);
    expect(organizer.querySelectorAll("a[href], button")).toHaveLength(0);
    expect(organizer.querySelector("a")!.getAttribute("data-href")).toBe("/competitions-admin.html");
  });

  it("every address a door can take is a page that exists, and no other address of the application is written in the block", () => {
    const block = page.querySelector(".comp")!;
    const addresses = Array.from(block.querySelectorAll("[href], [data-href]")).map((element) => element.getAttribute("href") ?? element.getAttribute("data-href"));
    expect(addresses).toEqual(["/competitions.html", "/become-a-host.html", "/competitions-admin.html"]);
    for (const address of addresses) expect(existsSync(path.join(PUBLIC, address!.slice(1))), address!).toBe(true);
  });

  it("is a section of its own: one heading, then one heading per door (h2, h3), and the tap targets are at least 44 px", () => {
    expect(Array.from(page.querySelectorAll(".comp h2, .comp h3")).map((heading) => heading.tagName)).toEqual(["H2", "H3", "H3", "H3"]);
    expect(HOME).toMatch(/\.comp-item \.btn \{[^}]*min-height: 44px/);
  });
});

describe("a visitor (nobody signed in)", () => {
  it("sees Explore, Apply shut and no Organizer Access, and the page asks the server one thing: whether applications are open", async () => {
    const home = await bootHome();
    expect(doors(home).explore).toEqual(SPANISH.explore);
    expectApplyShut(home);
    expectOrganizerAway(home);
    expect(home.requestsTo(AVAILABILITY_URL)).toHaveLength(1);
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0); // nobody to ask about
    expect(scriptErrors(home)).toEqual([]);
  });

  it("asks for the availability the way its reader does: GET, no cookies, no cache, no credentials of any kind", async () => {
    const home = await bootHome();
    const [request] = home.requestsTo(AVAILABILITY_URL);
    expect([request.method, request.credentials, request.cache, request.authorization]).toEqual(["GET", "omit", "no-store", null]);
    expect(home.seen.filter((one) => one.authorization !== null)).toEqual([]); // not one request of this page carries a token for a visitor
  });

  it("sees Apply open only when the server's answer is exactly { available: true }: a link to the application page, in place of 'Pronto'", async () => {
    const home = await bootHome({ hostAvailability: OPEN });
    const apply = doors(home).apply;
    expect(apply).toEqual({
      state: "open", href: "/become-a-host.html", linkShown: true, linkName: SPANISH.applyLink, chipShown: false, chip: "", text: SPANISH.applyOpenText,
    });
    expectOrganizerAway(home);
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    expect(scriptErrors(home)).toEqual([]);
  });

  it("keeps Apply shut for every other answer, and while there is none yet", async () => {
    for (const [name, answer] of NOT_AVAILABLE) {
      const home = await bootHome({ hostAvailability: answer });
      expectApplyShut(home, name);
      expect(doors(home).explore, name).toEqual(SPANISH.explore); // the other doors do not depend on this one
      expect(scriptErrors(home), name).toEqual([]);
    }
  });

  it("is shut until the answer comes: the first paint never offers Apply", async () => {
    const release = deferred();
    const home = await bootHome({ hostAvailability: async () => { await release.promise; return OPEN; } });
    expectApplyShut(home, "before the answer");
    release.resolve();
    await tick(40);
    expect(doors(home).apply.state).toBe("open");
    expect(doors(home).apply.href).toBe("/become-a-host.html");
  });

  it("does not offer Apply, and does not fail, when the reader's script did not load", async () => {
    const home = await bootHome({ hostAvailability: OPEN, withoutReaders: true });
    expectApplyShut(home);
    expectOrganizerAway(home);
    expect(home.requestsTo(AVAILABILITY_URL)).toHaveLength(0);
    expect(scriptErrors(home).filter((message) => !/Could not load script/.test(message))).toEqual([]);
  });
});

describe("a member who is not an organizer", () => {
  it("sees what a visitor sees, and is asked about once, with their own token and nothing else", async () => {
    const home = await bootHome({ who: "member" });
    expect(doors(home).explore).toEqual(SPANISH.explore);
    expectApplyShut(home);
    expectOrganizerAway(home);
    const [request] = home.requestsTo(ACCESS_URL);
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(1);
    expect([request.method, request.query, request.authorization, request.credentials, request.cache]).toEqual(["GET", "", "Bearer token-uid-1", "omit", "no-store"]);
    expect(scriptErrors(home)).toEqual([]);
  });

  it("is not shown Organizer Access for any answer but the documented yes (and the other doors are unaffected)", async () => {
    for (const [name, answer] of NOT_ORGANIZER) {
      const home = await bootHome({ who: "member", organizer: () => answer, hostAvailability: OPEN });
      expectOrganizerAway(home, name);
      expect(doors(home).explore, name).toEqual(SPANISH.explore);
      expect(doors(home).apply.state, name).toBe("open");
      expect(scriptErrors(home), name).toEqual([]);
    }
  });

  it("is not asked at all when the account is not finished (the server answers a member, and this person is not one yet)", async () => {
    const home = await bootHome({ who: "unfinished" });
    expectOrganizerAway(home);
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
  });
});

describe("an authorized organizer", () => {
  it("sees Organizer Access, a link to the panel, once the server says so; the other two doors are as for anybody", async () => {
    const home = await bootHome({ who: "member", organizer: () => YES });
    expect(doors(home).organizer).toEqual({ shown: true, href: "/competitions-admin.html", linkName: SPANISH.organizerLink });
    expect(home.words(home.$("#comp-organizer"))).toBe("Acceso de organizador Administrá tu competencia: equipos, partidos y resultados. Abrir acceso de organizador");
    expect(doors(home).explore).toEqual(SPANISH.explore);
    expectApplyShut(home);
    expect(scriptErrors(home)).toEqual([]);
  });

  it("the three doors are independent: each of the four combinations of 'applications open' and 'organizer' shows exactly its own doors", async () => {
    for (const open of [false, true]) {
      for (const organizer of [false, true]) {
        const home = await bootHome({ who: "member", hostAvailability: open ? OPEN : SHUT, organizer: () => (organizer ? YES : NO) });
        const state = doors(home);
        const label = `applications ${open ? "open" : "shut"}, organizer ${organizer}`;
        expect(state.explore.href, label).toBe("/competitions.html");
        expect(state.apply.state, label).toBe(open ? "open" : "closed");
        expect(state.apply.href, label).toBe(open ? "/become-a-host.html" : null);
        expect(state.organizer.shown, label).toBe(organizer);
        expect(state.organizer.href, label).toBe(organizer ? "/competitions-admin.html" : null);
      }
    }
  });

  it("is never shown the door before the server answers (the first paint is the written one), and only for the person who was asked", async () => {
    const release = deferred();
    const home = await bootHome({ who: "member", organizer: async () => { await release.promise; return YES; } });
    expectOrganizerAway(home, "before the answer");
    release.resolve();
    await tick(60);
    expect(doors(home).organizer.shown).toBe(true);
  });

  it("does not see the door when the reader's script did not load, even though the server would say yes", async () => {
    const home = await bootHome({ who: "member", organizer: () => YES, withoutReaders: true });
    expectOrganizerAway(home);
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
  });
});

describe("the door belongs to the person who was asked: it follows who is signed in", () => {
  it("signing out puts it away at once, and an answer that arrives after that is thrown away (the request is aborted too)", async () => {
    const release = deferred();
    let asked = 0;
    const home = await bootHome({ who: "member", organizer: async () => { asked += 1; if (asked === 2) await release.promise; return YES; } });
    // the first person is an organizer: the door shows; signing out puts it away
    expect(doors(home).organizer.shown).toBe(true);
    await home.becomes(null);
    expectOrganizerAway(home, "after signing out");
    // somebody signs in again, and signs out while the answer is still on its way: the late yes is never shown
    await home.becomes({ id: "uid-2" });
    expectOrganizerAway(home, "while the second answer is on its way");
    const second = home.requestsTo(ACCESS_URL)[1];
    expect(second.authorization).toBe("Bearer token-uid-2");
    await home.becomes(null);
    expect(second.signal?.aborted).toBe(true);
    release.resolve();
    await tick(80);
    expectOrganizerAway(home, "after the late yes");
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(2); // nobody signed in: nothing more was asked
  });

  it("a different person signing in removes the previous person's door before anything is known, and the late answer for the first person is never shown to the second", async () => {
    const first = deferred();
    const home = await bootHome({
      who: "member", userId: "uid-1",
      organizer: async (token) => { if (token === "token-uid-1") { await first.promise; return YES; } return NO; },
    });
    expectOrganizerAway(home, "the first person's answer has not arrived");
    await home.becomes({ id: "uid-2" }); // somebody else signs in (another tab)
    expectOrganizerAway(home, "the second person is not an organizer");
    first.resolve(); // the first person's yes comes in late
    await tick(80);
    expectOrganizerAway(home, "after the first person's late yes");
    expect(home.requestsTo(ACCESS_URL).map((one) => one.authorization)).toEqual(["Bearer token-uid-1", "Bearer token-uid-2"]);
  });

  it("a change of person the client has not announced yet cannot show a yes to somebody else: the answer is checked against who is signed in when it arrives", async () => {
    const release = deferred();
    const home = await bootHome({ who: "member", userId: "uid-1", organizer: async () => { await release.promise; return YES; } });
    home.switchesSilently({ id: "uid-2" }); // the session is now uid-2's, and no event has told the page
    release.resolve(); // the answer, for uid-1, comes in now
    await tick(80);
    expectOrganizerAway(home);
    expect(home.requestsTo(ACCESS_URL).map((one) => one.authorization)).toEqual(["Bearer token-uid-1"]);
  });

  it("hears about the same person more than once at start-up (its own first read, the shared client's announcement) in whatever order, and asks once, without the door flickering", async () => {
    const SLOW = 25;
    const patterns: number[][] = [];
    for (let mask = 0; mask < 16; mask++) patterns.push([0, 1, 2, 3].map((bit) => (mask & (1 << bit) ? SLOW : 0)));
    for (const sessionReadDelays of patterns) {
      const home = await bootHome({ who: "member", organizer: () => YES, sessionReadDelays });
      await tick(80);
      const label = `session reads take ${sessionReadDelays.join("/")} ms`;
      expect(home.requestsTo(ACCESS_URL), label).toHaveLength(1);
      expect(home.requestsTo(ACCESS_URL)[0].signal?.aborted, label).toBe(false);
      expect(doors(home).organizer.shown, label).toBe(true);
    }
  }, 60_000);

  it("only the latest question counts: a yes that was asked before the same person signed out and in again is thrown away", async () => {
    const first = deferred();
    let asked = 0;
    const home = await bootHome({ who: "member", organizer: async () => { asked += 1; if (asked === 1) { await first.promise; return YES; } return NO; } });
    await home.becomes(null);
    await home.becomes({ id: "uid-1" }); // the same person, asked again: not an organizer (any more)
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(2);
    expectOrganizerAway(home, "the latest answer is no");
    first.resolve(); // the first, older question's yes arrives late
    await tick(80);
    expectOrganizerAway(home, "after the older yes");
  });

  it("a different person signing in takes the previous person's door away before anybody knows who the new person is; the new person is asked once known", async () => {
    const home = await bootHome({ who: "member", userId: "uid-1", organizer: () => YES });
    expect(doors(home).organizer.shown).toBe(true);
    const known = home.holdMember("uid-2"); // the lookup of who uid-2 is takes a while
    await home.becomes({ id: "uid-2" });
    expectOrganizerAway(home, "uid-2 is not known yet");
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(1); // nobody has asked about uid-2
    known();
    await tick(80);
    expect(home.requestsTo(ACCESS_URL).map((one) => one.authorization)).toEqual(["Bearer token-uid-1", "Bearer token-uid-2"]);
    expect(doors(home).organizer.shown).toBe(true);
  });

  it("an organizer's door is gone the moment another person signs in, and is the other person's own if they are an organizer too", async () => {
    const home = await bootHome({ who: "member", userId: "uid-1", organizer: (token) => (token === "token-uid-1" ? YES : NO) });
    expect(doors(home).organizer.shown).toBe(true);
    await home.becomes({ id: "uid-2" });
    expectOrganizerAway(home, "uid-2 is not an organizer");
    const both = await bootHome({ who: "member", userId: "uid-1", organizer: () => YES });
    expect(doors(both).organizer.shown).toBe(true);
    await both.becomes({ id: "uid-2" });
    expect(doors(both).organizer.shown).toBe(true); // asked again, for the new person
    expect(both.requestsTo(ACCESS_URL).map((one) => one.authorization)).toEqual(["Bearer token-uid-1", "Bearer token-uid-2"]);
  });

  it("signing out and in again asks again; a renewed token for the same person does not", async () => {
    const home = await bootHome({ who: "member", organizer: () => YES });
    expect(doors(home).organizer.shown).toBe(true);
    await home.refreshesToken();
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(1);
    expect(doors(home).organizer.shown).toBe(true);
    await home.becomes(null);
    expectOrganizerAway(home);
    await home.becomes({ id: "uid-1" });
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(2);
    expect(doors(home).organizer.shown).toBe(true);
  });

  it("an account that is not finished is not asked about, and a person who finishes it is", async () => {
    const home = await bootHome({ who: "unfinished", userId: "uid-9", organizer: () => YES });
    expectOrganizerAway(home);
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    await home.becomes({ id: "uid-9", member: true }); // the account is now complete
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(1);
    expect(doors(home).organizer.shown).toBe(true);
  });

  it("coming back from the browser's cache puts the door away and asks again (what the person organizes may have changed)", async () => {
    let organizer = true;
    const home = await bootHome({ who: "member", organizer: () => (organizer ? YES : NO) });
    expect(doors(home).organizer.shown).toBe(true);
    organizer = false; // meanwhile, the access was withdrawn
    await home.comesBackFromCache();
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(2);
    expectOrganizerAway(home, "access withdrawn");
    organizer = true;
    await home.comesBackFromCache();
    expect(doors(home).organizer.shown).toBe(true);
  });
});

describe("words, both languages", () => {
  it("Spanish: the three doors are named, described and labelled, and the private tournaments are said to be by invitation only", async () => {
    const home = await bootHome({ who: "member", hostAvailability: OPEN, organizer: () => YES });
    expect(Array.from(home.doc.querySelectorAll(".comp h2, .comp h3")).map((heading) => heading.textContent)).toEqual([
      "URBANO Gaming Competitions", "Explorar competencias", "Postularme para organizar competencias", "Acceso de organizador",
    ]);
    expect(home.words(home.$("#comp-explore"))).toBe("Explorar competencias Las competencias de tu comunidad y en las que participás. Los torneos privados solo se ven con invitación. Explorar competencias");
    expect(doors(home).apply.linkName).toBe("Postularme para organizar competencias");
    expect(doors(home).organizer.linkName).toBe("Abrir acceso de organizador");
  });

  it("English: the approved names, verbatim — Explore Competitions, Apply to Host Competitions, Organizer Access", async () => {
    const home = await bootHome({ who: "member", hostAvailability: OPEN, organizer: () => YES });
    await home.english();
    expect(Array.from(home.doc.querySelectorAll(".comp h3")).map((heading) => heading.textContent)).toEqual(["Explore Competitions", "Apply to Host Competitions", "Organizer Access"]);
    const state = doors(home);
    expect(state.explore.name).toBe("Explore Competitions");
    expect(state.apply.linkName).toBe("Apply to Host Competitions");
    expect(state.organizer.linkName).toBe("Open Organizer Access");
    expect(home.words(home.$("#comp-explore"))).toContain("Private tournaments are only visible by invitation.");
    expect(home.words(home.$("#comp-apply"))).toContain("Apply to run a private, invite-only tournament at your venue, for adults you know.");
    // and shut, in English: the same state, in English words
    const shut = await bootHome();
    await shut.english();
    expectApplyShut(shut, "english", "en"); // the chip is the Home's existing one (home.chip.soon), the one wording the "no pushy words" rule exempts
  });

  it("the English word 'Become a Host' (the old name) is gone from the page", async () => {
    const home = await bootHome();
    expect(HOME).not.toMatch(/Become a Host|Ser anfitrión/i);
    await home.english();
    expect(home.doc.body.textContent).not.toMatch(/Become a Host/i);
  });
});

describe("privacy: the Home carries nothing of any competition", () => {
  it("asks the server for no list, code or name of a competition — only yes-or-no questions (the two doors and the shared header's owner check) — whoever is looking, and puts no query on any address", async () => {
    const allowed = new Set(["/api/gaming/config", "/api/gaming/auth-methods", "/api/gaming/member", AVAILABILITY_URL, ACCESS_URL, "/api/gaming/admin-portal/access"]);
    for (const options of [{}, { who: "member" as const }, { who: "member" as const, organizer: () => YES, hostAvailability: OPEN }]) {
      const home = await bootHome(options);
      for (const request of home.seen) {
        expect(allowed.has(request.path), request.path).toBe(true);
        expect(request.query, request.path).toBe("");
        expect(request.method, request.path).toBe("GET");
      }
    }
  });

  it("the page names no endpoint itself and keeps neither answer anywhere (no storage, no cookie, no global)", async () => {
    const asWritten: Document = new JSDOM(HOME).window.document;
    const inline = Array.from(asWritten.querySelectorAll("script:not([src])")).filter((script) => script.id !== "i18n-fallback").map((script) => script.textContent).join("\n");
    expect(inline).not.toMatch(/\/api\//);
    const door = inline.slice(inline.indexOf("Competitions: the two doors"), inline.indexOf("function wireAccount()"));
    expect(door.length).toBeGreaterThan(200);
    expect(door).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB|innerHTML|insertAdjacentHTML|\.href\s*=/);
    const home = await bootHome({ who: "member", organizer: () => YES, hostAvailability: OPEN });
    const stored = [...Object.keys(home.win.localStorage), ...Object.keys(home.win.sessionStorage)].map((key) => `${key}=${home.win.localStorage.getItem(key) ?? home.win.sessionStorage.getItem(key)}`).join(" ");
    expect(stored).not.toMatch(/organizer|available|competitions-admin|become-a-host/i);
    expect(home.doc.cookie).toBe("");
  });
});
