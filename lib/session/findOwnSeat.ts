import type { SessionRepository } from "./db/sessionRepository";
import type { JoinSessionResult, SessionRecord } from "./types";

/**
 * The seat an account already holds in this session, in the shape JOIN_SESSION answers with.
 *
 * The participant token lives in one tab, so a player who opens the room again from another one would otherwise be told their
 * own name is taken. This only reads: no write and no event, whatever the session's state. A guest's seat carries no account
 * and is never matched.
 */
export async function findOwnSeat(
  repo: SessionRepository,
  session: SessionRecord,
  gamingMemberId: string
): Promise<JoinSessionResult | null> {
  if (!gamingMemberId) return null;
  const participants = await repo.getParticipantsForSession(session.sessionId);
  const own = participants.find((participant) => participant.gamingMemberId === gamingMemberId);
  if (!own) return null;
  return {
    participantId: own.participantId,
    participantToken: own.participantToken,
    sessionId: session.sessionId,
    sessionState: session.state,
    displayName: own.displayName,
    gamingMemberId,
  };
}
