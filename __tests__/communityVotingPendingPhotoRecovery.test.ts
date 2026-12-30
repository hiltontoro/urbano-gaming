import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { recoverPendingPhoto } from "../lib/gaming/communityVoting/rounds/operations";
import type { RoundsRepository } from "../lib/gaming/communityVoting/rounds/repository";
import type { OperatorContext, PendingPhotoThumbnail } from "../lib/gaming/communityVoting/rounds/types";
import { CommunityVotingError } from "../lib/gaming/communityVoting/types";

/**
 * The operation behind «Recuperar foto para revisión» — the domain's guards with a DOUBLE of the repository (no database, no network).
 * What the database decides (who may read, which photograph is current and pending, the preparation window) is proven against real Postgres in
 * communityVotingPendingPhotoRecovery.contract.test.ts and, through a real Next server and real Auth, in the routes contract. This file pins
 * what the operation itself owns: the shape of the request, the uniform refusal, the integrity check of what it is about to serve, and the
 * exact shape of what it answers. Everything is synthetic.
 */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ctx: OperatorContext = { instanceId: uuid(1), hostToken: "synthetic-host-token", operatorMemberId: uuid(2) };
const ENTRY = uuid(10);
const PHOTO = uuid(20);

/** A minimal, structurally valid JPEG envelope (SOI … EOI) of a chosen size. */
const jpegOf = (size: number, fill = 7) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(size - 4, fill), Buffer.from([0xff, 0xd9])]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const thumb = (over: Partial<PendingPhotoThumbnail> = {}): PendingPhotoThumbnail => {
  const bytes = over.bytes ?? jpegOf(900);
  return { photoId: PHOTO, contentType: "image/jpeg", bytes, sha256: sha(bytes), ...over };
};

function repoReturning(result: PendingPhotoThumbnail | null | Error) {
  const readPendingPhotoThumbnail = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { repo: { readPendingPhotoThumbnail } as unknown as RoundsRepository, readPendingPhotoThumbnail };
}
const expectDenied = async (promise: Promise<unknown>) => {
  await expect(promise).rejects.toBeInstanceOf(CommunityVotingError);
  await expect(promise).rejects.toMatchObject({ code: "PHOTO_NOT_FOUND" });
};

describe("recoverPendingPhoto — what it answers", () => {
  it("answers the photograph's id, its type and the thumbnail as plain base64 — and nothing else", async () => {
    const bytes = jpegOf(120_000);
    const { repo, readPendingPhotoThumbnail } = repoReturning(thumb({ bytes }));
    const out = await recoverPendingPhoto(repo, ctx, ENTRY, { photoId: PHOTO });
    expect(Object.keys(out).sort()).toEqual(["contentType", "photoId", "thumbnailBase64"]);
    expect(out.photoId).toBe(PHOTO);
    expect(out.contentType).toBe("image/jpeg");
    expect(out.thumbnailBase64).not.toMatch(/\s/);
    expect(Buffer.from(out.thumbnailBase64, "base64").equals(bytes)).toBe(true);
    // One read, with the verified context and the two ids — never a field the browser chose beyond them.
    expect(readPendingPhotoThumbnail).toHaveBeenCalledTimes(1);
    expect(readPendingPhotoThumbnail).toHaveBeenCalledWith({ ...ctx, entryId: ENTRY, photoId: PHOTO });
  });

  it("never carries the digest of an original, a contact, a host token or an operator id in the answer", async () => {
    const { repo } = repoReturning(thumb());
    const out = JSON.stringify(await recoverPendingPhoto(repo, ctx, ENTRY, { photoId: PHOTO }));
    expect(out).not.toContain(ctx.hostToken);
    expect(out).not.toContain(ctx.operatorMemberId);
    expect(out).not.toContain(ctx.instanceId);
    expect(out).not.toMatch(/whatsapp|contact|full|sha256|original/i);
  });
});

describe("recoverPendingPhoto — one uniform refusal", () => {
  it("turns 'nothing available' into the same PHOTO_NOT_FOUND whatever the reason was", async () => {
    const { repo } = repoReturning(null);
    const first = await recoverPendingPhoto(repo, ctx, ENTRY, { photoId: PHOTO }).catch((e) => e);
    const second = await recoverPendingPhoto(repo, ctx, uuid(11), { photoId: uuid(21) }).catch((e) => e);
    expect(first).toBeInstanceOf(CommunityVotingError);
    expect(first.code).toBe("PHOTO_NOT_FOUND");
    expect(second.code).toBe(first.code);
    expect(second.message).toBe(first.message);
    // The message says nothing about candidacies, states, categories or contests.
    expect(first.message).not.toMatch(/withdrawn|hidden|replaced|rejected|approved|closed|expired|category|contest|candidac|entry/i);
  });

  it("refuses a photograph whose bytes do not match their stored digest, are not a JPEG or are oversized — it never serves them", async () => {
    const good = jpegOf(900);
    const cases: Array<[string, PendingPhotoThumbnail]> = [
      ["a digest that does not match the bytes", thumb({ bytes: good, sha256: sha(jpegOf(901)) })],
      ["bytes that are not a JPEG", thumb({ bytes: Buffer.from("not an image at all") })],
      ["a JPEG without its end marker", thumb({ bytes: Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(200, 1)]) })],
      ["an oversized thumbnail", thumb({ bytes: jpegOf(150_001) })],
      ["a content type that is not image/jpeg", thumb({ bytes: good, contentType: "text/html" })],
      ["empty bytes", thumb({ bytes: Buffer.alloc(0) })],
    ];
    for (const [label, row] of cases) {
      await expectDenied(recoverPendingPhoto(repoReturning(row).repo, ctx, ENTRY, { photoId: PHOTO })).catch((e) => {
        throw new Error(`${label}: ${e.message}`);
      });
    }
  });

  it("refuses an answer for a different photograph than the one asked for", async () => {
    const { repo } = repoReturning(thumb({ photoId: uuid(99) }));
    await expectDenied(recoverPendingPhoto(repo, ctx, ENTRY, { photoId: PHOTO }));
  });
});

describe("recoverPendingPhoto — the request's shape, checked before the database is touched", () => {
  it("refuses a malformed entry id or photograph id without calling the repository", async () => {
    const { repo, readPendingPhotoThumbnail } = repoReturning(thumb());
    await expectDenied(recoverPendingPhoto(repo, ctx, "not-a-uuid", { photoId: PHOTO }));
    await expectDenied(recoverPendingPhoto(repo, ctx, undefined, { photoId: PHOTO }));
    await expect(recoverPendingPhoto(repo, ctx, ENTRY, { photoId: "nope" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(recoverPendingPhoto(repo, ctx, ENTRY, { photoId: 42 })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(recoverPendingPhoto(repo, ctx, ENTRY, {})).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(recoverPendingPhoto(repo, ctx, ENTRY, null)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(recoverPendingPhoto(repo, ctx, ENTRY, [PHOTO])).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(readPendingPhotoThumbnail).not.toHaveBeenCalled();
  });

  it("refuses any extra field: a credential or an id of another object is never read from the body", async () => {
    const { repo, readPendingPhotoThumbnail } = repoReturning(thumb());
    for (const extra of [{ hostToken: "x" }, { operatorMemberId: uuid(3) }, { instanceId: uuid(4) }, { entryId: uuid(5) }, { variant: "full" }]) {
      await expect(recoverPendingPhoto(repo, ctx, ENTRY, { photoId: PHOTO, ...extra })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    }
    expect(readPendingPhotoThumbnail).not.toHaveBeenCalled();
  });
});

describe("recoverPendingPhoto — authority failures keep their own meaning", () => {
  it("lets the database's refusals through unchanged instead of disguising them as 'not found'", async () => {
    for (const code of ["OPERATOR_REQUIRED", "INSTANCE_NOT_FOUND", "NOT_A_CATEGORY_ROUND"] as const) {
      const failure = new CommunityVotingError(code, "synthetic");
      const { repo } = repoReturning(failure);
      await expect(recoverPendingPhoto(repo, ctx, ENTRY, { photoId: PHOTO })).rejects.toBe(failure);
    }
    const other = new Error("synthetic infrastructure failure");
    await expect(recoverPendingPhoto(repoReturning(other).repo, ctx, ENTRY, { photoId: PHOTO })).rejects.toBe(other);
  });

  it("writes nothing to the console: an image, a token or an id is never logged by the operation", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    try {
      await recoverPendingPhoto(repoReturning(thumb()).repo, ctx, ENTRY, { photoId: PHOTO });
      await recoverPendingPhoto(repoReturning(null).repo, ctx, ENTRY, { photoId: PHOTO }).catch(() => undefined);
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
