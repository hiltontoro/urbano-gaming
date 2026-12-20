import { NextResponse } from "next/server";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { timeOutTurn } from "@/lib/gaming/poker/timeOutTurn";
import { PokerTableAccessDeniedError, PokerTableNotFoundError } from "@/lib/gaming/poker/types";

/**
 * POST /api/gaming/poker/tables/[identifier]/turn-timeout — TIME_OUT_TURN
 *
 * Asks the server to act for a player whose time on turn has run out (see lib/gaming/poker/timeOutTurn.ts). Any seat at this
 * table, or the host, may ask — the player on turn may well be the one who has gone — but only with a token of this table. The
 * request never says WHO to act for or WHAT to do: the server reads the clock itself, so asking early changes nothing
 * ({ applied: false, reason: "NOT_EXPIRED", remainingMs }) and asking twice is the same as asking once. An optional body
 * { pokerHandId } lets a phone that is behind say which hand it is looking at.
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

  let pokerHandId: string | undefined;
  try {
    const body = (await request.json()) as Record<string, unknown> | null;
    if (body && typeof body.pokerHandId === "string") pokerHandId = body.pokerHandId;
  } catch {
    // No body (or not JSON) is fine: the body only narrows the request.
  }

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const table = await repo.getTableById(pokerTableId);
    if (!table) {
      return NextResponse.json({ error: "No poker table exists for this id." }, { status: 404 });
    }
    const seats = await repo.listSeatsForTable(pokerTableId);
    if (bearerToken !== table.hostToken && !seats.some((s) => s.participantToken === bearerToken)) {
      throw new PokerTableAccessDeniedError();
    }

    const result = await timeOutTurn(repo, pokerTableId, { pokerHandId });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof PokerTableNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof PokerTableAccessDeniedError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }

    console.error("TIME_OUT_TURN failed:", err);
    return NextResponse.json({ error: "Failed to time out the turn." }, { status: 500 });
  }
}
