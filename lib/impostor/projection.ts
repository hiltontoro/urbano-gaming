import { impostorsLeft } from "./match";
import { findWord, type Word } from "./words";
import { hasKey } from "./types";
import type { CategoryId, EndReason, ImpostorMatch, ImpostorPhase, ImpostorStatus, VoteResult, Winner } from "./types";

/**
 * Role-aware read model (IR-18): the only shape a phone ever receives. While a
 * match is on, an impostor's view has no word, nobody's view says who is still
 * an impostor, and a ballot is nobody's business but the voter's until the vote
 * is over.
 */

export interface ImpostorView {
  game: "IMPOSTOR";
  id: string;
  status: ImpostorStatus;
  phase: ImpostorPhase;
  you: {
    memberId: string;
    playing: boolean;
    out: boolean;
    /** Your own card. null for somebody in the room who is not in this match. */
    impostor: boolean | null;
  };
  categoryId: CategoryId;
  word: Word | null;
  round: number;
  starterId: string;
  livesTotal: number;
  livesLeft: number;
  impostorCount: number;
  impostorsLeft: number;
  categoryIds: CategoryId[];
  players: Array<{ id: string; displayName: string; out: boolean; impostor: boolean | null }>;
  vote: {
    seq: number;
    runoff: boolean;
    candidateIds: string[];
    yourVote: string | null;
    votedIds: string[];
    voterCount: number;
  } | null;
  last: VoteResult | null;
  guess: { guesserId: string; isYou: boolean; options: Word[] } | null;
  winner: Winner | null;
  endReason: EndReason | null;
  guessedWord: Word | null;
}

export function projectImpostor(match: ImpostorMatch, viewerId: string): ImpostorView {
  const you = match.players.find((p) => p.memberId === viewerId) ?? null;
  const over = match.status !== "PLAYING";
  const seesWord = over || (you !== null && !you.impostor);
  const alive = match.players.filter((p) => p.outAtVote === null);

  return {
    game: "IMPOSTOR",
    id: match.id,
    status: match.status,
    phase: match.phase,
    you: {
      memberId: viewerId,
      playing: you !== null,
      out: you !== null && you.outAtVote !== null,
      impostor: you ? you.impostor : null,
    },
    categoryId: match.categoryId,
    word: seesWord ? findWord(match.wordId) : null,
    round: match.round,
    starterId: match.starterId,
    livesTotal: match.livesTotal,
    livesLeft: match.livesLeft,
    impostorCount: match.impostorCount,
    impostorsLeft: impostorsLeft(match),
    categoryIds: match.categoryIds,
    players: match.players.map((p) => ({
      id: p.memberId,
      displayName: p.displayName,
      out: p.outAtVote !== null,
      impostor: over || p.outAtVote !== null ? p.impostor : null,
    })),
    vote: match.vote
      ? {
          seq: match.vote.seq,
          runoff: match.vote.runoff,
          candidateIds: match.vote.candidateIds,
          yourVote: hasKey(match.vote.ballots, viewerId) ? match.vote.ballots[viewerId] : null,
          votedIds: alive.filter((p) => hasKey(match.vote!.ballots, p.memberId)).map((p) => p.memberId),
          voterCount: alive.length,
        }
      : null,
    last: match.last,
    guess:
      match.status === "PLAYING" && match.phase === "GUESS" && match.guesserId
        ? {
            guesserId: match.guesserId,
            isYou: match.guesserId === viewerId,
            options: match.guesserId === viewerId ? match.guessOptionIds.map(findWord) : [],
          }
        : null,
    winner: match.winner,
    endReason: match.endReason,
    guessedWord: over && match.guessedWordId ? findWord(match.guessedWordId) : null,
  };
}
