import { asGovernance, answer } from "@/lib/gaming/adminAccess/http";
import { parseReviewView } from "@/lib/gaming/adminAccess/adminAccess";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

/** GET /api/gaming/admin-access/review?view=PENDING|HISTORY — only for an active Product Governance holder. */
export async function GET(request: Request) {
  return asGovernance(request, async (_memberId, repo) => {
    const view = parseReviewView(new URL(request.url).searchParams.get("view"));
    return answer({ requests: await repo.list(view) });
  });
}
