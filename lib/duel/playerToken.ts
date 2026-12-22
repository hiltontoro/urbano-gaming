import { createHash, randomBytes } from "node:crypto";

/**
 * A duel player has no account: an opaque token, handed out once on create or
 * join, is what proves which seat is theirs. Only its SHA-256 is stored, so a
 * database read never yields a usable credential.
 */
export function newPlayerToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashPlayerToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
