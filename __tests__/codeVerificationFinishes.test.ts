import { afterEach, describe, expect, it } from "vitest";
import { createClient, NavigatorLockAcquireTimeoutError } from "@supabase/supabase-js";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync } from "node:fs";

// Checking an e-mailed code must finish. The installed real SDK takes its own browser lock to read or install a session, so
// the page must not be holding that lock around those calls. Every HTTP request is a synthetic fetch double.
const source = readFileSync("public/urbanoAuth.js", "utf8");
const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

const uid = "00000000-0000-4000-8000-000000000001";
const email = "synthetic@example.test";
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function browser(quickEntry: boolean) {
  const account = { id: uid, email, aud: "authenticated", role: "authenticated", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: quickEntry ? { urbano_quick_entry: true } : {}, user_metadata: {}, identities: [], created_at: "2026-01-01T00:00:00Z" };
  let issued = 0;
  const tokens = () => {
    const sid = "session-" + ++issued;
    return { access_token: [part({ alg: "HS256", typ: "JWT" }), part({ sub: uid, session_id: sid, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 }), part("signature")].join("."), token_type: "bearer", expires_in: 3600, refresh_token: "refresh-" + sid, user: account };
  };
  const hits = { sdkVerify: 0, ownership: [] as unknown[] };
  const dom = new JSDOM("<body></body>", { url: "https://public.example.test/", runScripts: "outside-only" });
  const w = dom.window as any;
  const clients: any[] = [];
  const auth = async (input: any) => {
    const path = new URL(typeof input === "string" ? input : input.url).pathname;
    if (path === "/auth/v1/token") return json(tokens());
    if (path === "/auth/v1/verify") { hits.sdkVerify++; return json(tokens()); }
    if (path === "/auth/v1/user") return json(account);
    if (path === "/auth/v1/logout") return new Response(null, { status: 204 });
    throw new Error("Unexpected SDK request " + path);
  };
  w.supabase = { NavigatorLockAcquireTimeoutError, createClient(url: string, key: string, options: any) {
    const client = createClient(url, key, { ...options, global: { fetch: auth as typeof fetch } });
    clients.push(client);
    return client;
  } };
  w.fetch = async (url: string, init: any = {}) => {
    if (url === "/api/gaming/config") return json({ supabaseUrl: "http://127.0.0.1:1", supabaseAnonKey: "synthetic-key" });
    if (url === "/api/gaming/auth-methods") return json({ email: true, phone: false });
    if (url === "/api/gaming/member" && !init.method) return json({ gamingMember: { gamingMemberId: "synthetic-gm", displayName: "Synthetic" } });
    if (url === "/api/gaming/email-ownership" && init.method === "POST") { hits.ownership.push(JSON.parse(init.body)); return json({ session: tokens() }); }
    throw new Error("Unexpected application request " + url);
  };
  w.eval(source + "\nwindow.testAuth = UrbanoAuth;");
  cleanup.push(() => { clients.forEach((client) => client.auth.stopAutoRefresh()); dom.window.close(); });
  const session = () => {
    const key = Array.from({ length: w.localStorage.length }, (_, i) => w.localStorage.key(i) as string).find((k) => k.endsWith("auth-token"));
    return key ? JSON.parse(w.localStorage.getItem(key)) : null;
  };
  return { api: w.testAuth, hits, session, locks: () => w.navigator.locks.query() as Promise<{ held: unknown[]; pending: unknown[] }> };
}

describe("checking an e-mailed code finishes", () => {
  it("signs the person in and leaves no lock behind", async () => {
    const b = browser(false);
    expect(await b.api.verifyCode({ channel: "email", identifier: email, code: "123456" })).toMatchObject({ status: "authenticated" });
    expect(b.hits).toMatchObject({ sdkVerify: 1, ownership: [] });
    expect(b.session().refresh_token).toBe("refresh-session-1");
    expect(await b.locks()).toEqual({ held: [], pending: [] });
  });

  it("verifies a quick-entry account's address through the app and installs the session it returns", async () => {
    const b = browser(true);
    await b.api.signInWithPassword(email, "synthetic-password-1");
    expect(await b.api.verifyCode({ channel: "email", identifier: email, code: "123456" })).toMatchObject({ status: "authenticated" });
    expect(b.hits).toMatchObject({ sdkVerify: 0, ownership: [{ email, code: "123456" }] });
    expect(b.session().refresh_token).toBe("refresh-session-2");
    expect(await b.locks()).toEqual({ held: [], pending: [] });
  });

  it("still lets a person sign in by password afterwards", async () => {
    const b = browser(false);
    await b.api.verifyCode({ channel: "email", identifier: email, code: "123456" });
    expect(await b.api.signInWithPassword(email, "synthetic-password-1")).toMatchObject({ status: "authenticated" });
  });
});
