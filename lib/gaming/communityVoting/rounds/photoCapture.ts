import { createHash } from "node:crypto";

import { CommunityVotingError, isUuidLike } from "../types";

/**
 * The capture contract of the station (pure; the database is the authority, this module owns only the SHAPE of a request and the fingerprint).
 *
 * A photograph of a configured contest is not "uploaded", it is CAPTURED: the client invents a capture id ONCE per intentional capture and reuses it in
 * its retries, and it says which photograph it believes is current (the expected photograph; null when there is none). The server fingerprints the
 * content it received BEFORE it re-encodes it, and the database answers a repeat from its ledger, writing nothing.
 */

/** APPLIED: a new photograph was stored. REPLAYED: this capture had already been applied; nothing was written and no bytes are returned. */
export type CaptureOutcome = "APPLIED" | "REPLAYED";

export interface PhotoCaptureResult {
  outcome: CaptureOutcome;
  photoId: string;
  fullSha256: string;
  thumbSha256: string;
  /** Whether that photograph is STILL the candidacy's newest and still has its bytes. A replay of a replaced capture says false: it never makes it valid again. */
  isCurrent: boolean;
}

export interface CaptureFields {
  captureId: string;
  expectedPhotoId: string | null;
}

const invalid = (message: string) => new CommunityVotingError("INVALID_REQUEST", message);

/**
 * The capture fields of a request body. `captureId` is a UUID. `expectedPhotoId` is a UUID or an EXPLICIT null; leaving it out is refused, so a client
 * that forgot it cannot be taken for one that saw no photograph.
 */
export function parseCaptureFields(body: Record<string, unknown>): CaptureFields {
  if (!isUuidLike(body.captureId)) throw invalid("captureId must be an id the client creates once per capture.");
  if (!("expectedPhotoId" in body)) throw invalid("expectedPhotoId must be the current photograph's id, or null when there is none.");
  const expected = body.expectedPhotoId;
  if (expected !== null && !isUuidLike(expected)) throw invalid("expectedPhotoId must be the current photograph's id, or null when there is none.");
  return { captureId: body.captureId as string, expectedPhotoId: (expected as string | null) ?? null };
}

/** 8 bytes, big endian: the length of what follows, so that two different pairs of images can never produce the same input by concatenation. */
export function lengthPrefix(bytes: Uint8Array): Buffer {
  const prefix = Buffer.alloc(8);
  prefix.writeBigUInt64BE(BigInt(bytes.length));
  return prefix;
}

/** SHA-256 of the two DECODED renditions, each preceded by its length (computed by the server before it re-encodes them). */
export function captureRequestSha256(full: Uint8Array, thumb: Uint8Array): string {
  return createHash("sha256").update(lengthPrefix(full)).update(full).update(lengthPrefix(thumb)).update(thumb).digest("hex");
}

/** The HTTP status of a capture answer: a new photograph is 201; a repeat of an applied capture is 200. */
export function captureStatus(result: Pick<PhotoCaptureResult, "outcome">): 200 | 201 {
  return result.outcome === "APPLIED" ? 201 : 200;
}

/** The body of a capture answer. A replay carries ONLY the fact and whether it is still current: no digests, no bytes. */
export function captureBody(result: PhotoCaptureResult): Record<string, unknown> {
  return result.outcome === "APPLIED"
    ? { outcome: "APPLIED", photoId: result.photoId, fullSha256: result.fullSha256, thumbSha256: result.thumbSha256 }
    : { outcome: "REPLAYED", photoId: result.photoId, isCurrent: result.isCurrent };
}
