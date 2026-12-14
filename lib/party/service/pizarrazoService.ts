import { randomUUID } from "node:crypto";

import {
  cancelPizarrazoMatch,
  createPizarrazoMatch,
  endTurn,
  markGuessed,
  startTurn,
  undoGuess,
} from "../../pizarrazo/match";
import { projectPizarrazo, type PizarrazoView } from "../../pizarrazo/projection";
import type { Actor, Deps, PizarrazoMatch } from "../../pizarrazo/types";
import type { PartyRepository, StoredPizarrazoMatch } from "../db/partyRepository";
import { PartyRoomError } from "../partyRoom";
import { retrySave, type RetryPause } from "./matchRetry";
import type { PartyService } from "./partyService";

/**
 * The commands of a Pizarrazo match. The rules live in lib/pizarrazo/match.ts
 * and what each phone may receive in lib/pizarrazo/projection.ts. This layer
 * decides who is asking (always from the member token), which match they mean,
 * and saves the result.
 */

export interface PizarrazoServiceDeps {
  party: PartyService;
  repo: PartyRepository;
  now?: () => number;
  engine?: Deps;
  newId?: () => string;
  pause?: RetryPause;
}

export class PizarrazoService {
  private readonly party: PartyService;
  private readonly repo: PartyRepository;
  private readonly now: () => number;
  private readonly engine: Deps | undefined;
  private readonly newId: () => string;
  private readonly pause: RetryPause | undefined;

  constructor(deps: PizarrazoServiceDeps) {
    this.party = deps.party;
    this.repo = deps.repo;
    this.now = deps.now ?? Date.now;
    this.engine = deps.engine;
    this.newId = deps.newId ?? randomUUID;
    this.pause = deps.pause;
  }

  /** The room's latest Pizarrazo match as this member may see it, or null. Saves nothing. */
  async read(token: unknown): Promise<PizarrazoView | null> {
    const { room, memberId } = await this.party.authenticate(token);
    const stored = await this.repo.getLatestPizarrazoMatch(room.id);
    return stored ? projectPizarrazo(stored.match, memberId, this.now()) : null;
  }

  /** Whoever runs the room starts a match with the teams chosen on their phone. */
  async create(
    token: unknown,
    input: { teams?: unknown; turnSeconds?: unknown; turnsPerTeam?: unknown }
  ): Promise<PizarrazoView> {
    const { room, memberId } = await this.party.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    const previous = await this.repo.getLatestPizarrazoMatch(room.id);
    const now = this.now();
    const match = createPizarrazoMatch({
      id: this.newId(),
      roomId: room.id,
      members: room.members.filter((m) => m.removedAt === null).map((m) => ({ memberId: m.id, displayName: m.displayName })),
      teams: input.teams,
      turnSeconds: input.turnSeconds,
      turnsPerTeam: input.turnsPerTeam,
      usedWordIds: previous?.match.usedWordIds,
      now,
    });
    const stored = await this.repo.createPizarrazoMatch(match, memberId);
    return projectPizarrazo(stored.match, memberId, now);
  }

  start(token: unknown, matchId: unknown, seq: unknown): Promise<PizarrazoView> {
    return this.run(token, matchId, (m, who, now) => startTurn(m, who, seq, now, this.engine));
  }

  guessed(token: unknown, matchId: unknown, seq: unknown, wordId: unknown): Promise<PizarrazoView> {
    return this.run(token, matchId, (m, who, now) => markGuessed(m, who, seq, wordId, now, this.engine));
  }

  undo(token: unknown, matchId: unknown, seq: unknown, wordId: unknown): Promise<PizarrazoView> {
    return this.run(token, matchId, (m, who, now) => undoGuess(m, who, seq, wordId, now));
  }

  end(token: unknown, matchId: unknown, seq: unknown): Promise<PizarrazoView> {
    return this.run(token, matchId, (m, who, now) => endTurn(m, who, seq, now));
  }

  cancel(token: unknown, matchId: unknown): Promise<PizarrazoView> {
    return this.run(token, matchId, (m, who, now) => cancelPizarrazoMatch(m, who, now));
  }

  private async run(
    token: unknown,
    matchId: unknown,
    apply: (match: PizarrazoMatch, who: Actor, now: number) => PizarrazoMatch
  ): Promise<PizarrazoView> {
    const now = this.now();
    const { room, memberId } = await this.party.authenticate(token);
    const who: Actor = { memberId, isHost: room.hostMemberId === memberId };
    const saved = await retrySave<PizarrazoMatch, StoredPizarrazoMatch>(
      async () => {
        const stored = await this.repo.getLatestPizarrazoMatch(room.id);
        if (!stored || stored.match.id !== matchId) throw new PartyRoomError("MATCH_NOT_FOUND");
        return stored;
      },
      (match) => apply(match, who, now),
      (stored, next) => this.repo.savePizarrazoMatch(stored.match.id, stored.version, next),
      this.pause
    );
    return projectPizarrazo(saved!.match, memberId, now);
  }
}
