// An account made before the username rules is asked for a new name when it comes back. Founder, 2026-12-26: «cuando ellos
// vuelvan a entrar … vamos a tener que preguntarles que pongan su username o displayname para que se acomoden a la nueva
// regla». It is asked on calm pages only, can be put off, and nothing is ever locked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "./helpers/authBrowser";

// Only the database is made up: the window below talks to the real routes of the app.
const db = vi.hoisted(() => ({
  rows: {} as Record<string, any>, // gaming_members, by signed-in user
  profiles: {} as Record<string, any>, // the preferences row, by signed-in user
  saved: [] as any[],
  failure: null as null | { code: string; message: string },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async (token: string) => ({ data: { user: { id: token.replace("synthetic-", "auth-") } }, error: null }) },
    from: () => ({ select: () => {
      // The filters the app uses on gaming_members, applied to the made-up rows.
      const filters: Array<(row: any) => boolean> = [];
      const found = () => Object.values(db.rows).filter((row) => filters.every((keep) => keep(row)));
      const query = {
        eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query; },
        is: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query; },
        neq: (column: string, value: unknown) => { filters.push((row) => row[column] !== value); return query; },
        maybeSingle: async () => ({ data: found()[0] ?? null, error: null }),
        then: (resolve: (answer: unknown) => unknown) => resolve({ data: found(), error: null }),
      };
      return query;
    } }),
    rpc: async (name: string, args: any) => {
      const id = args.p_auth_user_id;
      if (name.startsWith("update_")) {
        db.saved.push(args);
        if (db.failure) return { data: null, error: db.failure };
        db.rows[id].display_name = args.p_display_name;
        db.profiles[id].revision += 1;
      }
      return { data: [{ display_name: db.rows[id].display_name, ...db.profiles[id] }], error: null };
    },
  }),
}));
import { GET as getMember } from "@/app/api/gaming/member/route";
import { GET as getProfile, PATCH as saveProfile } from "@/app/api/gaming/member/profile/route";
import { displayNameKey } from "@/lib/gaming/displayName";

const FILLED = { phone: "+50499999999", favorite_teams: ["Olimpia"], favorite_foods: ["pizza"], other_food: null, favorite_food: "pizza", sex: "female",
  birth_date: "1990-02-03", music_genres: ["rock"], game_categories: ["trivia"], favorite_games: "Trivia", revision: 4, order_saved: true };
// What the database answers for an account that never filled in anything.
const EMPTY = { phone: null, favorite_teams: [], favorite_foods: [], other_food: null, favorite_food: null, sex: null, birth_date: null,
  music_genres: [], game_categories: [], favorite_games: null, revision: 0, order_saved: false };
const account = (id: string, displayName: string, key: string | null) =>
  ({ gaming_member_id: `gm-${id}`, auth_user_id: `auth-${id}`, display_name: displayName, display_name_key: key, created_at: "2026-12-01T00:00:00Z" });
// A repeated account has no key of its own: the one that had the name first holds it.
function reset(name: string, key: string | null = displayNameKey(name), profile: object = FILLED, held = true) {
  db.rows = { "auth-A": account("A", name, key), "auth-B": account("B", "beto", "beto"),
    ...(key === null && held ? { "auth-H": account("H", name.toUpperCase(), displayNameKey(name)) } : {}) };
  db.profiles = { "auth-A": structuredClone(profile), "auth-B": structuredClone(FILLED) };
  db.saved = [];
  db.failure = null;
  vi.stubEnv("SUPABASE_URL", "https://synthetic.invalid");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic");
}
const request = (url: string, init: any) => new Request(`https://gaming.example.test${url}`,
  { method: init.method || "GET", headers: { ...init.headers }, body: init.body });

const source = readFileSync("public/urbanoAuth.js", "utf8");
const language = readFileSync("public/urbanoI18n.js", "utf8");
const close: Array<() => void> = [];
afterEach(() => { close.splice(0).forEach((f) => f()); vi.unstubAllEnvs(); });
const tick = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); };

describe("GET /api/gaming/member says when the username has to change", () => {
  const read = async (displayName: string, key?: string | null, held = true) => {
    reset(displayName, key, FILLED, held);
    const response = await getMember(request("/api/gaming/member", { headers: { authorization: "Bearer synthetic-A" } }));
    return (await response.json()).gamingMember;
  };

  it("is private and never cached, signed in or not", async () => {
    reset("juanp");
    for (const headers of [{ authorization: "Bearer synthetic-A" }, {}]) {
      const response = await getMember(request("/api/gaming/member", { headers }));
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it.each(["Juan Pérez", "Muñoz", "yo", "a..b"])("asks «%s» for another: it breaks the rule", async (name) => {
    expect((await read(name)).usernameRequired).toBe("RULE");
  });

  it.each(["admin", "soporte"])("tells «%s» apart: a reserved name, well written", async (name) => {
    expect((await read(name)).usernameRequired).toBe("NOT_ALLOWED");
  });

  it.each(["carlos", "José"])("asks an older account that shares its name (%s) with one that had it first", async (name) => {
    const member = await read(name, null);
    expect(member.usernameRequired).toBe("REPEATED");
    expect(member.repeatedNameKey).toBe(displayNameKey(name));
    expect(member).not.toHaveProperty("holdsNoNameKey");
  });

  it("keeps asking while another old repeat has the name, even with the account that held it gone", async () => {
    reset("José", null, FILLED, false);
    db.rows["auth-C"] = account("C", "JOSE", null);
    const asked = async () => (await (await getMember(request("/api/gaming/member", { headers: { authorization: "Bearer synthetic-A" } }))).json()).gamingMember.usernameRequired;
    expect(await asked()).toBe("REPEATED");
    db.rows["auth-C"].display_name = "josefina";
    expect(await asked()).toBe("RULE");
  });

  it("stops asking once nobody else holds the name (the other account was renamed or removed)", async () => {
    expect(await read("carlos", null, false)).not.toHaveProperty("usernameRequired");
    expect((await read("José", null, false)).usernameRequired).toBe("RULE");
  });

  it("says nothing about a name that follows the rules", async () => {
    const member = await read("juan.perez_10");
    expect(member).not.toHaveProperty("usernameRequired");
    expect(member).not.toHaveProperty("holdsNoNameKey");
  });
});

type Options = { path?: string; name?: string; repeated?: boolean; profile?: object; loginOnly?: boolean; signedIn?: boolean; later?: string; homeEscape?: boolean };

function harness(options: Options = {}) {
  const { path = "/", name = "Juan Pérez", repeated = false, profile = FILLED, loginOnly = false, signedIn = true, later, homeEscape = false } = options;
  reset(name, repeated ? null : displayNameKey(name), profile);
  const reloads: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) => { if (/navigation/.test(error.message)) reloads.push(error.message); });
  const dom = new JSDOM('<header><button id="enter">Enter</button><span id="status"></span></header>',
    { url: `https://gaming.example.test${path}`, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole });
  close.push(() => dom.window.close());
  const w = dom.window as any;
  const session = (id: string) => ({ access_token: `synthetic-${id}`, user: { id: `auth-${id}`, email: `${id.toLowerCase()}@example.test` } });
  let current = signedIn ? session("A") : null;
  const listeners: Array<(event: string, s: any) => void> = [];
  const change = (id: string | null, event = "SIGNED_IN") => { current = id ? session(id) : null; listeners.forEach((f) => f(event, current)); };
  const state = { offline: false };
  w.supabase = { createClient: () => ({ auth: {
    // Like the real client, a new listener is told about the session that is already there.
    onAuthStateChange: (f: any) => { listeners.push(f); w.setTimeout(() => f("INITIAL_SESSION", current), 0); return { data: { subscription: { unsubscribe() {} } } }; },
    getSession: async () => ({ data: { session: current }, error: null }),
    signInWithPassword: async () => { change("A"); return { data: { session: current }, error: null }; },
    signInWithOtp: async () => ({ data: {}, error: null }),
    verifyOtp: async () => { change("A"); return { data: { session: current }, error: null }; },
    signOut: async () => { change(null, "SIGNED_OUT"); return { error: null }; },
  } }) };
  w.fetch = async (url: string, init: any = {}) => {
    if (url === "/api/gaming/config") return { ok: true, json: async () => ({ supabaseUrl: "http://127.0.0.1:1", supabaseAnonKey: "synthetic-anon" }) };
    if (url === "/api/gaming/auth-methods") return { ok: true, json: async () => ({ email: true, phone: false }) };
    if (url === "/api/gaming/member") return state.offline ? { ok: false, status: 503, json: async () => ({}) } : getMember(request(url, init));
    if (url === "/api/gaming/member/profile") return (init.method === "PATCH" ? saveProfile : getProfile)(request(url, init));
    throw Error("Unexpected network: " + url);
  };
  if (later) w.sessionStorage.setItem("urbanoUsernameLater", later);
  w.eval(language); w.UrbanoI18n.setLang("es"); w.eval(source + "\nwindow.testAuth=UrbanoAuth;");
  const doc = w.document;
  // The Home's own Escape handler presses the window's button, and it is registered before the window's.
  if (homeEscape) doc.addEventListener("keydown", (event: any) => { if (event.key === "Escape") doc.querySelector("[data-welcome-continue]")?.click(); });
  w.testAuth.attachSignInButton(doc.getElementById("enter"), doc.getElementById("status"), loginOnly ? { accountEntry: "login-only" } : undefined);
  const q = (selector: string) => doc.querySelector(selector) as any;
  const panel = () => q("[data-urbano-signin-panel]");
  const asking = () => panel().style.display !== "none" && !!q("[data-username]");
  const type = (selector: string, value: string) => { q(selector).value = value; q(selector).dispatchEvent(new w.Event("input", { bubbles: true })); };
  const click = async (selector: string) => { expect(q(selector), selector).not.toBeNull(); q(selector).click(); await tick(); };
  const save = async (value: string) => { type("[data-username]", value); await click("[data-username-save]"); };
  return { w, doc, q, panel, asking, type, click, save, change, state, reloads };
}

describe("the window asks for the new username", () => {
  it("opens by itself on the Home, says which name has to change and proposes one", async () => {
    const t = harness(); await tick();
    expect(t.asking()).toBe(true);
    expect(t.panel().textContent).toContain("Elegí tu nombre de usuario");
    expect(t.panel().textContent).toContain("«Juan Pérez»");
    // What can be used is said first, then what cannot.
    expect(t.panel().textContent).toContain("Ahora cada nombre de usuario es único. Podés usar letras, números, punto (.) y guion bajo (_), de 3 a 30 en total; no se permiten espacios, tildes, ñ, ü ni otros símbolos. El tuyo, «Juan Pérez», hay que cambiarlo.");
    expect(t.q("[data-username]").value).toBe("Juan.Perez");
    // The Home closes a window that is still asking someone who is signed in, unless it carries this mark.
    expect(t.q("[data-username-save]").hasAttribute("data-signup-step")).toBe(true);
    expect(t.q("[data-signup-skip]").textContent).toBe("Ahora no");
  });

  it("says a reserved name is not allowed, instead of speaking of spaces and accents", async () => {
    const t = harness({ name: "admin" }); await tick();
    expect(t.panel().textContent).toContain("Tu nombre de usuario, «admin», no está permitido. Elegí otro.");
    expect(t.panel().textContent).not.toContain("hay que cambiarlo");
    expect(t.q("[data-username]").value).toBe("");
    await t.save("juanp");
    expect(db.rows["auth-A"].display_name).toBe("juanp");
  });

  it("saves only the name: everything else goes back exactly as it was read", async () => {
    const t = harness(); await tick();
    await t.save("juanp");
    expect(db.saved).toEqual([{ p_auth_user_id: "auth-A", p_display_name: "juanp", p_phone: FILLED.phone, p_favorite_teams: FILLED.favorite_teams,
      p_favorite_foods: FILLED.favorite_foods, p_other_food: null, p_order_confirmed: false, p_sex: FILLED.sex, p_birth_date: FILLED.birth_date,
      p_music_genres: FILLED.music_genres, p_game_categories: FILLED.game_categories, p_favorite_games: FILLED.favorite_games, p_revision: 4 }]);
    expect(t.panel().style.display).toBe("none");
    expect(t.doc.getElementById("enter").textContent).toContain("juanp");
    expect(t.reloads).toHaveLength(1);
    expect(t.w.sessionStorage.getItem("urbanoUsernameLater")).toBeNull();
  });

  it("works for an account that never filled in anything else", async () => {
    const t = harness({ profile: EMPTY }); await tick();
    await t.save("juanp");
    expect(db.saved).toEqual([{ p_auth_user_id: "auth-A", p_display_name: "juanp", p_phone: null, p_favorite_teams: [], p_favorite_foods: [],
      p_other_food: null, p_order_confirmed: false, p_sex: null, p_birth_date: null, p_music_genres: [], p_game_categories: [], p_favorite_games: null, p_revision: 0 }]);
    expect(t.panel().style.display).toBe("none");
  });

  it("does not send the name the person already has", async () => {
    const t = harness(); await tick();
    await t.save("Juan Pérez");
    expect(db.saved).toEqual([]);
    expect(t.q("[data-msg]").textContent).toBe("Ese nombre ya no se puede usar. Escribí uno distinto.");
  });

  it.each([["carlos", "CARLOS"], ["José", "jose"]])("does not propose or send a repeated name (%s) written another way", async (name, again) => {
    const t = harness({ name, repeated: true }); await tick();
    expect(t.q("[data-username]").value).toBe("");
    await t.save(again);
    expect(db.saved).toEqual([]);
    await t.save("carlos2");
    expect(db.saved.map((args) => args.p_display_name)).toEqual(["carlos2"]);
  });

  it.each([
    ["juanp", { code: "23505", message: "DISPLAY_NAME_TAKEN" }, "Ese nombre de usuario ya está en uso. Probá con otro."],
    ["juan perez", null, "Podés usar letras, números, punto (.) y guion bajo (_), de 3 a 30 en total. No se permiten espacios, tildes, ñ, ü ni otros símbolos. El punto no va al inicio, al final ni dos seguidos."],
    ["admin", null, "Ese nombre de usuario no está permitido. Probá con otro."],
    ["juanp", { code: "XX000", message: "PRIVATE SERVER DETAIL" }, "No pudimos guardar tu nombre. Probá de nuevo."],
  ])("stays open and says why when the server refuses «%s»", async (typed, failure, message) => {
    const t = harness(); await tick();
    db.failure = failure;
    await t.save(typed);
    expect(t.asking()).toBe(true);
    expect(t.q("[data-msg]").textContent).toBe(message);
    expect(t.panel().textContent).not.toContain("PRIVATE SERVER DETAIL");
    expect(t.q("[data-username-save]").disabled).toBe(false);
    expect(db.rows["auth-A"].display_name).toBe("Juan Pérez");
    expect(t.reloads).toHaveLength(0);
  });

  it("is not put away by a tap outside: the window opened by itself", async () => {
    const t = harness(); await tick();
    await t.click("[data-urbano-signin-backdrop]");
    await t.click("header");
    expect(t.asking()).toBe(true);
    expect(t.w.sessionStorage.getItem("urbanoUsernameLater")).toBeNull();
  });

  it("goes away when the person signs out somewhere else", async () => {
    const t = harness(); await tick();
    t.change(null, "SIGNED_OUT"); await tick();
    expect(t.panel().style.display).toBe("none");
    expect(t.w.sessionStorage.getItem("urbanoUsernameLater")).toBeNull();
  });

  it.each(["[data-signup-skip]", "[data-close]"])("can be put off (%s), and is then left alone for that tab", async (control) => {
    const t = harness(); await tick();
    await t.click(control);
    expect(t.panel().style.display).toBe("none");
    expect(t.w.sessionStorage.getItem("urbanoUsernameLater")).toBe("gm-A");
    expect(db.saved).toEqual([]);
    const again = harness({ later: "gm-A" }); await tick();
    expect(again.asking()).toBe(false);
    const someoneElse = harness({ later: "gm-Z" }); await tick();
    expect(someoneElse.asking()).toBe(true);
  });

  it.each(["/index.html", "/profile.html", "/rewards.html", "/tickets.html", "/leaderboards.html"])("asks on %s", async (path) => {
    const t = harness({ path }); await tick();
    expect(t.asking()).toBe(true);
  });

  it.each(["/sala.html", "/participant.html", "/host.html", "/level33.html", "/trivia.html", "/soccer-predictions.html"])("never pops up over %s", async (path) => {
    const t = harness({ path }); await tick();
    expect(t.asking()).toBe(false);
  });

  it("asks nothing of a name that is fine, nor in a portal that only logs in", async () => {
    const fine = harness({ name: "juanp" }); await tick();
    expect(fine.asking()).toBe(false);
    const portal = harness({ loginOnly: true }); await tick();
    expect(portal.asking()).toBe(false);
  });

  it("asks right after logging in", async () => {
    const t = harness({ signedIn: false }); await tick();
    expect(t.asking()).toBe(false);
    await t.click("#enter");
    t.type("[data-contact]", "a@example.test"); t.type("[data-password]", "synthetic-password-12");
    await t.click("[data-password-submit]");
    expect(t.asking()).toBe(true);
  });

  it("keeps what was typed when the same session is announced again after logging in", async () => {
    const t = harness({ signedIn: false }); await tick();
    await t.click("#enter");
    t.type("[data-contact]", "a@example.test"); t.type("[data-password]", "synthetic-password-12");
    await t.click("[data-password-submit]");
    t.type("[data-username]", "half");
    t.change("A", "TOKEN_REFRESHED"); await tick();
    expect(t.asking()).toBe(true);
    expect(t.q("[data-username]").value).toBe("half");
  });

  it("comes back after a connection failure, which is not the person putting it off", async () => {
    const t = harness(); await tick();
    t.state.offline = true; t.change("A"); await tick();
    expect(t.asking()).toBe(false);
    expect(t.w.sessionStorage.getItem("urbanoUsernameLater")).toBeNull();
    t.state.offline = false; t.change("A"); await tick();
    expect(t.asking()).toBe(true);
  });

  it("keeps what was typed when the language changes", async () => {
    const t = harness(); await tick();
    t.type("[data-username]", "half");
    t.w.UrbanoI18n.setLang("en"); await tick();
    expect(t.panel().textContent).toContain("Choose your username");
    expect(t.q("[data-username]").value).toBe("half");
  });

  it("does not save over a name changed meanwhile in another tab or device", async () => {
    const t = harness(); await tick();
    db.rows["auth-A"].display_name = "juanp";
    await t.save("Juan.Perez");
    expect(db.saved).toEqual([]);
    expect(db.rows["auth-A"].display_name).toBe("juanp");
    expect(t.panel().style.display).toBe("none");
    expect(t.reloads).toHaveLength(1);
  });

  it("stops asking when the name is changed from the profile page", async () => {
    const t = harness({ later: "gm-A", path: "/profile.html" }); await tick();
    expect((await t.w.testAuth.getState()).usernameRequired).toBe("RULE");
    const p = (await t.w.testAuth.profilePreferences("GET", null, "gm-A")).profile;
    const saved = await t.w.testAuth.profilePreferences("PATCH", { displayName: "juanp", phone: p.phone, sex: p.sex, birthDate: p.birthDate,
      favoriteTeams: p.favoriteTeams, favoriteFoods: p.favoriteFoods, otherFood: p.otherFood, orderConfirmed: false, musicGenres: p.musicGenres,
      gameCategories: p.gameCategories, favoriteGames: p.favoriteGames, revision: p.revision }, "gm-A");
    expect(saved.ok).toBe(true);
    expect(await t.w.testAuth.getState()).not.toHaveProperty("usernameRequired");
  });

  it.each([false, true])("asks after «welcome back», when an e-mailed code finds the older account (Escape on the Home: %s)", async (homeEscape) => {
    const t = harness({ signedIn: false, homeEscape }); await tick();
    await t.click("#enter");
    await t.click("[data-switch-mode]");
    t.type("[data-contact]", "a@example.test");
    await t.click("[data-send]");
    t.type("[data-code]", "123456");
    await t.click("[data-verify]");
    expect(t.q("[data-welcome-continue]")).not.toBeNull();
    expect(t.q("[data-username]")).toBeNull();
    if (homeEscape) { t.doc.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await tick(); }
    else await t.click("[data-welcome-continue]");
    expect(t.asking()).toBe(true);
    expect(t.w.sessionStorage.getItem("urbanoUsernameLater")).toBeNull();
  });

  it("drops the question when another person takes the session", async () => {
    const t = harness(); await tick();
    t.change("B"); await tick();
    expect(t.asking()).toBe(false);
    expect(t.panel().textContent).not.toContain("Juan Pérez");
    expect(t.w.sessionStorage.getItem("urbanoUsernameLater")).toBeNull();
    expect(db.saved).toEqual([]);
  });
});
