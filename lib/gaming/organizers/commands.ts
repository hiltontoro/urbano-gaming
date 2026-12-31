import { NextResponse } from "next/server";
import type { OrganizerRepository } from "./repository";
import { EarlyStartNotApprovedError, readStart, StartTimeError } from "./start";
import { isOrganizerKind, OrganizerInputError, type OrganizerKind } from "./types";

/**
 * Creates something that has a start time. Under a day away it spends an approved request, and gives it back when the creation fails.
 */
export async function withStart<T>(
  repo: OrganizerRepository,
  gamingMemberId: string,
  kind: OrganizerKind,
  startsAt: unknown,
  create: (startsAt: string) => Promise<T>,
  now: number = Date.now()
): Promise<T> {
  const start = readStart(startsAt, now);
  if (!start.early) return create(start.startsAt);
  const spent = await repo.spendRequest({ gamingMemberId, kind, startsAt: start.startsAt });
  if (spent === null) throw new EarlyStartNotApprovedError();
  try {
    return await create(start.startsAt);
  } catch (err) {
    await repo.restoreRequest(spent);
    throw err;
  }
}

/** The answer for a start-time refusal; null for any other error. */
export function startFailure(err: unknown): NextResponse | null {
  if (err instanceof StartTimeError) return NextResponse.json({ error: err.message, code: "START_OUT_OF_WINDOW" }, { status: 400 });
  if (err instanceof EarlyStartNotApprovedError) return NextResponse.json({ error: err.message, code: "EARLY_START_NOT_APPROVED" }, { status: 409 });
  return null;
}

/** An organizer asks to start sooner than 24 hours from now, for an extra fee that URBANO charges outside the app. */
export async function requestEarlyStart(
  repo: OrganizerRepository,
  gamingMemberId: string,
  input: { kind?: unknown; name?: unknown; startsAt?: unknown },
  now: number = Date.now()
) {
  if (!isOrganizerKind(input.kind)) throw new OrganizerInputError("Choose virtual or in person.");
  if (!(await repo.kindsOf(gamingMemberId)).includes(input.kind)) throw new OrganizerInputError("You do not have that organizer permission.");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length === 0 || name.length > 80) throw new OrganizerInputError("The name is needed, up to 80 characters.");
  const start = readStart(input.startsAt, now);
  if (!start.early) throw new OrganizerInputError("That start is more than 24 hours away: you can create it now.");
  await repo.saveRequest({ gamingMemberId, kind: input.kind, name, startsAt: start.startsAt });
}
