import { withPartyEnv } from "@/lib/party/http/env";
import { removeMember } from "@/lib/party/http/handlers";

/** DELETE /api/party/room/members/[memberId] — REMOVE_PARTY_MEMBER (host only). */
export async function DELETE(request: Request, { params }: { params: { memberId: string } }) {
  return withPartyEnv((env) => removeMember(env, request, params.memberId));
}
