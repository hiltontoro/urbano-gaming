import { NextResponse } from "next/server";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { leaveTable } from "@/lib/gaming/poker/leaveTable";
import { PokerSeatLockedError, PokerTableAccessDeniedError, PokerTableClosedError, PokerTableNotFoundError } from "@/lib/gaming/poker/types";

/**
 * POST /api/gaming/poker/tables/[identifier]/leave — LEAVE_POKER_TABLE
 *
 * A player takes their own seat away, until the table deals its first hand (see lib/gaming/poker/leaveTable.ts). Only the seat's
 * OWN token works — the seat is always the token's, never named in the request — and the creator's host token (not a seat) has
 * nothing to leave. After the first hand: 409 and the seat stays. A table that has ended: 409 too.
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

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const result = await leaveTable(repo, pokerTableId, bearerMatch[1]);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof PokerTableNotFoundError) {
      return NextResponse.json({ error: "No poker table exists for this id." }, { status: 404 });
    }
    if (err instanceof PokerTableAccessDeniedError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof PokerSeatLockedError) {
      return NextResponse.json({ error: err.message, code: "SEAT_LOCKED" }, { status: 409 });
    }
    if (err instanceof PokerTableClosedError) {
      return NextResponse.json({ error: "This table has ended.", code: "TABLE_CLOSED" }, { status: 409 });
    }
    // A database that does not have the function yet (its migration is applied by hand): say so plainly instead of a bare 500.
    if (typeof (err as { code?: unknown } | null)?.code === "string" && ["PGRST202", "42883"].includes((err as { code: string }).code)) {
      return NextResponse.json({ error: "Leaving a table is not available yet." }, { status: 503 });
    }

    console.error("LEAVE_POKER_TABLE failed:", err);
    return NextResponse.json({ error: "Failed to leave the table." }, { status: 500 });
  }
}
