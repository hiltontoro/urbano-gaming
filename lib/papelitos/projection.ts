import { isReferee, remainingSlipIds, scoreboard, tick, winningTeamIndexes } from "./match";
import { ROUND_MODES } from "./types";
import type {
  Match,
  MatchStatus,
  RoundMode,
  RoundNumber,
  TeamScore,
  TurnEndReason,
  TurnPhase,
} from "./types";

/**
 * Role-aware read model (VI-1 to VI-5). This is the only shape a client
 * should ever receive. It never contains the jar, never says who wrote
 * what, and includes a slip text only for the people allowed to see it.
 */

export interface MatchViewTurn {
  seq: number;
  round: RoundNumber;
  teamIndex: number;
  playerId: string;
  phase: TurnPhase;
  endReason: TurnEndReason | null;
  endsAt: number | null;
  msLeft: number | null;
  isMine: boolean;
  /** Only the active player and a referee host, only while the turn runs (VI-3). */
  currentSlip: { id: string; text: string } | null;
  /** Only the active player, on the end-of-turn summary (VI-4). */
  summary: { guessed: string[]; canUndo: boolean } | null;
  canUndo: boolean;
}

export interface MatchView {
  matchId: string;
  roomId: string;
  status: MatchStatus;
  serverNow: number;
  topic: string | null;
  config: { capacity: number; slipsPerPlayer: number; turnSeconds: number };
  viewer: { memberId: string; isHost: boolean; isPlayer: boolean; isReferee: boolean };
  players: Array<{
    memberId: string;
    displayName: string;
    teamIndex: number | null;
    /** Setup only: has this player finished writing? Never what they wrote (VI-2). */
    slipsReady: boolean | null;
  }>;
  teams: Array<{ index: number; name: string | null; memberIds: string[] }>;
  /** Setup only: the viewer's own slips (VI-2). */
  mySlips: string[] | null;
  round: { number: RoundNumber; mode: RoundMode } | null;
  jar: { remaining: number } | null;
  scores: TeamScore[];
  turn: MatchViewTurn | null;
  result: { winners: number[] } | null;
}

export function projectMatch(match: Match, viewerMemberId: string, now: number): MatchView {
  const m = tick(match, now); // show an expired timer as expired even if nothing saved it yet
  const referee = isReferee(m);
  const isHost = viewerMemberId === m.hostMemberId;
  const isPlayer = m.players.some((p) => p.memberId === viewerMemberId);

  const teamOf = new Map<string, number>();
  for (const team of m.teams) {
    for (const memberId of team.memberIds) teamOf.set(memberId, team.index);
  }

  const inSetup = m.status === "SETUP";
  const players = m.players.map((p) => ({
    memberId: p.memberId,
    displayName: p.displayName,
    teamIndex: teamOf.get(p.memberId) ?? null,
    slipsReady: inSetup ? (m.submissions[p.memberId]?.length ?? 0) === m.config.slipsPerPlayer : null,
  }));

  let turnView: MatchViewTurn | null = null;
  if (m.status === "PLAYING" && m.turn) {
    const turn = m.turn;
    const isActive = viewerMemberId === turn.playerId;
    const mayDeal = isActive || (isHost && referee);

    let currentSlip: MatchViewTurn["currentSlip"] = null;
    if (turn.phase === "RUNNING" && mayDeal && turn.currentSlipId) {
      const slip = m.slips.find((s) => s.id === turn.currentSlipId);
      if (slip) currentSlip = { id: slip.id, text: slip.text };
    }

    const marks = m.marks.filter((mark) => mark.turnSeq === turn.seq);
    const last = marks[marks.length - 1];
    const canUndo = isActive && turn.phase !== "READY" && !!last && last.kind === "GUESSED" && !last.undone;

    let summary: MatchViewTurn["summary"] = null;
    if (turn.phase === "REVIEW" && isActive) {
      const textOf = new Map(m.slips.map((s) => [s.id, s.text]));
      summary = {
        guessed: marks
          .filter((mark) => mark.kind === "GUESSED" && !mark.undone)
          .map((mark) => textOf.get(mark.slipId) ?? ""),
        canUndo,
      };
    }

    turnView = {
      seq: turn.seq,
      round: turn.round,
      teamIndex: turn.teamIndex,
      playerId: turn.playerId,
      phase: turn.phase,
      endReason: turn.endReason,
      endsAt: turn.endsAt,
      msLeft: turn.phase === "RUNNING" && turn.endsAt !== null ? Math.max(0, turn.endsAt - now) : null,
      isMine: isActive,
      currentSlip,
      summary,
      canUndo,
    };
  }

  return {
    matchId: m.id,
    roomId: m.roomId,
    status: m.status,
    serverNow: now,
    topic: m.config.topic,
    config: {
      capacity: m.config.capacity,
      slipsPerPlayer: m.config.slipsPerPlayer,
      turnSeconds: m.config.turnSeconds,
    },
    viewer: { memberId: viewerMemberId, isHost, isPlayer, isReferee: isHost && referee },
    players,
    teams: m.teams.map((t) => ({ index: t.index, name: t.name, memberIds: t.memberIds.slice() })),
    mySlips: inSetup && isPlayer ? (m.submissions[viewerMemberId]?.slice() ?? []) : null,
    round: m.round ? { number: m.round, mode: ROUND_MODES[m.round] } : null,
    jar: m.status === "PLAYING" ? { remaining: remainingSlipIds(m).length } : null,
    scores: scoreboard(m),
    turn: turnView,
    result: m.status === "FINISHED" ? { winners: winningTeamIndexes(m) } : null,
  };
}
