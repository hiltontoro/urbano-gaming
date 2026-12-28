/** Opening a room or a table needs a signed-in account: the two creation routes, the server's refusal and the host screen. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { signedInHost } from "@/lib/gaming/hostSignIn";

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const verifier = { verifyAccessToken: async (token: string) => (token === "good" ? { authUserId: "u1" } : null) };
const call = (authorization?: string) =>
  signedInHost(new Request("https://gaming.example/api/sessions", { method: "POST", headers: authorization ? { authorization } : {} }), "https://db.example", "key", verifier);

describe("host sign-in", () => {
  it("lets a verified account through and refuses everyone else with 401", async () => {
    expect(await call("Bearer good")).toEqual({ authUserId: "u1" });
    for (const header of [undefined, "good", "Bearer bad"]) {
      const { refusal } = await call(header);
      expect(refusal?.status).toBe(401);
      expect(await refusal?.json()).toMatchObject({ code: "SIGN_IN_REQUIRED" });
    }
  });

  it("both creation routes ask before creating anything", () => {
    for (const [file, create] of [["app/api/sessions/route.ts", "createSession(repo)"], ["app/api/gaming/poker/tables/route.ts", "createTable(repo, config)"]]) {
      const source = read(file);
      expect(source.indexOf("if (host.refusal) return host.refusal;")).toBeGreaterThan(-1);
      expect(source.indexOf("if (host.refusal) return host.refusal;")).toBeLessThan(source.indexOf(create));
    }
  });

  it("the host screen sends the account token on both and offers to sign in", () => {
    const html = read("public/host.html");
    expect(html).toMatch(/postJson\("\/api\/sessions", \{ experience: config\.capabilities\.includes\("TRIVIA"\) \? "TRIVIA" : "OTHER" \}, await hostAccessToken\(\)\)/);
    expect(html).toMatch(/postJson\("\/api\/gaming\/poker\/tables", \{.+\}, await hostAccessToken\(\)\)/); // whatever the body holds, the account token goes with it
    expect(html).toContain('id="btn-host-signin"');
    expect(html).toContain('<script src="/urbanoAuth.js"></script>');
  });

  it("a signed-out visitor is told to sign in instead of being offered 'Create'; signing in brings the button back", async () => {
    expect(read("public/urbanoAuth.js")).toContain('return { status: "unauthenticated" };'); // the shared client's own word
    for (const [status, signedOut] of [["unauthenticated", true], ["authenticated", false], ["profile_incomplete", false], ["error", false]] as const) {
      let changed: (state: { status: string }) => void = () => {};
      const dom = new JSDOM(read("public/host.html"), {
        url: "http://localhost/host.html?experience=poker", runScripts: "dangerously", virtualConsole: new VirtualConsole(),
        beforeParse(window: any) {
          window.fetch = async () => ({ status: 404, json: async () => ({}) });
          window.eval(read("public/sessionSync.js"));
          window.UrbanoAuth = { attachSignInButton() {}, onIdentityChange: async (f: typeof changed) => { changed = f; }, getState: async () => ({ status }), getAccessToken: async () => null };
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const note = dom.window.document.getElementById("host-signin-note")!;
      const create = dom.window.document.getElementById("btn-create-runtime")!;
      expect(note.hidden, status).toBe(!signedOut);
      expect(create.style.display === "none", status).toBe(signedOut);
      changed({ status: "authenticated" });
      expect(note.hidden, status).toBe(true);
      expect(create.style.display, status).toBe("");
      dom.window.close();
    }
  });

  it("signed in, the host page does not repeat who they are above the Create button; signed out, an unfinished profile or an error, the sign-in control stays", async () => {
    const html = read("public/host.html");
    // the box holds what the page hands to the shared control, and so what that control draws beside the button
    const box = /<div id="host-signin-box">([\s\S]*?)<\/div>/.exec(html);
    expect(box?.[1]).toContain('id="btn-host-signin"');
    expect(box?.[1]).toContain('id="host-account"');
    expect(html).toMatch(/attachSignInButton\(\s*document\.getElementById\("btn-host-signin"\),[\s\S]*?accountLink:\s*document\.getElementById\("host-account"\)/);
    // the shared control puts "Sign out" right after the button (so inside the box) and never touches the box itself
    const auth = read("public/urbanoAuth.js");
    expect(auth).toContain('buttonEl.insertAdjacentElement("afterend", signOutLink);');
    expect(auth).not.toContain("host-signin-box");

    for (const [status, boxHidden] of [["unauthenticated", false], ["authenticated", true], ["profile_incomplete", false], ["error", false]] as const) {
      let changed: (state: { status: string }) => void = () => {};
      let reset: () => void = () => {};
      const dom = new JSDOM(html, {
        url: "http://localhost/host.html?experience=poker", runScripts: "dangerously", virtualConsole: new VirtualConsole(),
        beforeParse(window: any) {
          window.fetch = async () => ({ status: 404, json: async () => ({}) });
          window.eval(read("public/sessionSync.js"));
          window.UrbanoAuth = {
            attachSignInButton() {}, onIdentityChange: async (f: typeof changed) => { changed = f; }, onIdentityReset: async (f: typeof reset) => { reset = f; },
            getState: async () => ({ status }), getAccessToken: async () => null,
          };
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const doc = dom.window.document;
      const boxEl = doc.getElementById("host-signin-box") as HTMLElement;
      expect(boxEl.hidden, status).toBe(boxHidden);
      // a sign-out, or somebody else: the gate is back at once
      if (boxHidden) {
        reset();
        expect(boxEl.hidden, `${status}, after a reset`).toBe(false);
      }
      changed({ status: "authenticated" });
      expect(boxEl.hidden, `${status}, then signed in`).toBe(true);
      changed({ status: "unauthenticated" });
      expect(boxEl.hidden, `${status}, then signed out`).toBe(false);
      dom.window.close();
    }
  });
  it("what was remembered as signed in and cannot be confirmed brings the sign-in box back", async () => {
    let wrong: () => void = () => {};
    let readable = true;
    const dom = new JSDOM(read("public/host.html"), {
      url: "http://localhost/host.html?experience=poker", runScripts: "dangerously", virtualConsole: new VirtualConsole(),
      beforeParse(window: any) {
        window.fetch = async () => ({ status: 404, json: async () => ({}) });
        window.eval(read("public/sessionSync.js"));
        window.UrbanoAuth = {
          attachSignInButton() {}, onIdentityChange: async () => {}, onIdentityReset: async () => {},
          onRememberedMemberWrong: (f: typeof wrong) => { wrong = f; },
          getState: async () => { if (!readable) throw new Error("unreadable"); return { status: "authenticated" }; }, getAccessToken: async () => null,
        };
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const box = dom.window.document.getElementById("host-signin-box") as HTMLElement;
    expect(box.hidden).toBe(true);
    readable = false;
    wrong();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(box.hidden).toBe(false);
    dom.window.close();
  });

  it("the sign-up window is not inside the box that is put away, so it stays open when the account is created", async () => {
    const html = read("public/host.html");
    // what the shared control does: a window and the dimmed page behind it, drawn right after the button, so inside the box
    const auth = read("public/urbanoAuth.js");
    expect(auth).toContain('buttonEl.insertAdjacentElement("afterend", panel);');
    expect(auth).toContain('panel.insertAdjacentElement("afterend", backdrop);');
    for (const status of ["authenticated", "unauthenticated"] as const) {
      let changed: (state: { status: string }) => void = () => {};
      const dom = new JSDOM(html, {
        url: "http://localhost/host.html?experience=poker", runScripts: "dangerously", virtualConsole: new VirtualConsole(),
        beforeParse(window: any) {
          window.fetch = async () => ({ status: 404, json: async () => ({}) });
          window.eval(read("public/sessionSync.js"));
          window.UrbanoAuth = {
            attachSignInButton(button: HTMLElement) {
              // exactly as the shared control does it: the window right after the button, the backdrop right after the window
              const panel = window.document.createElement("div");
              panel.setAttribute("data-urbano-signin-panel", "");
              const backdrop = window.document.createElement("div");
              backdrop.setAttribute("data-urbano-signin-backdrop", "");
              button.insertAdjacentElement("afterend", panel);
              panel.insertAdjacentElement("afterend", backdrop);
            },
            onIdentityChange: async (f: typeof changed) => { changed = f; }, onIdentityReset: async () => {},
            getState: async () => ({ status }), getAccessToken: async () => null,
          };
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const doc = dom.window.document;
      const box = doc.getElementById("host-signin-box") as HTMLElement;
      const pieces = Array.from(doc.querySelectorAll("[data-urbano-signin-panel], [data-urbano-signin-backdrop]"));
      expect(pieces, status).toHaveLength(2);
      for (const piece of pieces) expect(box.contains(piece), `${status}: ${piece.getAttribute("data-urbano-signin-panel") === null ? "backdrop" : "window"} outside the box`).toBe(false);
      // in the order the shared control made them (the window, then the backdrop), right where the box ends
      expect(pieces.map((piece) => piece.hasAttribute("data-urbano-signin-panel"))).toEqual([true, false]);
      expect(box.nextElementSibling).toBe(pieces[0]);
      // putting the box away (signed in) leaves them alone; the greeting and "Sign out" stay inside it
      changed({ status: "authenticated" });
      expect(box.hidden).toBe(true);
      for (const piece of pieces) expect(piece.closest("[hidden]"), "nothing that hides the window").toBeNull();
      expect(box.querySelector("#btn-host-signin")).not.toBeNull();
      expect(box.querySelector("#host-account")).not.toBeNull();
      dom.window.close();
    }
  });

  describe("the Tournament table option on the Poker form is for competition organizers", () => {
    type Scenario = { status: string; token?: string | null; reply?: () => Promise<{ status: number; json: () => Promise<unknown> }> };
    async function openPoker({ status, token = "tok", reply }: Scenario) {
      const asked: Array<{ url: string; authorization?: string }> = [];
      const posts: Array<Record<string, unknown>> = [];
      let changed: (state: { status: string }) => void = () => {};
      let reset: () => void = () => {};
      const dom = new JSDOM(read("public/host.html"), {
        url: "http://localhost/host.html?experience=poker", runScripts: "dangerously", virtualConsole: new VirtualConsole(),
        beforeParse(window: any) {
          window.fetch = async (url: string, init: any = {}) => {
            if (String(url) === "/api/gaming/competitions/organizer-access") {
              asked.push({ url: String(url), authorization: init.headers?.authorization });
              return reply ? reply() : { status: 200, json: async () => ({ organizerAccess: true }) };
            }
            if (init.method === "POST" && String(url) === "/api/gaming/poker/tables") {
              posts.push(JSON.parse(init.body));
              return { status: 400, json: async () => ({ error: "stop here" }) };
            }
            return { status: 404, json: async () => ({}) };
          };
          window.eval(read("public/sessionSync.js"));
          window.UrbanoAuth = {
            attachSignInButton() {}, onIdentityChange: async (f: typeof changed) => { changed = f; }, onIdentityReset: async (f: typeof reset) => { reset = f; },
            getState: async () => ({ status }), getAccessToken: async () => token,
          };
        },
      });
      const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
      await settle();
      const doc = dom.window.document;
      return {
        dom, doc, asked, posts, settle, changed: (s: string) => changed({ status: s }), reset: () => reset(),
        option: () => doc.getElementById("poker-tournament-option") as HTMLElement,
        box: () => doc.getElementById("cfg-poker-tournament") as HTMLInputElement,
      };
    }
    const json = (body: unknown, status = 200) => async () => ({ status, json: async () => body });

    it("is hidden until the account is known to organize a competition, and the question carries the account's own token", async () => {
      const organizer = await openPoker({ status: "authenticated" });
      expect(organizer.option().hidden).toBe(false);
      expect(organizer.asked).toEqual([{ url: "/api/gaming/competitions/organizer-access", authorization: "Bearer tok" }]);
      organizer.dom.window.close();
      const notOrganizer = await openPoker({ status: "authenticated", reply: json({ organizerAccess: false }) });
      expect(notOrganizer.option().hidden).toBe(true);
      notOrganizer.dom.window.close();
    });

    it("stays hidden for everyone else: signed out, an unfinished profile, an error, no token, a refusal, a failure, a body that is not exactly true", async () => {
      const cases: Scenario[] = [
        { status: "unauthenticated" }, { status: "profile_incomplete" }, { status: "error" },
        { status: "authenticated", token: null },
        { status: "authenticated", reply: json({ error: "no" }, 401) },
        { status: "authenticated", reply: json({}, 503) },
        { status: "authenticated", reply: async () => { throw new Error("offline"); } },
        { status: "authenticated", reply: json({ organizerAccess: "true" }) },
        { status: "authenticated", reply: json({}) },
        { status: "authenticated", reply: json(null) },
      ];
      for (const scenario of cases) {
        const page = await openPoker(scenario);
        expect(page.option().hidden, JSON.stringify(scenario.status) + " " + String(scenario.reply)).toBe(true);
        if (scenario.status !== "authenticated") expect(page.asked, scenario.status).toEqual([]); // nobody unverified is even asked about
        page.dom.window.close();
      }
    });

    it("goes away with the person: a sign-out or another account removes it, and a ticked switch is unticked with the blinds given back", async () => {
      const page = await openPoker({ status: "authenticated" });
      const win = page.dom.window as any;
      win.selectGame("poker");
      page.box().checked = true;
      page.box().dispatchEvent(new win.Event("change", { bubbles: true }));
      expect((page.doc.getElementById("cfg-poker-sb") as HTMLInputElement).disabled).toBe(true);

      page.reset();
      expect(page.option().hidden).toBe(true);
      expect(page.box().checked).toBe(false);
      expect((page.doc.getElementById("cfg-poker-sb") as HTMLInputElement).disabled).toBe(false);
      expect((page.doc.getElementById("cfg-poker-tournament-fields") as HTMLElement).hidden).toBe(true);

      page.changed("authenticated"); // the next account asks again
      await page.settle();
      expect(page.option().hidden).toBe(false);
      page.changed("unauthenticated");
      expect(page.option().hidden).toBe(true);
      page.dom.window.close();
    });

    it("a late answer for a person who has gone does not bring the option back", async () => {
      let release: (value: { status: number; json: () => Promise<unknown> }) => void = () => {};
      const late = new Promise<{ status: number; json: () => Promise<unknown> }>((resolve) => { release = resolve; });
      const page = await openPoker({ status: "authenticated", reply: () => late });
      expect(page.option().hidden).toBe(true); // still waiting for the answer
      page.reset(); // signed out meanwhile
      release({ status: 200, json: async () => ({ organizerAccess: true }) });
      await page.settle();
      expect(page.option().hidden).toBe(true);
      page.dom.window.close();
    });

    it("never sends a tournament the page did not offer, whatever the switch says", async () => {
      const page = await openPoker({ status: "authenticated", reply: json({ organizerAccess: false }) });
      const win = page.dom.window as any;
      win.selectGame("poker");
      page.box().checked = true; // not reachable by a person while the option is hidden, but the page must not trust the box
      await win.createPokerTable();
      expect(page.posts).toHaveLength(1);
      expect(page.posts[0]).not.toHaveProperty("tournament");
      page.dom.window.close();
    });
  });
});
