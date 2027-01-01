import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Account screens after the screen audit of 2026-12-30: the sign-in window of the administration pages in Spanish, the verify-e-mail and
 * Trivia organizer pages in the shared frame and in both languages, sign-up from Rewards, and the wording of My profile. The real files
 * run in jsdom against stand-ins: no network, no database, synthetic values only.
 */
const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const open: Array<() => void> = [];
afterEach(() => { open.splice(0).forEach((close) => close()); });
const flush = async (n = 15) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };

function windowFor(html: string, url: string) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
  open.push(() => dom.window.close());
  return dom.window as unknown as Window & Record<string, any>;
}

describe("the log-in-only window of the administration pages", () => {
  async function portal(options: { language: boolean }) {
    const win = windowFor(`<!doctype html><html${options.language ? ' lang="es"' : ""}><body><header><button id="btn-signin"></button><span id="status"></span></header></body></html>`, "http://localhost/admin.html");
    win.supabase = { createClient: () => ({ auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), getSession: async () => ({ data: { session: null } }) } }) };
    win.fetch = (async (url: string) => String(url) === "/api/gaming/config"
      ? { ok: true, status: 200, json: async () => ({ supabaseUrl: "http://stack.local", supabaseAnonKey: "anon-key" }) }
      : { ok: true, status: 200, json: async () => ({ email: true, phone: false }) }) as unknown as typeof fetch;
    if (options.language) win.eval(read("urbanoI18n.js"));
    win.eval(`${read("urbanoAuth.js")}\nwindow.UrbanoAuth = UrbanoAuth;`);
    const header = win.document.getElementById("btn-signin") as HTMLButtonElement;
    win.UrbanoAuth.attachSignInButton(header, win.document.getElementById("status"), { accountEntry: "login-only" });
    await flush(30);
    header.click();
    await flush();
    const panel = win.document.querySelector("[data-urbano-signin-panel]") as HTMLElement;
    const words = () => ({
      header: header.textContent,
      panel: panel.getAttribute("aria-label"),
      title: panel.querySelector(".us-title")!.textContent,
      email: panel.querySelector("[data-contact]")!.getAttribute("aria-label"),
      password: panel.querySelector("[data-password]")!.getAttribute("aria-label"),
      eye: panel.querySelector("[data-reveal]")!.getAttribute("aria-label"),
      recovery: panel.querySelector('a[href="/password.html"]')!.textContent,
      submit: panel.querySelector("[data-password-submit]")!.textContent,
      close: panel.querySelector("[data-close]")!.getAttribute("aria-label"),
    });
    return { win, panel, words };
  }
  const spanish = { header: "Iniciar sesión", panel: "Iniciar sesión", title: "Iniciar sesión", email: "Correo electrónico", password: "Contraseña", eye: "Mostrar contraseña",
    recovery: "Establecer o recuperar mi contraseña", submit: "Iniciar sesión", close: "Cerrar" };
  const english = { header: "Sign in", panel: "Sign in", title: "Sign in", email: "Email address", password: "Password", eye: "Show password",
    recovery: "Set or recover my password", submit: "Sign in", close: "Close" };

  it("speaks Spanish where the language module is loaded, and follows a change of language", async () => {
    const p = await portal({ language: true });
    expect(p.words()).toMatchObject(spanish);
    expect(p.panel.textContent).toContain("Entrá con tu correo y tu contraseña.");
    expect(p.panel.textContent).not.toMatch(/Sign in|Email address|Set or recover/);
    p.win.UrbanoI18n.setLang("en");
    await flush();
    expect(p.words()).toMatchObject(english);
  });

  it("keeps its own English where a page does not load the module", async () => {
    const p = await portal({ language: false });
    expect(p.words()).toMatchObject(english);
  });
});

describe("the verify-e-mail page", () => {
  type Profile = { status: string; email?: string; emailVerified?: boolean };
  async function page(profile: Profile) {
    const win = windowFor(read("verificar-correo.html"), "http://localhost/verificar-correo.html");
    const attached: Array<{ button: string; link: string | undefined }> = [];
    const opened: unknown[] = [];
    win.UrbanoAuth = {
      attachSignInButton: (button: HTMLElement, _status: HTMLElement, options?: { accountLink?: HTMLElement }) => attached.push({ button: button.id, link: options?.accountLink?.id }),
      openSignIn: (options?: unknown) => { opened.push(options); return true; },
      getProfile: async () => profile, onIdentityReset() {}, onIdentityChange() {},
    };
    win.eval(read("urbanoI18n.js"));
    win.eval(read("verifyEmail.js"));
    await flush();
    const $ = (id: string) => win.document.getElementById(id) as HTMLElement;
    return { win, $, attached, opened };
  }

  it("gives the header the account, and offers its own button only while nobody is signed in", async () => {
    const signedIn = await page({ status: "authenticated", email: "new@example.com", emailVerified: false });
    expect(signedIn.attached).toEqual([{ button: "btn-signin", link: "account-link" }]); // signed in, the header shows a link: no dead greeting
    expect(signedIn.$("signin").hidden).toBe(true);
    expect(signedIn.$("verification").textContent).toContain("Enviar código");

    const guest = await page({ status: "unauthenticated" });
    expect(guest.$("signin").hidden).toBe(false);
    expect(guest.$("result").textContent).toBe("Iniciá sesión con la cuenta que querés verificar.");
    guest.$("signin").click();
    expect(guest.opened).toHaveLength(1);
  });

  it("is written in the chosen language, without losing what was typed", async () => {
    const p = await page({ status: "authenticated", email: "new@example.com", emailVerified: false });
    const code = p.$("verification").querySelector("input")!;
    code.value = "123456";
    p.win.UrbanoI18n.setLang("en");
    expect(p.win.document.title).toBe("Verify email — URBANO Gaming");
    expect(p.win.document.querySelector("h1")!.textContent).toBe("Verify my email");
    expect(p.$("verification").textContent).toContain("Send code");
    expect(p.$("verification").textContent).toContain("new@example.com");
    expect(p.$("verification").querySelector("input")!.value).toBe("123456");
    p.win.UrbanoI18n.setLang("es");
    expect(p.win.document.querySelector("h1")!.textContent).toBe("Verificar mi correo");
    expect(p.$("verification").textContent).toContain("Enviar código");
  });
});

describe("the Trivia organizer page", () => {
  async function page(account: { state: string; organizer?: object; requests?: object[] }) {
    const win = windowFor(read("trivia-organizar.html"), "http://localhost/trivia-organizar.html");
    const opened: unknown[] = [];
    win.UrbanoAuth = {
      attachSignInButton() {}, openSignIn: () => { opened.push(true); return true; }, getState: async () => ({ status: account.state }),
      getAccessToken: async () => "synthetic", onIdentityReset() {}, onIdentityChange() {},
    };
    win.fetch = (async (url: string) => String(url).endsWith("/review")
      ? (account.requests ? { ok: true, json: async () => ({ requests: account.requests }) } : { ok: false, json: async () => ({}) })
      : { ok: true, json: async () => account.organizer ?? {} }) as unknown as typeof fetch;
    win.eval(read("urbanoI18n.js"));
    win.eval(read("triviaOrganizer.js"));
    await flush();
    const $ = (id: string) => win.document.getElementById(id) as HTMLElement;
    return { win, $, opened };
  }

  it("asks a guest to sign in, in both languages", async () => {
    const p = await page({ state: "unauthenticated" });
    expect(p.$("signin").hidden).toBe(false);
    expect(p.$("content").textContent).toBe("Iniciá sesión o creá tu cuenta para solicitar acceso.");
    p.$("signin").click();
    expect(p.opened).toHaveLength(1);
    p.win.UrbanoI18n.setLang("en");
    expect(p.$("content").textContent).toBe("Log in or create your account to request access.");
    expect(p.win.document.title).toBe("Host a Trivia Night — URBANO Gaming");
  });

  it("shows the request form to someone signed in, with no second sign-in button", async () => {
    const p = await page({ state: "authenticated" });
    expect(p.$("signin").hidden).toBe(true);
    expect(p.$("content").querySelector("form button")!.textContent).toBe("Enviar solicitud");
    expect(p.$("content").querySelector("form button")!.className).toBe("btn-primary");
    expect(p.$("review").hidden).toBe(true);
    p.win.UrbanoI18n.setLang("en");
    expect(p.$("content").textContent).toContain("Name of the venue or event");
  });

  it("writes the names people typed as text, never as markup", async () => {
    const p = await page({ state: "authenticated", organizer: { requestState: "PENDING" },
      requests: [{ request_id: "r1", venue_name: "<img src=x>", applicant_name: "<b>Ana</b>", applicant_email: "ana@example.com", state: "PENDING" }] });
    p.$("load-review").click();
    await flush();
    expect(p.$("requests").querySelector("img, b")).toBeNull();
    expect(p.$("requests").querySelector("h3")!.textContent).toBe("<img src=x>");
    expect(p.$("requests").textContent).toContain("Pendiente");
  });
});

describe("both pages", () => {
  it.each(["verificar-correo.html", "trivia-organizar.html"])("%s wears the shared frame and names itself like the rest", (file) => {
    const doc = windowFor(read(file), "http://localhost/" + file).document;
    expect(doc.title).toMatch(/ — URBANO Gaming$/);
    expect(doc.querySelector('link[rel="stylesheet"][href="/experience.css"]')).not.toBeNull();
    expect(doc.querySelector(".shell-header #btn-signin")).not.toBeNull();
    expect(doc.querySelector(".shell-header #account-link")).not.toBeNull();
    expect(doc.querySelector(".shell-header .lang-switch")).not.toBeNull();
    // every button the page itself offers carries one of the shared button styles (no bare grey button)
    for (const button of Array.from(doc.querySelectorAll("main button"))) expect(button.className, button.id).toMatch(/^btn-(primary|secondary)$/);
  });
});

describe("Rewards: creating an account from a badge", () => {
  async function gallery(status: string) {
    const win = windowFor('<!doctype html><button id="btn-signin"></button><div id="achievements"></div>', "http://localhost/rewards.html");
    win.HTMLDialogElement.prototype.showModal = function (this: HTMLElement) { this.setAttribute("open", ""); };
    win.HTMLDialogElement.prototype.close = function (this: HTMLElement) { this.removeAttribute("open"); };
    const asked: unknown[] = [];
    let headerPresses = 0;
    win.document.getElementById("btn-signin")!.addEventListener("click", () => { headerPresses += 1; });
    win.UrbanoAuth = { getState: async () => ({ status }), openSignIn: (options: unknown) => { asked.push(options); return true; }, onIdentityReset() {}, onIdentityChange() {} };
    win.eval(read("rewardsAchievements.js"));
    await flush();
    (win.document.querySelector(".achievement-tile") as HTMLButtonElement).click();
    (win.document.querySelector("dialog .btn-primary") as HTMLButtonElement).click();
    return { asked, headerPresses: () => headerPresses };
  }

  it("opens a guest's window on the sign-up screen", async () => {
    const p = await gallery("unauthenticated");
    expect(p.asked).toEqual([{ mode: "register" }]);
    expect(p.headerPresses()).toBe(0);
  });

  it("leaves an unfinished account to the header button, which asks to finish it", async () => {
    const p = await gallery("profile_incomplete");
    expect(p.asked).toEqual([]);
    expect(p.headerPresses()).toBe(1);
  });
});

describe("My profile wording", () => {
  async function editor() {
    const win = windowFor('<body><details open><summary>Mi perfil</summary><div id="host"></div></details></body>', "http://localhost/profile.html");
    const profile = { displayName: "Synthetic", phone: null, sex: null, birthDate: null, favoriteTeams: [], favoriteFoods: [], musicGenres: [], gameCategories: [], favoriteGames: null, revision: 0 };
    let lang = "es";
    const listeners: Array<() => void> = [];
    win.UrbanoI18n = { getLang: () => lang, locale: () => "es-HN", t: (key: string) => key, onChange: (fn: () => void) => { listeners.push(fn); return () => {}; } };
    win.UrbanoAuth = { profilePreferences: async () => ({ ok: true, profile }), profilePhoto: async () => ({ ok: false, status: 404 }) };
    win.eval(read("profileEditor.js"));
    win.UrbanoProfileEditor.mount(win.document.getElementById("host"), { gamingMemberId: "synthetic-member" });
    await flush();
    const english = () => { lang = "en"; listeners.forEach((fn) => fn()); };
    return { doc: win.document, english };
  }
  const values = (doc: Document) => Array.from(doc.querySelectorAll(".profile-data-value")).map((cell) => cell.textContent);

  it("does not call optional what sign-up requires, and does not offer what does not exist", async () => {
    const { doc } = await editor();
    const text = doc.body.textContent!;
    expect(doc.querySelector(".profile-form-hint")!.textContent).not.toMatch(/fecha de nacimiento|género|datos adicionales/i);
    expect(text).toContain("Te enviaremos un código a tu correo para cambiarla.");
    expect(text).not.toContain("Verificá tu correo para cambiarla");
    expect(text).not.toMatch(/avatares disponibles|Sin opciones|Avatar de juegos/);
  });

  it("says that an empty value is empty, in both languages, without inviting a tap that does nothing", async () => {
    const p = await editor();
    expect(values(p.doc)).toEqual(["Sin agregar", "Sin respuesta", "Sin agregar", "Sin agregar"]);
    p.english();
    expect(values(p.doc)).toEqual(["Not added", "No answer", "Not added", "Not added"]);
    expect(p.doc.body.textContent).toContain("We will email you a code to change it.");
  });
});
