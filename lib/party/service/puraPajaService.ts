import { randomUUID } from "node:crypto";

import {
  cancelPuraPajaMatch,
  castVote,
  closeVoting,
  createPuraPajaMatch,
  endNow,
  nextTurn,
  skipTurn,
  startTurns,
  writeStatements,
} from "../../purapaja/match";
import { projectPuraPaja, type PuraPajaView } from "../../purapaja/projection";
import { PuraPajaError, type Actor, type Deps, type PuraPajaMatch } from "../../purapaja/types";
import type { PartyRepository, StoredPuraPajaMatch } from "../db/partyRepository";
import { PartyRoomError, type PartyRoom } from "../partyRoom";
import { retrySave, type RetryPause } from "./matchRetry";
import type { PartyService } from "./partyService";

/**
 * The commands of a Pura Paja match. The rules live in lib/purapaja/match.ts
 * and what each phone may receive in lib/purapaja/projection.ts. This layer
 * decides who is asking (always from the member token), which match they mean,
 * and saves the result.
 */

export interface PuraPajaServiceDeps {
  party: PartyService;
  repo: PartyRepository;
  now?: () => number;
  engine?: Deps;
  newId?: () => string;
  pause?: RetryPause;
}

export class PuraPajaService {
  private readonly party: PartyService;
  private readonly repo: PartyRepository;
  private readonly now: () => number;
  private readonly engine: Deps | undefined;
  private readonly newId: () => string;
  private readonly pause: RetryPause | undefined;

  constructor(deps: PuraPajaServiceDeps) {
    this.party = deps.party;
    this.repo = deps.repo;
    this.now = deps.now ?? Date.now;
    this.engine = deps.engine;
    this.newId = deps.newId ?? randomUUID;
    this.pause = deps.pause;
  }

  /** The room's latest Pura Paja match as this member may see it, or null. Saves nothing. */
  async read(token: unknown): Promise<PuraPajaView | null> {
    const { room, memberId } = await this.party.authenticate(token);
    const stored = await this.repo.getLatestPuraPajaMatch(room.id);
    return stored ? projectPuraPaja(stored.match, memberId) : null;
  }

  /** Whoever runs the room deals a match. Without playerIds, everybody in the room plays. */
  async create(token: unknown, input: { playerIds?: unknown }): Promise<PuraPajaView> {
    const { room, memberId } = await this.party.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    const match = createPuraPajaMatch({
      id: this.newId(),
      roomId: room.id,
      players: playersFrom(room, input.playerIds),
      now: this.now(),
    });
    const stored = await this.repo.createPuraPajaMatch(match, memberId);
    return projectPuraPaja(stored.match, memberId);
  }

  write(token: unknown, matchId: unknown, input: { truth1: unknown; truth2: unknown; lie: unknown }): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => writeStatements(m, who, input));
  }

  start(token: unknown, matchId: unknown): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => startTurns(m, who, this.engine));
  }

  vote(token: unknown, matchId: unknown, seq: unknown, choice: unknown): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => castVote(m, who, { seq, choice }));
  }

  reveal(token: unknown, matchId: unknown, seq: unknown): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => closeVoting(m, who, seq));
  }

  next(token: unknown, matchId: unknown, seq: unknown): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => nextTurn(m, who, seq, this.now(), this.engine));
  }

  skip(token: unknown, matchId: unknown, seq: unknown): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => skipTurn(m, who, seq, this.now(), this.engine));
  }

  end(token: unknown, matchId: unknown, seq: unknown): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => endNow(m, who, seq, this.now()));
  }

  cancel(token: unknown, matchId: unknown): Promise<PuraPajaView> {
    return this.run(token, matchId, (m, who) => cancelPuraPajaMatch(m, who, this.now()));
  }

  private async run(
    token: unknown,
    matchId: unknown,
    apply: (match: PuraPajaMatch, who: Actor) => PuraPajaMatch
  ): Promise<PuraPajaView> {
    const { room, memberId } = await this.party.authenticate(token);
    const who: Actor = { memberId, isHost: room.hostMemberId === memberId };
    const saved = await retrySave<PuraPajaMatch, StoredPuraPajaMatch>(
      async () => {
        const stored = await this.repo.getLatestPuraPajaMatch(room.id);
        if (!stored || stored.match.id !== matchId) throw new PartyRoomError("MATCH_NOT_FOUND");
        return stored;
      },
      (match) => apply(match, who),
      (stored, next) => this.repo.savePuraPajaMatch(stored.match.id, stored.version, next),
      this.pause
    );
    return projectPuraPaja(saved!.match, memberId);
  }
}

/** The chosen people, in the order they sit in the room. */
function playersFrom(room: PartyRoom, raw: unknown): Array<{ memberId: string; displayName: string }> {
  const members = room.members.filter((m) => m.removedAt === null);
  let chosen = members;
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw)) throw new PuraPajaError("INVALID_PLAYERS", "playerIds must be a list");
    const wanted = new Set(raw);
    chosen = members.filter((m) => wanted.has(m.id));
    if (chosen.length !== raw.length) throw new PuraPajaError("INVALID_PLAYERS", "unknown or repeated player");
  }
  return chosen.map((m) => ({ memberId: m.id, displayName: m.displayName }));
}
