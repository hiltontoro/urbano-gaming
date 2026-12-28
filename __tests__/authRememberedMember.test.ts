import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * How fast a page knows who is signed in (public/urbanoAuth.js, the REAL file, in jsdom).
 *
 * Moving from one page to another used to wait, one after another, for the configuration, the sign-in methods, the library and the
 * member. Now the methods hold nothing up, and the member's name and id are remembered for the tab, so the next page shows its
 * buttons at once and checks with the server behind them. These tests hold each answer back to prove what is waited for, and check
 * that nobody is ever shown somebody else's name or keeps a wrong one. Negative controls remove each protection from a COPY.
 * Synthetic people; nothing touches a network or a provider.
 */

const AUTH_SOURCE = readFileSync(path.join(process.cwd(), "public/urbanoAuth.js"), "utf8");
const KEY = "urbano.gaming.auth.member.v1";

const PEOPLE = {
  A: { id: "uid-A", email: "a@example.com", member: { gamingMemberId: "gm-A", displayName: "PersonaA", createdAt: "2026-02-01T00:00:00.000Z" } },
  B: { id: "uid-B", email: "b@example.com", member: { gamingMemberId: "gm-B", displayName: "PersonaB", createdAt: "2026-03-01T00:00:00.000Z" } },
};
type Who = keyof typeof PEOPLE;

const tick = (n = 25) => (async () => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); })();
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

function deferred<T = void>() {
  let release!: (value?: T) => void;
  const promise = new Promise<T>((resolve) => { release = resolve as (value?: T) => void; });
  return { promise, release };
}

interface PageOptions {
  who?: Who | null; // the stored session when the page loads
  stored?: string | null; // what this tab remembers from the page before
  member?: unknown; // what /api/gaming/member answers (undefined: the person's own)
  memberFails?: boolean;
  memberFailsFirst?: number; // only the first reads fail
  holdMember?: boolean;
  holdMethods?: boolean;
  methods?: { email: boolean; phone: boolean };
  source?: string;
}

async function loadPage(options: PageOptions = {}) {
  const who = options.who === undefined ? "A" : options.who;
  const sessionOf = (person: Who) => ({ access_token: `token-${person}`, user: { id: PEOPLE[person].id, email: PEOPLE[person].email } });
  const state = { session: who ? sessionOf(who) : null, listeners: [] as Array<(event: string, session: unknown) => void>, memberReads: 0, codes: [] as unknown[] };
  const memberGate = deferred();
  const methodsGate = deferred();
  if (!options.holdMember) memberGate.release();
  if (!options.holdMethods) methodsGate.release();
  const emit = (event: string) => state.listeners.slice().forEach((listener) => listener(event, state.session));
  const client = {
    auth: {
      onAuthStateChange(callback: (event: string, session: unknown) => void) {
        state.listeners.push(callback);
        setTimeout(() => callback("INITIAL_SESSION", state.session), 0); // as the real library does
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async getSession() { return { data: { session: state.session } }; },
      async signOut() { state.session = null; emit("SIGNED_OUT"); return { error: null }; },
      async signInWithOtp(payload: unknown) { state.codes.push(payload); return { data: {}, error: null }; },
    },
  };
  const fetchFake = async (url: string, init?: Record<string, any>) => {
    if (url === "/api/gaming/config") return { ok: true, status: 200, json: async () => ({ supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key" }) };
    if (url === "/api/gaming/auth-methods") {
      await methodsGate.promise;
      return { ok: true, status: 200, json: async () => options.methods ?? { email: true, phone: false } };
    }
    if (url === "/api/gaming/member") {
      state.memberReads += 1;
      const person = String(init?.headers?.Authorization ?? "").replace("Bearer token-", "") as Who;
      await memberGate.promise;
      if (options.memberFails || state.memberReads <= (options.memberFailsFirst ?? 0)) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ gamingMember: options.member === undefined ? PEOPLE[person].member : options.member }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const dom = new JSDOM("<!doctype html><html><body><div><button id=\"btn-signin\" type=\"button\">Sign in</button><p id=\"status\"></p></div></body></html>", {
    url: "http://localhost/duelo.html", runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(window) {
      const w = window as any;
      Object.defineProperty(w.navigator, "language", { value: "en-US", configurable: true });
      if (options.stored) w.sessionStorage.setItem(KEY, options.stored);
      w.supabase = { createClient: () => client };
      w.fetch = fetchFake;
      w.eval(`${options.source ?? AUTH_SOURCE}\nwindow.UrbanoAuth = UrbanoAuth;`);
    },
  });
  closers.push(() => dom.window.close());
  const win = dom.window as any;
  const auth = win.UrbanoAuth as Record<string, any>;
  const stored = () => win.sessionStorage.getItem(KEY) as string | null;
  const button = () => win.document.getElementById("btn-signin") as any;
  const switchTo = (person: Who | null) => { state.session = person ? sessionOf(person) : null; emit(person ? "SIGNED_IN" : "SIGNED_OUT"); };
  return { win, auth, state, stored, button, switchTo, releaseMember: () => memberGate.release(), releaseMethods: () => methodsGate.release() };
}

/** Whether a promise has answered after the page had time to work. */
async function answerOf<T>(promise: Promise<T>): Promise<{ answered: boolean; value?: T }> {
  const out: { answered: boolean; value?: T } = { answered: false };
  promise.then((value) => { out.answered = true; out.value = value; }, () => { out.answered = true; });
  await tick();
  return out;
}

const remembered = (who: Who, over: Record<string, unknown> = {}) =>
  JSON.stringify({ authUserId: PEOPLE[who].id, gamingMemberId: PEOPLE[who].member.gamingMemberId, displayName: PEOPLE[who].member.displayName, ...over });

describe("the member remembered for this tab", () => {
  it("a first page waits for /member and then keeps the id and name for the tab only", async () => {
    const page = await loadPage({ holdMember: true });
    const first = await answerOf(page.auth.getState());
    expect(first.answered).toBe(false); // nothing remembered: it asks first, as before
    page.releaseMember();
    await tick();
    expect(first.value).toMatchObject({ status: "authenticated", displayName: "PersonaA" });
    expect(JSON.parse(page.stored()!)).toEqual({ authUserId: "uid-A", gamingMemberId: "gm-A", displayName: "PersonaA" });
    expect(page.win.localStorage.length).toBe(0);
  });

  it("the next page of the tab answers at once, while /member is still pending, and still asks it", async () => {
    const page = await loadPage({ stored: remembered("A"), holdMember: true });
    const first = await answerOf(page.auth.getState({ remembered: true }));
    expect(first.answered).toBe(true);
    expect(first.value).toEqual({ status: "authenticated", email: "a@example.com", authUserId: "uid-A", gamingMemberId: "gm-A", displayName: "PersonaA" });
    expect(page.state.memberReads).toBe(1);
  });

  it("another person's session never gets the remembered name", async () => {
    const page = await loadPage({ who: "B", stored: remembered("A"), holdMember: true });
    const first = await answerOf(page.auth.getState({ remembered: true }));
    expect(first.answered).toBe(false);
    page.releaseMember();
    await tick();
    expect(first.value).toMatchObject({ authUserId: "uid-B", gamingMemberId: "gm-B", displayName: "PersonaB" });
  });

  it("a signed-out page does not use it and removes it", async () => {
    const page = await loadPage({ who: null, stored: remembered("A") });
    await expect(page.auth.getState({ remembered: true })).resolves.toEqual({ status: "unauthenticated" });
    expect(page.stored()).toBeNull();
  });

  it("signing out removes it", async () => {
    const page = await loadPage({});
    await page.auth.getState();
    expect(page.stored()).not.toBeNull();
    await expect(page.auth.signOut()).resolves.toEqual({ status: "unauthenticated" });
    expect(page.stored()).toBeNull();
  });

  it("somebody who still has to choose a username is never kept, so the ask is never skipped", async () => {
    const asked = { ...PEOPLE.A.member, usernameRequired: "RULE" };
    const page = await loadPage({ member: asked });
    await expect(page.auth.getState()).resolves.toMatchObject({ usernameRequired: "RULE" });
    expect(page.stored()).toBeNull();
  });

  it("when the server says another name, the pages and the header are told and the tab keeps the new one", async () => {
    const page = await loadPage({ stored: remembered("A", { displayName: "NombreViejo" }), holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    page.auth.attachSignInButton(page.button(), page.win.document.getElementById("status"));
    await tick();
    expect(page.button().textContent).toContain("NombreViejo");
    page.releaseMember();
    await tick(60);
    expect(told.at(-1)).toMatchObject({ status: "authenticated", displayName: "PersonaA" });
    expect(page.button().textContent).toContain("PersonaA");
    expect(JSON.parse(page.stored()!).displayName).toBe("PersonaA");
  });

  it("when the server says there is no member any more, the pages are told and it is removed", async () => {
    const page = await loadPage({ stored: remembered("A"), member: null, holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    await expect(page.auth.getState({ remembered: true })).resolves.toMatchObject({ status: "authenticated" });
    page.releaseMember();
    await tick(60);
    expect(told.at(-1)).toMatchObject({ status: "profile_incomplete" });
    expect(page.stored()).toBeNull();
  });

  it("when the server cannot be read, it is removed and the pages are told", async () => {
    const page = await loadPage({ stored: remembered("A"), memberFails: true, holdMember: true });
    let unavailable = 0;
    await page.auth.onIdentityUnavailable(() => { unavailable += 1; });
    await expect(page.auth.getState({ remembered: true })).resolves.toMatchObject({ status: "authenticated" });
    page.releaseMember();
    await tick(60);
    expect(unavailable).toBeGreaterThan(0);
    expect(page.stored()).toBeNull();
  });

  it("one failed read is not news: the second answer is the same, so no page is told and nothing is rebuilt", async () => {
    const page = await loadPage({ stored: remembered("A"), memberFailsFirst: 1, holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    let wrong = 0;
    page.auth.onRememberedMemberWrong(() => { wrong += 1; });
    await expect(page.auth.getState({ remembered: true })).resolves.toMatchObject({ status: "authenticated" });
    page.releaseMember();
    await tick(60);
    expect(wrong).toBe(0);
    expect(told).toEqual([]);
    expect(JSON.parse(page.stored()!).displayName).toBe("PersonaA");
  });

  it("when it cannot be read twice, a game's sign-in box goes back to «Reintentar»", async () => {
    const page = await loadPage({ stored: remembered("A"), memberFails: true, holdMember: true });
    page.win.eval(readFileSync(path.join(process.cwd(), "public/playGate.js"), "utf8"));
    const action = page.win.document.createElement("button");
    const box = page.win.PlayGate.block(action);
    page.win.document.body.append(box, action);
    await tick();
    expect(box.textContent).toContain("Juegas como PersonaA");
    expect(action.hidden).toBe(false);
    page.releaseMember();
    await tick(60);
    expect(box.textContent).toContain("No pudimos comprobar tu cuenta");
    expect(box.textContent).toContain("Reintentar");
    expect(action.hidden).toBe(true);
  });

  it("two failed reads followed by the same answer: the check behind forces no redraw", async () => {
    const page = await loadPage({ stored: remembered("A"), memberFailsFirst: 2, holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    let wrong = 0;
    page.auth.onRememberedMemberWrong(() => { wrong += 1; });
    await page.auth.getState({ remembered: true });
    await tick(); // the first Auth event arrives while the read is still out, as on a real page
    page.releaseMember();
    await tick(60);
    expect(page.state.memberReads).toBe(3);
    expect(wrong).toBe(1);
    expect(told).toEqual([]);
    expect(JSON.parse(page.stored()!).displayName).toBe("PersonaA");
  });

  it("without asking for it, getState never answers from memory: a caller that sends the name gets the server's", async () => {
    const page = await loadPage({ stored: remembered("A", { displayName: "NombreViejo" }), holdMember: true });
    const first = await answerOf(page.auth.getState());
    expect(first.answered).toBe(false);
    page.releaseMember();
    await tick();
    expect(first.value).toMatchObject({ displayName: "PersonaA" });
  });

  it("another account signing in while the check is pending ends with that account only", async () => {
    const page = await loadPage({ stored: remembered("A"), holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    page.auth.attachSignInButton(page.button(), page.win.document.getElementById("status"));
    await tick();
    page.switchTo("B");
    await tick();
    page.releaseMember();
    await tick(60);
    expect(told.at(-1)).toMatchObject({ authUserId: "uid-B", displayName: "PersonaB" });
    expect(page.button().textContent).toContain("PersonaB");
    expect(page.button().textContent).not.toContain("PersonaA");
    expect(JSON.parse(page.stored()!).authUserId).toBe("uid-B");
  });

  it("signing out while the check is pending removes it and the pages are told", async () => {
    const page = await loadPage({ stored: remembered("A"), holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    await expect(page.auth.getState({ remembered: true })).resolves.toMatchObject({ status: "authenticated" });
    page.switchTo(null);
    await tick();
    page.releaseMember();
    await tick(60);
    expect(told.at(-1)).toEqual({ status: "unauthenticated" });
    expect(page.stored()).toBeNull();
  });

  it("an Auth event that arrives while the header is reading again still draws the new name", async () => {
    const page = await loadPage({ stored: remembered("A", { displayName: "NombreViejo" }), holdMember: true });
    page.auth.attachSignInButton(page.button(), page.win.document.getElementById("status"));
    page.auth.onRememberedMemberWrong(() => page.switchTo("A")); // as a tab coming back to the front does
    await tick();
    expect(page.button().textContent).toContain("NombreViejo");
    page.releaseMember();
    await tick(60);
    expect(page.button().textContent).toContain("PersonaA");
  });

  it("a stored value that is not one of ours is ignored", async () => {
    for (const stored of ["not json", JSON.stringify({ authUserId: "uid-A" }), JSON.stringify({ authUserId: "uid-A", gamingMemberId: "", displayName: "x" })]) {
      const page = await loadPage({ stored, holdMember: true });
      const first = await answerOf(page.auth.getState({ remembered: true }));
      expect(first.answered, stored).toBe(false);
    }
  });
});

describe("the sign-in methods hold nothing up", () => {
  it("who is signed in is answered while the methods are still pending", async () => {
    const page = await loadPage({ holdMethods: true });
    const first = await answerOf(page.auth.getState());
    expect(first.value).toMatchObject({ status: "authenticated", displayName: "PersonaA" });
  });

  it("asking for the methods waits for them", async () => {
    const page = await loadPage({ holdMethods: true, methods: { email: true, phone: true } });
    const methods = await answerOf(page.auth.getAuthMethods());
    expect(methods.answered).toBe(false);
    page.releaseMethods();
    await tick();
    expect(methods.value).toEqual({ email: true, phone: true });
  });

  it("a phone code asked for early waits for the answer instead of refusing", async () => {
    const page = await loadPage({ who: null, holdMethods: true, methods: { email: true, phone: true } });
    const sent = await answerOf(page.auth.requestCode({ channel: "phone", identifier: "+50499999999", mode: "login" }));
    expect(sent.answered).toBe(false);
    page.releaseMethods();
    await tick();
    expect(sent.value).not.toMatchObject({ kind: "unavailable" });
    expect(page.state.codes).toHaveLength(1);
  });
});

describe("negative controls", () => {
  function mutated(from: string, to: string): string {
    expect(AUTH_SOURCE.split(from).length - 1, `mutation anchor: ${from}`).toBe(1);
    return AUTH_SOURCE.replace(from, to);
  }

  it("without checking whose name it is, B is shown A's", async () => {
    const source = mutated("return userId && seen && seen.authUserId === userId && ", "return userId && seen && ");
    const page = await loadPage({ source, who: "B", stored: remembered("A"), holdMember: true });
    const first = await answerOf(page.auth.getState({ remembered: true }));
    expect(first.value).toMatchObject({ authUserId: "uid-B", displayName: "PersonaA" }); // wrong: B is signed in
  });

  it("without telling the pages, they keep the old name", async () => {
    const source = mutated("if (same(member)) return;", "return;");
    const page = await loadPage({ source, stored: remembered("A", { displayName: "NombreViejo" }), holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    await page.auth.getState({ remembered: true });
    page.releaseMember();
    await tick(60);
    expect(told.map((next) => next.displayName)).not.toContain("PersonaA"); // wrong: nothing said it changed
  });

  it("without the second try, one failed read would be announced", async () => {
    const source = mutated("if (err && err.name === \"AbortError\") throw err; return read();", "throw err;");
    const page = await loadPage({ source, stored: remembered("A"), memberFailsFirst: 1, holdMember: true });
    let wrong = 0;
    page.auth.onRememberedMemberWrong(() => { wrong += 1; });
    await page.auth.getState({ remembered: true });
    page.releaseMember();
    await tick(60);
    expect(wrong).toBe(1); // wrong: a single failure was treated as news
  });

  it("forcing the pages after a failed read would rebuild them", async () => {
    const source = mutated("publishIdentity(); // says it cannot be read", "resetOwed = true; publishIdentity(); // says it cannot be read");
    const page = await loadPage({ source, stored: remembered("A"), memberFailsFirst: 2, holdMember: true });
    const told: any[] = [];
    await page.auth.onIdentityChange((next: any) => told.push(next));
    await page.auth.getState({ remembered: true });
    page.releaseMember();
    await tick(60);
    expect(told.length).toBeGreaterThan(0); // wrong: nothing changed, and every page was drawn again
  });

  it("answering from memory without being asked would hand out an old name", async () => {
    const source = mutated("(options && options.remembered && (await rememberedState()))", "(await rememberedState())");
    const page = await loadPage({ source, stored: remembered("A", { displayName: "NombreViejo" }), holdMember: true });
    const first = await answerOf(page.auth.getState());
    expect(first.value).toMatchObject({ displayName: "NombreViejo" }); // wrong: a caller that sends the name would send this
  });

  it("without marking the header as changed, that Auth event would leave the old name", async () => {
    const source = mutated("identityChangedUnderHeader = true; // if an Auth event takes over this read", "// if an Auth event takes over this read");
    const page = await loadPage({ source, stored: remembered("A", { displayName: "NombreViejo" }), holdMember: true });
    page.auth.attachSignInButton(page.button(), page.win.document.getElementById("status"));
    page.auth.onRememberedMemberWrong(() => page.switchTo("A"));
    await tick();
    page.releaseMember();
    await tick(60);
    expect(page.button().textContent).toContain("NombreViejo"); // wrong: the server said PersonaA
  });

  it("keeping somebody who must choose a username would be caught", async () => {
    const source = mutated("if (!member || member.usernameRequired) window", "if (!member) window");
    const page = await loadPage({ source, member: { ...PEOPLE.A.member, usernameRequired: "RULE" } });
    await page.auth.getState();
    expect(page.stored()).not.toBeNull(); // wrong: the next page would show its buttons before asking for the username
  });

  it("waiting for the methods again would hold up the first answer", async () => {
    const source = mutated("const [config] = await Promise.all(", "await authMethodsRead;\n        const [config] = await Promise.all(");
    const page = await loadPage({ source, holdMethods: true });
    const first = await answerOf(page.auth.getState({ remembered: true }));
    expect(first.answered).toBe(false);
  });
});

describe("who asks to be answered from memory", () => {
  const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

  it("the screens that draw and then draw again do; the pages that send the name do not", () => {
    for (const file of ["public/urbanoAuth.js", "public/playGate.js", "public/puzzleLevels.js", "public/host.html", "public/index.html", "public/palabra.js"]) {
      expect(source(file), file).toContain("getState({ remembered: true })");
    }
    for (const file of ["public/sala.js", "public/participant.html"]) expect(source(file), file).not.toContain("remembered: true");
  });
});
