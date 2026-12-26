import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createGamingMember } from "./createGamingMember";
import { SupabaseGamingRepository } from "./db/supabaseGamingRepository";
import { hasVerifiedEmail } from "./emailOwnership";
import { publishedEntry } from "./legal/documents";
import { buildLegalRepo, currentLegalRegistry } from "./legal/httpLegal";
import { LEGAL_ACT_OF, type LegalDocumentEntry } from "./legal/types";
import { parseProfileInput } from "./profile/preferences";
import { GamingDisplayNameTakenError } from "./types";
import { usernameProblem } from "./nameRules";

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
export async function identityQuota(client: ReturnType<typeof identityClient>, request: Request, email: string, action: string, maxima: readonly [number, number] = [5, 30]) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const digest = (value: string) => createHmac("sha256", secret).update(value).digest("hex");
  // Use only the platform-normalized address in hosted environments, never a client-supplied X-Forwarded-For.
  const ip = process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() ?? "unknown" : "local";
  for (const [scope, value, maximum] of [["address", email, maxima[0]], ["network", ip, maxima[1]]] as const) {
    const { data, error } = await client.rpc("consume_urbano_identity_quota", { p_key: digest(`${action}:${scope}:${value}`), p_maximum: maximum });
    if (error) throw new Error("IDENTITY_UNAVAILABLE");
    if (data !== true) return false;
  }
  return true;
}
const SIGNUP_SEX = ["male", "female", "prefer_not_to_say"];
/** The two texts an account is opened under. EVENT_RULES belongs to a match, not to an account. */
const ACCOUNT_DOCUMENTS = ["ACCOUNT_TERMS", "PRIVACY_NOTICE"] as const;

/** What the sign-up form asks besides the e-mail and password, checked before anything is created. */
function signupDetails(body: Record<string, unknown>) {
  const { displayName, sex, birthDate } = body;
  if (typeof sex !== "string" || !SIGNUP_SEX.includes(sex) || typeof birthDate !== "string" || !birthDate) throw new Error("INVALID_REGISTRATION");
  let input;
  try {
    input = parseProfileInput({ displayName, sex, birthDate, phone: null, favoriteTeams: [], favoriteFood: null, musicGenres: [], gameCategories: [], favoriteGames: null, revision: 0 });
  } catch (error) {
    // A name that cannot be used is said on its own, so the person knows which field to change.
    throw new Error(error instanceof Error && error.message === "Invalid displayName" ? "INVALID_NAME" : "INVALID_REGISTRATION");
  }
  // createGamingMember counts UTF-16 units: the stricter of the two rules applies before the account exists.
  if (input.displayName.length > 40) throw new Error("INVALID_NAME");
  const problem = usernameProblem(input.displayName);
  if (problem) throw new Error(problem);
  return input;
}

/** The current account texts, provided the person was shown and ticked exactly those. */
function acceptedDocuments(submitted: unknown): LegalDocumentEntry[] {
  const registry = currentLegalRegistry();
  const list: Array<Record<string, unknown> | null> = Array.isArray(submitted) ? submitted : [];
  return ACCOUNT_DOCUMENTS.map((key) => {
    const entry = publishedEntry(registry, key, { kind: "GLOBAL" });
    if (!entry) throw new Error("LEGAL_DOCUMENTS_NOT_PUBLISHED");
    const sent = list.find((item) => item?.documentKey === key);
    if (!sent) throw new Error("INVALID_REGISTRATION");
    if (sent.documentVersion !== entry.version || sent.contentSha256 !== entry.sha256) throw new Error("LEGAL_DOCUMENT_STALE");
    return entry;
  });
}

/**
 * Saves the profile of an account that now exists. Without the name there is no member to hang anything from, so the new account
 * is taken back and the same form can be sent again. Once the name is saved nothing is undone: the person signs in and completes
 * what is missing from the profile and from the conditions asked before taking part. If the account cannot be taken back, it
 * stays, and signing in asks for the name again.
 */
async function saveSignup(client: ReturnType<typeof identityClient>, authUserId: string, details: ReturnType<typeof signupDetails>, documents: LegalDocumentEntry[]): Promise<string[]> {
  const url = process.env.SUPABASE_URL!, serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  let member;
  try {
    member = await createGamingMember(new SupabaseGamingRepository(url, serviceKey), authUserId, details.displayName);
  } catch (error) {
    const taken = error instanceof GamingDisplayNameTakenError;
    console.error("QUICK_REGISTRATION_NAME_NOT_SAVED", taken ? "taken" : "unavailable");
    const removed = await client.auth.admin.deleteUser(authUserId).catch((cause: unknown) => ({ error: cause }));
    if (!removed.error) throw new Error(taken ? "DISPLAY_NAME_TAKEN" : "IDENTITY_UNAVAILABLE");
    console.error("QUICK_REGISTRATION_ACCOUNT_NOT_REMOVED");
    return ["displayName", "acceptances", "profile"];
  }
  // The account and its name are in place: each of the two remaining writes is tried twice, then reported as pending.
  const pending: string[] = [];
  const recordAcceptances = async () => {
    const legal = buildLegalRepo({ url, serviceKey });
    for (const entry of documents) { // recording the same acceptance again changes nothing
      await legal.recordAcceptance({ gamingMemberId: member.gamingMemberId, documentKey: entry.key, documentVersion: entry.version, contentSha256: entry.sha256,
        actType: LEGAL_ACT_OF[entry.key], scopeMatchId: null, ageDeclared18: null, locale: entry.locale, source: "PRE_PARTICIPATION" });
    }
  };
  await recordAcceptances().catch(recordAcceptances).catch(() => { console.error("QUICK_REGISTRATION_ACCEPTANCE_NOT_SAVED"); pending.push("acceptances"); });
  const saveDetails = () => client.rpc("update_gaming_member_profile_preferences_v2", { p_auth_user_id: authUserId, p_display_name: member.displayName, p_phone: null,
    p_favorite_teams: [], p_favorite_food: null, p_sex: details.sex, p_birth_date: details.birthDate, p_music_genres: [], p_game_categories: [], p_favorite_games: null, p_revision: 0 });
  let saved = await saveDetails();
  if (saved.error) {
    saved = await saveDetails();
    // 40001 on the second try: the first one did save and its answer was lost.
    if (saved.error && saved.error.code !== "40001") { console.error("QUICK_REGISTRATION_PROFILE_NOT_SAVED"); pending.push("profile"); }
  }
  return pending;
}

const REFUSED: Record<string, number> = { INVALID_REQUEST: 400, INVALID_REGISTRATION: 400, INVALID_NAME: 400, LEGAL_DOCUMENT_STALE: 409, DISPLAY_NAME_TAKEN: 409, DISPLAY_NAME_FORMAT: 400, NAME_NOT_ALLOWED: 400 };

export async function registerQuickAccount(request: Request) {
  if (process.env.URBANO_QUICK_ENTRY !== "enabled") return identityReply({ code: "REGISTRATION_UNAVAILABLE" }, 503);
  try {
    const body = await limitedIdentityBody(request);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : body.email;
    if (!validRegistration(email, body.password)) return identityReply({ code: "INVALID_REGISTRATION" }, 400);
    const details = signupDetails(body);
    const documents = acceptedDocuments(body.acceptances);
    const client = identityClient();
    // The name is asked about first, on its own quota, so that a taken name creates no account and uses up no sign-up attempt.
    if (!(await identityQuota(client, request, email, "name", [20, 60]))) return identityReply({ code: "TRY_LATER" }, 429);
    const free = await client.rpc("is_gaming_display_name_available", { p_display_name: details.displayName });
    // PGRST202: the function arrives with the migration that makes names unique; until then there is nothing to check.
    if (free.error && free.error.code !== "PGRST202") throw new Error("IDENTITY_UNAVAILABLE");
    if (free.data === false) return identityReply({ code: "DISPLAY_NAME_TAKEN" }, 409);
    if (!(await identityQuota(client, request, email, "register"))) return identityReply({ code: "TRY_LATER" }, 429);
    // Never update an existing identity or set its password. The provider atomically enforces email uniqueness.
    const { data, error } = await client.auth.admin.createUser({ email, password: body.password as string, email_confirm: true,
      app_metadata: { urbano_quick_entry: true, urbano_verified_email: null } });
    if (error || !data.user) return identityReply({ code: "REGISTRATION_NOT_COMPLETED", message: "No pudimos crear la cuenta. Si ya tenés una, iniciá sesión o recuperá tu contraseña." }, 400);
    return identityReply({ created: true, pending: await saveSignup(client, data.user.id, details, documents) }, 201);
  } catch (error) {
    const code = error instanceof Error && Object.prototype.hasOwnProperty.call(REFUSED, error.message) ? error.message : "IDENTITY_UNAVAILABLE";
    return identityReply({ code }, REFUSED[code] ?? 503);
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
