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
 * Body: { displayName, seatNumber?, hostToken? }. seatNumber is the chair
 * picked, 0 to 5; without one the player gets the lowest free chair.
 * hostToken, when it is this table's, marks the chair as the creator's; a
 * wrong one is ignored and the player is seated as anyone else.
 *
 * A table with history (poker_tables.records_history) seats only signed-in members: the caller's Authorization bearer token
 * is read for THOSE tables only, the seat carries the member's own name (displayName may be left out), and a member who
 * already holds a seat there is answered with that same seat. An ordinary table looks at the Authorization header only when
 * it would refuse the name, to let an account sit down under its own or, when the refused name is the account's own and is already
 * seated (a closed tab lost the key of that seat), as "Name 2"; the seat is never tied to the account.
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
  let seatNumber: unknown;
  let hostToken: unknown;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    displayName = body?.displayName;
    seatNumber = body?.seatNumber ?? undefined;
    hostToken = body?.hostToken;
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  // Left out is allowed here: a table with history takes the member's own name; an ordinary table refuses it in joinTable.
  if (displayName !== undefined && displayName !== null && typeof displayName !== "string") {
    return NextResponse.json(
      { error: "displayName must be a string." },
      { status: 400 }
    );
  }

  if (seatNumber !== undefined && typeof seatNumber !== "number") {
    return NextResponse.json({ error: new PokerInvalidSeatError().message }, { status: 400 });
  }

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const resolveMember = async (): Promise<PokerMemberIdentity> => {
      const authState = await resolveGamingAuth(
        new SupabaseGamingRepository(supabaseUrl, supabaseServiceKey),
        new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey),
        request.headers.get("authorization")
      );
      if (authState.status === "authenticated") {
        return {
          status: "member",
          gamingMemberId: authState.gamingMember.gamingMemberId,
          displayName: authState.gamingMember.displayName,
        };
      }
      return { status: authState.status };
    };
    const result = await joinTable(
      repo,
      roomCode,
      typeof displayName === "string" ? displayName : undefined,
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
