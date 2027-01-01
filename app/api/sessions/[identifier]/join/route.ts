import { NextResponse } from "next/server";
import { hasBlockedWord, isKeptName, NAME_PROBLEM_MESSAGE } from "@/lib/gaming/nameRules";
import { joinSession } from "@/lib/session/joinSession";
import { findOwnSeat } from "@/lib/session/findOwnSeat";
import { SupabaseSessionRepository } from "@/lib/session/db/supabaseSessionRepository";
import {
  SessionNotFoundError,
  LobbyNotOpenError,
  DisplayNameTakenError,
  EmptyDisplayNameError,
  DisplayNameTooLongError,
  GamingMemberAlreadyInSessionError,
  SessionCapabilitiesNotDeclaredError,
  type SessionRecord,
} from "@/lib/session/types";
import { SupabaseGamingRepository } from "@/lib/gaming/db/supabaseGamingRepository";
import {
  resolveGamingAuth,
  SupabaseAuthUserVerifier,
} from "@/lib/gaming/auth";

/**
 * POST /api/sessions/[identifier]/join — JOIN_SESSION
 *
 * The dynamic segment is named [identifier] (not [roomCode]) because
 * Next.js requires one shared slug name across all routes at the same
 * path position — /api/sessions/[identifier]/lock also occupies it.
 * For this route, the value is the room code.
 *
 * Route is thin by design, mirroring /api/sessions: transport concerns
 * only. All Session logic lives in joinSession(), which is
 * transport-agnostic and unit-tested independent of this route.
 *
 * URBANO Gaming Identity Foundation — additive Authorization handling:
 * No Authorization header at all -> the exact pre-existing Guest path,
 * byte-for-byte unchanged (displayName required from the body, no
 * Gaming Member linkage, joinSession's own default parameter keeps
 * this branch identical to how it always behaved).
 *
 * A present Authorization header switches this request onto the
 * authenticated path: the token is verified against Supabase Auth
 * itself (never trusted from the body), the caller's Gaming Member is
 * resolved, and a genuinely incomplete profile is rejected outright —
 * there is no "join as a half-authenticated Guest" fallback. A
 * completed Gaming Member's own display_name becomes the default
 * Session display name; the body's displayName, if supplied and
 * non-empty, overrides it for this Session only (the persistent
 * Gaming Member display_name itself is never modified by this route).
 *
 * Trivia and Quiz rooms take signed-in accounts only (Founder; Quiz since
 * 2026-12-31): a session that declares either capability refuses everyone
 * else before any of the above, under a code of its own. Sessions that
 * declare neither keep the two paths described here.
 *
 * A signed-in account that already has a seat in the room's active session is
 * answered with that same seat (findOwnSeat): the participant token lives in
 * one tab, and a new tab would otherwise be refused the player's own name.
 * Nothing is written and the name sent is not looked at, in any state.
 */
export async function POST(
  request: Request,
  { params }: { params: { identifier: string } }
) {
  const roomCode = params.identifier;

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }

  let displayName: unknown;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    displayName = body?.displayName;
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const gamingRepo = new SupabaseGamingRepository(
    supabaseUrl,
    supabaseServiceKey
  );
  const verifier = new SupabaseAuthUserVerifier(
    supabaseUrl,
    supabaseServiceKey
  );
  const authState = await resolveGamingAuth(
    gamingRepo,
    verifier,
    request.headers.get("authorization")
  );

  const repo = new SupabaseSessionRepository(supabaseUrl, supabaseServiceKey);
  let joiningSession: SessionRecord | null = null;
  try {
    joiningSession = await repo.getActiveSessionByRoomCode(roomCode.trim().toUpperCase());
    const declared = joiningSession?.declaredCapabilities ?? [];
    if (authState.status !== "authenticated") {
      if (declared.includes("TRIVIA")) {
        return NextResponse.json({ code: "TRIVIA_ACCOUNT_REQUIRED", error: "Iniciá sesión con tu cuenta URBANO para jugar Trivia." }, { status: 401 });
      }
      if (declared.includes("QUIZ")) {
        return NextResponse.json({ code: "QUIZ_ACCOUNT_REQUIRED", error: "Iniciá sesión con tu cuenta URBANO para jugar el Quiz." }, { status: 401 });
      }
    }
  } catch {
    return NextResponse.json({ code: "TRIVIA_ACCESS_UNAVAILABLE" }, { status: 503 });
  }

  // Back from another tab: before any rule about the name a new player would join under.
  if (authState.status === "authenticated" && joiningSession) {
    try {
      const seat = await findOwnSeat(repo, joiningSession, authState.gamingMember.gamingMemberId);
      if (seat) return NextResponse.json(seat, { status: 201 });
    } catch (err) {
      console.error("JOIN_SESSION failed:", err);
      return NextResponse.json({ error: "Failed to join session." }, { status: 500 });
    }
  }

  let effectiveDisplayName: string;
  let gamingMemberId: string | null = null;

  if (authState.status === "guest") {
    if (typeof displayName !== "string") {
      return NextResponse.json(
        { error: "displayName is required and must be a string." },
        { status: 400 }
      );
    }
    effectiveDisplayName = displayName;
  } else if (authState.status === "invalid_token") {
    return NextResponse.json(
      { error: "Invalid or expired authentication token." },
      { status: 401 }
    );
  } else if (authState.status === "profile_incomplete") {
    return NextResponse.json(
      {
        error:
          "Gaming Member profile must be completed before joining a session.",
      },
      { status: 403 }
    );
  } else {
    const override =
      typeof displayName === "string" && displayName.trim().length > 0
        ? displayName
        : null;
    effectiveDisplayName = override ?? authState.gamingMember.displayName;
    gamingMemberId = authState.gamingMember.gamingMemberId;
  }

  // A name the request sends is judged, but an account keeps the one it already has. With none sent, that one is used as it is.
  const ownName = authState.status === "authenticated" ? authState.gamingMember.displayName : null;
  if (typeof displayName === "string" && hasBlockedWord(displayName) && !isKeptName(displayName, ownName)) {
    return NextResponse.json({ error: NAME_PROBLEM_MESSAGE.NAME_NOT_ALLOWED, code: "NAME_NOT_ALLOWED" }, { status: 400 });
  }

  try {
    const result = await joinSession(
      repo,
      roomCode,
      effectiveDisplayName,
      gamingMemberId
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof SessionNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof LobbyNotOpenError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof SessionCapabilitiesNotDeclaredError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof DisplayNameTakenError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof GamingMemberAlreadyInSessionError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (
      err instanceof EmptyDisplayNameError ||
      err instanceof DisplayNameTooLongError
    ) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    console.error("JOIN_SESSION failed:", err);
    return NextResponse.json(
      { error: "Failed to join session." },
      { status: 500 }
    );
  }
}
