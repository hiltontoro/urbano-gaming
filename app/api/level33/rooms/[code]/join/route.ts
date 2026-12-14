import { handleJoin } from "@/lib/level33/rehearsal/http";

/** POST /api/level33/rooms/:code/join — local rehearsal only (404 unless LEVEL33_REHEARSAL=1). */
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: { code: string } }) {
  return handleJoin(request, params.code);
}
