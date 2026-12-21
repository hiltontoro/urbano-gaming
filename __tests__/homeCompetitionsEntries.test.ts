import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import * as jsdomModule from "jsdom";

const jsdom: typeof import("jsdom") = ((jsdomModule as any).default && (jsdomModule as any).default.JSDOM ? (jsdomModule as any).default : jsdomModule) as any;
const { JSDOM, VirtualConsole, requestInterceptor } = jsdom as any;

/**
 * The Competitions card of the Home (Founder, 2026-12-14): two ways in.
 *
 *   "Descubrí más"      → /competitions.html#como-funciona   for everybody; the page it opens handles signing in.
 *   Organizer Access    → /competitions-admin.html           a button written HIDDEN, with no address. Where it leads is decided when it is pressed:
 *                                                            only the server's exact { "organizerAccess": true }, for the person still signed in when
 *                                                            it arrives, opens the organizer page. Anyone else reads "Acceso no autorizado" in the
 *                                                            card, with "Postularme para ser organizador" (and "Iniciar sesión" for a visitor).
 *
 * Proves, on the files as shipped:
 *   - the reader of that answer (public/organizerAccess.js): the request it makes, that it believes only the exact documented answer, that it never
 *     throws, never asks without a token, and gives up after four seconds or when the caller does;
 *   - the Home run whole in jsdom with its REAL scripts (language module, shared sign-in client, both readers) and only the network and the Supabase client
 *     faked: what a visitor, a member and an organizer get, in both languages; that no other answer opens the organizer page; that nothing is asked about
 *     anybody until the button is pressed; that one person's answer is never acted on or shown for another;
 *   - privacy: the Home asks for no list of competitions of any kind, so a private (invitation-only) tournament has nothing on this page to be found through.
 *
 * Limits, stated plainly: jsdom does not lay a page out or navigate; the look of the card is checked in a real browser, and its CSS is pinned here as text.
 * The route that answers "organizerAccess" (who is an organizer) is tested where it lives (__tests__/competitionAdministration.test.ts and its contract suite).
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
  // The shared frame (2026-12-17) is presentation only. The Home names it just before the menu, with a "?v=" cache-buster that this loader ignores (it
  // looks at the path). It runs here as shipped, so a crash of its own is a script error of the page and a fetch of its own would show in the privacy check, by path only: that check records window.fetch and drops the origin, and it does not see a request made any other way (pantallaGrande.test.ts bans the other request APIs in the frame's source).
  "/siteShell.js": read("siteShell.js"),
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
  /** The member lookup fails while the page opens: the first read of who is here fails (the person is signed in all the same). */
  memberDownAtStart?: boolean;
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
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => errors.push(String(error.message ?? error)));
  // As supabase-js does: the client reads its stored session once when it is created, every read of the session waits for that, and every new subscriber is
  // told the session the page opened with ("INITIAL_SESSION") as soon as it is done.
  let initialized: Promise<unknown> = Promise.resolve();
  // GET /api/gaming/member, after the page has opened: "down" answers 503.
  let memberRoute: "down" | null = options.memberDownAtStart ? "down" : null;
  const client = {
    auth: {
      onAuthStateChange(callback: (event: string, session: unknown) => void) {
        listeners.push(callback);
        void initialized.then(() => callback("INITIAL_SESSION", world.session));
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async getSession() { await initialized; return { data: { session: world.session } }; },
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
          if (memberRoute === "down") return reply(503, {});
          const id = typeof authorization === "string" ? authorization.replace(/^Bearer token-/, "").replace(/-refreshed$/, "") : "";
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
    /** Press "Organizer Access" and wait for what it leads to. */
    async press() { ($("#comp-organizer") as HTMLButtonElement).click(); await tick(60); },
    /** Somebody signs in (or a different person does) from somewhere else; null: the person signs out. */
    async becomes(next: { id: string; member?: boolean } | null) {
      world.session = next ? sessionFor(next.id) : null;
      if (next && next.member !== false) world.members.add(next.id);
      tell(next ? "SIGNED_IN" : "SIGNED_OUT");
      await tick(80);
    },
    /** The session is replaced but no event has reached the page yet (another tab, a slow storage event). */
    switchesSilently(next: { id: string }) {
      world.session = sessionFor(next.id);
      world.members.add(next.id);
    },
    /** From now on the member lookup fails. */
    memberRouteFails() { memberRoute = "down"; },
    memberRouteRecovers() { memberRoute = null; },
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
    /** jsdom does not navigate: it reports that a navigation was asked for. */
    left: () => errors.filter((message) => /Not implemented: navigation/i.test(message)).length,
  };
}
type Home = Awaited<ReturnType<typeof bootHome>>;

const scriptErrors = (home: Home) => home.errors.filter((message) => !/Could not load (img|link)|Not implemented: navigation/i.test(message));
const button = (home: Home) => home.$<HTMLButtonElement>("#comp-organizer");
const panel = (home: Home) => home.$("#comp-denied");

/** The card as it is before anybody presses anything: the button, and no answer on screen. */
function expectNothingAnswered(home: Home, label = "") {
  expect(panel(home).hidden, label).toBe(true);
  expect(button(home).getAttribute("aria-expanded"), label).toBe("false");
  expect(button(home).getAttribute("aria-busy"), label).toBeNull();
}
/** The card says no: what it says depends on who is here. */
const SAYS = {
  "signed-out": "Iniciá sesión con una cuenta de organizador. Iniciar sesión",
  incomplete: "Terminá de crear tu cuenta y volvé a probar. Terminar cuenta",
  "signed-in": "No pudimos confirmar que tu cuenta sea de organizador.",
} as const;
function expectDenied(home: Home, who: keyof typeof SAYS, label = "") {
  expect(panel(home).hidden, label).toBe(false);
  expect(button(home).getAttribute("aria-expanded"), label).toBe("true");
  expect([button(home).getAttribute("aria-busy"), button(home).getAttribute("aria-disabled")], label).toEqual([null, null]);
  expect(home.words(panel(home)), label).toBe(`Acceso no autorizado ${SAYS[who]} Postularme para ser organizador Las postulaciones para organizar competencias todavía no están abiertas.`);
  expect(panel(home).querySelector("a")!.getAttribute("href"), label).toBe("/become-a-host.html");
}

// The answers that are NOT the documented one, for each of the two questions.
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
];

describe("as written (no script has run): one way in, and no address for the organizer's", () => {
  const page: Document = new JSDOM(HOME).window.document;
  it("'Descubrí más' is a link to the Competitions page; Organizer Access is a hidden button with no address; its answer is hidden", () => {
    const more = page.querySelector(".comp .xp-cta")!;
    expect(more.getAttribute("href")).toBe("/competitions.html#como-funciona");
    const organizer = page.querySelector("#comp-organizer") as HTMLButtonElement;
    expect([organizer.tagName, organizer.type, organizer.hidden, organizer.getAttribute("href")]).toEqual(["BUTTON", "button", true, null]);
    expect((page.querySelector("#comp-denied") as HTMLElement).hidden).toBe(true);
  });

  it("every address in the card is a page that exists, and the organizer page is written nowhere in its markup", () => {
    const block = page.querySelector(".comp")!;
    const addresses = Array.from(block.querySelectorAll("[href]")).map((element) => element.getAttribute("href")!);
    expect(addresses).toEqual(["/competitions.html#como-funciona", "/become-a-host.html"]);
    for (const address of addresses) expect(existsSync(path.join(PUBLIC, address.slice(1).split("#")[0])), address).toBe(true);
    // «Descubrí más» opens the Competitions page at «Cómo funciona»: that page builds the section with its own script, at the top of its
    // list once the list has loaded, so the proof that the fragment is a real one is that its source writes that very id.
    expect(read("competitions.html")).toContain('id="como-funciona"');
    expect(block.innerHTML).not.toContain("competitions-admin");
    expect(HOME.match(/window\.location\.assign\("[^"]*"\)/g)).toEqual(['window.location.assign("/competitions-admin.html")']);
  });

  it("is a card of its own: its name (h2), the answer's title (h3), and tap targets of at least 44 px", () => {
    expect(Array.from(page.querySelectorAll(".comp h2, .comp h3")).map((heading) => heading.tagName)).toEqual(["H2", "H3"]);
    expect(HOME).toMatch(/\.comp-denied-actions \.btn \{[^}]*min-height: 44px/);
  });

  it("shows that the check is on its way even where there is no cursor (a phone): the button dims while it waits", () => {
    expect(HOME).toMatch(/\.comp-actions \[aria-busy="true"\] \{[^}]*cursor: progress;[^}]*opacity: 0\.6/);
  });
});

describe("a visitor (nobody signed in)", () => {
  it("sees both buttons; the page asks the server one thing: whether applications are open", async () => {
    const home = await bootHome();
    expect(button(home).hidden).toBe(false);
    expect(home.words(home.$(".comp-actions"))).toBe("Descubrí más: URBANO Competitions Acceso de organizador");
    expectNothingAnswered(home);
    expect(home.requestsTo(AVAILABILITY_URL)).toHaveLength(1);
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    expect(scriptErrors(home)).toEqual([]);
  });

  it("is told the access is not authorized, offered to sign in or apply, and nobody is asked about them; pressing again puts it away", async () => {
    const home = await bootHome();
    await home.press();
    expectDenied(home, "signed-out");
    expect(home.doc.activeElement).toBe(panel(home));
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    expect(home.left()).toBe(0);
    await home.press();
    expectNothingAnswered(home);
  });

  it("'Iniciar sesión' in the answer opens the sign-in window, and closing it gives the keyboard back to the card's button", async () => {
    const home = await bootHome();
    await home.press();
    const window_ = home.$<HTMLElement>("[data-urbano-signin-panel]"); // the shared client puts it in the page at once, not shown
    expect(window_.style.display).toBe("none");
    (panel(home).querySelector('[data-account-action="login"]') as HTMLButtonElement).click();
    await tick(60);
    expect(window_.style.display).not.toBe("none");
    expect(window_.querySelector("[data-password]")).not.toBeNull();
    home.doc.dispatchEvent(new home.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick(60);
    expect(window_.style.display).toBe("none");
    expect(home.doc.activeElement).toBe(button(home));
    expect(scriptErrors(home)).toEqual([]);
  });

  it("the 'not open yet' line goes only when the server's answer is exactly { available: true }", async () => {
    for (const [name, answer] of NOT_AVAILABLE) {
      const home = await bootHome({ hostAvailability: answer });
      expect(home.$("#comp-apply-closed").hidden, name).toBe(false);
      expect(scriptErrors(home), name).toEqual([]);
    }
    const open = await bootHome({ hostAvailability: OPEN });
    expect(open.$("#comp-apply-closed").hidden).toBe(true);
  }, 60_000); // eighteen boots of the whole Home: the default 5 s is too tight on a busy machine

  it("with applications open, only a signed-in person who is refused reads where to see an application already sent", async () => {
    const member = await bootHome({ who: "member", hostAvailability: OPEN });
    await member.press();
    expect(member.words(panel(member))).toBe(
      "Acceso no autorizado No pudimos confirmar que tu cuenta sea de organizador. Postularme para ser organizador ¿Ya te postulaste? Con ese mismo botón ves tu solicitud y, si te aprobaron, creás tu competencia.",
    );
    await member.english();
    expect(member.words(panel(member))).toContain("Already applied? The same button shows your application and, if you were approved, lets you create your competition.");
    const visitor = await bootHome({ hostAvailability: OPEN });
    await visitor.press();
    expect(visitor.words(panel(visitor))).toBe("Acceso no autorizado Iniciá sesión con una cuenta de organizador. Iniciar sesión Postularme para ser organizador");
  });

  it("asks for the availability the way its reader does: GET, no cookies, no cache, no credentials of any kind", async () => {
    const home = await bootHome();
    const [request] = home.requestsTo(AVAILABILITY_URL);
    expect([request.method, request.credentials, request.cache, request.authorization]).toEqual(["GET", "omit", "no-store", null]);
    expect(home.seen.filter((one) => one.authorization !== null)).toEqual([]);
  });
});

describe("Organizer Access, pressed by somebody signed in", () => {
  it("nobody is asked about until it is pressed; then once, with their own token and nothing else", async () => {
    const home = await bootHome({ who: "member" });
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    await home.press();
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(1);
    const [request] = home.requestsTo(ACCESS_URL);
    expect([request.method, request.query, request.authorization, request.credentials, request.cache]).toEqual(["GET", "", "Bearer token-uid-1", "omit", "no-store"]);
    expectDenied(home, "signed-in");
    expect(home.left()).toBe(0);
    expect(scriptErrors(home)).toEqual([]);
  });

  it("opens the organizer page on the documented yes, and says nothing else", async () => {
    const home = await bootHome({ who: "member", organizer: () => YES });
    await home.press();
    expect(home.left()).toBe(1);
    expectNothingAnswered(home);
    expect(scriptErrors(home)).toEqual([]);
  });

  it("never opens it on any other answer", async () => {
    for (const [name, answer] of NOT_ORGANIZER) {
      const home = await bootHome({ who: "member", organizer: () => answer });
      await home.press();
      expectDenied(home, "signed-in", name);
      expect(home.left(), name).toBe(0);
      expect(scriptErrors(home), name).toEqual([]);
    }
  }, 60_000); // seventeen boots and presses of the whole Home: the default 5 s is too tight on a busy machine

  it("shows that it is checking: the button waits, and cannot be pressed twice", async () => {
    const release = deferred();
    const home = await bootHome({ who: "member", organizer: async () => { await release.promise; return NO; } });
    await home.press();
    expect([button(home).getAttribute("aria-disabled"), button(home).getAttribute("aria-busy")]).toEqual(["true", "true"]);
    await home.press();
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(1);
    release.resolve();
    await tick(60);
    expectDenied(home, "signed-in");
  });

  it("an account that is not finished is not asked about", async () => {
    const home = await bootHome({ who: "unfinished", organizer: () => YES });
    await home.press();
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    expect(home.left()).toBe(0);
    expectDenied(home, "incomplete");
    (panel(home).querySelector('[data-account-action="finish"]') as HTMLButtonElement).click();
    await tick(60);
    expect(home.doc.querySelector("[data-urbano-signin-panel] [data-display-name]")).not.toBeNull();
  });

  it("does not open it when the reader's script did not load, even though the server would say yes", async () => {
    const home = await bootHome({ who: "member", organizer: () => YES, withoutReaders: true });
    await home.press();
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    expect(home.left()).toBe(0);
    expectDenied(home, "signed-in");
  });

  it("the first press is not lost when the page's first read of who is here had failed: the person is found, and the answer is acted on", async () => {
    const yes = await bootHome({ who: "member", organizer: () => YES, memberDownAtStart: true });
    expect(yes.doc.documentElement.getAttribute("data-account")).toBe("signed-out"); // what the page believed
    yes.memberRouteRecovers();
    await yes.press();
    expect(yes.left()).toBe(1);
    expect(yes.requestsTo(ACCESS_URL).map((one) => one.authorization)).toEqual(["Bearer token-uid-1"]);
    const no = await bootHome({ who: "member", memberDownAtStart: true });
    no.memberRouteRecovers();
    await no.press();
    expectDenied(no, "signed-in");
    expect(no.left()).toBe(0);
  });

  it("an answer that goes away while it holds the keyboard gives the keyboard back to the button", async () => {
    const home = await bootHome({ who: "member" });
    await home.press();
    (panel(home).querySelector("a") as HTMLElement).focus();
    expect(panel(home).contains(home.doc.activeElement)).toBe(true);
    await home.comesBackFromCache();
    expectNothingAnswered(home);
    expect(home.doc.activeElement).toBe(button(home));
  });

  it("answers a signed-in person even when who is here cannot be read any more, and frees the button", async () => {
    const home = await bootHome({ who: "member", organizer: () => YES });
    home.memberRouteFails();
    await home.refreshesToken(); // the stored lookup is forgotten: the press has to ask again, and fails
    await home.press();
    expectDenied(home, "signed-in");
    expect(home.requestsTo(ACCESS_URL)).toHaveLength(0);
    expect(home.left()).toBe(0);
    expect(scriptErrors(home)).toEqual([]);
  });
});

describe("an answer belongs to the person who asked", () => {
  it("signing out while it is on its way drops it: the request is aborted and a late yes opens nothing", async () => {
    const release = deferred();
    const home = await bootHome({ who: "member", organizer: async () => { await release.promise; return YES; } });
    await home.press();
    await home.becomes(null);
    expect(home.requestsTo(ACCESS_URL)[0].signal?.aborted).toBe(true);
    release.resolve();
    await tick(80);
    expect(home.left()).toBe(0);
    expectNothingAnswered(home);
  });

  it("a change of person the client has not announced yet cannot open it for somebody else", async () => {
    const release = deferred();
    const home = await bootHome({ who: "member", organizer: async () => { await release.promise; return YES; } });
    await home.press();
    home.switchesSilently({ id: "uid-2" });
    release.resolve();
    await tick(80);
    expect(home.left()).toBe(0);
    expectNothingAnswered(home);
  });

  it("the answer on screen goes when another person is here, and stays when only the token is renewed", async () => {
    const home = await bootHome({ who: "member" });
    await home.press();
    await home.refreshesToken();
    expectDenied(home, "signed-in", "same person, new token");
    await home.becomes({ id: "uid-2" });
    expectNothingAnswered(home, "another person");
    await home.press();
    expect(home.requestsTo(ACCESS_URL).map((one) => one.authorization)).toEqual(["Bearer token-uid-1", "Bearer token-uid-2"]);
    await home.becomes(null);
    expectNothingAnswered(home, "signed out");
  });

  it("coming back from the browser's cache puts the answer away", async () => {
    const home = await bootHome({ who: "member" });
    await home.press();
    await home.comesBackFromCache();
    expectNothingAnswered(home);
  });

  it("coming back from the browser's cache drops a check on its way: a late yes opens nothing", async () => {
    const release = deferred();
    const home = await bootHome({ who: "member", organizer: async () => { await release.promise; return YES; } });
    await home.press();
    await home.comesBackFromCache();
    expect(home.requestsTo(ACCESS_URL)[0].signal?.aborted).toBe(true);
    release.resolve();
    await tick(80);
    expect(home.left()).toBe(0);
    expectNothingAnswered(home);
  });
});

describe("words, both languages", () => {
  it("Spanish and English: the name, the two buttons and the answer", async () => {
    const home = await bootHome();
    await home.press();
    expect(home.$("#comp-title").textContent!.trim()).toBe("URBANO Competitions");
    await home.english();
    expect(home.words(home.$(".comp-actions"))).toBe("Discover more: URBANO Competitions Organizer Access");
    expect(home.words(panel(home))).toBe("Access not authorized Sign in with an organizer account. Sign in Apply to be an organizer Applications to host competitions are not open yet.");
  });

  it("the English word 'Become a Host' (the old name) is gone from the page", async () => {
    const home = await bootHome();
    expect(HOME).not.toMatch(/Become a Host|Ser anfitrión/i);
    await home.english();
    expect(home.doc.body.textContent).not.toMatch(/Become a Host/i);
  });
});

describe("privacy: the Home carries nothing of any competition", () => {
  it("asks the server for no list, code or name of a competition — only yes-or-no questions (and the shared header's owner check) — and puts no query on any address", async () => {
    const allowed = new Set(["/api/gaming/config", "/api/gaming/auth-methods", "/api/gaming/member", AVAILABILITY_URL, ACCESS_URL, "/api/gaming/admin-portal/access"]);
    for (const options of [{}, { who: "member" as const }, { who: "member" as const, organizer: () => YES, hostAvailability: OPEN }]) {
      const home = await bootHome(options);
      await home.press();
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
    const door = inline.slice(inline.indexOf("Competitions: whether applications are open"), inline.indexOf("function wireAccount()"));
    expect(door.length).toBeGreaterThan(200);
    expect(door).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB|innerHTML|insertAdjacentHTML|\.href\s*=/);
    const home = await bootHome({ who: "member", organizer: () => YES, hostAvailability: OPEN });
    await home.press();
    const stored = [...Object.keys(home.win.localStorage), ...Object.keys(home.win.sessionStorage)].map((key) => `${key}=${home.win.localStorage.getItem(key) ?? home.win.sessionStorage.getItem(key)}`).join(" ");
    expect(stored).not.toMatch(/organizer|available|competitions-admin|become-a-host/i);
    expect(home.doc.cookie).toBe("");
  });
});
