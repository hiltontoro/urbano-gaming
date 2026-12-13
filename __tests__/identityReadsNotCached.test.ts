/**
 * The server reads that establish who is calling and what they may do — the session (Supabase Auth), the Gaming Member profile and the
 * platform authority grants — ask fetch for `cache: "no-store"`, so Next's Data Cache neither stores nor answers them.
 *
 * Vitest does not run Next's patched fetch: this file pins what each client asks of fetch, and that nothing else about the request
 * changes (the token still goes to Supabase Auth to be verified there). The behaviour under `next build` + `next start` is covered by
 * identityReadsNextRuntime.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SupabaseAuthUserVerifier } from "@/lib/gaming/auth";
import { SupabaseAuthorityRepository } from "@/lib/gaming/authority/db/supabaseAuthorityRepository";
import { SupabaseGamingRepository } from "@/lib/gaming/db/supabaseGamingRepository";

const SUPABASE_URL = "http://127.0.0.1:1";
const SERVICE_KEY = "synthetic-service-key";
const MEMBER = "00000000-0000-4000-8000-000000000001";

interface Seen {
  method: string;
  path: string;
  search: string;
  cache: unknown;
  authorization: string | null;
  apikey: string | null;
  body: unknown;
}

function recordFetch(body: unknown): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    seen.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      search: decodeURIComponent(url.search),
      cache: init?.cache,
      authorization: headers.get("authorization"),
      apikey: headers.get("apikey"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("identity, profile and authority reads are never answered from a cache", () => {
  it("verifies the session by asking Supabase Auth with the caller's own token, uncached", async () => {
    const seen = recordFetch({ id: MEMBER, aud: "authenticated" });

    const verified = await new SupabaseAuthUserVerifier(SUPABASE_URL, SERVICE_KEY).verifyAccessToken("caller-access-token");

    expect(verified).toEqual({ authUserId: MEMBER });
    expect(seen).toEqual([
      expect.objectContaining({ method: "GET", path: "/auth/v1/user", cache: "no-store", authorization: "Bearer caller-access-token", apikey: SERVICE_KEY }),
    ]);
  });

  it("reads the Gaming Member profile uncached", async () => {
    const seen = recordFetch([]);

    await expect(new SupabaseGamingRepository(SUPABASE_URL, SERVICE_KEY).resolveGamingMemberByAuthUserId(MEMBER)).resolves.toBeNull();

    expect(seen).toEqual([
      expect.objectContaining({ method: "GET", path: "/rest/v1/gaming_members", cache: "no-store", authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY }),
    ]);
    expect(seen[0].search).toContain(`auth_user_id=eq.${MEMBER}`);
  });

  it("reads platform authority uncached, one class or the whole list", async () => {
    const seen = recordFetch([]);
    const repo = new SupabaseAuthorityRepository(SUPABASE_URL, SERVICE_KEY);

    await expect(repo.hasActiveAuthority(MEMBER, "OPERATIONAL")).resolves.toBe(false);
    await expect(repo.listActiveAuthorityClasses(MEMBER)).resolves.toEqual([]);

    expect(seen).toHaveLength(2);
    for (const request of seen) {
      expect(request).toMatchObject({ method: "GET", path: "/rest/v1/authority_grants", cache: "no-store", authorization: `Bearer ${SERVICE_KEY}` });
      expect(request.search).toContain(`gaming_member_id=eq.${MEMBER}`);
      expect(request.search).toContain("revoked_at=is.null");
    }
    expect(seen[0].search).toContain("authority_class=eq.OPERATIONAL");
  });

  it("leaves the writes made by the same clients as they were", async () => {
    const seen = recordFetch([{ gaming_member_id: MEMBER, auth_user_id: MEMBER, display_name: "Someone", created_at: "2026-01-01T00:00:00Z" }]);

    await new SupabaseGamingRepository(SUPABASE_URL, SERVICE_KEY).createGamingMember(MEMBER, "Someone");

    expect(seen).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/rest/v1/rpc/create_gaming_member_atomically",
        authorization: `Bearer ${SERVICE_KEY}`,
        body: { p_auth_user_id: MEMBER, p_display_name: "Someone" },
      }),
    ]);
  });
});

describe("every database client these three modules build asks for no-store", () => {
  const MODULES = ["lib/gaming/auth.ts", "lib/gaming/db/supabaseGamingRepository.ts", "lib/gaming/authority/db/supabaseAuthorityRepository.ts"];

  it.each(MODULES)("%s", (relativePath) => {
    const source = ts.createSourceFile(relativePath, readFileSync(path.join(process.cwd(), relativePath), "utf8"), ts.ScriptTarget.Latest, true);
    const clients: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === "createClient") clients.push(node.arguments[2]?.getText(source) ?? "");
      ts.forEachChild(node, visit);
    };
    visit(source);

    expect(clients.length).toBeGreaterThan(0);
    for (const options of clients) expect(options).toMatch(/cache:\s*["']no-store["']/);
  });
});
