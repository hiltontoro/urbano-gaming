import {
  hasKey,
  type EndReason,
  type PuraPajaMatch,
  type PuraPajaPhase,
  type PuraPajaStatus,
  type Submission,
  type TurnResult,
} from "./types";

/**
 * Viewer-aware read model (PP-16): the only shape a phone ever receives. Until
 * a turn is revealed no phone is sent which statement is the lie (its author
 * already knows), nobody holds anybody else's vote, only that they voted, and
 * nobody's text leaves their own phone before their turn.
 */

export interface PuraPajaView {
  game: "PURA_PAJA";
  id: string;
  status: PuraPajaStatus;
  phase: PuraPajaPhase;
  you: {
    memberId: string;
    playing: boolean;
    /** What you wrote, while it can still be changed. Nobody else's is ever sent. */
    written: Submission | null;
  };
  players: Array<{ id: string; displayName: string; points: number }>;
  /** While writing: who has finished, never what they wrote (PP-6). */
  wroteIds: string[];
  turn: {
    seq: number;
    total: number;
    authorId: string;
    statements: string[];
    /** Who has voted, never for what (PP-10). */
    votedIds: string[];
    /** How many can vote: everybody but the author. */
    voterCount: number;
    /** Your own vote. */
    yourVote: number | null;
  } | null;
  last: (TurnResult & { total: number }) | null;
  winnerIds: string[];
  /** Everybody ended level: the screen says only «¡Empate!» (PP-15). */
  tie: boolean;
  endReason: EndReason | null;
  mostFooled: { ids: string[]; count: number } | null;
  mostSpotted: { ids: string[]; count: number } | null;
}

function best(match: PuraPajaMatch, of: "fooled" | "spotted"): { ids: string[]; count: number } | null {
  const count = Math.max(0, ...match.players.map((p) => p[of]));
  return count > 0 ? { ids: match.players.filter((p) => p[of] === count).map((p) => p.memberId), count } : null;
}

export function projectPuraPaja(match: PuraPajaMatch, viewerId: string): PuraPajaView {
  const playing = match.players.some((p) => p.memberId === viewerId);
  const writing = match.status === "PLAYING" && match.phase === "WRITE";
  const open = match.status === "PLAYING" && match.phase === "VOTE" ? match.open : null;
  const finished = match.status === "FINISHED";
  return {
    game: "PURA_PAJA",
    id: match.id,
    status: match.status,
    phase: match.phase,
    you: {
      memberId: viewerId,
      playing,
      written: writing && hasKey(match.submissions, viewerId) ? match.submissions[viewerId] : null,
    },
    players: match.players.map((p) => ({ id: p.memberId, displayName: p.displayName, points: p.points })),
    wroteIds: writing ? match.players.map((p) => p.memberId).filter((id) => hasKey(match.submissions, id)) : [],
    turn: open
      ? {
          seq: open.seq,
          total: match.order.length,
          authorId: open.authorId,
          statements: open.statements,
          votedIds: match.players.map((p) => p.memberId).filter((id) => hasKey(open.votes, id)),
          voterCount: match.players.length - 1,
          yourVote: hasKey(open.votes, viewerId) ? open.votes[viewerId] : null,
        }
      : null,
    last: match.status === "PLAYING" && match.phase === "REVEAL" && match.last ? { ...match.last, total: match.order.length } : null,
    winnerIds: finished ? match.winnerIds : [],
    tie: finished && match.winnerIds.length === match.players.length,
    endReason: match.endReason,
    mostFooled: finished ? best(match, "fooled") : null,
    mostSpotted: finished ? best(match, "spotted") : null,
  };
}
