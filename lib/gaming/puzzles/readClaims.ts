import { isEntries, MAX_SECONDS } from "../../sudoku/levels";
import { isPath, isSeed } from "../../sumazo/solo";
import { MAX_CLAIMS, MAX_LEVEL_MOVES, MAX_RUN_MOVES, type CompletionClaim } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One well-formed claim, or null. Only the fields of its kind are kept. */
function readClaim(claim: any): CompletionClaim | null {
  if (claim?.game === "towers" || claim?.game === "rutas") {
    return typeof claim.attemptId === "string" && UUID.test(claim.attemptId) ? { game: claim.game, attemptId: claim.attemptId } : null;
  }
  if (claim?.game === "sudoku") {
    const { levelId, path, seconds } = claim;
    const timed = seconds !== undefined;
    if (typeof levelId !== "string" || levelId.length > 40 || !isEntries(path, MAX_LEVEL_MOVES)) return null;
    if (timed && !(Number.isInteger(seconds) && seconds >= 0 && seconds <= MAX_SECONDS)) return null;
    return timed ? { game: "sudoku", levelId, path, seconds } : { game: "sudoku", levelId, path };
  }
  if (claim?.game !== "sumazo") return null;
  if (claim.levelId !== undefined) {
    return typeof claim.levelId === "string" && claim.levelId.length <= 40 && isPath(claim.path, MAX_LEVEL_MOVES)
      ? { game: "sumazo", levelId: claim.levelId, path: claim.path }
      : null;
  }
  return isSeed(claim.seed) && isPath(claim.path, MAX_RUN_MOVES) ? { game: "sumazo", seed: claim.seed, path: claim.path } : null;
}

/** The claims in a save request, or null when the request is not 1 to MAX_CLAIMS well-formed ones. Nothing else in the body is read. */
export function readClaims(body: unknown): CompletionClaim[] | null {
  const claims = (body as { claims?: unknown } | null)?.claims;
  if (!Array.isArray(claims) || claims.length === 0 || claims.length > MAX_CLAIMS) return null;
  const read: CompletionClaim[] = [];
  for (const claim of claims) {
    const one = readClaim(claim);
    if (!one) return null;
    read.push(one);
  }
  return read;
}
