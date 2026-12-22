import { asMember, answer } from "@/lib/gaming/adminAccess/http";
import { withdrawAccessRequest } from "@/lib/gaming/adminAccess/adminAccess";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

/** POST /api/gaming/admin-access/[requestId]/withdraw — the author takes back a request that is still open. */
export async function POST(request: Request, { params }: { params: { requestId: string } }) {
  return asMember(request, async (memberId, repo) => {
    await withdrawAccessRequest(repo, memberId, params.requestId);
    return answer({ ok: true });
  });
}
