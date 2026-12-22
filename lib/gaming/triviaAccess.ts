import { identityClient, identityReply } from "./quickEntry";
import { hasVerifiedEmail } from "./emailOwnership";

export async function triviaHostAccess(request: Request, sessionId?: string): Promise<Response | null> {
  try {
    const client = identityClient();
    const token = (request.headers.get("x-urbano-authorization") ?? request.headers.get("authorization"))?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return identityReply({ code: "SIGN_IN_REQUIRED", error: "Iniciá sesión para organizar Trivia." }, 401);
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user) return identityReply({ code: "SIGN_IN_REQUIRED" }, 401);
    if (!hasVerifiedEmail(data.user)) return identityReply({ code: "VERIFIED_EMAIL_REQUIRED", error: "Verificá tu correo para organizar Trivia." }, 403);
    const member = await client.from("gaming_members").select("gaming_member_id").eq("auth_user_id", data.user.id).maybeSingle();
    if (member.error) throw member.error;
    if (!member.data) return identityReply({ code: "TRIVIA_ORGANIZER_REQUIRED" }, 403);
    const grant = await client.from("trivia_host_authorizations").select("gaming_member_id, expires_at").eq("gaming_member_id", member.data.gaming_member_id).is("revoked_at", null).maybeSingle();
    if (grant.error) throw grant.error;
    if (!grant.data || (grant.data.expires_at && Date.parse(grant.data.expires_at) <= Date.now())) return identityReply({ code: "TRIVIA_ORGANIZER_REQUIRED", error: "Necesitás autorización de URBANO para organizar una Trivia Night." }, 403);
    if (sessionId) {
      const owner = await client.from("gaming_room_owners").select("auth_user_id").eq("room_kind", "SESSION").eq("room_id", sessionId).maybeSingle();
      if (owner.error) throw owner.error;
      if (owner.data?.auth_user_id !== data.user.id) return identityReply({ code: "TRIVIA_ORGANIZER_REQUIRED" }, 403);
    }
    return null;
  } catch { return identityReply({ code: "TRIVIA_ACCESS_UNAVAILABLE" }, 503); }
}

export async function guardTriviaHostCommand(request: Request, sessionId: string): Promise<Response | null> {
  try {
    const session = await identityClient().from("sessions").select("declared_capabilities").eq("session_id", sessionId).maybeSingle();
    if (session.error) throw session.error;
    return session.data?.declared_capabilities?.includes("TRIVIA") ? triviaHostAccess(request, sessionId) : null;
  } catch { return identityReply({ code: "TRIVIA_ACCESS_UNAVAILABLE" }, 503); }
}

/** A seat credential and a current account are both required. The account must own that exact seat. */
export async function guardTriviaPlayer(request: Request, sessionId: string, participantToken?: string): Promise<Response | null> {
  try {
    const client = identityClient();
    const session = await client.from("sessions").select("declared_capabilities").eq("session_id", sessionId).maybeSingle();
    if (session.error) throw session.error;
    if (!session.data?.declared_capabilities?.includes("TRIVIA")) return null;
    const auth = request.headers.get("x-urbano-authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!auth) return identityReply({ code: "TRIVIA_ACCOUNT_REQUIRED", error: "Iniciá sesión con tu cuenta URBANO para jugar Trivia." }, 401);
    const user = await client.auth.getUser(auth);
    if (user.error || !user.data.user) return identityReply({ code: "TRIVIA_ACCOUNT_REQUIRED" }, 401);
    const member = await client.from("gaming_members").select("gaming_member_id").eq("auth_user_id", user.data.user.id).maybeSingle();
    if (member.error) throw member.error;
    if (!member.data) return identityReply({ code: "PROFILE_INCOMPLETE" }, 403);
    if (participantToken) {
      const seat = await client.from("participants").select("gaming_member_id").eq("session_id", sessionId).eq("participant_token", participantToken).maybeSingle();
      if (seat.error) throw seat.error;
      if (seat.data?.gaming_member_id !== member.data.gaming_member_id) return identityReply({ code: "TRIVIA_SEAT_NOT_OWNED" }, 403);
    }
    return null;
  } catch { return identityReply({ code: "TRIVIA_ACCESS_UNAVAILABLE" }, 503); }
}
