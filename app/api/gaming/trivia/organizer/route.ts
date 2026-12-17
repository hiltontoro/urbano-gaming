import { identityClient, identityReply, limitedIdentityBody } from "@/lib/gaming/quickEntry";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  try {
    const client = identityClient();
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    const auth = token ? await client.auth.getUser(token) : null;
    if (!auth?.data.user || auth.error) return identityReply({ code: "SIGN_IN_REQUIRED" }, 401);
    const member = await client.from("gaming_members").select("gaming_member_id").eq("auth_user_id", auth.data.user.id).maybeSingle();
    if (member.error) throw member.error;
    if (!member.data) return identityReply({ code: "PROFILE_INCOMPLETE" }, 403);
    if (request.method === "POST") {
      const body = await limitedIdentityBody(request);
      if (typeof body.venueName !== "string" || !body.venueName.trim() || body.venueName.length > 160) return identityReply({ code: "VENUE_REQUIRED" }, 400);
      const result = await client.from("trivia_host_requests").upsert({ gaming_member_id: member.data.gaming_member_id, venue_name: body.venueName.trim() }, { onConflict: "gaming_member_id", ignoreDuplicates: true });
      if (result.error) throw result.error;
      return identityReply({ submitted: true });
    }
    const result = await client.from("trivia_host_authorizations").select("expires_at").eq("gaming_member_id", member.data.gaming_member_id).is("revoked_at", null).maybeSingle();
    if (result.error) throw result.error;
    const ownRequest = await client.from("trivia_host_requests").select("state").eq("gaming_member_id", member.data.gaming_member_id).maybeSingle();
    if (ownRequest.error) throw ownRequest.error;
    return identityReply({ authorized: !!result.data && (!result.data.expires_at || Date.parse(result.data.expires_at) > Date.now()), requestState: ownRequest.data?.state ?? null });
  } catch { return identityReply({ code: "TRIVIA_ACCESS_UNAVAILABLE" }, 503); }
}
export const GET = handle;
export const POST = handle;
