/** Opening a room or a table needs a signed-in account: the two creation routes, the server's refusal and the host screen. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
    expect(html).toMatch(/postJson\("\/api\/sessions", \{\}, await hostAccessToken\(\)\)/);
    expect(html).toMatch(/postJson\("\/api\/gaming\/poker\/tables", \{[^}]+\}, await hostAccessToken\(\)\)/);
    expect(html).toContain('id="btn-host-signin"');
    expect(html).toContain('<script src="/urbanoAuth.js"></script>');
  });
});
