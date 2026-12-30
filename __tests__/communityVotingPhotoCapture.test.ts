import { describe, expect, it } from "vitest";

import { CommunityVotingError } from "../lib/gaming/communityVoting/types";
import { captureBody, captureRequestSha256, captureStatus, lengthPrefix, parseCaptureFields } from "../lib/gaming/communityVoting/rounds/photoCapture";
import type { PhotoCaptureResult } from "../lib/gaming/communityVoting/rounds/photoCapture";

/** UG-IV-VOTING-NEW-EVENT-002 — the capture contract's pure part: the request's shape, its fingerprint and the shape of the answer. */

const ID = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-8888-4777-8666-555555555555";
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommunityVotingError);
    return (e as CommunityVotingError).code;
  }
  return null;
};

describe("the fields of a capture", () => {
  it("takes a capture id and the expected photograph, which may be an EXPLICIT null", () => {
    expect(parseCaptureFields({ captureId: ID, expectedPhotoId: OTHER })).toEqual({ captureId: ID, expectedPhotoId: OTHER });
    expect(parseCaptureFields({ captureId: ID, expectedPhotoId: null })).toEqual({ captureId: ID, expectedPhotoId: null });
  });

  it("refuses a missing or malformed capture id, and a missing (not null) or malformed expected photograph", () => {
    for (const bad of [{}, { expectedPhotoId: null }, { captureId: "x", expectedPhotoId: null }, { captureId: 5, expectedPhotoId: null }, { captureId: null, expectedPhotoId: null }]) {
      expect(code(() => parseCaptureFields(bad)), JSON.stringify(bad)).toBe("INVALID_REQUEST");
    }
    // leaving the field OUT is not the same as "there is no photograph": a client that forgot it cannot be taken for one that saw none
    expect(code(() => parseCaptureFields({ captureId: ID }))).toBe("INVALID_REQUEST");
    expect(code(() => parseCaptureFields({ captureId: ID, expectedPhotoId: undefined }))).toBe("INVALID_REQUEST");
    expect(code(() => parseCaptureFields({ captureId: ID, expectedPhotoId: "not-an-id" }))).toBe("INVALID_REQUEST");
    expect(code(() => parseCaptureFields({ captureId: ID, expectedPhotoId: 7 }))).toBe("INVALID_REQUEST");
  });
});

describe("the fingerprint of a capture's content", () => {
  const a = Buffer.from("full-image-bytes");
  const b = Buffer.from("thumb-bytes");

  it("is a SHA-256 of both decoded renditions, each preceded by its length in 8 bytes", () => {
    expect(captureRequestSha256(a, b)).toMatch(/^[0-9a-f]{64}$/);
    expect(captureRequestSha256(a, b)).toBe(captureRequestSha256(Uint8Array.from(a), Uint8Array.from(b)));
    expect(lengthPrefix(a)).toHaveLength(8);
    expect(lengthPrefix(a).readBigUInt64BE()).toBe(BigInt(a.length));
  });

  it("cannot be the same for two different pairs that concatenate alike", () => {
    const ab = Buffer.concat([a, b]);
    expect(captureRequestSha256(ab, Buffer.alloc(0))).not.toBe(captureRequestSha256(a, b));
    expect(captureRequestSha256(Buffer.from("ab"), Buffer.from("c"))).not.toBe(captureRequestSha256(Buffer.from("a"), Buffer.from("bc")));
    expect(captureRequestSha256(a, b)).not.toBe(captureRequestSha256(b, a));
    expect(captureRequestSha256(a, b)).not.toBe(captureRequestSha256(a, Buffer.from("thumb-bytez")));
  });
});

describe("the answer of a capture", () => {
  const applied: PhotoCaptureResult = { outcome: "APPLIED", photoId: ID, fullSha256: "a".repeat(64), thumbSha256: "b".repeat(64), isCurrent: true };
  const replayed: PhotoCaptureResult = { outcome: "REPLAYED", photoId: ID, fullSha256: "a".repeat(64), thumbSha256: "b".repeat(64), isCurrent: false };

  it("is 201 with the digests for a new photograph and 200 for a repeat", () => {
    expect(captureStatus(applied)).toBe(201);
    expect(captureStatus(replayed)).toBe(200);
    expect(captureBody(applied)).toEqual({ outcome: "APPLIED", photoId: ID, fullSha256: "a".repeat(64), thumbSha256: "b".repeat(64) });
  });

  it("carries, for a repeat, ONLY the fact and whether it is still current: no digest, no bytes, nothing to reopen", () => {
    expect(captureBody(replayed)).toEqual({ outcome: "REPLAYED", photoId: ID, isCurrent: false });
    expect(Object.keys(captureBody(replayed)).sort()).toEqual(["isCurrent", "outcome", "photoId"]);
  });
});
