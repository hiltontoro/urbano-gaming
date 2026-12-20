import { asGovernance, answer, readObject } from "@/lib/gaming/adminAccess/http";
import { decideAccessRequest } from "@/lib/gaming/adminAccess/adminAccess";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

/**
 * POST /api/gaming/admin-access/review/[requestId]/decide — approve or reject. The reviewer is always the verified caller, an active
 * Product Governance holder, and never the author of the request (the database refuses that). Approving grants OPERATIONAL authority
 * in the same transaction.
 */
export async function POST(request: Request, { params }: { params: { requestId: string } }) {
  return asGovernance(request, async (memberId, repo) => {
    const body = await readObject(request);
    if (!body) return answer({ error: "Request body must be a JSON object." }, 400);
    const decided = await decideAccessRequest(repo, memberId, params.requestId, body.decision, body.reason);
    return answer({ request: decided });
  });
}
