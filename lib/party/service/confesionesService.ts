import { randomUUID } from "node:crypto";

import {
  cancelConfesionesMatch,
  createConfesionesMatch,
  nextPhrase,
  revealNow,
  submitAnswer,
  timeUp,
} from "../../confesiones/match";
import { projectConfesiones, type ConfesionesView } from "../../confesiones/projection";
import { ConfesionesError, type Actor, type ConfesionesMatch, type Deps } from "../../confesiones/types";
import type { PartyRepository, StoredConfesionesMatch } from "../db/partyRepository";
import { PartyRoomError, type PartyRoom } from "../partyRoom";
import { retrySave, type RetryPause } from "./matchRetry";
import type { PartyService } from "./partyService";

/**
 * The commands of a Confesiones match. The rules live in lib/confesiones/match.ts
 * and what each phone may receive in lib/confesiones/projection.ts. This layer
 * decides who is asking (always from the member token), which match they mean,
 * and saves the result.
 */

export interface ConfesionesServiceDeps {
  party: PartyService;
  repo: PartyRepository;
  now?: () => number;
  engine?: Deps;
  newId?: () => string;
  pause?: RetryPause;
}

export class ConfesionesService {
  private readonly party: PartyService;
  private readonly repo: PartyRepository;
  private readonly now: () => number;
  private readonly engine: Deps | undefined;
  private readonly newId: () => string;
  private readonly pause: RetryPause | undefined;

  constructor(deps: ConfesionesServiceDeps) {
    this.party = deps.party;
    this.repo = deps.repo;
    this.now = deps.now ?? Date.now;
    this.engine = deps.engine;
    this.newId = deps.newId ?? randomUUID;
    this.pause = deps.pause;
  }

  /** The room's latest Confesiones match as this member may see it, or null. Saves nothing. */
  async read(token: unknown): Promise<ConfesionesView | null> {
    const { room, memberId } = await this.party.authenticate(token);
    const stored = await this.repo.getLatestConfesionesMatch(room.id);
    return stored ? projectConfesiones(stored.match, memberId, this.now()) : null;
  }

  /** Whoever runs the room deals a match. Without playerIds, everybody in the room plays. */
  async create(token: unknown, input: { playerIds?: unknown; level?: unknown }): Promise<ConfesionesView> {
    const { room, memberId } = await this.party.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    const previous = await this.repo.getLatestConfesionesMatch(room.id);
    const now = this.now();
    const match = createConfesionesMatch({
      id: this.newId(),
      roomId: room.id,
      players: playersFrom(room, input.playerIds),
      level: input.level,
      avoidPhraseIds: previous?.match.usedPhraseIds ?? null,
      now,
      deps: this.engine,
    });
    const stored = await this.repo.createConfesionesMatch(match, memberId);
    return projectConfesiones(stored.match, memberId, now);
  }

  answer(token: unknown, matchId: unknown, seq: unknown, answer: unknown): Promise<ConfesionesView> {
    return this.run(token, matchId, (m, who, now) => submitAnswer(m, who, { seq, answer }, now));
  }

  timeUp(token: unknown, matchId: unknown): Promise<ConfesionesView> {
    return this.run(token, matchId, (m, _who, now) => timeUp(m, now));
  }

  reveal(token: unknown, matchId: unknown, seq: unknown): Promise<ConfesionesView> {
    return this.run(token, matchId, (m, who, now) => revealNow(m, who, seq, now));
  }

  next(token: unknown, matchId: unknown, seq: unknown, level: unknown): Promise<ConfesionesView> {
    return this.run(token, matchId, (m, who, now) => nextPhrase(m, who, { seq, level }, now, this.engine));
  }

  cancel(token: unknown, matchId: unknown): Promise<ConfesionesView> {
    return this.run(token, matchId, (m, who, now) => cancelConfesionesMatch(m, who, now));
  }

  private async run(
    token: unknown,
    matchId: unknown,
    apply: (match: ConfesionesMatch, who: Actor, now: number) => ConfesionesMatch
  ): Promise<ConfesionesView> {
    const now = this.now();
    const { room, memberId } = await this.party.authenticate(token);
    const who: Actor = { memberId, isHost: room.hostMemberId === memberId };
    const saved = await retrySave<ConfesionesMatch, StoredConfesionesMatch>(
      async () => {
        const stored = await this.repo.getLatestConfesionesMatch(room.id);
        if (!stored || stored.match.id !== matchId) throw new PartyRoomError("MATCH_NOT_FOUND");
        return stored;
      },
      (match) => apply(match, who, now),
      (stored, next) => this.repo.saveConfesionesMatch(stored.match.id, stored.version, next),
      this.pause
    );
    return projectConfesiones(saved!.match, memberId, now);
  }
}

/** The chosen people, in the order they sit in the room. */
function playersFrom(room: PartyRoom, raw: unknown): Array<{ memberId: string; displayName: string }> {
  const members = room.members.filter((m) => m.removedAt === null);
  let chosen = members;
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw)) throw new ConfesionesError("INVALID_PLAYERS", "playerIds must be a list");
    const wanted = new Set(raw);
    chosen = members.filter((m) => wanted.has(m.id));
    if (chosen.length !== raw.length) throw new ConfesionesError("INVALID_PLAYERS", "unknown or repeated player");
  }
  return chosen.map((m) => ({ memberId: m.id, displayName: m.displayName }));
}
