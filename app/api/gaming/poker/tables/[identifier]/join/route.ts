import { NextResponse } from "next/server";
import { joinTable } from "@/lib/gaming/poker/joinTable";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import {
  PokerTableNotFoundError,
  PokerTableClosedError,
  PokerTableFullError,
  PokerSeatTakenError,
  PokerInvalidSeatError,
  PokerDisplayNameTakenError,
  PokerEmptyDisplayNameError,
  PokerDisplayNameTooLongError,
  PokerAccountRequiredError,
  PokerProfileIncompleteError,
  PokerTableStartedError,
  PokerNameNotAllowedError,
  PokerNotAssignedToTableError,
  type PokerMemberIdentity,
} from "@/lib/gaming/poker/types";
import { SupabaseGamingRepository } from "@/lib/gaming/db/supabaseGamingRepository";
import { resolveGamingAuth, SupabaseAuthUserVerifier } from "@/lib/gaming/auth";

/**
 * POST /api/gaming/poker/tables/[identifier]/join — JOIN_POKER_TABLE
 *
 * [identifier] is the room code here (Next.js requires one shared slug
 * name across sibling dynamic routes at this path position — see
 * .../[identifier]/route.ts, where it is the poker_table_id instead —
 * mirrors the exact same identifier-name-vs-value split already
 * established by /api/sessions/[identifier]/join vs
 * /api/sessions/[identifier]).
 *
 * Body: { seatNumber?, hostToken? }. seatNumber is the chair
 * picked, 0 to 5; without one the player gets the lowest free chair.
 * hostToken, when it is this table's, marks the chair as the creator's; a
 * wrong one is ignored and the player is seated as anyone else.
 *
 * NOBODY SITS DOWN WITHOUT AN ACCOUNT, at any table (Founder, 2026-12-27). The Authorization bearer token is read before anything
 * else: no token, a bad one or a stale one is answered 401 POKER_ACCOUNT_REQUIRED, an account without a finished profile 403
 * POKER_PROFILE_INCOMPLETE. The seat carries the account's own name; a displayName in the body is ignored, so nobody sits under
 * another person's name. Two accounts with the same name, or the same account coming back after it lost the key of its seat, are
 * seated as "Name 2", "Name 3" … (see joinTable.ts).
 *
 * A table with history (poker_tables.records_history) ties the seat to the member, and a member who already holds a seat there is
 * answered with that same seat. An ordinary table never ties the seat to the account.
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

  // The account first: a guest is told to sign in before anything else about the request is looked at.
  const authState = await resolveGamingAuth(
    new SupabaseGamingRepository(supabaseUrl, supabaseServiceKey),
    new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey),
    request.headers.get("authorization")
  );
  if (authState.status === "profile_incomplete") {
    return NextResponse.json({ code: "POKER_PROFILE_INCOMPLETE", error: new PokerProfileIncompleteError().message }, { status: 403 });
  }
  if (authState.status !== "authenticated") {
    return NextResponse.json({ code: "POKER_ACCOUNT_REQUIRED", error: new PokerAccountRequiredError().message }, { status: 401 });
  }
  const member: PokerMemberIdentity = {
    status: "member",
    gamingMemberId: authState.gamingMember.gamingMemberId,
    displayName: authState.gamingMember.displayName,
  };

  let seatNumber: unknown;
  let hostToken: unknown;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    seatNumber = body?.seatNumber ?? undefined;
    hostToken = body?.hostToken;
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  if (seatNumber !== undefined && typeof seatNumber !== "number") {
    return NextResponse.json({ error: new PokerInvalidSeatError().message }, { status: 400 });
  }

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    // The account read above, as the table asks for it (once; the table asks again only for a name it would refuse).
    const resolveMember = async (): Promise<PokerMemberIdentity> => member;
    const result = await joinTable(
      repo,
      roomCode,
      // The account's own name, cut to what a seat can hold: a long profile name must not lock the member out of the table.
      member.displayName.trim().slice(0, 40),
      seatNumber,
      typeof hostToken === "string" ? hostToken : undefined,
      resolveMember
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof PokerTableNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof PokerAccountRequiredError) {
      return NextResponse.json({ code: "POKER_ACCOUNT_REQUIRED", error: err.message }, { status: 401 });
    }
    if (err instanceof PokerProfileIncompleteError) {
      return NextResponse.json({ code: "POKER_PROFILE_INCOMPLETE", error: err.message }, { status: 403 });
    }
    if (err instanceof PokerNotAssignedToTableError) {
      return NextResponse.json({ code: "POKER_NOT_YOUR_TABLE", error: err.message }, { status: 403 });
    }
    if (err instanceof PokerTableClosedError || err instanceof PokerTableFullError || err instanceof PokerTableStartedError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof PokerSeatTakenError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof PokerInvalidSeatError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof PokerDisplayNameTakenError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof PokerNameNotAllowedError) {
      return NextResponse.json({ error: err.message, code: "NAME_NOT_ALLOWED" }, { status: 400 });
    }
    if (
      err instanceof PokerEmptyDisplayNameError ||
      err instanceof PokerDisplayNameTooLongError
    ) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }

    console.error("JOIN_POKER_TABLE failed:", err);
    return NextResponse.json(
      { error: "Failed to join poker table." },
      { status: 500 }
    );
  }
}
