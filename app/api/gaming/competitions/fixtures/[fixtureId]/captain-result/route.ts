import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getSupabaseCredentials, requireCompetitionsSchemaReady, requireGamingMember } from "@/lib/gaming/competitions/httpAuth";
import { parseCaptainMatchReport, parseCaptainMatchScore } from "@/lib/gaming/competitions/lifetimeMatches";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store, max-age=0" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
const failures: Record<string, [number, string]> = {
  CAPTAIN_MATCH_NOT_OPEN: [409, "This match is not open for reports."],
  CAPTAIN_REPORT_EXISTS: [409, "Your team already reported this match."],
  CAPTAIN_REPORT_NOT_INDEPENDENT: [409, "Each team needs its own captain's report."],
  CAPTAIN_REPORT_ROSTER_INVALID: [400, "Select at least four different players from your team's frozen roster."],
  CAPTAIN_DATE_INVALID: [409, "This date change could not be saved. Check the date or refresh the request."],
  CAPTAIN_DATE_REQUIRED: [409, "Reports open on the assigned match date once any date request is decided."],
  CAPTAIN_CORRECTION_NEEDS_REVIEW: [409, "The next match already has a report or result. URBANO must review the correction."],
  CAPTAIN_RECOVERY_UNAVAILABLE: [409, "The host can recover this match after its assigned date if a team has not reported."],
  CAPTAIN_RESOLUTION_INVALID: [409, "Confirm a disputed report or enter the official score and explain your decision."],
  CAPTAIN_GOAL_INVALID: [400, "Select a player who took part for your team."],
  CAPTAIN_GOAL_LIMIT: [409, "All of your team's official goals already have a scorer."],
};

async function handle(request: Request, fixtureId: string, write: boolean) {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) { unavailable.headers.set("Cache-Control", headers["Cache-Control"]); return unavailable; }
  const credentials = getSupabaseCredentials();
  if (!credentials) return json({ error: "Results are temporarily unavailable." }, 500);
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) {
    auth.errorResponse.headers.set("Cache-Control", headers["Cache-Control"]);
    return auth.errorResponse;
  }
  const missing = () => json({ error: "Match report not available." }, 404);
  if (!uuid.test(fixtureId)) return missing();
  const db = createClient(credentials.url, credentials.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });
  const scope = { p_fixture: fixtureId, p_actor: auth.gamingMemberId };
  let name = "read_competition_captain_match";
  let args: Record<string, unknown> = scope;
  if (write) {
    try {
      const body: unknown = await request.json();
      if (typeof body === "object" && body !== null && "dateAction" in body && "matchDate" in body && "reason" in body && "requestId" in body) {
        if (Object.keys(body).length !== 4 || !["ASSIGN", "REQUEST", "APPROVE", "REJECT"].some((action) => action === body.dateAction)
          || (body.matchDate !== null && (typeof body.matchDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.matchDate)))
          || (body.requestId !== null && (typeof body.requestId !== "string" || !/^[1-9]\d{0,17}$/.test(body.requestId)))
          || (body.reason !== null && (typeof body.reason !== "string" || Array.from(body.reason).length > 280))) {
          return json({ error: "Enter a valid date or change request." }, 400);
        }
        name = "write_competition_captain_match_date";
        args = { ...scope, p_action: body.dateAction, p_date: body.matchDate, p_reason: body.reason, p_request: body.requestId };
      } else if (typeof body === "object" && body !== null && "goalId" in body && "scorerId" in body) {
        if (Object.keys(body).length !== 2 || typeof body.goalId !== "string" || !uuid.test(body.goalId)
          || typeof body.scorerId !== "string" || !uuid.test(body.scorerId)) {
          return json({ error: "Select a player who took part for your team." }, 400);
        }
        name = "add_competition_captain_goal";
        args = { ...scope, p_goal: body.goalId, p_scorer: body.scorerId };
      } else if (typeof body === "object" && body !== null && "forfeitingSide" in body && "reason" in body) {
        if (Object.keys(body).length !== 2 || (body.forfeitingSide !== "A" && body.forfeitingSide !== "B")
          || typeof body.reason !== "string" || !body.reason.trim() || Array.from(body.reason.trim()).length > 280) {
          return json({ error: "Choose the team that did not show and give a short reason." }, 400);
        }
        name = "write_competition_captain_match";
        args = { ...scope, p_a: null, p_b: null, p_shootout: null, p_participants: null,
          p_resolution: "FORFEIT_" + body.forfeitingSide, p_reason: body.reason.trim() };
      } else if (typeof body === "object" && body !== null && ("officialScore" in body || "correctedScore" in body) && "reason" in body) {
        const correction = "correctedScore" in body;
        const scoreInput = correction ? body.correctedScore : "officialScore" in body ? body.officialScore : null;
        if (Object.keys(body).length !== 2 || typeof body.reason !== "string" || !body.reason.trim()
          || Array.from(body.reason.trim()).length > 280 || typeof scoreInput !== "object"
          || scoreInput === null || Object.keys(scoreInput).length !== 3) {
          return json({ error: "Enter the official score and a short reason." }, 400);
        }
        let score;
        try {
          score = parseCaptainMatchScore(scoreInput as Record<string, unknown>);
        } catch {
          return json({ error: "Enter a valid official score and select the shootout winner if tied." }, 400);
        }
        name = correction ? "correct_competition_captain_match" : "write_competition_captain_match";
        args = { ...scope, p_a: score.teamAScore, p_b: score.teamBScore, p_shootout: score.shootoutWinner,
          p_reason: body.reason.trim(), ...(correction ? {} : { p_participants: null, p_resolution: "OFFICIAL" }) };
      } else if (typeof body === "object" && body !== null && "selectedReport" in body && "reason" in body) {
        if (Object.keys(body).length !== 2 || (body.selectedReport !== "A" && body.selectedReport !== "B")
          || typeof body.reason !== "string" || !body.reason.trim() || Array.from(body.reason.trim()).length > 280) {
          return json({ error: "Choose a report and give a short reason." }, 400);
        }
        name = "write_competition_captain_match";
        args = { ...scope, p_a: null, p_b: null, p_shootout: null, p_participants: null,
          p_resolution: body.selectedReport, p_reason: body.reason.trim() };
      } else {
        const report = parseCaptainMatchReport(body);
        name = "write_competition_captain_match";
        args = { ...scope, p_a: report.teamAScore, p_b: report.teamBScore, p_shootout: report.shootoutWinner,
          p_participants: report.participantIds,
          p_resolution: null, p_reason: null };
      }
    } catch {
      return json({ error: "Enter the score and at least four different players. Select the shootout winner if tied." }, 400);
    }
  }
  const { data, error } = await db.rpc(name, args);
  if (error) {
    const refusal = error.code === "P0001" && Object.prototype.hasOwnProperty.call(failures, error.message)
      ? failures[error.message] : null;
    return refusal ? json({ error: refusal[1] }, refusal[0]) : json({ error: "Could not load or save the match report." }, 500);
  }
  return data === null ? missing() : json(data);
}

export function GET(request: Request, { params }: { params: { fixtureId: string } }) {
  return handle(request, params.fixtureId, false);
}

export function POST(request: Request, { params }: { params: { fixtureId: string } }) {
  return handle(request, params.fixtureId, true);
}
