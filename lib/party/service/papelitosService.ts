import { randomUUID } from "node:crypto";

import {
  addPlayer,
  assignTeamsManual,
  assignTeamsRandom,
  cancelMatch,
  closeReview,
  createMatch,
  markFoul,
  markGuessed,
  removePlayer,
  skipPlayer,
  startMatch,
  startTurn,
  submitSlips,
  undoLastGuess,
  updateConfig,
} from "../../papelitos/match";
import { projectMatch, type MatchView } from "../../papelitos/projection";
import { PapelitosError, type Deps, type Match, type MatchConfigInput } from "../../papelitos/types";
import type { PartyRepository } from "../db/partyRepository";
import { PartyRoomError, findMember, type PartyRoom } from "../partyRoom";
import { saveWithRetry, type RetryPause } from "./matchRetry";
import type { PartyService } from "./partyService";

/**
 * The commands of a Papelitos match (S3b). Nothing here knows a game rule: the
 * rules live in lib/papelitos/match.ts and what each person may see in
 * lib/papelitos/projection.ts. This layer decides who is asking (always from
 * the member token, never from an id in the request), which match they mean,
 * and saves the result.
 *
 * Every command names its match, so a tap that arrives late can never act on
 * the next game played in the same room.
 */

export interface PapelitosServiceDeps {
  party: PartyService;
  repo: PartyRepository;
  /** The server clock; the turn timer is never the phone's (RT-4). */
  now?: () => number;
  engine?: Partial<Deps>;
  newId?: () => string;
  pause?: RetryPause;
}

interface Actor {
  room: PartyRoom;
  memberId: string;
}

/** Only the settings that exist, and only the ones that were sent. */
function pickConfig(raw: unknown): MatchConfigInput {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new PapelitosError("INVALID_CONFIG", "settings must be an object");
  }
  const source = raw as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const key of ["capacity", "slipsPerPlayer", "topic", "turnSeconds"]) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked as MatchConfigInput;
}

export class PapelitosService {
  private readonly party: PartyService;
  private readonly repo: PartyRepository;
  private readonly now: () => number;
  private readonly engine: Partial<Deps> | undefined;
  private readonly newId: () => string;
  private readonly pause: RetryPause | undefined;

  constructor(deps: PapelitosServiceDeps) {
    this.party = deps.party;
    this.repo = deps.repo;
    this.now = deps.now ?? Date.now;
    this.engine = deps.engine;
    this.newId = deps.newId ?? randomUUID;
    this.pause = deps.pause;
  }

  /** The room's latest match as this member may see it, or null when there is none. Saves nothing. */
  async read(token: unknown): Promise<MatchView | null> {
    const { room, memberId } = await this.party.authenticate(token);
    const stored = await this.repo.getLatestMatch(room.id);
    return stored ? projectMatch(stored.match, memberId, this.now()) : null;
  }

  /** The host opens a new match. Whoever wants to play then joins it. */
  async create(token: unknown, input: { hostPlays?: unknown; config?: unknown }): Promise<MatchView> {
    const { room, memberId } = await this.party.authenticate(token);
    if (room.hostMemberId !== memberId) throw new PartyRoomError("NOT_HOST");
    if (input.hostPlays !== undefined && typeof input.hostPlays !== "boolean") {
      throw new PapelitosError("INVALID_CONFIG", "hostPlays must be true or false");
    }
    const now = this.now();
    const match = createMatch({
      id: this.newId(),
      roomId: room.id,
      host: { memberId, displayName: findMember(room, memberId)!.displayName },
      hostPlays: input.hostPlays as boolean | undefined,
      config: pickConfig(input.config),
      now,
    });
    const stored = await this.repo.createMatch(match);
    return projectMatch(stored.match, memberId, now);
  }

  configure(token: unknown, matchId: unknown, config: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who) => updateConfig(m, who.memberId, pickConfig(config)));
  }

  /** A member of the room becomes a player of the match being set up. Repeating it changes nothing. */
  join(token: unknown, matchId: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who) =>
      addPlayer(m, { memberId: who.memberId, displayName: findMember(who.room, who.memberId)!.displayName })
    );
  }

  /** Without a target, the caller leaves; the host may name anyone. */
  removePlayer(token: unknown, matchId: unknown, targetMemberId?: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who) =>
      removePlayer(m, who.memberId, (targetMemberId ?? who.memberId) as string)
    );
  }

  /** Always the caller's own slips. */
  submitSlips(token: unknown, matchId: unknown, texts: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who) => submitSlips(m, who.memberId, texts));
  }

  randomTeams(token: unknown, matchId: unknown, teamCount: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who) =>
      assignTeamsRandom(m, who.memberId, { teamCount: teamCount as number }, this.engine)
    );
  }

  manualTeams(token: unknown, matchId: unknown, teams: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who) =>
      assignTeamsManual(m, who.memberId, { teams: teams as Array<{ name?: string | null; memberIds: string[] }> })
    );
  }

  start(token: unknown, matchId: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) => startMatch(m, who.memberId, now, this.engine));
  }

  cancel(token: unknown, matchId: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) => cancelMatch(m, who.memberId, now));
  }

  startTurn(token: unknown, matchId: unknown, turnSeq: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) =>
      startTurn(m, who.memberId, turnSeq as number, now, this.engine)
    );
  }

  guessed(token: unknown, matchId: unknown, slipId: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) =>
      markGuessed(m, who.memberId, slipId as string, now, this.engine)
    );
  }

  foul(token: unknown, matchId: unknown, slipId: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) =>
      markFoul(m, who.memberId, slipId as string, now, this.engine)
    );
  }

  undo(token: unknown, matchId: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) => undoLastGuess(m, who.memberId, now));
  }

  done(token: unknown, matchId: unknown, turnSeq: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) => closeReview(m, who.memberId, turnSeq as number, now));
  }

  skip(token: unknown, matchId: unknown, turnSeq: unknown): Promise<MatchView> {
    return this.run(token, matchId, (m, who, now) => skipPlayer(m, who.memberId, turnSeq as number, now));
  }

  private async run(
    token: unknown,
    matchId: unknown,
    apply: (match: Match, who: Actor, now: number) => Match
  ): Promise<MatchView> {
    // The press happened when it arrived (RT-8): taken before looking anything
    // up, and the same instant for every retry.
    const now = this.now();
    const who = await this.party.authenticate(token);
    const saved = await saveWithRetry(
      this.repo,
      async () => {
        const stored = await this.repo.getLatestMatch(who.room.id);
        if (!stored || stored.match.id !== matchId) throw new PartyRoomError("MATCH_NOT_FOUND");
        return stored;
      },
      (match) => apply(match, who, now),
      this.pause
    );
    return projectMatch(saved!.match, who.memberId, now);
  }
}
