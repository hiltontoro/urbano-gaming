import { NextResponse } from "next/server";
import { requestHand } from "@/lib/gaming/poker/requestHand";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import {
  PokerTableNotFoundError,
  PokerTableClosedError,
  PokerTableAccessDeniedError,
  NotEnoughSeatedPlayersError,
  PokerPlayersAwayError,
  PokerHostDealsNextHandError,
  PokerDealerSeatError,
} from "@/lib/gaming/poker/types";

/**
 * POST /api/gaming/poker/tables/[identifier]/hand — START_HAND / NEXT_HAND
 *
 * The bearer token is the host token or a seated player's token; who may
 * deal when is decided by requestHand.ts (a player only once the last
 * hand has been over for 30 seconds). One command for both the very first
 * Hand and every subsequent one. Idempotent: a double-tapped "Start
 * Hand"/"Next Hand", or several players pressing at once, gets the hand
 * already dealt rather than a second one.
 *
 * Body, optional: { dealerSeatNumber? }, the host's choice of who deals the
 * first hand. No body and an empty one are both fine.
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

  let dealerSeatNumber: unknown;
  try {
    const text = await request.text();
    if (text.trim().length > 0) {
      dealerSeatNumber = (JSON.parse(text) as { dealerSeatNumber?: unknown } | null)?.dealerSeatNumber;
    }
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const result = await requestHand(repo, pokerTableId, bearerToken, { dealerSeatNumber });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof PokerTableNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof PokerTableAccessDeniedError || err instanceof PokerHostDealsNextHandError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof PokerDealerSeatError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof PokerTableClosedError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof NotEnoughSeatedPlayersError || err instanceof PokerPlayersAwayError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }

    console.error("START_HAND failed:", err);
    return NextResponse.json(
      { error: "Failed to start poker hand." },
      { status: 500 }
    );
  }
}
