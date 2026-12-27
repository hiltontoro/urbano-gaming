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
});
