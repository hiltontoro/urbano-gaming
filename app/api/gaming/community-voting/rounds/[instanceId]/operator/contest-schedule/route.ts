import { getContestSchedule, saveContestSchedule } from "@/lib/gaming/communityVoting/contest/configuredOperations";
import { handle, json, operatorContext, readJson } from "@/lib/gaming/communityVoting/rounds/http";

/**
 * GET/PUT /api/gaming/community-voting/rounds/[instanceId]/operator/contest-schedule — the ONE schedule of a configured contest.
 *
 * Times are local to the contest's time zone: `YYYY-MM-DDTHH:mm`, with no seconds and no Z, and the UTC offset (`+HH:MM`) only to choose between the two
 * instants of a repeated hour (a `+` in a query string must be percent-encoded). A time that does not exist or is ambiguous is refused, never adjusted.
 * GET with no parameters reads the saved schedule; GET with the four times is a PREVIEW that saves nothing (and shows the deletion date).
 * PUT saves all four, for every category, in one transaction. Neither opens anything; once registration has opened the schedule is frozen.
 * PUT says in `timeZone` the zone the times were reviewed in (a preview may say it too): if it is no longer the contest's zone, the answer is
 * TIME_ZONE_CHANGED and nothing is saved; the database checks it again, under its locks, when it writes.
 */
export async function GET(request: Request, { params }: { params: { instanceId: string } }) {
  return handle("GET_CONTEST_SCHEDULE", request, async (env) => {
    const ctx = await operatorContext(env, params.instanceId);
    return json(await getContestSchedule(env.repo, ctx, new URL(request.url).searchParams));
  });
}

export async function PUT(request: Request, { params }: { params: { instanceId: string } }) {
  return handle("SAVE_CONTEST_SCHEDULE", request, async (env) => {
    const ctx = await operatorContext(env, params.instanceId);
    return json(await saveContestSchedule(env.repo, ctx, await readJson(request)));
  });
}
