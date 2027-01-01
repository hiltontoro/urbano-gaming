import { readFileSync, readdirSync } from "node:fs";
import { Script } from "node:vm";
import { JSDOM, VirtualConsole } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { SupabaseAuthorityRepository } from "../lib/gaming/authority/db/supabaseAuthorityRepository";
import { operatorMayNotPlay } from "../lib/gaming/organizers/build";
import * as httpAuth from "../lib/gaming/competitions/httpAuth";
import { handleCreateTeam } from "../lib/gaming/competitions/lifetimeHttp";
import { handleDecideLeadership, handleDecideMembership, handleProposeMembership } from "../lib/gaming/competitions/lifetimeMembershipHttp";

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// The administration account runs things and does not play: /operatorAccount.js on the players' pages.
async function open(path: string, operator: boolean) {
  const moved: string[] = [];
  const dom = new JSDOM('<a class="back-link" href="/competitions.html" data-i18n="x">← Competencias</a>', {
    url: "https://gaming.urbanohn.com" + path,
    runScripts: "outside-only",
    virtualConsole: new VirtualConsole(),
  });
  const w = dom.window as any;
  w.UrbanoAuth = { getAccessToken: async () => "t", onIdentityChange() {} };
  w.fetch = async () => ({ status: 200, json: async () => (operator ? { operator: true } : {}) });
  // jsdom does not navigate: the script is given a location that records where it was sent.
  const url = new URL(w.location.href);
  w.spy = { pathname: url.pathname, search: url.search, replace: (to: string) => moved.push(to) };
  w.eval(readFileSync("public/operatorAccount.js", "utf8").replace(/root\.location/g, "root.spy"));
  await settle();
  const link = w.document.querySelector("a.back-link");
  return { moved, link: [link.textContent, link.getAttribute("href")], close: () => w.close() };
}

describe("the administration account on the players' pages", () => {
  it("is sent from the competitions hub to the Admin Portal", async () => {
    const page = await open("/competitions.html", true);
    expect(page.moved).toEqual(["/admin.html#tournaments"]);
    page.close();
  });

  it("stays on one addressed competition and on a tournament, with the way back to the portal", async () => {
    for (const path of ["/competitions.html?c=abc", "/fifa-torneo.html?codigo=ABC234"]) {
      const page = await open(path, true);
      expect(page.moved).toEqual([]);
      expect(page.link).toEqual(["← Portal admin", "/admin.html#tournaments"]);
      page.close();
    }
  });

  it("changes nothing for anybody else", async () => {
    const page = await open("/competitions.html", false);
    expect(page.moved).toEqual([]);
    expect(page.link).toEqual(["← Competencias", "/competitions.html"]);
    page.close();
  });

  // The script asks who is signed in as soon as it runs, so a page that loads it before /urbanoAuth.js gets no answer and keeps the
  // players' way back. Each page's own back link, and the scripts that decide it in the page's own order, as opened from the portal.
  it("gets the way back to the portal on every page that loads the script", async () => {
    const pages = readdirSync("public").filter((file) => file.endsWith(".html") && readFileSync(`public/${file}`, "utf8").includes('src="/operatorAccount.js"'));
    expect(pages.sort()).toEqual(["competitions-admin.html", "competitions.html", "fifa-torneo.html"]);
    for (const file of pages) {
      const html = readFileSync(`public/${file}`, "utf8");
      const dom = new JSDOM(html.match(/<a class="back-link"[^>]*>[^<]*<\/a>/)![0], {
        url: `https://gaming.urbanohn.com/${file}?c=abc`,
        referrer: "https://gaming.urbanohn.com/admin.html",
        runScripts: "outside-only",
        virtualConsole: new VirtualConsole(),
      });
      const w = dom.window as any;
      w.fetch = async () => ({ status: 200, json: async () => ({ operator: true }) });
      // As script tags behave: the real module is a top-level `const`, seen by later scripts by name and never as a window property.
      const run = (source: string) => new Script(source).runInContext(dom.getInternalVMContext());
      for (const [, name] of html.matchAll(/<script src="\/([^"?]+)/g)) {
        if (name === "urbanoAuth.js") run('const UrbanoAuth = { getAccessToken: async () => "t", onIdentityChange() {} };');
        if (name === "competitionsBack.js" || name === "operatorAccount.js") run(readFileSync(`public/${name}`, "utf8"));
      }
      await settle();
      const link = w.document.querySelector("a.back-link");
      expect([file, link.textContent, link.getAttribute("href")]).toEqual([file, "← Portal admin", "/admin.html#tournaments"]);
      w.close();
    }
  });
});

describe("who the server refuses as a player", () => {
  it("refuses URBANO, lets anyone else through, and does not block play when the lookup fails", async () => {
    const credentials = { url: "http://127.0.0.1:1", serviceKey: "test" };
    const lookup = vi.spyOn(SupabaseAuthorityRepository.prototype, "hasActiveAuthority");
    lookup.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("down"));
    expect(await operatorMayNotPlay(credentials, "urbano")).toBe(true);
    expect(await operatorMayNotPlay(credentials, "someone")).toBe(false);
    expect(await operatorMayNotPlay(credentials, "someone")).toBe(false);
    expect(lookup).toHaveBeenCalledWith("urbano", "OPERATIONAL");
    lookup.mockRestore();
  });
});

describe("permanent teams", () => {
  it("refuses URBANO creating one, asking into one and accepting an invitation, before anything is written", async () => {
    vi.spyOn(httpAuth, "requireCompetitionsSchemaReady").mockReturnValue(null as never);
    vi.spyOn(httpAuth, "getSupabaseCredentials").mockReturnValue({ url: "http://127.0.0.1:1", serviceKey: "test" });
    vi.spyOn(httpAuth, "requireGamingMember").mockResolvedValue({ gamingMemberId: "11111111-1111-4111-8111-111111111111" } as never);
    vi.spyOn(SupabaseAuthorityRepository.prototype, "hasActiveAuthority").mockResolvedValue(true);
    const id = "22222222-2222-4222-8222-222222222222";
    const post = (body: unknown) => new Request("http://x/t", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answers = [
      await handleCreateTeam(post({ name: "Los Admin" })),
      await handleProposeMembership(post({ gamingMemberId: id }), id),
      await handleDecideMembership(post({ decision: "ACCEPT" }), id),
      await handleDecideLeadership(post({ decision: "ACCEPT" }), id),
    ];
    expect(answers.map((a) => a.status)).toEqual([403, 403, 403, 403]);
    vi.restoreAllMocks();
  });
});
