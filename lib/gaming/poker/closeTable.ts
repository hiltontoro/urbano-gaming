import type { PokerRepository } from "./db/pokerRepository";
import type { CloseTableResult } from "./types";
import { PokerTableNotFoundError } from "./types";
import { recordStandingsBestEffort } from "./standings";

/**
 * CLOSE_TABLE command handler — Poker End Table Lifecycle Slice. Makes
 * closed_at (present since the Poker Foundation's own 0067, deliberately
 * deferred) reachable. Host-only; the API route resolves and checks the
 * host token before calling this, exactly as startHand.ts's own caller
 * does. Idempotency is enforced by the repository's own atomic
 * implementation (close_poker_table_atomically, 0155 and, since a table
 * may be closed mid-hand, 20261219140000) — this handler adds no logic
 * beyond existence validation, same shape as startHand.ts.
 */
export async function closeTable(
  repo: PokerRepository,
  pokerTableId: string
): Promise<CloseTableResult> {
  const table = await repo.getTableById(pokerTableId);
  if (!table) {
    throw new PokerTableNotFoundError();
  }

  const { closedAt, alreadyClosed } = await repo.closeTable(pokerTableId);

  // A table with history now has its final standings: everyone still holding chips is placed by stack.
  await recordStandingsBestEffort(repo, pokerTableId, { table, tableOver: true });

  return { pokerTableId, closedAt, alreadyClosed };
}
