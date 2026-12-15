import { handlePhoto } from "@/lib/level33/rehearsal/http";

/**
 * GET /api/level33/rooms/:code/photos/:member — one selfie, for a member of
 * that room. Local rehearsal only (404 unless LEVEL33_REHEARSAL=1).
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: { code: string; member: string } }) {
  return handlePhoto(request, params.code, params.member);
}
