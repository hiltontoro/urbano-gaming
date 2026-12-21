import { NextResponse } from "next/server";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { sitBackIn } from "@/lib/gaming/poker/seatPresence";
import { PokerTableAccessDeniedError, PokerTableClosedError, PokerTableNotFoundError } from "@/lib/gaming/poker/types";

/**
 * POST /api/gaming/poker/tables/[identifier]/sit-in — SIT_BACK_IN ("I'm back")
 *
 * A player the server has played for several turns in a row is away: not dealt into the next hands (see lib/gaming/poker/seatPresence.ts).
 * This brings them back. Only the player's OWN seat token works — the seat is always the token's, never named in the request, so nobody
 * can bring somebody else back, and the creator's host token (which is not a seat) has nothing to sit in. Safe to repeat: for a seat
 * that was not away it changes nothing and says { wasAway: false }.
 */
export async function POST(
  request: Request,
  { params }: { params: { identifier: string } }
) {
  const pokerTableId = params.identifier;

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }

  const authHeader = request.headers.get("authorization");
  const bearerMatch = authHeader?.match(/^Bearer (.+)$/i);
  if (!bearerMatch) {
    return NextResponse.json(
      { error: "A Bearer token is required in the Authorization header." },
      { status: 401 }
    );
  }
  const bearerToken = bearerMatch[1];

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const result = await sitBackIn(repo, pokerTableId, bearerToken);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof PokerTableNotFoundError) {
      return NextResponse.json({ error: "No poker table exists for this id." }, { status: 404 });
    }
    if (err instanceof PokerTableAccessDeniedError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof PokerTableClosedError) {
      return NextResponse.json({ error: "This table has ended." }, { status: 409 });
    }

    console.error("SIT_BACK_IN failed:", err);
    return NextResponse.json({ error: "Failed to sit back in." }, { status: 500 });
  }
}
