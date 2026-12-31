import { NextResponse } from "next/server";
import { getSupabaseCredentials, buildPredictionsRepo, requireGamingMember, statusForPredictionsError } from "@/lib/gaming/predictions/httpAuth";
import { toMemberQualificationView } from "@/lib/gaming/predictions/qualificationDetails";
import { buildSlotView } from "@/lib/gaming/predictions/timeSlot";
import { prizePublicCode } from "@/lib/gaming/redemption-station/publicCode";
import { NBA_PREDICTION_CONTRACT, nbaPredictionView } from "@/lib/gaming/predictions/nbaLadder";
import { THREE_LEVEL_PREDICTION_CONTRACT, isProgressiveContract, progressivePredictionView } from "@/lib/gaming/predictions/prizeLadder";

/**
 * GET /api/gaming/predictions/matches/[matchId]/mine — the caller's
 * own Prediction, current Evaluation (if the match has been
 * finalized), and Prize Qualification (if any) for this Match.
 * gamingMemberId always comes from the verified Authorization header
 * — there is no parameter through which a caller could read another
 * member's Prediction via this route. A progressive prediction is returned
 * in explicit form: a category the member did not attempt is absent, a
 * deliberate "none" is {kind: "NONE"}, and no bare null is exposed.
 */
export async function GET(
  request: Request,
  { params }: { params: { matchId: string } }
) {
  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }

  const authResult = await requireGamingMember(request, credentials);
  if ("errorResponse" in authResult) return authResult.errorResponse;

  const repo = buildPredictionsRepo(credentials);
  const prediction = await repo.getPredictionForMember(params.matchId, authResult.gamingMemberId);

  if (!prediction) {
    const slot = await buildSlotView(repo, params.matchId, authResult.gamingMemberId);
    return NextResponse.json({ prediction: null, evaluation: null, qualification: null, ...(slot ? { slot } : {}) });
  }

  const evaluation = await repo.getCurrentEvaluationForPrediction(prediction.predictionId);
  const qualification = evaluation
    ? await repo.getQualificationForEvaluation(evaluation.evaluationId)
    : null;

  // The code a winner shows at the counter: only while there is something to collect. A level-1 entry of the three-level contract is a
  // raffle ticket, not a prize. The code identifies; it redeems nothing without a signed-in employee of that business.
  const collectable =
    qualification !== null &&
    qualification.redeemedAt === null &&
    qualification.supersededAt === null &&
    qualification.fulfilledByPrizeQualificationId === null &&
    !(qualification.heldAt !== null && qualification.releasedAt === null) &&
    !(prediction.predictionContract === THREE_LEVEL_PREDICTION_CONTRACT && evaluation?.ladderLevel === 1);

  return NextResponse.json({
    prediction:
      prediction.predictionContract === NBA_PREDICTION_CONTRACT
        ? nbaPredictionView(prediction)
        : isProgressiveContract(prediction.predictionContract)
        ? progressivePredictionView(prediction)
        : prediction,
    evaluation,
    qualification: qualification ? {
      ...toMemberQualificationView(qualification),
      ...(collectable ? { code: prizePublicCode(qualification.prizeQualificationId) } : {}),
      ...(prediction.predictionContract === THREE_LEVEL_PREDICTION_CONTRACT
        ? { qualificationKind: evaluation?.ladderLevel === 1 ? "RAFFLE_ENTRY" : "PRIZE" }
        : {}),
    } : null,
  });
}

/**
 * DELETE — the caller removes their OWN prediction for this match, to choose another one of the same time slot. Only at a venue with that rule and
 * only while this match has not started; the server decides both. The member comes from the verified session, never from the request.
 */
export async function DELETE(
  request: Request,
  { params }: { params: { matchId: string } }
) {
  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }

  const authResult = await requireGamingMember(request, credentials);
  if ("errorResponse" in authResult) return authResult.errorResponse;

  try {
    await buildPredictionsRepo(credentials).releaseSlotPrediction(params.matchId, authResult.gamingMemberId);
    return NextResponse.json({ released: true });
  } catch (err) {
    const status = statusForPredictionsError(err);
    if (status) return NextResponse.json({ error: (err as Error).message }, { status });
    console.error("RELEASE_PREDICTION failed:", err);
    return NextResponse.json({ error: "Failed to remove the prediction." }, { status: 500 });
  }
}
