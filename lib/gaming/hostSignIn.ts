import { NextResponse } from "next/server";
import { SupabaseAuthUserVerifier, type AuthUserVerifier } from "@/lib/gaming/auth";

/**
 * Opening a room or a table needs a signed-in URBANO account; joining one does not.
 * Answers with the account that may go on, or with the 401 to send. The host token of the new room is still what governs it afterwards.
 */
export async function signedInHost(
  request: Request,
  supabaseUrl: string,
  supabaseServiceKey: string,
  verifier: AuthUserVerifier = new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey)
): Promise<{ authUserId: string; refusal?: undefined } | { refusal: NextResponse }> {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  const verified = match ? await verifier.verifyAccessToken(match[1]) : null;
  if (verified) return { authUserId: verified.authUserId };
  return { refusal: NextResponse.json({ error: "Sign in to open a room.", code: "SIGN_IN_REQUIRED" }, { status: 401 }) };
}
