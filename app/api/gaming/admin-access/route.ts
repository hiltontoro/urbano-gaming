import { asMember, answer, readObject } from "@/lib/gaming/adminAccess/http";
import { submitAccessRequest } from "@/lib/gaming/adminAccess/adminAccess";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

/** GET /api/gaming/admin-access — the caller's own most recent request for portal access, or null. */
export async function GET(request: Request) {
  return asMember(request, async (memberId, repo) => answer({ request: await repo.latestFor(memberId) }));
}

/** POST /api/gaming/admin-access — ask for access. The person is always the verified caller; the body carries only what they say. */
export async function POST(request: Request) {
  return asMember(request, async (memberId, repo) => {
    const body = await readObject(request);
    if (!body) return answer({ error: "Request body must be a JSON object." }, 400);
    const created = await submitAccessRequest(repo, memberId, body);
    return answer({ request: created }, 201);
  });
}
