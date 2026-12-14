import { NextResponse } from "next/server";
import { SupabaseAuthUserVerifier, type AuthUserVerifier } from "@/lib/gaming/auth";

/**
 * Opening a room or a table needs a signed-in URBANO account; joining one does not.
 * Returns the 401 to answer with, or null when the caller may go on. The host token of the new room is still what governs it afterwards.
 */
export async function hostSignInRefusal(
  request: Request,
  supabaseUrl: string,
  supabaseServiceKey: string,
  verifier: AuthUserVerifier = new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey)
): Promise<NextResponse | null> {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  if (match && (await verifier.verifyAccessToken(match[1]))) return null;
  return NextResponse.json({ error: "Sign in to open a room.", code: "SIGN_IN_REQUIRED" }, { status: 401 });
}
