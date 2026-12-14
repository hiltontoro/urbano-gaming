import { NextResponse } from "next/server";
import { signedInHost } from "@/lib/gaming/hostSignIn";
import { closeMyRoom } from "@/lib/gaming/myRooms";
import { SupabaseRoomOwnerRepository } from "@/lib/gaming/roomOwners";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { SupabaseSessionRepository } from "@/lib/session/db/supabaseSessionRepository";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /api/gaming/my-rooms/close — CLOSE_MY_ROOM. Body: { kind, id }. */
export async function POST(request: Request) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }
  const host = await signedInHost(request, supabaseUrl, supabaseServiceKey);
  if (host.refusal) return host.refusal;

  const body = (await request.json().catch(() => null)) as { kind?: unknown; id?: unknown } | null;
  if (!body || (body.kind !== "SESSION" && body.kind !== "POKER_TABLE") || typeof body.id !== "string" || !ID.test(body.id)) {
    return NextResponse.json({ error: "kind and id are required." }, { status: 400 });
  }
  try {
    const outcome = await closeMyRoom(
      {
        owners: new SupabaseRoomOwnerRepository(supabaseUrl, supabaseServiceKey),
        sessions: new SupabaseSessionRepository(supabaseUrl, supabaseServiceKey),
        poker: new SupabasePokerRepository(supabaseUrl, supabaseServiceKey),
      },
      host.authUserId,
      { kind: body.kind, id: body.id }
    );
    if (outcome === "NOT_FOUND") return NextResponse.json({ error: "No such room." }, { status: 404 });
    if (outcome === "HAND_IN_PROGRESS") return NextResponse.json({ error: "A hand is in progress." }, { status: 409 });
    return NextResponse.json({ closed: true }, { status: 200 });
  } catch (err) {
    console.error("CLOSE_MY_ROOM failed:", err);
    return NextResponse.json({ error: "Failed to close the room." }, { status: 500 });
  }
}
