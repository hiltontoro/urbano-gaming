/**
 * What one player may know about their duel, and what the code alone shows
 * before joining. This is the only place a room leaves the server, so every
 * field is picked by name: nothing is spread and nothing is copied wholesale.
 *
 * The rule it exists for: until a round is resolved, neither the correct answer
 * nor anything about the other player's answer (what they chose, whether they
 * have answered, whether they were right) is in the view. A round that has not
 * opened yet shows no question at all.
 */

import { categoryView, type DuelCategory } from "./categories";
import type {
  DuelAnswerType,
  DuelMatch,
  DuelMatchStatus,
  DuelPhase,
  DuelPreview,
  DuelRoomStatus,
  DuelRound,
  DuelSide,
  DuelSnapshot,
} from "./types";

/** For someone holding the link and no seat: these four things. */
export interface DuelPreviewView {
  challenger: string;
  category: DuelCategory;
  questionCount: number;
  open: boolean;
}

export function projectPreview(preview: DuelPreview): DuelPreviewView {
  return {
    challenger: preview.challenger,
    category: categoryView(preview.category),
    questionCount: preview.questionCount,
    open: preview.open,
  };
}

/** Waiting to open: when it will, and nothing about what it asks. */
export interface PendingRoundView {
  state: "PENDING";
  number: number;
  phase: DuelPhase;
  opensAt: number;
  closesAt: number;
}

export interface OpenRoundView {
  state: "OPEN";
  id: string;
  number: number;
  phase: DuelPhase;
  answerType: DuelAnswerType;
  prompt: string;
  options: string[] | null;
  /** The question's picture: handed out together with its words, never before. */
  image: string | null;
  opensAt: number;
  closesAt: number;
  /** The viewer's own answer, once given. */
  yourAnswer: number | null;
}

export interface ResolvedAnswerView {
  value: number;
  correct: boolean;
}

export interface ResolvedRoundView {
  id: string;
  number: number;
  phase: DuelPhase;
  answerType: DuelAnswerType;
  prompt: string;
  options: string[] | null;
  image: string | null;
  correctAnswer: number;
  resolvedAt: number;
  /** null: that player did not answer. */
  answers: Record<DuelSide, ResolvedAnswerView | null>;
}

export interface DuelPlayerView {
  side: DuelSide;
  displayName: string;
  confirmed: boolean;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface DuelMatchView {
  number: number;
  category: DuelCategory;
  status: DuelMatchStatus;
  score: Record<DuelSide, number>;
  winner: DuelSide | null;
  /** The round in play or about to open; null once the match is over. */
  round: PendingRoundView | OpenRoundView | null;
  /** Rounds already over, oldest first. */
  resolved: ResolvedRoundView[];
}

export interface DuelView {
  /** The server's clock, to count down against. */
  serverNow: number;
  code: string;
  status: DuelRoomStatus;
  /** What the next match will use. */
  category: DuelCategory;
  questionCount: number;
  you: DuelSide;
  players: DuelPlayerView[];
  match: DuelMatchView | null;
}

function liveRound(round: DuelRound, viewer: DuelSide, now: number): PendingRoundView | OpenRoundView {
  if (now < round.opensAt) {
    return {
      state: "PENDING",
      number: round.number,
      phase: round.phase,
      opensAt: round.opensAt,
      closesAt: round.closesAt,
    };
  }
  const own = round.answers.find((a) => a.side === viewer);
  return {
    state: "OPEN",
    id: round.id,
    number: round.number,
    phase: round.phase,
    answerType: round.answerType,
    prompt: round.prompt,
    options: round.options ? [...round.options] : null,
    image: round.image,
    opensAt: round.opensAt,
    closesAt: round.closesAt,
    yourAnswer: own ? own.value : null,
  };
}

function resolvedRound(round: DuelRound): ResolvedRoundView {
  const answerOf = (side: DuelSide): ResolvedAnswerView | null => {
    const answer = round.answers.find((a) => a.side === side);
    return answer ? { value: answer.value, correct: answer.correct } : null;
  };
  return {
    id: round.id,
    number: round.number,
    phase: round.phase,
    answerType: round.answerType,
    prompt: round.prompt,
    options: round.options ? [...round.options] : null,
    image: round.image,
    correctAnswer: round.correctAnswer,
    resolvedAt: round.resolvedAt!,
    answers: { HOME: answerOf("HOME"), AWAY: answerOf("AWAY") },
  };
}

function matchView(match: DuelMatch, viewer: DuelSide, now: number): DuelMatchView {
  const live = match.rounds.find((r) => r.resolvedAt === null);
  return {
    number: match.number,
    category: categoryView(match.category),
    status: match.status,
    score: { HOME: match.score.HOME, AWAY: match.score.AWAY },
    winner: match.winner,
    round: live ? liveRound(live, viewer, now) : null,
    resolved: match.rounds.filter((r) => r.resolvedAt !== null).map(resolvedRound),
  };
}

export function projectDuel(snapshot: DuelSnapshot, viewer: DuelSide): DuelView {
  const { room, now } = snapshot;
  return {
    serverNow: now,
    code: room.code,
    status: room.status,
    category: categoryView(room.category),
    questionCount: room.questionCount,
    you: viewer,
    players: room.players.map((p) => ({
      side: p.side,
      displayName: p.displayName,
      confirmed: p.confirmed,
      rematchRequested: p.rematchRequested,
      seriesWins: p.seriesWins,
    })),
    match: room.match ? matchView(room.match, viewer, now) : null,
  };
}
