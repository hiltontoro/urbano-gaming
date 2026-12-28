import { NextResponse } from "next/server";

/**
 * POST /api/sessions/[identifier]/duel/start — retired (ADR-040).
 *
 * The hosted Session Duel, with its Multiple Choice, Math Duel and Pulse mechanics, was
 * replaced by the duel two people play on their own (/duelo) and by URBANO Radar (/radar).
 * A Session can no longer start one, whatever the request says: nothing is read or written.
 *
 * What a Duel already in progress needs (answering, resolving, the Pulse turns) and the
 * history of past Duels stay as they were.
 */
export async function POST() {
  return NextResponse.json(
    {
      error: "El duelo con anfitrión ya no existe. Ahora el duelo se juega de a dos, sin anfitrión, en /duelo.",
      code: "HOSTED_DUEL_RETIRED",
    },
    { status: 410 }
  );
}
