import { handleAct, handleClose, handleRead } from "@/lib/level33/rehearsal/http";

/**
 * GET /api/level33/rooms/:code — what the member holding X-Level33-Token may see.
 * POST /api/level33/rooms/:code — one action of that member.
 * DELETE /api/level33/rooms/:code — whoever opened it closes it and everything is erased.
 * 404 unless the rooms are switched on (see lib/level33/rehearsal/http.ts).
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: { code: string } }) {
  return handleRead(request, params.code);
}

export async function POST(request: Request, { params }: { params: { code: string } }) {
  return handleAct(request, params.code);
}

export async function DELETE(request: Request, { params }: { params: { code: string } }) {
  return handleClose(request, params.code);
}
