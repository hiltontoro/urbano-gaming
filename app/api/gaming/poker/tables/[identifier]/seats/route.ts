import { NextResponse } from "next/server";
import { getTableSeats } from "@/lib/gaming/poker/getTableSeats";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { PokerTableNotFoundError } from "@/lib/gaming/poker/types";

/**
 * GET /api/gaming/poker/tables/[identifier]/seats — GET_TABLE_SEATS
 *
 * [identifier] is the room code here, as in .../join. No token: anyone
 * with the code may see which chairs are taken and by what name, and
 * nothing else (see getTableSeats.ts). Never cached: a chair can be taken
 * at any moment.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(
  _request: Request,
  { params }: { params: { identifier: string } }
) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const result = await getTableSeats(repo, params.identifier);
    return NextResponse.json(result, { status: 200, headers: NO_STORE });
  } catch (err) {
    if (err instanceof PokerTableNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404, headers: NO_STORE });
    }

    console.error("GET_TABLE_SEATS failed:", err);
    return NextResponse.json(
      { error: "Failed to retrieve poker table state." },
      { status: 500 }
    );
  }
}
