import { describe, expect, it, vi } from "vitest";

import {
  CONTEST, CONTESTS, INST, KEYS, NAMES, PAGES, ROUNDS, TEXTS, contestBody, loadPage, uuid,
} from "./helpers/contestPageHarness";
import type { Call, Json, Key, Page, Reply } from "./helpers/contestPageHarness";

/**
 * UG-IV-GATE-018 — the operator's STATION, the ACTUAL shipped page parsed and run whole in jsdom with the real logic modules, a stubbed identity seam and
 * a scripted fake server. What these tests pin is behaviour: what each credential is for, what the page sends at each step (and that it sends nothing
 * before the operator acts), what keeps a category from opening, and that the delivery number exists on the page only while the operator asks for it.
 * The real camera pipeline (a canvas) is verified in a real browser; everything around it is here.
 */

vi.setConfig({ testTimeout: 60_000 });

const HOST: Record<Key, string> = { MOST_ELABORATE: "host-1", SEXIEST: "host-2", BEST_GROUP: "host-3", FUNNIEST: "host-4" };
const SESSION: Record<Key, string> = { MOST_ELABORATE: uuid(51), SEXIEST: uuid(52), BEST_GROUP: uuid(53), FUNNIEST: uuid(54) };
const STORE = "cv:operator:contest:v1";
const keysJson = () => JSON.stringify({ contestId: CONTEST, ownerUserId: "stub-user", categories: Object.fromEntries(KEYS.map((k) => [k, { instanceId: INST[k], sessionId: SESSION[k], hostToken: HOST[k] }])) });
const operatorAuth = { status: "authenticated", email: "operador@ensayo.invalid" } as const;
const NUMBER = "+50499887766";

const entry = (n: number, over: Json = {}) => ({
  entryId: uuid(200 + n), label: `#${1000 + n}`, association: "CONFIRMED", media: "APPROVED", photoId: uuid(300 + n), promotional: "NOT_ASKED", withdrawn: false, carried: false, claimable: false, claimExpiresAt: null,
  kind: "INDIVIDUAL", groupEntryId: null, memberConsent: null, groupComplete: null, entryConsent: true, photoDecision: "APPROVED", publicCode: `HAL-${["22222", "33333", "44444", "55555"][n - 1] ?? "66666"}`, publicName: `Concursante ${n}`,
  selfRegistered: true, hasWhatsapp: true, deliveryStatus: "PENDING", ...over,
});
const overview = (entries: Json[], over: Json = {}) => ({ roundRole: "PRELIMINARY", isTest: false, sessionState: "LOBBY_OPEN", interactionState: null, opened: false, closed: false, published: false, serverNow: "2026-11-01T03:00:00.000Z", deadlineAt: null, review: null, entries, ...over });

interface OpWorld {
  overviews?: Partial<Record<Key, Json>>;
  found?: Record<string, { instanceId: string; categoryKey: Key; entryId: string }>;
  results?: Json;
  contest?: Parameters<typeof contestBody>[0];
  reply?: (call: Call) => Reply | undefined | Promise<Reply | undefined>;
}
function opServer(w: OpWorld = {}) {
  const state = { overviews: { ...(w.overviews ?? {}) } as Partial<Record<Key, Json>> };
  const responder = async (call: Call): Promise<Reply> => {
    const u = call.url.replace("http://localhost", "");
    const custom = w.reply ? await w.reply(call) : undefined;
    if (custom) return custom;
    if (u === `${CONTESTS}/${CONTEST}`) return { status: 200, json: contestBody(w.contest ?? {}) };
    const r = u.match(new RegExp(`^${ROUNDS}/([0-9a-f-]{36})/operator/(.+?)(\\?.*)?$`));
    if (r) {
      const key = KEYS.find((k) => INST[k] === r[1])!;
      // every operator call proves WHO (the bearer) and WHICH event (this category's own host token)
      if (!call.headers.Authorization || call.headers["x-host-token"] !== HOST[key]) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
      // like the real server, an overview says which contest and which category it belongs to (a restored copy is checked against it)
      if (r[2] === "overview") return { status: 200, json: { contestId: CONTEST, categoryKey: key, ...(state.overviews[key] ?? overview([])) } };
      if (r[2] === "candidacies") {
        const code = decodeURIComponent((u.split("code=")[1] ?? "").split("&")[0]);
        const hit = w.found?.[code];
        const e = hit ? (state.overviews[hit.categoryKey]?.entries as Json[]).find((x) => x.entryId === hit.entryId) : null;
        return { status: 200, json: { valid: true, candidacy: hit && e ? { entryId: e.entryId, instanceId: hit.instanceId, categoryKey: hit.categoryKey, publicCode: code, publicName: e.publicName } : null } };
      }
      if (r[2] === "results") return { status: 200, json: w.results ?? { rows: [], evidence: {} } };
      if (/\/contact$/.test(r[2])) return { status: 200, json: { whatsapp: NUMBER, deliveryStatus: "PENDING", message: "Hola Concursante 1, te escribimos del concurso de disfraces de The Pub by Beer Box. Tu código de candidatura es HAL-22222. Aquí está tu ficha: http://localhost/x", whatsappUrl: `https://wa.me/50499887766?text=${encodeURIComponent("Hola Concursante 1")}`, ficheUrl: "http://localhost/x", publicCode: "HAL-22222", publicName: "Concursante 1" } };
      if (/\/delivery$/.test(r[2])) return { status: 200, json: { entryId: "x", deliveryStatus: "DELIVERED", deliveredAt: "2026-11-01T03:10:00.000Z" } };
      // the acts change what the next read says, as the real server does
      const change = (patch: Json) => { state.overviews[key] = { ...(state.overviews[key] ?? overview([])), ...patch }; };
      if (r[2] === "open") { change({ opened: true }); return { status: 201, json: { started: {} } }; }
      if (r[2] === "close") { change({ closed: true }); return { status: 200, json: { closure: {} } }; }
      if (r[2] === "review") { change({ review: { current: true } }); return { status: 201, json: { review: {} } }; }
      if (r[2] === "publish") { change({ published: true }); return { status: 201, json: { publication: {} } }; }
      if (/\/(confirmation|consent|decision|name|photo|association|members|member-consent|withdrawal)$/.test(r[2]) || /^entries/.test(r[2]) || r[2] === "listing") return { status: r[2].endsWith("photo") || r[2].endsWith("consent") ? 201 : 200, json: { photoId: uuid(399), entry: { entryId: uuid(250), claimCode: "ABCDEFGHJKMN" } } };
    }
    if (u.endsWith("/schedule") || u === "/api/sessions" || /\/api\/sessions\/.+\/(capabilities|lock)$/.test(u) || u === ROUNDS) return { status: 200, json: {} };
    return { status: 404, json: { code: "NOT_FOUND" } };
  };
  return { state, responder };
}

/** jsdom has no canvas: give the page a camera pipeline its real code can run end to end (the real encoder is verified in a real browser). */
const camera = (w: Record<string, any>) => {
  w.Image = class { naturalWidth = 640; naturalHeight = 480; onload: (() => void) | null = null; onerror: (() => void) | null = null; set src(_v: string) { setTimeout(() => this.onload?.(), 0); } };
  w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
  w.HTMLCanvasElement.prototype.toDataURL = () => "data:image/jpeg;base64,QUJD";
};
const station = (w: OpWorld = {}, extra: { auth?: Parameters<typeof loadPage>[0]["auth"]; local?: Record<string, string>; prepare?: (w: Record<string, any>) => void } = {}) => {
  const server = opServer(w);
  return loadPage({ html: PAGES.operator, query: "", respond: server.responder, auth: extra.auth ?? operatorAuth, local: extra.local ?? { [STORE]: keysJson() }, prepare: (win) => { camera(win); extra.prepare?.(win); } }).then((p) => Object.assign(p, { server }));
};
const readyWorld = (over: Partial<OpWorld> = {}): OpWorld => ({
  overviews: {
    MOST_ELABORATE: overview([entry(1), entry(2)]),
    SEXIEST: overview([entry(1, { entryId: uuid(260) }), entry(2, { entryId: uuid(261) })]),
    BEST_GROUP: overview([entry(1, { entryId: uuid(270), kind: "GROUP", groupComplete: true })]),
    FUNNIEST: overview([entry(1, { entryId: uuid(280) }), entry(2, { entryId: uuid(281), association: "UNCLAIMED", media: "NONE", entryConsent: false, photoDecision: null, deliveryStatus: null })]),
  },
  ...over,
});
const writes = (p: Page, re: RegExp) => p.posts().filter((c) => re.test(c.url));
/** the operator takes the photograph with the page's own camera input: the page encodes it and uploads it itself */
const takePhoto = async (p: Page) => {
  const input = p.$("#photoInput") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new p.win.File(["jpeg"], "foto.jpg", { type: "image/jpeg" })], configurable: true });
  input.dispatchEvent(new p.win.Event("change", { bubbles: true }));
  await p.settle(120);
};
// ---- the shared identity component, played by the test --------------------------------------------------------------------------------------------
// The page meets the signed-in person only through UrbanoAuth (public/urbanoAuth.js). It registers with onIdentityReset / onIdentityChange (and could with
// onAuthStateChange); the COMPONENT calls back — a reset SYNCHRONOUSLY, before anything is looked up, the moment the signed-in person changes or signs out
// (never for a token refresh); then onIdentityChange with the new state; onAuthStateChange on every Auth event, a token refresh included. These helpers
// change who is signed in and emit exactly what the component emits, from "another tab": no button of the page is ever pressed.
interface Person { id: string; email: string; name: string; token: string; incomplete?: boolean }
const PERSON_A: Person = { id: "00000000-0000-4000-8000-0000000000a1", email: "operadora.ficticia@example.invalid", name: "Operadora Ficticia", token: "token-a" };
const PERSON_B: Person = { id: "00000000-0000-4000-8000-0000000000b1", email: "intrusa.ficticia@example.invalid", name: "Intrusa Ficticia", token: "token-b" };
/** signed in but without a profile yet: the page offers the profile step, not the station */
const PERSON_NEW: Person = { id: "00000000-0000-4000-8000-0000000000c1", email: "recien.llegada.ficticia@example.invalid", name: "", token: "token-c", incomplete: true };
function identitySeam(start: Person | null = PERSON_A) {
  let current = start;
  const listeners = { reset: [] as Array<(e: { userId: string | null }) => void>, change: [] as Array<(s: Json) => void>, auth: [] as Array<() => void> };
  // the access tokens the scripted server accepts as the designated operator's (every other bearer is refused, as the real server refuses it)
  const authorized = new Set<string>(start ? [start.token] : []);
  // What the page asked of the component, and what the test holds back. The Auth client can be slow: it queues reads behind a session renewal or another tab.
  const stats = { looks: 0, tokens: 0 };
  const heldTokens: Array<{ skip: number; wait: Promise<void>; as?: { token: string | null }; fails?: boolean }> = [];
  const heldLooks: Array<{ wait: Promise<void> }> = [];
  const intervals: Array<{ fn: () => void; ms: number }> = [];
  let failures = 0, clockOffset = 0;
  const stateOf = (who: Person | null): Json =>
    who ? { status: who.incomplete ? "profile_incomplete" : "authenticated", email: who.email, authUserId: who.id, gamingMemberId: `member-${who.id}`, displayName: who.name } : { status: "unauthenticated" };
  const register = <T,>(list: T[]) => async (callback: T) => { list.push(callback); return () => { const i = list.indexOf(callback); if (i >= 0) list.splice(i, 1); }; };
  return {
    listeners, stats, intervals,
    prepare(w: Record<string, any>) {
      const auth = w.UrbanoAuth;
      // A look at who is signed in answers about the person signed in WHEN IT WAS MADE, however late the answer comes.
      auth.getState = () => { stats.looks++; const answer = stateOf(current); const held = heldLooks.shift(); return held ? held.wait.then(() => answer) : Promise.resolve(answer); };
      auth.getAccessToken = () => {
        stats.tokens++;
        if (failures > 0) { failures--; return Promise.reject(new Error("the session client could not answer")); }
        const next = heldTokens[0];
        if (next && next.skip > 0) next.skip--;
        else if (next) { heldTokens.shift(); return next.wait.then(() => { if (next.fails) throw new Error("the session client could not answer"); return next.as ? next.as.token : current ? current.token : null; }); }
        return Promise.resolve(current ? current.token : null);
      };
      auth.onIdentityReset = register(listeners.reset);
      auth.onIdentityChange = register(listeners.change);
      auth.onAuthStateChange = register(listeners.auth);
      // The page's timers and its clock are the test's: the poller runs when the test says, and time passes when the test says.
      w.setInterval = (fn: () => void, ms: number) => { intervals.push({ fn, ms }); return intervals.length; };
      const now = w.Date.now.bind(w.Date);
      w.Date.now = () => now() + clockOffset;
    },
    authorize(who: Person) { authorized.add(who.token); },
    isAuthorized: (header?: string) => typeof header === "string" && authorized.has(header.replace(/^Bearer /, "")),
    /** Auth's session is replaced (another person, or nobody) and the component announces it AT ONCE, synchronously, with nothing looked up yet. The same person again is no change: nothing is raised. */
    resetTo(who: Person | null) {
      if ((who ? who.id : null) === (current ? current.id : null)) return;
      current = who;
      listeners.reset.slice().forEach((callback) => callback({ userId: who ? who.id : null }));
    },
    /** ...and then, once it has resolved who that is, the new state */
    changed() { listeners.change.slice().forEach((callback) => callback(stateOf(current))); },
    /** a token refresh: the SAME person with a new access token — the component raises onAuthStateChange only, never a reset or a change */
    refreshToken(next: string) {
      if (current) { if (authorized.has(current.token)) authorized.add(next); current = { ...current, token: next }; }
      listeners.auth.slice().forEach((callback) => callback());
    },
    /** The next read of the access token (after `skip` others) ends only when `wait` does, and then answers `as` — or, if that is not said, the token of whoever is signed in THEN, as the Auth client does when it finally gets to it — or fails. */
    holdNextToken(wait: Promise<void>, options: { as?: string | null; skip?: number; fails?: boolean } = {}) { heldTokens.push({ skip: options.skip ?? 0, wait, as: "as" in options ? { token: options.as ?? null } : undefined, fails: options.fails }); },
    /** The next read of the access token fails, as it does when the Auth client cannot answer. */
    failNextToken() { failures++; },
    /** The next look at who is signed in ends only when `wait` does — with the answer about who WAS signed in when it began. */
    holdNextLook(wait: Promise<void>) { heldLooks.push({ wait }); },
    /** Time passes for the page (its own clock, not the test runner's). */
    advance(ms: number) { clockOffset += ms; },
    /** The session changes and the component has not said so yet (the window between another tab's write and this tab hearing it): no reset, no change. */
    swapQuietly(who: Person | null) { current = who; },
    /** The page's 12-second poller fires once. */
    poll() { intervals.filter((i) => i.ms === 12000).forEach((i) => i.fn()); },
  };
}
type Seam = ReturnType<typeof identitySeam>;
const deferred = () => { let open!: () => void; const wait = new Promise<void>((resolve) => { open = resolve; }); return { wait, open }; };

/** what a browser does by itself when a picture decodes or cannot be decoded (jsdom decodes nothing, so the test says when) */
const pictureLoads = async (p: Page) => { p.$("img.preview")?.dispatchEvent(new p.win.Event("load")); await p.settle(); };
const pictureFails = async (p: Page) => { p.$("img.preview")?.dispatchEvent(new p.win.Event("error")); await p.settle(); };

describe("rehearsal/live selection and explicit registration", () => {
  it("offers the creation of a contest configured by data — and nothing of the historical contest's creation or preload — without creating anything on load", async () => {
    const p = await station({}, { local: {} });
    await p.clickSel("#goConfig");
    expect(p.text("#createConfigured")).toBe("Crear concurso");
    expect((p.$("#cfgPurpose") as HTMLSelectElement).value).toBe("REHEARSAL"); // an explicit choice, defaulting to the safe one
    expect(p.$("#createContest")).toBeNull();
    expect(p.$("#createRehearsal")).toBeNull();
    expect(p.$("#fillPlan")).toBeNull();
    expect(p.text("#main")).not.toMatch(/Halloween|HALLOWEEN/);
    expect(p.posts()).toEqual([]);
  });
  it("keeps the saved contest when selecting a fresh second one", async () => {
    const p = await station();
    const select = p.$("#contestSelector") as HTMLSelectElement;
    expect(select.options).toHaveLength(2);
    expect(select.options[1].textContent).toMatch(/^REAL · Concurso/); // purpose, name (or a plain word) — never a hard-coded event
    select.value = ""; select.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle();
    expect(p.$("#createConfigured")).toBeTruthy();
    expect(JSON.parse(p.win.localStorage.getItem("cv:operator:workspaces:v1")!)[0].contestId).toBe(CONTEST);
    expect(p.posts()).toEqual([]);
  });
  it("requires a confirmation and sends only the manual registration operation, never Voting open", async () => {
    const p=await station({ reply: (c) => c.url.endsWith("/operator/registration") ? {status:200,json:{registration:{}}} : undefined });
    await p.clickSel('[data-tab="config"]');
    await p.clickSel("#openRegistration");
    expect(p.posts()).toHaveLength(0);
    expect(p.text("#modalRoot")).toContain("Esto no abre la votación");
    await p.clickSel("#modalConfirm");
    expect(writes(p,/\/operator\/registration$/)).toHaveLength(1);
    expect(writes(p,/\/operator\/open$/)).toHaveLength(0);
  });
  it("takes rehearsal status from the server and disables Home listing",async()=>{
    const p=await station({reply:(c)=>c.url===`${CONTESTS}/${CONTEST}`?{status:200,json:{...contestBody(),mode:"REHEARSAL"}}:undefined});
    await p.clickSel('[data-tab="config"]');
    expect(p.text("#workspaceCard")).toContain("ENSAYO");
    expect((p.$("#toggleListing") as HTMLButtonElement).disabled).toBe(true);
    expect(p.$("#fillRehearsal")).toBeTruthy();
  });
});

// ---------------------------------------------------------------- identity and the operator's keys

describe("the station: who may use it, and what this browser keeps", () => {
  it("signed out it offers only the sign-in and makes no request at all — not even with the keys in the browser", async () => {
    const p = await station({}, { auth: { status: "unauthenticated" } });
    expect(p.$("#stepIdentity")).toBeTruthy();
    expect(p.$("#tabs")!.className).toContain("hidden");
    expect(p.calls).toEqual([]);
    expect(p.text()).not.toMatch(/HAL-|Concursante/);
  });

  it("says a username belongs to someone else instead of asking to check it", async () => {
    const p = await station({}, { auth: { status: "unauthenticated" } });
    await p.type(p.$("#email"), "operador@ensayo.invalid");
    await p.clickSel("#sendEmail");
    await p.type(p.$("#authCode"), "12345678");
    await p.clickSel("#verifyEmail");
    p.win.UrbanoAuth.completeProfile = async () => ({ status: "error", kind: "name_taken", message: "Ese nombre de usuario ya está en uso. Probá con otro." });
    await p.type(p.$("#displayName"), "Marta");
    await p.clickSel("#saveProfile");
    expect(p.text()).toContain("Ese nombre de usuario ya está en uso. Probá con otro.");
  });

  it("an accepted code whose first profile read failed goes on when the second read works", async () => {
    const p = await station({}, { auth: { status: "unauthenticated" } });
    await p.type(p.$("#email"), "operador@ensayo.invalid");
    await p.clickSel("#sendEmail");
    p.answerVerify({ status: "error", kind: "profile_unavailable", message: "double" }, { status: "profile_incomplete", email: "operador@ensayo.invalid" });
    await p.type(p.$("#authCode"), "12345678");
    await p.clickSel("#verifyEmail");
    expect(p.$("#stepProfile")).toBeTruthy(); // the account was read again and the page carries on
    expect(p.text()).not.toContain("Tu código fue aceptado, pero no pudimos cargar tu perfil.");
    expect(p.text()).not.toContain("El código no es correcto");
  });

  it("an accepted code whose profile cannot be read is never called a wrong code", async () => {
    const p = await station({}, { auth: { status: "unauthenticated" } });
    await p.type(p.$("#email"), "operador@ensayo.invalid");
    await p.clickSel("#sendEmail");
    p.answerVerify({ status: "error", kind: "profile_unavailable", message: "double" });
    await p.type(p.$("#authCode"), "12345678");
    await p.clickSel("#verifyEmail");
    expect(p.text()).toContain("Tu código fue aceptado, pero no pudimos cargar tu perfil.");
    expect(p.text()).not.toContain("El código no es correcto");
    expect(p.calls).toEqual([]);
  });

  it("signed in with no keys it says there is no contest in this browser and leads to the configuration — and reads nothing", async () => {
    const p = await station({}, { local: {} });
    expect(p.text("#noContest")).toContain("Este navegador todavía no tiene las claves");
    expect(p.$("#goConfig")).toBeTruthy();
    expect(p.calls).toEqual([]);
  });

  it("restores the keys from a copy, refuses a file that is not a copy, and then reads the four categories with each one's own host token", async () => {
    const p = await station({ ...readyWorld() }, { local: {} });
    await p.clickSel("#goConfig");
    const input = p.$("#restoreInput") as HTMLInputElement;
    const pick = async (text: string) => { Object.defineProperty(input, "files", { value: [{ text: async () => text }], configurable: true }); input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle(); };
    await pick("this is not a copy");
    expect(p.text("#errorMsg")).toBe("Ese archivo no es una copia válida de las claves.");
    expect(p.win.localStorage.getItem(STORE)).toBeNull();
    await pick(keysJson());
    expect(p.text("#noticeMsg")).toBe("Copia comprobada. Concurso cargado en este navegador.");
    expect(JSON.parse(p.win.localStorage.getItem(STORE)!).contestId).toBe(CONTEST);
    const overviews = p.calls.filter((c) => /operator\/overview/.test(c.url));
    expect(overviews).toHaveLength(4);
    for (const c of overviews) {
      const key = KEYS.find((k) => c.url.includes(INST[k]))!;
      expect(c.headers["x-host-token"]).toBe(HOST[key]);
      expect(c.headers.Authorization).toBe("Bearer stub-access-token");
    }
  });

  it("offers recovery directly on a second device, without going through contest creation", async () => {
    const p = await station(readyWorld(), { local: {} });
    expect(p.text("#noContest")).toContain("Entrar a un concurso existente");
    expect(p.$("#restoreKeys")).toBeTruthy();
    expect(p.$("#restoreInput")).toBeTruthy();
    expect(p.$("#createContest")).toBeNull();
    expect(p.calls).toHaveLength(0);
    p.win.close();
  });

  it("does not replace saved contests or claim recovery when the server rejects the imported credentials", async () => {
    const p = await station({ reply: c => /operator\/overview/.test(c.url) && c.headers["x-host-token"] === "wrong-key" ? { status: 403, json: { code: "HOST_TOKEN_MISMATCH" } } : undefined });
    await p.clickSel('[data-tab="config"]');
    const before = p.win.localStorage.getItem(STORE);
    const backup = JSON.parse(keysJson());
    backup.categories.MOST_ELABORATE.hostToken = "wrong-key";
    const input = p.$("#restoreInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [{ text: async () => JSON.stringify(backup) }], configurable: true });
    input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle();
    expect(p.win.localStorage.getItem(STORE)).toBe(before);
    expect(p.text("#noticeMsg")).not.toContain("restauradas");
    expect(p.text("#errorMsg")).toContain("no corresponden");
    expect(p.posts()).toHaveLength(0);
    p.win.close();
  });

  it("handles unreadable backups and permits another attempt without a stuck screen", async () => {
    const p = await station(readyWorld(), { local: {} });
    await p.clickSel("#goConfig");
    const input = p.$("#restoreInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [{ text: async () => { throw new Error("unreadable"); } }], configurable: true });
    input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle();
    expect(p.text("#errorMsg")).toContain("No pudimos leer");
    expect(p.win.localStorage.getItem(STORE)).toBeNull();
    expect(p.calls).toHaveLength(0);
    expect((p.$("#restoreKeys") as HTMLButtonElement).disabled).toBe(false);
    p.win.close();
  });

  it("rejects an empty or oversized backup without contacting the server", async () => {
    const p = await station(readyWorld(), { local: {} });
    await p.clickSel("#goConfig");
    for (const file of [{ text: async () => JSON.stringify({ contestId: CONTEST, categories: {} }) }, { size: 70_000, text: async () => { throw Error("must not read"); } }]) {
      const input = p.$("#restoreInput") as HTMLInputElement;
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle();
      expect(p.text("#errorMsg")).toBeTruthy();
      expect(p.calls).toHaveLength(0);
    }
    p.win.close();
  });

  it("recovers the same contest in a second isolated browser without creating categories or changing the first browser", async () => {
    const first = await station(readyWorld());
    const saved = first.win.localStorage.getItem(STORE)!;
    const second = await station(readyWorld(), { local: {} });
    const input = second.$("#restoreInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [{ text: async () => saved }], configurable: true });
    input.dispatchEvent(new second.win.Event("change", { bubbles: true })); await second.settle();
    expect(second.$("#codeSearch")).toBeTruthy();
    expect(second.text("#noticeMsg")).toContain("Copia comprobada");
    expect(JSON.parse(second.win.localStorage.getItem(STORE)!).contestId).toBe(CONTEST);
    expect(first.win.localStorage.getItem(STORE)).toBe(saved);
    expect(first.posts()).toHaveLength(0);
    expect(second.posts()).toHaveLength(0);
    first.win.close(); second.win.close();
  });

  it("does not persist a backup before validation, including while a visibility event happens", async () => {
    let release!: () => void;
    let restoring = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const p = await station({ reply: async c => {
      if (restoring && /operator\/overview/.test(c.url)) {
        await gate;
        return { status: 503, json: { code: "NETWORK" } };
      }
      return undefined;
    } }, { local: {} });
    restoring = true;
    const input = p.$("#restoreInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [{ text: async () => keysJson() }], configurable: true });
    input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle();
    p.doc.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle();
    expect(p.win.localStorage.getItem(STORE)).toBeNull();
    expect(p.calls.filter(c => /operator\/overview/.test(c.url))).toHaveLength(4);
    release(); await p.settle();
    expect(p.win.localStorage.getItem(STORE)).toBeNull();
    expect(p.text("#noticeMsg")).not.toContain("Copia comprobada");
    expect(p.text("#errorMsg")).toContain("No pudimos comprobar");
    expect((p.$("#restoreKeys") as HTMLButtonElement).disabled).toBe(false);
    expect(p.posts()).toHaveLength(0);
    p.win.close();
  });

  it("shows the four categories' state at a glance: where each stands, how many are ready and how many still need something", async () => {
    const p = await station(readyWorld());
    const strip = p.spaced("#strip");
    expect(strip).toContain("Más Elaborado Preparando 2 listas · 0 por completar");
    expect(strip).toContain("Dúo o Grupo Preparando 1 lista · 0 por completar");
    expect(strip).toContain("Más Divertido Preparando 1 lista · 1 por completar");
  });

  it("a refusal of the server is told in plain words and never repeats a technical text", async () => {
    const p = await station({ reply: (c) => (/operator\/overview/.test(c.url) ? { status: 403, json: { code: "HOST_TOKEN_MISMATCH" } } : undefined) });
    expect(p.text("#errorMsg")).toBe("Las claves guardadas en este navegador no corresponden a este concurso. Restaurá la copia de seguridad.");
  });
});

// ---------------------------------------------------------------- the station itself

// UG post-Halloween correction. Every read of an imported pair answering 200 proves that the pair is VALID; it does not prove that the pair belongs under that
// category of THIS contest. The page checks the copy against two things only the server says: the contest's own list of categories (key → instance) and
// each category's own overview (contest, key). Nothing the file claims about itself is an authority.
describe("restoring a copy: what it claims must agree with what the server says about THIS contest", () => {
  const WORKSPACES = "cv:operator:workspaces:v1";
  const FOREIGN = uuid(77);
  const OTHER_CONTEST = "d1d1d1d1-3333-4444-8555-666666666666";
  const copyOf = (mutate: (copy: any) => void = () => {}) => { const copy = JSON.parse(keysJson()); mutate(copy); return copy; };
  const kept = (p: Page) => ({ keys: p.win.localStorage.getItem(STORE), workspaces: p.win.localStorage.getItem(WORKSPACES) });
  const restore = async (p: Page, copy: unknown) => {
    const input = p.$("#restoreInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [{ text: async () => JSON.stringify(copy) }], configurable: true });
    input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle();
  };
  /** a browser that already runs a contest, on the page where a copy is restored */
  const running = async (reply?: OpWorld["reply"]) => { const p = await station(readyWorld({ reply })); await p.clickSel('[data-tab="config"]'); return p; };
  /** nothing was replaced: the saved workspace is still what is stored AND what the page reads with (each category with its own instance, in order) */
  const refused = async (p: Page, before: ReturnType<typeof kept>, message: RegExp) => {
    expect(kept(p)).toEqual(before);
    expect(p.text("#errorMsg")).toMatch(message);
    expect(p.$("#noticeMsg")).toBeNull();
    expect(p.posts()).toHaveLength(0);
    expect((p.$("#restoreKeys") as HTMLButtonElement).disabled).toBe(false);
    const from = p.calls.length;
    p.doc.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle();
    const reads = p.calls.slice(from).filter((c) => /operator\/overview/.test(c.url));
    expect(reads.map((c) => KEYS.find((k) => c.url.includes(INST[k])))).toEqual([...KEYS]);
    for (const c of reads) expect(c.headers["x-host-token"]).toBe(HOST[KEYS.find((k) => c.url.includes(INST[k]))!]);
  };

  it("refuses a copy whose categories hold each other's valid credentials, and keeps the saved workspace", async () => {
    const p = await running();
    const before = kept(p);
    // every (instance, key) pair is valid and every read answers 200; each pair sits under the other category's name
    await restore(p, copyOf((c) => { [c.categories.MOST_ELABORATE, c.categories.SEXIEST] = [c.categories.SEXIEST, c.categories.MOST_ELABORATE]; }));
    await refused(p, before, /no corresponde/);
    p.win.close();
  });

  it("refuses an instance named under two categories, and an instance that belongs to another contest — even one that claims to be of this contest", async () => {
    let claims = OTHER_CONTEST;
    const reply: OpWorld["reply"] = (c) => {
      // the stranger is a perfectly valid category of ANOTHER contest, with its own host token
      if (c.url === `${ROUNDS}/${FOREIGN}/operator/overview`) return c.headers.Authorization && c.headers["x-host-token"] === "host-other" ? { status: 200, json: { ...overview([]), contestId: claims, categoryKey: "FUNNIEST" } } : { status: 403, json: { code: "OPERATOR_REQUIRED" } };
      return undefined;
    };
    const p = await running(reply);
    const before = kept(p);
    await restore(p, copyOf((c) => { c.categories.SEXIEST = { ...c.categories.MOST_ELABORATE }; }));
    await refused(p, before, /no corresponde/);
    await restore(p, copyOf((c) => { c.categories.FUNNIEST = { instanceId: FOREIGN, sessionId: uuid(78), hostToken: "host-other" }; }));
    await refused(p, before, /no corresponde/);
    claims = CONTEST; // it even says it is of this contest: the server's own list for the contest does not include it
    await restore(p, copyOf((c) => { c.categories.FUNNIEST = { instanceId: FOREIGN, sessionId: uuid(78), hostToken: "host-other" }; }));
    await refused(p, before, /no corresponde/);
    p.win.close();
  });

  it("refuses a copy when the server's answers are not enough to check it, and a failed check changes nothing", async () => {
    let answer: "ok" | "no-categories" | "no-instances" | "no-identity" | "contest-fails" = "ok";
    const reply: OpWorld["reply"] = (c) => {
      const u = c.url.replace("http://localhost", "");
      if (u === `${CONTESTS}/${CONTEST}`) {
        if (answer === "no-categories") return { status: 200, json: { ...contestBody(), categories: [] } };
        if (answer === "no-instances") return { status: 200, json: { ...contestBody(), categories: contestBody().categories.map((x: Json) => ({ ...x, instanceId: undefined })) } };
        if (answer === "contest-fails") return { status: 500, json: { code: "INTERNAL_ERROR" } };
      }
      const key = KEYS.find((k) => u === `${ROUNDS}/${INST[k]}/operator/overview`);
      if (answer === "no-identity" && key && c.headers.Authorization && c.headers["x-host-token"] === HOST[key]) return { status: 200, json: overview([]) };
      return undefined;
    };
    const p = await running(reply);
    const before = kept(p);
    for (const next of ["no-categories", "no-instances", "no-identity", "contest-fails"] as const) {
      answer = next;
      await restore(p, copyOf());
      await refused(p, before, /No pudimos comprobar la copia/);
    }
    p.win.close();
  });

  it("still restores a correct copy, and a legitimate partial copy of two categories", async () => {
    const first = await station(readyWorld(), { local: {} });
    await restore(first, copyOf());
    expect(first.text("#noticeMsg")).toBe("Copia comprobada. Concurso cargado en este navegador.");
    expect(Object.keys(JSON.parse(first.win.localStorage.getItem(STORE)!).categories)).toEqual([...KEYS]);
    expect(first.calls.filter((c) => /operator\/overview/.test(c.url))).toHaveLength(4);
    const second = await station(readyWorld(), { local: {} });
    await restore(second, copyOf((c) => { delete c.categories.BEST_GROUP; delete c.categories.FUNNIEST; }));
    expect(second.text("#noticeMsg")).toBe("Copia comprobada. Concurso cargado en este navegador.");
    expect(Object.keys(JSON.parse(second.win.localStorage.getItem(STORE)!).categories)).toEqual(["MOST_ELABORATE", "SEXIEST"]);
    expect(second.calls.filter((c) => /operator\/overview/.test(c.url))).toHaveLength(2);
    expect(first.posts()).toHaveLength(0);
    expect(second.posts()).toHaveLength(0);
    first.win.close(); second.win.close();
  });
});

describe("the station: search a code, verify the person, consent, approve", () => {
  const world = (over: Partial<OpWorld> = {}): OpWorld => {
    const fresh = entry(9, { entryId: uuid(209), association: "UNCLAIMED", media: "NONE", photoId: null, entryConsent: false, photoDecision: null, publicCode: "HAL-K7M2Q", publicName: "Drácula de Tegucigalpa" });
    const base = readyWorld();
    base.overviews!.MOST_ELABORATE = overview([entry(1), fresh]);
    base.found = { "HAL-K7M2Q": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: fresh.entryId } };
    return { ...base, ...over };
  };

  it("refuses a code that cannot be one — without asking the server — and says plainly when a good code finds nobody", async () => {
    const p = await station(world());
    await p.type(p.$("#codeSearch"), "HAL-0OIL1");
    await p.clickSel("#searchGo");
    expect(p.text("#searchBad")).toBe("Ese código no es válido. Los códigos se ven así: HAL-K7M2Q (no llevan 0, 1, I, L, O ni U).");
    expect(p.calls.filter((c) => /candidacies/.test(c.url))).toHaveLength(0);
    await p.type(p.$("#codeSearch"), "HAL-22222");
    await p.clickSel("#searchGo");
    expect(p.text("#searchMissing")).toBe("No encontramos ese código en este concurso. Revisalo con la persona.");
    expect(p.$("#workCard")).toBeNull();
  });

  it("finds the candidacy however the code is typed, with ONE request carrying both credentials, and opens its card: name, category, code and the steps", async () => {
    const p = await station(world());
    await p.type(p.$("#codeSearch"), " hal k7m2q ");
    await p.clickSel("#searchGo");
    const finds = p.calls.filter((c) => /candidacies/.test(c.url));
    expect(finds).toHaveLength(1);
    expect(finds[0].url).toContain("code=HAL-K7M2Q");
    expect(finds[0].headers["x-host-token"]).toBe(HOST.MOST_ELABORATE);
    expect(p.text("#workName")).toBe("Drácula de Tegucigalpa");
    expect(p.text("#workCode")).toBe("HAL-K7M2Q");
    expect(p.$$("#workSteps li").map((li) => `${li.dataset.step}:${li.className}`)).toEqual(["VERIFY:current", "PHOTO:todo", "CONSENT:todo", "APPROVE:todo"]);
    expect(p.text("#actionVerify")).toContain("Preguntale a la persona su nombre y su categoría");
    expect(p.text("#workCard")).toContain("Inscrita en línea");
    expect(p.markup()).not.toMatch(/99887766|9988-7766/); // no number anywhere on a card that has not asked for it
  });

  it("verifying sends ONE confirmation to the right category with its own host token — and nothing else is sent by looking", async () => {
    const p = await station(world());
    await p.type(p.$("#codeSearch"), "HAL-K7M2Q");
    await p.clickSel("#searchGo");
    expect(p.posts()).toEqual([]); // searching and reading write nothing
    await p.clickSel("#verifyBtn");
    const sent = writes(p, /confirmation$/);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${ROUNDS}/${INST.MOST_ELABORATE}/operator/entries/${uuid(209)}/confirmation`);
    expect(sent[0].headers["x-host-token"]).toBe(HOST.MOST_ELABORATE);
    expect(sent[0].headers.Authorization).toBe("Bearer stub-access-token");
    expect(p.text("#noticeMsg")).toBe("Persona verificada.");
  });

  it("the consent step reads the SERVER's text to the person, keeps its button disabled until it is ticked, and sends the server's own version", async () => {
    const p = await publication();
    expect(p.$$("#workSteps li").map((li) => `${li.dataset.step}:${li.className}`)).toEqual(["VERIFY:done", "PHOTO:done", "CONSENT:current", "APPROVE:todo"]);
    expect(p.text("#consentText")).toBe(TEXTS.galleryConsent.text);
    expect(p.text("#consentBtn")).toBe("Confirmar y publicar foto");
    expect((p.$("#consentBtn") as HTMLButtonElement).disabled).toBe(true);
    await p.check(p.$("#consentOk"));
    expect((p.$("#consentBtn") as HTMLButtonElement).disabled).toBe(false);
    await p.clickSel("#consentBtn");
    const sent = writes(p, /consent$/);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ photoId: PHOTO, consentVersion: TEXTS.galleryConsent.version, accepted: true, ageConfirmed: true });
    expect(writes(p, /decision$/)[0].body).toEqual({ photoId: PHOTO, decision: "APPROVED" });
  });

  const PHOTO = uuid(309);
  const NEXT_PHOTO = uuid(310);
  /**
   * A candidacy at the photograph step. By default the PAGE takes and uploads the photograph (so the picture it shows is its own; the other way to see a
   * pending one is the private recovery the operator asks for) and the picture loads. `seeded` is a NEW session: the server already says a photograph is pending (and, for PENDING_REVIEW, that its consent is recorded) but this page
   * never saw it. `keepLoading` leaves the picture undecoded; `uploadStatus` makes the upload fail.
   */
  const publication = async (options: { seeded?: "PENDING_CONSENT" | "PENDING_REVIEW"; keepLoading?: boolean; uploadStatus?: number; consentStatus?: number; decisionStatus?: number; lostDecisionReply?: boolean; noText?: boolean; staleReads?: boolean; waitConsent?: Promise<void>; recover?: (c: Call) => Reply | Promise<Reply>; strictPhoto?: boolean; second?: boolean; overviewOver?: Json; identity?: Seam; waitUpload?: Promise<void>; holdDecode?: Promise<void>; decodeFails?: boolean } = {}) => {
    const fresh = options.seeded
      ? entry(9, { association: "CONFIRMED", media: options.seeded, photoId: PHOTO, entryConsent: options.seeded === "PENDING_REVIEW", photoDecision: null, publicCode: "HAL-K7M2Q" })
      : entry(9, { association: "CONFIRMED", media: "NONE", photoId: null, entryConsent: false, photoDecision: null, publicCode: "HAL-K7M2Q" });
    const w = world();
    w.overviews!.MOST_ELABORATE = overview(options.second ? [entry(1), fresh] : [fresh], options.overviewOver ?? {});
    if (options.second) w.found = { ...w.found, "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } };
    let mutated = false;
    w.reply = async (c) => {
      // like the real server, an operator route answers only the designated operator's bearer: any other signed-in account is refused (OPERATOR_REQUIRED)
      if (options.identity && /\/operator\//.test(c.url) && !options.identity.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
      if (options.staleReads && mutated && c.url.endsWith("/overview")) return { status: 503, json: { code: "NETWORK" } };
      if (options.noText && c.url === `${CONTESTS}/${CONTEST}`) return { status: 200, json: { ...contestBody(), texts: { ...TEXTS, galleryConsent: null } } };
      // A real server answers with COPIES of its state: a page never shares memory with it, so a change made after a read is not seen until the next read.
      if (options.strictPhoto && c.url.endsWith("/overview") && c.url.includes(`/${INST.MOST_ELABORATE}/`)) {
        return { status: 200, json: JSON.parse(JSON.stringify({ contestId: CONTEST, categoryKey: "MOST_ELABORATE", ...overview(options.second ? [entry(1), fresh] : [fresh], options.overviewOver ?? {}) })) };
      }
      // the private recovery of the current pending photograph (a scripted server: the real route is exercised in the routes contract)
      if (c.url.endsWith("/photo/recovery")) return options.recover ? options.recover(c) : { status: 404, json: { code: "PHOTO_NOT_FOUND" } };
      // like the real server, consent and approval are about the CURRENT photograph, whatever this page last read
      if (options.strictPhoto && /\/(consent|decision)$/.test(c.url) && c.body?.photoId !== fresh.photoId) return { status: 409, json: { code: "PHOTO_REQUIRED" } };
      if (c.url.endsWith("/photo")) {
        await options.waitUpload;
        const status = options.uploadStatus ?? 201;
        if (status === 201) Object.assign(fresh, { media: "PENDING_CONSENT", photoId: PHOTO, entryConsent: false, photoDecision: null });
        return { status, json: status === 201 ? { photoId: PHOTO, fullSha256: "a".repeat(64), thumbSha256: "b".repeat(64) } : { code: "NETWORK" } };
      }
      if (c.url.endsWith("/consent")) {
        await options.waitConsent;
        mutated = true;
        const status = options.consentStatus ?? 201;
        if (status === 201) Object.assign(fresh, { media: "PENDING_REVIEW", entryConsent: true });
        return { status, json: status === 201 ? {} : { code: "NETWORK" } };
      }
      if (c.url.endsWith("/decision")) {
        const status = options.decisionStatus ?? 200;
        if (status === 200) Object.assign(fresh, { media: c.body?.decision, photoDecision: c.body?.decision });
        if (options.lostDecisionReply) throw new Error("lost response after commit");
        return { status, json: status === 200 ? {} : { code: "NETWORK" } };
      }
      return undefined;
    };
    const p = await station(w, { prepare: (win) => {
      options.identity?.prepare(win);
      // The FIRST picture the page takes decodes (or fails to) only when the test says, so the person can change while it is still being prepared; the next ones decode at once.
      if (options.holdDecode) {
        let pictures = 0;
        win.Image = class { naturalWidth = 640; naturalHeight = 480; onload: (() => void) | null = null; onerror: (() => void) | null = null;
          set src(_v: string) { if (++pictures === 1) void options.holdDecode!.then(() => (options.decodeFails ? this.onerror : this.onload)?.()); else setTimeout(() => this.onload?.(), 0); } };
      }
    } });
    await p.type(p.$("#codeSearch"), "HAL-K7M2Q");
    await p.clickSel("#searchGo");
    if (!options.seeded) {
      await takePhoto(p);
      if (!options.keepLoading) await pictureLoads(p);
    }
    return Object.assign(p, { fresh });
  };

  it("publishes with one explicit acceptance, in order, for this photo and category; no write on opening or ticking", async () => {
    const p = await publication();
    expect(p.posts().map(c => c.url.split("/").pop())).toEqual(["photo"]); // the photograph this page took; looking at it wrote nothing else
    await p.check(p.$("#consentOk"));
    expect(p.posts()).toHaveLength(1);
    expect(p.text("#actionConsent")).toContain("Revisé la foto");
    await p.clickSel("#consentBtn");
    expect(p.posts().map(c => c.url.split("/").pop())).toEqual(["photo", "consent", "decision"]);
    for (const c of p.posts()) {
      expect(c.url).toContain(`${ROUNDS}/${INST.MOST_ELABORATE}/operator/entries/${uuid(209)}/`);
      expect(c.headers["x-host-token"]).toBe(HOST.MOST_ELABORATE);
    }
    for (const c of p.posts().slice(1)) expect(c.body?.photoId).toBe(PHOTO);
    expect(p.$("#workDone")).toBeTruthy();
    expect(p.$("#approveBtn")).toBeNull();
    p.win.close();
  });

  it("does not approve if consent fails, and requires explicit acceptance again", async () => {
    const p = await publication({ consentStatus: 503 });
    await p.check(p.$("#consentOk"));
    await p.clickSel("#consentBtn");
    expect(writes(p, /consent$/)).toHaveLength(1);
    expect(writes(p, /decision$/)).toHaveLength(0);
    expect(p.$("#workDone")).toBeNull();
    expect((p.$("#consentBtn") as HTMLButtonElement).disabled).toBe(true);
    p.win.close();
  });

  it("recovers from a partial publication at approval without recording consent or uploading again", async () => {
    const p = await publication({ decisionStatus: 503 });
    await p.check(p.$("#consentOk"));
    await p.clickSel("#consentBtn");
    expect(p.$("#workDone")).toBeNull();
    expect(p.text("#actionApprove")).toContain("El consentimiento ya está registrado");
    expect(p.$("img.preview")).toBeTruthy(); // the same page still has the photograph it took, for THIS photo
    expect((p.$("#approveBtn") as HTMLButtonElement).disabled).toBe(false);
    await p.clickSel("#approveBtn");
    expect(writes(p, /consent$/)).toHaveLength(1);
    expect(writes(p, /decision$/).map(c => c.body?.photoId)).toEqual([PHOTO, PHOTO]);
    expect(writes(p, /photo$/)).toHaveLength(1); // the one upload; recovering never uploads again
    p.win.close();
  });

  it("reconciles a lost approval reply by reading server state, never automatically repeating writes", async () => {
    const p = await publication({ lostDecisionReply: true });
    await p.check(p.$("#consentOk"));
    await p.clickSel("#consentBtn");
    expect(p.$("#workDone")).toBeTruthy();
    expect(writes(p, /decision$/)).toHaveLength(1);
    expect(p.$("#approveBtn")).toBeNull();
    p.win.close();
  });

  it("fails closed without the server's current consent text", async () => {
    const p = await publication({ noText: true });
    expect(p.text("#actionConsent")).toContain("No está disponible el texto de consentimiento");
    expect(p.$("#consentOk")).toBeNull();
    expect(p.$("#consentBtn")).toBeNull();
    expect(writes(p, /consent$|decision$/)).toHaveLength(0);
    p.win.close();
  });

  it("can discard a bad photo before accepting consent, without approving or inventing acceptance", async () => {
    const p = await publication();
    await p.clickSel("#retakeBtn");
    expect(writes(p, /consent$/)).toHaveLength(0);
    expect(writes(p, /decision$/).map(c => c.body?.decision)).toEqual(["REJECTED"]);
    expect(p.$("#photoBtn")).toBeTruthy();
    expect(p.$("#workDone")).toBeNull();
    p.win.close();
  });

  it("does not submit twice while a consent response is pending", async () => {
    let release!: () => void;
    const waitConsent = new Promise<void>(resolve => { release = resolve; });
    const p = await publication({ waitConsent });
    await p.check(p.$("#consentOk"));
    const button = p.$("#consentBtn") as HTMLButtonElement;
    button.click(); button.click();
    await p.settle();
    expect(writes(p, /consent$/)).toHaveLength(1);
    expect(writes(p, /decision$/)).toHaveLength(0);
    release(); await p.settle();
    expect(writes(p, /decision$/)).toHaveLength(1);
    expect(p.$("#workDone")).toBeTruthy();
    p.win.close();
  });

  it("blocks repeat publication while the server state is unknown, offering only a read to recover", async () => {
    const options = { staleReads: true, decisionStatus: 503 };
    const p = await publication(options);
    await p.check(p.$("#consentOk"));
    await p.clickSel("#consentBtn");
    expect(p.$("#preparationUncertain")).toBeTruthy();
    expect(p.$("#consentBtn")).toBeNull();
    expect(p.$("#approveBtn")).toBeNull();
    const count = p.posts().length;
    await p.clickSel("#refreshPreparation");
    expect(p.posts()).toHaveLength(count);
    expect(p.$("#preparationUncertain")).toBeTruthy();
    options.staleReads = false;
    await p.clickSel("#refreshPreparation");
    expect(p.posts()).toHaveLength(count);
    expect(p.$("#approveBtn")).toBeTruthy();
    expect((p.$("#workProgress") as HTMLDetailsElement).open).toBe(false);
    p.win.close();
  });

  it("approving or rejecting sends the decision for THIS photograph; rejecting asks for another", async () => {
    const p = await publication({ decisionStatus: 503 }); // consent recorded, approval lost: this page is at the approval step, with the photograph it took
    await p.check(p.$("#consentOk"));
    await p.clickSel("#consentBtn");
    expect(p.$("#actionApprove")).toBeTruthy();
    await p.clickSel("#approveBtn");
    expect(writes(p, /decision$/)[1].body).toEqual({ photoId: PHOTO, decision: "APPROVED" });
    await p.clickSel("#rejectBtn");
    expect(writes(p, /decision$/)[2].body).toMatchObject({ photoId: PHOTO, decision: "REJECTED" });
  });

  // ---- UG post-Halloween correction: nobody consents, and nobody publishes, a photograph that was not looked at ----------------------
  // A PENDING photograph is shown in two ways only: the picture this page took and uploaded itself, or — when the operator asks, see «recovering the
  // current pending photograph» below — the thumbnail the server hands to the designated operator (the public route serves approved photographs only).
  // Either way a preview counts only for the photoId it belongs to, only once it has loaded, and only while the server still says that photograph is the
  // current one.

  it("after a reload there is no preview of the pending photograph: consent stays closed and the page says how to continue", async () => {
    const p = await publication({ seeded: "PENDING_CONSENT" }); // a NEW session: the server says a photograph is pending, this page never saw it
    expect(p.$("img.preview")).toBeNull();
    expect(p.text("#previewMissing")).toContain("todavía no se cargó en este dispositivo");
    expect(p.text("#previewMissing")).toContain("Volver a tomar la foto");
    expect(p.$("#consentOk")).toBeNull();
    expect(p.$("#consentBtn")).toBeNull();
    expect((p.$("#retakeBtn") as HTMLButtonElement).disabled).toBe(false);
    expect(p.posts()).toHaveLength(0);
    p.win.close();
  });

  it("after a reload the recovery approval is closed too, nothing repeats the consent, and the way out is to discard the photograph and take another", async () => {
    const p = await publication({ seeded: "PENDING_REVIEW" }); // consent recorded for the pending photograph, approval never made; new session
    expect(p.$("img.preview")).toBeNull();
    expect(p.text("#previewMissing")).toContain("Rechazarla y tomar otra");
    expect(p.$("#approveBtn")).toBeNull();
    expect(p.posts()).toHaveLength(0);
    await p.clickSel("#rejectBtn");
    expect(writes(p, /decision$/).map((c) => c.body)).toEqual([{ photoId: PHOTO, decision: "REJECTED", reason: "Se vuelve a tomar la foto." }]);
    expect(writes(p, /consent$/)).toHaveLength(0);
    expect(p.$("#photoBtn")).toBeTruthy();
    p.win.close();
  });

  it("the picture must have loaded: while it loads, and if it cannot load, nobody can consent or publish — not even by forcing the controls", async () => {
    const p = await publication({ keepLoading: true });
    expect(p.$("img.preview")).toBeTruthy(); // the page took it and shows it...
    expect(p.text("#previewLoading")).toContain("Cargando la foto");
    expect((p.$("#consentOk") as HTMLInputElement).disabled).toBe(true);
    expect((p.$("#consentBtn") as HTMLButtonElement).disabled).toBe(true);
    const ok = p.$("#consentOk") as HTMLInputElement;
    const go = p.$("#consentBtn") as HTMLButtonElement;
    ok.disabled = false; ok.checked = true; go.disabled = false; go.click(); await p.settle(); // someone tampering with the page
    expect(writes(p, /consent$|decision$/)).toHaveLength(0); // ...but until it has loaded it has not been reviewed
    await pictureFails(p);
    expect(p.text("#previewFailed")).toContain("No se pudo cargar la foto");
    expect(p.text("#previewFailed")).toContain("Volver a tomar la foto");
    expect(p.$("#previewLoading")).toBeNull();
    expect(p.$("#consentOk")).toBeNull();
    expect(p.$("#consentBtn")).toBeNull();
    expect(writes(p, /consent$|decision$/)).toHaveLength(0);
    p.win.close();
  });

  it("opens once the picture has loaded, for the photograph it belongs to, and publishes that photograph", async () => {
    const p = await publication({ keepLoading: true });
    await pictureLoads(p);
    expect(p.$("#previewLoading")).toBeNull();
    expect((p.$("#consentOk") as HTMLInputElement).disabled).toBe(false);
    await p.check(p.$("#consentOk"));
    expect((p.$("#consentBtn") as HTMLButtonElement).disabled).toBe(false);
    await p.clickSel("#consentBtn");
    expect(writes(p, /consent$|decision$/).map((c) => `${c.url.split("/").pop()}:${c.body?.photoId}`)).toEqual([`consent:${PHOTO}`, `decision:${PHOTO}`]);
    expect(p.$("#workDone")).toBeTruthy();
    p.win.close();
  });

  it("a preview of an earlier photograph is never shown as the current one: when the photograph changes, the preview and the controls go", async () => {
    const p = await publication(); // this page took PHOTO and it loaded
    expect(p.$("#consentBtn")).toBeTruthy();
    Object.assign(p.fresh, { photoId: NEXT_PHOTO }); // another device replaced it: the server's current photograph is another one
    p.doc.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle();
    expect(p.$("img.preview")).toBeNull();
    expect(p.text("#previewMissing")).toContain("todavía no se cargó en este dispositivo");
    expect(p.$("#consentOk")).toBeNull();
    expect(p.$("#consentBtn")).toBeNull();
    expect(writes(p, /consent$|decision$/)).toHaveLength(0);
    p.win.close();
  });

  it("a photograph that failed to upload leaves no preview behind to be taken for another one", async () => {
    const p = await publication({ uploadStatus: 503 }); // nothing was stored, so nothing is reviewable
    expect(p.$("#photoBtn")).toBeTruthy();
    Object.assign(p.fresh, { media: "PENDING_CONSENT", photoId: NEXT_PHOTO }); // a photograph from somewhere else arrives
    p.doc.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle();
    expect(p.$("img.preview")).toBeNull();
    expect(p.text("#previewMissing")).toContain("todavía no se cargó en este dispositivo");
    expect(p.$("#consentBtn")).toBeNull();
    expect(writes(p, /consent$|decision$/)).toHaveLength(0);
    p.win.close();
  });

  // ---- UG private recovery of the current pending photograph at the station ----------------------------------------------------------
  // If the page is reloaded or the device changes while the person is still there, the operator may — as an explicit act, at the person's request —
  // ask the server for the thumbnail of the SAME photograph. The server (not this page) decides whether that is allowed; this page keeps what it gets only
  // in memory, only for that photograph, and treats it exactly like a preview it took itself: nothing is consented or published unless it has loaded.

  describe("recovering the current pending photograph at the person's request", () => {
    const THUMB = Buffer.from("synthetic-thumbnail-bytes-for-the-recovery-tests").toString("base64");
    const DATA_URL = `data:image/jpeg;base64,${THUMB}`;
    const recoveryOk = (photoId = PHOTO): Reply => ({ status: 200, json: { photoId, contentType: "image/jpeg", thumbnailBase64: THUMB } });
    const recoveries = (p: Page) => p.calls.filter((c) => /\/photo\/recovery$/.test(c.url));
    const stateWrites = (p: Page) => writes(p, /\/(consent|decision|photo|withdrawal|confirmation|association|member-consent)$/);
    const gate = () => { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; };
    const search = async (p: Page, code: string) => { await p.type(p.$("#codeSearch"), code); await p.clickSel("#searchGo"); };

    it("is an explicit act: nothing is requested on load, on search, on a refresh or on a timer — only the button asks", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => recoveryOk() });
      expect(p.text("#recoverPhoto")).toBe("Recuperar foto para revisión");
      expect(p.text("#actionConsent")).toContain("persona presente");
      expect(p.$("img.preview")).toBeNull();
      p.doc.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle();
      await p.runTimers();
      expect(recoveries(p)).toHaveLength(0);
      expect(p.posts()).toHaveLength(0);
      await p.clickSel("#recoverPhoto");
      expect(recoveries(p)).toHaveLength(1);
      p.win.close();
    });

    it("shows the SAME photograph in PENDING_CONSENT; consent opens only once the picture has loaded, and recovering alone writes nothing", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => recoveryOk() });
      await p.clickSel("#recoverPhoto");
      const sent = recoveries(p);
      expect(sent).toHaveLength(1);
      expect(sent[0].method).toBe("POST");
      expect(sent[0].url).toBe(`${ROUNDS}/${INST.MOST_ELABORATE}/operator/entries/${uuid(209)}/photo/recovery`);
      expect(sent[0].body).toEqual({ photoId: PHOTO });
      expect(sent[0].headers["x-host-token"]).toBe(HOST.MOST_ELABORATE);
      expect(sent[0].headers.Authorization).toBe("Bearer stub-access-token");
      expect(sent[0].url).not.toMatch(/host-1|stub-access|token/); // no credential in the URL
      expect((p.$("img.preview") as HTMLImageElement).getAttribute("src")).toBe(DATA_URL);
      expect(p.text("#previewLoading")).toContain("Cargando la foto");
      expect((p.$("#consentOk") as HTMLInputElement).disabled).toBe(true);
      expect((p.$("#consentBtn") as HTMLButtonElement).disabled).toBe(true);
      await pictureLoads(p);
      expect(p.$("#previewLoading")).toBeNull();
      expect((p.$("#consentOk") as HTMLInputElement).disabled).toBe(false);
      expect(p.$("#recoverPhoto")).toBeNull();
      // nothing was consented, approved, rejected or published by recovering: the only request that is not a read is the recovery itself
      expect(stateWrites(p)).toHaveLength(0);
      expect(p.posts()).toHaveLength(1);
      p.win.close();
    });

    it("then publishes that photograph through the ordinary consent, in order — the recovery is only the looking", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => recoveryOk() });
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      await p.check(p.$("#consentOk"));
      await p.clickSel("#consentBtn");
      expect(p.posts().map((c) => c.url.split("/").slice(-2).join("/"))).toEqual(["photo/recovery", `${uuid(209)}/consent`, `${uuid(209)}/decision`]);
      expect(writes(p, /consent$|decision$/).map((c) => `${c.url.split("/").pop()}:${c.body?.photoId}`)).toEqual([`consent:${PHOTO}`, `decision:${PHOTO}`]);
      expect(p.$("#workDone")).toBeTruthy();
      // the thumbnail is gone from the page once the photograph is no longer pending
      expect(p.$("img.preview")).toBeNull();
      expect(p.markup()).not.toContain(THUMB);
      p.win.close();
    });

    it("in PENDING_REVIEW it respects the consent already recorded: approval opens only after the picture loads, and no consent is sent again", async () => {
      const p = await publication({ seeded: "PENDING_REVIEW", recover: () => recoveryOk() });
      expect(p.$("#recoverPhoto")).toBeTruthy();
      expect(p.$("#approveBtn")).toBeNull();
      await p.clickSel("#recoverPhoto");
      expect((p.$("#approveBtn") as HTMLButtonElement).disabled).toBe(true);
      await pictureLoads(p);
      expect((p.$("#approveBtn") as HTMLButtonElement).disabled).toBe(false);
      await p.clickSel("#approveBtn");
      expect(writes(p, /consent$/)).toHaveLength(0);
      expect(writes(p, /decision$/).map((c) => c.body)).toEqual([{ photoId: PHOTO, decision: "APPROVED" }]);
      p.win.close();
    });

    it("is offered only where it applies: not without a photograph, not once decided, not for a withdrawn or unverified candidacy, not after voting opened, not when a preview exists", async () => {
      const cases: Array<[string, Json, Json?]> = [
        ["no photograph yet", { media: "NONE", photoId: null, entryConsent: false, photoDecision: null }],
        ["an approved photograph", { media: "APPROVED", photoDecision: "APPROVED", entryConsent: true }],
        ["a rejected photograph", { media: "REJECTED", photoDecision: "REJECTED" }],
        ["a hidden photograph", { media: "HIDDEN" }],
        ["a withdrawn candidacy", { media: "PENDING_CONSENT", withdrawn: true }],
        ["a person not yet verified", { media: "PENDING_CONSENT", association: "UNCLAIMED" }],
        ["a photograph with no id", { media: "PENDING_CONSENT", photoId: null }],
        ["voting already open", { media: "PENDING_CONSENT" }, { opened: true }],
      ];
      for (const [label, over, ovOver] of cases) {
        const server = opServer(readyWorld({ found: { "HAL-K7M2Q": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(209) } } }));
        const entryNine = entry(9, { association: "CONFIRMED", publicCode: "HAL-K7M2Q", entryConsent: false, photoDecision: null, photoId: PHOTO, ...over });
        server.state.overviews.MOST_ELABORATE = overview([entryNine], ovOver ?? {});
        const p = await loadPage({ html: PAGES.operator, query: "", respond: server.responder, auth: operatorAuth, local: { [STORE]: keysJson() }, prepare: camera });
        await search(p, "HAL-K7M2Q");
        expect(p.$("#workCard"), label).toBeTruthy();
        expect(p.$("#recoverPhoto"), label).toBeNull();
        expect(recoveries(p), label).toHaveLength(0);
        p.win.close();
      }
      // a page that took the photograph itself already has its preview: there is nothing to recover
      const own = await publication({ recover: () => recoveryOk() });
      expect(own.$("img.preview")).toBeTruthy();
      expect(own.$("#recoverPhoto")).toBeNull();
      own.win.close();
    });

    it("when the request fails or the photograph is unavailable it keeps everything closed and offers a retry or the permitted retake — and a retry works", async () => {
      let attempt = 0;
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => (++attempt === 1 ? { status: 503, json: { code: "NETWORK" } } : recoveryOk()) });
      await p.clickSel("#recoverPhoto");
      expect(p.text("#recoveryFailed")).toContain("No pudimos recuperar la foto");
      expect(p.text("#recoveryFailed")).toContain("Sin verla");
      expect(p.$("img.preview")).toBeNull();
      expect(p.$("#consentOk")).toBeNull();
      expect(p.$("#consentBtn")).toBeNull();
      expect((p.$("#recoverRetry") as HTMLButtonElement).disabled).toBe(false);
      expect((p.$("#retakeBtn") as HTMLButtonElement).disabled).toBe(false);
      expect(stateWrites(p)).toHaveLength(0);
      await p.clickSel("#recoverRetry");
      expect(recoveries(p)).toHaveLength(2);
      expect(p.$("#recoveryFailed")).toBeNull();
      await pictureLoads(p);
      expect((p.$("#consentOk") as HTMLInputElement).disabled).toBe(false);
      p.win.close();
    });

    it("a refusal says nothing of why — not whether it was replaced, withdrawn, hidden or closed — re-reads the candidacy once and stays closed", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => ({ status: 404, json: { code: "PHOTO_NOT_FOUND" } }) });
      const reads = p.calls.filter((c) => c.url.endsWith("/overview") && c.url.includes(INST.MOST_ELABORATE)).length;
      await p.clickSel("#recoverPhoto");
      const shown = p.text("#recoveryUnavailable");
      expect(shown).toContain("ya no está disponible");
      expect(shown).not.toMatch(/reemplaz|retirad|ocult|rechazad|cerr|venci|expir|categor|concurso|otra persona/i);
      expect(p.calls.filter((c) => c.url.endsWith("/overview") && c.url.includes(INST.MOST_ELABORATE)).length).toBe(reads + 1);
      expect(p.$("img.preview")).toBeNull();
      expect(p.$("#consentOk")).toBeNull();
      expect(p.$("#retakeBtn")).toBeTruthy();
      expect(stateWrites(p)).toHaveLength(0);
      p.win.close();
    });

    it("if the recovered picture cannot be decoded it stays closed, says so, and offers to recover it again", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => recoveryOk() });
      await p.clickSel("#recoverPhoto");
      await pictureFails(p);
      expect(p.text("#previewFailed")).toContain("No se pudo cargar la foto");
      expect(p.$("#consentOk")).toBeNull();
      expect(p.$("#consentBtn")).toBeNull();
      expect(p.$("#retakeBtn")).toBeTruthy();
      await p.clickSel("#recoverRetry");
      expect(recoveries(p)).toHaveLength(2);
      await pictureLoads(p);
      expect((p.$("#consentOk") as HTMLInputElement).disabled).toBe(false);
      expect(stateWrites(p)).toHaveLength(0);
      p.win.close();
    });

    it("never shows an answer that is not the photograph asked for, or that is not a JPEG thumbnail", async () => {
      const bad: Array<[string, Reply]> = [
        ["another photograph's id", recoveryOk(NEXT_PHOTO)],
        ["a content type that is not image/jpeg", { status: 200, json: { photoId: PHOTO, contentType: "text/html", thumbnailBase64: THUMB } }],
        ["a body that is not base64", { status: 200, json: { photoId: PHOTO, contentType: "image/jpeg", thumbnailBase64: '"><script>alert(1)</script>' } }],
        ["no body at all", { status: 200, json: {} }],
        ["a body of the wrong type", { status: 200, json: { photoId: PHOTO, contentType: "image/jpeg", thumbnailBase64: 12345 } }],
      ];
      for (const [label, reply] of bad) {
        const p = await publication({ seeded: "PENDING_CONSENT", recover: () => reply });
        await p.clickSel("#recoverPhoto");
        expect(p.$("img.preview"), label).toBeNull();
        expect(p.$("#consentOk"), label).toBeNull();
        expect(p.$("script[src], img[src^='data:text']"), label).toBeNull();
        expect(p.markup(), label).not.toContain("alert(1)");
        expect(stateWrites(p), label).toHaveLength(0);
        p.win.close();
      }
    });

    it("asks once for a double tap, and never twice while a request is in flight", async () => {
      const g = gate();
      const p = await publication({ seeded: "PENDING_CONSENT", recover: async () => { await g.wait; return recoveryOk(); } });
      const button = p.$("#recoverPhoto") as HTMLButtonElement;
      button.click(); button.click();
      await p.settle();
      expect(recoveries(p)).toHaveLength(1);
      expect(p.text("#recoveryLoading")).toContain("Recuperando");
      expect((p.$("#recoverPhoto") as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
      g.open(); await p.settle();
      expect(recoveries(p)).toHaveLength(1);
      expect(p.$("img.preview")).toBeTruthy();
      p.win.close();
    });

    it("discards a LATE answer when the operator closed the card, moved to another candidacy, or the photograph changed meanwhile", async () => {
      // closed the card
      const g1 = gate();
      const a = await publication({ seeded: "PENDING_CONSENT", second: true, recover: async () => { await g1.wait; return recoveryOk(); } });
      await a.clickSel("#recoverPhoto");
      await a.clickSel("#closeWork");
      g1.open(); await a.settle();
      expect(a.markup()).not.toContain(THUMB);
      await search(a, "HAL-K7M2Q");
      expect(a.$("img.preview")).toBeNull();
      expect(a.$("#recoverPhoto")).toBeTruthy();
      a.win.close();

      // moved to another candidacy and came back
      const g2 = gate();
      const b = await publication({ seeded: "PENDING_CONSENT", second: true, recover: async () => { await g2.wait; return recoveryOk(); } });
      await b.clickSel("#recoverPhoto");
      await search(b, "HAL-22222");
      expect(b.text("#workCode")).toBe("HAL-22222");
      g2.open(); await b.settle();
      expect(b.markup()).not.toContain(THUMB);
      await search(b, "HAL-K7M2Q");
      expect(b.$("img.preview")).toBeNull();
      expect(b.$("#recoverPhoto")).toBeTruthy();
      b.win.close();

      // another device replaced the photograph while the answer was on its way
      const g3 = gate();
      const c = await publication({ seeded: "PENDING_CONSENT", recover: async () => { await g3.wait; return recoveryOk(); } });
      await c.clickSel("#recoverPhoto");
      Object.assign(c.fresh, { photoId: NEXT_PHOTO });
      c.doc.dispatchEvent(new c.win.Event("visibilitychange")); await c.settle();
      g3.open(); await c.settle();
      expect(c.$("img.preview")).toBeNull();
      expect(c.markup()).not.toContain(THUMB);
      expect(c.$("#consentOk")).toBeNull();
      expect(c.$("#recoverPhoto")).toBeTruthy(); // for the CURRENT photograph, still waiting for an explicit act
      expect(recoveries(c)).toHaveLength(1);
      expect(recoveries(c)[0].body).toEqual({ photoId: PHOTO });
      expect(stateWrites(c)).toHaveLength(0);
      c.win.close();
    });

    it("discards a late answer when the session ends meanwhile: nothing of the picture is left on the page or in the browser's storage", async () => {
      const g = gate();
      const p = await publication({ seeded: "PENDING_CONSENT", recover: async () => { await g.wait; return recoveryOk(); } });
      await p.clickSel("#recoverPhoto");
      await p.clickSel("#tabConfig");
      await p.clickSel("#signOut");
      expect(p.$("#email")).toBeTruthy();
      g.open(); await p.settle();
      expect(p.markup()).not.toContain(THUMB);
      expect(p.$("img.preview")).toBeNull();
      for (const store of [p.win.localStorage, p.win.sessionStorage]) {
        for (let i = 0; i < store.length; i++) expect(String(store.getItem(String(store.key(i))))).not.toContain(THUMB);
      }
      p.win.close();
    });

    it("forgets the recovered picture when the card is closed or another candidacy is attended — a second look is a second explicit act", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", second: true, recover: () => recoveryOk() });
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      expect(p.$("img.preview")).toBeTruthy();
      await p.clickSel("#closeWork");
      expect(p.markup()).not.toContain(THUMB);
      await search(p, "HAL-K7M2Q");
      expect(p.$("img.preview")).toBeNull();
      expect(p.$("#consentOk")).toBeNull();
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      await search(p, "HAL-22222");
      expect(p.markup()).not.toContain(THUMB);
      expect(recoveries(p)).toHaveLength(2);
      p.win.close();
    });

    it("a recovered picture never survives a change of photograph: the controls go with it and the new photograph asks for its own act", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => recoveryOk() });
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      expect(p.$("#consentBtn")).toBeTruthy();
      Object.assign(p.fresh, { photoId: NEXT_PHOTO });
      p.doc.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle();
      expect(p.$("img.preview")).toBeNull();
      expect(p.markup()).not.toContain(THUMB);
      expect(p.$("#consentOk")).toBeNull();
      expect(p.$("#consentBtn")).toBeNull();
      expect(p.$("#recoverPhoto")).toBeTruthy();
      expect(recoveries(p)).toHaveLength(1);
      p.win.close();
    });

    it("consent and approval are re-checked by the server against the CURRENT photograph: a stale review is refused, nothing is approved, and the page says the photograph changed", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", strictPhoto: true, recover: () => recoveryOk() });
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      Object.assign(p.fresh, { photoId: NEXT_PHOTO }); // another tab replaced it; this page has not read that yet
      await p.check(p.$("#consentOk"));
      await p.clickSel("#consentBtn");
      expect(p.text("#errorMsg")).toContain("La foto cambió");
      expect(writes(p, /decision$/)).toHaveLength(0);
      expect(p.$("img.preview")).toBeNull();
      expect(p.$("#consentBtn")).toBeNull();
      expect(p.$("#recoverPhoto")).toBeTruthy();

      const q = await publication({ seeded: "PENDING_REVIEW", strictPhoto: true, recover: () => recoveryOk() });
      await q.clickSel("#recoverPhoto");
      await pictureLoads(q);
      Object.assign(q.fresh, { photoId: NEXT_PHOTO });
      await q.clickSel("#approveBtn");
      expect(q.text("#errorMsg")).toContain("La foto cambió");
      expect(writes(q, /consent$/)).toHaveLength(0);
      expect(q.$("#approveBtn")).toBeNull();
      p.win.close(); q.win.close();
    });

    it("offers no way to download, export, share or open the picture elsewhere, and keeps no copy outside the page's memory", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => recoveryOk() });
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      const area = p.$("#actionConsent") as HTMLElement;
      expect(area.querySelectorAll("a, [download], [href], [target]")).toHaveLength(0);
      expect(area.textContent).not.toMatch(/descargar|compartir|exportar|guardar foto|abrir en|enviar por|copiar/i);
      const img = p.$("img.preview") as HTMLImageElement;
      expect(img.getAttribute("draggable")).toBe("false");
      const menu = new p.win.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      img.dispatchEvent(menu);
      expect(menu.defaultPrevented).toBe(true);
      for (const store of [p.win.localStorage, p.win.sessionStorage]) {
        for (let i = 0; i < store.length; i++) expect(String(store.getItem(String(store.key(i))))).not.toContain(THUMB);
      }
      // the only request that carried the picture is the recovery's own answer; the page sent it nowhere
      expect(p.posts().filter((c) => JSON.stringify(c.body ?? {}).includes(THUMB))).toHaveLength(0);
      p.win.close();
    });
  });

  // ---- UG the signed-in person changes UNDER the page ---------------------------------------------------------------------------------------------
  // Another tab signs out, or signs in as somebody else: the page never pressed a button, so everything it learns, it learns from the identity component
  // (onIdentityReset: synchronously, before anything is looked up; onIdentityChange: the new state afterwards; a token refresh is neither). A picture that
  // was recovered for A must not stay on B's screen for a moment, an answer that was on its way for A must never reach it, and B gets a picture back
  // only by passing the server's authorization and asking for it, expressly.

  describe("the signed-in person changes under the page — another tab signs out, or signs in as somebody else", () => {
    const THUMB_A = Buffer.from("synthetic-thumbnail-answered-to-operator-a").toString("base64");
    const THUMB_B = Buffer.from("synthetic-thumbnail-answered-to-operator-b").toString("base64");
    const NOT_THE_OPERATOR = "Esta cuenta no es la del operador del concurso.";
    const stateWrites = (p: Page) => writes(p, /\/(consent|decision|photo|withdrawal|confirmation|association|member-consent)$/);
    const recoveries = (p: Page) => p.calls.filter((c) => /\/photo\/recovery$/.test(c.url));
    const search = async (p: Page, code: string) => { await p.type(p.$("#codeSearch"), code); await p.clickSel("#searchGo"); };
    const attendPending = (p: Page) => p.clickSel(`[data-entry="${uuid(209)}"] button`);
    /** what the scripted server answers to a recovery: A's bearer gets A's picture, B's gets B's own — so a late answer of A is never mistaken for B's */
    const answers = (gates: { a?: Promise<void>; b?: Promise<void> } = {}) => async (c: Call): Promise<Reply> => {
      const isB = c.headers.Authorization === `Bearer ${PERSON_B.token}`;
      await (isB ? gates.b : gates.a);
      return { status: 200, json: { photoId: PHOTO, contentType: "image/jpeg", thumbnailBase64: isB ? THUMB_B : THUMB_A } };
    };
    /** A is signed in, has recovered the picture and it has loaded: this is what must vanish when the person changes */
    const withPicture = async (who: Seam) => {
      const p = await publication({ seeded: "PENDING_CONSENT", identity: who, recover: answers() });
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      expect((p.$("img.preview") as HTMLImageElement).getAttribute("src")).toContain(THUMB_A);
      return p;
    };
    /** nothing of the previous person is left on the page: no picture, no card, no control that needs one, no dialog waiting for a click, not even their address — nor anything typed for them */
    const nothingOfAIsLeft = (p: Page, typed: string[] = []) => {
      for (const id of ["img.preview", "#photoPreview", "#workCard", "#actionConsent", "#consentOk", "#consentBtn", "#approveBtn", "#recoverPhoto", "#recoveryLoading", "#previewMissing"]) expect(p.$(id), id).toBeNull();
      expect(p.markup()).not.toContain(THUMB_A);
      expect(p.$("#modalRoot")!.children).toHaveLength(0);
      const fields = p.$$("input, textarea, select").map((field) => (field as HTMLInputElement).value).join("\n");
      for (const text of [PERSON_A.email, PERSON_A.name, ...typed]) { expect(fields, `a field holds ${text}`).not.toContain(text); expect(p.markup(), `the page holds ${text}`).not.toContain(text); }
    };

    it("registers with the component's own contract — identity reset and identity change — and not with every token refresh", async () => {
      const who = identitySeam();
      const p = await publication({ seeded: "PENDING_CONSENT", identity: who });
      expect(who.listeners.reset).toHaveLength(1);
      expect(who.listeners.change).toHaveLength(1);
      expect(who.listeners.auth).toHaveLength(0);
      p.win.close();
    });

    it("an external sign-out takes the picture off the page in the very same turn — before anything is looked up", async () => {
      const who = identitySeam();
      const p = await withPicture(who);
      const requests = p.calls.length;
      who.resetTo(null); // the component announces it synchronously, as Auth's SIGNED_OUT reaches this tab; NO await: "at once" means in the same turn
      nothingOfAIsLeft(p);
      expect(p.$("#tabs")!.className).toContain("hidden"); // A's navigation goes with A
      expect(p.text("#who")).toBe("");
      expect(p.text()).toContain("Cargando");
      expect(p.calls.length).toBe(requests); // nothing was looked up, for anyone
      who.changed();
      await p.settle(150);
      expect(p.$("#email")).toBeTruthy(); // signed out: the sign-in is what is offered
      nothingOfAIsLeft(p);
      expect(p.calls.slice(requests).filter((c) => c.headers.Authorization)).toHaveLength(0);
      for (const store of [p.win.localStorage, p.win.sessionStorage]) for (let i = 0; i < store.length; i++) expect(String(store.getItem(String(store.key(i))))).not.toContain(THUMB_A);
      p.win.close();
    });

    it("an external sign-out while the recovery is still on its way: the late answer never reaches the screen", async () => {
      const gate = deferred();
      const who = identitySeam();
      const p = await publication({ seeded: "PENDING_CONSENT", identity: who, recover: answers({ a: gate.wait }) });
      await p.clickSel("#recoverPhoto"); // the request is out; its answer is held
      expect(recoveries(p)).toHaveLength(1);
      expect(p.text("#recoveryLoading")).toContain("Recuperando");
      who.resetTo(null);
      expect(p.$("#recoveryLoading")).toBeNull();
      who.changed();
      await p.settle(150);
      gate.open(); // A's answer arrives only now
      await p.settle(150);
      nothingOfAIsLeft(p);
      expect(p.$("#email")).toBeTruthy();
      p.win.close();
    });

    it("a direct change from account A to account B: the picture goes at once, the server decides what B may see, and nothing of A is asked for or shown", async () => {
      const who = identitySeam(); // B is NOT the designated operator
      const p = await withPicture(who);
      const requests = p.calls.length;
      who.resetTo(PERSON_B);
      nothingOfAIsLeft(p);
      expect(p.text("#who")).toBe(""); // A's address is gone; B's is not known yet
      expect(p.calls.length).toBe(requests);
      who.changed();
      await p.settle(150);
      expect(p.text("#who")).toBe(PERSON_B.email);
      expect(p.text("#errorMsg")).toBe(NOT_THE_OPERATOR); // the server's decision, not the page's guess
      nothingOfAIsLeft(p);
      const afterwards = p.calls.slice(requests);
      expect(afterwards.length).toBeGreaterThan(0);
      for (const c of afterwards) expect(c.headers.Authorization, c.url).toBe(`Bearer ${PERSON_B.token}`); // every look is B's own; none carries A's token
      expect(recoveries(p)).toHaveLength(1); // nobody asked for a picture on B's behalf: A's one request is the only one there has been
      expect(stateWrites(p)).toHaveLength(0);
      p.win.close();
    });

    it("a direct change to an account the server DOES authorize: the card is not reopened, the picture is not asked for by itself, and B gets B's own on request", async () => {
      const who = identitySeam();
      who.authorize(PERSON_B);
      const p = await withPicture(who);
      who.resetTo(PERSON_B);
      who.changed();
      await p.settle(150);
      expect(p.$("#errorMsg")).toBeNull();
      expect(p.$("#strip")).toBeTruthy(); // the station is there for B...
      nothingOfAIsLeft(p); // ...but the card A was attending is not reopened and no picture is shown
      expect(recoveries(p)).toHaveLength(1);
      await attendPending(p); // B opens the same candidacy: the page has nothing to show for it and says so
      expect(p.$("img.preview")).toBeNull();
      expect(p.$("#recoverPhoto")).toBeTruthy();
      expect(recoveries(p)).toHaveLength(1);
      await p.clickSel("#recoverPhoto"); // B asks, expressly
      expect(recoveries(p)).toHaveLength(2);
      expect(recoveries(p)[1].headers.Authorization).toBe(`Bearer ${PERSON_B.token}`);
      expect((p.$("img.preview") as HTMLImageElement).getAttribute("src")).toContain(THUMB_B);
      expect(p.markup()).not.toContain(THUMB_A);
      p.win.close();
    });

    it("a direct change while A's recovery is on its way: A's late answer never repopulates B's screen, before or after B asks for its own", async () => {
      const gate = deferred();
      const who = identitySeam();
      who.authorize(PERSON_B);
      const p = await publication({ seeded: "PENDING_CONSENT", identity: who, recover: answers({ a: gate.wait }) });
      await p.clickSel("#recoverPhoto"); // A's request: held
      who.resetTo(PERSON_B);
      who.changed();
      await p.settle(150);
      gate.open(); // A's answer arrives while B is looking at the station
      await p.settle(150);
      nothingOfAIsLeft(p);
      await attendPending(p);
      expect(p.$("img.preview")).toBeNull(); // still nothing: A's picture was thrown away, not parked
      await p.clickSel("#recoverPhoto");
      expect(recoveries(p).map((c) => c.headers.Authorization)).toEqual([`Bearer ${PERSON_A.token}`, `Bearer ${PERSON_B.token}`]);
      expect((p.$("img.preview") as HTMLImageElement).getAttribute("src")).toContain(THUMB_B);
      expect(p.markup()).not.toContain(THUMB_A);
      p.win.close();
    });

    it("a direct change while A's recovery is on its way and B has asked meanwhile: the older answer is not applied over B's own", async () => {
      const gate = deferred();
      const who = identitySeam();
      who.authorize(PERSON_B);
      const p = await publication({ seeded: "PENDING_CONSENT", identity: who, recover: answers({ a: gate.wait }) });
      await p.clickSel("#recoverPhoto");
      who.resetTo(PERSON_B);
      who.changed();
      await p.settle(150);
      await attendPending(p);
      await p.clickSel("#recoverPhoto"); // B's own request is answered at once
      expect((p.$("img.preview") as HTMLImageElement).getAttribute("src")).toContain(THUMB_B);
      gate.open(); // ...and only then does A's answer arrive
      await p.settle(150);
      expect((p.$("img.preview") as HTMLImageElement).getAttribute("src")).toContain(THUMB_B);
      expect(p.markup()).not.toContain(THUMB_A);
      p.win.close();
    });

    it("CONTROL — a token refresh of the SAME person is not a change: the work in hand goes on, and the renewed token is the one that is used", async () => {
      const who = identitySeam();
      const p = await withPicture(who);
      await p.check(p.$("#consentOk")); // the operator is half-way through the review: picture on screen, box ticked
      const requests = p.calls.length;
      const picture = p.$("img.preview");
      who.refreshToken("token-a-2"); // onAuthStateChange only, as the component does for TOKEN_REFRESHED
      who.changed(); // and even a repeated identity state of the very same person changes nothing
      await p.settle(150);
      expect(p.calls.length).toBe(requests);
      expect(p.$("img.preview")).toBe(picture); // the very same element: the page was not even rebuilt
      expect((p.$("#consentOk") as HTMLInputElement).checked).toBe(true);
      expect(p.$("#workCard")).toBeTruthy();
      expect(p.text("#who")).toBe(PERSON_A.email);
      await p.clickSel("#consentBtn");
      expect(writes(p, /consent$|decision$/).map((c) => c.headers.Authorization)).toEqual(["Bearer token-a-2", "Bearer token-a-2"]);
      expect(p.$("#workDone")).toBeTruthy();
      p.win.close();
    });

    it("an act of A that is still on its way when the person changes goes no further: no approval is sent in B's name and no message appears", async () => {
      const gate = deferred();
      const who = identitySeam();
      who.authorize(PERSON_B);
      const p = await publication({ seeded: "PENDING_CONSENT", identity: who, recover: answers(), waitConsent: gate.wait });
      await p.clickSel("#recoverPhoto");
      await pictureLoads(p);
      await p.check(p.$("#consentOk"));
      await p.clickSel("#consentBtn"); // A's consent request is out (held) and the page is busy with it
      expect(writes(p, /consent$/)).toHaveLength(1);
      who.resetTo(PERSON_B);
      who.changed();
      await p.settle(150);
      gate.open(); // A's consent answer arrives now
      await p.settle(150);
      expect(writes(p, /decision$/)).toHaveLength(0); // the approval that would have followed it is never sent, least of all with B's token
      for (const id of ["#noticeMsg", "#errorMsg", "#workDone", "#workCard"]) expect(p.$(id), id).toBeNull();
      expect((p.$("[data-create]") as HTMLButtonElement).disabled).toBe(false); // and the page is not left busy for B
      p.win.close();
    });

    it("an upload of A that is still on its way when the person changes never leaves a preview for B", async () => {
      const gate = deferred();
      const who = identitySeam();
      who.authorize(PERSON_B);
      const p = await publication({ identity: who, waitUpload: gate.wait }); // the page takes A's photograph; the upload's answer is held
      expect(writes(p, /photo$/)).toHaveLength(1);
      who.resetTo(PERSON_B);
      who.changed();
      await p.settle(150);
      gate.open(); // A's upload answer arrives now
      await p.settle(150);
      p.doc.dispatchEvent(new p.win.Event("visibilitychange")); // B's page reads the server again: there IS a pending photograph now
      await p.settle(150);
      await attendPending(p);
      expect(p.$("img.preview")).toBeNull();
      expect(p.markup()).not.toContain("QUJD"); // the encoded preview of A's photograph
      expect(p.$("#recoverPhoto")).toBeTruthy();
      expect((p.$("[data-create]") as HTMLButtonElement).disabled).toBe(false);
      p.win.close();
    });

    it("a read of A's contest that arrives late can never repopulate B's screen", async () => {
      const gate = deferred();
      const who = identitySeam(); // B is refused by the server
      let reads = 0;
      const w = readyWorld();
      w.reply = async (c) => {
        if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
        if (c.url.endsWith(`${INST.MOST_ELABORATE}/operator/overview`) && c.headers.Authorization === `Bearer ${PERSON_A.token}` && ++reads === 2) await gate.wait; // A's refocus read is held
        return undefined;
      };
      const p = await station(w, { prepare: (win) => who.prepare(win) });
      expect(p.text("#strip")).toContain("listas"); // A's page shows A's categories
      p.doc.dispatchEvent(new p.win.Event("visibilitychange")); // a refresh of A starts, and is held
      await p.settle(60);
      who.resetTo(PERSON_B);
      who.changed();
      await p.settle(150);
      expect(p.text("#errorMsg")).toBe(NOT_THE_OPERATOR);
      expect(p.text("#strip")).not.toContain("listas");
      gate.open(); // A's late read arrives
      await p.settle(150);
      expect(p.text("#strip")).not.toContain("listas");
      expect(p.text()).not.toContain("Concursante");
      p.win.close();
    });

    it("the delivery number A asked for never appears for B — not over the card B has open when it arrives, and B gets it only by asking for it", async () => {
      for (const authorizedB of [true, false]) {
        const gate = deferred();
        const who = identitySeam();
        if (authorizedB) who.authorize(PERSON_B);
        const w = readyWorld({ found: { "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } } });
        w.reply = async (c) => {
          if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
          if (/\/contact$/.test(c.url) && c.headers.Authorization === `Bearer ${PERSON_A.token}`) await gate.wait; // only A's request is held
          return undefined;
        };
        const p = await station(w, { prepare: (win) => who.prepare(win) });
        const contacts = () => p.calls.filter((c) => /\/contact$/.test(c.url));
        await search(p, "HAL-22222");
        await p.clickSel("#prepareDelivery"); // A's request for the number is out (held)
        expect(contacts()).toHaveLength(1);
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        if (authorizedB) {
          await search(p, "HAL-22222"); // B has the same candidacy open BEFORE A's answer arrives
          expect(p.$("#prepareDelivery")).toBeTruthy();
        }
        gate.open(); // A's answer arrives now, over whatever B has on screen
        await p.settle(150);
        expect(p.markup()).not.toMatch(/99887766|9988-7766|wa\.me/);
        if (authorizedB) {
          expect(p.$("#prepareDelivery")).toBeTruthy(); // the card still asks: nothing was filled in for B
          await p.clickSel("#prepareDelivery"); // B asks, expressly
          expect(contacts().map((c) => c.headers.Authorization)).toEqual([`Bearer ${PERSON_A.token}`, `Bearer ${PERSON_B.token}`]);
          expect(p.text("#deliveryCard")).toContain("9988-7766");
        } else {
          expect(p.text("#errorMsg")).toBe(NOT_THE_OPERATOR);
          expect(contacts()).toHaveLength(1); // B, refused, asked for nothing
        }
        p.win.close();
      }
    });

    it("the review state of A — even an unverified publication — is not carried to B", async () => {
      const who = identitySeam();
      who.authorize(PERSON_B);
      const options = { staleReads: true, decisionStatus: 503, identity: who, recover: answers() };
      const p = await publication(options); // this page took the photograph itself; consent recorded, approval lost, and the read that would say how it ended fails: the page is in doubt
      await p.check(p.$("#consentOk"));
      await p.clickSel("#consentBtn");
      expect(p.$("#preparationUncertain")).toBeTruthy();
      who.resetTo(PERSON_B);
      who.changed();
      options.staleReads = false;
      await p.settle(150);
      await attendPending(p);
      expect(p.$("#preparationUncertain")).toBeNull(); // B is not blocked by A's doubt: B reads the server
      expect(p.$("#recoverPhoto")).toBeTruthy(); // the consent is recorded; the approval waits for B to see the photograph
      expect(p.$("#approveBtn")).toBeNull();
      p.win.close();
    });

    it("if the component's follow-up never comes, refocusing the page asks again who is signed in, instead of leaving it waiting", async () => {
      const who = identitySeam();
      const p = await publication({ seeded: "PENDING_CONSENT", identity: who, recover: answers() });
      who.resetTo(PERSON_B); // the reset is heard; onIdentityChange is lost
      expect(p.text()).toContain("Cargando");
      p.doc.dispatchEvent(new p.win.Event("visibilitychange"));
      await p.settle(150);
      expect(p.text("#errorMsg")).toBe(NOT_THE_OPERATOR);
      expect(p.text("#who")).toBe(PERSON_B.email);
      p.win.close();
    });

    it("works the same where the component predates these events (the page does not require them)", async () => {
      const p = await station(readyWorld(), { prepare: (win) => { delete win.UrbanoAuth.onIdentityReset; delete win.UrbanoAuth.onIdentityChange; } });
      expect(p.$("#strip")).toBeTruthy();
      expect(p.text("#errorMsg")).toBe("");
      p.win.close();
    });

    // ---- what a review of the first version found could still reach B ------------------------------------------------------------------------------
    // The first version stopped every ANSWER that arrived for A. What follows are the ways A's work could still go on, or leave something behind, after the
    // person changed: a request still waiting for its access token, a copy of the keys half-checked, a wait that never ended, a form still holding what A typed.

    /** A's station on a candidacy that still has to be verified; the scripted server refuses every bearer but the ones it was told to accept. */
    const waitingVerify = async (who: Seam, extra?: (win: Record<string, any>) => void, answer?: { hold: Promise<void>; fails?: boolean }) => {
      const w = world();
      w.reply = async (c) => {
        if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
        if (answer && /confirmation$/.test(c.url)) { await answer.hold; if (answer.fails) throw new Error("the network went away"); } // the server's answer is late, or never comes
        return undefined;
      };
      const p = await station(w, { prepare: (win) => { who.prepare(win); extra?.(win); } });
      await search(p, "HAL-K7M2Q");
      expect(p.$("#verifyBtn")).toBeTruthy();
      return p;
    };

    describe("a request still waiting for its access token when the person changes", () => {
      it("is never sent: the token that read ends with is whoever is signed in NOW, and A's act is not B's", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await waitingVerify(who);
        who.holdNextToken(gate.wait); // the Auth client is slow to hand the token over (it is renewing the session, or serving another tab)
        await p.clickSel("#verifyBtn"); // A's act: the page asks for the token and waits for it
        expect(writes(p, /confirmation$/)).toHaveLength(0);
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        const requests = p.calls.length;
        gate.open(); // the read ends now, with B's token
        await p.settle(150);
        expect(p.calls.length).toBe(requests); // nothing was sent: not with B's token, not with A's, not with none
        expect(p.posts()).toHaveLength(0);
        for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), id).toBeNull();
        expect(p.$("#strip")).toBeTruthy();
        expect((p.$("[data-create]") as HTMLButtonElement).disabled).toBe(false);
        p.win.close();
      });

      it("is not sent either when the read ends with no token at all: B's screen is not told to sign in because of A's request", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await waitingVerify(who);
        who.holdNextToken(gate.wait, { as: null });
        await p.clickSel("#verifyBtn");
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        const requests = p.calls.length;
        gate.open();
        await p.settle(150);
        expect(p.calls.length).toBe(requests);
        expect(p.$("#errorMsg")).toBeNull();
        expect(p.$("#email")).toBeNull(); // B is signed in
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });

      it("covers the SECOND request of an act in two steps: consent, then approval — the approval is not sent in B's name when the person changes between them", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await withPicture(who);
        await p.check(p.$("#consentOk"));
        who.holdNextToken(gate.wait, { skip: 1 }); // the consent request gets its token at once; the approval's token read is the slow one
        await p.clickSel("#consentBtn");
        expect(writes(p, /consent$/)).toHaveLength(1); // A's consent went out and was answered...
        expect(writes(p, /decision$/)).toHaveLength(0); // ...and the approval is waiting for its token
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        gate.open();
        await p.settle(150);
        expect(writes(p, /decision$/)).toHaveLength(0); // the approval of A's photograph is never made, least of all as B
        expect(p.posts().filter((c) => c.headers.Authorization === `Bearer ${PERSON_B.token}`)).toHaveLength(0);
        for (const id of ["#noticeMsg", "#errorMsg", "#workDone"]) expect(p.$(id), id).toBeNull();
        p.win.close();
      });

      it("CONTROL — a renewal of the SAME person's token is not a change: the read that was waiting ends with the renewed token and the request goes out with it", async () => {
        const gate = deferred();
        const who = identitySeam();
        const p = await waitingVerify(who);
        who.holdNextToken(gate.wait);
        await p.clickSel("#verifyBtn");
        who.refreshToken("token-a-2"); // the Auth client renews A's session while the act waits: same person, no reset
        gate.open();
        await p.settle(150);
        expect(writes(p, /confirmation$/).map((c) => c.headers.Authorization)).toEqual(["Bearer token-a-2"]);
        expect(p.text("#noticeMsg")).toBe("Persona verificada.");
        p.win.close();
      });

      it("a read of the access token that FAILS after the person changed says nothing to B — and the same failure with nobody changed IS reported", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await waitingVerify(who);
        who.holdNextToken(gate.wait, { fails: true });
        await p.clickSel("#verifyBtn");
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        const requests = p.calls.length;
        gate.open(); // the read fails now
        await p.settle(150);
        expect(p.calls.length).toBe(requests);
        for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), id).toBeNull();
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
        // CONTROL: the same failure, with the same person still signed in, is told to that person
        const control = identitySeam();
        const same = await waitingVerify(control);
        const later = deferred();
        control.holdNextToken(later.wait, { fails: true });
        await same.clickSel("#verifyBtn");
        later.open();
        await same.settle(150);
        expect(same.text("#errorMsg")).toBe("No pudimos confirmar la acción. Revisá el estado de la candidatura antes de reintentar.");
        expect(writes(same, /confirmation$/)).toHaveLength(0);
        same.win.close();
      });

      it("a network failure of A's request that arrives after the person changed leads to nothing for B — and for the same person it ends the act as usual", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await waitingVerify(who, undefined, { hold: gate.wait, fails: true });
        await p.clickSel("#verifyBtn"); // the request is out; the network is about to fail
        expect(writes(p, /confirmation$/)).toHaveLength(1);
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        const requests = p.calls.length;
        gate.open(); // the failure arrives now
        await p.settle(150);
        expect(p.calls.length).toBe(requests); // A's act did not go on to re-read the state under B's name
        for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), id).toBeNull();
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
        // CONTROL: for the same person the failure ends the act the usual way — it re-reads the state before allowing another act, and no success is announced
        const control = identitySeam();
        const later = deferred();
        const same = await waitingVerify(control, undefined, { hold: later.wait, fails: true });
        await same.clickSel("#verifyBtn");
        const before = same.calls.length;
        later.open();
        await same.settle(150);
        expect(same.calls.length).toBeGreaterThanOrEqual(before + 5); // four categories and the contest, read again
        expect(same.$("#noticeMsg")).toBeNull();
        expect((same.$("[data-create]") as HTMLButtonElement).disabled).toBe(false);
        same.win.close();
      });

      it("and an answer whose headers came for A but whose BODY is read after the person changed is dropped too", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await waitingVerify(who, (win) => {
          const base = win.fetch;
          win.fetch = async (url: string, init: any) => {
            const response = await base(url, init);
            if (/confirmation$/.test(String(url))) { const read = response.json; response.json = async () => { await gate.wait; return read(); }; }
            return response;
          };
        });
        await p.clickSel("#verifyBtn"); // the server answers; the body of the answer is still being read
        expect(writes(p, /confirmation$/)).toHaveLength(1);
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        gate.open();
        await p.settle(150);
        for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), id).toBeNull(); // «Persona verificada.» was about A's candidacy
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });
    });

    describe("a copy of the keys being restored when the person changes", () => {
      const WORKSPACES = "cv:operator:workspaces:v1";
      const partialCopy = () => { const copy = JSON.parse(keysJson()); delete copy.categories.BEST_GROUP; delete copy.categories.FUNNIEST; return copy; };
      const pickCopy = async (p: Page, file: { text: () => Promise<string> }) => {
        const input = p.$("#restoreInput") as HTMLInputElement;
        Object.defineProperty(input, "files", { value: [file], configurable: true });
        input.dispatchEvent(new p.win.Event("change", { bubbles: true }));
        await p.settle();
      };

      it("while the server is still being asked about it: it is not left behind as the keys in use, it is never saved, and nothing of the check reaches B", async () => {
        for (const authorizedB of [true, false]) {
          const gate = deferred();
          const who = identitySeam();
          if (authorizedB) who.authorize(PERSON_B);
          let checking = false;
          const w = readyWorld();
          w.reply = async (c) => {
            if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
            if (checking && c.headers.Authorization === `Bearer ${PERSON_A.token}` && /operator\/overview$/.test(c.url)) await gate.wait; // A's check of the copy is held
            return undefined;
          };
          const p = await station(w, { prepare: (win) => who.prepare(win) });
          await p.clickSel('[data-tab="config"]');
          const saved = { keys: p.win.localStorage.getItem(STORE), workspaces: p.win.localStorage.getItem(WORKSPACES) };
          checking = true;
          const started = p.calls.length;
          await pickCopy(p, { text: async () => JSON.stringify(partialCopy()) });
          expect(p.calls.slice(started).filter((c) => /operator\/overview$/.test(c.url)), `B authorized: ${authorizedB}`).toHaveLength(2); // the copy's two categories are being read
          who.resetTo(PERSON_B);
          who.changed();
          await p.settle(150);
          const requests = p.calls.length;
          gate.open(); // A's check ends now
          await p.settle(150);
          expect(p.calls.length).toBe(requests);
          // what this browser keeps is what it kept: the copy was never confirmed, so it was never saved
          expect({ keys: p.win.localStorage.getItem(STORE), workspaces: p.win.localStorage.getItem(WORKSPACES) }, `B authorized: ${authorizedB}`).toEqual(saved);
          // the contest B is shown is the SAVED one, all four categories, each read with its own host token — not the copy that was only being checked
          p.doc.dispatchEvent(new p.win.Event("visibilitychange"));
          await p.settle(150);
          const reads = p.calls.slice(requests).filter((c) => /operator\/overview$/.test(c.url));
          expect(reads.map((c) => KEYS.find((k) => c.url.includes(INST[k]))), `B authorized: ${authorizedB}`).toEqual([...KEYS]);
          for (const c of reads) {
            expect(c.headers.Authorization).toBe(`Bearer ${PERSON_B.token}`);
            expect(c.headers["x-host-token"]).toBe(HOST[KEYS.find((k) => c.url.includes(INST[k]))!]);
          }
          expect(p.text(), `B authorized: ${authorizedB}`).not.toMatch(/Copia comprobada|No pudimos comprobar/); // the abandoned check says nothing, good or bad, to B
          if (authorizedB) expect(p.spaced("#strip")).toContain("Dúo o Grupo Preparando 1 lista"); // the saved contest, not the two categories of the copy
          else expect(p.text("#errorMsg")).toBe(NOT_THE_OPERATOR);
          expect(p.posts()).toHaveLength(0);
          p.win.close();
        }
      });

      it("while the file is still being read: it is not restored in anyone's name, and a failed read says nothing to B", async () => {
        for (const outcome of ["reads", "fails"] as const) {
          const gate = deferred();
          const who = identitySeam();
          who.authorize(PERSON_B);
          const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
          await p.clickSel('[data-tab="config"]');
          const saved = p.win.localStorage.getItem(STORE);
          await pickCopy(p, { text: async () => { await gate.wait; if (outcome === "fails") throw new Error("unreadable"); return JSON.stringify(partialCopy()); } });
          who.resetTo(PERSON_B);
          who.changed();
          await p.settle(150);
          const requests = p.calls.length;
          gate.open(); // the file is read (or cannot be) only now
          await p.settle(150);
          expect(p.calls.length, outcome).toBe(requests); // the copy was not checked against the server: nothing was sent on its account
          expect(p.win.localStorage.getItem(STORE), outcome).toBe(saved);
          expect(p.$("#errorMsg"), outcome).toBeNull(); // B is not told that A's file could not be read
          expect(p.$("#noticeMsg"), outcome).toBeNull();
          expect(p.$("#strip"), outcome).toBeTruthy();
          p.win.close();
        }
      });
    });

    describe("the wait for the next person's screen", () => {
      it("ends even if the access token cannot be read for the first look: the page says what could not be read, and the next read repairs it", async () => {
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
        who.resetTo(PERSON_B);
        who.failNextToken(); // the Auth client cannot answer the first read
        who.changed();
        await p.settle(150);
        expect(p.$("#identityPending")).toBeNull(); // the neutral card is gone...
        expect(p.$("#app")!.getAttribute("aria-busy")).toBe("false");
        expect(p.text("#who")).toBe(PERSON_B.email); // ...B is shown as B...
        expect(p.text("#errorMsg")).toContain("No hay conexión"); // ...and the page says what could not be read
        p.doc.dispatchEvent(new p.win.Event("visibilitychange")); // the next read works
        await p.settle(150);
        expect(p.spaced("#strip")).toContain("Más Elaborado Preparando 2 listas");
        expect(p.$("#errorMsg")).toBeNull();
        p.win.close();
      });

      it("ends even if the contest answers with something that cannot be read", async () => {
        const who = identitySeam();
        who.authorize(PERSON_B);
        const w = readyWorld();
        w.reply = (c) => (c.url.endsWith(`${CONTESTS}/${CONTEST}`) && c.headers.Authorization === `Bearer ${PERSON_B.token}` ? { status: 200 } : undefined); // an answer without a body
        const p = await station(w, { prepare: (win) => who.prepare(win) });
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        expect(p.$("#identityPending")).toBeNull();
        expect(p.text("#who")).toBe(PERSON_B.email);
        expect(p.spaced("#strip")).toContain("Más Elaborado Preparando 2 listas");
        expect(p.$("#errorMsg")).toBeNull(); // the four categories were read: an answer about the contest that says nothing is not an error of the station
        p.win.close();
      });
    });

    describe("looking at who is signed in", () => {
      it("the latest look wins: a slow older answer about somebody who has since gone does not undo it", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
        who.resetTo(null);
        who.holdNextLook(gate.wait); // the look that follows the sign-out is slow: it will say «nobody»
        who.changed();
        await p.settle(60);
        who.resetTo(PERSON_B); // meanwhile somebody signs in from another tab
        who.changed();
        await p.settle(150);
        expect(p.text("#who")).toBe(PERSON_B.email);
        expect(p.$("#strip")).toBeTruthy();
        gate.open(); // the old look ends now, saying nobody is signed in
        await p.settle(150);
        p.doc.dispatchEvent(new p.win.Event("visibilitychange")); // the page is shown again, which repaints it
        await p.settle(150);
        expect(p.text("#who")).toBe(PERSON_B.email);
        expect(p.$("#email")).toBeNull(); // not the sign-in form
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });

      it("a look that began before the next change cannot end the wait: until the component says who is signed in, the page keeps waiting", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
        who.resetTo(null);
        who.holdNextLook(gate.wait); // the look that follows the sign-out is slow: it will say «nobody»
        who.changed();
        await p.settle(60);
        who.resetTo(PERSON_B); // somebody signs in from another tab; the component has not said who yet
        gate.open(); // the old look ends now
        await p.settle(150);
        expect(p.$("#identityPending")).toBeTruthy(); // the page is still waiting...
        expect(p.$("#email")).toBeNull(); // ...it does not offer a sign-in form to somebody who is signed in
        expect(p.text("#who")).toBe("");
        who.changed();
        await p.settle(150);
        expect(p.text("#who")).toBe(PERSON_B.email);
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });

      it("a look that is still within its time is not replaced by another — neither by refocusing the page nor by the timer", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
        const before = who.stats.looks;
        who.resetTo(PERSON_B);
        who.holdNextLook(gate.wait); // the look is slow, but it is under way
        who.changed();
        await p.settle(60);
        expect(who.stats.looks).toBe(before + 1);
        p.doc.dispatchEvent(new p.win.Event("visibilitychange"));
        who.poll();
        who.advance(5000);
        who.poll();
        await p.settle(100);
        expect(who.stats.looks).toBe(before + 1); // nobody asked again...
        expect(p.$("#identityPending")).toBeTruthy(); // ...and the page is still waiting for the look that is under way
        gate.open();
        await p.settle(150);
        expect(p.$("#identityPending")).toBeNull();
        expect(p.text("#who")).toBe(PERSON_B.email);
        expect(who.stats.looks).toBe(before + 1);
        p.win.close();
      });

      it("a look that is overdue — or never began — IS asked again, by refocusing the page or by the timer, and an old look that ends later is ignored", async () => {
        for (const how of ["slow look, refocus", "slow look, timer", "lost follow-up, timer"] as const) {
          const never = deferred();
          const who = identitySeam();
          who.authorize(PERSON_B);
          const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
          const before = who.stats.looks;
          who.resetTo(PERSON_B);
          if (how !== "lost follow-up, timer") { who.holdNextLook(never.wait); who.changed(); await p.settle(60); who.advance(16000); } // this look takes too long
          if (how === "slow look, refocus") p.doc.dispatchEvent(new p.win.Event("visibilitychange")); else who.poll();
          await p.settle(150);
          expect(who.stats.looks, how).toBe(how === "lost follow-up, timer" ? before + 1 : before + 2);
          expect(p.$("#identityPending"), how).toBeNull();
          expect(p.text("#who"), how).toBe(PERSON_B.email);
          expect(p.$("#strip"), how).toBeTruthy();
          p.win.close();
        }
      });
    });

    it("a refresh of A that never finishes does not stop B's page from refreshing", async () => {
      const gate = deferred();
      const who = identitySeam();
      who.authorize(PERSON_B);
      let reads = 0;
      const w = readyWorld();
      w.reply = async (c) => {
        if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
        if (c.url.endsWith(`${INST.MOST_ELABORATE}/operator/overview`) && c.headers.Authorization === `Bearer ${PERSON_A.token}` && ++reads === 2) await gate.wait; // A's refocus read is held
        return undefined;
      };
      const p = await station(w, { prepare: (win) => who.prepare(win) });
      p.doc.dispatchEvent(new p.win.Event("visibilitychange")); // A's refresh starts and is held: the page believes a refresh is under way
      await p.settle(60);
      who.resetTo(PERSON_B);
      who.changed();
      await p.settle(150);
      expect(p.spaced("#strip")).toContain("Más Elaborado Preparando 2 listas");
      p.server.state.overviews.MOST_ELABORATE = overview([entry(1), entry(2), entry(3)]); // the server moves on: a third candidacy is ready
      who.poll(); // the page's own timer, which B's page depends on, refreshes it
      await p.settle(150);
      expect(p.spaced("#strip")).toContain("Más Elaborado Preparando 3 listas");
      gate.open(); // A's old read ends: it changes nothing
      await p.settle(150);
      expect(p.spaced("#strip")).toContain("Más Elaborado Preparando 3 listas");
      p.win.close();
    });

    describe("what was typed into the sign-in form", () => {
      it("is not there for the next person: not the address, not the step, not the notice", async () => {
        const who = identitySeam(null);
        who.authorize(PERSON_A);
        const p = await station(readyWorld(), { auth: { status: "unauthenticated" }, prepare: (win) => who.prepare(win) });
        await p.type(p.$("#email"), "quien.escribio.ficticio@example.invalid");
        await p.clickSel("#sendEmail");
        expect(p.text()).toContain("Código enviado a quien.escribio.ficticio@example.invalid");
        expect(p.text("#noticeMsg")).toBe("Te enviamos un código.");
        who.resetTo(PERSON_A); // somebody signs in from another tab...
        who.changed();
        await p.settle(150);
        expect(p.$("#strip")).toBeTruthy();
        who.resetTo(null); // ...and out again
        who.changed();
        await p.settle(150);
        expect(p.$("#email")).toBeTruthy(); // the sign-in form is back as it is for a stranger: at its first step, empty
        expect((p.$("#email") as HTMLInputElement).value).toBe("");
        expect(p.$("#authCode")).toBeNull();
        expect(p.$("#noticeMsg")).toBeNull();
        nothingOfAIsLeft(p, ["quien.escribio.ficticio@example.invalid"]);
        p.win.close();
      });

      it("and neither is the code that was typed and rejected", async () => {
        const who = identitySeam(null);
        who.authorize(PERSON_A);
        const p = await station(readyWorld(), { auth: { status: "unauthenticated" }, prepare: (win) => { who.prepare(win); win.UrbanoAuth.verifyOtp = async () => ({ status: "error" }); } });
        await p.type(p.$("#email"), "alguien.ficticio@example.invalid");
        await p.clickSel("#sendEmail");
        await p.type(p.$("#authCode"), "654321");
        await p.clickSel("#verifyEmail");
        expect(p.text("#errorMsg")).toBe("El código no es correcto o ya venció.");
        expect((p.$("#authCode") as HTMLInputElement).value).toBe("654321"); // the same person's form keeps what they typed
        who.resetTo(PERSON_A); // somebody signs in from another tab...
        who.changed();
        await p.settle(150);
        who.resetTo(null); // ...and out again
        who.changed();
        await p.settle(150);
        await p.type(p.$("#email"), "otra.persona.ficticia@example.invalid");
        await p.clickSel("#sendEmail"); // the next person asks for a code of their own
        expect(p.$("#authCode")).toBeTruthy();
        expect((p.$("#authCode") as HTMLInputElement).value).toBe("");
        expect(p.markup()).not.toContain("654321");
        p.win.close();
      });

      it("and neither is the name typed into the profile step", async () => {
        const OTHER_NEWCOMER: Person = { ...PERSON_NEW, id: "00000000-0000-4000-8000-0000000000c2", email: "otra.recien.llegada.ficticia@example.invalid", token: "token-c2" };
        const who = identitySeam(PERSON_NEW);
        const p = await station(readyWorld(), { auth: { status: "unauthenticated" }, prepare: (win) => who.prepare(win) });
        expect(p.$("#stepProfile")).toBeTruthy();
        await p.type(p.$("#displayName"), "Nombre Tecleado Ficticio");
        await p.clickSel("#saveProfile");
        expect((p.$("#displayName") as HTMLInputElement).value).toBe("Nombre Tecleado Ficticio"); // the same person's form keeps what they typed
        who.resetTo(null);
        who.changed();
        await p.settle(150);
        who.resetTo(OTHER_NEWCOMER); // another newcomer
        who.changed();
        await p.settle(150);
        expect(p.$("#stepProfile")).toBeTruthy();
        expect((p.$("#displayName") as HTMLInputElement).value).toBe("");
        expect(p.markup()).not.toContain("Nombre Tecleado Ficticio");
        p.win.close();
      });
    });

    describe("an answer to this page's own sign-in form that arrives after another tab has signed somebody in", () => {
      /** the form is shown to nobody; its call to the component is answered only when the test says */
      const formWithSlowComponent = async (override: (win: Record<string, any>) => void) => {
        const who = identitySeam(null);
        who.authorize(PERSON_A);
        const p = await station(readyWorld(), { auth: { status: "unauthenticated" }, prepare: (win) => { who.prepare(win); override(win); } });
        return { p, who };
      };

      it("«we sent you a code» does not become a notice, or a code step, on the station of the person now signed in", async () => {
        const gate = deferred();
        const { p, who } = await formWithSlowComponent((win) => { win.UrbanoAuth.requestOtp = async () => { await gate.wait; return { status: "sent" }; }; });
        await p.type(p.$("#email"), "alguien.ficticio@example.invalid");
        await p.clickSel("#sendEmail"); // the code has been asked for; the answer is on its way
        who.resetTo(PERSON_A); // meanwhile another tab signs in
        who.changed();
        await p.settle(150);
        expect(p.$("#strip")).toBeTruthy();
        gate.open();
        await p.settle(150);
        expect(p.$("#noticeMsg")).toBeNull();
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });

      it("«the code is not correct» does not become an error on the station of the person now signed in", async () => {
        const gate = deferred();
        const { p, who } = await formWithSlowComponent((win) => { win.UrbanoAuth.verifyOtp = async () => { await gate.wait; return { status: "error" }; }; });
        await p.type(p.$("#email"), "alguien.ficticio@example.invalid");
        await p.clickSel("#sendEmail");
        await p.type(p.$("#authCode"), "123456");
        await p.clickSel("#verifyEmail"); // the code is being checked
        who.resetTo(PERSON_A);
        who.changed();
        await p.settle(150);
        expect(p.$("#strip")).toBeTruthy();
        gate.open();
        await p.settle(150);
        expect(p.$("#errorMsg")).toBeNull();
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });

      it("«the profile could not be saved» does not become an error on the station of the person now signed in", async () => {
        const gate = deferred();
        const who = identitySeam(PERSON_NEW);
        who.authorize(PERSON_A);
        const p = await station(readyWorld(), { auth: { status: "unauthenticated" }, prepare: (win) => { who.prepare(win); win.UrbanoAuth.completeProfile = async () => { await gate.wait; return { status: "error" }; }; } });
        await p.type(p.$("#displayName"), "Nombre Ficticio");
        await p.clickSel("#saveProfile"); // the profile is being saved
        who.resetTo(PERSON_A);
        who.changed();
        await p.settle(150);
        expect(p.$("#strip")).toBeTruthy();
        gate.open();
        await p.settle(150);
        expect(p.$("#errorMsg")).toBeNull();
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });
    });

    it("works where the identity component itself did not load: the sign-in is offered and the page is not left waiting", async () => {
      const p = await station(readyWorld(), { prepare: (win) => { delete win.UrbanoAuth; } });
      expect(p.$("#stepIdentity")).toBeTruthy();
      expect(p.$("#app")!.getAttribute("aria-busy")).toBe("false");
      expect(p.calls).toHaveLength(0);
      p.win.close();
    });

    it("a confirmation dialog A left open does not stay for B: it closes with the change, and nothing can be confirmed from it", async () => {
      const who = identitySeam();
      who.authorize(PERSON_B);
      const w = readyWorld({ found: { "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } } });
      const p = await station(w, { prepare: (win) => who.prepare(win) });
      await search(p, "HAL-22222");
      await p.clickSel("#removeBtn");
      expect(p.modal()).toContain("¿Retirar esta candidatura?");
      who.resetTo(PERSON_B);
      expect(p.modal()).toBe(""); // at once, in the same turn
      expect(p.$("#modalConfirm")).toBeNull();
      who.changed();
      await p.settle(150);
      nothingOfAIsLeft(p);
      expect(writes(p, /withdrawal$/)).toHaveLength(0);
      p.win.close();
    });

    describe("what A had in hand on the station", () => {
      /** a candidacy the team made by hand: the claim code is shown once, on A's screen */
      const manualWorld = (who: Seam) => {
        const w = readyWorld();
        w.overviews!.MOST_ELABORATE = overview([entry(1), entry(2), entry(7, { entryId: uuid(250), association: "UNCLAIMED", media: "NONE", photoId: null, entryConsent: false, photoDecision: null, claimable: true, claimExpiresAt: "2026-11-01T04:00:00.000Z", selfRegistered: false, deliveryStatus: null, publicCode: "HAL-77777", publicName: "Persona Manual" })]);
        w.reply = async (c) => {
          if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
          if (c.method === "POST" && /\/operator\/entries$/.test(c.url)) return { status: 201, json: { entry: { entryId: uuid(250), claimCode: "ABCDEFGHJKMN" } } };
          return undefined;
        };
        return w;
      };

      it("the claim code, the code typed in the search box and the notice stay with A: B opens the same candidacy and finds none of them", async () => {
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await station(manualWorld(who), { prepare: (win) => who.prepare(win) });
        await p.clickSel('[data-create="MOST_ELABORATE"]');
        expect(p.text("#claimCodeBig")).toBe("ABCD-EFGH-JKMN"); // A is shown the code, once
        expect(p.text("#noticeMsg")).toContain("Candidatura creada");
        await p.type(p.$("#codeSearch"), "HAL-K7M2Q");
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        expect((p.$("#codeSearch") as HTMLInputElement).value).toBe("");
        for (const id of ["#noticeMsg", "#errorMsg", "#workCard", "#claimCodeBig"]) expect(p.$(id), id).toBeNull();
        await p.clickSel(`#pendingCard [data-entry="${uuid(250)}"] button`); // B attends the same candidacy
        expect(p.$("#actionAssociate")).toBeTruthy();
        expect(p.$("#claimCodeBig")).toBeNull(); // the code was A's to give: B is told it was shown once
        expect(p.text("#actionAssociate")).toContain("ya se mostró una vez");
        expect(p.markup()).not.toMatch(/ABCD-?EFGH-?JKMN/);
        p.win.close();
      });

      it("the claim code of a group member that A was shown once does not stay for B", async () => {
        const who = identitySeam();
        who.authorize(PERSON_B);
        const w = readyWorld({ found: { "HAL-22222": { instanceId: INST.BEST_GROUP, categoryKey: "BEST_GROUP", entryId: uuid(270) } } });
        w.overviews!.BEST_GROUP = overview([entry(1, { entryId: uuid(270), kind: "GROUP", groupComplete: true }), entry(2, { entryId: uuid(271), kind: "GROUP_MEMBER", groupEntryId: uuid(270), association: "UNCLAIMED", media: "NONE", photoId: null, entryConsent: false, photoDecision: null, claimable: true, publicCode: null, publicName: null, selfRegistered: false, deliveryStatus: null })]);
        w.reply = async (c) => {
          if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
          if (c.method === "POST" && /\/entries\/[^/]+\/members$/.test(c.url)) return { status: 201, json: { entry: { entryId: uuid(271), claimCode: "MNPQRSTVWXYZ" } } };
          return undefined;
        };
        const p = await station(w, { prepare: (win) => who.prepare(win) });
        await search(p, "HAL-22222");
        await p.clickSel("#addMember");
        expect(p.markup()).toContain("MNPQ-RSTV-WXYZ"); // A is shown the member's code, once
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        await search(p, "HAL-22222"); // B opens the same group
        expect(p.$("#membersCard")).toBeTruthy();
        expect(p.markup()).not.toMatch(/MNPQ-?RSTV-?WXYZ/);
        expect(p.text("#membersCard")).toContain("El código ya se mostró una vez.");
        p.win.close();
      });

      it("the error of an act of A that failed does not stay on B's screen", async () => {
        const who = identitySeam();
        who.authorize(PERSON_B);
        const w = world();
        w.reply = async (c) => {
          if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
          if (/confirmation$/.test(c.url)) return { status: 500, json: { code: "INTERNAL_ERROR" } };
          return undefined;
        };
        const p = await station(w, { prepare: (win) => who.prepare(win) });
        await search(p, "HAL-K7M2Q");
        await p.clickSel("#verifyBtn");
        expect(p.text("#errorMsg")).toBe("Algo salió mal del lado del servidor. Intentalo de nuevo.");
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        expect(p.$("#errorMsg")).toBeNull();
        expect(p.$("#strip")).toBeTruthy();
        p.win.close();
      });

      it("the result of A's last search — «no such code», «not a valid code» — does not stay on B's screen", async () => {
        for (const code of ["HAL-33333", "HAL-0OIL1"]) {
          const who = identitySeam();
          who.authorize(PERSON_B);
          const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
          await search(p, code);
          expect(p.$(code === "HAL-33333" ? "#searchMissing" : "#searchBad"), code).toBeTruthy();
          who.resetTo(PERSON_B);
          who.changed();
          await p.settle(150);
          for (const id of ["#searchMissing", "#searchBad"]) expect(p.$(id), `${code} ${id}`).toBeNull();
          expect(p.markup(), code).not.toMatch(/No encontramos ese código|Ese código no es válido/);
          p.win.close();
        }
      });

      it("the tab A was on does not follow: B starts at the station", async () => {
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await station(readyWorld(), { prepare: (win) => who.prepare(win) });
        await p.clickSel("#tabTracking");
        expect(p.$("#openAll")).toBeTruthy();
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        expect(p.$("#tabStation")!.getAttribute("aria-selected")).toBe("true");
        expect(p.$("#codeSearch")).toBeTruthy();
        expect(p.$("#openAll")).toBeNull();
        p.win.close();
      });

      it("a photograph still being prepared for A is not uploaded in anyone's name, and leaves the page free", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await publication({ identity: who, holdDecode: gate.wait }); // the page takes A's photograph; the picture has not decoded yet
        expect(p.text("#photoBtn")).toBe("Subiendo…");
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        gate.open(); // the picture decodes now
        await p.settle(150);
        expect(writes(p, /photo$/)).toHaveLength(0); // nothing was uploaded, for A or for B
        expect(p.$("#noticeMsg")).toBeNull();
        expect((p.$("[data-create]") as HTMLButtonElement).disabled).toBe(false);
        p.win.close();
      });

      it("a message being copied for A is not announced on B's screen — whether the copy succeeds or the browser refuses it", async () => {
        for (const outcome of ["copied", "refused"] as const) {
          const gate = deferred();
          const who = identitySeam();
          who.authorize(PERSON_B);
          const w = readyWorld({ found: { "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } } });
          w.reply = async (c) => (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization) ? { status: 403, json: { code: "OPERATOR_REQUIRED" } } : undefined);
          const p = await station(w, { prepare: (win) => {
            who.prepare(win);
            Object.defineProperty(win.navigator, "clipboard", { value: { writeText: async () => { await gate.wait; if (outcome === "refused") throw new Error("denied"); } }, configurable: true });
          } });
          await search(p, "HAL-22222");
          await p.clickSel("#prepareDelivery");
          await p.clickSel("#copyMessage"); // the copy is waiting for the browser
          who.resetTo(PERSON_B);
          who.changed();
          await p.settle(150);
          gate.open();
          await p.settle(150);
          for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), `${outcome} ${id}`).toBeNull();
          expect(p.markup(), outcome).not.toMatch(/Mensaje copiado|No pudimos copiar/);
          p.win.close();
        }
      });

      it("a photograph being downloaded for A is not handed over, nor announced, after the person changed", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const saved: Array<string | null> = [];
        const w = readyWorld({ found: { "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } } });
        w.reply = async (c) => {
          if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
          if (/\/photos\/.+\?v=full$/.test(c.url)) { await gate.wait; return { status: 200, text: "jpeg" }; }
          return undefined;
        };
        const p = await station(w, { prepare: (win) => {
          who.prepare(win);
          win.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { saved.push(this.getAttribute("download")); };
        } });
        await search(p, "HAL-22222");
        await p.clickSel("#prepareDelivery");
        await p.clickSel("#downloadPhoto"); // the photograph is being fetched
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        gate.open();
        await p.settle(150);
        expect(saved).toEqual([]); // nothing was handed to B's browser as a file
        for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), id).toBeNull();
        p.win.close();
      });

      it("a photograph whose headers came for A but whose bytes arrive after the person changed is not handed over either", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const saved: Array<string | null> = [];
        const w = readyWorld({ found: { "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } } });
        w.reply = async (c) => {
          if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
          if (/\/photos\/.+\?v=full$/.test(c.url)) return { status: 200, text: "jpeg" };
          return undefined;
        };
        const p = await station(w, { prepare: (win) => {
          who.prepare(win);
          win.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { saved.push(this.getAttribute("download")); };
          const base = win.fetch;
          win.fetch = async (url: string, init: any) => {
            const response = await base(url, init);
            if (/\/photos\//.test(String(url))) { const read = response.blob; response.blob = async () => { await gate.wait; return read(); }; }
            return response;
          };
        } });
        await search(p, "HAL-22222");
        await p.clickSel("#prepareDelivery");
        await p.clickSel("#downloadPhoto"); // the headers are here; the bytes are still coming
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        gate.open();
        await p.settle(150);
        expect(saved).toEqual([]);
        for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), id).toBeNull();
        p.win.close();
      });

      it("a photograph of A that cannot be decoded once the person changed says nothing to B", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await publication({ identity: who, holdDecode: gate.wait, decodeFails: true });
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        gate.open(); // the picture fails only now
        await p.settle(150);
        for (const id of ["#noticeMsg", "#errorMsg"]) expect(p.$(id), id).toBeNull();
        expect(writes(p, /photo$/)).toHaveLength(0);
        p.win.close();
      });

      it("the old preparation of A's photograph does not free the page while B's own upload is in flight", async () => {
        const decode = deferred();
        const upload = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const p = await publication({ identity: who, holdDecode: decode.wait, waitUpload: upload.wait });
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        await search(p, "HAL-K7M2Q"); // B opens the same candidacy...
        await takePhoto(p); // ...and takes a photograph of their own: it decodes at once and its upload is under way
        expect(p.text("#photoBtn")).toBe("Subiendo…");
        const requests = p.calls.length;
        decode.open(); // A's old preparation ends now
        await p.settle(150);
        p.doc.dispatchEvent(new p.win.Event("visibilitychange")); // the page is shown again, which reads the state — unless the page is busy
        await p.settle(150);
        expect(p.calls.length).toBe(requests); // it is busy with B's upload, and A's old preparation did not say otherwise
        expect(p.text("#photoBtn")).toBe("Subiendo…");
        expect(writes(p, /photo$/)).toHaveLength(1); // B's upload, and only that
        upload.open();
        await p.settle(150);
        p.win.close();
      });

      it("the results A had already read are not there for B: B's Results tab asks for them", async () => {
        const who = identitySeam();
        who.authorize(PERSON_B);
        const w = readyWorld({ results: { rows: [{ entryId: uuid(201), label: "#1001", votes: 5, winner: true }, { entryId: uuid(202), label: "#1002", votes: 2, winner: false }], evidence: {} } });
        w.overviews!.MOST_ELABORATE = overview([entry(1), entry(2)], { opened: true, closed: true, review: null });
        const p = await station(w, { prepare: (win) => who.prepare(win) });
        await p.clickSel("#tabResults");
        await p.clickSel('[data-load-results="MOST_ELABORATE"]');
        expect(p.spaced('section[data-category="MOST_ELABORATE"]')).toContain("Concursante 1 5 votos · ganador");
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        await p.clickSel("#tabResults");
        expect(p.spaced('section[data-category="MOST_ELABORATE"]')).not.toMatch(/votos|ganador/);
        expect(p.$('[data-load-results="MOST_ELABORATE"]')!.textContent).toBe("Ver resultados"); // not «Actualizar resultados»
        p.win.close();
      });

      it("an opening of a category that is waiting for the lobby to lock goes no further: the vote is not opened in B's name", async () => {
        const gate = deferred();
        const who = identitySeam();
        who.authorize(PERSON_B);
        const w = readyWorld();
        w.reply = async (c) => {
          if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
          if (/\/lock$/.test(c.url)) await gate.wait;
          return undefined;
        };
        const p = await station(w, { prepare: (win) => who.prepare(win) });
        await p.clickSel("#tabTracking");
        await p.clickSel('[data-open="MOST_ELABORATE"]');
        await p.clickSel("#modalConfirm"); // A confirms: the request to lock the lobby is out, and held
        expect(p.posts().map((c) => c.url.split("/").pop())).toEqual(["lock"]);
        who.resetTo(PERSON_B);
        who.changed();
        await p.settle(150);
        gate.open();
        await p.settle(150);
        expect(p.posts().map((c) => c.url.split("/").pop())).toEqual(["lock"]); // the only write is A's own lock request: the category is not opened
        expect(writes(p, /operator\/open$/)).toHaveLength(0);
        expect(p.$("#noticeMsg")).toBeNull();
        p.win.close();
      });
    });
  });

  // ---- UG what the page says when the photograph is not on screen ---------------------------------------------------------------------------------
  // "Not loaded on this device yet" and "no longer available" are different facts and are told differently; neither is told as "it can only be seen on the
  // page that took it", which would sit right above the button that recovers it.

  describe("the message above the recovery button says what is true", () => {
    const THUMB = Buffer.from("synthetic-thumbnail-for-the-wording-tests").toString("base64");
    const ok = (): Reply => ({ status: 200, json: { photoId: PHOTO, contentType: "image/jpeg", thumbnailBase64: THUMB } });
    // Any claim that the photograph can ONLY be seen where it was taken — in the words the page used to say it, or in any other: «solo/únicamente … página/dispositivo/navegador»,
    // «no podemos mostrar la foto pendiente», «se pierde al recargar / al cambiar de dispositivo». The alternative the page offers («terminar en la página donde se tomó la foto, si
    // sigue abierta») is true and is not one of them.
    const OLD_CLAIMS = /(?:solo|sólo|únicamente|exclusivamente)[^.]{0,60}(?:página|pagina|dispositivo|navegador)|no podemos mostrar la foto pendiente|se pierde al (?:recargar|cambiar)|(?:solo|sólo) (?:se )?(?:puede )?ver(?:se)?\b/i;
    const COST = "Si tocás «Rechazarla y tomar otra», la foto pendiente se descarta y la persona tendrá que aceptar el texto otra vez para la nueva.";

    it("the pattern that guards the wording does catch the sentence that used to be there — and does not catch what the page says now", () => {
      expect(OLD_CLAIMS.test("No podemos mostrar la foto pendiente en este dispositivo: la vista previa solo queda en la página que la tomó y se pierde al recargar o al cambiar de dispositivo.")).toBe(true);
      for (const claim of ["La foto solo puede verse en la página que la tomó.", "Únicamente se ve en ese dispositivo.", "Esta vista solo existe en este navegador.", "La vista previa se pierde al cambiar de dispositivo."]) expect(OLD_CLAIMS.test(claim), claim).toBe(true);
      for (const now of ["Esta foto todavía no se cargó en este dispositivo.", "También podés terminar en la página donde se tomó la foto, si sigue abierta, o tocar «Volver a tomar la foto».", "Solo con la persona presente y si lo pide.", "Revisá que la foto sea correcta. Solo publicá si lo acepta."]) expect(OLD_CLAIMS.test(now), now).toBe(false);
    });

    it("before anything was asked: the photograph has not been loaded on THIS device yet — and it can be recovered", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: ok });
      const said = p.text("#previewMissing");
      expect(said).toContain("todavía no se cargó en este dispositivo");
      expect(said).toContain("recuperá la misma foto");
      expect(said).not.toMatch(OLD_CLAIMS);
      expect(p.$("#recoverPhoto")).toBeTruthy();
      expect(p.text("#actionConsent")).not.toMatch(OLD_CLAIMS);
      expect(p.$("#recoveryUnavailable")).toBeNull();
      p.win.close();
    });

    it("the same in the approval step, where the consent is already recorded", async () => {
      const p = await publication({ seeded: "PENDING_REVIEW", recover: ok });
      expect(p.text("#previewMissing")).toContain("todavía no se cargó en este dispositivo");
      expect(p.text("#actionApprove")).not.toMatch(OLD_CLAIMS);
      expect(p.$("#recoverPhoto")).toBeTruthy();
      p.win.close();
    });

    it("once the server says the photograph is gone, the page says it is NO LONGER AVAILABLE — and stops saying it has not loaded yet", async () => {
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => ({ status: 404, json: { code: "PHOTO_NOT_FOUND" } }) });
      await p.clickSel("#recoverPhoto");
      expect(p.text("#recoveryUnavailable")).toContain("ya no está disponible");
      expect(p.$("#previewMissing")).toBeNull();
      expect(p.text("#actionConsent")).not.toContain("todavía no se cargó");
      expect(p.text("#actionConsent")).not.toMatch(OLD_CLAIMS);
      expect(p.$("#consentOk")).toBeNull();
      p.win.close();
    });

    it("while the picture is being recovered only that is said; when it could not be recovered, only that", async () => {
      const gate = deferred();
      let answer: () => Promise<Reply> = async () => { await gate.wait; return ok(); };
      const p = await publication({ seeded: "PENDING_CONSENT", recover: () => answer() });
      await p.clickSel("#recoverPhoto");
      expect(p.text("#recoveryLoading")).toContain("Recuperando");
      expect(p.$("#previewMissing")).toBeNull();
      answer = async () => ({ status: 503, json: { code: "NETWORK" } });
      gate.open();
      await p.settle(100);
      await pictureFails(p);
      expect(p.text("#previewFailed")).toContain("No se pudo cargar la foto");
      expect(p.text("#previewFailed")).not.toMatch(OLD_CLAIMS);
      await p.clickSel("#recoverRetry");
      expect(p.text("#recoveryFailed")).toContain("No pudimos recuperar la foto");
      expect(p.$("#previewMissing")).toBeNull();
      expect(p.text("#actionConsent")).not.toMatch(OLD_CLAIMS);
      p.win.close();
    });

    it("in the approval step, where the consent is already on record, every state that closes the controls says what discarding the photograph costs the person", async () => {
      const gate = deferred();
      const idle = await publication({ seeded: "PENDING_REVIEW", recover: ok });
      expect(idle.text("#previewMissing")).toContain("la persona tendrá que aceptar el texto otra vez para la nueva"); // before anything was asked: said inside the message itself
      idle.win.close();
      const loading = await publication({ seeded: "PENDING_REVIEW", recover: async () => { await gate.wait; return ok(); } });
      await loading.clickSel("#recoverPhoto");
      expect(loading.text("#recoveryLoading")).toContain("Recuperando");
      expect(loading.text("#retakeCost")).toBe(COST);
      expect(loading.text("#actionApprove")).not.toMatch(OLD_CLAIMS);
      gate.open();
      loading.win.close();
      const failed = await publication({ seeded: "PENDING_REVIEW", recover: () => ({ status: 503, json: { code: "NETWORK" } }) });
      await failed.clickSel("#recoverPhoto");
      expect(failed.text("#recoveryFailed")).toContain("No pudimos recuperar la foto");
      expect(failed.text("#retakeCost")).toBe(COST);
      failed.win.close();
      const gone = await publication({ seeded: "PENDING_REVIEW", recover: () => ({ status: 404, json: { code: "PHOTO_NOT_FOUND" } }) });
      await gone.clickSel("#recoverPhoto");
      expect(gone.text("#recoveryUnavailable")).toContain("ya no está disponible");
      expect(gone.text("#retakeCost")).toBe(COST);
      expect(gone.$("#approveBtn")).toBeNull(); // and nothing can be published
      expect(gone.text("#actionApprove")).not.toMatch(OLD_CLAIMS);
      gone.win.close();
    });

    it("in the consent step nothing is on record yet, so no state talks about accepting the text again", async () => {
      for (const [name, reply] of [["idle", ok], ["unavailable", () => ({ status: 404, json: { code: "PHOTO_NOT_FOUND" } })], ["failed", () => ({ status: 503, json: { code: "NETWORK" } })]] as Array<[string, () => Reply]>) {
        const p = await publication({ seeded: "PENDING_CONSENT", recover: reply });
        if (name !== "idle") await p.clickSel("#recoverPhoto");
        expect(p.$("#retakeCost"), name).toBeNull();
        expect(p.text("#actionConsent"), name).not.toMatch(/aceptar el texto otra vez/);
        expect(p.text("#actionConsent"), name).not.toMatch(OLD_CLAIMS);
        p.win.close();
      }
    });
  });

  it("a complete candidacy says so and offers the delivery; a withdrawn or removed one asks first", async () => {
    const p = await station(readyWorld({ found: { "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } } }));
    await p.type(p.$("#codeSearch"), "HAL-22222");
    await p.clickSel("#searchGo");
    expect(p.text("#workDone")).toBe("Esta candidatura está completa y es pública.");
    expect(p.$("#deliveryCard")).toBeTruthy();
    expect(p.$("#removeBtn")!.textContent).toBe("Retirar candidatura");
    await p.clickSel("#removeBtn");
    expect(p.modal()).toContain("¿Retirar esta candidatura?");
    expect(p.modal()).toContain("Esto no se puede deshacer");
    expect(writes(p, /withdrawal$/)).toHaveLength(0); // opening the question sends nothing
    await p.clickSel("#modalCancel");
    expect(writes(p, /withdrawal$/)).toHaveLength(0);
    await p.clickSel("#removeBtn");
    await p.clickSel("#modalConfirm");
    expect(writes(p, /withdrawal$/)).toHaveLength(1);
  });

  it("lists, apart and under their own heading, everything that still keeps a category from opening", async () => {
    const p = await station(readyWorld());
    expect(p.text("#pendingCard")).toContain("Por completar (1)");
    expect(p.text("#pendingCard")).toContain("Mientras quede alguna sin completar, esa categoría no se puede abrir.");
    expect(p.$$("#pendingCard [data-entry]")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- the delivery by hand

describe("the delivery by hand: the number exists on the page only while the operator asks for it", () => {
  const ready = () => readyWorld({ found: { "HAL-22222": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(201) } } });
  const open = async () => { const p = await station(ready()); await p.type(p.$("#codeSearch"), "HAL-22222"); await p.clickSel("#searchGo"); return p; };

  it("before preparing the delivery there is no number, no link and no contact request: the card only says what it is", async () => {
    const p = await open();
    expect(p.text("#deliveryCard")).toContain("La persona autorizó recibir su foto y su código. Este envío no bloquea su candidatura ni su voto.");
    expect(p.markup()).not.toMatch(/99887766|9988-7766|wa\.me/);
    expect(p.calls.filter((c) => /contact/.test(c.url))).toHaveLength(0);
    expect(p.$("#openWhatsapp")).toBeNull();
  });

  it("preparing it makes ONE audited request, then shows the number, a WhatsApp link that opens a new tab safely, the message to copy and the photograph to download", async () => {
    const p = await open();
    await p.clickSel("#prepareDelivery");
    const reads = p.posts().filter((c) => /contact$/.test(c.url));
    expect(reads).toHaveLength(1);
    expect(reads[0].headers["x-host-token"]).toBe(HOST.MOST_ELABORATE);
    expect(p.text("#deliveryCard")).toContain("Número: +504 9988-7766");
    const a = p.$("#openWhatsapp") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toMatch(/^https:\/\/wa\.me\/50499887766\?text=/);
    expect(a.target).toBe("_blank");
    expect(a.rel).toBe("noopener noreferrer");
    expect(p.$("#copyMessage")).toBeTruthy();
    expect(p.$("#downloadPhoto")).toBeTruthy();
    await p.clickSel("#copyMessage");
    expect(p.clipboard[0]).toMatch(/^Hola Concursante 1, te escribimos del concurso de disfraces de The Pub by Beer Box\. Tu código de candidatura es HAL-22222\./);
    expect(p.clipboard[0]).not.toMatch(/adjunt|foto/i);
  });

  it("says that the link cannot attach the picture, and that opening WhatsApp delivers nothing", async () => {
    const p = await open();
    await p.clickSel("#prepareDelivery");
    expect(p.text("#deliveryCard")).toContain("no adjunta la foto: descargala y adjuntala vos");
    expect(p.text("#deliveryCard")).toContain("Abrir WhatsApp no marca nada como entregado");
    await p.clickSel("#openWhatsapp");
    expect(p.posts().filter((c) => /delivery$/.test(c.url))).toHaveLength(0);
  });

  it("«entregado» is recorded only by the operator's explicit, confirmed act — once", async () => {
    const p = await open();
    await p.clickSel("#prepareDelivery");
    await p.clickSel("#markDelivered");
    expect(p.modal()).toContain("¿Ya se la enviaste?");
    expect(p.posts().filter((c) => /delivery$/.test(c.url))).toHaveLength(0); // the question alone sends nothing
    await p.clickSel("#modalCancel");
    expect(p.posts().filter((c) => /delivery$/.test(c.url))).toHaveLength(0);
    await p.clickSel("#markDelivered");
    await p.clickSel("#modalConfirm");
    expect(p.posts().filter((c) => /delivery$/.test(c.url))).toHaveLength(1);
    expect(p.text("#noticeMsg")).toBe("Marcado como entregado.");
  });

  it("hides the number again on request, never stores it, and never puts it in a URL but the wa.me link the operator opens", async () => {
    const p = await open();
    await p.clickSel("#prepareDelivery");
    expect(p.$("#deliveryCard")!.textContent).toContain("9988-7766");
    expect(JSON.stringify([p.win.localStorage, p.win.sessionStorage])).not.toMatch(/9988|99887766/);
    await p.clickSel("#hideDelivery");
    expect(p.markup()).not.toMatch(/9988-7766|99887766|wa\.me/);
    expect(p.$("#prepareDelivery")).toBeTruthy();
    for (const c of p.calls) expect(c.url, c.url).not.toMatch(/9988|99887766/);
  });

  it("a delivery that is already recorded says so and offers nothing more to mark", async () => {
    const w = ready();
    w.overviews!.MOST_ELABORATE = overview([entry(1, { deliveryStatus: "DELIVERED" }), entry(2)]);
    const p = await station(w);
    await p.type(p.$("#codeSearch"), "HAL-22222");
    await p.clickSel("#searchGo");
    expect(p.text("#deliveryStatus")).toBe("Ya está marcado como entregado.");
    await p.clickSel("#prepareDelivery");
    expect(p.$("#markDelivered")).toBeNull();
  });

  it("copying the message says so; if the browser refuses, it says that instead", async () => {
    const p = await open();
    await p.clickSel("#prepareDelivery");
    await p.clickSel("#copyMessage");
    expect(p.text("#noticeMsg")).toBe("Mensaje copiado.");
    expect(p.$("#errorMsg")).toBeNull();
    const refused = await station(ready(), { prepare: (win) => { Object.defineProperty(win.navigator, "clipboard", { value: { writeText: async () => { throw new Error("denied"); } }, configurable: true }); } });
    await refused.type(refused.$("#codeSearch"), "HAL-22222");
    await refused.clickSel("#searchGo");
    await refused.clickSel("#prepareDelivery");
    await refused.clickSel("#copyMessage");
    expect(refused.text("#errorMsg")).toBe("No pudimos copiar el mensaje.");
    expect(refused.$("#noticeMsg")).toBeNull();
  });

  it("downloading the photograph hands the browser a file named after the code and says so; with no photograph to fetch it says that instead", async () => {
    const downloads: Array<string | null> = [];
    const prepare = (win: Record<string, any>) => { win.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { downloads.push(this.getAttribute("download")); }; };
    const available = ready();
    available.reply = (c) => (/\/photos\/.+\?v=full$/.test(c.url) ? { status: 200, text: "jpeg" } : undefined);
    const p = await station(available, { prepare });
    await p.type(p.$("#codeSearch"), "HAL-22222");
    await p.clickSel("#searchGo");
    await p.clickSel("#prepareDelivery");
    await p.clickSel("#downloadPhoto");
    expect(downloads).toEqual(["HAL-22222.jpg"]);
    expect(p.text("#noticeMsg")).toBe("Foto descargada. Adjuntala en el chat.");
    const missing = await station(ready(), { prepare }); // the photograph route answers «not found»
    await missing.type(missing.$("#codeSearch"), "HAL-22222");
    await missing.clickSel("#searchGo");
    await missing.clickSel("#prepareDelivery");
    await missing.clickSel("#downloadPhoto");
    expect(downloads).toEqual(["HAL-22222.jpg"]); // nothing more was handed over
    expect(missing.text("#errorMsg")).toBe("No pudimos descargar la foto. La foto es pública solo cuando la candidatura está completa.");
  });
});

// ---------------------------------------------------------------- tracking, opening, closing, results

describe("tracking: what keeps a category from opening, and the explicit acts that open, close and announce", () => {
  const tracking = async (w = readyWorld()) => { const p = await station(w); await p.clickSel("#tabTracking"); return p; };

  it("opens nothing by itself: reading the contest, however ready, sends no write at all", async () => {
    const p = await tracking();
    expect(p.posts()).toEqual([]);
  });

  it("disables the opening of a category that is not ready and says exactly why — fewer than two, or a registration still to complete", async () => {
    const p = await tracking();
    const btn = (k: Key) => p.$(`[data-open="${k}"]`) as HTMLButtonElement;
    expect(btn("MOST_ELABORATE").disabled).toBe(false);
    expect(btn("BEST_GROUP").disabled).toBe(true);
    expect(btn("FUNNIEST").disabled).toBe(true);
    expect(p.spaced('section[data-category="BEST_GROUP"]')).toContain("Todavía no se puede abrir. Se necesitan al menos 2 candidaturas.");
    expect(p.spaced('section[data-category="FUNNIEST"]')).toContain("Todavía no se puede abrir. Falta completar 1 candidatura.");
  });

  it("offers to open every ready category at once, but only after an explicit confirmation naming them", async () => {
    const p = await tracking();
    expect(p.text("#openAll")).toContain("2 categorías están listas para abrir.");
    await p.clickSel("#openAllBtn");
    expect(p.modal()).toContain("¿Abrir las categorías listas?");
    expect(p.modal()).toContain("Se abren: Más Elaborado, Más Sexy.");
    expect(p.posts()).toEqual([]);
    await p.clickSel("#modalCancel");
    expect(p.posts()).toEqual([]);
  });

  it("opening a category locks its lobby with ITS host token, then opens it with the category's own prompt — in that order, and not before the operator confirms", async () => {
    const p = await tracking();
    await p.clickSel('[data-open="MOST_ELABORATE"]');
    expect(p.modal()).toContain("¿Abrir «Más Elaborado»?");
    expect(p.modal()).toContain("A partir de ese momento no se pueden inscribir más personas");
    expect(p.posts()).toEqual([]);
    await p.clickSel("#modalConfirm");
    const order = p.posts().map((c) => c.url.replace(/^.*\/(sessions|rounds)\//, "$1/").replace(/[0-9a-f-]{36}/, "<id>"));
    expect(order).toEqual(["sessions/<id>/lock", "rounds/<id>/operator/open"]);
    expect(p.posts()[0].body).toEqual({ hostToken: HOST.MOST_ELABORATE });
    expect(p.posts()[0].url).toBe(`/api/sessions/${SESSION.MOST_ELABORATE}/lock`);
    expect(p.posts()[1].body.promptText).toMatch(/Elegí el disfraz más elaborado\. Podés cambiar tu voto hasta que cierre la votación\./);
    expect(p.posts()[1].headers["x-host-token"]).toBe(HOST.MOST_ELABORATE);
  });

  it("does not open when the lobby cannot be locked: nothing is started on a failed step", async () => {
    const p = await station(readyWorld({ reply: (c) => (/\/lock$/.test(c.url) ? { status: 500, json: {} } : undefined) }));
    await p.clickSel("#tabTracking");
    await p.clickSel('[data-open="MOST_ELABORATE"]');
    await p.clickSel("#modalConfirm");
    expect(p.posts().filter((c) => /operator\/open$/.test(c.url))).toHaveLength(0);
    expect(p.$("#errorMsg")).toBeTruthy();
  });

  it("an open category can be closed only after a confirmation that says nobody can vote or change their vote afterwards", async () => {
    const w = readyWorld();
    w.overviews!.MOST_ELABORATE = overview([entry(1), entry(2)], { opened: true, deadlineAt: "2026-11-01T06:00:00.000Z" });
    const p = await tracking(w);
    expect(p.$('[data-open="MOST_ELABORATE"]')).toBeNull();
    await p.clickSel('[data-close="MOST_ELABORATE"]');
    expect(p.modal()).toContain("Nadie podrá votar ni cambiar su voto.");
    expect(p.posts()).toEqual([]);
    await p.clickSel("#modalConfirm");
    expect(p.posts().map((c) => c.url.split("/").pop())).toEqual(["close"]);
  });

  it("after the close the operator reviews, then publishes — each a confirmed act, in that order, with the winners shown by name for the review", async () => {
    const w = readyWorld({ results: { rows: [{ entryId: uuid(201), label: "#1001", votes: 5, winner: true }, { entryId: uuid(202), label: "#1002", votes: 2, winner: false }], evidence: {} } });
    w.overviews!.MOST_ELABORATE = overview([entry(1), entry(2)], { opened: true, closed: true, review: null });
    const p = await station(w);
    await p.clickSel("#tabResults");
    await p.clickSel('[data-load-results="MOST_ELABORATE"]');
    expect(p.spaced('section[data-category="MOST_ELABORATE"]')).toContain("Concursante 1 5 votos · ganador");
    expect(p.spaced('section[data-category="MOST_ELABORATE"]')).toContain("Concursante 2 2 votos");
    expect(p.$('[data-publish="MOST_ELABORATE"]')).toBeNull(); // publishing needs the review first
    await p.clickSel('[data-review="MOST_ELABORATE"]');
    await p.clickSel("#modalConfirm");
    expect(p.posts().map((c) => c.url.split("/").pop())).toEqual(["review"]);
    expect(p.$('[data-review="MOST_ELABORATE"]')).toBeNull(); // the review is done: the next step is to publish
    await p.clickSel('[data-publish="MOST_ELABORATE"]');
    expect(p.modal()).toContain("Se anuncia públicamente quién ganó esta categoría. Esto no se puede deshacer.");
    await p.clickSel("#modalConfirm");
    expect(p.posts().map((c) => c.url.split("/").pop())).toEqual(["review", "publish"]);
  });
});

// ---------------------------------------------------------------- the contest's own configuration

describe("configuration: creating the contest and its schedule, away from the station", () => {
  const cfg = async (reply?: OpWorld["reply"]) => { const p = await station({ reply }, { local: {} }); await p.clickSel("#goConfig"); return p; };
  const CAT = ["CAT_AAAAAAAAAA", "CAT_BBBBBBBBBB", "CAT_CCCCCCCCCC"];
  /** a scripted server for the creation of a configured contest: the first call carries the configuration and answers the generated keys */
  const creation = (failAt: string | null = null) => {
    const created: Json[] = []; let n = 0; const state = { failAt };
    const reply: OpWorld["reply"] = (c) => {
      const u = c.url.replace("http://localhost", "");
      if (u === "/api/sessions") return { status: 201, json: { sessionId: uuid(600 + ++n), hostToken: `host-new-${n}` } };
      if (/\/capabilities$/.test(u)) return { status: 200, json: {} };
      if (/operator\/overview/.test(u)) return { status: 200, json: overview([]) };
      if (/operator\/config$/.test(u)) return { status: 404, json: { code: "NOT_FOUND" } };
      if (u === ROUNDS) {
        const b = c.body as Json;
        if (state.failAt && b.categoryKey === state.failAt) return { status: 500, json: { code: "INTERNAL_ERROR" } };
        created.push(b);
        const first = b.contestConfig !== undefined;
        const key = first ? CAT[(b.categoryPosition as number) - 1] : (b.categoryKey as string);
        return { status: 201, json: { round: { instanceId: uuid(700 + created.length), contestId: CONTEST, categoryKey: key, ...(first ? { contest: { contestId: CONTEST, name: (b.contestConfig as Json).name, timeZone: (b.contestConfig as Json).timeZone, categories: ((b.contestConfig as Json).categories as Json[]).map((x, i) => ({ categoryKey: CAT[i], position: i + 1, displayName: x.displayName, kind: x.kind, prompt: x.prompt ?? null })) } } : {}) } } };
      }
      return undefined;
    };
    return { created, reply, state };
  };
  const fillDraft = async (p: Page, names = ["Primera categoría", "Segunda categoría", "Tercera categoría"]) => {
    await p.type(p.$("#cfgName"), "Concurso de prueba");
    for (let i = 2; i < names.length; i += 1) await p.clickSel("#addCategory");
    for (let i = 0; i < names.length; i += 1) await p.type(p.$(`#catName${i}`), names[i]);
  };

  it("creates nothing until the operator asks, and then creates the categories in order — the first call carries the whole configuration, the rest join with the keys the server generated", async () => {
    const c = creation();
    const p = await cfg(c.reply);
    expect(p.posts()).toEqual([]);
    await fillDraft(p);
    expect(p.posts()).toEqual([]); // typing, adding a category: nothing is created
    await p.clickSel("#createConfigured");
    expect(c.created).toHaveLength(3);
    expect(c.created[0]).toMatchObject({ categoryPosition: 1, purpose: "REHEARSAL", contestConfig: { name: "Concurso de prueba", categories: [{ displayName: "Primera categoría", kind: "INDIVIDUAL" }, { displayName: "Segunda categoría" }, { displayName: "Tercera categoría" }] } });
    expect(c.created[0].categoryKey).toBeUndefined(); // the first call carries no key and no contest
    expect(c.created[0].contestId).toBeUndefined();
    expect(c.created.slice(1).map((b) => [b.categoryKey, b.contestId])).toEqual([[CAT[1], CONTEST], [CAT[2], CONTEST]]);
    expect(c.created.every((b) => (b as Json).retentionDays === undefined)).toBe(true); // retention is fixed: the page never sends one
    const caps = p.posts().filter((x) => /capabilities$/.test(x.url));
    expect(caps.map((x) => x.body)).toEqual([1, 2, 3].map((i) => ({ hostToken: `host-new-${i}`, capabilities: ["VOTING"] })));
    expect(p.text("#setupState")).toBe("Las categorías existen y sus claves están guardadas en este navegador.");
    const saved = JSON.parse(p.win.localStorage.getItem(STORE)!);
    expect(saved).toMatchObject({ contestId: CONTEST, order: CAT, name: "Concurso de prueba", mode: "REHEARSAL", names: { [CAT[0]]: "Primera categoría" } });
    expect(Object.keys(saved.categories)).toEqual(CAT);
    expect(saved.categories[CAT[1]]).toMatchObject({ hostToken: "host-new-2", sessionId: uuid(602) });
  });

  it("refuses an unnamed contest, an unnamed category or a repeated name before anything is created", async () => {
    const c = creation();
    const p = await cfg(c.reply);
    await p.clickSel("#createConfigured");
    expect(p.text("#errorMsg")).toMatch(/configuración del concurso no es válida/);
    await p.type(p.$("#cfgName"), "Concurso de prueba");
    await p.type(p.$("#catName0"), "Igual"); await p.type(p.$("#catName1"), "igual");
    await p.clickSel("#createConfigured");
    expect(p.text("#errorMsg")).toMatch(/configuración del concurso no es válida/);
    expect(p.posts()).toEqual([]);
  });

  it("keeps the keys of whatever it created if a step fails, and continuing creates only what is missing", async () => {
    const c = creation(CAT[2]);
    const p = await cfg(c.reply);
    await fillDraft(p);
    await p.clickSel("#createConfigured");
    expect(p.text("#errorMsg")).toBe("Algo salió mal del lado del servidor. Intentalo de nuevo.");
    const kept = JSON.parse(p.win.localStorage.getItem(STORE)!);
    expect(kept.order).toEqual(CAT);
    expect(Object.keys(kept.categories)).toEqual([CAT[0], CAT[1]]);
    c.state.failAt = null;
    await p.clickSel("#continueCreation");
    expect(c.created.map((b) => b.categoryKey ?? "first")).toEqual(["first", CAT[1], CAT[2]]);
    expect(Object.keys(JSON.parse(p.win.localStorage.getItem(STORE)!).categories)).toEqual(CAT);
  });

  const configured = (over: Json = {}) => ({
    contestId: CONTEST, legacy: false, name: "Concurso de prueba", timeZone: "America/New_York", purpose: "REHEARSAL", frozen: false, complete: false, missing: ["SCHEDULE_INCOMPLETE"], registrationOpened: false,
    retention: { periods: 7, periodHours: 24, basis: "LAST_SCHEDULED_VOTING_CLOSE" }, retentionDueAt: null, schedule: null,
    categories: CAT.map((k, i) => ({ categoryKey: k, displayName: `Categoría ${i + 1}`, position: i + 1, kind: "INDIVIDUAL", prompt: null, instanceId: uuid(800 + i) })), ...over,
  });
  const configuredKeys = () => JSON.stringify({ contestId: CONTEST, ownerUserId: "stub-user", mode: "REHEARSAL", order: CAT, names: Object.fromEntries(CAT.map((k, i) => [k, `Categoría ${i + 1}`])), name: "Concurso de prueba", timeZone: "America/New_York", createdAt: "2026-11-21T10:00:00.000Z",
    categories: Object.fromEntries(CAT.map((k, i) => [k, { instanceId: uuid(800 + i), sessionId: uuid(900 + i), hostToken: `ch-${i + 1}` }])) });

  it("saves ONE schedule for the whole contest — in the contest's zone, previewed first, nothing sent until the operator asks, and a refused time is told in plain words", async () => {
    let cur = configured();
    const reply: OpWorld["reply"] = (c) => {
      const u = c.url.replace("http://localhost", "");
      if (/operator\/config$/.test(u) && c.method === "GET") return { status: 200, json: { contest: cur } };
      if (/operator\/overview/.test(u)) return { status: 200, json: { contestId: CONTEST, categoryKey: CAT[0], ...overview([]) } };
      if (/operator\/contest-schedule/.test(u) && c.method === "GET") {
        if (u.includes("2027-11-07T01%3A30&")) return { status: 422, json: { code: "LOCAL_TIME_AMBIGUOUS" } };
        return { status: 200, json: { preview: { zone: "America/New_York", instants: { registrationOpensAt: { date: "2027-11-06", time: "10:00", offset: "-04:00", utc: "x", local: "x", zone: "America/New_York" }, contestantCutoffAt: { date: "2027-11-06", time: "14:00", offset: "-04:00" }, votingOpensAt: { date: "2027-11-06", time: "14:00", offset: "-04:00" }, votingClosesAt: { date: "2027-11-06", time: "20:00", offset: "-04:00" } }, votingCrossesMidnight: false, retentionDueAt: "2027-11-14T00:00:00.000Z", retentionDue: { date: "2027-11-13", time: "19:00", offset: "-05:00" } } } };
      }
      if (/operator\/contest-schedule$/.test(u) && c.method === "PUT") { cur = configured({ complete: true, missing: [] }); return { status: 200, json: { schedule: { zone: "America/New_York" }, retentionDueAt: "2027-11-14T00:00:00.000Z" } }; }
      return undefined;
    };
    const p = await station({ reply }, { local: { [STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` } });
    await p.clickSel("#tabConfig");
    expect(p.text("#scheduleCard")).toContain("America/New_York");
    expect(p.$("#fillPlan")).toBeNull();
    expect((p.$("#sRegOpen") as HTMLInputElement).type).toBe("datetime-local"); // explicit dates
    await p.type(p.$("#sRegOpen"), "2027-11-06T10:00"); await p.type(p.$("#sRegClose"), "2027-11-06T14:00");
    await p.type(p.$("#sVoteOpen"), "2027-11-06T14:00"); await p.type(p.$("#sVoteClose"), "2027-11-06T20:00");
    expect(p.calls.filter((x) => /contest-schedule/.test(x.url))).toHaveLength(0); // typing sends nothing
    await p.clickSel("#previewSchedule");
    const preview = p.calls.filter((x) => /contest-schedule/.test(x.url));
    expect(preview).toHaveLength(1);
    expect(preview[0].method).toBe("GET");
    expect(preview[0].url).toContain("registrationOpensAt=2027-11-06T10%3A00");
    expect(p.text("#schedulePreview")).toContain("Los datos se borran el 2027-11-13 a las 19:00");
    expect(writes(p, /contest-schedule$/)).toHaveLength(0);
    await p.clickSel("#saveContestSchedule");
    const puts = p.calls.filter((x) => x.method === "PUT" && /contest-schedule$/.test(x.url));
    expect(puts).toHaveLength(1); // ONE write for the whole contest, not one per category
    expect(puts[0].body).toEqual({ registrationOpensAt: "2027-11-06T10:00", contestantCutoffAt: "2027-11-06T14:00", votingOpensAt: "2027-11-06T14:00", votingClosesAt: "2027-11-06T20:00", status: "TENTATIVE", timeZone: "America/New_York" });
    expect(puts[0].headers["x-host-token"]).toBe("ch-1");
    expect(p.text("#noticeMsg")).toBe("Horario guardado en todas las categorías.");
    // a time the zone repeats is refused by the server and said plainly
    await p.type(p.$("#sRegOpen"), "2027-11-06T10:00"); await p.type(p.$("#sVoteOpen"), "2027-11-07T03:00"); await p.type(p.$("#sVoteClose"), "2027-11-07T06:00");
    await p.type(p.$("#sRegClose"), "2027-11-07T01:30");
    await p.clickSel("#previewSchedule");
    expect(p.text("#errorMsg")).toMatch(/ocurre dos veces/);
    // an empty field is refused before anything is sent
    const before = p.calls.length;
    await p.type(p.$("#sVoteClose"), "");
    await p.clickSel("#saveContestSchedule");
    expect(p.calls.length).toBe(before);
    expect(p.text("#errorMsg")).toMatch(/Los horarios no tienen sentido/);
  });

  // ---- correction 1: the zone that was reviewed is the zone that is saved ----------------------------------------------------------
  const zonedServer = () => {
    const world = { zone: "America/New_York" };
    const preview = (zone: string) => ({ preview: { zone, instants: Object.fromEntries(["registrationOpensAt", "contestantCutoffAt", "votingOpensAt", "votingClosesAt"].map((f) => [f, { date: "2027-11-06", time: "10:00", offset: "-04:00" }])), votingCrossesMidnight: false, retentionDueAt: "2027-11-14T00:00:00.000Z", retentionDue: { date: "2027-11-13", time: "19:00", offset: "-05:00" } } });
    const reply: OpWorld["reply"] = (c) => {
      const u = c.url.replace("http://localhost", "");
      if (/operator\/config$/.test(u) && c.method === "GET") return { status: 200, json: { contest: configured({ timeZone: world.zone }) } };
      if (/operator\/overview/.test(u)) return { status: 200, json: { contestId: CONTEST, categoryKey: CAT[0], ...overview([]) } };
      if (/operator\/contest-schedule\?/.test(u) && c.method === "GET") {
        return new URL(c.url, "http://localhost").searchParams.get("timeZone") === world.zone ? { status: 200, json: preview(world.zone) } : { status: 409, json: { code: "TIME_ZONE_CHANGED" } };
      }
      if (/operator\/contest-schedule$/.test(u) && c.method === "PUT") {
        return (c.body as Json).timeZone === world.zone ? { status: 200, json: { schedule: { zone: world.zone }, retentionDueAt: "2027-11-14T00:00:00.000Z" } } : { status: 409, json: { code: "TIME_ZONE_CHANGED" } };
      }
      return undefined;
    };
    return { world, reply };
  };
  const typeSchedule = async (p: Page) => {
    await p.type(p.$("#sRegOpen"), "2027-11-06T10:00"); await p.type(p.$("#sRegClose"), "2027-11-06T14:00");
    await p.type(p.$("#sVoteOpen"), "2027-11-06T14:00"); await p.type(p.$("#sVoteClose"), "2027-11-06T20:00");
  };
  const schedulePuts = (p: Page) => p.calls.filter((x) => x.method === "PUT" && /contest-schedule$/.test(x.url));

  it("correction 1: a zone changed in another tab refuses the save, reads the contest again, keeps what was typed and asks for a new look first", async () => {
    const { world, reply } = zonedServer();
    const p = await station({ reply }, { local: { [STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` } });
    await p.clickSel("#tabConfig");
    await typeSchedule(p);
    await p.clickSel("#previewSchedule");
    world.zone = "America/Chicago"; // another tab changes it between the preview and the save
    await p.clickSel("#saveContestSchedule");
    expect(schedulePuts(p)).toHaveLength(1);
    expect((schedulePuts(p)[0].body as Json).timeZone).toBe("America/New_York"); // the zone that was reviewed, not whatever is current
    expect(p.text("#noticeMsg")).not.toMatch(/Horario guardado/);
    expect(p.text("#errorMsg")).toMatch(/zona horaria del concurso cambió/);
    expect(p.$("#schedulePreview")).toBeNull();
    expect(p.text("#scheduleCard")).toContain("America/Chicago");
    expect((p.$("#sRegOpen") as HTMLInputElement).value).toBe("2027-11-06T10:00");
    expect((p.$("#saveContestSchedule") as HTMLButtonElement).disabled).toBe(true);
    await p.clickSel("#previewSchedule");
    expect(p.text("#schedulePreview")).toContain("America/Chicago");
    expect((p.$("#saveContestSchedule") as HTMLButtonElement).disabled).toBe(false);
    await p.clickSel("#saveContestSchedule");
    expect((schedulePuts(p)[1].body as Json).timeZone).toBe("America/Chicago");
    expect(p.text("#noticeMsg")).toBe("Horario guardado en todas las categorías.");
  });

  it("correction 1: a preview asked for a zone that already changed is refused the same way, and nothing is shown as reviewed", async () => {
    const { world, reply } = zonedServer();
    const p = await station({ reply }, { local: { [STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` } });
    await p.clickSel("#tabConfig");
    await typeSchedule(p);
    world.zone = "America/Chicago";
    await p.clickSel("#previewSchedule");
    expect(p.$("#schedulePreview")).toBeNull();
    expect(p.text("#errorMsg")).toMatch(/zona horaria del concurso cambió/);
    expect(p.text("#scheduleCard")).toContain("America/Chicago");
    expect(schedulePuts(p)).toHaveLength(0);
  });

  // The page reads the contest again by itself (every few seconds, and whenever it is shown). What was typed keeps the zone it was typed under.
  const readInBackground = async (p: Page, world: { zone: string }) => {
    world.zone = "America/Chicago"; // another tab changes it
    p.win.document.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle();
    expect(p.text("#scheduleCard")).toContain("America/Chicago"); // the page has already adopted the new zone
  };

  it("correction 1: times typed before the page read another zone in the background are not saved with it without a new look", async () => {
    const { world, reply } = zonedServer();
    const p = await station({ reply }, { local: { [STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` } });
    await p.clickSel("#tabConfig");
    await typeSchedule(p);
    await readInBackground(p, world);
    await p.clickSel("#saveContestSchedule"); // no look first
    expect((schedulePuts(p)[0].body as Json).timeZone).toBe("America/New_York");
    expect(p.text("#noticeMsg")).not.toMatch(/Horario guardado/);
    expect(p.text("#errorMsg")).toMatch(/zona horaria del concurso cambió/);
    expect((p.$("#saveContestSchedule") as HTMLButtonElement).disabled).toBe(true);
    await p.clickSel("#previewSchedule");
    expect(p.text("#schedulePreview")).toContain("America/Chicago");
    await p.clickSel("#saveContestSchedule");
    expect((schedulePuts(p)[1].body as Json).timeZone).toBe("America/Chicago");
    expect(p.text("#noticeMsg")).toBe("Horario guardado en todas las categorías.");
  });

  it("correction 1: the first look after a background read of another zone says the zone changed before converting what was typed", async () => {
    const { world, reply } = zonedServer();
    const p = await station({ reply }, { local: { [STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` } });
    await p.clickSel("#tabConfig");
    await typeSchedule(p);
    await readInBackground(p, world);
    await p.clickSel("#previewSchedule");
    expect(p.$("#schedulePreview")).toBeNull();
    expect(p.text("#errorMsg")).toMatch(/zona horaria del concurso cambió/);
    await p.clickSel("#previewSchedule");
    expect(p.text("#schedulePreview")).toContain("America/Chicago");
    expect(schedulePuts(p)).toHaveLength(0);
  });

  it("shows what keeps a configured contest from opening, opens it only after a confirmation that says it freezes, and then offers nothing to change", async () => {
    let cur = configured();
    const reply: OpWorld["reply"] = (c) => {
      const u = c.url.replace("http://localhost", "");
      if (/operator\/config$/.test(u) && c.method === "GET") return { status: 200, json: { contest: cur } };
      if (/operator\/overview/.test(u)) return { status: 200, json: { contestId: CONTEST, categoryKey: CAT[0], ...overview([]) } };
      if (/operator\/registration$/.test(u)) { cur = configured({ complete: true, missing: [], frozen: true, registrationOpened: true }); return { status: 200, json: { registration: {} } }; }
      return undefined;
    };
    const p = await station({ reply }, { local: { [STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` } });
    await p.clickSel("#tabConfig");
    expect(p.text("#missingReasons")).toContain("Falta guardar el horario");
    expect((p.$("#openRegistration") as HTMLButtonElement).disabled).toBe(true); // incomplete: it cannot be opened
    cur = configured({ complete: true, missing: [] });
    p.win.document.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle(); // the page reads the contest again when it is looked at
    expect((p.$("#openRegistration") as HTMLButtonElement).disabled).toBe(false);
    await p.clickSel("#openRegistration");
    expect(writes(p, /operator\/registration$/)).toHaveLength(0);
    expect(p.text("#modalRoot")).toContain("quedan congelados");
    await p.clickSel("#modalConfirm");
    expect(writes(p, /operator\/registration$/)).toHaveLength(1);
    expect(p.text("#registrationControlState")).toContain("congelado");
    expect(p.$("#saveContestSchedule")).toBeNull(); // frozen: no extension, no reopening
    expect(p.$("#editCard")).toBeNull();
    expect((p.$("#sRegOpen") as HTMLInputElement).disabled).toBe(true);
  });

  it("shows the Home entry as off until the operator turns it on, with a confirmation that says what Home will show", async () => {
    const p = await station({ contest: { listed: false } });
    await p.clickSel("#tabConfig");
    expect(p.text("#listingState")).toContain("El concurso no aparece en Inicio todavía");
    expect(p.$("#toggleListing")!.textContent).toBe("Mostrar el concurso en Inicio");
    await p.clickSel("#toggleListing");
    expect(p.modal()).toContain("¿Mostrar el concurso en Inicio?");
    expect(p.calls.filter((c) => /listing$/.test(c.url))).toHaveLength(0);
    await p.clickSel("#modalConfirm");
    const sent = p.calls.filter((c) => /listing$/.test(c.url));
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].body).toEqual({ listed: true });
  });

  it("lists the three public links of the contest (vote, register, venue) and says that opening them does not open voting", async () => {
    const p = await station();
    await p.clickSel("#tabConfig");
    expect(p.text("#linkVote")).toBe(`http://localhost/community-voting-round.html?c=${CONTEST}`);
    expect(p.text("#linkRegister")).toBe(`http://localhost/community-voting-round.html?c=${CONTEST}&participar=1`);
    expect(p.text("#linkDisplay")).toBe(`http://localhost/community-voting-round-display.html?c=${CONTEST}`);
    expect(p.text("#linksCard")).toContain("Abrirlos no abre la votación.");
  });

  it("offers a backup of the keys that stays in the browser's own download, and restoring is a separate, explicit act", async () => {
    const p = await station();
    await p.clickSel("#tabConfig");
    expect(p.$("#backupKeys")).toBeTruthy();
    expect(p.$("#restoreKeys")).toBeTruthy();
    expect(p.text("#backupCard")).toContain("Las claves de las cuatro categorías viven solo en este navegador.");
    expect(p.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});

// ---------------------------------------------------------------- «Guardar copia»

/**
 * UG correction — the copy of the keys is the one thing the station can hand to someone: every category's host token, in a file. It is made only for an account
 * the SERVER has just confirmed — as the designated operator of every category whose key would go into the file, of the contest the keys say — and for nobody
 * else, however the control was reached: a refused account that opened Configuración, a button enabled by hand, a session that changed under the page, a contest
 * picked a moment ago. What the page makes when it saves a copy is a Blob, an address for it and a download: in every refusal none of the three exists.
 * Nothing in these tests prints a key: they only ever answer true or false about what a file or a screen holds.
 */

/** What the page makes when it saves a copy: a Blob, an address for it, a download. The text of a Blob is kept for the tests to compare and is never printed. */
function exportSpy() {
  const made = { blobs: [] as string[], addresses: 0, downloads: [] as Array<string | null> };
  return {
    made,
    prepare(w: Record<string, any>) {
      const RealBlob = w.Blob;
      w.Blob = class extends RealBlob { constructor(parts: unknown[], options?: unknown) { super(parts as any, options as any); made.blobs.push((parts ?? []).map(String).join("")); } };
      const create = w.URL.createObjectURL;
      w.URL.createObjectURL = (blob: unknown) => { made.addresses++; return create(blob); };
      w.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { made.downloads.push(this.getAttribute("download")); };
    },
    /** nothing at all was made: no Blob, no address for one, no download */
    nothing: () => made.blobs.length === 0 && made.addresses === 0 && made.downloads.length === 0,
  };
}

describe("«Guardar copia»: the keys leave this browser only for an account the server has just confirmed", () => {
  const WORKSPACES = "cv:operator:workspaces:v1";
  const NOT_THE_OPERATOR = "Esta cuenta no es la del operador del concurso.";
  const NOT_SAVED = "No se guardó ninguna copia.";
  const OTHER_CONTEST = "d1d1d1d1-3333-4444-8555-666666666666";
  const canon = (value: unknown): string => JSON.stringify(value, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
  /** the keys this browser holds, as the page keeps them (a mode is always there) */
  const heldKeys = () => ({ ...JSON.parse(keysJson()), mode: "LIVE" });
  const isTheHeldCopy = (text: string) => { try { return canon(JSON.parse(text)) === canon(heldKeys()); } catch { return false; } };
  const stored = (p: Page) => canon({ keys: p.win.localStorage.getItem(STORE), workspaces: p.win.localStorage.getItem(WORKSPACES) });
  const showsAKey = (p: Page) => KEYS.some((k) => p.markup().includes(HOST[k]));
  const reads = (p: Page, from = 0) => p.calls.slice(from).filter((c) => c.method === "GET");
  const categoryReads = (p: Page, from = 0) => reads(p, from).filter((c) => /operator\/overview$/.test(c.url));
  const contestReads = (p: Page, from = 0) => reads(p, from).filter((c) => c.url.endsWith(`${CONTESTS}/${CONTEST}`));
  const openConfig = (p: Page) => p.clickSel('[data-tab="config"]');
  /** the control, used whether or not the page offers it: a disabled button can be re-enabled by anyone with the console */
  const pressForced = async (p: Page) => { const button = p.$("#backupKeys") as HTMLButtonElement; button.disabled = false; button.click(); await p.settle(250); };
  /** A, the designated operator, at her station; the scripted server answers operator routes only to the bearers it was told to accept (the real one answers anyone else OPERATOR_REQUIRED) */
  const stationOf = (who: Seam, spy: ReturnType<typeof exportSpy>, more: { reply?: OpWorld["reply"]; local?: Record<string, string>; prepare?: (w: Record<string, any>) => void } = {}) => {
    const w = readyWorld();
    w.reply = async (c) => {
      if (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization)) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
      return more.reply?.(c);
    };
    return station(w, { local: more.local, prepare: (win) => { who.prepare(win); spy.prepare(win); more.prepare?.(win); } });
  };
  /** a component that tells the page nothing: the session can change under it without the page hearing */
  const withoutEvents = (win: Record<string, any>) => { delete win.UrbanoAuth.onIdentityReset; delete win.UrbanoAuth.onIdentityChange; };
  /** a second saved contest on this device: the same categories under another contest id */
  const twoContests = () => {
    const first = { ...JSON.parse(keysJson()), mode: "LIVE" };
    return { [STORE]: keysJson(), [WORKSPACES]: JSON.stringify([first, { ...first, contestId: OTHER_CONTEST }]) };
  };

  // ---- 1. the report, reproduced with fictitious data ------------------------------------------------------------------------------------------------

  it("REPRODUCTION — A operates, the session changes to B, the server refuses B, B opens Configuración: no file with A's keys is made", async () => {
    const who = identitySeam(); // A, the designated operator
    const spy = exportSpy();
    const p = await stationOf(who, spy);
    expect(p.$("#strip")).toBeTruthy(); // A's station is up, with A's keys on this device
    const before = stored(p);
    who.resetTo(PERSON_B); // another tab signs in as B
    who.changed();
    await p.settle(150);
    expect(p.text("#errorMsg")).toBe(NOT_THE_OPERATOR); // the server refused B
    await openConfig(p);
    expect(p.$("#backupKeys")).toBeTruthy(); // the control is reachable — that is the report
    await p.clickSel("#backupKeys"); // B uses it
    expect(spy.nothing()).toBe(true); // no Blob, no address, no download
    expect(stored(p) === before).toBe(true); // A's keys are still on the device
    expect(showsAKey(p)).toBe(false);
    p.win.close();
  });

  it("REPRODUCTION — while the server has not yet said anything about the account that is now signed in (the page was not told the session changed), the control makes nothing", async () => {
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy, { prepare: withoutEvents });
    who.resetTo(PERSON_B); // the session changes; nobody tells the page
    expect(p.text("#who")).toBe(PERSON_A.email); // it still shows A, and A's station
    await openConfig(p);
    expect(p.$("#backupKeys")).toBeTruthy();
    await p.clickSel("#backupKeys");
    await p.settle(250);
    expect(spy.nothing()).toBe(true);
    expect(p.text("#errorMsg")).toBe(`${NOT_THE_OPERATOR} ${NOT_SAVED}`); // the server's word on B, found out by asking
    expect(showsAKey(p)).toBe(false);
    p.win.close();
  });

  it("REPRODUCTION — a contest picked a moment ago, whose reads are still pending: the control makes nothing, offered or forced", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let waiting = false;
    const p = await stationOf(who, spy, { local: twoContests(), reply: async (c) => { if (waiting && /operator\/overview$/.test(c.url)) await gate.wait; return undefined; } });
    waiting = true;
    const selector = p.$("#contestSelector") as HTMLSelectElement;
    selector.value = OTHER_CONTEST;
    selector.dispatchEvent(new p.win.Event("change", { bubbles: true })); // the operator picks the other contest: the server has not answered about it yet
    await p.settle(100);
    expect(p.$("#backupKeys")).toBeTruthy(); // Configuración, with the control, for keys nobody has confirmed
    await p.clickSel("#backupKeys");
    await pressForced(p);
    expect(spy.nothing()).toBe(true);
    expect(p.text("#backupKeys")).toContain("Comprobando"); // the forced press is being confirmed...
    expect(p.$("#backupNote")).toBeNull(); // ...and the page does not, at the same time, say that the control is waiting for the server
    gate.open(); // the server answers: the keys of this contest are not confirmed as the server's contest either
    await p.settle(250);
    expect(spy.nothing()).toBe(true);
    expect(showsAKey(p)).toBe(false);
    p.win.close();
  });

  // ---- 2. the permitted case --------------------------------------------------------------------------------------------------------------------------

  it("the designated operator gets her copy — after the server has confirmed, now, who she is, the contest and each category — and the keys stay where they were", async () => {
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy);
    await openConfig(p);
    const button = p.$("#backupKeys") as HTMLButtonElement;
    expect(button.disabled).toBe(false); // the page holds the server's word on all four categories and on the contest
    const stateBefore = stored(p);
    const from = p.calls.length;
    await p.clickSel("#backupKeys");
    await p.settle(250);
    // the confirmation is asked now: one read per category with ITS OWN key, one of the contest, all with her bearer
    const asked = categoryReads(p, from);
    expect(asked.map((c) => KEYS.find((k) => c.url.includes(INST[k])))).toEqual([...KEYS]);
    for (const c of asked) {
      expect(c.headers.Authorization).toBe(`Bearer ${PERSON_A.token}`);
      expect(c.headers["x-host-token"] === HOST[KEYS.find((k) => c.url.includes(INST[k]))!]).toBe(true);
    }
    expect(contestReads(p, from)).toHaveLength(1);
    // ...and then, once, the file
    expect(spy.made.blobs).toHaveLength(1);
    expect(isTheHeldCopy(spy.made.blobs[0])).toBe(true);
    expect(spy.made.addresses).toBe(1);
    expect(spy.made.downloads).toEqual([`concurso-real-${CONTEST}-claves.json`]);
    expect(p.text("#noticeMsg")).toContain("Descarga solicitada.");
    expect(p.$("#errorMsg")).toBeNull();
    expect(stored(p) === stateBefore).toBe(true);
    expect(p.posts()).toHaveLength(0); // looking wrote nothing
    expect(showsAKey(p)).toBe(false);
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(false); // and she can do it again
    expect(p.timers.some((t) => t.ms === 20000)).toBe(false); // the patience was not left running behind her
    p.win.close();
  });

  it("CONTROL — a renewal of the SAME person's token while the server is being asked does not cancel the copy: it goes on with the renewed token", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy);
    await openConfig(p);
    who.holdNextToken(gate.wait); // the Auth client is slow to hand the first token over
    await p.clickSel("#backupKeys");
    expect(spy.nothing()).toBe(true); // still being confirmed
    who.refreshToken("token-a-2"); // the session is renewed: same person, no reset
    gate.open();
    await p.settle(250);
    expect(spy.made.blobs).toHaveLength(1);
    expect(isTheHeldCopy(spy.made.blobs[0])).toBe(true);
    p.win.close();
  });

  it("the legitimate operator's copy survives a refusal: after B was refused, A signs in again and gets hers, with the keys never having left the device", async () => {
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy);
    const before = stored(p);
    who.resetTo(PERSON_B);
    who.changed();
    await p.settle(150);
    await openConfig(p);
    await p.clickSel("#backupKeys");
    await pressForced(p);
    expect(spy.nothing()).toBe(true);
    expect(stored(p) === before).toBe(true);
    who.resetTo(PERSON_A); // the operator comes back
    who.changed();
    await p.settle(200);
    await openConfig(p);
    await p.clickSel("#backupKeys");
    await p.settle(250);
    expect(spy.made.blobs).toHaveLength(1);
    expect(isTheHeldCopy(spy.made.blobs[0])).toBe(true);
    expect(stored(p) === before).toBe(true);
    p.win.close();
  });

  // ---- 3. the refusals, at the handler itself --------------------------------------------------------------------------------------------------------

  it("a refused account gets nothing even if it enables the button by hand, and is told so in plain words", async () => {
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy);
    const before = stored(p);
    who.resetTo(PERSON_B);
    who.changed();
    await p.settle(150);
    await openConfig(p);
    await pressForced(p);
    expect(spy.nothing()).toBe(true);
    expect(p.text("#errorMsg")).toBe(`${NOT_THE_OPERATOR} ${NOT_SAVED}`);
    expect(stored(p) === before).toBe(true);
    expect(showsAKey(p)).toBe(false);
    p.win.close();
  });

  it("one category the server does not confirm is enough for nothing to be made — whether the page looked ready or not, and whatever the reason it gives", async () => {
    for (const code of ["HOST_TOKEN_MISMATCH", "OPERATOR_REQUIRED"] as const) {
      for (const lookedReady of [true, false]) {
        const who = identitySeam();
        const spy = exportSpy();
        let refusing = !lookedReady;
        const p = await stationOf(who, spy, { reply: (c) => (refusing && c.url.includes(`${INST.SEXIEST}/operator/overview`) ? { status: 403, json: { code } } : undefined) });
        refusing = true; // from now on the server does not confirm that category (a key replaced, a designation withdrawn)
        await openConfig(p);
        const label = `${code} ${lookedReady ? "after the page looked ready" : "from the start"}`;
        const before = stored(p);
        await pressForced(p);
        expect(spy.nothing(), label).toBe(true);
        expect(p.text("#errorMsg"), label).toContain(NOT_SAVED);
        expect(stored(p) === before, label).toBe(true);
        expect(showsAKey(p), label).toBe(false);
        p.win.close();
      }
    }
  });

  it("a read that fails — the network, a server error, an answer that cannot be read — means nothing is made; the next attempt is not blocked by it", async () => {
    for (const failure of ["thrown", "503", "unreadable"] as const) {
      const who = identitySeam();
      const spy = exportSpy();
      let failing = false;
      const p = await stationOf(who, spy, { reply: (c) => {
        if (!failing || !c.url.includes(`${INST.BEST_GROUP}/operator/overview`)) return undefined;
        if (failure === "thrown") throw new Error("the network went away");
        return failure === "503" ? { status: 503, json: { code: "NETWORK" } } : { status: 200 };
      } });
      await openConfig(p);
      failing = true;
      await p.clickSel("#backupKeys");
      await p.settle(250);
      expect(spy.nothing(), failure).toBe(true);
      expect(p.text("#errorMsg"), failure).toContain(NOT_SAVED);
      expect((p.$("#backupKeys") as HTMLButtonElement).disabled, failure).toBe(false); // not stuck on «Comprobando…»: it is offered again
      failing = false; // the connection is back
      await p.clickSel("#backupKeys");
      await p.settle(250);
      expect(spy.made.blobs, failure).toHaveLength(1);
      expect(isTheHeldCopy(spy.made.blobs[0]), failure).toBe(true);
      p.win.close();
    }
  });

  it("what the server says about the keys must agree with the keys: another contest, another category, another instance, no such contest — nothing is made", async () => {
    const cases: Array<[string, OpWorld["reply"]]> = [
      ["a category that belongs to another contest", (c) => (c.url.includes(`${INST.SEXIEST}/operator/overview`) ? { status: 200, json: { ...overview([]), contestId: OTHER_CONTEST, categoryKey: "SEXIEST" } } : undefined)],
      ["a category that is another category", (c) => (c.url.includes(`${INST.SEXIEST}/operator/overview`) ? { status: 200, json: { ...overview([]), contestId: CONTEST, categoryKey: "FUNNIEST" } } : undefined)],
      ["a contest that lists another instance under a category", (c) => (c.url.endsWith(`${CONTESTS}/${CONTEST}`) ? { status: 200, json: { ...contestBody(), categories: contestBody().categories.map((x: Json) => (x.key === "SEXIEST" ? { ...x, instanceId: uuid(99) } : x)) } } : undefined)],
      ["a contest that lists no categories", (c) => (c.url.endsWith(`${CONTESTS}/${CONTEST}`) ? { status: 200, json: { ...contestBody(), categories: [] } } : undefined)],
      ["a contest that does not exist", (c) => (c.url.endsWith(`${CONTESTS}/${CONTEST}`) ? { status: 404, json: { code: "CONTEST_NOT_FOUND" } } : undefined)],
      ["an overview that says nothing of its contest", (c) => (c.url.includes(`${INST.FUNNIEST}/operator/overview`) ? { status: 200, json: overview([]) } : undefined)],
    ];
    for (const [name, answer] of cases) {
      const who = identitySeam();
      const spy = exportSpy();
      let changed = false;
      const p = await stationOf(who, spy, { reply: (c) => (changed ? answer?.(c) : undefined) });
      await openConfig(p);
      changed = true; // the page looked ready; the server now says something else than the keys say
      await pressForced(p);
      expect(spy.nothing(), name).toBe(true);
      expect(p.text("#errorMsg"), name).toContain(NOT_SAVED);
      expect(showsAKey(p), name).toBe(false);
      p.win.close();
    }
  });

  // ---- 4. the person or the contest changes while the server is being asked ----------------------------------------------------------------------------

  it("the account changes while the server is being asked: no file for A, none for B, and B — if the server confirms B — makes their own", async () => {
    for (const outcome of ["B is refused", "B is confirmed", "nobody"] as const) {
      const gate = deferred();
      const who = identitySeam();
      if (outcome === "B is confirmed") who.authorize(PERSON_B);
      const spy = exportSpy();
      let holding = false;
      const p = await stationOf(who, spy, { reply: async (c) => { if (holding && c.headers.Authorization === `Bearer ${PERSON_A.token}` && c.url.includes(`${INST.SEXIEST}/operator/overview`)) await gate.wait; return undefined; } });
      await openConfig(p);
      const before = stored(p);
      holding = true;
      await p.clickSel("#backupKeys"); // the server is being asked; one answer is late
      expect(spy.nothing(), outcome).toBe(true);
      who.resetTo(outcome === "nobody" ? null : PERSON_B);
      who.changed();
      await p.settle(200);
      gate.open(); // A's late answer arrives
      await p.settle(250);
      expect(spy.nothing(), outcome).toBe(true);
      expect(stored(p) === before, outcome).toBe(true);
      expect(showsAKey(p), outcome).toBe(false);
      if (outcome === "B is confirmed") { // B's own copy, after B's own confirmation
        await openConfig(p);
        await p.clickSel("#backupKeys");
        await p.settle(250);
        expect(spy.made.blobs, outcome).toHaveLength(1);
        expect(isTheHeldCopy(spy.made.blobs[0]), outcome).toBe(true);
        expect(categoryReads(p).filter((c) => c.headers.Authorization === `Bearer ${PERSON_B.token}`).length >= 4, outcome).toBe(true);
      } else {
        expect(p.$("#backupKeys") === null || p.$("#stepIdentity") !== null || (p.$("#backupKeys") as HTMLButtonElement).disabled === true, outcome).toBe(true);
      }
      p.win.close();
    }
  });

  it("the session changes under a page that is not told, while the server is being asked — even if the server confirmed what it was asked, the copy is not made for whoever is there now", async () => {
    for (const next of [PERSON_B, null]) {
      const gate = deferred();
      const who = identitySeam();
      who.authorize(PERSON_B); // the server would confirm either of them
      const spy = exportSpy();
      let holding = false;
      const label = next ? "another account" : "nobody";
      const p = await stationOf(who, spy, { prepare: withoutEvents, reply: async (c) => { if (holding && c.url.endsWith(`${CONTESTS}/${CONTEST}`)) await gate.wait; return undefined; } });
      await openConfig(p);
      holding = true;
      await p.clickSel("#backupKeys");
      who.swapQuietly(next); // another tab signed in as B, or out; this page has not heard
      gate.open();
      await p.settle(300);
      expect(spy.nothing(), label).toBe(true);
      expect(p.text("#errorMsg"), label).toBe(`La sesión cambió mientras se comprobaba. ${NOT_SAVED}`);
      expect(showsAKey(p), label).toBe(false);
      p.win.close();
    }
  });

  it("the contest changes while the server is being asked: no file for the old one, none for the new one until the server has confirmed it", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let holding = false;
    const p = await stationOf(who, spy, { local: twoContests(), reply: async (c) => { if (holding && c.url.includes(`${INST.SEXIEST}/operator/overview`)) await gate.wait; return undefined; } });
    await openConfig(p);
    holding = true;
    await p.clickSel("#backupKeys"); // the old contest's keys are being confirmed; one answer is late
    expect(spy.nothing()).toBe(true);
    const selector = p.$("#contestSelector") as HTMLSelectElement;
    selector.value = OTHER_CONTEST;
    selector.dispatchEvent(new p.win.Event("change", { bubbles: true })); // the operator picks the other contest meanwhile
    await p.settle(200);
    gate.open();
    await p.settle(300);
    expect(spy.nothing()).toBe(true);
    expect(showsAKey(p)).toBe(false);
    p.win.close();
  });

  it("pressing the button again while the server is being asked asks once and makes one file", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let holding = false;
    const p = await stationOf(who, spy, { reply: async (c) => { if (holding && c.url.endsWith(`${CONTESTS}/${CONTEST}`)) await gate.wait; return undefined; } });
    await openConfig(p);
    holding = true;
    const from = p.calls.length;
    await p.clickSel("#backupKeys");
    const button = p.$("#backupKeys") as HTMLButtonElement;
    expect(button.disabled).toBe(true); // it says it is checking
    expect(p.text("#backupKeys")).toContain("Comprobando");
    button.disabled = false; button.click(); button.click(); // ...and even forced, a second press adds nothing
    await p.settle(100);
    gate.open();
    await p.settle(300);
    expect(categoryReads(p, from)).toHaveLength(4);
    expect(contestReads(p, from)).toHaveLength(1);
    expect(spy.made.blobs).toHaveLength(1);
    expect(spy.made.downloads).toHaveLength(1);
    p.win.close();
  });

  // ---- 5. what the page offers --------------------------------------------------------------------------------------------------------------------------

  it("each way of not being confirmed is told in its own words — and each ends with no file", async () => {
    const texts = {
      refused: `${NOT_THE_OPERATOR} ${NOT_SAVED}`,
      signedOut: `Iniciá sesión con tu correo para continuar. ${NOT_SAVED}`,
      unreachable: `No pudimos comprobar con el servidor que esta cuenta opere este concurso. ${NOT_SAVED} Intentá de nuevo cuando tengas conexión.`,
      unconfirmed: `El servidor no confirmó las categorías de este concurso. ${NOT_SAVED}`,
      mismatch: `Las claves guardadas no coinciden con lo que el servidor dice de este concurso. ${NOT_SAVED}`,
    };
    const cases: Array<[keyof typeof texts, string, OpWorld["reply"]]> = [
      ["refused", "an overview is refused", (c) => (c.url.includes(`${INST.SEXIEST}/operator/overview`) ? { status: 403, json: { code: "OPERATOR_REQUIRED" } } : undefined)],
      ["signedOut", "the session is no longer valid", (c) => (c.url.includes(`${INST.FUNNIEST}/operator/overview`) ? { status: 401, json: { code: "AUTHENTICATION_REQUIRED" } } : undefined)],
      ["unreachable", "the network fails on a category", (c) => { if (c.url.includes(`${INST.BEST_GROUP}/operator/overview`)) throw new Error("the network went away"); return undefined; }],
      ["unreachable", "the server fails on the contest", (c) => (c.url.endsWith(`${CONTESTS}/${CONTEST}`) ? { status: 502, json: {} } : undefined)],
      ["unconfirmed", "the contest is not found", (c) => (c.url.endsWith(`${CONTESTS}/${CONTEST}`) ? { status: 404, json: { code: "CONTEST_NOT_FOUND" } } : undefined)],
      ["unconfirmed", "a category does not say which it is", (c) => (c.url.includes(`${INST.FUNNIEST}/operator/overview`) ? { status: 200, json: overview([]) } : undefined)],
      ["unconfirmed", "a category answers 404", (c) => (c.url.includes(`${INST.SEXIEST}/operator/overview`) ? { status: 404, json: { code: "INSTANCE_NOT_FOUND" } } : undefined)],
      ["mismatch", "a category belongs to another contest", (c) => (c.url.includes(`${INST.SEXIEST}/operator/overview`) ? { status: 200, json: { ...overview([]), contestId: OTHER_CONTEST, categoryKey: "SEXIEST" } } : undefined)],
    ];
    for (const [kind, name, answer] of cases) {
      const who = identitySeam();
      const spy = exportSpy();
      let changed = false;
      const p = await stationOf(who, spy, { reply: (c) => (changed ? answer?.(c) : undefined) });
      await openConfig(p);
      changed = true;
      await pressForced(p);
      expect(spy.nothing(), name).toBe(true);
      expect(p.text("#errorMsg") === texts[kind], name).toBe(true);
      p.win.close();
    }
  });

  it("an access token that cannot be read means nothing is made, and the control comes back", async () => {
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy);
    await openConfig(p);
    who.failNextToken(); // the Auth client cannot answer the first read
    await p.clickSel("#backupKeys");
    await p.settle(250);
    expect(spy.nothing()).toBe(true);
    expect(p.text("#errorMsg")).toBe(`No pudimos comprobar con el servidor que esta cuenta opere este concurso. ${NOT_SAVED} Intentá de nuevo cuando tengas conexión.`);
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(false);
    await p.clickSel("#backupKeys");
    await p.settle(250);
    expect(spy.made.blobs).toHaveLength(1);
    expect(isTheHeldCopy(spy.made.blobs[0])).toBe(true);
    p.win.close();
  });

  it("the file holds exactly what the server was asked about: a refresh that changes the page's own keys meanwhile does not change the file", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let seen = 0; let marked = 0;
    const p = await stationOf(who, spy, { reply: async (c) => {
      if (!c.url.endsWith(`${CONTESTS}/${CONTEST}`) || marked === 0) return undefined;
      const mine = ++seen; // the first contest read after the click is the confirmation's: it is the late one
      if (mine === 1) { await gate.wait; return undefined; }
      return { status: 200, json: { ...contestBody(), mode: "REHEARSAL" } }; // the page's own refresh learns that this is a rehearsal and updates its keys in place
    } });
    await openConfig(p);
    marked = 1;
    await p.clickSel("#backupKeys");
    who.poll(); // the page refreshes itself while the server is being asked
    await p.settle(150);
    expect(spy.nothing()).toBe(true);
    gate.open();
    await p.settle(300);
    expect(spy.made.blobs).toHaveLength(1);
    expect(JSON.parse(spy.made.blobs[0]).mode).toBe("LIVE"); // what was asked about, not what the page believes by now
    expect(spy.made.downloads).toEqual([`concurso-real-${CONTEST}-claves.json`]);
    p.win.close();
  });

  it("when the page's own data already disagree with the keys, the control is not offered — and used by hand it still makes nothing", async () => {
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy, { reply: (c) => (c.url.endsWith(`${CONTESTS}/${CONTEST}`) ? { status: 200, json: { ...contestBody(), categories: contestBody().categories.map((x: Json) => (x.key === "SEXIEST" ? { ...x, instanceId: uuid(99) } : x)) } } : undefined) });
    await openConfig(p);
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(true);
    expect(p.text("#backupNote")).toContain("cuando el servidor confirme");
    await pressForced(p);
    expect(spy.nothing()).toBe(true);
    p.win.close();
  });

  it("while the station is busy with something else the control is not offered, and forced it asks nothing and makes nothing", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let holding = false;
    const p = await stationOf(who, spy, { reply: async (c) => { if (holding && c.method === "POST") await gate.wait; return undefined; } });
    holding = true;
    await p.clickSel('[data-create="MOST_ELABORATE"]'); // an act is under way: the station is busy
    await openConfig(p);
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(true);
    const from = p.calls.length;
    await pressForced(p);
    expect(spy.nothing()).toBe(true);
    expect(p.calls.slice(from).filter((c) => /operator\/overview$/.test(c.url))).toHaveLength(0); // it did not even ask
    gate.open();
    await p.settle(250);
    p.win.close();
  });

  it("the person changes while the very last check — who is signed in — is pending: the copy is not made for the person who had been confirmed", async () => {
    for (const outcome of ["B is refused", "B is confirmed", "nobody"] as const) {
      const gate = deferred();
      const who = identitySeam();
      if (outcome === "B is confirmed") who.authorize(PERSON_B);
      const spy = exportSpy();
      const p = await stationOf(who, spy);
      await openConfig(p);
      who.holdNextLook(gate.wait); // the server confirms everything; the last look at who is signed in is the slow one
      await p.clickSel("#backupKeys");
      await p.settle(200);
      expect(spy.nothing(), outcome).toBe(true);
      who.resetTo(outcome === "nobody" ? null : PERSON_B);
      who.changed();
      await p.settle(200);
      gate.open(); // that look ends now, and says what it saw when it began: A
      await p.settle(300);
      expect(spy.nothing(), outcome).toBe(true);
      expect(showsAKey(p), outcome).toBe(false);
      p.win.close();
    }
  });

  it("a control left over from before the account changed does nothing: it does not even ask the server", async () => {
    const who = identitySeam();
    const spy = exportSpy();
    const p = await stationOf(who, spy);
    await openConfig(p);
    const left = p.$("#backupKeys") as HTMLButtonElement; // the button as it was for A
    who.resetTo(null); // signed out from another tab
    who.changed();
    await p.settle(200);
    expect(p.$("#backupKeys")).toBeNull();
    const from = p.calls.length;
    left.disabled = false; left.click(); // somebody still holds the old button
    await p.settle(250);
    expect(spy.nothing()).toBe(true);
    expect(p.calls.length).toBe(from); // not even a read
    expect(p.$("#errorMsg")).toBeNull();
    p.win.close();
  });

  it("trying again clears the message of the earlier try while the server is asked", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let mode: "ok" | "fail" | "hold" = "ok";
    const p = await stationOf(who, spy, { reply: async (c) => {
      if (!c.url.includes(`${INST.BEST_GROUP}/operator/overview`) || mode === "ok") return undefined;
      if (mode === "fail") return { status: 503, json: { code: "NETWORK" } };
      await gate.wait;
      return undefined;
    } });
    await openConfig(p);
    mode = "fail";
    await p.clickSel("#backupKeys");
    await p.settle(250);
    expect(p.text("#errorMsg")).toContain(NOT_SAVED);
    mode = "hold";
    await p.clickSel("#backupKeys"); // the second try is being confirmed
    expect(p.$("#errorMsg")).toBeNull(); // the first try's message is gone while it is
    gate.open();
    await p.settle(300);
    expect(spy.made.blobs).toHaveLength(1);
    p.win.close();
  });

  it("a server that does not answer is a server that did not confirm: when the patience runs out nothing is made, the control comes back, and a late answer changes nothing", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let holding = false;
    const p = await stationOf(who, spy, { reply: async (c) => { if (holding && c.url.includes(`${INST.BEST_GROUP}/operator/overview`)) await gate.wait; return undefined; } });
    await openConfig(p);
    holding = true;
    await p.clickSel("#backupKeys");
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(true);
    expect(p.timers.some((t) => t.ms === 20000)).toBe(true); // it will not wait for ever
    await p.runTimers(); // time passes
    expect(spy.nothing()).toBe(true);
    expect(p.text("#errorMsg")).toBe(`No pudimos comprobar con el servidor que esta cuenta opere este concurso. ${NOT_SAVED} Intentá de nuevo cuando tengas conexión.`);
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(false); // not blocked until the page is reloaded
    gate.open(); // the answer that never came, comes
    await p.settle(300);
    expect(spy.nothing()).toBe(true); // too late to count
    holding = false;
    await p.clickSel("#backupKeys"); // and she can try again
    await p.settle(250);
    expect(spy.made.blobs).toHaveLength(1);
    expect(isTheHeldCopy(spy.made.blobs[0])).toBe(true);
    p.win.close();
  });

  it("the page offers the control only with the server's word in hand, and says why when it does not", async () => {
    const gate = deferred();
    const who = identitySeam();
    const spy = exportSpy();
    let waiting = false;
    const p = await stationOf(who, spy, { local: twoContests(), reply: async (c) => { if (waiting && /operator\/overview$/.test(c.url)) await gate.wait; return undefined; } });
    await openConfig(p);
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(false); // the four categories and the contest were read and agree
    expect(p.$("#backupNote")).toBeNull();
    expect(p.$("#backupKeys")!.hasAttribute("aria-describedby")).toBe(false);
    waiting = true;
    const selector = p.$("#contestSelector") as HTMLSelectElement;
    selector.value = OTHER_CONTEST;
    selector.dispatchEvent(new p.win.Event("change", { bubbles: true }));
    await p.settle(100);
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(true); // nothing is known yet about this contest
    expect(p.text("#backupNote")).toContain("cuando el servidor confirme");
    expect(p.$("#backupKeys")!.getAttribute("aria-describedby")).toBe("backupNote"); // a person who cannot see the page is told why as well
    gate.open();
    await p.settle(250); // the server answers, and its answer is that these keys are not its contest's: still not offered
    expect((p.$("#backupKeys") as HTMLButtonElement).disabled).toBe(true);
    p.win.close();
    // a refused account is not offered it either
    const refusedWho = identitySeam();
    const q = await stationOf(refusedWho, exportSpy());
    refusedWho.resetTo(PERSON_B);
    refusedWho.changed();
    await q.settle(150);
    await openConfig(q);
    expect((q.$("#backupKeys") as HTMLButtonElement).disabled).toBe(true);
    expect(q.text("#backupNote")).toContain("cuando el servidor confirme");
    q.win.close();
  });
});

// ---------------------------------------------------------------- nothing of the retired format

describe("the station carries no trace of the retired format", () => {
  it("no geofence, no final, no cut, no policies and no location test in anything it renders", async () => {
    const FORBIDDEN = /geofence|geovalla|finalista|preliminar|\bla final\b|segunda ronda|ubicaci[oó]n|latitud|longitud|pol[ií]tica pendiente|prueba de ubicaci/i;
    const p = await station(readyWorld());
    for (const tab of ["#tabStation", "#tabTracking", "#tabResults", "#tabConfig"]) { await p.clickSel(tab); expect(p.text("#app"), tab).not.toMatch(FORBIDDEN); }
    expect(p.markup()).not.toMatch(FORBIDDEN);
    expect(NAMES.BEST_GROUP.kind).toBe("GROUP");
  });

  it("every request goes to the contest's own routes or to the platform's Session routes the station drives with the category's host token", async () => {
    const p = await station(readyWorld());
    await p.clickSel("#tabTracking");
    await p.clickSel('[data-open="MOST_ELABORATE"]');
    await p.clickSel("#modalConfirm");
    for (const c of p.calls) expect(c.url.replace("http://localhost", ""), c.url).toMatch(new RegExp(`^(${CONTESTS}/${CONTEST}|${ROUNDS}/[0-9a-f-]{36}/operator/(overview|candidacies|open)|/api/sessions/[0-9a-f-]{36}/lock)`));
  });
});

describe("the station under the shared header: the winner is gold, a failed sign-out speaks Spanish, the contest is named", () => {
  const closed = () => readyWorld({
    overviews: { ...readyWorld().overviews, MOST_ELABORATE: overview([entry(1), entry(2)], { opened: true, closed: true }) },
    results: { rows: [{ entryId: uuid(201), label: "#1001", votes: 3, winner: true }, { entryId: uuid(202), label: "#1002", votes: 1, winner: false }], evidence: {} },
  });

  it("marks the winning row, and only that one", async () => {
    const p = await station(closed());
    await p.clickSel("#tabResults");
    await p.clickSel('[data-load-results="MOST_ELABORATE"]');
    expect(p.$$('section[data-category="MOST_ELABORATE"] .list-row').map((r) => r.classList.contains("winner"))).toEqual([true, false]);
  });

  it("never shows the results read for one contest under another", async () => {
    const OTHER = "d1d1d1d1-3333-4444-8555-666666666666";
    const otherKeys = { contestId: OTHER, ownerUserId: "stub-user", categories: Object.fromEntries(KEYS.map((k, i) => [k, { instanceId: uuid(61 + i), sessionId: uuid(65 + i), hostToken: `other-${i}` }])) };
    const reply = (c: Call): Reply | undefined => {
      const u = c.url.replace("http://localhost", "");
      if (u === `${CONTESTS}/${OTHER}`) return { status: 200, json: { ...contestBody({}), contestId: OTHER } };
      const i = KEYS.findIndex((_k, n) => u.startsWith(`${ROUNDS}/${uuid(61 + n)}/operator/overview`));
      return i >= 0 ? { status: 200, json: { contestId: OTHER, categoryKey: KEYS[i], ...overview([]) } } : undefined;
    };
    const p = await station({ ...closed(), reply }, { local: { [STORE]: keysJson(), "cv:operator:workspaces:v1": JSON.stringify([JSON.parse(keysJson()), otherKeys]) } });
    await p.clickSel("#tabResults");
    await p.clickSel('[data-load-results="MOST_ELABORATE"]');
    expect(p.$$(".list-row.winner")).toHaveLength(1);
    const selector = p.$("#contestSelector") as HTMLSelectElement;
    selector.value = OTHER; selector.dispatchEvent(new p.win.Event("change", { bubbles: true }));
    await p.settle(120);
    await p.clickSel("#tabResults");
    expect(p.$$(".list-row")).toHaveLength(0);
  });

  it("names the contest under the screen's title, and nothing is named to somebody signed out", async () => {
    const p = await station(readyWorld());
    expect(p.text("h1")).toBe("Estación del concurso");
    expect(p.text("#contestName")).toBe("Concurso de disfraces");
    const out = await station(readyWorld(), { auth: { status: "unauthenticated" } });
    expect(out.$("#contestName")!.classList.contains("hidden")).toBe(true);
    expect(out.text("#contestName")).toBe("");
  });

  it("a sign-out that fails says so in Spanish and never prints the provider's words", async () => {
    const p = await station(readyWorld(), { prepare: (w) => { w.UrbanoAuth.signOut = async () => ({ status: "error", message: "private-provider-response" }); } });
    await p.clickSel("#tabConfig");
    await p.clickSel("#signOut");
    expect(p.text(".msg.err")).toBe("No pudimos cerrar la sesión. Intentá de nuevo.");
    expect(p.text()).not.toContain("private-provider-response");
  });
});

describe("the station starts clean: after a restored copy and after a change of person", () => {
  const closed = () => readyWorld({
    overviews: { ...readyWorld().overviews, MOST_ELABORATE: overview([entry(1), entry(2)], { opened: true, closed: true }) },
    results: { rows: [{ entryId: uuid(201), label: "#1001", votes: 3, winner: true }, { entryId: uuid(202), label: "#1002", votes: 1, winner: false }], evidence: {} },
  });
  const noSchedule = (c: Call): Reply | undefined => (c.url.replace("http://localhost", "") === `${CONTESTS}/${CONTEST}` ? { status: 200, json: contestBody({ registration: "NOT_SCHEDULED" }) } : undefined);

  it("a restored copy does not carry the results read before it", async () => {
    const p = await station(closed());
    await p.clickSel("#tabResults");
    await p.clickSel('[data-load-results="MOST_ELABORATE"]');
    expect(p.$$(".list-row.winner")).toHaveLength(1);
    await p.clickSel("#tabConfig");
    const input = p.$("#restoreInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [{ text: async () => keysJson() }], configurable: true });
    input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle();
    expect(p.text("#noticeMsg")).toBe("Copia comprobada. Concurso cargado en este navegador.");
    await p.clickSel("#tabResults");
    expect(p.$$(".list-row")).toHaveLength(0);
  });

  it("a new contest being typed is not left for the next operator", async () => {
    const p = await station({}, { local: {} });
    await p.clickSel("#goConfig");
    await p.type(p.$("#cfgName"), "Concurso a medio escribir");
    expect((p.$("#cfgName") as HTMLInputElement).value).toBe("Concurso a medio escribir");
    await p.identityBecomes({ status: "unauthenticated" });
    await p.identityBecomes(operatorAuth);
    await p.settle(120);
    await p.clickSel("#goConfig");
    expect((p.$("#cfgName") as HTMLInputElement).value).toBe("");
  });

  it("a schedule being typed for the first contest is not left for the next operator", async () => {
    const p = await station({ reply: noSchedule });
    await p.clickSel('[data-tab="config"]');
    await p.type(p.$("#fDate"), "2027-11-06");
    expect((p.$("#fDate") as HTMLInputElement).value).toBe("2027-11-06");
    await p.identityBecomes({ status: "unauthenticated" });
    await p.identityBecomes(operatorAuth);
    await p.settle(120);
    await p.clickSel('[data-tab="config"]');
    expect((p.$("#fDate") as HTMLInputElement).value).toBe("");
  });
});

describe("the station draws its date and time fields dark", () => {
  it("every date, time and date-time field is `color-scheme: dark`, so the picker icon of a dark field stays visible — and the historical schedule form really uses date and time", () => {
    const css = Array.from(PAGES.operator.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (css.match(/[^{}]+\{[^{}]*\}/g) ?? []).find((r) => /color-scheme\s*:\s*dark/.test(r));
    expect(rule, "a rule that sets color-scheme: dark").toBeTruthy();
    const selector = rule!.slice(0, rule!.indexOf("{"));
    for (const type of ["datetime-local", "date", "time"]) expect(selector, type).toContain(`input[type="${type}"]`);
    // the scan guards something real: the historical form builds its schedule out of one date and four time fields
    expect(PAGES.operator).toMatch(/field\("fDate", "Día", "date", "date"\)/);
    expect(PAGES.operator.match(/field\("f(?:RegOpen|RegClose|VoteOpen|VoteClose)", "[^"]+", "time"/g)).toHaveLength(4);
    // negative control: the same scan over a selector without the date and time types would fail
    expect('input[type="datetime-local"]').not.toContain('input[type="date"]');
  });
});

describe("the station does not lose a confirmation code being typed, and says when voting closes", () => {
  const person = { association: "UNCLAIMED", media: "NONE", photoId: null, entryConsent: false, photoDecision: null, claimable: false, selfRegistered: false };
  const world = (): OpWorld => {
    const w = readyWorld({ found: { "HAL-K7M2Q": { instanceId: INST.MOST_ELABORATE, categoryKey: "MOST_ELABORATE", entryId: uuid(250) } } });
    w.overviews!.MOST_ELABORATE = overview([entry(1), entry(2), entry(7, { entryId: uuid(250), publicCode: "HAL-K7M2Q", ...person })]);
    return w;
  };
  const search = async (p: Page, code: string) => { await p.type(p.$("#codeSearch"), code); await p.clickSel("#searchGo"); };
  const comeBack = async (p: Page) => { p.doc.dispatchEvent(new p.win.Event("visibilitychange")); await p.settle(150); };
  const field = (p: Page, sel: string) => p.$(sel) as HTMLInputElement;

  it("the person's code is still there after the operator leaves and comes back, focused or not, and it is what gets sent", async () => {
    for (const focused of [true, false]) {
      const p = await station(world());
      await search(p, "HAL-K7M2Q");
      const before = field(p, "#assocCode");
      if (focused) before.focus();
      await p.type(before, "481516");
      await comeBack(p);
      expect(field(p, "#assocCode"), "the page really was repainted").not.toBe(before);
      expect(field(p, "#assocCode").value, `focused: ${focused}`).toBe("481516");
      await p.clickSel("#assocBtn");
      const sent = writes(p, /\/association$/);
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0])).toContain("481516");
      expect(field(p, "#assocCode")?.value ?? "").toBe(""); // accepted: nothing is kept
      p.win.close();
    }
  });

  it("a group member's code is kept the same way", async () => {
    const w = readyWorld({ found: { "HAL-22222": { instanceId: INST.BEST_GROUP, categoryKey: "BEST_GROUP", entryId: uuid(270) } } });
    w.overviews!.BEST_GROUP = overview([entry(1, { entryId: uuid(270), kind: "GROUP", groupComplete: false }), entry(2, { entryId: uuid(271), kind: "GROUP_MEMBER", groupEntryId: uuid(270), publicCode: null, ...person })]);
    const p = await station(w);
    await search(p, "HAL-22222");
    const sel = 'input[aria-label="Código de confirmación del integrante 1"]';
    const before = field(p, sel);
    await p.type(before, "231600");
    await comeBack(p);
    expect(field(p, sel)).not.toBe(before);
    expect(field(p, sel).value).toBe("231600");
    p.win.close();
  });

  it("what one operator typed is never shown to the next person signed in", async () => {
    const who = identitySeam();
    who.authorize(PERSON_B);
    const w = world();
    w.reply = async (c) => (/\/operator\//.test(c.url) && !who.isAuthorized(c.headers.Authorization) ? { status: 403, json: { code: "OPERATOR_REQUIRED" } } : undefined);
    const p = await station(w, { prepare: (win) => who.prepare(win) });
    await search(p, "HAL-K7M2Q");
    await p.type(p.$("#assocCode"), "481516");
    who.resetTo(PERSON_B);
    who.changed();
    await p.settle(150);
    await search(p, "HAL-K7M2Q");
    expect(field(p, "#assocCode").value).toBe("");
    p.win.close();
  });

  it("the closing chip reads «Cierra a las …», never «Cierra hasta …»", async () => {
    const w = readyWorld();
    w.overviews!.MOST_ELABORATE = overview([entry(1), entry(2)], { opened: true, sessionState: "IN_PROGRESS", interactionState: "OPEN", deadlineAt: "2026-11-01T05:00:00.000Z" });
    const p = await station(w);
    await p.clickSel("#tabTracking");
    const text = p.spaced('section[data-category="MOST_ELABORATE"]');
    expect(text).toMatch(/Cierra a (las \d{1,2}:\d{2} [ap]\. m\.|medianoche)/);
    expect(text).not.toContain("Cierra hasta");
    p.win.close();
  });
});

describe("the station shows a QR into the contest", () => {
  it("on request, with the registration link, without sending anything; and it closes", async () => {
    const p = await station(readyWorld());
    expect(p.$("#modalRoot svg")).toBeNull(); // not until it is asked for
    const before = p.posts().length;
    await p.clickSel("#showContestQr");
    const link = `${new URL(p.win.location.href).origin}/community-voting-round.html?c=${CONTEST}&participar=1`;
    expect(p.text("#contestQrLink")).toBe(link);
    expect(p.$("#modalRoot svg")!.innerHTML).toBe((p.win as any).RoomShare.qr(link).innerHTML);
    expect(p.$("#modalRoot svg")!.getAttribute("aria-label")).toBe("Código QR para entrar al concurso");
    await p.clickSel("#modalCancel");
    expect(p.$("#modalRoot svg")).toBeNull();
    expect(p.posts().length).toBe(before);
    p.win.close();
  });
});

describe("where the station opens", () => {
  it("on Configuración when it is opened from the administrative portal, on Estación otherwise", async () => {
    for (const [query, tab] of [["?from=admin", "config"], ["", "station"]] as const) {
      const server = opServer(readyWorld());
      const p = await loadPage({ html: PAGES.operator, query, respond: server.responder, auth: operatorAuth, local: { [STORE]: keysJson() }, prepare: (win) => camera(win) });
      await p.settle();
      const selected = Array.from(p.doc.querySelectorAll('button[data-tab][aria-selected="true"]')).map((b) => (b as HTMLElement).dataset.tab);
      expect(selected, query).toEqual([tab]);
      p.win.close();
    }
  });
});
