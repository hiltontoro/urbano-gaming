import { createHmac, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createGamingMember } from "./createGamingMember";
import { SupabaseGamingRepository } from "./db/supabaseGamingRepository";
import { hasVerifiedEmail } from "./emailOwnership";

export function identityClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("IDENTITY_UNAVAILABLE");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) } });
}
export function identityReply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
export async function limitedIdentityBody(request: Request): Promise<Record<string, unknown>> {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) throw new Error("INVALID_REQUEST");
  const text = await request.text();
  if (Buffer.byteLength(text) > 8192) throw new Error("INVALID_REQUEST");
  const body = JSON.parse(text);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_REQUEST");
  return body;
}
export function validRegistration(email: unknown, password: unknown): email is string {
  return typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
    typeof password === "string" && password.length >= 10 && password.length <= 128 && /[a-z]/i.test(password) && /[0-9]/.test(password);
}
/** Persistent, atomic quota; identifiers are keyed hashes, never addresses or raw IPs. Failure denies registration. */
export async function identityQuota(client: ReturnType<typeof identityClient>, request: Request, email: string, action: string) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const digest = (value: string) => createHmac("sha256", secret).update(value).digest("hex");
  // Use only the platform-normalized address in hosted environments, never a client-supplied X-Forwarded-For.
  const ip = process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() ?? "unknown" : "local";
  for (const [scope, value, maximum] of [["address", email, 5], ["network", ip, 30]] as const) {
    const { data, error } = await client.rpc("consume_urbano_identity_quota", { p_key: digest(`${action}:${scope}:${value}`), p_maximum: maximum });
    if (error) throw new Error("IDENTITY_UNAVAILABLE");
    if (data !== true) return false;
  }
  return true;
}
export async function registerQuickAccount(request: Request) {
  if (process.env.URBANO_QUICK_ENTRY !== "enabled") return identityReply({ code: "REGISTRATION_UNAVAILABLE" }, 503);
  try {
    const body = await limitedIdentityBody(request);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : body.email;
    if (!validRegistration(email, body.password)) return identityReply({ code: "INVALID_REGISTRATION" }, 400);
    const client = identityClient();
    if (!(await identityQuota(client, request, email, "register"))) return identityReply({ code: "TRY_LATER" }, 429);
    // Never update an existing identity or set its password. The provider atomically enforces email uniqueness.
    const { data, error } = await client.auth.admin.createUser({ email, password: body.password as string, email_confirm: true,
      app_metadata: { urbano_quick_entry: true, urbano_verified_email: null } });
    if (error || !data.user) return identityReply({ code: "REGISTRATION_NOT_COMPLETED", message: "No pudimos crear la cuenta. Si ya tenés una, iniciá sesión o recuperá tu contraseña." }, 400);
    await createGamingMember(new SupabaseGamingRepository(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!), data.user.id, `Jugador ${randomBytes(4).toString("hex")}`);
    return identityReply({ created: true }, 201);
  } catch (error) {
    return identityReply({ code: error instanceof Error && ["INVALID_REQUEST"].includes(error.message) ? "INVALID_REQUEST" : "IDENTITY_UNAVAILABLE" }, error instanceof Error && error.message === "INVALID_REQUEST" ? 400 : 503);
  }
}
export async function emailOwnershipStatus(request: Request) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return identityReply({ code: "AUTHENTICATION_REQUIRED" }, 401);
    const { data, error } = await identityClient().auth.getUser(token);
    if (error || !data.user) return identityReply({ code: "AUTHENTICATION_REQUIRED" }, 401);
    return identityReply({ emailVerified: hasVerifiedEmail(data.user) });
  } catch { return identityReply({ code: "IDENTITY_UNAVAILABLE" }, 503); }
}
/** Verifies proof with Auth itself, then records it in server-controlled app_metadata. Does not trust a browser boolean. */
export async function verifyEmailOwnership(request: Request) {
  try {
    const body = await limitedIdentityBody(request);
    if (typeof body.email !== "string" || typeof body.code !== "string" || !/^\d{6,10}$/.test(body.code)) return identityReply({ code: "INVALID_CODE" }, 400);
    const email = body.email.trim().toLowerCase();
    const client = identityClient();
    if (!(await identityQuota(client, request, email, "verify"))) return identityReply({ code: "TRY_LATER" }, 429);
    const { data, error } = await client.auth.verifyOtp({ email, token: body.code, type: "email" });
    if (error || !data.user || !data.session || data.user.email?.toLowerCase() !== email) return identityReply({ code: "INVALID_CODE" }, 400);
    if (data.user.app_metadata.urbano_quick_entry === true) {
      const updated = await client.auth.admin.updateUserById(data.user.id, { app_metadata: { ...data.user.app_metadata, urbano_verified_email: email } });
      if (updated.error) return identityReply({ code: "IDENTITY_UNAVAILABLE" }, 503);
    }
    // Tokens belong only to the person who supplied the valid, one-use code. Never cached or logged.
    return identityReply({ session: data.session });
  } catch { return identityReply({ code: "IDENTITY_UNAVAILABLE" }, 503); }
}
