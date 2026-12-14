import { randomUUID } from "node:crypto";

import {
  cancelImpostorMatch,
  castVote,
  closeVote,
  createImpostorMatch,
  guessWord,
  openVote,
  skipGuess,
} from "../../impostor/match";
import { projectImpostor, type ImpostorView } from "../../impostor/projection";
import { ImpostorError, type Actor, type Deps, type ImpostorMatch } from "../../impostor/types";
import type { PartyRepository, StoredImpostorMatch } from "../db/partyRepository";
import { PartyRoomError, type PartyRoom } from "../partyRoom";
import { retrySave, type RetryPause } from "./matchRetry";
import type { PartyService } from "./partyService";

/**
 * The commands of an Impostor match. The rules live in lib/impostor/match.ts
 * and what each phone may receive in lib/impostor/projection.ts. This layer
 * decides who is asking (always from the member token), which match they mean,
 * and saves the result.
 */

export interface ImpostorServiceDeps {
  party: PartyService;
  repo: PartyRepository;
  now?: () => number;
  engine?: Deps;
  newId?: () => string;
  pause?: RetryPause;
}

export class ImpostorService {
  private readonly party: PartyService;
  private readonly repo: PartyRepository;
  private readonly now: () => number;
  private readonly engine: Deps | undefined;
  private readonly newId: () => string;
  private readonly pause: RetryPause | undefined;

  constructor(deps: ImpostorServiceDeps) {
    this.party = deps.party;
    this.repo = deps.repo;
    this.now = deps.now ?? Date.now;
    this.engine = deps.engine;
    this.newId = deps.newId ?? randomUUID;
    this.pause = deps.pause;
  }

  /** The room's latest Impostor match as this member may see it, or null. Saves nothing. */
  async read(token: unknown): Promise<ImpostorView | null> {
    const { room, memberId } = await this.party.authenticate(token);
    const stored = await this.repo.getLatestImpostorMatch(room.id);
    return stored ? projectImpostor(stored.match, memberId) : null;
  }

  /** Whoever runs the room deals a match. Without playerIds, everybody in the room plays. */
  async create(
    token: unknown,
    input: { playerIds?: unknown; impostorCount?: unknown; categories?: unknown }
  ): Promise<ImpostorView> {
    const { room, memberId } = await this.party.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    const previous = await this.repo.getLatestImpostorMatch(room.id);
    const match = createImpostorMatch({
      id: this.newId(),
      roomId: room.id,
      players: playersFrom(room, input.playerIds),
      impostorCount: input.impostorCount,
      categories: input.categories,
      avoidWordId: previous?.match.wordId ?? null,
      now: this.now(),
      deps: this.engine,
    });
    const stored = await this.repo.createImpostorMatch(match, memberId);
    return projectImpostor(stored.match, memberId);
  }

  openVote(token: unknown, matchId: unknown, round: unknown): Promise<ImpostorView> {
    return this.run(token, matchId, (m, who) => openVote(m, who, round));
  }

  vote(token: unknown, matchId: unknown, voteSeq: unknown, targetId: unknown): Promise<ImpostorView> {
    return this.run(token, matchId, (m, who, now) => castVote(m, who, { voteSeq, targetId }, now, this.engine));
  }

  closeVote(token: unknown, matchId: unknown, voteSeq: unknown): Promise<ImpostorView> {
    return this.run(token, matchId, (m, who, now) => closeVote(m, who, voteSeq, now, this.engine));
  }

  guess(token: unknown, matchId: unknown, wordId: unknown): Promise<ImpostorView> {
    return this.run(token, matchId, (m, who, now) => guessWord(m, who, wordId, now));
  }

  skipGuess(token: unknown, matchId: unknown): Promise<ImpostorView> {
    return this.run(token, matchId, (m, who, now) => skipGuess(m, who, now));
  }

  cancel(token: unknown, matchId: unknown): Promise<ImpostorView> {
    return this.run(token, matchId, (m, who, now) => cancelImpostorMatch(m, who, now));
  }

  private async run(
    token: unknown,
    matchId: unknown,
    apply: (match: ImpostorMatch, who: Actor, now: number) => ImpostorMatch
  ): Promise<ImpostorView> {
    const now = this.now();
    const { room, memberId } = await this.party.authenticate(token);
    const who: Actor = { memberId, isHost: room.hostMemberId === memberId };
    const saved = await retrySave<ImpostorMatch, StoredImpostorMatch>(
      async () => {
        const stored = await this.repo.getLatestImpostorMatch(room.id);
        if (!stored || stored.match.id !== matchId) throw new PartyRoomError("MATCH_NOT_FOUND");
        return stored;
      },
      (match) => apply(match, who, now),
      (stored, next) => this.repo.saveImpostorMatch(stored.match.id, stored.version, next),
      this.pause
    );
    return projectImpostor(saved!.match, memberId);
  }
}

/** The chosen people, in the order they sit in the room. */
function playersFrom(room: PartyRoom, raw: unknown): Array<{ memberId: string; displayName: string }> {
  const members = room.members.filter((m) => m.removedAt === null);
  let chosen = members;
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw)) throw new ImpostorError("INVALID_PLAYERS", "playerIds must be a list");
    const wanted = new Set(raw);
    chosen = members.filter((m) => wanted.has(m.id));
    if (chosen.length !== raw.length) throw new ImpostorError("INVALID_PLAYERS", "unknown or repeated player");
  }
  return chosen.map((m) => ({ memberId: m.id, displayName: m.displayName }));
}
