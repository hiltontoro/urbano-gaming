import { createHash, randomBytes } from "node:crypto";

/**
 * A Party Room member proves who they are with an opaque token the server
 * hands out once, at join or create. Only its SHA-256 is stored, so a
 * database read never yields a usable credential (same posture as the
 * rest of the portal's tokens).
 */
export function newMemberToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashMemberToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
