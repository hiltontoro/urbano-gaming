import { captureEntryPhoto } from "@/lib/gaming/communityVoting/contest/configuredOperations";
import { handle, json, operatorContext, readJson } from "@/lib/gaming/communityVoting/rounds/http";
import { uploadEntryPhoto } from "@/lib/gaming/communityVoting/rounds/operations";
import { captureBody, captureStatus } from "@/lib/gaming/communityVoting/rounds/photoCapture";

/**
 * POST .../operator/entries/[entryId]/photo — body { fullImage, thumbImage } as base64 JPEG. The server re-parses both and rebuilds them WITHOUT any
 * EXIF/GPS/comment data before storing.
 *
 * A LEGACY contest keeps this contract exactly: 201 { photoId, fullSha256, thumbSha256 }.
 * A CONFIGURED contest CAPTURES the photograph: the body also carries `captureId` (created once per intentional capture, reused in retries) and
 * `expectedPhotoId` (the photograph the client believed was current, or null). 201 { outcome: "APPLIED", photoId, fullSha256, thumbSha256 } for a new
 * photograph; 200 { outcome: "REPLAYED", photoId, isCurrent } for the repeat of an applied capture (nothing written, no bytes); 409 PHOTO_CHANGED when the
 * expected photograph is no longer the current one; 409 CAPTURE_KEY_REUSED when the capture id was used for something else.
 */
export async function POST(request: Request, { params }: { params: { instanceId: string; entryId: string } }) {
  return handle("UPLOAD_ROUND_PHOTO", request, async (env) => {
    const ctx = await operatorContext(env, params.instanceId);
    const body = await readJson(request);
    const facts = ctx.resolveContest ? await ctx.resolveContest() : { format: "LEGACY" as const };
    if (facts.format === "CONFIGURED") {
      const result = await captureEntryPhoto(env.repo, ctx, params.entryId, body);
      return json(captureBody(result), captureStatus(result));
    }
    return json(await uploadEntryPhoto(env.repo, ctx, params.entryId, body), 201);
  });
}
