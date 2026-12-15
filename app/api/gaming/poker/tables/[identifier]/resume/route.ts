import { NextResponse } from "next/server";
import { signedInHost } from "@/lib/gaming/hostSignIn";
import { SupabaseRoomOwnerRepository } from "@/lib/gaming/roomOwners";
import { resumeTable } from "@/lib/gaming/poker/resumeTable";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { PokerNoOpenTableError } from "@/lib/gaming/poker/types";

/**
 * POST /api/gaming/poker/tables/[identifier]/resume — RESUME_TABLE
 *
 * [identifier] is the poker_table_id. The bearer token is a signed-in
 * ACCOUNT token, not a table token: the account that opened the table gets
 * its host token (and its own seat) back, on any phone. Apart from table
 * creation, nothing else returns a host token. Never cached.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(
  request: Request,
  { params }: { params: { identifier: string } }
) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500, headers: NO_STORE }
    );
  }

  const host = await signedInHost(request, supabaseUrl, supabaseServiceKey);
  if (host.refusal) {
    host.refusal.headers.set("Cache-Control", "no-store");
    return host.refusal;
  }

  try {
    const result = await resumeTable(
      {
        owners: new SupabaseRoomOwnerRepository(supabaseUrl, supabaseServiceKey),
        poker: new SupabasePokerRepository(supabaseUrl, supabaseServiceKey),
      },
      host.authUserId,
      params.identifier
    );
    return NextResponse.json(result, { status: 200, headers: NO_STORE });
  } catch (err) {
    if (err instanceof PokerNoOpenTableError) {
      return NextResponse.json({ error: err.message }, { status: 404, headers: NO_STORE });
    }

    console.error("RESUME_TABLE failed:", err);
    return NextResponse.json(
      { error: "Failed to retrieve poker table state." },
      { status: 500, headers: NO_STORE }
    );
  }
}
