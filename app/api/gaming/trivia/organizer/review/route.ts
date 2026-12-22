import { identityClient, identityReply, limitedIdentityBody } from "@/lib/gaming/quickEntry";
import { hasVerifiedEmail } from "@/lib/gaming/emailOwnership";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  try {
    const client = identityClient();
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    const auth = token ? await client.auth.getUser(token) : null;
    if (!auth?.data.user || auth.error) return identityReply({ code: "SIGN_IN_REQUIRED" }, 401);
    if (!hasVerifiedEmail(auth.data.user)) return identityReply({ code: "VERIFIED_EMAIL_REQUIRED" }, 403);
    const member = await client.from("gaming_members").select("gaming_member_id").eq("auth_user_id", auth.data.user.id).maybeSingle();
    if (member.error) throw member.error;
    if (!member.data) return identityReply({ code: "NOT_AUTHORIZED" }, 403);
    const authority = await client.from("authority_grants").select("authority_grant_id").eq("gaming_member_id", member.data.gaming_member_id).eq("authority_class", "PRODUCT_GOVERNANCE").is("revoked_at", null).limit(1);
    if (authority.error) throw authority.error;
    if (!authority.data?.length) return identityReply({ code: "NOT_AUTHORIZED" }, 403);
    if (request.method === "GET") {
      const result = await client.from("trivia_host_requests").select("request_id,gaming_member_id,venue_name,state,submitted_at").order("submitted_at", { ascending: false }).limit(100);
      if (result.error) throw result.error;
      // Contact details are available only after fresh governance authorization.
      const requests = [];
      for (const row of result.data ?? []) {
        const applicant = await client.from("gaming_members").select("auth_user_id,display_name").eq("gaming_member_id", row.gaming_member_id).maybeSingle();
        if (applicant.error) throw applicant.error;
        const account = applicant.data?.auth_user_id ? await client.auth.admin.getUserById(applicant.data.auth_user_id) : null;
        if (account?.error) throw account.error;
        requests.push({ request_id: row.request_id, venue_name: row.venue_name, state: row.state, submitted_at: row.submitted_at,
          applicant_name: applicant.data?.display_name ?? null, applicant_email: account?.data.user?.email ?? null,
          applicant_email_verified: account?.data.user ? hasVerifiedEmail(account.data.user) : false });
      }
      return identityReply({ requests });
    }
    const body = await limitedIdentityBody(request);
    if (typeof body.requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.requestId) || !["APPROVE", "REVOKE", "REJECT"].includes(String(body.decision))) return identityReply({ code: "INVALID_DECISION" }, 400);
    const result = await client.rpc("decide_trivia_host_request", { p_actor: member.data.gaming_member_id, p_request: body.requestId, p_decision: body.decision });
    if (result.error) throw result.error;
    return identityReply({ decided: true });
  } catch { return identityReply({ code: "TRIVIA_ACCESS_UNAVAILABLE" }, 503); }
}
export const GET = handle;
export const POST = handle;
