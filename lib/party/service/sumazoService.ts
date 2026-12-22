import { randomUUID } from "node:crypto";

import { cancelSumazoMatch, createSumazoMatch, endNow, nextRound, playMoves } from "../../sumazo/match";
import { projectSumazo, type SumazoView } from "../../sumazo/projection";
import { SumazoError, type Actor, type Deps, type SumazoMatch } from "../../sumazo/types";
import type { PartyRepository, StoredSumazoMatch } from "../db/partyRepository";
import { PartyRoomError, type PartyRoom } from "../partyRoom";
import { retrySave, type RetryPause } from "./matchRetry";
import type { PartyService } from "./partyService";

/**
 * The commands of a Sumazo match. The rules live in lib/sumazo/match.ts and
 * what each phone may receive in lib/sumazo/projection.ts. This layer decides
 * who is asking (always from the member token), which match they mean, and
 * saves the result.
 */

export interface SumazoServiceDeps {
  party: PartyService;
  repo: PartyRepository;
  now?: () => number;
  engine?: Deps;
  newId?: () => string;
  pause?: RetryPause;
}

export class SumazoService {
  private readonly party: PartyService;
  private readonly repo: PartyRepository;
  private readonly now: () => number;
  private readonly engine: Deps | undefined;
  private readonly newId: () => string;
  private readonly pause: RetryPause | undefined;

  constructor(deps: SumazoServiceDeps) {
    this.party = deps.party;
    this.repo = deps.repo;
    this.now = deps.now ?? Date.now;
    this.engine = deps.engine;
    this.newId = deps.newId ?? randomUUID;
    this.pause = deps.pause;
  }

  /** The room's latest Sumazo match as this member may see it, or null. Saves nothing. */
  async read(token: unknown): Promise<SumazoView | null> {
    const { room, memberId } = await this.party.authenticate(token);
    const stored = await this.repo.getLatestSumazoMatch(room.id);
    return stored ? projectSumazo(stored.match, memberId, this.now()) : null;
  }

  /** Whoever runs the room deals a match. Without playerIds, everybody in the room plays. */
  async create(token: unknown, input: { playerIds?: unknown }): Promise<SumazoView> {
    const { room, memberId } = await this.party.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    const match = createSumazoMatch(
      { id: this.newId(), roomId: room.id, players: playersFrom(room, input.playerIds), now: this.now() },
      this.engine
    );
    const stored = await this.repo.createSumazoMatch(match, memberId);
    return projectSumazo(stored.match, memberId, this.now());
  }

  play(token: unknown, matchId: unknown, round: unknown, moves: unknown): Promise<SumazoView> {
    return this.run(token, matchId, (m, who) => playMoves(m, who, { round, moves }, this.now()));
  }

  next(token: unknown, matchId: unknown, round: unknown): Promise<SumazoView> {
    return this.run(token, matchId, (m, who) => nextRound(m, who, round, this.now(), this.engine));
  }

  end(token: unknown, matchId: unknown, round: unknown): Promise<SumazoView> {
    return this.run(token, matchId, (m, who) => endNow(m, who, round, this.now()));
  }

  cancel(token: unknown, matchId: unknown): Promise<SumazoView> {
    return this.run(token, matchId, (m, who) => cancelSumazoMatch(m, who, this.now()));
  }

  private async run(
    token: unknown,
    matchId: unknown,
    apply: (match: SumazoMatch, who: Actor) => SumazoMatch
  ): Promise<SumazoView> {
    const { room, memberId } = await this.party.authenticate(token);
    const who: Actor = { memberId, isHost: room.hostMemberId === memberId };
    const saved = await retrySave<SumazoMatch, StoredSumazoMatch>(
      async () => {
        const stored = await this.repo.getLatestSumazoMatch(room.id);
        if (!stored || stored.match.id !== matchId) throw new PartyRoomError("MATCH_NOT_FOUND");
        return stored;
      },
      (match) => apply(match, who),
      (stored, next) => this.repo.saveSumazoMatch(stored.match.id, stored.version, next),
      this.pause
    );
    return projectSumazo(saved!.match, memberId, this.now());
  }
}

/** The chosen people, in the order they sit in the room. */
function playersFrom(room: PartyRoom, raw: unknown): Array<{ memberId: string; displayName: string }> {
  const members = room.members.filter((m) => m.removedAt === null);
  let chosen = members;
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw)) throw new SumazoError("INVALID_PLAYERS", "playerIds must be a list");
    const wanted = new Set(raw);
    chosen = members.filter((m) => wanted.has(m.id));
    if (chosen.length !== raw.length) throw new SumazoError("INVALID_PLAYERS", "unknown or repeated player");
  }
  return chosen.map((m) => ({ memberId: m.id, displayName: m.displayName }));
}
