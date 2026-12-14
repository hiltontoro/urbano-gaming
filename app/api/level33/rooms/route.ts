import { handleCreate } from "@/lib/level33/rehearsal/http";

/** POST /api/level33/rooms — local rehearsal only (404 unless LEVEL33_REHEARSAL=1). */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleCreate(request);
}
