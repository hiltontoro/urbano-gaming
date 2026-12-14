import type { ImpostorMatch } from "../../impostor/types";
import type { Match } from "../../papelitos/types";
import { PartyRoomError } from "../partyRoom";

const STATUSES = new Set(["SETUP", "PLAYING", "FINISHED", "CANCELLED"]);

/**
 * What a stored match must always look like, whatever the engine did
 * before. These are the same few structural rules the database enforces as
 * check constraints on papelitos_matches (the backstop), kept here so the
 * in-memory repository and the Supabase repository refuse a bad state with
 * the same typed error before a database ever sees it:
 *
 * - id and roomId are the row's own (a state cannot be saved under another match);
 * - SL-6: a finished or cancelled match holds no slip text and no authorship;
 * - SL-5: a started match holds no authorship; a match in setup has no jar.
 *
 * It decides nothing about how the game is played; that stays in the engine.
 */
export function assertStorableMatch(match: Match, expected: { id: string; roomId: string }): void {
  if (match.id !== expected.id || match.roomId !== expected.roomId) {
    throw new PartyRoomError("INVALID_MATCH_STATE", "match identity differs from the stored row");
  }
  if (!STATUSES.has(match.status)) {
    throw new PartyRoomError("INVALID_MATCH_STATE", "unknown status");
  }
  const hasSlips = match.slips.length > 0;
  const hasSubmissions = Object.keys(match.submissions).length > 0;
  if ((match.status === "FINISHED" || match.status === "CANCELLED") && (hasSlips || hasSubmissions)) {
    throw new PartyRoomError("INVALID_MATCH_STATE", "slip texts must be gone once the match is over");
  }
  if (match.status === "SETUP" && hasSlips) {
    throw new PartyRoomError("INVALID_MATCH_STATE", "no jar exists before the match starts");
  }
  if (match.status === "PLAYING" && hasSubmissions) {
    throw new PartyRoomError("INVALID_MATCH_STATE", "authorship must be gone once the match starts");
  }
}

/** The same structural rules the database puts on party_game_matches. */
export function assertStorableImpostorMatch(match: ImpostorMatch, expected: { id: string; roomId: string }): void {
  if (match.id !== expected.id || match.roomId !== expected.roomId) {
    throw new PartyRoomError("INVALID_MATCH_STATE", "match identity differs from the stored row");
  }
  if (!["PLAYING", "FINISHED", "CANCELLED"].includes(match.status)) {
    throw new PartyRoomError("INVALID_MATCH_STATE", "unknown status");
  }
}
