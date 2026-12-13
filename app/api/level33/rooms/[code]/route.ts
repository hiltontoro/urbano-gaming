import { handleAct, handleRead } from "@/lib/level33/rehearsal/http";

/**
 * GET /api/level33/rooms/:code — what the member holding X-Level33-Token may see.
 * POST /api/level33/rooms/:code — one action of that member.
 * Local rehearsal only (404 unless LEVEL33_REHEARSAL=1).
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: { code: string } }) {
  return handleRead(request, params.code);
}

export async function POST(request: Request, { params }: { params: { code: string } }) {
  return handleAct(request, params.code);
}
