import { MAX_CLAIMS, PUZZLE_GAMES, type CompletionClaim } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The claims in a save request, or null when the request is not 1 to MAX_CLAIMS well-formed ones. Nothing else in the body is read. */
export function readClaims(body: unknown): CompletionClaim[] | null {
  const claims = (body as { claims?: unknown } | null)?.claims;
  if (!Array.isArray(claims) || claims.length === 0 || claims.length > MAX_CLAIMS) return null;
  const read: CompletionClaim[] = [];
  for (const claim of claims) {
    const game = PUZZLE_GAMES.find((name) => name === claim?.game);
    if (!game || typeof claim.attemptId !== "string" || !UUID.test(claim.attemptId)) return null;
    read.push({ game, attemptId: claim.attemptId });
  }
  return read;
}
