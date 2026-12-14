import { NextResponse } from "next/server";
import { signedInHost } from "@/lib/gaming/hostSignIn";
import { SupabaseRoomOwnerRepository } from "@/lib/gaming/roomOwners";

export const dynamic = "force-dynamic";

/** GET /api/gaming/my-rooms — LIST_MY_ROOMS. `available: false` when this server cannot keep the record yet. */
export async function GET(request: Request) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }
  const host = await signedInHost(request, supabaseUrl, supabaseServiceKey);
  if (host.refusal) return host.refusal;
  try {
    const rooms = await new SupabaseRoomOwnerRepository(supabaseUrl, supabaseServiceKey).openRooms(host.authUserId);
    return NextResponse.json({ available: true, rooms }, { status: 200 });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    // The table is not there yet (Postgres 42P01, PostgREST PGRST205).
    if (code === "42P01" || code === "PGRST205") return NextResponse.json({ available: false, rooms: [] }, { status: 200 });
    console.error("LIST_MY_ROOMS failed:", code ?? "unknown");
    return NextResponse.json({ error: "Failed to list rooms." }, { status: 500 });
  }
}
