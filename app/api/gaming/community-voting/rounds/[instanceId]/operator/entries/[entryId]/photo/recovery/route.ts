import { handle, operatorContext, readJson, json } from "@/lib/gaming/communityVoting/rounds/http";
import { recoverPendingPhoto } from "@/lib/gaming/communityVoting/rounds/operations";

export const dynamic = "force-dynamic";

/**
 * POST .../operator/entries/[entryId]/photo/recovery — body `{ photoId }`. «Recuperar foto para revisión»: the designated operator's explicit, audited
 * request for the THUMBNAIL of the entry's current photograph while it is still pending review (PENDING_CONSENT or PENDING_REVIEW), for the person who
 * is still at the station. The caller needs the bearer of the Instance's current designated operator AND the Session's host token: the database
 * compares them, so knowing a code or holding a restored copy of the credentials is not enough.
 *
 * A POST on purpose, like the delivery contact: it is an act the database records, its answer is never cacheable, and neither the photograph's id nor a
 * credential ever sits in a URL. EVERY response of this route — the thumbnail and every refusal — is private and uncacheable. After authority, every
 * refusal is the same 404 PHOTO_NOT_FOUND (the public route's own text), so it says nothing of another candidacy. The public route
 * `photos/[alias]` is unchanged and still serves approved photographs only; recovering never consents, approves or publishes anything.
 */
export async function POST(request: Request, { params }: { params: { instanceId: string; entryId: string } }) {
  const response = await handle("RECOVER_PENDING_PHOTO", request, async (env) => {
    const ctx = await operatorContext(env, params.instanceId);
    return json(await recoverPendingPhoto(env.repo, ctx, params.entryId, await readJson(request)));
  });
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
