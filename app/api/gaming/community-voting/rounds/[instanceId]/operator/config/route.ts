import { getOperatorConfig, saveOperatorConfig } from "@/lib/gaming/communityVoting/contest/configuredOperations";
import { handle, json, operatorContext, readJson } from "@/lib/gaming/communityVoting/rounds/http";

/**
 * GET/PUT /api/gaming/community-voting/rounds/[instanceId]/operator/config — the definition of the contest this round belongs to.
 *
 * GET answers the contest's name, time zone, categories (key, position, kind, name, prompt, round), whether registration has opened (`frozen`), whether it is
 * complete and what is missing, and the fixed retention. A legacy contest answers its constants with `legacy: true` and `frozen: true`.
 * PUT edits a DRAFT: { name?, timeZone?, categories?: [{ categoryKey, displayName?, prompt? }] }. The set of categories, their kinds and their positions are
 * fixed when the contest is created; retention is not configurable (a request that names it is refused). Once registration has opened the contest is frozen.
 *
 * Credentials, as every operator route: the Session's host token (`x-host-token`) and the bearer of the contest's operator. The answer is never cached.
 */
export async function GET(request: Request, { params }: { params: { instanceId: string } }) {
  return handle("GET_CONTEST_CONFIG", request, async (env) => json(await getOperatorConfig(env.repo, await operatorContext(env, params.instanceId))));
}

export async function PUT(request: Request, { params }: { params: { instanceId: string } }) {
  return handle("SAVE_CONTEST_CONFIG", request, async (env) => {
    const ctx = await operatorContext(env, params.instanceId);
    return json(await saveOperatorConfig(env.repo, ctx, await readJson(request)));
  });
}
